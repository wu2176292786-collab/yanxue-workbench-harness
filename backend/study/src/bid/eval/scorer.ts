/**
 * 标书 18 项提取评测 — 纯函数评分与报告渲染。
 * 不调用模型、不读文件、不依赖时间：同样的输入永远得到同样的报告。
 */
import { BID_ITEM_BY_ID } from '../analysis/tasks.ts';
import { BID_ITEM_IDS, type BidItemId } from '../types.ts';
import type {
  BenchmarkMetric,
  BuildReportInput,
  CheckResultEntry,
  CheckScore,
  EvalItemResult,
  EvalReport,
  EvalSampleRun,
  FailureEntry,
  FailureKind,
  GoldCheck,
  GoldSample,
  ItemErrorEntry,
  ItemStats,
  Metrics,
  SampleStats,
  Severity,
  SeverityRecalls,
  Totals,
} from './types.ts';

export const SEVERITIES: readonly Severity[] = ['critical', 'high', 'normal'];
export const FAILURE_KINDS: readonly FailureKind[] = ['model_error', 'missing_value', 'wrong_value', 'parser_loss'];
export const FIELD_TEXT_SEPARATOR = '\n';
export const EXCERPT_MAX_CHARS = 160;
const TOP_FAILURES_IN_MARKDOWN = 20;

const SEVERITY_RANK: Record<Severity, number> = { critical: 0, high: 1, normal: 2 };

// ---------------------------------------------------------------- field resolution

/** `items.name` / `items[0].name` → 段数组。 */
export function parseFieldPath(path: string): string[] {
  return path
    .replace(/\[(\d+)\]/g, '.$1')
    .split('.')
    .map((segment) => segment.trim());
}

function resolveAt(value: unknown, segments: readonly string[], index: number): unknown {
  if (index >= segments.length) return value;
  const segment = segments[index];
  if (segment === undefined) return undefined;
  if (Array.isArray(value)) {
    if (/^\d+$/.test(segment)) return resolveAt(value[Number(segment)], segments, index + 1);
    const mapped: unknown[] = [];
    for (const element of value) {
      const resolved = resolveAt(element, segments, index);
      if (resolved !== undefined) mapped.push(resolved);
    }
    return mapped;
  }
  if (value === null || typeof value !== 'object') return undefined;
  const record = value as Record<string, unknown>;
  if (!Object.prototype.hasOwnProperty.call(record, segment)) return undefined;
  return resolveAt(record[segment], segments, index + 1);
}

/** 把任意嵌套值展平为可搜索文本：标量按出现顺序拼接，空值跳过。 */
export function flattenFieldValue(value: unknown): string {
  const parts: string[] = [];
  const visit = (current: unknown): void => {
    if (current === null || current === undefined) return;
    if (typeof current === 'string') {
      const trimmed = current.trim();
      if (trimmed !== '') parts.push(trimmed);
      return;
    }
    if (typeof current === 'number' || typeof current === 'boolean' || typeof current === 'bigint') {
      parts.push(String(current));
      return;
    }
    if (Array.isArray(current)) {
      for (const element of current) visit(element);
      return;
    }
    if (typeof current === 'object') {
      for (const element of Object.values(current as Record<string, unknown>)) visit(element);
    }
  };
  visit(value);
  return parts.join(FIELD_TEXT_SEPARATOR);
}

/**
 * 解析点路径处的值并拼成搜索文本。
 * null / undefined / 空串 / 空数组 / 空对象 / 路径不存在 → null。
 * 数组按元素展开：`items.name` 收集每个元素的 name，`items` 收集所有元素的标量。
 */
export function resolveFieldText(result: Record<string, unknown> | null | undefined, path: string): string | null {
  if (!result || typeof result !== 'object') return null;
  const segments = parseFieldPath(path);
  if (segments.length === 0 || segments.some((segment) => segment === '')) return null;
  const text = flattenFieldValue(resolveAt(result, segments, 0));
  return text === '' ? null : text;
}

