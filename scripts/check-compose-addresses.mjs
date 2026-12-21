#!/usr/bin/env node
/**
 * 内网地址冲突检查：读 `docker compose config --no-env-resolution --format json`
 * 的渲染输出，检测两类冲突：
 *
 *   1. subnet 冲突：各 network 的 IPAM subnet 重复或重叠（IPv4 CIDR 区间相交）；
 *   2. 静态 IP 冲突：同一网络内两个服务钉同一个 ipv4_address（生产事故原型：
 *      两个服务同占 172.32.40.x，起容器时 Address already in use）。
 *
 *   docker compose ... config --no-env-resolution --format json | node scripts/check-compose-addresses.mjs
 *   node scripts/check-compose-addresses.mjs <文件>      # 从文件读（JSON）
 *
 * 没有声明任何 subnet 或静态 IP：退出码 0（不算冲突，打印提示）。
 * 有冲突：逐条打印冲突对象（网络/服务/IP/网段），退出码 1。
 * 输入不是 JSON 或结构认不出：退出码 2（输入坏，不是「没冲突」）。
 *
 * 自检：`node scripts/check-compose-addresses.mjs --self-test`（不动 Docker）。
 * 人为演示失败：把渲染 JSON 存副本，改一个 ipv4_address 与另一个服务相同，
 * 再喂给本脚本，应当退出 1。
 */
import { readFileSync } from 'node:fs'

/** IPv4 CIDR → [起始地址（整数）, 结束地址（整数）]。非法输入返回 null。 */
export function cidrRange(cidr) {
  const m = /^(\d+)\.(\d+)\.(\d+)\.(\d+)\/(\d{1,2})$/.exec(cidr)
  if (!m) return null
  const octets = m.slice(1, 5).map(Number)
  if (octets.some(o => o > 255)) return null
  const bits = Number(m[5])
  if (bits > 32) return null
  const addr = octets.reduce((acc, o) => ((acc << 8) | o) >>> 0, 0)
  const mask = bits === 0 ? 0 : (0xffffffff << (32 - bits)) >>> 0
  const start = (addr & mask) >>> 0
  const size = 2 ** (32 - bits)
  return [start, start + size - 1]
}

/** 点分 IPv4 → 整数；非法返回 null。 */
export function ipv4Int(ip) {
  const m = /^(\d+)\.(\d+)\.(\d+)\.(\d+)$/.exec(ip)
  if (!m) return null
  const octets = m.slice(1).map(Number)
  if (octets.some(o => o > 255)) return null
  return octets.reduce((acc, o) => ((acc << 8) | o) >>> 0, 0)
}

/**
 * 从渲染 JSON 提取地址事实：
 *   networks: { 网络名: { name, subnets: [...] } }
 *   staticIps: [ { service, network, networkName, ip } ]
 * 输入不是对象或缺 services/networks 结构时返回 null。
 */
export function extractAddressFacts(config) {
  if (!config || typeof config !== 'object') return null
  const networks = {}
  const rawNetworks = config.networks ?? {}
  if (typeof rawNetworks !== 'object') return null
  for (const [key, net] of Object.entries(rawNetworks)) {
    const subnets = []
    const ipamConfig = net?.ipam?.config
    if (Array.isArray(ipamConfig)) {
      for (const entry of ipamConfig) {
        if (entry && typeof entry.subnet === 'string') subnets.push(entry.subnet)
      }
    }
    networks[key] = { name: net?.name ?? key, subnets }
  }
  const services = config.services ?? {}
  if (typeof services !== 'object') return null
  const staticIps = []
  for (const [service, svc] of Object.entries(services)) {
    const nets = svc?.networks
    if (!nets || typeof nets !== 'object') continue
    for (const [netKey, attachment] of Object.entries(nets)) {
      const ip = attachment?.ipv4_address
      if (typeof ip === 'string' && ip) {
        staticIps.push({
          service,
          network: netKey,
          networkName: networks[netKey]?.name ?? netKey,
          ip,
        })
      }
    }
  }
  return { networks, staticIps }
}

