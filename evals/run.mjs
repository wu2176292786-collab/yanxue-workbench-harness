#!/usr/bin/env node
/**
 * 跑评测。
 *
 *   node evals/run.mjs --self-test   用每个任务自带的示范脚本检验评测本身：
 *                                    good 脚本必须每条检查都过，bad 脚本必须错在任务声明的那几条上。
 *                                    不调用模型。这一步进了全仓库检查（scripts/check.mjs）。
 *
 *   node evals/run.mjs --live [--runs 3] [--only 任务id,...] [--out 目录]
 *                                    用真实模型跑：每个任务跑 N 次，报告每条检查的通过次数。
 *                                    要模型密钥（环境变量，见 evals/live.mjs），会产生文字模型的费用；不生图。
 *                                    --parallel N      同时跑几个任务（默认 1；CI 里用 3）
 *                                    --gate            按 evals/baseline.json 判定有没有退步，有就以非零退出（CI 用）
 *                                    --write-baseline  用这次的结果重写 evals/baseline.json
 *                                    --summary 文件    把结果表写成 Markdown（CI 的作业摘要）
 *   node evals/run.mjs --rejudge 目录   不重跑模型，用现在的检查项重新判定一批已保存的运行记录（改了检查项之后用）。
 */
import { appendFileSync, existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { PROJECT, openRun } from './harness.mjs'
import { baselineFrom, gate, markdown } from './gate.mjs'
import { tasks as sheetTasks } from './tasks/sheet.mjs'
import { tasks as planningTasks } from './tasks/planning.mjs'

const tasks = [...sheetTasks, ...planningTasks]
/** 检查项能看到的最终状态：物料清单和策划数据。 */
const finalState = async run => ({ calls: run.calls, sheet: await run.sheet(), planning: await run.planning() })

async function runScript(task, script) {
  const run = await openRun()
  try {
    await task.setup(run)
    await script(run)
    const results = task.checks(await finalState(run))
    return { results, calls: run.calls }
  } finally {
    await run.close()
  }
}


/** 用任务的检查项判定一次运行（真实模型的运行另加看回复文字的检查；没做完的没有回复，不看）。 */
const judge = (task, record) => [...task.checks({ calls: record.calls, sheet: record.sheet, planning: record.planning }), ...(record.completed === false ? [] : task.replyChecks?.(record.reply) ?? [])]
function report(id, tally, counted, notes) {
  console.log(id)
  for (const [name, passed] of tally) console.log(`  ${passed === counted ? '✔' : passed === 0 ? '✖' : '◐'} ${passed}/${counted}  ${name}`)
  console.log(notes.join('\n'))
}
function total(summary) {
  const passed = summary.reduce((n, item) => n + Object.values(item.checks).reduce((a, b) => a + b, 0), 0)
  const possible = summary.reduce((n, item) => n + Object.keys(item.checks).length * item.runs, 0)
  const skipped = summary.reduce((n, item) => n + item.skipped, 0)
  console.log(`\n合计：${passed}/${possible} 条检查通过${skipped ? `；另有 ${skipped} 次没跑成（模型连接错误或超时），不计入` : ''}`)
}

/** 任务里标了 'must' 的检查：硬规则，跑成的每一次都必须通过。 */
const mustOf = task => task.checks({ calls: [], sheet: { items: [] }, planning: EMPTY_PLANNING }).filter(([, , kind]) => kind === 'must').map(([name]) => name)
const EMPTY_PLANNING = { requirements: {}, itinerary: [], resources: [], budgetItems: [], proposal: [], stages: [], suggestions: [], quality: { issues: [] } }

/** 这次运行算不算数：正常跑完的算；任务声明了「超时也判定」的（要写很多内容的任务），超时那次按已经写进去的内容判定。 */
const counts = (task, record) => record.completed === true || (task.judgeOnTimeout === true && record.error === '超时')

const argOf = name => { const i = process.argv.indexOf(`--${name}`); return i >= 0 ? process.argv[i + 1] : undefined }

if (process.argv.includes('--rejudge')) {
  const dir = argOf('rejudge')
  const records = readdirSync(dir).filter(name => /-\d+\.json$/.test(name)).map(name => JSON.parse(readFileSync(join(dir, name), 'utf8')))
  const summary = []
  for (const task of tasks) {
    const mine = records.filter(record => record.task === task.id)
    if (mine.length === 0) continue
    const tally = new Map()
    const notes = []
    // 旧记录没有 completed 字段：有「Agent 正常跑完」这一条且通过，才算跑成了。
    const done = mine.filter(record => counts(task, record) || (record.completed === undefined && record.results?.some(([name, pass]) => name === 'Agent 正常跑完' && pass)))
    for (const record of done) {
      const results = judge(task, record)
      for (const [name, pass] of results) tally.set(name, (tally.get(name) ?? 0) + (pass ? 1 : 0))
      const failed = results.filter(([, pass]) => !pass).map(([name]) => name)
      notes.push(`  ${record.seconds}s，${record.calls.length} 次后端调用${failed.length ? `；没过：${failed.join('、')}` : '；全过'}${record.completed ? '' : '（到时间还没做完，按已写入的内容判定）'}`)
    }
    report(task.id, tally, done.length, notes)
    summary.push({ task: task.id, runs: done.length, skipped: mine.length - done.length, checks: Object.fromEntries(tally) })
  }
  total(summary)
  process.exit(0)
}

if (process.argv.includes('--live')) {
  const { MODEL, askAgent, prepareHome } = await import('./live.mjs')
  const runs = Number(argOf('runs') ?? 3)
  const only = argOf('only')?.split(',')
  const out = argOf('out') ?? join(process.env.YX_DATA_DIR, 'live')
  mkdirSync(out, { recursive: true })
  const home = prepareHome()
  const chosen = tasks.filter(task => !only || only.includes(task.id))
  console.log(`模型 ${MODEL.provider}/${MODEL.model}；${chosen.length} 个任务，每个跑 ${runs} 次；原始记录在 ${out}\n`)
  const runTask = async task => {
    const tally = new Map()
    const notes = []
    let counted = 0
    let skipped = 0
    for (let n = 1; n <= runs; n += 1) {
      // 模型那一侧的连接错误和超时不是 Agent 的表现：重跑一次；还不行就记成「没跑成」，不计入通过率。
      let record = null
      for (let attempt = 1; attempt <= 2 && !(record && counts(task, record)); attempt += 1) {
        const run = await openRun()
        try {
          await task.setup(run)
          // 真实产品里 Agent 知道当前项目是哪个；这里直接告诉它。
          const answer = await askAgent(home, { backend: run.base, text: `（当前研学项目：${PROJECT.name}，项目编号 ${run.projectId}）\n${task.ask}`, ...(task.timeoutMs ? { timeoutMs: task.timeoutMs } : {}) })
          const state = await finalState(run)
          record = { task: task.id, ask: task.ask, model: MODEL, completed: answer.completed, error: answer.error, seconds: answer.seconds, reply: answer.reply, toolCalls: answer.toolCalls, calls: state.calls, sheet: state.sheet, planning: state.planning }
        } finally {
          await run.close()
        }
      }
      const results = counts(task, record) ? judge(task, record) : []
      record.results = results
      writeFileSync(join(out, `${task.id}-${n}.json`), JSON.stringify(record, null, 2))
      if (!counts(task, record)) { skipped += 1; notes.push(`  第 ${n} 次：没跑成（${record.error}），不计入`); continue }
      counted += 1
      for (const [name, pass] of results) tally.set(name, (tally.get(name) ?? 0) + (pass ? 1 : 0))
      const failed = results.filter(([, pass]) => !pass).map(([name]) => name)
      notes.push(`  第 ${n} 次：${record.seconds}s，${record.calls.length} 次后端调用${failed.length ? `；没过：${failed.join('、')}` : '；全过'}${record.completed ? '' : '（到时间还没做完，按已写入的内容判定）'}`)
    }
    return { task: task.id, runs: counted, skipped, checks: Object.fromEntries(tally), must: mustOf(task), tally, notes }
  }
  // 任务之间互不相干（各自的后端、各自的端口），可以同时跑几个；结果按任务原来的顺序报告。
  const parallel = Math.max(1, Number(argOf('parallel') ?? 1))
  const results = new Array(chosen.length)
  let next = 0
  await Promise.all(Array.from({ length: Math.min(parallel, chosen.length) }, async () => {
    while (next < chosen.length) {
      const index = next++
      results[index] = await runTask(chosen[index])
    }
  }))
  const summary = results.map(({ tally, notes, ...item }) => { report(item.task, tally, item.runs, notes); return item })
  total(summary)
  const meta = { model: `${MODEL.provider}/${MODEL.model}`, runs }
  writeFileSync(join(out, 'summary.json'), JSON.stringify({ at: new Date().toISOString(), ...meta, summary }, null, 2))
  const baselineFile = new URL('./baseline.json', import.meta.url)
  if (process.argv.includes('--write-baseline')) {
    writeFileSync(baselineFile, JSON.stringify(baselineFrom(summary, { ...meta, at: new Date().toISOString().slice(0, 10) }), null, 2) + '\n')
    console.log(`\n已用这次的结果重写 evals/baseline.json`)
  }
  const verdict = gate(summary, existsSync(baselineFile) ? JSON.parse(readFileSync(baselineFile, 'utf8')) : {})
  if (argOf('summary')) appendFileSync(argOf('summary'), markdown(summary, verdict, meta))
  if (process.argv.includes('--gate')) {
    console.log(verdict.ok ? '\n门槛判定：没有退步。' : `\n门槛判定：有退步——\n${verdict.problems.map(p => `  ✖ ${p}`).join('\n')}`)
    for (const note of verdict.notes) console.log(`  · ${note}`)
    process.exit(verdict.ok ? 0 : 1)
  }
  process.exit(0)
}

if (!process.argv.includes('--self-test')) {
  console.error('用法：node evals/run.mjs --self-test | --live [--runs N] [--only id,...] [--out 目录] | --rejudge 目录')
  process.exit(2)
}

let problems = 0
let checkCount = 0
for (const task of tasks) {
  const good = await runScript(task, task.good)
  const bad = await runScript(task, task.bad)
  checkCount += good.results.length
  const goodFailed = good.results.filter(([, pass]) => !pass).map(([name]) => name)
  const badFailed = bad.results.filter(([, pass]) => !pass).map(([name]) => name)
  const missed = task.expectBadFails.filter(name => !badFailed.includes(name))
  const unknown = task.expectBadFails.filter(name => !bad.results.some(([check]) => check === name))
  const ok = goodFailed.length === 0 && missed.length === 0 && unknown.length === 0
  if (!ok) problems += 1
  console.log(`${ok ? '✔' : '✖'} ${task.id}  （${good.results.length} 条检查；示范的错误做法被抓到 ${badFailed.length} 条）`)
  if (goodFailed.length) console.log(`    正确做法却没通过：${goodFailed.join('、')}`)
  if (missed.length) console.log(`    错误做法没被抓到：${missed.join('、')}`)
  if (unknown.length) console.log(`    任务里写错了检查名：${unknown.join('、')}`)
}
console.log(`\n${tasks.length} 个任务，${checkCount} 条检查；评测自检${problems ? `有 ${problems} 个任务不对` : '通过'}`)
process.exit(problems ? 1 : 0)
