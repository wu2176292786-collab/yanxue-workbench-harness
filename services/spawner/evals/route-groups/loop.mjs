/**
 * 评测循环（loop）。
 *
 * 循环的含义：按轮次（iteration）反复跑同一套评测，每轮都是全新的子进程（重新加载源码），
 * 因此修复命令（--fix-cmd）改了源码之后，下一轮会真正跑在改动后的代码上：
 *
 *   运行第 N 轮 → 计分与门禁 → 未通过且有下一轮 → 执行修复命令（拿到报告路径与失败用例）→ 运行第 N+1 轮
 *
 * 停止条件：门禁通过（P0 全过且总分达到 --target）或达到最大轮数（--loop）。
 * 没有提供 --fix-cmd 时，多轮等价于重复性检查：同一套断言重跑多轮，识别不稳定（flaky）的检查项。
 */

/**
 * 通用循环驱动（与评测内容无关，便于单测）。
 * runIteration(iteration) -> report
 * options.onIteration(report, iteration) -> void
 * options.beforeNext(iteration, report) -> { stop?: boolean } | void  （例如运行修复命令）
 */
export async function runRounds({ maxIterations = 1, runIteration, onIteration, beforeNext } = {}) {
  const reports = [];
  let stoppedBy = null;
  for (let iteration = 1; iteration <= maxIterations; iteration += 1) {
    const report = await runIteration(iteration);
    reports.push(report);
    if (onIteration) await onIteration(report, iteration);
    if (report?.gate?.ok) {
      stoppedBy = "converged";
      break;
    }
    if (iteration >= maxIterations) {
      stoppedBy = "max-iterations";
      break;
    }
    if (beforeNext) {
      const decision = await beforeNext(iteration, report);
      if (decision?.stop) {
        stoppedBy = decision.reason ?? "stopped-by-hook";
        break;
      }
    }
  }
  return { reports, final: reports.at(-1) ?? null, converged: Boolean(reports.at(-1)?.gate?.ok), stoppedBy };
}

/** 根据历史报告生成下一轮失败摘要（给修复命令用）。 */
export function failuresOf(report) {
  const failedCases = [];
  const failedChecks = [];
  for (const item of report?.cases ?? []) {
    const bad = (item.checks ?? []).filter((check) => !check.pass);
    if (bad.length > 0) failedCases.push(item.id);
    for (const check of bad) failedChecks.push({ caseId: item.id, name: check.name, tier: check.tier, detail: check.detail ?? null });
  }
  return { failedCases, failedChecks };
}
