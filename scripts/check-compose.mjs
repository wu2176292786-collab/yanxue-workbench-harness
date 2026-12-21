#!/usr/bin/env node
/**
 * 生产 compose 链校验（docs/plans/2026-12-21-architecture-hardening.md 问题 2/3）。
 *
 *   node scripts/check-compose.mjs
 *
 * 校验项（任一失败退出 1，全部通过退出 0）：
 *
 *   1. 生产变量清单同步：deploy/cloud/required-vars.txt 是合同——清单里的
 *      每个变量必须在 base 里被必填引用；base 新增必填变量必须入清单。
 *      （清单独立维护：把必填改回更严或删掉变量都会红，不会自动造值掩盖回归。）
 *   2. .env.example 覆盖：清单变量全部覆盖；只有「明确自动生成来源」的变量
 *      （deploy.sh / prepare-proof-env.py 补齐的）才允许仅以注释说明行计入，
 *      手工填的必填项必须有可替换的占位赋值行。
 *   3. 生产同款渲染：用清单造假值、剔除宿主 YX_/LITELLM_ 前缀插值变量，
 *      `docker compose config --format json` 必须通过；明确拒绝注入任何
 *      非空 YX_HANDBOOK_* 值（手册配置不属于默认链）。
 *   4. 结构断言：base 渲染结果不含 handbook-render 服务，且 spawner 环境
 *      不含 YX_HANDBOOK_RENDER_BASE / YX_HANDBOOK_ADMIN_TOKEN（默认链真正
 *      关闭远程手册调用——空值表示未开通，不能靠「地址无人应答」禁用）。
 *   5. 手册 overlay：含手册令牌时渲染通过且含 handbook-render、spawner
 *      拿到地址与令牌；不含令牌时必须失败（负例）。
 *   6. 内网地址冲突：对 base 与 base+handbook 两份合并结果跑
 *      check-compose-addresses.mjs（subnet 重叠/重复 + 同网络静态 IP 判重）。
 *
 * 占位值只用于 `docker compose config` 的插值渲染，不启动任何容器、不连任何服务。
 * 需要本机有 docker compose（v2+）；没有时退出 2（环境不满足，不是校验失败）。
 */
import { spawnSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { checkJsonText } from './check-compose-addresses.mjs'

const root = fileURLToPath(new URL('..', import.meta.url))
const cloudDir = join(root, 'deploy/cloud')
const BASE = join(cloudDir, 'docker-compose.yml')
const HANDBOOK = join(cloudDir, 'docker-compose.handbook.yml')
const ENV_EXAMPLE = join(cloudDir, '.env.example')
const REQUIRED_VARS = join(cloudDir, 'required-vars.txt')

// ${VAR} / ${VAR:-def} / ${VAR-def} / ${VAR:?err} / ${VAR?err}
// group2 是操作符（:- / - / :? / ?），纯 ${VAR} 时 undefined。
const VAR_RE = /\$\{([A-Za-z_][A-Za-z0-9_]*)(?:(:?[-?])[^}]*)?\}/g

/** deploy.sh / prepare-proof-env.py 明确自动生成的变量：.env.example 允许只以注释行说明。 */
const AUTO_GENERATED = new Set([
  'YX_BROWSER_PROOF_KEY',
  'YX_PLATFORM_CONFIG_TOKEN',
  'YX_BROWSER_TOKEN',
  'YX_BROWSER_PROXY_TOKEN',
])

/** 扫描 compose 文本里的变量引用：{ 变量名: 'required' | 'optional' }。 */
export function scanVars(text) {
  const vars = new Map()
  for (const m of text.matchAll(VAR_RE)) {
    const name = m[1]
    // 带默认值（:- / -，含空默认）算可选；${VAR}（无默认值）与 :? / ? 必填。
    const kind = (m[2] === ':-' || m[2] === '-') ? 'optional' : 'required'
    const prev = vars.get(name)
    // 同一个变量只要有一处必填就算必填。
    if (prev === undefined || (prev === 'optional' && kind === 'required')) vars.set(name, kind)
  }
  return vars
}

/** 读 .env.example：返回 { assigned: Set(写了非空值的), documented: Set(以注释形式出现的) }。 */
export function scanEnvExample(text) {
  const assigned = new Set()
  const documented = new Set()
  for (const line of text.split('\n')) {
    const active = /^([A-Za-z_][A-Za-z0-9_]*)=(\S+)/.exec(line)
    if (active) { assigned.add(active[1]); continue }
    const commented = /^#\s*([A-Za-z_][A-Za-z0-9_]*)=/.exec(line)
    if (commented) documented.add(commented[1])
  }
  return { assigned, documented }
}