function excerptOf(text: string): string {
  const singleLine = text.replace(/\s+/g, ' ').trim();
  return singleLine.length > EXCERPT_MAX_CHARS ? `${singleLine.slice(0, EXCERPT_MAX_CHARS)}…` : singleLine;
}

/**
 * 正则匹配前的空白归一：去掉全部 Unicode 空白（空格、换行、制表、全角空格、NBSP 等）。
 * 中文招标 PDF 常把每个词/日期片段拆到单独一行，金标正则如 `四天三晚`、`2025年07月18日`
 * 需要在候选字段文本和解析 Markdown 两侧都做同样的去空白后才能跨行命中。
 */
export function normalizeForMatch(text: string): string {
  return text.replace(/\s+/gu, '');
}

/**
 * 源文本可得性启发式：所有 match 正则能否在（去空白后的）解析 Markdown 任意位置找到。
 * notMatch 不参与该判断。找不到说明解析文本缺了金标要点（丢字/乱码），也可能是正则写法与原文不符。
 */
export function isSourceAvailable(check: Pick<GoldCheck, 'match'>, markdown: string): boolean {
  const normalized = normalizeForMatch(markdown);
  return check.match.every((source) => new RegExp(source).test(normalized));
}

// ---------------------------------------------------------------- scoring

/**
 * 给一条金标检查打分。
 * sourceAvailable=false 时该检查一律记 miss / parser_loss（即使项出错或字段文本碰巧匹配）：
 * 模型从未拿到完整源文本，不把这次失败归到模型头上；它不计入 sourceAvailableRecall。
 */
export function scoreCheck(check: GoldCheck, itemResult: EvalItemResult | undefined, sourceAvailable = true): CheckScore {
  if (!sourceAvailable) return { outcome: 'miss', reason: 'parser_loss', actualExcerpt: '' };
  if (!itemResult || itemResult.status === 'error' || itemResult.result === null) {
    return { outcome: 'miss', reason: 'model_error', actualExcerpt: '' };
  }
  const text = resolveFieldText(itemResult.result, check.path);
  if (text === null) return { outcome: 'miss', reason: 'missing_value', actualExcerpt: '' };
  const excerpt = excerptOf(text);
  const searchable = normalizeForMatch(text);
  if ((check.notMatch ?? []).some((source) => new RegExp(source).test(searchable))) {
    return { outcome: 'wrong', reason: 'wrong_value', actualExcerpt: excerpt };
  }
  if (check.match.every((source) => new RegExp(source).test(searchable))) {
    return { outcome: 'hit', actualExcerpt: excerpt };
  }
  return { outcome: 'wrong', reason: 'wrong_value', actualExcerpt: excerpt };
}

// ---------------------------------------------------------------- gold validation (boundary)

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isBidItemId(value: unknown): value is BidItemId {
  return typeof value === 'string' && (BID_ITEM_IDS as readonly string[]).includes(value);
}

export function assertValidRegexSource(source: unknown, where: string): asserts source is string {
  if (typeof source !== 'string' || source.trim() === '') {
    throw new Error(`${where} 必须是非空的正则表达式源码字符串`);
  }
  try {
    new RegExp(source);
  } catch (err) {
    throw new Error(`${where} 不是合法正则：${source}（${(err as Error).message}）`);
  }
}

/**
 * 校验并规范化一份金标（来自磁盘 JSON）。失败信息带上文件与检查项定位。
 * expectedSampleId 给出时要求金标 sampleId 与清单条目一致。
 */
