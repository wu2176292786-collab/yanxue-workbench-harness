/**
 * 外网抓取 SSRF 防护（供 photo-deck 网络实景图导入与上游图片 URL 下载共用）。
 *
 * 规则：
 * - 只允许 http/https，默认只允许 80/443 端口，拒绝内嵌账号密码；
 * - 拒绝本机、RFC1918、CGNAT、云元数据(169.254.0.0/16)、自定义租户网段(172.32.40.0/24)；
 * - 完整拦截 IPv6 私网及十六进制/点分十进制 IPv4 映射地址(::ffff:x:y)、NAT64、6to4、Teredo；
 * - 每次重定向逐跳校验目标地址，禁止重定向逃逸；
 * - 流式读取并严格限制最大字节数，避免内存耗尽。
 */
import { promises as dns } from 'node:dns'
import { isIP } from 'node:net'
import { request as httpRequest } from 'node:http'
import { request as httpsRequest } from 'node:https'

export class BlockedUrlError extends Error {
  readonly code: string
  constructor(code: string, message: string) {
    super(message)
    this.name = 'BlockedUrlError'
    this.code = code
  }
}

const BLOCKED_HOSTNAMES = new Set([
  'localhost',
  'instance-data',
  'metadata',
  'metadata.tencentyun.com',
  'metadata.google.internal',
  'metadata.google.internal.',
  'metadata.goog',
  'kubernetes.default',
  'kubernetes.default.svc',
])

function blockedSuffix(hostname: string): boolean {
  return (
    hostname === 'localhost' ||
    hostname.endsWith('.localhost') ||
    hostname.endsWith('.local') ||
    hostname.endsWith('.internal') ||
    hostname.endsWith('.home.arpa') ||
    hostname === 'local'
  )
}

interface CidrBlock {
  network: number
  mask: number
}

function ipv4ToUint32(address: string): number | null {
  const parts = address.split('.').map((p) => Number(p))
  if (parts.length !== 4 || parts.some((p) => !Number.isInteger(p) || p < 0 || p > 255)) return null
  return (((parts[0]! << 24) >>> 0) + (parts[1]! << 16) + (parts[2]! << 8) + parts[3]!) >>> 0
}

function parseCidrs(raw: string): CidrBlock[] {
  const out: CidrBlock[] = []
  for (const item of raw.split(',')) {
    const trimmed = item.trim()
    if (!trimmed) continue
    const [ip, bitsStr] = trimmed.split('/')
    const addr = ip ? ipv4ToUint32(ip) : null
    const bits = bitsStr === undefined ? 32 : Number(bitsStr)
    if (addr === null || !Number.isInteger(bits) || bits < 0 || bits > 32) continue
    const mask = bits === 0 ? 0 : (0xffffffff << (32 - bits)) >>> 0
    out.push({ network: (addr & mask) >>> 0, mask })
  }
  return out
}

// 额外封禁当前云端非 RFC1918 的租户网段 172.32.40.0/24 及环境变量扩展段
const EXTRA_BLOCKED_V4 = parseCidrs(
  ['172.32.40.0/24', process.env.YX_SSRF_BLOCKED_CIDRS ?? ''].filter(Boolean).join(','),
)

export function isPrivateIpv4(address: string): boolean {
  const parts = address.split('.').map((p) => Number(p))
  if (parts.length !== 4 || parts.some((p) => !Number.isInteger(p) || p < 0 || p > 255)) return true
  const [a, b, c, d] = parts as [number, number, number, number]
  if (a === 0 || a === 10 || a === 127) return true
  if (a === 100 && b >= 64 && b <= 127) return true // CGNAT
  if (a === 169 && b === 254) return true // link-local / cloud metadata
  if (a === 172 && b >= 16 && b <= 31) return true // RFC 1918
  if (a === 192 && b === 168) return true
  if (a === 192 && b === 0 && (c === 0 || c === 2)) return true
  if (a === 198 && (b === 18 || b === 19)) return true
  if (a === 198 && b === 51 && c === 100) return true
  if (a === 203 && b === 0 && c === 113) return true
  if (a >= 224) return true
  if (a === 255 && b === 255 && c === 255 && d === 255) return true
  const num = ipv4ToUint32(address)!
  for (const cidr of EXTRA_BLOCKED_V4) {
    if (((num & cidr.mask) >>> 0) === cidr.network) return true
  }
  return false
}

