#!/usr/bin/env node
/**
 * 发布前置扫描的环境变量归类契约检查（评审 P2-2，2026-12-22）。
 *
 * release.sh 的 .env 前置扫描靠五张硬编码名单把 compose 的 ${VAR:?} 变量归类：
 *   AUTOGEN_VARS          deploy.sh 自动生成的令牌（前置校验用临时占位补位）
 *   MANIFEST_VARS         发布清单镜像变量（每次部署由 deploy.sh 重写）
 *   A5_GATED_VARS         窝在 ${YX_A5_PILOT_ON:+…} 条件门内的 A5 变量 + COMPOSE_PROFILES
 *   STUDY_PG_GATED_VARS   窝在 ${YX_STUDY_PG_ON:+…} 条件门内的 study-pg 变量（工作包 2-1）
 *   MANUAL_REQUIRED_VARS  手工运维配置（缺失时明确失败）
 * 名单与真实 compose 之间没有别的约束——PR #40 引入第九个镜像变量时名单漏跟，
 * 合并后所有再发布都会被前置扫描误拦（PR #42 评审 P1-1）。本检查强制：
 *   1. 五类互斥：同一变量出现在两张名单（或同名单内重复）即失败；
 *   2. 并集覆盖：compose 里出现而五张名单都没有的变量必须失败（点名）；
 *   3. 名单多出 compose 尚未出现的名字允许（前向兼容，合并前镜像变量即此类）；
 *   4. compose :? ∩ MANIFEST_VARS 的每个变量，TMP_MANIFEST 模板必须真的写入它。
 *
 * 无副作用纯静态读取。默认查仓库内的两份文件；可用 --compose/--release 指向
 * 别的副本（合并树自证、负控变异都用这个入口）：
 *   node scripts/check-release-env-contract.mjs [--compose <path>] [--release <path>]
 */
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { join } from 'node:path'

const root = fileURLToPath(new URL('..', import.meta.url))
const argv = process.argv.slice(2)
const value = name => { const i = argv.indexOf(`--${name}`); return i >= 0 ? argv[i + 1] : undefined }

const composePath = value('compose') ?? join(root, 'deploy/cloud/docker-compose.yml')
const releasePath = value('release') ?? join(root, 'deploy/cloud/release.sh')

const failures = []
const fail = msg => failures.push(msg)

let composeSrc, releaseSrc
try { composeSrc = readFileSync(composePath, 'utf8') } catch (e) { console.error(`FAIL: 读不到 compose 文件 ${composePath}: ${e.message}`); process.exit(1) }
try { releaseSrc = readFileSync(releasePath, 'utf8') } catch (e) { console.error(`FAIL: 读不到 release.sh ${releasePath}: ${e.message}`); process.exit(1) }

// ── 1. 提取 compose 的 ${VAR:?} 去重集合 ──────────────────────────────────
const composeVars = [...new Set(
  [...composeSrc.matchAll(/\$\{([A-Z0-9_]+):\?/g)].map(m => m[1])
)].sort()

// ── 2. 解析 release.sh 的五张名单（单行赋值，名单内以空白分隔）─────────────
const LIST_NAMES = ['AUTOGEN_VARS', 'MANIFEST_VARS', 'A5_GATED_VARS', 'STUDY_PG_GATED_VARS', 'MANUAL_REQUIRED_VARS']
const lists = {}
for (const name of LIST_NAMES) {
  const m = releaseSrc.match(new RegExp(`^${name}="([^"]*)"`, 'm'))
  if (!m) {
    fail(`release.sh 里找不到 ${name}="…" 名单定义`)
    lists[name] = []
    continue
  }
  lists[name] = m[1].split(/\s+/).filter(Boolean)
}

// ── 3. 互斥与名单内重复 ──────────────────────────────────────────────────
const seen = new Map() // var -> list name
for (const name of LIST_NAMES) {
  const counts = new Map()
  for (const v of lists[name]) {
    counts.set(v, (counts.get(v) ?? 0) + 1)
    if (seen.has(v)) {
      fail(`变量 ${v} 重复归类：同时在 ${seen.get(v)} 与 ${name}（五类名单必须互斥）`)
    } else {
      seen.set(v, name)
    }
  }
  for (const [v, n] of counts) {
    if (n > 1) fail(`变量 ${v} 在 ${name} 名单内重复出现 ${n} 次`)
  }
}

// ── 4. 并集覆盖 compose 全部 :? 变量 ────────────────────────────────────
for (const v of composeVars) {
  if (!seen.has(v)) {
    fail(`compose 变量 ${v} 未被任何名单归类——前置扫描会把它当手工必填误拦（或漏拦）；请在 release.sh 五张名单之一登记`)
  }
}

// ── 5. TMP_MANIFEST 模板写入断言 ─────────────────────────────────────────
// 提取 heredoc 本体（cat > "$TMP_MANIFEST" <<EOF_MANIFEST … EOF_MANIFEST）。
const heredoc = /cat > "\$TMP_MANIFEST" <<EOF_MANIFEST\n([\s\S]*?)\nEOF_MANIFEST/.exec(releaseSrc)
if (!heredoc) {
  fail('release.sh 里找不到 TMP_MANIFEST heredoc 模板')
} else {
  for (const v of composeVars) {
    if ((lists.MANIFEST_VARS ?? []).includes(v)) {
      const writesVar = new RegExp(`^${v}=`, 'm').test(heredoc[1])
      if (!writesVar) {
        fail(`compose 变量 ${v} 归类为 MANIFEST_VARS，但 TMP_MANIFEST 模板没有写入它——渲染兜底会插值失败`)
      }
    }
  }
}

if (failures.length) {
  for (const f of failures) console.error(`FAIL: ${f}`)
  console.error(`check-release-env-contract: ${failures.length} 处违规（compose ${composeVars.length} 个 :? 变量）`)
  process.exit(1)
}
console.log(`check-release-env-contract: 通过（compose ${composeVars.length} 个 :? 变量；五类互斥、并集覆盖、TMP_MANIFEST 写入断言全绿；前向兼容多余名单项 ${[...seen.keys()].filter(v => !composeVars.includes(v)).length} 个）`)
process.exit(0)