export function validateGoldSample(raw: unknown, sourceLabel = 'gold', expectedSampleId?: string): GoldSample {
  if (!isPlainObject(raw)) throw new Error(`${sourceLabel}：金标顶层必须是 JSON 对象`);
  const sampleId = raw.sampleId;
  if (typeof sampleId !== 'string' || sampleId.trim() === '') {
    throw new Error(`${sourceLabel}：sampleId 必须是非空字符串`);
  }
  if (expectedSampleId !== undefined && sampleId !== expectedSampleId) {
    throw new Error(`${sourceLabel}：金标 sampleId（${sampleId}）与清单样本 id（${expectedSampleId}）不一致`);
  }
  if (typeof raw.title !== 'string' || raw.title.trim() === '') {
    throw new Error(`${sourceLabel}（${sampleId}）：title 必须是非空字符串`);
  }
  if (!Array.isArray(raw.checks) || raw.checks.length === 0) {
    throw new Error(`${sourceLabel}（${sampleId}）：checks 必须是非空数组`);
  }
  const seenIds = new Set<string>();
  const checks: GoldCheck[] = raw.checks.map((entry, index) => {
    const where = `${sourceLabel}（${sampleId}）checks[${index}]`;
    if (!isPlainObject(entry)) throw new Error(`${where}：必须是对象`);
    const id = entry.id;
    if (typeof id !== 'string' || id.trim() === '') throw new Error(`${where}：id 必须是非空字符串`);
    if (seenIds.has(id)) throw new Error(`${where}：检查项 id 重复：${id}`);
    seenIds.add(id);
    const itemId = entry.itemId;
    if (!isBidItemId(itemId)) {
      throw new Error(`${where}（${id}）：itemId 不在 18 个解析项标识中：${String(itemId)}（可选：${BID_ITEM_IDS.join(', ')}）`);
    }
    const path = entry.path;
    if (typeof path !== 'string' || path.trim() === '') throw new Error(`${where}（${id}）：path 必须是非空字符串`);
    if (parseFieldPath(path).some((segment) => segment === '')) {
      throw new Error(`${where}（${id}）：path 含空段：${path}`);
    }
    const severity = entry.severity;
    if (severity !== 'critical' && severity !== 'high' && severity !== 'normal') {
      throw new Error(`${where}（${id}）：severity 只能是 critical / high / normal：${String(severity)}`);
    }
    const description = entry.description;
    if (typeof description !== 'string' || description.trim() === '') {
      throw new Error(`${where}（${id}）：description 必须是非空字符串`);
    }
    if (!Array.isArray(entry.match) || entry.match.length === 0) {
      throw new Error(`${where}（${id}）：match 必须是非空的正则数组`);
    }
    const match: string[] = entry.match.map((source, i) => {
      assertValidRegexSource(source, `${where}（${id}）.match[${i}]`);
      return source;
    });
    let notMatch: string[] | undefined;
    if (entry.notMatch !== undefined) {
      if (!Array.isArray(entry.notMatch)) throw new Error(`${where}（${id}）：notMatch 必须是正则数组`);
      notMatch = entry.notMatch.map((source, i) => {
        assertValidRegexSource(source, `${where}（${id}）.notMatch[${i}]`);
        return source;
      });
    }
    return {
      id,
      itemId,
      path: path.trim(),
      severity,
      description,
      match,
      ...(notMatch !== undefined ? { notMatch } : {}),
    };
  });
  return { sampleId, title: raw.title, checks };
}

// ---------------------------------------------------------------- report

function rate(hits: number, denominator: number): number | null {
  return denominator === 0 ? null : hits / denominator;
}

function metricsOf(entries: readonly CheckResultEntry[]): Metrics {
  let hits = 0;
  let misses = 0;
  let wrongs = 0;
  let parserLossChecks = 0;
  let availableChecks = 0;
  let availableHits = 0;
  for (const entry of entries) {
    if (entry.outcome === 'hit') hits++;
    else if (entry.outcome === 'miss') misses++;
    else wrongs++;
    if (entry.reason === 'parser_loss') parserLossChecks++;
    if (entry.sourceAvailable) {
      availableChecks++;
      if (entry.outcome === 'hit') availableHits++;
    }
  }
  const checks = entries.length;
  return {
    checks,
    hits,
    misses,
    wrongs,
    parserLossChecks,
    recall: rate(hits, checks),
    sourceAvailableRecall: rate(availableHits, availableChecks),
    precision: rate(hits, hits + wrongs),
  };
}