/**
 * 冲突检测。返回冲突列表，kind ∈
 *   'subnet-duplicate'  同网段重复声明
 *   'subnet-overlap'    两网段地址区间相交
 *   'static-ip'         同一网络内两个服务钉同一 ipv4_address
 *   'ip-outside-subnet' 静态 IP 落在所属网络已声明的网段之外
 */
export function findAddressConflicts(facts) {
  const conflicts = []
  // ── subnet 重复与重叠 ──
  const entries = []
  for (const [netKey, net] of Object.entries(facts.networks)) {
    for (const subnet of net.subnets) entries.push({ network: netKey, subnet, range: cidrRange(subnet) })
  }
  const seen = new Map()
  for (const e of entries) {
    if (seen.has(e.subnet)) conflicts.push({ kind: 'subnet-duplicate', a: seen.get(e.subnet), b: e })
    else seen.set(e.subnet, e)
  }
  for (let i = 0; i < entries.length; i++) {
    for (let j = i + 1; j < entries.length; j++) {
      const a = entries[i]; const b = entries[j]
      if (a.subnet === b.subnet) continue
      if (!a.range || !b.range) continue
      if (a.range[0] <= b.range[1] && b.range[0] <= a.range[1]) {
        conflicts.push({ kind: 'subnet-overlap', a, b })
      }
    }
  }
  // ── 静态 IP：同网络内判重 + 落在声明网段外 ──
  const byNetIp = new Map()
  for (const s of facts.staticIps) {
    const key = `${s.network}|${s.ip}`
    if (byNetIp.has(key)) {
      conflicts.push({ kind: 'static-ip', a: byNetIp.get(key), b: s })
    } else {
      byNetIp.set(key, s)
    }
    const declared = facts.networks[s.network]?.subnets ?? []
    if (declared.length) {
      const ip = ipv4Int(s.ip)
      const inside = ip !== null && declared.some(cidr => {
        const r = cidrRange(cidr)
        return r && ip >= r[0] && ip <= r[1]
      })
      if (!inside) {
        conflicts.push({ kind: 'ip-outside-subnet', a: s, subnets: declared })
      }
    }
  }
  return conflicts
}

/** 主入口：解析 JSON 文本 → 冲突清单。ok: true/false；输入坏时 ok: null。 */
export function checkJsonText(text) {
  let config
  try {
    config = JSON.parse(text)
  } catch {
    return { ok: null, error: '输入不是 JSON——用 `docker compose config --no-env-resolution --format json` 生成' }
  }
  const facts = extractAddressFacts(config)
  if (!facts) return { ok: null, error: 'JSON 里没有可识别的 services/networks 结构——这不是 compose config 的输出？' }
  const declared = Object.values(facts.networks).reduce((a, n) => a + n.subnets.length, 0)
  if (declared === 0 && facts.staticIps.length === 0) {
    return { ok: true, warning: '没有任何 subnet 声明或静态 IP（全是自动分配），没有可检查的静态地址', facts }
  }
  const conflicts = findAddressConflicts(facts)
  return { ok: conflicts.length === 0, conflicts, facts }
}

function formatConflict(c) {
  if (c.kind === 'static-ip') {
    return `  [static-ip] ${c.a.service} 与 ${c.b.service} 在 ${c.a.networkName} 同占 ${c.a.ip}`
  }
  if (c.kind === 'ip-outside-subnet') {
    return `  [ip-outside-subnet] ${c.a.service} 在 ${c.a.networkName} 的 ${c.a.ip} 落在已声明网段（${c.subnets.join('、')}）之外`
  }
  return `  [${c.kind}] ${c.a.network}（${c.a.subnet}）× ${c.b.network}（${c.b.subnet}）`
}

