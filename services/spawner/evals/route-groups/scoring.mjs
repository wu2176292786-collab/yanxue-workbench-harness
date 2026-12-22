/**
 * 评测计分：按功能重要性分级的加权得分 + 一票否决门禁。
 *
 * 级别（权重）：
 *   P0 = 5   红线：安全、资金、发布一致性；任何一条失败都直接判不通过（一票否决）。
 *   P1 = 3   核心功能：路由组闭环、成员联动、体检、渠道池、模型管理。
 *   P2 = 1   重要体验与运维：页面信息清晰、提示文案、限流。
 *   P3 = 0.5 细节：确认文案、可访问性细节。
 *
 * 总分 = 通过检查的权重和 / 全部检查的权重和 × 100（保留 1 位小数）。
 * 门禁通过（gate.ok）= P0 检查全过 且 总分 ≥ targetScore（默认 100）。
 */

export const TIER_WEIGHTS = Object.freeze({ P0: 5, P1: 3, P2: 1, P3: 0.5 });
export const TIER_ORDER = Object.freeze(["P0", "P1", "P2", "P3"]);

export function weightOf(tier) {
  return TIER_WEIGHTS[tier] ?? 0;
}

/**
 * checks: [{ caseId, tier, name, pass, detail? }]
 */
export function scoreChecks(checks, { targetScore = 100 } = {}) {
  const byTier = {};
  for (const tier of TIER_ORDER) {
    byTier[tier] = { checks: 0, passed: 0, failed: 0, weight: TIER_WEIGHTS[tier], weightedTotal: 0, weightedPassed: 0 };
  }
  let weightedTotal = 0;
  let weightedPassed = 0;
  const p0Failed = [];
  const failed = [];
  for (const check of checks) {
    const tier = TIER_ORDER.includes(check.tier) ? check.tier : "P1";
    const weight = weightOf(tier);
    weightedTotal += weight;
    if (!byTier[tier]) byTier[tier] = { checks: 0, passed: 0, failed: 0, weight, weightedTotal: 0, weightedPassed: 0 };
    byTier[tier].checks += 1;
    byTier[tier].weightedTotal += weight;
    if (check.pass) {
      weightedPassed += weight;
      byTier[tier].passed += 1;
      byTier[tier].weightedPassed += weight;
    } else {
      byTier[tier].failed += 1;
      failed.push(check);
      if (tier === "P0") p0Failed.push(check);
    }
  }
  const score = weightedTotal === 0 ? 0 : Math.round((weightedPassed / weightedTotal) * 1000) / 10;
  for (const tier of Object.values(byTier)) {
    tier.score = tier.weightedTotal === 0 ? null : Math.round((tier.weightedPassed / tier.weightedTotal) * 1000) / 10;
  }
  const reasons = [];
  if (weightedTotal === 0) reasons.push("没有执行任何检查");
  if (p0Failed.length > 0) reasons.push(`P0 红线有 ${p0Failed.length} 项未通过：${p0Failed.map((c) => c.name).join("；")}`);
  if (weightedTotal > 0 && score + 0.05 < targetScore) reasons.push(`总分 ${score} 低于目标 ${targetScore}`);
  return {
    totalChecks: checks.length,
    passedChecks: checks.length - failed.length,
    failedChecks: failed.length,
    weightedTotal,
    weightedPassed,
    score,
    byTier,
    p0Failed: p0Failed.map((c) => `${c.caseId ?? ""}${c.caseId ? " / " : ""}${c.name}`),
    gate: { ok: reasons.length === 0, targetScore, reasons },
  };
}

/**
 * 多轮稳定性：每个用例的每条检查在几轮里过了几次；既有通过又有失败的判为抖动（flaky）。
 * iterationReports: [{ iteration, cases: [{ id, title, tier, checks: [{ name, pass }] }] }]
 */
export function summarizeStability(iterationReports) {
  const map = new Map();
  for (const report of iterationReports) {
    for (const item of report.cases ?? []) {
      for (const check of item.checks ?? []) {
        const key = `${item.id}::${check.name}`;
        if (!map.has(key)) map.set(key, { caseId: item.id, caseTitle: item.title, tier: item.tier, name: check.name, runs: 0, passes: 0 });
        const row = map.get(key);
        row.runs += 1;
        if (check.pass) row.passes += 1;
      }
    }
  }
  const rows = [...map.values()];
  const flaky = rows.filter((row) => row.passes > 0 && row.passes < row.runs);
  const alwaysFailed = rows.filter((row) => row.passes === 0);
  return { rows, flaky, alwaysFailed, iterations: iterationReports.length };
}
