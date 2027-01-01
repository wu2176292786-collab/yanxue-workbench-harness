/**
 * 研学标书 18 项提取评测 — 领域类型。
 * 评测复用生产抽取链路（提示词 / salvageJson / normalize / merge），
 * 用确定性的金标要点检查打分，不调用任何 LLM 裁判。
 */
import type { BidItemId } from '../types.ts';

export type Severity = 'critical' | 'high' | 'normal';

export interface GoldCheck {
  id: string;
  itemId: BidItemId;
  /** 归一化结果里的点路径，如 `budget`、`items.name`、`items[0].name`。 */
  path: string;
  severity: Severity;
  description: string;
  /** JS 正则源码字符串；全部命中解析文本才算 hit。 */
  match: string[];
  /** JS 正则源码字符串；任一命中即判 wrong。 */
  notMatch?: string[];
}

export interface GoldSample {
  sampleId: string;
  title: string;
  checks: GoldCheck[];
}

export type CheckOutcome = 'hit' | 'miss' | 'wrong';

/**
 * 失败分类：
 *  - parser_loss：金标 match 正则在解析出的源文本里找不全，模型没拿到完整原文（不归咎模型）；
 *  - model_error：该项模型调用、JSON 解析或归一化失败；
 *  - missing_value：字段为空或路径不存在；
 *  - wrong_value：字段有值但与金标不符。
 */
export type FailureKind = 'model_error' | 'missing_value' | 'wrong_value' | 'parser_loss';

export interface CheckScore {
  outcome: CheckOutcome;
  /** miss / wrong 时给出原因；hit 时没有。 */
  reason?: FailureKind;
  /** 解析出的字段文本的单行摘录；缺失或模型出错时为空串。 */
  actualExcerpt: string;
}

export interface EvalItemResult {
  itemId: BidItemId;
  status: 'success' | 'error';
  result: Record<string, unknown> | null;
  error?: string;
  calls: number;
  durationMs: number;
  model?: string;
}

export interface EvalSampleRun {
  sampleId: string;
  title: string;
  markdownChars: number;
  lineCount: number;
  chunksPerItem: number;
  parser: string;
  warnings: string[];
  items: EvalItemResult[];
  /**
   * 解析出的 Markdown 原文，用于源文本可得性启发式（sourceAvailable）。
   * runEvaluation 总是填入；手写运行结果不提供时视为源文本可得（不做 parser_loss 判定）。
   * 只作为评分输入留在内存，不写进报告 JSON。
   */
  sourceText?: string;
}

export type EvalMode = 'mock' | 'live';

export interface Metrics {
  checks: number;
  hits: number;
  misses: number;
  wrongs: number;
  /** 因源文本缺失而被记为 parser_loss 的检查数（outcome=miss）。 */
  parserLossChecks: number;
  /** hits / checks；没有检查项时为 null。端到端口径，解析损失也计入分母并算未命中。 */
  recall: number | null;
  /** 仅统计 sourceAvailable=true 的检查：这些检查里的 hits / checks；没有可得检查时为 null。 */
  sourceAvailableRecall: number | null;
  /** hits / (hits + wrongs)；分母为 0 时为 null。仅覆盖金标检查过的字段，口径不变。 */
  precision: number | null;
}

export interface SeverityRecalls {
  criticalRecall: number | null;
  highRecall: number | null;
  normalRecall: number | null;
}

export interface Totals extends Metrics, SeverityRecalls {
  itemCoverage: number;
  itemsExpected: number;
  itemsSuccess: number;
  itemsError: number;
  calls: number;
  samples: number;
}

export interface ItemStats extends Metrics, SeverityRecalls {
  itemId: BidItemId;
  label: string;
  samples: number;
  success: number;
  error: number;
  calls: number;
  durationMs: number;
}

export interface SampleStats extends Metrics, SeverityRecalls {
  sampleId: string;
  title: string;
  markdownChars: number;
  lineCount: number;
  chunksPerItem: number;
  parser: string;
  warnings: string[];
  itemsSuccess: number;
  itemsError: number;
  calls: number;
  durationMs: number;
}

export interface CheckResultEntry {
  sampleId: string;
  itemId: BidItemId;
  checkId: string;
  severity: Severity;
  path: string;
  description: string;
  outcome: CheckOutcome;
  reason?: FailureKind;
  actualExcerpt: string;
  /** 所有 match 正则能否在去空白后的解析 Markdown 里找到（notMatch 不参与该启发式）。 */
  sourceAvailable: boolean;
}

export interface FailureEntry {
  sampleId: string;
  itemId: BidItemId;
  checkId: string;
  severity: Severity;
  kind: FailureKind;
  description: string;
  actualExcerpt: string;
}

/** 某个解析项失败的调用级诊断（错误文本已脱敏并截断）。 */
export interface ItemErrorEntry {
  sampleId: string;
  itemId: BidItemId;
  calls: number;
  durationMs: number;
  error: string;
}

/** Benchmark 可判定的指标，均为 Totals 上的数值字段。 */
export type BenchmarkMetric =
  | 'parserLossChecks'
  | 'criticalRecall'
  | 'highRecall'
  | 'normalRecall'
  | 'recall'
  | 'sourceAvailableRecall'
  | 'precision'
  | 'itemCoverage';

export type BenchmarkGateOp = 'eq' | 'gte';

export interface BenchmarkGate {
  metric: BenchmarkMetric;
  op: BenchmarkGateOp;
  target: number;
}

export interface BenchmarkProtocol {
  promptVersion: string;
  chunkChars: number;
  temperature: number;
  itemsPerSample: number;
}

export interface BenchmarkReference {
  model: string;
  displayName: string;
  run: string;
  recordedAt: string;
  metrics: Partial<Record<BenchmarkMetric, number>>;
}

export interface BenchmarkDatasetPin {
  /** 相对 benchmark 定义文件所在目录的 corpus 路径。 */
  corpus: string;
  /** 相对路径 → 期望 sha256（小写十六进制）。必须至少固定 corpus 与所有金标文件。 */
  files: Record<string, string>;
}

export interface BenchmarkManifest {
  schemaVersion: 1;
  id: string;
  version: string;
  description: string;
  dataset: BenchmarkDatasetPin;
  protocol: BenchmarkProtocol;
  gates: BenchmarkGate[];
  reference?: BenchmarkReference;
}

export interface BenchmarkGateResult extends BenchmarkGate {
  actual: number | null;
  passed: boolean;
}

export interface BenchmarkResult {
  id: string;
  version: string;
  mode: EvalMode;
  passed: boolean;
  gates: BenchmarkGateResult[];
  reference?: BenchmarkReference;
}

export interface EvalReport {
  schemaVersion: 1;
  mode: EvalMode;
  model: string;
  promptVersion: string;
  generatedAt: string;
  durationMs: number;
  totals: Totals;
  bySeverity: Record<Severity, Metrics>;
  perItem: ItemStats[];
  perSample: SampleStats[];
  failureCounts: Record<FailureKind, number>;
  failures: FailureEntry[];
  /** 每个金标检查的逐条结果，保持样本顺序与金标内顺序。 */
  checks: CheckResultEntry[];
  /** 调用级失败原因；即使错误检查落在 parser_loss 下也保留便于诊断模型路由问题。 */
  itemErrors: ItemErrorEntry[];
  /** 仅使用 --benchmark 运行时存在。 */
  benchmark?: BenchmarkResult;
}

export interface BuildReportInput {
  mode: EvalMode;
  model: string;
  promptVersion: string;
  samples: EvalSampleRun[];
  golds: GoldSample[];
  durationMs: number;
  generatedAt: string;
}