function severityRecallsOf(entries: readonly CheckResultEntry[]): SeverityRecalls {
  const recallFor = (severity: Severity): number | null => {
    let hits = 0;
    let total = 0;
    for (const entry of entries) {
      if (entry.severity !== severity) continue;
      total++;
      if (entry.outcome === 'hit') hits++;
    }
    return rate(hits, total);
  };
  return {
    criticalRecall: recallFor('critical'),
    highRecall: recallFor('high'),
    normalRecall: recallFor('normal'),
  };
}

function compareFailures(a: FailureEntry, b: FailureEntry): number {
  return (
    SEVERITY_RANK[a.severity] - SEVERITY_RANK[b.severity]
    || FAILURE_KINDS.indexOf(a.kind) - FAILURE_KINDS.indexOf(b.kind)
    || a.sampleId.localeCompare(b.sampleId)
    || a.itemId.localeCompare(b.itemId)
    || a.checkId.localeCompare(b.checkId)
  );
}

export function buildReport(input: BuildReportInput): EvalReport {
  const { mode, model, promptVersion, samples, golds, durationMs, generatedAt } = input;
  if (samples.length === 0) throw new Error('buildReport：没有可评测的样本运行结果');

  const goldBySample = new Map<string, GoldSample>();
  for (const gold of golds) {
    if (goldBySample.has(gold.sampleId)) throw new Error(`buildReport：金标准样本重复：${gold.sampleId}`);
    if (gold.checks.length === 0) throw new Error(`buildReport：金标准样本 ${gold.sampleId} 没有检查项`);
    goldBySample.set(gold.sampleId, gold);
  }
  const runBySample = new Map<string, EvalSampleRun>();
  for (const run of samples) {
    if (runBySample.has(run.sampleId)) throw new Error(`buildReport：样本运行结果重复：${run.sampleId}`);
    if (!goldBySample.has(run.sampleId)) throw new Error(`buildReport：缺少金标准样本：${run.sampleId}`);
    runBySample.set(run.sampleId, run);
  }
  for (const gold of golds) {
    if (!runBySample.has(gold.sampleId)) throw new Error(`buildReport：金标准样本 ${gold.sampleId} 没有对应的运行结果`);
  }

  const allEntries: CheckResultEntry[] = [];
  const failures: FailureEntry[] = [];
  const itemErrors: ItemErrorEntry[] = [];
  const failureCounts: Record<FailureKind, number> = { model_error: 0, missing_value: 0, wrong_value: 0, parser_loss: 0 };
  const perSample: SampleStats[] = [];
  const itemEntries = new Map<BidItemId, CheckResultEntry[]>(BID_ITEM_IDS.map((id) => [id, []]));
  const itemRuns = new Map<BidItemId, { samples: number; success: number; error: number; calls: number; durationMs: number }>(
    BID_ITEM_IDS.map((id) => [id, { samples: 0, success: 0, error: 0, calls: 0, durationMs: 0 }]),
  );
  let itemsExpected = 0;
  let itemsSuccess = 0;
  let itemsError = 0;
  let totalCalls = 0;

  for (const run of samples) {
    const gold = goldBySample.get(run.sampleId);
    if (!gold) throw new Error(`buildReport：缺少金标准样本：${run.sampleId}`);
    const itemById = new Map(run.items.map((item) => [item.itemId, item]));
    for (const item of run.items) {
      if (item.status !== 'error') continue;
      itemErrors.push({
        sampleId: run.sampleId,
        itemId: item.itemId,
        calls: item.calls,
        durationMs: item.durationMs,
        error: item.error ?? '未知错误',
      });
    }
    const entries: CheckResultEntry[] = [];
    for (const check of gold.checks) {
      if (!itemEntries.has(check.itemId)) {
        throw new Error(`buildReport：金标检查 ${check.id} 的 itemId 未知：${String(check.itemId)}`);
      }
      const sourceAvailable = run.sourceText === undefined ? true : isSourceAvailable(check, run.sourceText);
      const score = scoreCheck(check, itemById.get(check.itemId), sourceAvailable);
      const entry: CheckResultEntry = {
        sampleId: run.sampleId,
        itemId: check.itemId,
        checkId: check.id,
        severity: check.severity,
        path: check.path,
        description: check.description,
        outcome: score.outcome,
        ...(score.reason !== undefined ? { reason: score.reason } : {}),
        actualExcerpt: score.actualExcerpt,
        sourceAvailable,
      };
      entries.push(entry);
      allEntries.push(entry);
      itemEntries.get(check.itemId)?.push(entry);
      if (score.outcome !== 'hit' && score.reason !== undefined) {
        failureCounts[score.reason]++;
        failures.push({
          sampleId: run.sampleId,
          itemId: check.itemId,
          checkId: check.id,
          severity: check.severity,
          kind: score.reason,
          description: check.description,
          actualExcerpt: score.actualExcerpt,
        });
      }
    }

    let sampleSuccess = 0;
    let sampleError = 0;
    let sampleCalls = 0;
    let sampleDurationMs = 0;
    for (const itemId of BID_ITEM_IDS) {
      const item = itemById.get(itemId);
      const stats = itemRuns.get(itemId);
      if (!stats) continue;
      const ok = item?.status === 'success';
      stats.samples++;
      if (ok) {
        stats.success++;
        sampleSuccess++;
      } else {
        stats.error++;
        sampleError++;
      }
      const calls = item?.calls ?? 0;
      const itemMs = item?.durationMs ?? 0;
      stats.calls += calls;
      stats.durationMs += itemMs;
      sampleCalls += calls;
      sampleDurationMs += itemMs;
    }
    itemsExpected += BID_ITEM_IDS.length;
    itemsSuccess += sampleSuccess;
    itemsError += sampleError;
    totalCalls += sampleCalls;

    perSample.push({
      sampleId: run.sampleId,
      title: run.title,
      markdownChars: run.markdownChars,
      lineCount: run.lineCount,
      chunksPerItem: run.chunksPerItem,
      parser: run.parser,
      warnings: [...run.warnings],
      itemsSuccess: sampleSuccess,
      itemsError: sampleError,
      calls: sampleCalls,
      durationMs: sampleDurationMs,
      ...metricsOf(entries),
      ...severityRecallsOf(entries),
    });
  }

  failures.sort(compareFailures);

  const perItem: ItemStats[] = BID_ITEM_IDS.map((itemId) => {
    const entries = itemEntries.get(itemId) ?? [];
    const stats = itemRuns.get(itemId) ?? { samples: 0, success: 0, error: 0, calls: 0, durationMs: 0 };
    return {
      itemId,
      label: BID_ITEM_BY_ID.get(itemId)?.label ?? itemId,
      samples: stats.samples,
      success: stats.success,
      error: stats.error,
      calls: stats.calls,
      durationMs: stats.durationMs,
      ...metricsOf(entries),
      ...severityRecallsOf(entries),
    };
  });

  const bySeverity: Record<Severity, Metrics> = {
    critical: metricsOf(allEntries.filter((entry) => entry.severity === 'critical')),
    high: metricsOf(allEntries.filter((entry) => entry.severity === 'high')),
    normal: metricsOf(allEntries.filter((entry) => entry.severity === 'normal')),
  };
  const totals: Totals = {
    ...metricsOf(allEntries),
    ...severityRecallsOf(allEntries),
    itemCoverage: itemsExpected === 0 ? 0 : itemsSuccess / itemsExpected,
    itemsExpected,
    itemsSuccess,
    itemsError,
    calls: totalCalls,
    samples: samples.length,
  };

  return {
    schemaVersion: 1,
    mode,
    model,
    promptVersion,
    generatedAt,
    durationMs,
    totals,
    bySeverity,
    perItem,
    perSample,
    failureCounts,
    failures,
    checks: allEntries,
    itemErrors,
  };
}

