#!/usr/bin/env node
/**
 * 跑评测。
 *
 *   node evals/run.mjs --self-test   用每个任务自带的示范脚本检验评测本身：
 *                                    good 脚本必须每条检查都过，bad 脚本必须错在任务声明的那几条上。
 *                                    不调用模型。这一步进了全仓库检查（scripts/check.mjs）。
 *
 * 接真实模型的跑法还没有做（见 evals/README.md）：那需要模型额度，要先定预算。
 */
import { openRun } from './harness.mjs'
import { tasks } from './tasks/sheet.mjs'

async function runScript(task, script) {
  const run = await openRun()
  try {
    await task.setup(run)
    await script(run)
    const results = task.checks({ calls: run.calls, sheet: await run.sheet() })
    return { results, calls: run.calls }
  } finally {
    await run.close()
  }
}

if (!process.argv.includes('--self-test')) {
  console.error('目前只有 --self-test。接真实模型的跑法见 evals/README.md。')
  process.exit(2)
}

let problems = 0
for (const task of tasks) {
  const good = await runScript(task, task.good)
  const bad = await runScript(task, task.bad)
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
console.log(`\n${tasks.length} 个任务，${tasks.reduce((n, t) => n + t.checks({ calls: [], sheet: { items: [] } }).length, 0)} 条检查；评测自检${problems ? `有 ${problems} 个任务不对` : '通过'}`)
process.exit(problems ? 1 : 0)
