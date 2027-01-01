/**
 * 标书提取 Benchmark — 定义校验与确定性判定。
 * 不读文件、不调用模型、不依赖时间；文件哈希与协议核对由 CLI 在调用模型前完成。
 */
import type {
  BenchmarkGate,
  BenchmarkManifest,
  BenchmarkMetric,
  BenchmarkReference,
  BenchmarkResult,
  EvalMode,
  Totals,
} from './types.ts';

export const BENCHMARK_METRICS: readonly BenchmarkMetric[] = [
  'parserLossChecks',
  'criticalRecall',
  'highRecall',
  'normalRecall',
  'recall',
  'sourceAvailableRecall',
  'precision',
  'itemCoverage',
];

const COUNT_METRICS: ReadonlySet<BenchmarkMetric> = new Set(['parserLossChecks']);
const SHA256_RE = /^[0-9a-f]{64}$/;

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isMetric(value: unknown): value is BenchmarkMetric {
  return typeof value === 'string' && (BENCHMARK_METRICS as readonly string[]).includes(value);
}

/** 只接受定义目录内的 POSIX 相对路径，拒绝绝对路径、反斜杠与任何 `..` 段。 */
export function isSafeBenchmarkPath(path: unknown): path is string {
  if (typeof path !== 'string' || path === '' || path !== path.trim()) return false;
  if (path.startsWith('/') || path.includes('\\') || path.includes('\0')) return false;
  return !path.split('/').some((segment) => segment === '' || segment === '.' || segment === '..');
}

function nonEmptyString(value: unknown, where: string): string {
  if (typeof value !== 'string' || value.trim() === '') throw new Error(`${where} 必须是非空字符串`);
  return value;
}

function validateReference(raw: unknown, where: string): BenchmarkReference {
  if (!isPlainObject(raw)) throw new Error(`${where} 必须是对象`);
  const metrics: Partial<Record<BenchmarkMetric, number>> = {};
  if (!isPlainObject(raw.metrics)) throw new Error(`${where}.metrics 必须是对象`);
  for (const [metric, value] of Object.entries(raw.metrics)) {
    if (!isMetric(metric)) throw new Error(`${where}.metrics 含未知指标：${metric}`);
    if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) {
      throw new Error(`${where}.metrics.${metric} 必须是非负有限数值`);
    }
    metrics[metric] = value;
  }
  return {
    model: nonEmptyString(raw.model, `${where}.model`),
    displayName: nonEmptyString(raw.displayName, `${where}.displayName`),
    run: nonEmptyString(raw.run, `${where}.run`),
    recordedAt: nonEmptyString(raw.recordedAt, `${where}.recordedAt`),
    metrics,
  };
}