// ---------------------------------------------------------------- markdown

function pct(value: number | null | undefined): string {
  return value === null || value === undefined ? '—' : `${(value * 100).toFixed(1)}%`;
}

function cell(value: string): string {
  return value.replace(/\|/g, '\\|').replace(/\r?\n/g, ' ').trim();
}

const RATE_BENCHMARK_METRICS: ReadonlySet<BenchmarkMetric> = new Set([
  'criticalRecall',
  'highRecall',
  'normalRecall',
  'recall',
  'sourceAvailableRecall',
  'precision',
  'itemCoverage',
]);

function benchmarkValue(metric: BenchmarkMetric, value: number | null | undefined): string {
  if (value === null || value === undefined) return '—';
  return RATE_BENCHMARK_METRICS.has(metric) ? pct(value) : String(value);
}

function benchmarkRequirement(gate: { metric: BenchmarkMetric; op: 'eq' | 'gte'; target: number }): string {
  const symbol = gate.op === 'eq' ? '=' : '≥';
  return `${symbol} ${benchmarkValue(gate.metric, gate.target)}`;
}

function benchmarkDelta(metric: BenchmarkMetric, actual: number | null, reference: number | undefined): string {
  if (actual === null || reference === undefined) return '—';
  if (RATE_BENCHMARK_METRICS.has(metric)) {
    const points = (actual - reference) * 100;
    return `${points >= 0 ? '+' : ''}${points.toFixed(1)} pp`;
  }
  const delta = actual - reference;
  return `${delta >= 0 ? '+' : ''}${delta}`;
}

