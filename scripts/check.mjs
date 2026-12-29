#!/usr/bin/env node
/**
 * 全仓库检查：把每个包自己的 test / typecheck / build 跑一遍，外加几项跨包检查，给出一张结果表。
 * 本地和 CI 跑的是同一个脚本，结果才可比。不联网（除非加 --install），不生图，不连数据库。
 *
 *   node scripts/check.mjs                 跑全部
 *   node scripts/check.mjs --install       缺 node_modules 的包先 npm ci
 *   node scripts/check.mjs --only plugins/study-planning,backend/study
 *   node scripts/check.mjs --changed origin/main   只跑相对这个提交有改动的包（跨包检查总是跑）
 *   node scripts/check.mjs --json out.json 另存一份机器可读的结果
 *
 * 已知失败记在 scripts/check-baseline.json：某一步允许最多失败几个用例。超过就算新增失败；
 * 少于基线会提示把基线调低。基线不是豁免——结果表里每次都把它们列出来。
 */
import { reviewScope } from './review-scope.mjs'
import { spawnSync } from 'node:child_process'
import { existsSync, readFileSync, readdirSync, writeFileSync } from 'node:fs'
import { delimiter, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = fileURLToPath(new URL('..', import.meta.url))
// Optional project-local Python environment, using the same packages as CI.
const artworkBin = join(root, '.tools/artwork-venv/bin')
if (existsSync(join(artworkBin, 'python3'))) process.env.PATH = artworkBin + delimiter + process.env.PATH
const argv = process.argv.slice(2)
const flag = name => argv.includes(`--${name}`)
const value = name => { const i = argv.indexOf(`--${name}`); return i >= 0 ? argv[i + 1] : undefined }

const STEPS = ['test', 'typecheck', 'build']
const packages = ['plugins', 'services', 'backend'].flatMap(group => readdirSync(join(root, group)).map(name => `${group}/${name}`))
  .filter(dir => existsSync(join(root, dir, 'package.json')))
  .map(dir => ({ dir, scripts: JSON.parse(readFileSync(join(root, dir, 'package.json'), 'utf8')).scripts ?? {} }))
  .filter(pkg => STEPS.some(step => pkg.scripts[step]))

/** 跨包检查：不属于任何一个包的那些。 */
const EXTRA = [
  { id: 'repo:review-scope', title: '本地审查文件范围', cmd: ['node', '--test', 'scripts/review-scope.test.mjs'] },
  { id: 'repo:migration-prefixes', title: 'Spawner 迁移数字前缀唯一（冻结名单只含已上线的 015/016 文件）', cmd: ['node', 'scripts/check-migration-prefixes.mjs'] },
  { id: 'repo:migration-prefixes-selftest', title: '迁移前缀检查自检（新的重复前缀与额外 015 文件必须失败）', cmd: ['node', 'scripts/check-migration-prefixes.mjs', '--self-test'] },
  { id: 'repo:caddyfile-ink59', title: 'Caddyfile 水墨路由可适配且上游默认 ink59:42858', cmd: ['node', 'scripts/check-caddyfile.mjs'] },
  { id: 'repo:studio-core-mirror', title: '图像工作台物料层两份文件一致', cmd: ['node', 'scripts/sync-studio-core.mjs', '--check'] },
  // 一小组只查「肯定是错」的规则（没用到的 import 和变量、switch 漏 break、先用后声明……），不管代码风格。
  { id: 'repo:lint', title: 'lint（biome.json）', needs: ['scripts/lint'], cmd: ['scripts/lint/node_modules/.bin/biome', 'lint', '--max-diagnostics=200'] },
  { id: 'repo:evals-self-test', title: 'Agent 评测的自检（检查项分得出好坏）', needs: ['backend/study', 'plugins/study-material-design'], cmd: ['node', 'evals/run.mjs', '--self-test'] },
  { id: 'repo:evals-gate', title: '评测门槛判定的测试', cmd: ['node', '--test', 'evals/gate.test.mjs'] },
  { id: 'repo:gateway-hook', title: '网关钩子（白名单与错误映射）', cmd: ['python3', '-m', 'unittest', 'discover', '-s', 'deploy/gateway/hooks', '-p', 'test_*.py'] },
  // 镜像测试还会导入专家、工作台、策划插件和本地后端源码。即使 --only 未选中插件，也需要其锁文件依赖。
  { id: 'repo:harness-image-scripts', title: '实例镜像的构建期补丁与入口脚本', needs: ['runtime', 'plugins/study-context-hub', 'plugins/study-rag', 'plugins/study-manual', 'plugins/study-agent-guard', 'plugins/study-experts', 'plugins/study-material-design', 'plugins/study-planning', 'backend/study'], cmd: ['node', '--test', ...readdirSync(join(root, 'deploy/images/harness')).filter(f => f.endsWith('.test.mjs')).map(f => `deploy/images/harness/${f}`)] },
  // 生产 compose 链校验：要 docker compose（本机没有时该步按环境不满足退出 2，记 fail——CI 必跑）。
  { id: 'repo:compose-validatable', title: '生产 compose 链可校验（变量覆盖/渲染/内网地址）', cmd: ['node', 'scripts/check-compose.mjs'] },
  { id: 'repo:compose-addresses-selftest', title: '内网地址冲突检查器的自检', cmd: ['node', 'scripts/check-compose-addresses.mjs', '--self-test'] },
  // 插件供应链固定（工作包 2-4）：锁文件与 frozen 安装可复现、许可证随包分发。需要联网下 npm 包。
  { id: 'repo:supply-chain', title: 'dsh-image-gen 供应链可复现（pnpm-lock + frozen 安装）', cmd: ['node', 'scripts/check-supply-chain.mjs'] },
  // PG 对拍路由清单对账：src/ 扫描 ↔ catalog.mjs ↔ probes.mjs 三向一致（不连库，全平台）。
  { id: 'repo:pgparity-catalog', title: 'PG 对拍路由清单三向对账', needs: ['backend/study'], cmd: ['node', 'backend/study/scripts/pgparity/catalog-probe.mjs'] },
  // 预发隔离守卫的负例自测（生产 canary 复制/dotenv 异形/shell 导出穿透/
  // HOST_ROOT 逃逸/manifest 注入/fail-closed 与自愈）。env -i 范式无平台
  // 差异，全用例在所有平台执行。
  { id: 'repo:staging-env-guard-selftest', title: '预发隔离守卫自测（隔离穿透与 fail-closed 负例矩阵）', cmd: ['bash', 'deploy/cloud/staging-env-guard-selftest.sh'] },
  // 发布脚本的离线自测（2026-12-22 排练修复）：mock 仓库 + 桩，不碰生产、不需要
  // docker daemon（docker/curl 全桩）。lib-selftest 覆盖 SIGPIPE 竞态单元行为与
  // 证书配方；smoke-wait 覆盖 spawner 就绪等待正/负控；release-selftest 覆盖
  // release.sh 编排（含手工必填键扫描、占位渲染、runsc 检查端到端接线）。
  { id: 'repo:lib-selftest', title: '发布脚本共享库自测（runsc SIGPIPE 竞态 / 自签证书配方）', cmd: ['bash', 'deploy/cloud/lib-selftest.sh'] },
  { id: 'repo:smoke-wait-selftest', title: '冒烟就绪等待自测（启动窗口正例 + 超时负控）', cmd: ['bash', 'deploy/cloud/smoke-wait-selftest.sh'] },
  { id: 'repo:release-selftest', title: '发布流程编排自测（锁/备份门禁/前置检查/runsc 端到端）', cmd: ['bash', 'deploy/cloud/release-selftest.sh'] },
  // release.sh 前置扫描的四张变量名单 vs 真实 compose 的 ${VAR:?} 集合：
  // 互斥/并集覆盖/TMP_MANIFEST 写入断言（评审 P2-2——PR #40 引入第九个镜像
  // 变量时名单漏跟、合并后所有再发布被误拦，是这条契约缺位的代价）。
  { id: 'repo:release-env-contract', title: '发布环境变量归类契约（五名单互斥覆盖 compose :? 全集）', cmd: ['node', 'scripts/check-release-env-contract.mjs'] },
]

const baselineFile = join(root, 'scripts/check-baseline.json')
const baseline = existsSync(baselineFile) ? JSON.parse(readFileSync(baselineFile, 'utf8')) : {}

let selected = packages
const only = value('only')
if (only) {
  const wanted = only.split(',').map(s => s.trim().replace(/\/$/, ''))
  const unknown = wanted.filter(dir => !packages.some(pkg => pkg.dir === dir))
  if (unknown.length) { console.error(`没有这些包：${unknown.join('、')}`); process.exit(2) }
  selected = packages.filter(pkg => wanted.includes(pkg.dir))
}
const since = value('changed')
if (flag('changed') && (!since || since.startsWith('--'))) { console.error('--changed 需要比较基准'); process.exit(2) }
if (since) {
  let files
  try {
    const scope = reviewScope(root, since)
    files = scope.files
    if (scope.untracked.length) console.warn('已纳入未跟踪文件', scope.untracked.length, '个，审查前请运行 node scripts/review-scope.mjs')
  } catch (error) {
    console.error(error.message)
    process.exit(2)
  }
  // 插件之间有直接引用源码的情况：改了任何插件，就把所有插件都跑一遍，免得漏掉被连带弄坏的。
  const pluginTouched = files.some(file => file.startsWith('plugins/'))
  const photoDeckTouched = files.some(file => file.startsWith('backend/photo-deck/'))
  selected = selected.filter(pkg => files.some(file => file.startsWith(`${pkg.dir}/`)) || (pluginTouched && pkg.dir.startsWith('plugins/')) || (photoDeckTouched && pkg.dir === 'plugins/study-photo-deck'))
}

// 没有纳入的测试（各自需要专门的环境，见 CONTRIBUTING 第 6 节）：
//   services/spawner 与 services/radar 里连数据库的用例：设了 YX_TEST_DATABASE_URL 才跑（CI 里有一个带 PostgreSQL 的任务专门跑它们）；
//   deploy/images/student-a5-renderer/layout/tests（要排版镜像里的 Python 依赖和字体）；
//   plugins/study-manual/tests（要 Office 排版用的 Python 环境）。
const failCount = output => {
  const lint = /^Found (\d+) errors?\.$/m.exec(output)
  if (lint) return Number(lint[1])
  const counts = [...output.matchAll(/^ℹ fail (\d+)$/gm)].map(m => Number(m[1]))
  return counts.length ? counts.reduce((a, b) => a + b, 0) : null
}
function run(id, cmd, cwd) {
  const started = Date.now()
  const result = spawnSync(cmd[0], cmd.slice(1), { cwd, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024, env: { ...process.env, FORCE_COLOR: '0', CI: '1' } })
  const output = `${result.stdout ?? ''}${result.stderr ?? ''}`
  const failed = result.status !== 0
  const fails = failCount(output)
  const allowed = baseline[id]?.maxFail ?? 0
  let state = failed ? 'fail' : 'pass'
  let note = ''
  if (failed && allowed > 0 && fails !== null && fails <= allowed) {
    state = 'known'
    note = fails < allowed ? `失败 ${fails} 个，少于基线 ${allowed}：请把基线调低` : `失败 ${fails} 个（基线内）：${baseline[id].why ?? ''}`
  } else if (failed) {
    note = fails !== null ? `失败 ${fails} 个${allowed ? `，基线只允许 ${allowed} 个` : ''}` : `退出码 ${result.status ?? result.signal}`
  } else if (allowed > 0) {
    note = `已经全过，请把 ${id} 从基线里删掉`
  }
  return { id, state, note, seconds: Math.round((Date.now() - started) / 100) / 10, tail: state === 'fail' ? output.split('\n').filter(line => /✖|not ok|error TS|Error:|ERR_| lint\//.test(line)).slice(0, 12) : [] }
}

const results = []
// 插件会直接引用其他包的 TS 源码。先装齐依赖，再进行任何一次类型检查。
// 单独检查 deck-studio 也需要后端类型（pg、fastify 等）。
const installDirs = new Set(selected.map(pkg => pkg.dir))
if (installDirs.has('plugins/study-deck-studio')) installDirs.add('backend/study')
if (installDirs.has('plugins/study-photo-deck') || selected.some(pkg => pkg.dir === 'backend/photo-deck')) installDirs.add('backend/photo-deck')
const unavailable = new Set()
for (const dir of installDirs) {
  const cwd = join(root, dir)
  // 没有 lockfile 的包（纯源码、没有依赖）不需要安装。
  if (existsSync(join(cwd, 'package-lock.json')) && !existsSync(join(cwd, 'node_modules'))) {
    const installed = flag('install')
      ? run(`${dir}:install`, ['npm', 'ci', '--no-audit', '--no-fund'], cwd)
      : { id: `${dir}:install`, state: 'skip', note: '没有 node_modules；加 --install 或先 npm ci', seconds: 0, tail: [] }
    results.push(installed)
    if (installed.state !== 'pass') unavailable.add(dir)
  }
}
for (const pkg of selected) {
  if (unavailable.has(pkg.dir)) continue
  const cwd = join(root, pkg.dir)
  for (const step of STEPS) {
    if (!pkg.scripts[step]) continue
    // Spawner 连数据库的用例只在设了 YX_TEST_DATABASE_URL 时才跑；两种跑法的结果分开记，基线也分开。
    const withDb = step === 'test' && (pkg.dir === 'services/spawner' || pkg.dir === 'services/radar') && process.env.YX_TEST_DATABASE_URL
    results.push(run(`${pkg.dir}:${step}${withDb ? '+db' : ''}`, ['npm', 'run', '--silent', step], cwd))
  }
}
for (const extra of EXTRA) {
  for (const dir of extra.needs ?? []) {
    if (existsSync(join(root, dir, 'node_modules'))) continue
    if (flag('install')) results.push(run(`${dir}:install`, ['npm', 'ci', '--no-audit', '--no-fund'], join(root, dir)))
  }
  const missing = (extra.needs ?? []).find(dir => !existsSync(join(root, dir, 'node_modules')))
  results.push(missing
    ? { id: extra.id, state: 'skip', note: `需要先在 ${missing} 里 npm ci（或加 --install）`, seconds: 0, tail: [] }
    : run(extra.id, extra.cmd, root))
}

const MARK = { pass: '✔', fail: '✖', known: '◐', skip: '–' }
for (const r of results) {
  console.log(`${MARK[r.state]} ${r.id.padEnd(46)} ${String(r.seconds).padStart(6)}s  ${r.note}`)
  for (const line of r.tail) console.log(`    ${line.trim().slice(0, 200)}`)
}
const count = state => results.filter(r => r.state === state).length
console.log(`\n通过 ${count('pass')}，新增失败 ${count('fail')}，已知失败 ${count('known')}，没跑 ${count('skip')}`)
if (value('json')) writeFileSync(value('json'), JSON.stringify({ at: new Date().toISOString(), results }, null, 2))
process.exit(count('fail') > 0 || count('skip') > 0 ? 1 : 0)