/** 读 required-vars.txt：忽略注释与空行。 */
function readRequiredList(text) {
  return text.split('\n')
    .map(line => line.trim())
    .filter(line => line && !line.startsWith('#'))
}

const failures = []
const notes = []
function fail(msg) { failures.push(msg); console.error(`FAIL  ${msg}`) }
function ok(msg) { notes.push(msg); console.log(`ok    ${msg}`) }

// ── 变量盘点 ─────────────────────────────────────────────────────────────
const baseText = readFileSync(BASE, 'utf8')
const handbookText = readFileSync(HANDBOOK, 'utf8')
const baseVars = scanVars(baseText)
const handbookVars = scanVars(handbookText)
const requiredList = readRequiredList(readFileSync(REQUIRED_VARS, 'utf8'))

const baseRequired = new Set([...baseVars].filter(([, kind]) => kind === 'required').map(([name]) => name))
const handbookOnly = new Set(
  [...handbookVars].filter(([name, kind]) => kind === 'required' && !baseRequired.has(name)).map(([name]) => name),
)

console.log(`盘点：required-vars.txt 清单 ${requiredList.length} 个；base 必填 ${baseRequired.size} 个；手册 overlay 独有 ${handbookOnly.size} 个（${[...handbookOnly].join('、') || '无'}）`)

// ── 检查 1：清单与 base 双向同步 ─────────────────────────────────────────
const inListNotInBase = requiredList.filter(name => !baseRequired.has(name))
const inBaseNotInList = [...baseRequired].filter(name => !requiredList.includes(name) && !handbookOnly.has(name))
if (inListNotInBase.length) {
  fail(`required-vars.txt 里的变量在 base 里不是必填引用：${inListNotInBase.join('、')}（变量被删了还是改可选了？两者都要同步清单）`)
}
if (inBaseNotInList.length) {
  fail(`base 新增必填变量未登记进 required-vars.txt：${inBaseNotInList.join('、')}（新增必填必须同步清单）`)
}
// 手册变量不允许出现在 base 的必填集合里（默认链不能依赖手册配置）。
const anyHandbookBase = [...baseRequired].filter(name => name.startsWith('YX_HANDBOOK'))
if (anyHandbookBase.length) {
  fail(`手册变量不允许是 base 的必填项：${anyHandbookBase.join('、')}——默认链不能依赖手册配置，手册变量只能写在 overlay 里`)
}
if (!inListNotInBase.length && !inBaseNotInList.length && !anyHandbookBase.length) {
  ok(`required-vars.txt 与 base 必填集合一致（${requiredList.length} 个；手册变量未混入 base）`)
}

// ── 检查 2：.env.example 覆盖 ────────────────────────────────────────────
const env = scanEnvExample(readFileSync(ENV_EXAMPLE, 'utf8'))
const missing = []
const commentOnlyButManual = []
for (const name of requiredList) {
  const covered = env.assigned.has(name) || env.documented.has(name)
  if (!covered) { missing.push(name); continue }
  // 手工必填项必须有可替换的占位赋值行；只有明确自动生成的才允许注释计入。
  if (!env.assigned.has(name) && !AUTO_GENERATED.has(name)) {
    commentOnlyButManual.push(name)
  }
}
if (missing.length) {
  fail(`.env.example 缺少清单变量：${missing.join('、')}（既没有赋值行也没有注释说明行）`)
}
if (commentOnlyButManual.length) {
  fail(`.env.example 里这些是手填必填项却只有注释行（必须给可替换的占位赋值）：${commentOnlyButManual.join('、')}。自动生成来源仅限：${[...AUTO_GENERATED].join('、')}`)
}
if (!missing.length && !commentOnlyButManual.length) {
  ok(`.env.example 覆盖全部 ${requiredList.length} 个清单变量（手填项有占位赋值，自动生成项以注释说明）`)
}
// 手册变量在 .env.example 以注释说明即可（不配手册时不需要填）。
const handbookUndocumented = [...handbookOnly].filter(name => !env.assigned.has(name) && !env.documented.has(name))
if (handbookUndocumented.length) {
  fail(`.env.example 对手册 overlay 变量缺少说明：${handbookUndocumented.join('、')}`)
} else {
  ok(`.env.example 覆盖手册 overlay 变量（注释说明形式）`)
}