export function validateBenchmarkManifest(raw: unknown, sourceLabel = 'benchmark'): BenchmarkManifest {
  const where = sourceLabel;
  if (!isPlainObject(raw)) throw new Error(`${where}：顶层必须是对象`);
  if (raw.schemaVersion !== 1) throw new Error(`${where}：schemaVersion 必须为 1`);
  const id = nonEmptyString(raw.id, `${where}.id`);
  const version = nonEmptyString(raw.version, `${where}.version`);
  const description = nonEmptyString(raw.description, `${where}.description`);

  if (!isPlainObject(raw.dataset)) throw new Error(`${where}.dataset 必须是对象`);
  if (!isSafeBenchmarkPath(raw.dataset.corpus)) {
    throw new Error(`${where}.dataset.corpus 必须是定义目录内的相对路径`);
  }
  const corpus = raw.dataset.corpus;
  if (!isPlainObject(raw.dataset.files) || Object.keys(raw.dataset.files).length === 0) {
    throw new Error(`${where}.dataset.files 必须是非空对象`);
  }
  const files: Record<string, string> = {};
  for (const [path, hash] of Object.entries(raw.dataset.files)) {
    if (!isSafeBenchmarkPath(path)) throw new Error(`${where}.dataset.files 路径不安全：${path}`);
    if (typeof hash !== 'string' || !SHA256_RE.test(hash)) {
      throw new Error(`${where}.dataset.files["${path}"] 必须是 64 位小写十六进制 sha256`);
    }
    files[path] = hash;
  }
  if (!Object.prototype.hasOwnProperty.call(files, corpus)) {
    throw new Error(`${where}.dataset.files 必须固定 corpus 文件 ${corpus}`);
  }

  if (!isPlainObject(raw.protocol)) throw new Error(`${where}.protocol 必须是对象`);
  const promptVersion = nonEmptyString(raw.protocol.promptVersion, `${where}.protocol.promptVersion`);
  const chunkChars = raw.protocol.chunkChars;
  if (typeof chunkChars !== 'number' || !Number.isInteger(chunkChars) || chunkChars <= 0) {
    throw new Error(`${where}.protocol.chunkChars 必须是正整数`);
  }
  const temperature = raw.protocol.temperature;
  if (typeof temperature !== 'number' || !Number.isFinite(temperature) || temperature < 0 || temperature > 2) {
    throw new Error(`${where}.protocol.temperature 必须是 0 到 2 的有限数值`);
  }
  const itemsPerSample = raw.protocol.itemsPerSample;
  if (typeof itemsPerSample !== 'number' || !Number.isInteger(itemsPerSample) || itemsPerSample <= 0) {
    throw new Error(`${where}.protocol.itemsPerSample 必须是正整数`);
  }

  if (!Array.isArray(raw.gates) || raw.gates.length === 0) throw new Error(`${where}.gates 必须是非空数组`);
  const gates: BenchmarkGate[] = [];
  const seen = new Set<BenchmarkMetric>();
  for (let i = 0; i < raw.gates.length; i++) {
    const gate = raw.gates[i];
    const at = `${where}.gates[${i}]`;
    if (!isPlainObject(gate)) throw new Error(`${at} 必须是对象`);
    if (!isMetric(gate.metric)) throw new Error(`${at}.metric 未知：${String(gate.metric)}`);
    if (seen.has(gate.metric)) throw new Error(`${at}.metric 重复：${gate.metric}`);
    seen.add(gate.metric);
    if (gate.op !== 'eq' && gate.op !== 'gte') throw new Error(`${at}.op 只能是 eq 或 gte`);
    const target = gate.target;
    if (typeof target !== 'number' || !Number.isFinite(target) || target < 0) {
      throw new Error(`${at}.target 必须是非负有限数值`);
    }
    if (COUNT_METRICS.has(gate.metric)) {
      if (!Number.isInteger(target)) throw new Error(`${at}.target 对计数指标必须是整数`);
    } else if (target > 1) {
      throw new Error(`${at}.target 对比例指标必须在 0 到 1 之间`);
    }
    gates.push({ metric: gate.metric, op: gate.op, target });
  }

  const reference = raw.reference === undefined ? undefined : validateReference(raw.reference, `${where}.reference`);
  return {
    schemaVersion: 1,
    id,
    version,
    description,
    dataset: { corpus, files },
    protocol: { promptVersion, chunkChars, temperature, itemsPerSample },
    gates,
    ...(reference !== undefined ? { reference } : {}),
  };
}

function actualMetric(totals: Totals, metric: BenchmarkMetric): number | null {
  const value = (totals as unknown as Record<string, unknown>)[metric];
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

/**
 * 按定义顺序逐门判定。任何缺失/非数值指标都算不通过；
 * Mock 运行永远不算通过，因为占位输出不能代表模型质量。
 */
export function evaluateBenchmark(
  manifest: Pick<BenchmarkManifest, 'id' | 'version' | 'gates' | 'reference'>,
  report: { mode: EvalMode; totals: Totals },
): BenchmarkResult {
  const gates = manifest.gates.map((gate) => {
    const actual = actualMetric(report.totals, gate.metric);
    const passed = actual !== null && (gate.op === 'eq' ? actual === gate.target : actual >= gate.target);
    return { metric: gate.metric, op: gate.op, target: gate.target, actual, passed };
  });
  return {
    id: manifest.id,
    version: manifest.version,
    mode: report.mode,
    passed: report.mode === 'live' && gates.every((gate) => gate.passed),
    gates,
    ...(manifest.reference !== undefined ? { reference: manifest.reference } : {}),
  };
}
