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
 *   3. 生产同款渲染：用清单造假值（含发布清单镜像变量）、剔除宿主 YX_/LITELLM_
 *      前缀插值变量，`docker compose config --format json` 必须通过；明确拒绝
 *      注入任何非空 YX_HANDBOOK_* 值（手册配置不属于默认链）。
 *   4. 结构断言：base 渲染结果不含 handbook-render / a5-renderer / a5-volume-init
 *      服务，spawner 环境不含 YX_HANDBOOK_RENDER_BASE / YX_HANDBOOK_ADMIN_TOKEN，
 *      spawner/gateway/study-backend 的 A5 注入全部为空（默认链真正关闭手册
 *      远程调用与 A5 试点——空值表示未开通，不能靠「地址无人应答」禁用）；
 *      且每个服务的 image 都渲染出非空值（发布清单插值链完整）。
 *   5. 手册 overlay：含手册令牌时渲染通过且含 handbook-render、spawner
 *      拿到地址与令牌；不含令牌时必须失败（负例）。
 *   6. A5 试点 profile：总开关 + --profile a5-pilot + 试点变量渲染通过，a5 两个
 *      服务在场，spawner/gateway/study-backend 拿到试点接线（含嵌套回退、旧键
 *      兜底、镜像钉覆盖链）。
 *   7. 评审场景：.env 带全套 A5 值但总开关为空——默认链必须完全关闭（无服务、
 *      无密钥、无试点标识、无付费标志；PR29 评审 P1 的核心负面场景）。
 *   8. 负例：总开关为 1 但缺必填项时 config 期失败。
 *   9. 负例：profile 激活但总开关为空时 config 期失败（空镜像 fail-fast）。
 *  10. 内网地址冲突：对 base 与 base+handbook 两份合并结果跑
 *      check-compose-addresses.mjs（subnet 重叠/重复 + 同网络静态 IP 判重）。
 *  11. 评审 P1-3 负例：总开关为 1 + 全套配置 + PAID=1 但 COMPOSE_PROFILES
 *      为空时 config 期失败且点名 COMPOSE_PROFILES（x-a5-profile-gate 哨兵）；
 *      CLI --profile 不能满足哨兵——激活契约只认 .env 的 COMPOSE_PROFILES。
 *      （A5 密钥目录 bind 源的派生逻辑在 deploy/cloud/test-write-release-manifest.sh
 *      单独做行为级覆盖；本脚本断言渲染侧取值。）
 *  12. 预发渲染：同文件偏移参数产生完整隔离面（网络/端口/宿主路径），
 *      生产默认渲染不含任何预发值。
 *  13. 研学后端 PostgreSQL 切换三态（工作包 2-1）：关闭态空串+服务缺席+
 *      无 depends_on 硬绑；开启态精确连接串+只接 study-net+无宿主端口；
 *      开关语义合同（0/false/空格=开，空串=关）；密码缺失/COMPOSE_PROFILES
 *      为空两个 config 期负例；半激活形态（profile 不含 study-pg）钉死为
 *      「服务缺席+URL 非空」的如实失败。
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

/** deploy.sh / prepare-proof-env.py 明确自动生成的变量：.env.example 允许只以注释行说明。
 *  YX_*_IMAGE 一组是发布清单镜像变量：deploy.sh 每次部署重写 release-manifest.env 注入，
 *  不属于 .env 手工配置（见 deploy/cloud/README.md「发布清单」）。 */
const AUTO_GENERATED = new Set([
  'YX_BROWSER_PROOF_KEY',
  'YX_PLATFORM_CONFIG_TOKEN',
  'YX_RADAR_INTERNAL_TOKEN',
  'YX_BROWSER_TOKEN',
  'YX_BROWSER_PROXY_TOKEN',
  'YX_LITELLM_IMAGE',
  'YX_SPAWNER_IMAGE',
  'YX_RADAR_IMAGE',
  'YX_GATEWAY_FRONT_IMAGE',
  'YX_WEB_PROXY_IMAGE',
  'YX_BROWSER_IMAGE',
  'YX_STUDY_BACKEND_IMAGE',
  'YX_STUDY_PRESS_IMAGE',
  'YX_PHOTO_DECK_IMAGE',
  'YX_DOCKER_PROXY_IMAGE',
  'YX_A5_KEYDIR_BIND_SOURCE',
])

/**
 * 扫描 compose 文本里的变量引用：{ 变量名: 'required' | 'optional' }。
 * 递归解析嵌套展开（1-3 评审返修后 compose 大量使用
 * ${PIN:-${IMG:?...}}、${SW:+${KEY:?...}}、三层回退等复合形态，扁平正则
 * 会把内层 :? 吞进外层操作数而漏判必填）。
 *
 * 必填性规则：
 *   - 顶层出现 ${VAR} 裸引用或 ${VAR:?...} / ${VAR?...}：必填。
 *   - 顶层 ${VAR:-...} / ${VAR:+...}：可选。
 *   - 嵌套在 :+（alt）操作数里的展开是「有守卫的」——外层变量未设置时整段
 *     不求值，所以内层 :? 不构成无条件必填；内层 :- 也无约束。守卫会遗传给
 *     更深的嵌套。
 *   - 嵌套在 :-（default）操作数里的展开不被守卫：${PIN:-${IMG:?}} 里 IMG
 *     在 PIN 未设置时是必填的（这正是镜像钉回退链的形态）。
 *   - 同一变量只要有一处必填就算必填。
 */
