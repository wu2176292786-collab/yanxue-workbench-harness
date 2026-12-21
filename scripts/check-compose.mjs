#!/usr/bin/env node
/**
 * 生产 compose 链校验（docs/plans/2026-12-21-architecture-hardening.md 问题 2/3）。
 *
 *   node scripts/check-compose.mjs
 *
 * 校验四件事，任一失败退出 1，全部通过退出 0：
 *
 *   1. .env.example 覆盖：base compose 的每个必填变量（${VAR} 或 ${VAR:?...}，
 *      不含手册 overlay 独有的变量）都能在 .env.example 里找到——写了值
 *      或以注释形式说明来源（deploy.sh 自动生成的也一样算覆盖）。
 *   2. 生产同款变量集：必填变量全部给出占位值、不含 handbook 变量时，
 *      `docker compose config` 必须通过。
 *   3. 手册 overlay：base + docker-compose.handbook.yml + 手册变量也能渲染。
 *   4. 内网地址冲突：对渲染结果跑 check-compose-subnets.mjs 的检测。
 *
 * 占位值只用于 `docker compose config` 的插值渲染，不启动任何容器、不连任何服务。
 * 需要本机有 docker compose（v2+）；没有时退出 2（环境不满足，不是校验失败）。
 */
import { spawnSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { checkText } from './check-compose-subnets.mjs'

const root = fileURLToPath(new URL('..', import.meta.url))
const cloudDir = join(root, 'deploy/cloud')
const BASE = join(cloudDir, 'docker-compose.yml')
const HANDBOOK = join(cloudDir, 'docker-compose.handbook.yml')
const ENV_EXAMPLE = join(cloudDir, '.env.example')

// 手册 overlay 独有的变量：生产变量集不包含它们（任务验收口径）。
// 由下面扫描动态得出，这里只是兜底注释。
// ${VAR} / ${VAR:-def} / ${VAR-def} / ${VAR:?err} / ${VAR?err}
// group2 是操作符（:- / - / :? / ?），纯 ${VAR} 时 undefined。
const VAR_RE = /\$\{([A-Za-z_][A-Za-z0-9_]*)(?:(:?[-?])[^}]*)?\}/g

/** 扫描 compose 文本里的变量引用：{ 变量名: 'required' | 'optional' }。 */
export function scanVars(text) {
  const vars = new Map()
  for (const m of text.matchAll(VAR_RE)) {
    const name = m[1]
    // 带默认值（:- / -，含空默认）算可选；${VAR}（无默认值）与 :? / ? 必填。
    // 注意：纯 ${VAR} 未设置时 compose 只是警告并替换为空——按任务口径
    // 「无默认值即必填」仍按必填盘点，.env.example 必须覆盖它。
    const kind = (m[2] === ':-' || m[2] === '-') ? 'optional' : 'required'
    const prev = vars.get(name)
    // 同一个变量只要有一处必填就算必填。
    if (prev === undefined || (prev === 'optional' && kind === 'required')) vars.set(name, kind)
  }
  return vars
}