function expandIpv6(address: string): string[] | null {
  let input = address.toLowerCase().trim()
  if (input.includes('%')) input = input.slice(0, input.indexOf('%'))
  // 若尾部包含点分十进制 IPv4（如 ::ffff:127.0.0.1），先规范为两个 16 位十六进制组
  const lastColon = input.lastIndexOf(':')
  if (lastColon >= 0 && input.slice(lastColon + 1).includes('.')) {
    const v4 = input.slice(lastColon + 1)
    const parts = v4.split('.').map((p) => Number(p))
    if (parts.length !== 4 || parts.some((p) => !Number.isInteger(p) || p < 0 || p > 255)) return null
    const hi = ((parts[0]! << 8) | parts[1]!).toString(16)
    const lo = ((parts[2]! << 8) | parts[3]!).toString(16)
    input = `${input.slice(0, lastColon + 1)}${hi}:${lo}`
  }
  let groups: string[]
  if (input.includes('::')) {
    if (input.indexOf('::') !== input.lastIndexOf('::')) return null
    const [head, tail] = input.split('::')
    const headParts = head ? head.split(':') : []
    const tailParts = tail ? tail.split(':') : []
    const missing = 8 - headParts.length - tailParts.length
    if (missing < 1) return null
    groups = [...headParts, ...Array(missing).fill('0'), ...tailParts]
  } else {
    groups = input.split(':')
  }
  if (groups.length !== 8) return null
  if (groups.some((g) => !/^[0-9a-f]{1,4}$/.test(g))) return null
  return groups
}

export function isPrivateIpv6(address: string): boolean {
  const parts = expandIpv6(address)
  if (!parts) return true
  const nums = parts.map((p) => Number.parseInt(p, 16))
  // :: 与 ::1
  if (nums.every((n) => n === 0)) return true
  if (nums.slice(0, 7).every((n) => n === 0) && nums[7] === 1) return true
  // IPv4-mapped (::ffff:0:0/96), IPv4-compatible (::/96), IPv4-translated (::ffff:0:0:0/96)
  const firstFourZero = nums[0] === 0 && nums[1] === 0 && nums[2] === 0 && nums[3] === 0
  if (firstFourZero && (
    (nums[4] === 0 && (nums[5] === 0xffff || nums[5] === 0)) ||
    (nums[4] === 0xffff && nums[5] === 0)
  )) {
    const hi = nums[6]!
    const lo = nums[7]!
    const ipv4 = `${(hi >> 8) & 0xff}.${hi & 0xff}.${(lo >> 8) & 0xff}.${lo & 0xff}`
    return isPrivateIpv4(ipv4)
  }
  const first = nums[0]!
  const second = nums[1]!
  if ((first & 0xfe00) === 0xfc00) return true // fc00::/7 ULA
  if ((first & 0xffc0) === 0xfe80) return true // fe80::/10 link-local
  if ((first & 0xff00) === 0xff00) return true // ff00::/8 multicast
  if (first === 0x2001 && second === 0x0db8) return true // documentation
  if (first === 0x2001 && second === 0x0000) return true // Teredo
  if (first === 0x2002) return true // 6to4
  if (first === 0x0064 && second === 0xff9b) return true // NAT64
  if (first === 0x0100 && second === 0 && nums[2] === 0 && nums[3] === 0) return true // Discard-Only
  return false
}

export function isPrivateAddress(address: string): boolean {
  const family = isIP(address)
  if (family === 4) return isPrivateIpv4(address)
  if (family === 6) return isPrivateIpv6(address)
  return true
}

function bareHostname(url: URL): string {
  const h = url.hostname.toLowerCase().replace(/\.$/, '')
  return h.startsWith('[') && h.endsWith(']') ? h.slice(1, -1) : h
}

