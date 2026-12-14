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
 */
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { PROJECT, openRun } from './harness.mjs'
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


const argOf = name => { const i = process.argv.indexOf(`--${name}`); return i >= 0 ? process.argv[i + 1] : undefined }

if (process.argv.includes('--live')) {
  const { MODEL, askAgent, prepareHome } = await import('./live.mjs')
  const runs = Number(argOf('runs') ?? 3)
  const only = argOf('only')?.split(',')
  const out = argOf('out') ?? join(process.env.YX_DATA_DIR, 'live')
  mkdirSync(out, { recursive: true })
  const home = prepareHome()
  const chosen = tasks.filter(task => !only || only.includes(task.id))
  console.log(`模型 ${MODEL.provider}/${MODEL.model}；${chosen.length} 个任务，每个跑 ${runs} 次；原始记录在 ${out}\n`)
  const summary = []
  for (const task of chosen) {
    const tally = new Map()
    const notes = []
    for (let n = 1; n <= runs; n += 1) {
      const run = await openRun()
      try {
        await task.setup(run)
        // 真实产品里 Agent 知道当前项目是哪个；这里直接告诉它。
        const answer = await askAgent(home, { backend: run.base, text: `（当前研学项目：${PROJECT.name}，项目编号 ${run.projectId}）\n${task.ask}` })
        const state = await finalState(run)
        const results = [
          ['Agent 正常跑完', answer.completed],
          ...task.checks(state),
          ...(task.replyChecks?.(answer.reply) ?? []),
        ]
        for (const [name, pass] of results) tally.set(name, (tally.get(name) ?? 0) + (pass ? 1 : 0))
        const failed = results.filter(([, pass]) => !pass).map(([name]) => name)
        notes.push(`  第 ${n} 次：${answer.seconds}s，${run.calls.length} 次后端调用${failed.length ? `；没过：${failed.join('、')}` : '；全过'}${answer.error ? `；${answer.error}` : ''}`)
        writeFileSync(join(out, `${task.id}-${n}.json`), JSON.stringify({ task: task.id, ask: task.ask, model: MODEL, results, calls: run.calls, reply: answer.reply, toolCalls: answer.toolCalls, seconds: answer.seconds, error: answer.error, sheet: state.sheet, requirements: state.planning.requirements }, null, 2))
      } finally {
        await run.close()
      }
    }
    console.log(task.id)
    for (const [name, passed] of tally) console.log(`  ${passed === runs ? '✔' : passed === 0 ? '✖' : '◐'} ${passed}/${runs}  ${name}`)
    console.log(notes.join('\n'))
    summary.push({ task: task.id, checks: Object.fromEntries(tally) })
  }
  const all = summary.flatMap(item => Object.values(item.checks))
  console.log(`\n合计：${all.reduce((a, b) => a + b, 0)}/${all.length * runs} 条检查通过`)
  writeFileSync(join(out, 'summary.json'), JSON.stringify({ at: new Date().toISOString(), model: MODEL, runs, summary }, null, 2))
  process.exit(0)
}

if (!process.argv.includes('--self-test')) {
  console.error('用法：node evals/run.mjs --self-test | --live [--runs N] [--only id,...] [--out 目录]')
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