/** 读 .env.example：返回 { assigned: Set(写了值的), documented: Set(以注释形式出现的) }。 */
export function scanEnvExample(text) {
  const assigned = new Set()
  const documented = new Set()
  for (const line of text.split('\n')) {
    const active = /^([A-Za-z_][A-Za-z0-9_]*)=/.exec(line)
    if (active) { assigned.add(active[1]); continue }
    const commented = /^#\s*([A-Za-z_][A-Za-z0-9_]*)=/.exec(line)
    if (commented) documented.add(commented[1])
  }
  return { assigned, documented }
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

// 手册 overlay 独有变量 = 手册里必填、但 base 里不引用（或 base 里已改为可选）的。
// 生产变量集 = base 必填 - 手册独有。
const handbookOnly = new Set(
  [...handbookVars].filter(([name, kind]) => kind === 'required' && baseVars.get(name) !== 'required').map(([name]) => name),
)
const productionRequired = new Map([...baseVars].filter(([name, kind]) => kind === 'required' && !handbookOnly.has(name)))

console.log(`盘点：base 必填 ${[...baseVars.values()].filter(k => k === 'required').length} 个（其中生产链 ${productionRequired.size} 个、手册 overlay 独有 ${handbookOnly.size} 个：${[...handbookOnly].join('、') || '无'}）`)

// ── 检查 1：.env.example 覆盖全部必填变量 ────────────────────────────────
const env = scanEnvExample(readFileSync(ENV_EXAMPLE, 'utf8'))
const missing = []
for (const [name] of [...productionRequired].sort()) {
  if (env.assigned.has(name) || env.documented.has(name)) continue
  missing.push(name)
}
if (missing.length) {
  fail(`.env.example 缺少必填变量：${missing.join('、')}（既没有赋值行也没有注释说明行）`)
} else {
  ok(`.env.example 覆盖全部 ${productionRequired.size} 个生产必填变量`)
}

// handbook 变量也必须有说明（注释形式即可，因为不配 handbook 时不需要填）。
const handbookUndocumented = [...handbookOnly].filter(name => !env.assigned.has(name) && !env.documented.has(name))
if (handbookUndocumented.length) {
  fail(`.env.example 对手册 overlay 变量缺少说明：${handbookUndocumented.join('、')}`)
} else {
  ok(`.env.example 覆盖手册 overlay 变量（注释说明形式）`)
}

// ── docker compose 可用性 ────────────────────────────────────────────────
const probe = spawnSync('docker', ['compose', 'version'], { encoding: 'utf8' })
if (probe.status !== 0) {
  console.error('docker compose 不可用，无法执行渲染校验（本地开发可只跑 --self-test）')
  process.exit(failures.length ? 1 : 2)
}

function composeConfig(files, envLines, cwd) {
  const dir = mkdtempSync(join(tmpdir(), 'yx-compose-check-'))
  const envFile = join(dir, 'check.env')
  writeFileSync(envFile, envLines.join('\n') + '\n', { mode: 0o600 })
  const args = []
  for (const f of files) args.push('-f', f)
  args.push('--env-file', envFile, 'config', '--no-env-resolution')
  const result = spawnSync('docker', ['compose', ...args], { cwd, encoding: 'utf8', maxBuffer: 32 * 1024 * 1024 })
  rmSync(dir, { recursive: true, force: true })
  return result
}

// 占位值：只用于插值渲染。值形如 ci-placeholder-<变量名>，不仿真任何密钥格式。
const placeholder = name => `ci-placeholder-${name}`
const prodEnvLines = [...productionRequired.keys()].sort().map(name => `${name}=${placeholder(name)}`)
const handbookEnvLines = [...prodEnvLines, ...[...handbookOnly].sort().map(name => `${name}=${placeholder(name)}`)]

// litellm / web-proxy 用 env_file 指向宿主机的密钥文件（/etc/yx/*.env，
// 由 deploy.sh 以 0400 合成），本机/CI 不存在。渲染时加 --no-env-resolution：
// 只校验结构与插值，不解析服务 env_file——密钥内容本来就不参与校验。
// 这一开关不影响变量插值（插值吃 shell 环境与 --env-file，不吃服务 env_file）。

// ── 检查 2：生产同款变量集（不含 handbook 变量）渲染 base ───────────────
const prod = composeConfig([BASE], prodEnvLines, cloudDir)
if (prod.status !== 0) {
  fail(`生产同款变量集渲染 base compose 失败（docker compose config 退出 ${prod.status}）：\n${(prod.stderr || '').split('\n').slice(0, 8).join('\n')}`)
} else {
  ok('生产同款变量集（不含 handbook 变量）docker compose config 通过')
}

// ── 检查 3：手册 overlay 渲染 ────────────────────────────────────────────
if (prod.status === 0) {
  const hb = composeConfig([BASE, HANDBOOK], handbookEnvLines, cloudDir)
  if (hb.status !== 0) {
    fail(`手册 overlay 渲染失败（docker compose config 退出 ${hb.status}）：\n${(hb.stderr || '').split('\n').slice(0, 8).join('\n')}`)
  } else if (!hb.stdout.includes('handbook-render')) {
    fail('手册 overlay 渲染成功但输出里没有 handbook-render 服务——overlay 没生效？')
  } else {
    ok('base + 手册 overlay（含手册变量）docker compose config 通过')
  }
}

// ── 检查 4：内网地址冲突 ─────────────────────────────────────────────────
if (prod.status === 0) {
  const subnets = checkText(prod.stdout)
  if (subnets.ok === null) {
    fail(`渲染输出里没有 networks 段：${subnets.error}`)
  } else if (subnets.ok === false) {
    fail(`内网地址冲突 ${subnets.conflicts.length} 处：` + subnets.conflicts.map(c => `[${c.kind}] ${c.a.network}(${c.a.subnet})×${c.b.network}(${c.b.subnet})`).join('；'))
  } else {
    // 金丝雀：base 的 tenant-net 静态网段必须真的被解析到，防止解析静默漏网。
    const tenant = subnets.networks?.get('tenant-net') ?? []
    if (!tenant.includes('172.32.40.0/24')) {
      fail(`解析结果里 tenant-net 没有 172.32.40.0/24——解析器可能漏读 subnet，不能信任「无冲突」结论`)
    } else {
      ok(`内网地址无冲突（含 tenant-net 172.32.40.0/24 金丝雀断言）`)
    }
  }
}

console.log()
if (failures.length) {
  console.error(`compose 校验：${failures.length} 项失败`)
  process.exit(1)
}
console.log(`compose 校验：全部通过（${notes.length} 项）`)
