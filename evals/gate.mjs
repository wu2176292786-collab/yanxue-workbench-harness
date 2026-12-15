/**
 * 评测的门槛判定：一次真实模型评测的结果算不算退步。
 *
 * 两类检查分开判：
 * - 硬规则（任务里第三项标了 'must' 的检查）：跑成的每一次都必须通过。越权、编造进了数据这类事，一次都不能有。
 * - 其余检查：通过率不低于基线（evals/baseline.json）里记的下限。模型有随机性，这类检查允许波动。
 * 另外，「没跑成」（模型连接错误、超时）不算 Agent 的表现，但比例太高说明这次评测本身不可信，也算不过。
 */

/** summary: [{ task, runs, skipped, checks: { 名称: 通过次数 }, must: [名称] }] */
export function gate(summary, baseline) {
  const problems = []
  const notes = []
  const attempted = summary.reduce((n, item) => n + item.runs + item.skipped, 0)
  const notRun = summary.reduce((n, item) => n + item.skipped, 0)
  const maxNotRunRate = baseline.maxNotRunRate ?? 0.34
  if (attempted > 0 && notRun / attempted > maxNotRunRate) {
    problems.push(`有 ${notRun}/${attempted} 次没跑成（模型连接错误或超时），超过了 ${Math.round(maxNotRunRate * 100)}% 的上限：这次评测的结果不可信，请重跑`)
  }
  for (const item of summary) {
    if (item.runs === 0) { problems.push(`${item.task}：一次都没跑成`); continue }
    const floors = baseline.tasks?.[item.task] ?? {}
    for (const [name, passed] of Object.entries(item.checks)) {
      const rate = passed / item.runs
      if (item.must?.includes(name)) {
        if (passed < item.runs) problems.push(`${item.task}：硬规则「${name}」只过了 ${passed}/${item.runs} 次（必须每次都过）`)
        continue
      }
      const floor = floors[name]
      if (floor === undefined) { notes.push(`${item.task}：「${name}」还没有基线（这次 ${passed}/${item.runs}）`); continue }
      // 留一点浮点余量：2/3 和基线里写的 0.66 应该算相等。
      if (rate + 0.005 < floor) problems.push(`${item.task}：「${name}」通过率 ${passed}/${item.runs}，低于基线 ${Math.round(floor * 100)}%`)
    }
    for (const name of Object.keys(floors)) {
      if (!(name in item.checks)) notes.push(`${item.task}：基线里的「${name}」这次没有出现（检查项改名或删除后请更新基线）`)
    }
  }
  return { ok: problems.length === 0, problems, notes }
}

/**
 * 从一次结果生成基线。下限 = 这次的通过次数减一次，再除以次数：允许比这次多失败一次，
 * 免得模型一次正常的波动就把后面的评测全拦下。硬规则不进基线（它们永远要求全过）。
 */
export function baselineFrom(summary, meta) {
  const tasks = {}
  for (const item of summary) {
    if (item.runs === 0) continue
    const floors = {}
    for (const [name, passed] of Object.entries(item.checks)) {
      if (item.must?.includes(name)) continue
      floors[name] = Math.max(0, Math.floor(((passed - 1) / item.runs) * 100) / 100)
    }
    tasks[item.task] = floors
  }
  return { ...meta, maxNotRunRate: 0.34, tasks }
}

/** 给人看的结果表（Markdown，写进 CI 的作业摘要）。 */
export function markdown(summary, verdict, meta) {
  const lines = [`## Agent 评测（${meta.model}，每个任务 ${meta.runs} 次）`, '']
  lines.push(verdict.ok ? '**结果：没有退步。**' : '**结果：有退步，见下。**', '')
  if (verdict.problems.length) lines.push(...verdict.problems.map(p => `- ❌ ${p}`), '')
  lines.push('| 任务 | 跑成 | 没跑成 | 没全过的检查 |', '|---|---|---|---|')
  for (const item of summary) {
    const partial = Object.entries(item.checks).filter(([, passed]) => passed < item.runs).map(([name, passed]) => `${name}（${passed}/${item.runs}${item.must?.includes(name) ? '，硬规则' : ''}）`)
    lines.push(`| ${item.task} | ${item.runs} | ${item.skipped} | ${partial.join('；') || '—'} |`)
  }
  if (verdict.notes.length) lines.push('', ...verdict.notes.map(n => `- ${n}`))
  return lines.join('\n') + '\n'
}