function selfTest() {
  const base = {
    name: 'x',
    networks: {
      'tenant-net': { name: 'yx-tenant-net', ipam: { config: [{ subnet: '172.32.40.0/24' }] }, internal: true },
      'egress-net': { name: 'yx-egress-net', driver: 'bridge', ipam: {} },
    },
    services: {
      a: { networks: { 'tenant-net': { ipv4_address: '172.32.40.10' }, 'egress-net': {} } },
      b: { networks: { 'tenant-net': { ipv4_address: '172.32.40.11' } } },
    },
    volumes: {},
  }
  const text = JSON.stringify(base)
  const clone = fn => { const c = JSON.parse(text); fn(c); return JSON.stringify(c) }

  const sameIp = clone(c => { c.services.b.networks['tenant-net'].ipv4_address = '172.32.40.10' })
  const outside = clone(c => { c.services.b.networks['tenant-net'].ipv4_address = '172.32.41.9' })
  const overlap = clone(c => { c.networks['tenant-net'].ipam.config.push({ subnet: '172.32.40.128/25' }) })
  const dupSubnet = clone(c => { c.networks['tenant-net'].ipam.config.push({ subnet: '172.32.40.0/24' }) })
  const disjoint = clone(c => { c.networks['tenant-net'].ipam.config.push({ subnet: '10.0.0.0/8' }) })
  const noStatic = JSON.stringify({
    networks: { 'egress-net': { name: 'yx-egress-net', driver: 'bridge', ipam: {} } },
    services: {},
  })

  const rSame = checkJsonText(sameIp)
  const rOutside = checkJsonText(outside)
  const checks = [
    ['干净输入通过', checkJsonText(text).ok === true],
    ['同网络同静态 IP 检出', rSame.ok === false && rSame.conflicts.some(c => c.kind === 'static-ip')],
    ['static-ip 报告点名两个服务与 IP', formatConflict(rSame.conflicts.find(c => c.kind === 'static-ip')).includes('172.32.40.10')],
    ['静态 IP 落在网段外检出', rOutside.ok === false && rOutside.conflicts.some(c => c.kind === 'ip-outside-subnet')],
    ['subnet 重叠检出', checkJsonText(overlap).conflicts?.some(c => c.kind === 'subnet-overlap') === true],
    ['subnet 重复检出', checkJsonText(dupSubnet).conflicts?.some(c => c.kind === 'subnet-duplicate') === true],
    ['不相交网段不误报', checkJsonText(disjoint).ok === true],
    ['无任何静态地址给警告且通过', checkJsonText(noStatic).ok === true && Boolean(checkJsonText(noStatic).warning)],
    ['非 JSON 输入 ok=null', checkJsonText('services:\n  a: x\n').ok === null],
    ['cidrRange 拒绝非法', cidrRange('172.32.40.0/33') === null && cidrRange('999.1.1.1/24') === null && cidrRange('::1/64') === null],
    ['ipv4Int 边界', ipv4Int('255.255.255.255') === 0xffffffff && ipv4Int('256.1.1.1') === null],
  ]
  let failed = 0
  for (const [name, pass] of checks) {
    if (!pass) failed++
    console.log(`${pass ? 'ok' : 'FAIL'}  ${name}`)
  }
  return failed
}

function main() {
  if (process.argv.includes('--self-test')) {
    process.exit(selfTest() ? 1 : 0)
  }
  const file = process.argv[2]
  let text
  try {
    text = file ? readFileSync(file, 'utf8') : readFileSync(0, 'utf8')
  } catch (err) {
    console.error(`读取输入失败：${err.message}`)
    process.exit(2)
  }
  const result = checkJsonText(text)
  if (result.ok === null) {
    console.error(`FAIL: ${result.error}`)
    process.exit(2)
  }
  if (result.warning) {
    console.log(`compose-addresses: ${result.warning}`)
    process.exit(0)
  }
  if (!result.ok) {
    console.error(`compose-addresses: 检测到 ${result.conflicts.length} 处内网地址冲突：`)
    for (const c of result.conflicts) console.error(formatConflict(c))
    process.exit(1)
  }
  const subnets = Object.values(result.facts.networks).reduce((a, n) => a + n.subnets.length, 0)
  console.log(`compose-addresses: ${Object.keys(result.facts.networks).length} 个 network、${subnets} 条 subnet、${result.facts.staticIps.length} 个静态 IP，无冲突`)
}

// 直接执行时才跑 main；被 import（测试/复用）时不跑。
if (process.argv[1] && import.meta.url === new URL(`file://${process.argv[1]}`).href) main()