const FAILURE_KIND_LABEL: Record<FailureKind, string> = {
  model_error: '模型调用、JSON 解析或归一化失败',
  missing_value: '字段缺失或为空',
  wrong_value: '有值但与金标不符（match 未全中或触发 notMatch）',
  parser_loss: '源文本缺失该要点（解析丢字/乱码或正则与原文不符），不归咎模型',
};

export function renderMarkdownReport(report: EvalReport): string {
  const { totals } = report;
  const lines: string[] = [];
  lines.push('# 研学标书 18 项提取评测报告', '');
  lines.push(`- 模式：${report.mode}`);
  lines.push(`- 模型：${report.model}`);
  lines.push(`- 提示词版本：${report.promptVersion}`);
  lines.push(`- 生成时间：${report.generatedAt}`);
  lines.push(`- 评测耗时：${report.durationMs} ms`);
  lines.push(`- 样本数：${totals.samples}`);
  lines.push(`- 金标检查项：${totals.checks}`);
  lines.push('');
  if (report.benchmark) {
    const benchmark = report.benchmark;
    lines.push('## Benchmark 判定', '');
    lines.push(`- Benchmark：\`${benchmark.id}@${benchmark.version}\``);
    lines.push(`- 运行模式：${benchmark.mode}`);
    lines.push(`- 判定：**${benchmark.passed ? 'PASS' : 'FAIL'}**${benchmark.mode === 'mock' ? '（Mock 运行永远不算通过）' : '（仅代表本次运行）'}`);
    lines.push('');
    lines.push('| 指标 | 门槛 | 本次实测 | 结果 |');
    lines.push('|---|---|---|---|');
    for (const gate of benchmark.gates) {
      lines.push(`| ${gate.metric} | ${benchmarkRequirement(gate)} | ${benchmarkValue(gate.metric, gate.actual)} | ${gate.passed ? 'PASS' : 'FAIL'} |`);
    }
    lines.push('');
    if (benchmark.reference) {
      const reference = benchmark.reference;
      lines.push(`### 参考基线（历史单次运行，不参与本次判定）`, '');
      lines.push(`- 模型：${reference.displayName}（\`${reference.model}\`）`);
      lines.push(`- 记录：${reference.recordedAt} · \`${reference.run}\``);
      lines.push('');
      lines.push('| 指标 | 参考 | 本次 | 差值（本次 - 参考） |');
      lines.push('|---|---|---|---|');
      for (const gate of benchmark.gates) {
        const baseline = reference.metrics[gate.metric];
        lines.push(`| ${gate.metric} | ${benchmarkValue(gate.metric, baseline)} | ${benchmarkValue(gate.metric, gate.actual)} | ${benchmarkDelta(gate.metric, gate.actual, baseline)} |`);
      }
      lines.push('');
    }
  }
  lines.push(
    '> 口径说明：精度（precision）只对金标检查覆盖的字段计算，未标注的字段即使漏抽或抽错也不扣分，'
    + '因此 precision 只是“已抽取值与金标不矛盾”的乐观指标，不等同于字段级精确率。'
    + '本评测的金标是“关键要点召回清单”，不是穷尽标注；请以 recall 与 criticalRecall 为主，结合 precision 一起看。',
  );
  lines.push('>');
  lines.push(
    '> 源文本可得性（sourceAvailable）是**正则存在性启发式**：只看 match 正则能否在去空白后的解析 Markdown 任意位置找到（忽略 notMatch）；'
    + '找不到即把该检查记为 parser_loss（解析损失），不归咎模型。它分不清“解析丢字/乱码”与“金标正则写法与原文不一致”。'
    + 'sourceAvailableRecall 只在可得检查里算 hits / checks；recall 仍是端到端 hits / 全部 checks（parser_loss 计入未命中）。',
  );
  lines.push('>');
  lines.push('> 正则匹配前，候选字段文本与解析 Markdown 都会去掉全部 Unicode 空白（空格、换行、全角空格等），因此跨行拆开的词与日期（如“四天三晚”“2025年07月18日”）可直接命中；金标正则不要依赖字面空格或换行。');
  if (report.mode === 'mock') {
    lines.push('>');
    lines.push('> 本次为 Mock 模式：模型输出是固定占位内容，只用于验证评测链路与评分逻辑，不代表任何真实模型的抽取质量。');
  }
  lines.push('');

  lines.push('## 总体指标', '');
  lines.push('| 指标 | 数值 | 说明 |');
  lines.push('|---|---|---|');
  lines.push(`| 检查项 checks | ${totals.checks} | 金标要点总数 |`);
  lines.push(`| 命中 hits | ${totals.hits} | 必选正则全部命中且未触发 notMatch |`);
  lines.push(`| 缺失 misses | ${totals.misses} | model_error ${report.failureCounts.model_error} + missing_value ${report.failureCounts.missing_value} + parser_loss ${report.failureCounts.parser_loss} |`);
  lines.push(`| 错误 wrongs | ${totals.wrongs} | 抽到了值但与金标不符 |`);
  lines.push(`| 召回率 recall | ${pct(totals.recall)} | hits / checks（端到端口径，解析损失计入分母并算未命中） |`);
  lines.push(`| 源文本可得召回 sourceAvailableRecall | ${pct(totals.sourceAvailableRecall)} | 仅统计 sourceAvailable=true 的检查：这些检查的 hits / checks |`);
  lines.push(`| 解析损失检查项 parserLossChecks | ${totals.parserLossChecks} | 源文本里找不到该要点的 match 正则，不归咎模型 |`);
  lines.push(`| 精度 precision | ${pct(totals.precision)} | hits / (hits + wrongs)，仅金标覆盖字段，口径不变 |`);
  lines.push(`| 关键项召回 criticalRecall | ${pct(totals.criticalRecall)} | severity=critical 的 hits / checks |`);
  lines.push(`| 高优先级召回 highRecall | ${pct(totals.highRecall)} | severity=high 的 hits / checks |`);
  lines.push(`| 普通召回 normalRecall | ${pct(totals.normalRecall)} | severity=normal 的 hits / checks |`);
  lines.push(`| 解析项覆盖率 itemCoverage | ${pct(totals.itemCoverage)} | 成功项 ${totals.itemsSuccess} / 应跑项 ${totals.itemsExpected} |`);
  lines.push(`| 模型调用次数 calls | ${totals.calls} | 实际 llm.complete 调用数 |`);
  lines.push('');

  lines.push('## 按严重度', '');
  lines.push('| 严重度 | 检查项 | 命中 | 缺失 | 错误 | 召回率 | 精度 |');
  lines.push('|---|---|---|---|---|---|---|');
  for (const severity of SEVERITIES) {
    const m = report.bySeverity[severity];
    lines.push(`| ${severity} | ${m.checks} | ${m.hits} | ${m.misses} | ${m.wrongs} | ${pct(m.recall)} | ${pct(m.precision)} |`);
  }
  lines.push('');

  lines.push('## 按解析项', '');
  lines.push('| 解析项 | 名称 | 成功/出错 | 调用 | 检查项 | 命中 | 缺失 | 错误 | 解析损失 | 召回率 | 精度 |');
  lines.push('|---|---|---|---|---|---|---|---|---|---|---|');
  for (const item of report.perItem) {
    lines.push(
      `| ${item.itemId} | ${cell(item.label)} | ${item.success}/${item.error} | ${item.calls} | ${item.checks} | ${item.hits} | ${item.misses} | ${item.wrongs} | ${item.parserLossChecks} | ${pct(item.recall)} | ${pct(item.precision)} |`,
    );
  }
  lines.push('');

  lines.push('## 按样本', '');
  lines.push('| 样本 | 标题 | Markdown 字符 | 切块/项 | 项成功/失败 | 调用 | 检查项 | 命中 | 缺失 | 错误 | 解析损失 | 源文本可得召回 | 召回率 | 精度 | 耗时(ms) |');
  lines.push('|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|');
  for (const sample of report.perSample) {
    lines.push(
      `| ${cell(sample.sampleId)} | ${cell(sample.title)} | ${sample.markdownChars} | ${sample.chunksPerItem} | ${sample.itemsSuccess}/${sample.itemsError} | ${sample.calls} | ${sample.checks} | ${sample.hits} | ${sample.misses} | ${sample.wrongs} | ${sample.parserLossChecks} | ${pct(sample.sourceAvailableRecall)} | ${pct(sample.recall)} | ${pct(sample.precision)} | ${sample.durationMs} |`,
    );
  }
  lines.push('');

  lines.push('## 失败分析', '');
  lines.push('| 失败类型 | 数量 | 含义 |');
  lines.push('|---|---|---|');
  for (const kind of FAILURE_KINDS) {
    lines.push(`| ${kind} | ${report.failureCounts[kind]} | ${FAILURE_KIND_LABEL[kind]} |`);
  }
  lines.push('');
  if (report.failures.length === 0) {
    lines.push('### 主要失败项', '', '无失败：全部金标检查命中。', '');
  } else {
    lines.push(`### 主要失败项（按严重度排序，最多 ${TOP_FAILURES_IN_MARKDOWN} 条，共 ${report.failures.length} 条）`, '');
    lines.push('| 样本 | 解析项 | 检查 | 严重度 | 类型 | 实际摘录 | 说明 |');
    lines.push('|---|---|---|---|---|---|---|');
    for (const failure of report.failures.slice(0, TOP_FAILURES_IN_MARKDOWN)) {
      lines.push(
        `| ${cell(failure.sampleId)} | ${failure.itemId} | ${cell(failure.checkId)} | ${failure.severity} | ${failure.kind} | ${cell(failure.actualExcerpt || '（空）')} | ${cell(failure.description)} |`,
      );
    }
    lines.push('');
    if (report.failures.length > TOP_FAILURES_IN_MARKDOWN) {
      lines.push(`其余 ${report.failures.length - TOP_FAILURES_IN_MARKDOWN} 条见 JSON 报告的 \`failures\` 字段。`, '');
    }
  }

  const itemErrors = report.itemErrors ?? [];
  if (itemErrors.length > 0) {
    lines.push(`### 失败调用错误（共 ${itemErrors.length} 项，已脱敏）`, '');
    lines.push('| 样本 | 解析项 | 调用 | 耗时(ms) | 错误 |');
    lines.push('|---|---|---|---|---|');
    for (const itemError of itemErrors) {
      lines.push(`| ${cell(itemError.sampleId)} | ${itemError.itemId} | ${itemError.calls} | ${itemError.durationMs} | ${cell(itemError.error)} |`);
    }
    lines.push('');
  }

  return `${lines.join('\n')}\n`;
}