export async function resolveSafeUrl(
  raw: string,
  opts: { maxLength?: number; allowedPorts?: number[] } = {},
): Promise<{ url: URL; address: string; family: number; port: number }> {
  const maxLength = opts.maxLength ?? 2048
  const allowedPorts = opts.allowedPorts ?? [80, 443]
  if (!raw || raw.length > maxLength) throw new BlockedUrlError('invalid_url', '地址无效或过长')
  let url: URL
  try {
    url = new URL(raw)
  } catch {
    throw new BlockedUrlError('invalid_url', '地址格式不正确')
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    throw new BlockedUrlError('blocked_url', '只允许 http/https 地址')
  }
  if (url.username || url.password) {
    throw new BlockedUrlError('blocked_url', '地址不能包含账号密码')
  }
  const port = Number(url.port || (url.protocol === 'https:' ? 443 : 80))
  if (!allowedPorts.includes(port)) {
    throw new BlockedUrlError('blocked_port', '不允许访问该端口')
  }
  const hostname = bareHostname(url)
  if (!hostname || BLOCKED_HOSTNAMES.has(hostname) || blockedSuffix(hostname)) {
    throw new BlockedUrlError('blocked_url', '拒绝访问本机或内网保留地址')
  }
  const ipFamily = isIP(hostname)
  if (ipFamily !== 0) {
    if (isPrivateAddress(hostname)) throw new BlockedUrlError('blocked_url', '拒绝访问内网/保留 IP 地址')
    return { url, address: hostname, family: ipFamily, port }
  }
  let records: Array<{ address: string; family: number }>
  try {
    records = await Promise.race([
      dns.lookup(hostname, { all: true, verbatim: true }),
      new Promise<never>((_, rej) => setTimeout(() => rej(new BlockedUrlError('dns_timeout', '域名解析超时')), 3000)),
    ])
  } catch (e) {
    if (e instanceof BlockedUrlError) throw e
    throw new BlockedUrlError('unresolvable_host', '域名无法解析')
  }
  if (!records.length) throw new BlockedUrlError('unresolvable_host', '域名无法解析')
  for (const r of records) {
    if (isPrivateAddress(r.address)) {
      throw new BlockedUrlError('blocked_url', '域名解析结果包含内网/保留地址')
    }
  }
  return { url, address: records[0]!.address, family: records[0]!.family, port }
}

/**
 * 安全拉取二进制响应：逐跳 DNS+IP 校验并直连已校验 IP（防 DNS 重绑定与重定向 SSRF），
 * 流式限制最大字节数与超时。
 */
export async function safeFetchBuffer(
  rawUrl: string,
  opts: {
    headers?: Record<string, string>
    timeoutMs?: number
    maxBytes?: number
    maxRedirects?: number
  } = {},
): Promise<{ status: number; buffer: Buffer; contentType: string; finalUrl: string }> {
  const timeoutMs = opts.timeoutMs ?? 25_000
  const maxBytes = opts.maxBytes ?? 25 * 1024 * 1024
  const maxRedirects = opts.maxRedirects ?? 3
  let current = rawUrl
  const deadline = Date.now() + timeoutMs

  for (let hop = 0; hop <= maxRedirects; hop++) {
    const remaining = deadline - Date.now()
    if (remaining <= 0) throw new Error('下载超时')
    const { url, address, family, port } = await resolveSafeUrl(current)
    const isHttps = url.protocol === 'https:'
    const reqFn = isHttps ? httpsRequest : httpRequest
    const reqHeaders: Record<string, string> = {
      ...(opts.headers ?? {}),
      host: url.host,
    }
    const res = await new Promise<{ status: number; location?: string; contentType: string; buffer: Buffer }>((resolve, reject) => {
      const req = reqFn(
        {
          host: address,
          port,
          family,
          method: 'GET',
          path: `${url.pathname}${url.search}`,
          headers: reqHeaders,
          ...(isHttps ? { servername: bareHostname(url) } : {}),
          timeout: remaining,
        } as never,
        (resp) => {
          const status = resp.statusCode ?? 0
          const loc = typeof resp.headers.location === 'string' ? resp.headers.location : undefined
          if (status >= 300 && status < 400 && loc) {
            resp.resume()
            resolve({ status, location: loc, contentType: '', buffer: Buffer.alloc(0) })
            return
          }
          const declared = Number(resp.headers['content-length'] ?? '')
          if (Number.isFinite(declared) && declared > maxBytes) {
            resp.destroy()
            reject(new Error(`文件超过 ${Math.round(maxBytes / 1024 / 1024)}MB，放弃`))
            return
          }
          const chunks: Buffer[] = []
          let total = 0
          resp.on('data', (chunk: Buffer) => {
            total += chunk.length
            if (total > maxBytes) {
              resp.destroy()
              reject(new Error(`文件超过 ${Math.round(maxBytes / 1024 / 1024)}MB，放弃`))
              return
            }
            chunks.push(chunk)
          })
          resp.on('end', () => {
            resolve({
              status,
              contentType: String(resp.headers['content-type'] ?? ''),
              buffer: Buffer.concat(chunks),
            })
          })
          resp.on('error', reject)
        },
      )
      req.on('timeout', () => {
        req.destroy()
        reject(new Error('下载超时'))
      })
      req.on('error', reject)
      req.end()
    })
    if (res.location) {
      if (hop === maxRedirects) throw new Error('重定向次数过多')
      current = new URL(res.location, url).toString()
      continue
    }
    return { status: res.status, buffer: res.buffer, contentType: res.contentType, finalUrl: url.toString() }
  }
  throw new Error('下载失败')
}