// ── docker compose 可用性 ────────────────────────────────────────────────
const probe = spawnSync('docker', ['compose', 'version'], { encoding: 'utf8' })
if (probe.status !== 0) {
  console.error('docker compose 不可用，无法执行渲染校验')
  process.exit(failures.length ? 1 : 2)
}

/**
 * 渲染 compose。环境净化：只传 PATH/HOME（与 DOCKER_HOST 系列），剔除宿主
 * 壳层里可能存在的 YX_/LITELLM_ 前缀插值变量——否则宿主环境会掩盖变量缺失回归。
 */
function composeConfig(files, envLines, cwd) {
  const dir = mkdtempSync(join(tmpdir(), 'yx-compose-check-'))
  const envFile = join(dir, 'check.env')
  writeFileSync(envFile, envLines.join('\n') + '\n', { mode: 0o600 })
  const args = []
  for (const f of files) args.push('-f', f)
  args.push('--env-file', envFile, 'config', '--no-env-resolution', '--format', 'json')
  const cleanEnv = { PATH: process.env.PATH ?? '/usr/bin:/bin', HOME: process.env.HOME ?? tmpdir() }
  for (const key of ['DOCKER_HOST', 'DOCKER_CONTEXT', 'DOCKER_CONFIG', 'DOCKER_CERT_PATH', 'DOCKER_TLS_VERIFY']) {
    if (process.env[key]) cleanEnv[key] = process.env[key]
  }
  const result = spawnSync('docker', ['compose', ...args], { cwd, encoding: 'utf8', maxBuffer: 32 * 1024 * 1024, env: cleanEnv })
  rmSync(dir, { recursive: true, force: true })
  return result
}

// 占位值：只用于插值渲染。值形如 ci-placeholder-<变量名>，不仿真任何密钥格式。
// 生产变量集来自 required-vars.txt（合同），不从被测 compose 自动盘点——
// 把手册令牌改回必填、或删掉变量，都会因为集合对不上而红，而不是悄悄适应。
const placeholder = name => `ci-placeholder-${name}`
const prodEnvLines = [...requiredList].sort().map(name => `${name}=${placeholder(name)}`)
const handbookEnvLines = [...prodEnvLines, ...[...handbookOnly].sort().map(name => `${name}=${placeholder(name)}`)]

// litellm / web-proxy 用 env_file 指向宿主机的密钥文件（/etc/yx/*.env），
// 渲染加 --no-env-resolution：密钥内容本来就不参与校验，也不依赖文件存在。

// ── 检查 3：生产同款变量集渲染 base ─────────────────────────────────────
const prod = composeConfig([BASE], prodEnvLines, cloudDir)
if (prod.status !== 0) {
  fail(`生产同款变量集渲染 base compose 失败（docker compose config 退出 ${prod.status}）：\n${(prod.stderr || '').split('\n').slice(0, 8).join('\n')}`)
} else {
  ok('生产同款变量集（required-vars.txt 假值、净化环境、不含 handbook 变量）docker compose config 通过')
}

// ── 检查 4：结构断言——默认链真正关闭远程手册调用 ───────────────────────
if (prod.status === 0) {
  let config
  try { config = JSON.parse(prod.stdout) } catch { config = null }
  if (!config) {
    fail('base 渲染输出不是 JSON——结构断言无法执行')
  } else {
    const structural = []
    if (config.services?.['handbook-render']) structural.push('base 渲染结果里仍有 handbook-render 服务')
    const spawnerEnv = config.services?.spawner?.environment ?? {}
    if ('YX_HANDBOOK_RENDER_BASE' in spawnerEnv) structural.push(`base 的 spawner 仍注入 YX_HANDBOOK_RENDER_BASE（值：${spawnerEnv.YX_HANDBOOK_RENDER_BASE || '空'}）——默认链必须完全不带手册配置`)
    if ('YX_HANDBOOK_ADMIN_TOKEN' in spawnerEnv) structural.push('base 的 spawner 仍注入 YX_HANDBOOK_ADMIN_TOKEN——默认链必须完全不带手册配置')
    if (structural.length) {
      for (const s of structural) fail(s)
    } else {
      ok('结构断言：base 无 handbook-render 服务，spawner 环境完全不含两项手册配置（空值即未开通）')
    }
  }
}

