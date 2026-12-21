#!/usr/bin/env node
/**
 * 内网地址冲突检查：读 `docker compose config` 的渲染输出（YAML 文本），
 * 提取每个 network 的 IPAM subnet，检测重复与重叠（IPv4）。
 *
 *   docker compose ... config | node scripts/check-compose-subnets.mjs          # 从 stdin 读
 *   node scripts/check-compose-subnets.mjs <文件>                                # 从文件读
 *
 * 没有声明任何 subnet：退出码 0（不算冲突，打印提示）。
 * 有冲突：逐条打印冲突的网络/网段，退出码 1。
 * 输入里没有 networks 段或格式认不出：退出码 2（输入坏，不是「没冲突」）。
 *
 * 只解析渲染后 YAML 的 networks 段。渲染输出是确定性生成的平铺 YAML，
 * 这里的缩进解析故意只认这一种形态——格式变了宁可退出码 2 也不静默放行。
 *
 * 自检：`node scripts/check-compose-subnets.mjs --self-test`（不动 Docker）。
 * 人为演示失败：把 `docker compose config` 输出存一份副本，把某个 subnet
 * 改成与另一个重叠，再喂给本脚本，应当退出 1。
 */
import { readFileSync } from 'node:fs'

/** 提取 networks 段：{ 网络名: [subnet...] }。渲染输出里 subnet 一定写成 `- subnet: x.x.x.x/n`。 */
export function extractNetworkSubnets(text) {
  const lines = text.split('\n')
  const start = lines.findIndex(line => /^networks:\s*$/.test(line))
  if (start < 0) return null
  const networks = new Map()
  let current = null
  for (let i = start + 1; i < lines.length; i++) {
    const line = lines[i]
    // 顶层新键（volumes: / services: 等）或文件结束 → networks 段收尾。
    if (/^\S[^:]*:\s*$/.test(line) || (/^\S/.test(line) && line.trim() !== '')) break
    const net = /^ {2}([A-Za-z0-9_.-]+):\s*$/.exec(line)
    if (net) { current = net[1]; if (!networks.has(current)) networks.set(current, []); continue }
    const sub = /^\s+-\s+subnet:\s*(\S+)\s*$/.exec(line)
    if (sub && current) networks.get(current).push(sub[1])
  }
  return networks
}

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

/**
 * 冲突检测。返回冲突列表：
 *   { kind: 'duplicate' | 'overlap', a: {network, subnet}, b: {network, subnet} }
 * 重复 = 同网络同网段出现多次或不同网络同一网段；重叠 = 两网段地址区间相交。
 * 同一网络内的多条不同网段是合法多 IPAM 配置，不算重叠（但它们互相重叠仍然报）。
 */
export function findSubnetConflicts(networks) {
  const entries = []
  for (const [network, subnets] of networks) {
    for (const subnet of subnets) entries.push({ network, subnet, range: cidrRange(subnet) })
  }
  const conflicts = []
  const seen = new Map()
  for (const e of entries) {
    const key = e.subnet
    if (seen.has(key)) {
      conflicts.push({ kind: 'duplicate', a: seen.get(key), b: e })
    } else {
      seen.set(key, e)
    }
  }
  for (let i = 0; i < entries.length; i++) {
    for (let j = i + 1; j < entries.length; j++) {
      const a = entries[i]; const b = entries[j]
      if (a.subnet === b.subnet) continue // 已由 duplicate 报告
      if (!a.range || !b.range) continue
      const overlap = a.range[0] <= b.range[1] && b.range[0] <= a.range[1]
      if (overlap) conflicts.push({ kind: 'overlap', a, b })
    }
  }
  return conflicts
}

export function checkText(text) {
  const networks = extractNetworkSubnets(text)
  if (networks === null) return { ok: null, error: '输入里没有 networks 段——这不是 docker compose config 的输出？' }
  const declared = [...networks.values()].reduce((a, s) => a + s.length, 0)
  if (declared === 0) return { ok: true, warning: '没有任何 network 声明 subnet（全是自动分配），没有可检查的静态地址' }
  const conflicts = findSubnetConflicts(networks)
  return { ok: conflicts.length === 0, conflicts, networks }
}

function selfTest() {
  const good = `name: x
networks:
  tenant-net:
    name: yx-tenant-net
    ipam:
      config:
        - subnet: 172.32.40.0/24
    internal: true
  egress-net:
    name: yx-egress-net
    driver: bridge
volumes:
  data:
`
  const dup = good.replace('- subnet: 172.32.40.0/24', '- subnet: 172.32.40.0/24\n        - subnet: 172.32.40.0/24')
  const overlap = `networks:
  a:
    ipam:
      config:
        - subnet: 172.32.40.0/24
  b:
    ipam:
      config:
        - subnet: 172.32.40.128/25
`
  const disjoint = overlap.replace('172.32.40.128/25', '10.0.0.0/8')
  const checks = [
    ['干净输入通过', checkText(good).ok === true],
    ['重复 subnet 检出', checkText(dup).ok === false && checkText(dup).conflicts.some(c => c.kind === 'duplicate')],
    ['重叠 subnet 检出', checkText(overlap).ok === false && checkText(overlap).conflicts.some(c => c.kind === 'overlap')],
    ['不相交网段不误报', checkText(disjoint).ok === true],
    ['无 networks 段退出非零语义（ok=null）', checkText('services:\n  a:\n    image: x\n').ok === null],
    ['cidrRange 边界', JSON.stringify(cidrRange('172.32.40.0/24')) === JSON.stringify([cidrRange('172.32.40.0/24')[0], cidrRange('172.32.40.0/24')[0] + 255])],
    ['cidrRange 拒绝非法', cidrRange('172.32.40.0/33') === null && cidrRange('999.1.1.1/24') === null && cidrRange('::1/64') === null],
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
  const result = checkText(text)
  if (result.ok === null) {
    console.error(`FAIL: ${result.error}`)
    process.exit(2)
  }
  if (result.warning) {
    console.log(`compose-subnets: ${result.warning}`)
    process.exit(0)
  }
  if (!result.ok) {
    console.error(`compose-subnets: 检测到 ${result.conflicts.length} 处内网地址冲突：`)
    for (const c of result.conflicts) {
      console.error(`  [${c.kind}] ${c.a.network}（${c.a.subnet}）× ${c.b.network}（${c.b.subnet}）`)
    }
    process.exit(1)
  }
  const count = [...result.networks.values()].reduce((a, s) => a + s.length, 0)
  console.log(`compose-subnets: ${result.networks.size} 个 network、${count} 条 subnet，无冲突`)
}

// 直接执行时才跑 main；被 import（测试/复用）时不跑。
if (process.argv[1] && import.meta.url === new URL(`file://${process.argv[1]}`).href) main()