export function scanVars(text) {
  const vars = new Map()
  const record = (name, kind) => {
    const prev = vars.get(name)
    if (prev === undefined || (prev === 'optional' && kind === 'required')) vars.set(name, kind)
  }
  const NAME_RE = /^[A-Za-z_][A-Za-z0-9_]*/

  function scanExpansions(s, start, end, guarded) {
    let i = start
    while (i < end) {
      if (s[i] === '$' && s[i + 1] === '{') {
        i = parseExpansion(s, i, end, guarded)
      } else {
        i++
      }
    }
  }

  /** 解析一处 ${...}，返回结束 } 之后的下标。 */
  function parseExpansion(s, open, end, guarded) {
    let i = open + 2
    const m = NAME_RE.exec(s.slice(i, end))
    const name = m ? m[0] : ''
    i += name.length
    // 操作符判定：优先两字符（:- :+ :?），再单字符（- + ?），再 }（裸引用）。
    let op = null
    const two = s.slice(i, i + 2)
    if (two === ':-' || two === ':+' || two === ':?') { op = two; i += 2 }
    else if (s[i] === '-' || s[i] === '+' || s[i] === '?') { op = s[i]; i += 1 }
    else if (s[i] === '}') { op = null }
    if (name) {
      const requiredOp = op === null || op === ':?' || op === '?'
      record(name, requiredOp && !guarded ? 'required' : 'optional')
    }
    if (op === null) return i + 1 // 裸引用：操作数为空，直接结束
    // 操作数扫描：嵌套 ${ 加深、} 减深，深度归零时本展开结束。
    const operandStart = i
    let depth = 0
    let operandEnd = end
    while (i < end) {
      if (s[i] === '$' && s[i + 1] === '{') { depth++; i += 2; continue }
      if (s[i] === '}') {
        if (depth === 0) { operandEnd = i; break }
        depth--; i++; continue
      }
      i++
    }
    // 递归扫描操作数：:+ 的操作数段是惰性的（外层未设置不求值）→ 有守卫；
    // :- 的操作数无守卫加成；:? 的消息文本里的展开无实际语义，但也按无守卫扫描
    //（compose 里没人往错误消息里塞展开，影响为零）。
    const innerGuarded = guarded || op === ':+' || op === '+'
    scanExpansions(s, operandStart, operandEnd, innerGuarded)
    return operandEnd + 1
  }

  scanExpansions(text, 0, text.length, false)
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
function composeConfig(files, envLines, cwd, extraArgs = []) {
  const dir = mkdtempSync(join(tmpdir(), 'yx-compose-check-'))
  const envFile = join(dir, 'check.env')
  writeFileSync(envFile, envLines.join('\n') + '\n', { mode: 0o600 })
  const args = []
  for (const f of files) args.push('-f', f)
  args.push(...extraArgs, '--env-file', envFile, 'config', '--no-env-resolution', '--format', 'json')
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

// ── 检查 4：结构断言——默认链真正关闭远程手册调用与 A5 试点 ─────────────
if (prod.status === 0) {
  let config
  try { config = JSON.parse(prod.stdout) } catch { config = null }
  if (!config) {
    fail('base 渲染输出不是 JSON——结构断言无法执行')
  } else {
    const structural = []
    if (config.services?.['handbook-render']) structural.push('base 渲染结果里仍有 handbook-render 服务')
    // A5 试点（2026-12-21 并入 base，profile 门控）：默认渲染不允许携带两个 a5 服务，
    // 且接线变量必须全部为空——非空就意味着默认链开始跑试点/收费路径。
    if (config.services?.['a5-renderer']) structural.push('base 默认渲染结果里出现 a5-renderer 服务——profile 门控失效')
    if (config.services?.['a5-volume-init']) structural.push('base 默认渲染结果里出现 a5-volume-init 服务——profile 门控失效')
    const spawnerEnv = config.services?.spawner?.environment ?? {}
    if ('YX_HANDBOOK_RENDER_BASE' in spawnerEnv) structural.push(`base 的 spawner 仍注入 YX_HANDBOOK_RENDER_BASE（值：${spawnerEnv.YX_HANDBOOK_RENDER_BASE || '空'}）——默认链必须完全不带手册配置`)
    if ('YX_HANDBOOK_ADMIN_TOKEN' in spawnerEnv) structural.push('base 的 spawner 仍注入 YX_HANDBOOK_ADMIN_TOKEN——默认链必须完全不带手册配置')
    for (const key of ['YX_STUDENT_A5_BROWSER_PROOF_KEY', 'YX_STUDENT_A5_PILOT_USER_ID', 'YX_INSTANCE_CANARY_USER_ID', 'YX_INSTANCE_CANARY_IMAGE_ID']) {
      if (spawnerEnv[key]) structural.push(`默认渲染 spawner 的 ${key} 非空（${spawnerEnv[key]}）——默认链必须关闭 A5 试点`)
    }
    const gatewayEnv = config.services?.['gateway-front']?.environment ?? {}
    for (const key of ['YX_STUDENT_A5_PILOT_USER_ID', 'YX_STUDENT_A5_RECEIPTS_ROOT', 'YX_STUDENT_A5_DISPATCH_SECRET']) {
      if (gatewayEnv[key]) structural.push(`默认渲染 gateway-front 的 ${key} 非空（${gatewayEnv[key]}）——gateway 配置校验会启动即崩，且默认链必须关闭 A5 试点`)
    }
    const backendEnv = config.services?.['study-backend']?.environment ?? {}
    if (backendEnv.YX_STUDENT_A5_PAID_PILOT_ON && backendEnv.YX_STUDENT_A5_PAID_PILOT_ON !== '0') {
      structural.push(`默认渲染 study-backend 的 YX_STUDENT_A5_PAID_PILOT_ON=${backendEnv.YX_STUDENT_A5_PAID_PILOT_ON}——付费路径默认必须关闭`)
    }
    for (const key of ['YX_STUDENT_A5_DRAFT_TENANT', 'YX_STUDENT_A5_PILOT_INSTANCE_ID', 'YX_STUDENT_A5_BROWSER_PROOF_KEY', 'YX_STUDENT_A5_DISPATCH_SECRET']) {
      if (backendEnv[key]) structural.push(`默认渲染 study-backend 的 ${key} 非空——默认链必须关闭 A5 试点`)
    }
    if (structural.length) {
      for (const s of structural) fail(s)
    } else {
      ok('结构断言：base 无 handbook-render / a5 服务，spawner 无手册配置，A5 注入默认全空且付费开关为 0')
    }
    // 发布清单插值链：每个服务的 image 都必须渲染出非空值——空 image 意味着
    // 清单变量链断了，容器起不来却能在 config 层面蒙混过关。
    const imageless = []
    for (const [name, svc] of Object.entries(config.services ?? {})) {
      if (!svc.image) imageless.push(name)
    }
    if (imageless.length) {
      fail(`渲染结果里这些服务没有 image 字段或为空：${imageless.join('、')}——发布清单插值链不完整`)
    } else {
      ok('发布清单插值：全部服务渲染出非空 image（含镜像变量金丝雀）')
    }
    const ink = config.services?.ink59
    const caddyEnv = config.services?.caddy?.environment ?? {}
    const inkProblems = []
    if (!ink) inkProblems.push('base 渲染结果缺少 ink59 服务')
    else {
      const networks = ink.networks ? Object.keys(ink.networks) : []
      if (!networks.includes('egress-net')) inkProblems.push(`ink59 未接入 egress-net：${networks.join('、') || '无网络'}`)
    }
    if (caddyEnv.INK59_UPSTREAM !== 'ink59:42858') {
      inkProblems.push(`caddy 默认 INK59_UPSTREAM 不是 ink59:42858：${caddyEnv.INK59_UPSTREAM ?? '缺失'}`)
    }
    if (inkProblems.length) {
      for (const problem of inkProblems) fail(problem)
    } else {
      ok('水墨路由：ink59 服务在 egress-net，caddy 默认上游 ink59:42858')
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

// ── 检查 6：A5 试点 profile——激活接线渲染正确（含嵌套回退与镜像钉）──────
// 证据链：总开关 YX_A5_PILOT_ON=1 + profile 门控打开后两个 a5 服务在场，
// 三个常驻服务拿到试点接线；嵌套回退（YX_A5_* 优先、旧键名兜底）与镜像钉
// 覆盖链按原 overlay 语义解析。
if (prod.status === 0) {
  const a5Lines = [
    ...prodEnvLines,
    'YX_A5_PILOT_ON=1',
    'YX_A5_PILOT_TENANT_ID=t_ci0000000000001',
    'YX_A5_PILOT_INSTANCE_ID=inst_ci000000000000001',
    'YX_A5_PILOT_USER_ID=ci-pilot-user',
    'YX_A5_INSTANCE_IMAGE_ID=sha256:cipilotimageid',
    'YX_A5_BROWSER_PROOF_KEY=ci-placeholder-a5-proof',  // gitleaks:allow —— CI 渲染占位值，不是密钥
    'YX_A5_DISPATCH_SECRET=ci-placeholder-a5-dispatch',  // gitleaks:allow —— CI 渲染占位值，不是密钥
    'YX_A5_HOST_VIRTUAL_KEY_DIR=/ci/a5keys',
    'YX_A5_RENDERER_IMAGE=ci-a5-renderer:tested',
  ]
  // 激活契约是 .env 里的 COMPOSE_PROFILES=a5-pilot（第三轮评审返修）：
  // CLI --profile 对 compose 插值不可见，会被 x-a5-profile-gate 哨兵拦下，
  // 所以正例必须用 env-file 路径渲染——这也是生产唯一受支持的激活形态。
  const a5 = composeConfig([BASE], [...a5Lines, 'COMPOSE_PROFILES=a5-pilot'], cloudDir)
  if (a5.status !== 0) {
    fail(`A5 试点 profile 渲染失败（docker compose config 退出 ${a5.status}）：\n${(a5.stderr || '').split('\n').slice(0, 8).join('\n')}`)
  } else {
    let a5Config
    try { a5Config = JSON.parse(a5.stdout) } catch { a5Config = null }
    const problems = []
    if (!a5Config) {
      problems.push('渲染输出不是 JSON')
    } else {
      if (!a5Config.services?.['a5-renderer']) problems.push('profile 渲染缺 a5-renderer')
      if (!a5Config.services?.['a5-volume-init']) problems.push('profile 渲染缺 a5-volume-init')
      if (a5Config.services?.['a5-renderer']?.image !== 'ci-a5-renderer:tested') {
        problems.push(`a5-renderer 镜像没有取到 YX_A5_RENDERER_IMAGE（实际：${a5Config.services?.['a5-renderer']?.image}）`)
      }
      const spawnerEnv = a5Config.services?.spawner?.environment ?? {}
      if (spawnerEnv.YX_STUDENT_A5_BROWSER_PROOF_KEY !== 'ci-placeholder-a5-proof') problems.push('spawner 的 A5 证明密钥没有从 YX_A5_BROWSER_PROOF_KEY 解析')
      if (spawnerEnv.YX_STUDENT_A5_PILOT_USER_ID !== 'ci-pilot-user') problems.push('spawner 的试点用户没有从 YX_A5_PILOT_USER_ID 解析')
      if (spawnerEnv.YX_INSTANCE_CANARY_USER_ID !== 'ci-pilot-user') problems.push('spawner 金丝雀用户没有回退到 YX_A5_PILOT_USER_ID（原 overlay 语义）')
      if (spawnerEnv.YX_INSTANCE_CANARY_IMAGE_ID !== 'sha256:cipilotimageid') problems.push('spawner 金丝雀镜像没有回退到 YX_A5_INSTANCE_IMAGE_ID（原 overlay 语义）')
      const gatewayEnv = a5Config.services?.['gateway-front']?.environment ?? {}
      if (gatewayEnv.YX_STUDENT_A5_RECEIPTS_ROOT !== '/var/lib/yx-a5-receipts') problems.push('gateway-front 的回执根路径没有随总开关条件展开')
      if (gatewayEnv.YX_STUDENT_A5_DISPATCH_SECRET !== 'ci-placeholder-a5-dispatch') problems.push('gateway-front 没拿到 A5 派发密钥')
      const backendEnv = a5Config.services?.['study-backend']?.environment ?? {}
      if (backendEnv.YX_STUDENT_A5_DRAFT_TENANT !== 't_ci0000000000001') problems.push('study-backend 没拿到试点租户')
      if (backendEnv.YX_STUDENT_A5_PILOT_INSTANCE_ID !== 'inst_ci000000000000001') problems.push('study-backend 没拿到试点实例')
      if (backendEnv.YX_STUDENT_A5_BROWSER_PROOF_KEY !== 'ci-placeholder-a5-proof') problems.push('study-backend 没拿到 A5 证明密钥')
      if (backendEnv.YX_STUDENT_A5_RENDER_SOCKET !== '/run/student-a5/renderer.sock') problems.push('study-backend 的渲染 socket 常数没有随总开关注入')
      const backendBinds = JSON.stringify(a5Config.services?.['study-backend']?.volumes ?? [])
      // 评审返修（P1-1）：bind 源不再是 YX_A5_HOST_VIRTUAL_KEY_DIR 直读，
      // 而是清单派生的 YX_A5_KEYDIR_BIND_SOURCE（CI 占位值代表「激活态已
      // 派生真实目录」——派生本身由 write-release-manifest 的专项测试覆盖）。
      if (!backendBinds.includes('ci-placeholder-YX_A5_KEYDIR_BIND_SOURCE')) problems.push('study-backend 的虚拟密钥 bind 源没有取清单派生变量 YX_A5_KEYDIR_BIND_SOURCE')
      // 付费开关负例：不注入 YX_STUDENT_A5_PAID_PILOT_ON=1，渲染值必须是 0。
      if (backendEnv.YX_STUDENT_A5_PAID_PILOT_ON !== '0') {
        problems.push(`未配置时 YX_STUDENT_A5_PAID_PILOT_ON 居然为 ${backendEnv.YX_STUDENT_A5_PAID_PILOT_ON ?? '空'}——付费路径必须默认关闭`)
      }
      // 镜像钉覆盖链（评审 P1 恢复）：钉变量设了就必须被采用。
      const pinLines = [
        ...a5Lines,
        'YX_A5_SPAWNER_IMAGE=ci-pin:spawner',
        'YX_A5_GATEWAY_IMAGE=ci-pin:gateway',
        'YX_A5_STUDY_BACKEND_IMAGE=ci-pin:backend',
      ]
      const pinned = composeConfig([BASE], [...pinLines, 'COMPOSE_PROFILES=a5-pilot'], cloudDir)
      if (pinned.status !== 0) {
        problems.push(`镜像钉渲染失败：${(pinned.stderr || '').split('\n')[0]}`)
      } else {
        let pinConfig
        try { pinConfig = JSON.parse(pinned.stdout) } catch { pinConfig = null }
        if (pinConfig?.services?.spawner?.image !== 'ci-pin:spawner') problems.push(`spawner 镜像钉未生效（实际：${pinConfig?.services?.spawner?.image}）`)
        if (pinConfig?.services?.['gateway-front']?.image !== 'ci-pin:gateway') problems.push('gateway-front 镜像钉未生效')
        if (pinConfig?.services?.['study-backend']?.image !== 'ci-pin:backend') problems.push('study-backend 镜像钉未生效')
      }
      // 无钉时三个服务必须回退到发布清单批次镜像。
      const batchImages = {
        spawner: a5Config.services?.spawner?.image,
        'gateway-front': a5Config.services?.['gateway-front']?.image,
        'study-backend': a5Config.services?.['study-backend']?.image,
      }
      for (const [svc, img] of Object.entries(batchImages)) {
        if (!img || !img.startsWith('ci-placeholder-YX_')) problems.push(`${svc} 无钉时没有回退到发布清单镜像（实际：${img}）`)
      }
    }
    if (problems.length) {
      for (const p of problems) fail(`A5 试点 profile 结构断言失败：${p}`)
    } else {
      ok('A5 试点 profile：渲染通过，a5 服务在场，接线/嵌套回退/旧键兜底/镜像钉覆盖链全部正确，付费默认关闭')
    }
  }
}

// ── 检查 7：评审场景——.env 带全套 A5 值但总开关为空时的默认链 ─────────
// PR29 评审 P1 的核心场景：运维把 A5 变量并入 .env 后忘了开总开关（或根本
// 没打算开），默认链必须仍然「如实关闭」——渲染通过、a5 服务不在场、
// 三个常驻服务的容器环境看不到任何密钥/试点标识/付费标志。
if (prod.status === 0) {
  const configuredNoSwitch = [
    ...prodEnvLines,
    'YX_A5_PILOT_TENANT_ID=t_ci0000000000001',
    'YX_A5_PILOT_INSTANCE_ID=inst_ci000000000000001',
    'YX_A5_PILOT_USER_ID=ci-pilot-user',
    'YX_A5_INSTANCE_IMAGE_ID=sha256:cipilotimageid',
    'YX_A5_BROWSER_PROOF_KEY=ci-placeholder-a5-proof',  // gitleaks:allow —— CI 渲染占位值，不是密钥
    'YX_A5_DISPATCH_SECRET=ci-placeholder-a5-dispatch',  // gitleaks:allow —— CI 渲染占位值，不是密钥
    'YX_A5_HOST_VIRTUAL_KEY_DIR=/ci/a5keys',
    'YX_A5_RENDERER_IMAGE=ci-a5-renderer:tested',
    'YX_STUDENT_A5_PAID_PILOT_ON=1',
  ]
  const noSwitch = composeConfig([BASE], configuredNoSwitch, cloudDir)
  if (noSwitch.status !== 0) {
    fail(`「全套 A5 配置但总开关为空」场景渲染失败（docker compose config 退出 ${noSwitch.status}）——默认链必须照常可用：\n${(noSwitch.stderr || '').split('\n').slice(0, 6).join('\n')}`)
  } else {
    let cfg
    try { cfg = JSON.parse(noSwitch.stdout) } catch { cfg = null }
    const problems = []
    if (!cfg) {
      problems.push('渲染输出不是 JSON')
    } else {
      if (cfg.services?.['a5-renderer'] || cfg.services?.['a5-volume-init']) problems.push('无开关无 profile 却渲染出 a5 服务')
      const spawnerEnv = cfg.services?.spawner?.environment ?? {}
      const gatewayEnv = cfg.services?.['gateway-front']?.environment ?? {}
      const backendEnv = cfg.services?.['study-backend']?.environment ?? {}
      const leakNeedles = ['ci-placeholder-a5-proof', 'ci-placeholder-a5-dispatch', 'ci-pilot-user', 't_ci0000000000001', 'inst_ci000000000000001', 'sha256:cipilotimageid']
      for (const [svc, env] of [['spawner', spawnerEnv], ['gateway-front', gatewayEnv], ['study-backend', backendEnv]]) {
        for (const [key, value] of Object.entries(env)) {
          if (!key.startsWith('YX_STUDENT_A5') && !key.startsWith('YX_INSTANCE_CANARY') && key !== 'YX_A5_KEYDIR_CHECK') continue
          if (value) problems.push(`${svc} 的 ${key} 在总开关为空时非空（${String(value).slice(0, 40)}）——付费接线穿透了总开关`)
        }
        const joined = Object.values(env).join(' ')
        for (const needle of leakNeedles) {
          if (joined.includes(needle)) problems.push(`${svc} 环境泄露了试点值 ${needle.slice(0, 30)}——总开关门控失效`)
        }
      }
      // 金丝雀验证场景本身有意义：输入确实带了全套值（防止 env 拼装出错导致假阳性）。
      if (!configuredNoSwitch.some(l => l.startsWith('YX_A5_BROWSER_PROOF_KEY=ci-'))) {
        problems.push('场景输入没有正确携带 A5 密钥——金丝雀失效')
      }
      // 评审 P1-1 核心负例：总开关为空时 bind 源绝不允许是 .env 里的真实密钥目录。
      // CI 用占位值模拟「write-release-manifest.sh 在关闭态派生占位目录」，
      // 同时断言真实目录字符串不出现在任何挂载里。
      const bindsJson = JSON.stringify(cfg.services?.['study-backend']?.volumes ?? [])
      if (bindsJson.includes('/ci/a5keys')) {
        problems.push('总开关为空时 study-backend 仍绑定 .env 的真实密钥目录——挂载面穿透总开关（评审 P1-1）')
      }
      if (!bindsJson.includes('ci-placeholder-YX_A5_KEYDIR_BIND_SOURCE')) {
        problems.push('关闭态 bind 源没有取清单派生占位值——write-release-manifest.sh 的关闭态派生可能断链')
      }
    }
    if (problems.length) {
      for (const p of problems) fail(`「全套配置无开关」场景断言失败：${p}`)
    } else {
      ok('评审场景：全套 A5 配置但总开关为空时默认链完全关闭（无服务、无密钥、无试点标识、无付费标志）')
    }
  }
}

// ── 检查 8：评审场景——总开关为 1 但缺必填项时 config 期失败 ────────────
if (prod.status === 0) {
  const missingRenderer = [...prodEnvLines, 'YX_A5_PILOT_ON=1', 'COMPOSE_PROFILES=a5-pilot']
  const bad = composeConfig([BASE], missingRenderer, cloudDir)
  if (bad.status === 0) {
    fail('负例失败：总开关为 1 但全部必填项缺失时渲染居然通过——config 期硬门槛失效')
  } else if (!`${bad.stderr}`.includes('a5-pilot') && !`${bad.stderr}`.includes('YX_A5')) {
    fail(`负例的错误信息没有指向缺失的试点变量：${(bad.stderr || '').split('\n')[0]}`)
  } else {
    ok('负例：总开关为 1 但缺必填项时 config 期按预期失败（缺失信息指向具体变量）')
  }
}

// ── 检查 9：评审场景——profile 激活但总开关为空时 config 期失败 ─────────
// 防止 COMPOSE_PROFILES 误激活后哨兵镜像到启动期才暴露（评审 P1c）：
// 总开关为空时 a5 镜像展开为空串，compose 在 config 期报 invalid compose project。
// 两个激活路径都测：env-file（生产契约）与 CLI --profile（运维手滑路径）。
if (prod.status === 0) {
  const envProfileNoSwitch = composeConfig([BASE], [...prodEnvLines, 'COMPOSE_PROFILES=a5-pilot'], cloudDir)
  if (envProfileNoSwitch.status === 0) {
    fail('负例失败：.env 里 COMPOSE_PROFILES=a5-pilot 但总开关为空时渲染居然通过——意外激活路径没有 fail-fast')
  } else {
    ok('负例：env-file 激活 profile 但总开关为空时 config 期按预期失败（空镜像触发 invalid compose project）')
  }
  const cliProfileNoSwitch = composeConfig([BASE], prodEnvLines, cloudDir, ['--profile', 'a5-pilot'])
  if (cliProfileNoSwitch.status === 0) {
    fail('负例失败：CLI --profile 激活但总开关为空时渲染居然通过')
  } else {
    ok('负例：CLI --profile 激活但总开关为空时 config 期按预期失败')
  }
}

// ── 检查 11：评审 P1-3 负例——总开关为 1 但 profile 未激活时 config 期失败 ──
// 「双层闸门缺一不可」必须是真的：开关=1 而 COMPOSE_PROFILES 为空时
// x-a5-profile-gate 哨兵在 config 期报错，付费路由连注册的机会都没有。
// 同时验证 CLI --profile 不能满足哨兵（对插值不可见）——激活契约因此
// 只能走 .env 的 COMPOSE_PROFILES，README 的步骤与此一致。
if (prod.status === 0) {
  // 真实运维形态（评审场景 09）：全套试点配置都在 .env，只缺 profile 激活——
  // 此时哨兵必须是唯一失败源，错误必须点名 COMPOSE_PROFILES。
  const fullA5 = [
    ...prodEnvLines,
    'YX_A5_PILOT_ON=1',
    'YX_A5_PILOT_TENANT_ID=t_ci0000000000001',
    'YX_A5_PILOT_INSTANCE_ID=inst_ci000000000000001',
    'YX_A5_PILOT_USER_ID=ci-pilot-user',
    'YX_A5_INSTANCE_IMAGE_ID=sha256:cipilotimageid',
    'YX_A5_BROWSER_PROOF_KEY=ci-placeholder-a5-proof',  // gitleaks:allow —— CI 渲染占位值，不是密钥
    'YX_A5_DISPATCH_SECRET=ci-placeholder-a5-dispatch',  // gitleaks:allow —— CI 渲染占位值，不是密钥
    'YX_A5_HOST_VIRTUAL_KEY_DIR=/ci/a5keys',
    'YX_A5_RENDERER_IMAGE=ci-a5-renderer:tested',
    'YX_STUDENT_A5_PAID_PILOT_ON=1',
  ]
  const onNoProfile = composeConfig([BASE], fullA5, cloudDir)
  if (onNoProfile.status === 0) {
    fail('负例失败：总开关为 1 全套配置但 COMPOSE_PROFILES 为空时渲染居然通过——profile 不是硬门（评审 P1-3）')
  } else if (!`${onNoProfile.stderr}`.includes('COMPOSE_PROFILES')) {
    fail(`开关=1 无 profile 的错误没有点名 COMPOSE_PROFILES：${(onNoProfile.stderr || '').split('\n')[0]}`)
  } else {
    ok('负例：开关=1+全套配置+PAID=1 但 profile 未激活时 config 期失败且点名 COMPOSE_PROFILES（评审 P1-3 硬门）')
  }
  const onCliProfile = composeConfig([BASE], fullA5, cloudDir, ['--profile', 'a5-pilot'])
  if (onCliProfile.status === 0) {
    fail('负例失败：总开关为 1 + CLI --profile 渲染居然通过——CLI 标志不应能满足 profile 硬门（激活契约只认 .env COMPOSE_PROFILES）')
  } else {
    ok('负例：CLI --profile 不满足 profile 硬门（插值不可见），激活契约只认 .env COMPOSE_PROFILES')
  }
}

// ── 检查 10：base 内网地址冲突（subnet + 静态 IP）───────────────────────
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

// ── 检查 12：预发（staging）渲染——同文件偏移参数产生完整隔离面 ─────────
// 工作包 1-5：预发是同一个 compose 文件 + .env.staging 偏移变量的第二个
// compose 项目（不加 overlay）。这里断言偏移变量真的产生隔离：
//   网络名/子网/静态 IP 全部偏移；caddy 绑回环且端口段不撞生产；
//   env_file/卷宿主路径指向预发宿主树；spawner 实例网络随前缀走。
// 同时反向断言生产默认渲染不含任何预发值（默认值保生产逐字节不变）。
if (prod.status === 0) {
  let prodCfg
  try { prodCfg = JSON.parse(prod.stdout) } catch { prodCfg = null }
  // 反向金丝雀：生产渲染里隔离变量必须取默认值（证明默认值保生产形态）。
  const prodProblems = []
  if (prodCfg) {
    const nets = Object.keys(prodCfg.networks ?? {})
    if (nets.some(n => n.includes('staging'))) prodProblems.push(`生产渲染网络名混入 staging：${nets.join(',')}`)
    const spawnerEnv = prodCfg.services?.spawner?.environment ?? {}
    if (spawnerEnv.YX_INSTANCE_NETWORK && spawnerEnv.YX_INSTANCE_NETWORK !== 'yx-tenant-net') {
      prodProblems.push(`生产渲染 spawner 实例网络不是 yx-tenant-net：${spawnerEnv.YX_INSTANCE_NETWORK}`)
    }
    const caddyPorts = JSON.stringify(prodCfg.services?.caddy?.ports ?? [])
    if (!caddyPorts.includes('443') || !caddyPorts.includes('9500')) {
      prodProblems.push(`生产渲染 caddy 端口不是默认 443/9500：${caddyPorts.slice(0, 120)}`)
    }
    const litellmPorts = JSON.stringify(prodCfg.services?.litellm?.ports ?? [])
    if (!litellmPorts.includes('9511')) {
      prodProblems.push(`生产渲染 litellm 管理面端口不是 9511：${litellmPorts.slice(0, 120)}`)
    }
    const volumesJson = JSON.stringify(prodCfg.services?.spawner?.volumes ?? [])
    if (!volumesJson.includes('/etc/yx') && !volumesJson.includes('etc/yx')) {
      prodProblems.push('生产渲染 spawner 没有挂载 /etc/yx——宿主配置路径默认值可能漂移')
    }
    // P2-2 反向金丝雀：litellm 的 config/hooks 挂载默认值必须是仓库 ../gateway
    // （与偏移前逐字节同形态）——若默认值漂移，生产部署链会被静默改写。
    const litellmVolumes = JSON.stringify(prodCfg.services?.litellm?.volumes ?? [])
    if (!litellmVolumes.includes('gateway/litellm-config.yaml') || !litellmVolumes.includes('gateway/hooks')) {
      prodProblems.push(`生产渲染 litellm 没有挂载仓库 ../gateway 的 config/hooks：${litellmVolumes.slice(0, 200)}`)
    }
    // 注意：不能对 bind 源路径做「含 staging 即泄漏」断言——校验机的工作目录
    // 可能本身就叫 wp-1-5-staging 之类，绝对路径天然含该子串（实证踩过）。
    // 预发泄漏的可靠信号是 /var/lib/yx-staging 前缀（预发宿主树根），单独断言它。
    if (litellmVolumes.includes('/var/lib/yx-staging')) {
      prodProblems.push('生产渲染 litellm 挂载混入预发宿主树路径')
    }
  }
  if (prodProblems.length) {
    for (const p of prodProblems) fail(`生产默认渲染回归：${p}`)
  } else {
    ok('生产默认渲染：隔离变量全部取默认值（网络/端口/宿主路径与偏移前逐字节同形态）')
  }

  // 正向：staging 变量集渲染
  const stagingLines = [
    ...prodEnvLines,
    'YX_NET_PREFIX=yx-staging',
    'YX_TENANT_IPBASE=172.32.41',
    'YX_CADDY_PORTMAP=127.0.0.1:19500:9500',
    'YX_CADDY_RELAY_PORTMAP=127.0.0.1:19443:9500',
    'YX_LITELLM_ADMIN_PORT=19511',
    'YX_INSTANCE_PUBLIC_PORT=19500',
    'YX_LITELLM_CONTAINER_NAME=yx-staging-litellm-1',
    'YX_HOST_ETC=/var/lib/yx-staging/etc',
    'YX_HOST_INSPIRATION=/var/lib/yx-staging/inspiration-mirror',
    'YX_HOST_GATEWAY_DIR=/var/lib/yx-staging/gateway',
  ]
  const stg = composeConfig([BASE], stagingLines, cloudDir)
  if (stg.status !== 0) {
    fail(`预发变量集渲染失败（docker compose config 退出 ${stg.status}）：\n${(stg.stderr || '').split('\n').slice(0, 8).join('\n')}`)
  } else {
    let stgCfg
    try { stgCfg = JSON.parse(stg.stdout) } catch { stgCfg = null }
    const problems = []
    if (!stgCfg) {
      problems.push('渲染输出不是 JSON')
    } else {
      // 网络：四张网全部带 yx-staging- 前缀且生产网名完全缺席
      const nets = Object.keys(stgCfg.networks ?? {})
      const netNames = nets.map(n => stgCfg.networks[n].name ?? n)
      for (const want of ['yx-staging-tenant-net', 'yx-staging-egress-net', 'yx-staging-spawner-net', 'yx-staging-litellm-net', 'yx-staging-study-net']) {
        if (!netNames.includes(want)) problems.push(`预发渲染缺网络 ${want}（实际：${netNames.join(',')}）`)
      }
      for (const leak of ['yx-tenant-net', 'yx-egress-net', 'yx-spawner-net', 'yx-litellm-net', 'yx-study-net']) {
        if (netNames.includes(leak)) problems.push(`预发渲染混入生产网络 ${leak}——隔离失效`)
      }
      // 子网与静态 IP 偏移
      const tenantNet = stgCfg.networks?.['tenant-net']
      const subnet = tenantNet?.ipam?.config?.[0]?.subnet ?? ''
      if (subnet !== '172.32.41.0/24') problems.push(`预发 tenant-net 子网不是 172.32.41.0/24（实际：${subnet}）`)
      const gwIp = stgCfg.services?.['gateway-front']?.networks?.['tenant-net']?.ipv4_address
      if (gwIp !== '172.32.41.10') problems.push(`预发 gateway-front 静态 IP 不是 172.32.41.10（实际：${gwIp}）`)
      // 端口：caddy 全绑回环 + 19500/19443；litellm 管理面 19511
      const caddyPorts = JSON.stringify(stgCfg.services?.caddy?.ports ?? [])
      if (!caddyPorts.includes('19500') || !caddyPorts.includes('19443')) problems.push(`预发 caddy 端口不含 19500/19443：${caddyPorts.slice(0, 150)}`)
      if (!caddyPorts.includes('127.0.0.1')) problems.push(`预发 caddy 未绑回环——预发绝不能占公网端口：${caddyPorts.slice(0, 150)}`)
      const litellmPorts = JSON.stringify(stgCfg.services?.litellm?.ports ?? [])
      if (!litellmPorts.includes('19511')) problems.push(`预发 litellm 管理面端口不是 19511：${litellmPorts.slice(0, 120)}`)
      // 宿主路径：env_file 与卷全部指向预发宿主树
      const litellmEnvFile = JSON.stringify(stgCfg.services?.litellm?.env_file ?? '')
      if (!litellmEnvFile.includes('/var/lib/yx-staging/etc/provider-upstream.env')) problems.push(`预发 litellm env_file 不在预发宿主树：${litellmEnvFile.slice(0, 150)}`)
      if (litellmEnvFile.includes('/etc/yx/provider-upstream.env')) problems.push('预发 litellm 仍读生产 /etc/yx/provider-upstream.env——真实上游密钥穿透隔离')
      // P2-2：litellm 的 config/hooks 必须挂预发宿主树副本（管理台改价写副本即生效），
      // 不再读仓库 ../gateway（那种形态下改价报告成功但运行配置不变，假成功）。
      const litellmVolumes = JSON.stringify(stgCfg.services?.litellm?.volumes ?? [])
      if (!litellmVolumes.includes('/var/lib/yx-staging/gateway/litellm-config.yaml') || !litellmVolumes.includes('/var/lib/yx-staging/gateway/hooks')) {
        problems.push(`预发 litellm 未挂预发宿主树的 config/hooks 副本：${litellmVolumes.slice(0, 200)}`)
      }
      const spawnerVolumes = JSON.stringify(stgCfg.services?.spawner?.volumes ?? [])
      if (!spawnerVolumes.includes('/var/lib/yx-staging/etc')) problems.push('预发 spawner 宿主配置路径未偏移')
      if (!spawnerVolumes.includes('/var/lib/yx-staging/gateway')) problems.push('预发 spawner 定价双写目录未偏移——会改写生产网关配置')
      // spawner 实例网络与 litellm 容器名随项目走
      const spawnerEnv = stgCfg.services?.spawner?.environment ?? {}
      if (spawnerEnv.YX_INSTANCE_NETWORK !== 'yx-staging-tenant-net') problems.push(`预发 spawner 实例网络不是 yx-staging-tenant-net（实际：${spawnerEnv.YX_INSTANCE_NETWORK}）`)
      if (spawnerEnv.YX_LITELLM_CONTAINER !== 'yx-staging-litellm-1') problems.push(`预发 spawner 定价容器名未偏移（实际：${spawnerEnv.YX_LITELLM_CONTAINER}）`)
      if (spawnerEnv.YX_INSTANCE_PUBLIC_PORT !== '19500') problems.push(`预发实例公开端口不是 19500（实际：${spawnerEnv.YX_INSTANCE_PUBLIC_PORT}）`)
      // 实例直连地址随 IPBASE 走
      if (!`${spawnerEnv.YX_INSTANCE_GATEWAY_BASE_URL ?? ''}`.includes('172.32.41.10')) problems.push(`预发实例网关地址未偏移（实际：${spawnerEnv.YX_INSTANCE_GATEWAY_BASE_URL}）`)
    }
    if (problems.length) {
      for (const p of problems) fail(`预发渲染断言失败：${p}`)
    } else {
      ok('预发渲染：网络/子网/端口/宿主路径/实例接线全部偏移，生产值零泄漏——同文件偏移成立')
    }
    // 预发内网地址同样不能冲突
    const stgSubnets = checkJsonText(stg.stdout)
    if (stgSubnets.ok === false) {
      fail(`预发渲染内网地址冲突：${stgSubnets.conflicts.map(c => c.kind).join('、')}`)
    } else if (stgSubnets.ok === true) {
      ok('预发渲染内网地址无冲突')
    }
  }
}

// ── 检查 13：研学后端 PostgreSQL 切换三态（工作包 2-1）─────────────────
// 合同（负责人裁决，逐条核对）：
//   a) DATABASE_URL 惰性开关：${YX_STUDY_PG_ON:+postgresql://study:${...}@study-pg:5432/study}
//      ——密码缺失时内层 :? 报错；关闭态渲染为空串（后端 falsy=JSONL 模式），
//      绝不把字面空串之外的未展开文本传进后端。
//   b) 「关」只认未设置或空串——0/false/空格都是「开」。
//   c) study-pg 不得成为关闭态硬依赖：study-backend 对 study-pg 无任何
//      depends_on；profile 门控使关闭态服务不在场。
//   d) 半激活（开关在场但 profile 不含 study-pg）时，后端拿到非空 URL 而
//      服务缺席——如实启动失败是设计行为，CI 把这个形态钉成「恰好如此」，
//      防止有人「修好」成静默回落。
if (prod.status === 0) {
  let prodCfg
  try { prodCfg = JSON.parse(prod.stdout) } catch { prodCfg = null }
  const pgProblems = []
  if (!prodCfg) {
    pgProblems.push('渲染输出不是 JSON')
  } else {
    // (a) 关闭态：study-pg 不在场、后端 DATABASE_URL 精确为空串、无 depends_on 硬绑
    if (prodCfg.services?.['study-pg']) pgProblems.push('默认（关闭）渲染里出现 study-pg 服务——profile 门控失效')
    const backendEnv = prodCfg.services?.['study-backend']?.environment ?? {}
    if (backendEnv.DATABASE_URL !== '') {
      pgProblems.push(`关闭态 study-backend 的 DATABASE_URL 不是空串（实际：${JSON.stringify(backendEnv.DATABASE_URL)?.slice(0, 80)}）——空串是 JSONL 模式的唯一合法形态，字面量/未展开文本/缺席都算回归`)
    }
    const backendDeps = Object.keys(prodCfg.services?.['study-backend']?.depends_on ?? {})
    if (backendDeps.includes('study-pg')) pgProblems.push('study-backend 对 study-pg 有 depends_on——关闭态硬依赖违反合同（生死线）')
    const backendNets = Object.keys(prodCfg.services?.['study-backend']?.networks ?? {})
    if (!backendNets.includes('study-net')) pgProblems.push('study-backend 未接入 study-net')
    if (!prodCfg.networks?.['study-net'] && !Object.keys(prodCfg.networks ?? {}).some(n => n.includes('study'))) {
      pgProblems.push('渲染结果里没有 study-net 网络')
    }
    // 关闭态下 compose 渲染会裁掉「只被缺席服务引用」的卷（2026-12-22 实证：
    // study-pgdata 只在 profile 激活态出现）。这是渲染裁剪，不是卷丢失——
    // docker 卷的实际存亡从不由 config 决定；开启态必须在场（开启态断言另行覆盖）。
    if ((prodCfg.volumes ?? {})['study-pgdata']) pgProblems.push('关闭态渲染结果里出现 study-pgdata 卷——引用裁剪形态漂移，请复核 compose 版本语义')

  }
  if (pgProblems.length) {
    for (const p of pgProblems) fail(`PG 切换关闭态断言失败：${p}`)
  } else {
    ok('PG 切换关闭态：study-pg 缺席、DATABASE_URL 精确空串、无 depends_on 硬绑、study-net/卷声明在场')
  }

  // 开启态（合同三件套：开关非空 + profile 含 study-pg + URL 安全密码）
  const pgOnLines = [
    ...prodEnvLines,
    'YX_STUDY_PG_ON=1',
    'YX_STUDY_PG_PASSWORD={{SECRET_ja4hjtuh}}',  // gitleaks:allow —— CI 渲染占位值，不是密钥
    'COMPOSE_PROFILES=study-pg',
  ]
  const pgOn = composeConfig([BASE], pgOnLines, cloudDir)
  if (pgOn.status !== 0) {
    fail(`PG 切换开启态渲染失败（docker compose config 退出 ${pgOn.status}）：\n${(pgOn.stderr || '').split('\n').slice(0, 8).join('\n')}`)
  } else {
    let onCfg
    try { onCfg = JSON.parse(pgOn.stdout) } catch { onCfg = null }
    const problems = []
    if (!onCfg) {
      problems.push('渲染输出不是 JSON')
    } else {
      const pgSvc = onCfg.services?.['study-pg']
      if (!pgSvc) {
        problems.push('开启态渲染没有 study-pg 服务——COMPOSE_PROFILES=study-pg 没有激活 profile')
      } else {
        const pgEnv = pgSvc.environment ?? {}
        if (pgEnv.POSTGRES_PASSWORD !== '{{SECRET_ja4hjtuh}}') problems.push(`study-pg 的 POSTGRES_PASSWORD 不是注入的占位密码（实际：${pgEnv.POSTGRES_PASSWORD}）`)
        if (pgSvc.image !== 'postgres:17-bookworm') problems.push(`study-pg 镜像不是 postgres:17-bookworm（与 spawner-pg/litellm-pg 同版本合同；实际：${pgSvc.image}）`)
        // 隔离面：只接 study-net，不接其他任何网，不发布宿主端口
        const pgNets = Object.keys(pgSvc.networks ?? {})
        if (pgNets.length !== 1 || pgNets[0] !== 'study-net') problems.push(`study-pg 网络不是恰好 [study-net]（实际：${pgNets.join(',')}）`)
        if (pgSvc.ports && pgSvc.ports.length) problems.push(`study-pg 发布了宿主端口（${JSON.stringify(pgSvc.ports).slice(0, 100)}）——合同是不发布`)
        if (!(onCfg.volumes ?? {})['study-pgdata']) problems.push('开启态渲染结果里没有 study-pgdata 卷——持久化接线断裂')
      }
      const backendEnv = onCfg.services?.['study-backend']?.environment ?? {}
      // docker compose config 的展示层把 URL 里的 @ 规范化成 %40（2026-12-22 实证：
      // litellm/spawner 存量连接串同样渲染成 %40，容器实际收到的 env 是明文 @——
      // 已在 Lima VM 实测 c5 容器回显）。断言按规范化后的比较口径钉精确形态。
      const dburl = (backendEnv.DATABASE_URL ?? '').replaceAll('%40', '@')
      if (dburl !== 'postgresql://study:{{SECRET_ja4hjtuh}}@study-pg:5432/study') {
        problems.push(`开启态 DATABASE_URL 不是精确连接串（实际：${JSON.stringify(backendEnv.DATABASE_URL)?.slice(0, 100)}）`)
      }
    }
    if (problems.length) {
      for (const p of problems) fail(`PG 切换开启态断言失败：${p}`)
    } else {
      ok('PG 切换开启态：study-pg 在场且只在 study-net/无宿主端口、镜像版本一致、DATABASE_URL 精确连接串')
    }
  }

  // 合同 (b)：0/false/空格都是「开」。空格在 dotenv 里必须以引号形态出现
  //（裸行尾空格会被 compose dotenv 剥掉变成空串=关闭——文档已写明「空格」
  // 指引号内的空格；2026-12-22 实测两种形态）。
  for (const [label, envLine] of [['0', 'YX_STUDY_PG_ON=0'], ['引号空格', 'YX_STUDY_PG_ON=" "'], ['false', 'YX_STUDY_PG_ON=false']]) {
    const variant = composeConfig([BASE], [
      ...prodEnvLines,
      envLine,
      'YX_STUDY_PG_PASSWORD={{SECRET_ja4hjtuh}}',  // gitleaks:allow —— CI 渲染占位值，不是密钥
      'COMPOSE_PROFILES=study-pg',
    ], cloudDir)
    const variantOk = variant.status === 0 && (() => {
      try { return (JSON.parse(variant.stdout)?.services?.['study-backend']?.environment?.DATABASE_URL ?? '').replaceAll('%40', '@') === 'postgresql://study:{{SECRET_ja4hjtuh}}@study-pg:5432/study' } catch { return false }
    })()
    if (!variantOk) {
      fail(`PG 开关合同破坏：YX_STUDY_PG_ON=${label} 应当算「开」（DATABASE_URL 完整接线），实际渲染${variant.status === 0 ? '未接线' : '失败'}`)
    }
  }
  ok('PG 开关合同：YX_STUDY_PG_ON=0 / 引号空格 / false 全部按「开」处理（关闭唯一方式是删行/置空）')

  // 空串=关闭（dotenv 里 YX_STUDY_PG_ON= 的形态）
  const emptyOn = composeConfig([BASE], [
    ...prodEnvLines,
    'YX_STUDY_PG_ON=',
    'YX_STUDY_PG_PASSWORD={{SECRET_ja4hjtuh}}',  // gitleaks:allow —— CI 渲染占位值，不是密钥
  ], cloudDir)
  if (emptyOn.status !== 0) {
    fail(`YX_STUDY_PG_ON= 空串场景渲染失败——空串必须是关闭而不是错误：\n${(emptyOn.stderr || '').split('\n').slice(0, 6).join('\n')}`)
  } else {
    let emptyCfg
    try { emptyCfg = JSON.parse(emptyOn.stdout) } catch { emptyCfg = null }
    const dburl = emptyCfg?.services?.['study-backend']?.environment?.DATABASE_URL
    if (dburl !== '') {
      fail(`YX_STUDY_PG_ON= 空串时 DATABASE_URL 不是空串（实际：${JSON.stringify(dburl)?.slice(0, 80)}）——空串开关必须等于关闭`)
    } else if (emptyCfg?.services?.['study-pg']) {
      fail('YX_STUDY_PG_ON= 空串时 study-pg 服务居然在场')
    } else {
      ok('PG 开关合同：YX_STUDY_PG_ON=（空串）= 关闭，后端空串 JSONL 模式，密码残留值不生效')
    }
  }

  // 负例：开 + 缺密码 → config 期失败且点名 YX_STUDY_PG_PASSWORD
  const noPw = composeConfig([BASE], [...prodEnvLines, 'YX_STUDY_PG_ON=1', 'COMPOSE_PROFILES=study-pg'], cloudDir)
  if (noPw.status === 0) {
    fail('负例失败：PG 开关在场但密码缺失时渲染居然通过——密码硬门槛失效')
  } else if (!`${noPw.stderr}`.includes('YX_STUDY_PG_PASSWORD')) {
    fail(`PG 密码缺失的错误没有点名 YX_STUDY_PG_PASSWORD：${(noPw.stderr || '').split('\n')[0]}`)
  } else {
    ok('负例：PG 开关在场但密码缺失时 config 期失败且点名 YX_STUDY_PG_PASSWORD')
  }

  // 负例：开 + 密码 + COMPOSE_PROFILES 为空 → 哨兵失败且点名 COMPOSE_PROFILES；
  // CLI --profile study-pg 同样不能满足哨兵（与 a5 同契约）
  const noProfilePg = composeConfig([BASE], [...prodEnvLines, 'YX_STUDY_PG_ON=1', 'YX_STUDY_PG_PASSWORD=ci-pgpass'], cloudDir)
  if (noProfilePg.status === 0) {
    fail('负例失败：PG 开关在场但 COMPOSE_PROFILES 为空时渲染居然通过——x-study-pg-gate 哨兵失效')
  } else if (!`${noProfilePg.stderr}`.includes('COMPOSE_PROFILES')) {
    fail(`PG 哨兵错误没有点名 COMPOSE_PROFILES：${(noProfilePg.stderr || '').split('\n')[0]}`)
  } else {
    ok('负例：PG 开关在场但 COMPOSE_PROFILES 为空时 config 期失败且点名 COMPOSE_PROFILES（x-study-pg-gate）')
  }
  const cliPg = composeConfig([BASE], [...prodEnvLines, 'YX_STUDY_PG_ON=1', 'YX_STUDY_PG_PASSWORD=ci-pgpass'], cloudDir, ['--profile', 'study-pg'])
  if (cliPg.status === 0) {
    fail('负例失败：CLI --profile study-pg 居然满足 PG 哨兵——激活契约只认 .env COMPOSE_PROFILES')
  } else {
    ok('负例：CLI --profile study-pg 不满足 PG 哨兵（插值不可见），激活契约只认 .env COMPOSE_PROFILES')
  }

  // 半激活形态钉死（合同 d）：开关+密码在场但 COMPOSE_PROFILES 写了不含
  // study-pg 的值——渲染通过、study-pg 缺席、后端拿到非空 URL。这正是
  // 「开+PG 不在=如实失败」的编排层形态：后端启动连库失败，绝不回落。
  // 这里断言的恰是这个形态本身；若有人把 compose 改成静默回落或静默
  // 注入空串，本断言变红。
  const halfOn = composeConfig([BASE], [
    ...prodEnvLines,
    'YX_STUDY_PG_ON=1',
    'YX_STUDY_PG_PASSWORD={{SECRET_ja4hjtuh}}',  // gitleaks:allow —— CI 渲染占位值，不是密钥
    'COMPOSE_PROFILES=a5-pilot',
  ], cloudDir)
  if (halfOn.status !== 0) {
    // a5 全套缺失会让 a5 profile 渲染失败——这种情况下用别的 profile 名再试
    const halfAlt = composeConfig([BASE], [
      ...prodEnvLines,
      'YX_STUDY_PG_ON=1',
      'YX_STUDY_PG_PASSWORD={{SECRET_ja4hjtuh}}',  // gitleaks:allow —— CI 渲染占位值，不是密钥
      'COMPOSE_PROFILES=unrelated-profile',
    ], cloudDir)
    if (halfAlt.status !== 0) {
      fail(`半激活场景（COMPOSE_PROFILES 不含 study-pg）渲染失败：${(halfAlt.stderr || '').split('\n')[0]}——哨兵只能挡空值，非空不含 study-pg 时应当渲染通过并在运行时如实失败`)
    } else {
      let halfCfg
      try { halfCfg = JSON.parse(halfAlt.stdout) } catch { halfCfg = null }
      const dburl = halfCfg?.services?.['study-backend']?.environment?.DATABASE_URL
      const pgPresent = !!halfCfg?.services?.['study-pg']
      if (pgPresent || !dburl) {
        fail(`半激活形态漂移：study-pg 在场=${pgPresent}、DATABASE_URL=${JSON.stringify(dburl)?.slice(0, 60)}——预期是「服务缺席+URL 非空」的如实失败形态`)
      } else {
        ok('半激活形态钉死：COMPOSE_PROFILES 不含 study-pg 时服务缺席+后端拿到非空 URL（运行时如实连库失败，无静默回落路径）')
      }
    }
  } else {
    let halfCfg
    try { halfCfg = JSON.parse(halfOn.stdout) } catch { halfCfg = null }
    const dburl = halfCfg?.services?.['study-backend']?.environment?.DATABASE_URL
    const pgPresent = !!halfCfg?.services?.['study-pg']
    if (pgPresent || !dburl) {
      fail(`半激活形态漂移：study-pg 在场=${pgPresent}、DATABASE_URL=${JSON.stringify(dburl)?.slice(0, 60)}——预期是「服务缺席+URL 非空」的如实失败形态`)
    } else {
      ok('半激活形态钉死：COMPOSE_PROFILES 不含 study-pg 时服务缺席+后端拿到非空 URL（运行时如实连库失败，无静默回落路径）')
    }
  }
}

console.log()
if (failures.length) {
  console.error(`compose 校验：${failures.length} 项失败`)
  process.exit(1)
}
console.log(`compose 校验：全部通过（${notes.length} 项）`)