// ── 检查 5：手册 overlay（正例 + 负例）──────────────────────────────────
if (prod.status === 0) {
  const hb = composeConfig([BASE, HANDBOOK], handbookEnvLines, cloudDir)
  if (hb.status !== 0) {
    fail(`手册 overlay 渲染失败（docker compose config 退出 ${hb.status}）：\n${(hb.stderr || '').split('\n').slice(0, 8).join('\n')}`)
  } else {
    let hbConfig
    try { hbConfig = JSON.parse(hb.stdout) } catch { hbConfig = null }
    const spawnerEnv = hbConfig?.services?.spawner?.environment ?? {}
    const problems = []
    if (!hbConfig?.services?.['handbook-render']) problems.push('overlay 渲染结果里没有 handbook-render 服务')
    if (!spawnerEnv.YX_HANDBOOK_RENDER_BASE) problems.push('overlay 里 spawner 没拿到 YX_HANDBOOK_RENDER_BASE')
    if (!spawnerEnv.YX_HANDBOOK_ADMIN_TOKEN) problems.push('overlay 里 spawner 没拿到 YX_HANDBOOK_ADMIN_TOKEN')
    if (problems.length) {
      for (const p of problems) fail(`手册 overlay 结构断言失败：${p}`)
    } else {
      ok('手册 overlay：渲染通过，含 handbook-render，spawner 拿到地址与令牌')
    }
    // 地址冲突检查（合并后的完整结果）
    const subnets = checkJsonText(hb.stdout)
    if (subnets.ok === false) {
      fail(`base+handbook 合并结果内网地址冲突：${subnets.conflicts.map(c => c.kind).join('、')}`)
    } else if (subnets.ok === true) {
      ok('base+handbook 合并结果内网地址无冲突')
    }
  }
  // 负例：不给手册令牌时 overlay 渲染必须失败（证明令牌仍是 overlay 的硬门槛）。
  const hbNegative = composeConfig([BASE, HANDBOOK], prodEnvLines, cloudDir)
  if (hbNegative.status === 0) {
    fail('负例失败：不配 YX_HANDBOOK_ADMIN_TOKEN 时手册 overlay 渲染居然通过——令牌硬门槛失效')
  } else {
    ok('负例：不配手册令牌时 overlay 渲染按预期失败（令牌仍是硬门槛）')
  }
}

// ── 检查 6：base 内网地址冲突（subnet + 静态 IP）────────────────────────
if (prod.status === 0) {
  const subnets = checkJsonText(prod.stdout)
  if (subnets.ok === null) {
    fail(`渲染输出解析失败：${subnets.error}`)
  } else if (subnets.ok === false) {
    const details = subnets.conflicts.map(c => {
      if (c.kind === 'static-ip') return `[static-ip] ${c.a.service}×${c.b.service} 在 ${c.a.networkName} 同占 ${c.a.ip}`
      if (c.kind === 'ip-outside-subnet') return `[ip-outside-subnet] ${c.a.service} 的 ${c.a.ip}`
      return `[${c.kind}] ${c.a.network}(${c.a.subnet})×${c.b.network}(${c.b.subnet})`
    })
    fail(`base 内网地址冲突 ${subnets.conflicts.length} 处：` + details.join('；'))
  } else {
    // 金丝雀：tenant-net 静态网段与至少一个静态 IP 必须真的被解析到，
    // 防止解析静默漏网后「无冲突」结论不可信。
    const tenant = subnets.facts?.networks?.['tenant-net']?.subnets ?? []
    if (!tenant.includes('172.32.40.0/24')) {
      fail(`解析结果里 tenant-net 没有 172.32.40.0/24——解析器可能漏读 subnet，不能信任「无冲突」结论`)
    } else if (!subnets.facts.staticIps.some(s => s.ip === '172.32.40.11')) {
      fail(`解析结果里没有 study-backend 的静态 IP 172.32.40.11——静态 IP 解析可能漏读，不能信任「无冲突」结论`)
    } else {
      ok(`base 内网地址无冲突（subnet + 静态 IP；含 tenant-net 网段与静态 IP 金丝雀断言）`)
    }
  }
}

console.log()
if (failures.length) {
  console.error(`compose 校验：${failures.length} 项失败`)
  process.exit(1)
}
console.log(`compose 校验：全部通过（${notes.length} 项）`)
