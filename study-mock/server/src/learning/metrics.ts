/** 学习日报只读服务端选定的作用域。事件独立于任务累计 usage，避免跨日重算及重试重计。 */
import { createHash, randomUUID } from 'node:crypto';
import { HttpError } from '../errors.ts';
import type { ContextStore } from '../context/store.ts';
import type { TextLlmResult } from '../plans/llm.ts';
import type { LearnCtx } from './ledger.ts';
import { beijingDay, LearningRefusal, type LedgerEntry, type ReviewJob } from './model.ts';
import { reviewLabels, safeFailure, type Failure, type Source } from './diagnostics.ts';

type Decision = 'accept' | 'edit' | 'reject' | 'defer';
type Reason = 'incorrect' | 'duplicate' | 'scope' | 'one_time';
type Purpose = 'initial' | 'read' | 'rescue';

/** at 为实际发生时间（毫秒），模型调用传开始时间，包括抛错的调用。 */
export type MetricEvent = { at?: number } & (
  | { type: 'call'; jobId: string; attempt: number; round: number; model: string; modelVersion?: string;
      usage: TextLlmResult['usage']; durationMs: number; purpose?: Purpose; truncated?: boolean; failed?: boolean;
      failure?: Failure; billed?: { amount: number; currency: string } }
  | { type: 'denied'; reason: string; requestId?: string }
  | { type: 'cleanup_failed'; requestId?: string }
  | { type: 'candidate_shown'; candidateId: string; createdAt?: number; expiresAt?: number }
  | { type: 'decision'; candidateId: string; decision: Decision; reason?: Reason }
  | { type: 'rejection'; jobId: string; attempt: number; count: number }
);

const key = (...parts: unknown[]) => createHash('sha256').update(JSON.stringify(parts)).digest('hex');
const count = (n: unknown): n is number => typeof n === 'number' && Number.isSafeInteger(n) && n >= 0;
const label = (s: unknown) => typeof s === 'string' && /^[A-Za-z0-9][A-Za-z0-9_./:-]{0,95}$/.test(s)
  && !/(?:^sk-|^bearer|[0-9]{11}|:[/][/])/i.test(s) ? s : null;

const amount = (n: unknown): n is number => typeof n === 'number' && Number.isFinite(n) && n >= 0;
const currencyCode = (s: unknown): s is string => typeof s === 'string' && /^[A-Z]{3}$/.test(s);

function priceSnapshot(p: unknown) {
  if (!p || typeof p !== 'object') return null;
  const { version, effectiveAt, currency, unit, input, output } = p as Record<string, unknown>;
  const name = label(version);
  if (!name || !count(effectiveAt) || !currencyCode(currency) || !amount(input) || !amount(output)
    || (unit !== 'per_token' && unit !== 'per_million_tokens')) return null;
  return { version: name, effectiveAt, currency, unit, input, output };
}

/**
 * YX_LEARNING_PRICES_JSON 为计量价数组，effectiveAt 是生效毫秒，unit 也可用 per_token。
 * [{"model":"stub-flash","version":"v1","effectiveAt":0,"currency":"CNY","unit":"per_million_tokens","input":2,"output":8}]
 * 可选 modelVersion 精确匹配。采用当前模型最近生效的版本，不用展示价或默认价。
 */
function priceAt(model: string | null, modelVersion: string | null, at: number) {
  const raw = process.env.YX_LEARNING_PRICES_JSON;
  if (!model || !raw) return null;
  let rows: unknown;
  try { rows = JSON.parse(raw); } catch { return null; }
  if (!Array.isArray(rows)) return null;
  const active = rows.filter(p => p?.model === model && (p.modelVersion === undefined || p.modelVersion === modelVersion)
    && count(p.effectiveAt) && p.effectiveAt <= at);
  const exact = active.filter(p => p.modelVersion !== undefined);
  const [p, next] = (exact.length ? exact : active).sort((a, b) => b.effectiveAt - a.effectiveAt);
  return p && next?.effectiveAt !== p.effectiveAt ? priceSnapshot(p) : null;
}

type CallEvent = Extract<MetricEvent, { type: 'call' }>;

/** 入库和导出都按白名单选取字段。读历史回执时只验证快照，绝不重新查价。 */
function callReceipt(e: Pick<CallEvent, 'type' | 'attempt' | 'round' | 'usage' | 'truncated' | 'failed'> & {
  model: string | null; modelVersion?: string | null; durationMs: number | null;
  purpose?: string; failure?: Failure; billed?: CallEvent['billed'] | null;
}, job: string, at: number, price: ReturnType<typeof priceSnapshot>) {
  const usage = e.usage && count(e.usage.promptTokens) && count(e.usage.completionTokens)
    ? { promptTokens: e.usage.promptTokens, completionTokens: e.usage.completionTokens } : null;
  const model = label(e.model);
  const modelVersion = label(e.modelVersion);
  const billed = e.billed && amount(e.billed.amount) && currencyCode(e.billed.currency)
    ? { amount: e.billed.amount, currency: e.billed.currency } : null;
  return {
    type: e.type, at, job, attempt: e.attempt, round: e.round, model, modelVersion, usage, billed, price,
    durationMs: count(e.durationMs) ? e.durationMs : null,
    purpose: e.purpose === 'rescue' || e.purpose === 'read' ? e.purpose : 'initial',
    truncated: e.truncated === true, failed: e.failed === true,
    ...(e.failed === true ? { failure: safeFailure(e.failure) } : {}),
  };
}
type Call = ReturnType<typeof callReceipt>;
type Receipt = Call
  | { type: 'rejection'; at: number; job: string; attempt: number; count: number }
  | { type: 'denied'; at: number; reason: ReturnType<typeof denial> }
  | { type: 'cleanup_failed'; at: number }
  | { type: 'candidate_shown'; at: number; candidate: string; job?: string; createdAt?: number; expiresAt?: number }
  | { type: 'decision'; at: number; candidate: string; job?: string; decision: Decision; reason: Reason | 'unknown' };

const rejectReason = (r: unknown) => r === 'incorrect' || r === 'duplicate' || r === 'scope' || r === 'one_time' ? r : 'unknown';

function denial(code: string) {
  switch (code) {
    case 'user_only': case 'forbidden': case 'unauthorized': case 'type_forbidden': case 'membership_inactive': case 'not_enrolled':
    case 'no_allowed_types': case 'member_consent_required': case 'org_consent_required': return 'unauthorized';
    case 'daily_cap': return 'daily_cap';
    case 'expired': case 'stale_context': case 'candidate_expired': return 'expired';
    case 'disabled': case 'auto_review_off': case 'learning_disabled': case 'platform_paused':
    case 'org_paused': case 'member_paused': case 'platform_off': case 'not_started': return 'disabled';
    case 'model_unconfigured': case 'system': return 'system';
    default: return 'other';
  }
}

/** 只写白名单字段。首次回执获胜，幂等键不含日期、到达时间和价格。 */
export async function recordMetric(ctx: LearnCtx, event: MetricEvent): Promise<void> {
  try {
    if (ctx.store.savepoint) await ctx.store.savepoint(() => writeMetric(ctx, event));
    else await writeMetric(ctx, event);
  } catch { /* 监控故障不阻止复盘，也不转发可能含正文的异常。 */ }
}

async function writeMetric(ctx: LearnCtx, event: MetricEvent): Promise<void> {
  const at = event.at ?? ctx.now();
  if (!count(at)) return;
  if (event.type === 'call') {
    if (!event.jobId || !count(event.attempt) || !count(event.round)) return;
    const id = key(event.type, event.jobId, event.attempt, event.round);
    const price = priceAt(label(event.model), label(event.modelVersion), at);
    await ctx.store.put(ctx.scope, 'learning_event', id, callReceipt(event, key(event.jobId), at, price), 0);
  } else if (event.type === 'rejection' && event.jobId && count(event.attempt) && count(event.count)) {
    await ctx.store.put(ctx.scope, 'learning_event', key(event.type, event.jobId, event.attempt),
      { type: event.type, at, job: key(event.jobId), attempt: event.attempt, count: event.count }, 0);
  } else if ((event.type === 'candidate_shown' || event.type === 'decision') && event.candidateId) {
    const candidate = (await ctx.store.get<CandidateRow>(ctx.scope, 'learning_candidate', event.candidateId))?.record;
    const job = candidate?.jobId ? key(candidate.jobId) : undefined;
    if (event.type === 'decision') {
      if (!['accept', 'edit', 'reject', 'defer'].includes(event.decision)) return;
      const id = key(event.type, event.candidateId, event.decision === 'defer');
      await ctx.store.put(ctx.scope, 'learning_event', id, { type: event.type, at, candidate: key(event.candidateId),
        job, decision: event.decision, reason: rejectReason(event.reason) }, 0);
      return;
    }
    // 原文到期清理后仍能区分过期和未评价，主动清除会连同事件一起删除。
    const dates = count(event.createdAt) && count(event.expiresAt) ? event : candidate;
    const createdAt = count(dates?.createdAt) ? dates.createdAt : undefined;
    const expiresAt = count(dates?.expiresAt) ? dates.expiresAt : undefined;
    await ctx.store.put(ctx.scope, 'learning_event', key(event.type, event.candidateId),
      { type: event.type, at, candidate: key(event.candidateId), job, createdAt, expiresAt }, 0);
  } else if (event.type === 'denied' || event.type === 'cleanup_failed') {
    const id = key(event.type, event.requestId || randomUUID());
    const receipt = event.type === 'denied' ? { type: event.type, at, reason: denial(event.reason) } : { type: event.type, at };
    await ctx.store.put(ctx.scope, 'learning_event', id, receipt, 0);
  }
}

// 有部分回执时只加总已知用量，缺失的次数必须同列。费用总计要求用量完整。
function tokenCounts(calls: Call[]) {
  let promptTokens = 0, completionTokens = 0, missingUsage = 0;
  for (const { usage } of calls) {
    if (!usage) { missingUsage++; continue; }
    promptTokens += usage.promptTokens;
    completionTokens += usage.completionTokens;
  }
  return missingUsage === calls.length ? { promptTokens: null, completionTokens: null, missingUsage }
    : { promptTokens, completionTokens, missingUsage };
}

function consumption(calls: Call[]) {
  const timed = calls.filter(c => c.durationMs !== null);
  return {
    jobs: new Set(calls.map(c => c.job)).size, calls: calls.length, ...tokenCounts(calls),
    durationMs: timed.length ? timed.reduce((n, c) => n + c.durationMs!, 0) : null,
    retryCalls: calls.filter(c => c.attempt > 1).length,
    readCalls: calls.filter(c => c.purpose === 'read').length,
    rescueCalls: calls.filter(c => c.purpose === 'rescue').length,
    truncatedCalls: calls.filter(c => c.truncated).length,
    failedCalls: calls.filter(c => c.failed).length,
  };
}

function groupBy<T>(rows: T[], group: (row: T) => string) {
  const groups = new Map<string, T[]>();
  for (const row of rows) {
    const k = group(row);
    const list = groups.get(k);
    if (list) list.push(row);
    else groups.set(k, [row]);
  }
  return [...groups.keys()].sort().map(k => groups.get(k)!);
}

function usageReport(calls: Call[]) {
  const groups = groupBy(calls, c => JSON.stringify([c.model, c.modelVersion]));
  const byModel = groups.map(group => {
    const { model, modelVersion } = group[0]!;
    return { model, modelVersion, ...consumption(group) };
  });
  return { ...consumption(calls), byModel };
}

// Spawner 的计量单价精确至每 token 12 位小数。汇总前不逐次舍入费用。
const money = (n: number) => Number.isFinite(n) ? Number(n.toFixed(12)) : null;

function costs(calls: Call[]) {
  const currencies = new Set(calls.map(c => c.price?.currency));
  const currency = currencies.size === 1 ? calls[0]?.price?.currency ?? null : null;
  const unpricedCalls = calls.filter(c => !c.price).length;
  const missingUsage = calls.filter(c => !c.usage).length;
  const canEstimate = currency && !missingUsage;
  const unit = (c: Call) => c.price!.unit === 'per_token' ? 1 : 1_000_000;
  const input = canEstimate ? money(calls.reduce((n, c) => n + c.usage!.promptTokens * c.price!.input / unit(c), 0)) : null;
  const output = canEstimate ? money(calls.reduce((n, c) => n + c.usage!.completionTokens * c.price!.output / unit(c), 0)) : null;
  const estimated = input !== null && output !== null ? money(input + output) : null;
  const billed = currency && calls.every(c => c.billed?.currency === currency)
    ? money(calls.reduce((n, c) => n + c.billed!.amount, 0)) : null;
  const difference = billed !== null && estimated !== null ? money(billed - estimated) : null;
  const status = !calls.length ? '无调用' : unpricedCalls ? '未定价' : missingUsage ? '用量未知' : !currency ? '多币种' : '已估算';
  return { status, calls: calls.length, currency, input, output, estimated, billed, difference, unpricedCalls, missingUsage };
}

function costReport(calls: Call[]) {
  const groups = groupBy(calls, c => JSON.stringify([c.model, c.modelVersion, c.price]));
  const byPrice = groups.map(group => {
    const { model, modelVersion, price } = group[0]!;
    const { promptTokens, completionTokens } = tokenCounts(group);
    return { model, modelVersion, version: price?.version ?? null, unit: price?.unit ?? null,
      effectiveAt: price?.effectiveAt ?? null, inputPrice: price?.input ?? null, outputPrice: price?.output ?? null,
      promptTokens, completionTokens, ...costs(group) };
  });
  return { ...costs(calls), byPrice };
}

const ratio = (n: number, total: number) => total ? n / total : null;

type Review = Pick<ReviewJob, 'createdAt' | 'startedAt' | 'finishedAt' | 'attempts'> & {
  status: string; hasContent: boolean; reason: Failure; source: Source; confirmed: boolean; task: number;
};

/** 终态按完成日，队列取统计截止时仍在途的任务。延迟包括排队和重试。 */
function reviewReport(jobs: Review[], start: number, end: number, rejectedOperations: number) {
  let completed = 0, failed = 0, cancelled = 0, expired = 0, noContent = 0, queued = 0, running = 0;
  let oldestQueuedMs: number | null = null;
  let consecutiveFailures = 0;
  let recovery: { failedAt: number; reason: Failure; source: Source; confirmed: boolean; successes: number; firstSuccessAt?: number } | null = null;
  const latencies: number[] = [];
  jobs.sort((a, b) => (a.finishedAt ?? Infinity) - (b.finishedAt ?? Infinity));
  for (const job of jobs) {
    if (job.createdAt > end || end < start) continue;
    const finish = job.finishedAt;
    if (finish === undefined || finish > end) {
      if (job.status !== 'queued' && job.startedAt !== undefined && job.startedAt <= end) running++;
      else {
        queued++;
        oldestQueuedMs = Math.max(oldestQueuedMs ?? 0, end - job.createdAt);
      }
      continue;
    }
    if (job.status === 'done') consecutiveFailures = 0;
    if (job.status === 'failed') consecutiveFailures++;
    if (finish < start) continue;
    if (job.status === 'done') {
      completed++;
      if (recovery && finish > recovery.failedAt && job.source === recovery.source) {
        recovery.firstSuccessAt ??= finish;
        recovery.successes++;
      }
      if (!job.hasContent) noContent++;
    } else if (job.status === 'failed') {
      failed++;
      recovery = { failedAt: finish, reason: job.reason, source: job.source, confirmed: job.confirmed, successes: 0 };
    }
    else if (job.status === 'expired') expired++;
    else if (job.status === 'superseded' || job.status === 'cancelled') cancelled++;
    if ((job.status === 'done' || job.status === 'failed') && finish >= job.createdAt) latencies.push(finish - job.createdAt);
  }
  latencies.sort((a, b) => a - b);
  const percentile = (p: number) => latencies[Math.ceil(latencies.length * p) - 1] ?? null;
  return {
    reviews: { completed, failed, completionRate: ratio(completed, completed + failed), cancelled, expired, queued, running, noContent, rejectedOperations },
    health: { oldestQueuedMs, p50Ms: percentile(0.5), p95Ms: percentile(0.95), consecutiveFailures },
    recovery,
  };
}

// 仅使用候选库中的时间和枚举，原文、提交人、授权版本及完整决策回执不进入报表。
type CandidateRow = {
  id: string; jobId?: string; createdAt: number; expiresAt: number; firstShownAt?: number;
  decidedAt?: number; decision?: Decision; reason?: Reason;
};
type Candidate = {
  createdAt?: number; expiresAt?: number; shownAt?: number; deferredAt?: number;
  final?: { at: number; decision: Exclude<Decision, 'defer'>; reason: Reason | 'unknown' };
};

function candidateState(row: CandidateRow, now: number): Candidate {
  const { createdAt, expiresAt, firstShownAt, decidedAt, decision, reason } = row;
  const state: Candidate = { createdAt, expiresAt };
  if (count(firstShownAt) && firstShownAt <= now) state.shownAt = firstShownAt;
  if (count(decidedAt) && decidedAt <= now) {
    if (decision === 'defer') state.deferredAt = decidedAt;
    if (decision === 'accept' || decision === 'edit' || decision === 'reject') {
      state.final = { at: decidedAt, decision, reason: rejectReason(reason) };
    }
  }
  return state;
}

function quality(rows: Candidate[]) {
  let accepted = 0, edited = 0, rejected = 0;
  const rejectReasons = { incorrect: 0, duplicate: 0, scope: 0, one_time: 0, unknown: 0 };
  for (const { final } of rows) {
    if (final?.decision === 'accept') accepted++;
    if (final?.decision === 'edit') edited++;
    if (final?.decision === 'reject') {
      rejected++;
      rejectReasons[rejectReason(final.reason)]++;
    }
  }
  const evaluated = accepted + edited + rejected;
  return { evaluated, accepted, edited, rejected, rejectReasons,
    acceptRate: ratio(accepted, evaluated), editRate: ratio(edited, evaluated), rejectRate: ratio(rejected, evaluated) };
}

/** 首次展示日分组，跟踪到 now。另列决策发生日，便于核对跨日处理量。 */
function candidateReport(rows: Candidate[], start: number, end: number, now: number) {
  const inDay = (t?: number) => t !== undefined && t >= start && t <= end;
  const created = rows.filter(c => inDay(c.createdAt)).length;
  const cohort = rows.filter(c => inDay(c.shownAt));
  const judgments = quality(cohort);
  let deferred = 0, expired = 0, unevaluated = 0;
  for (const c of cohort) {
    if (c.final) continue;
    if (c.expiresAt !== undefined && c.expiresAt <= now) expired++;
    else if (c.deferredAt !== undefined) deferred++;
    else unevaluated++;
  }
  const decisionsToday = quality(rows.filter(c => inDay(c.final?.at)));
  return { created, shown: cohort.length, coverageRate: ratio(judgments.evaluated, cohort.length),
    ...judgments, deferred, expired, unevaluated, decisionsToday };
}

type LedgerRow = Pick<LedgerEntry, 'id' | 'at' | 'actor' | 'action' | 'target' | 'jobId' | 'rollbackOf' | 'rollbackReason'>;
const contentActions = new Set(['memory', 'create', 'edit', 'patch', 'write_file', 'remove_file', 'delete']);

/** 生效单位是正式内容变更台账。撤销按同一作用域内的原条目去重，不把撤销自己计为又一次生效。 */
function ledgerChanges(rows: LedgerRow[], start: number, end: number, now: number) {
  const rollbacks = new Map<string, LedgerRow>();
  for (const entry of rows) {
    if (!entry.rollbackOf || entry.at > now) continue;
    const previous = rollbacks.get(entry.rollbackOf);
    if (!previous || entry.at < previous.at) rollbacks.set(entry.rollbackOf, entry);
  }
  let rollbacksToday = 0;
  const changes = [];
  for (const row of rows) {
    if (row.rollbackOf || !contentActions.has(row.action) || row.actor === 'lifecycle' || row.at > end) continue;
    const undo = rollbacks.get(row.id);
    if (undo && undo.at >= start && undo.at <= end) rollbacksToday++;
    if (row.at < start) continue;
    const type = row.target.kind === 'method' ? 'method' : row.target.id === 'user' ? 'preference' : 'insight';
    const source = row.actor === 'review' || row.jobId ? 'background_review' : row.actor === 'agent' ? 'foreground' : 'user';
    const reason = undo?.rollbackReason;
    const rollback = !undo ? null : reason === 'correction' || reason === 'cleanup' ? reason : 'unknown';
    changes.push({ type, source, rollback } as const);
  }
  return { changes, rollbacksToday };
}
type Change = ReturnType<typeof ledgerChanges>['changes'][number];

function changeCounts(rows: Change[]) {
  const rollbackReasons = { correction: 0, cleanup: 0, unknown: 0 };
  let rolledBack = 0;
  for (const { rollback } of rows) {
    if (!rollback) continue;
    rollbackReasons[rollback]++;
    rolledBack++;
  }
  return { applied: rows.length, rolledBack, rollbackRate: ratio(rolledBack, rows.length), rollbackReasons };
}

function changeReport(rows: Change[], rollbacksToday: number) {
  const groups = groupBy(rows, c => JSON.stringify([c.source, c.type]));
  const bySourceAndType = groups.map(group => {
    const { source, type } = group[0]!;
    return { source, type, ...changeCounts(group) };
  });
  return { ...changeCounts(rows), rollbacksToday, bySourceAndType };
}

export async function dailyMetrics(store: ContextStore, scopes: string[], day: string, now: number) {
  const start = Date.parse(day + 'T00:00:00+08:00');
  if (!/^[0-9]{4}-[0-9]{2}-[0-9]{2}$/.test(day) || !Number.isFinite(start) || beijingDay(start) !== day) {
    throw new LearningRefusal('invalid_args', '请提供有效的北京时间日期（YYYY-MM-DD）。');
  }
  try {
    return await aggregate(store, scopes, day, start, now);
  } catch {
    // 存储异常有时含 SQL 参数或整条记录，且不能把查询失败伪装成空报表。
    throw new HttpError(503, 'metrics_unavailable', '学习日报暂时无法读取。');
  }
}

type Detail = { at: number; source: Source; task?: number; attempts?: number; reason?: Failure; confirmed?: boolean };
function bucket() {
  return {
    calls: [] as Call[], jobs: [] as Review[], candidates: [] as Candidate[], changes: [] as Change[],
    rejectedOperations: 0, cleanupFailures: 0, rollbacksToday: 0,
    denied: { unauthorized: 0, daily_cap: 0, expired: 0, disabled: 0, system: 0, other: 0 },
    details: {} as Record<string, Detail[]>,
  };
}

async function aggregate(store: ContextStore, scopes: string[], day: string, start: number, now: number) {
  const end = Math.min(now, start + 86_400_000 - 1);
  const labels = reviewLabels();
  let taskNumber = 0;
  const groups = { business: bucket(), test: bucket(), unknown: bucket() };
  const all = bucket();
  const targets = (source: Source) => [all, groups[source]];
  function detail(code: string, row: Detail) {
    for (const group of targets(row.source)) (group.details[code] ??= []).push(row);
  }
  for (const scope of new Set(scopes)) {
    const tasks = new Map<string, { source: Source; task: number; callReason?: (attempt: number, round: number) => Failure }>();
    const sourceOf = (jobId?: string) => jobId ? tasks.get(key(jobId))?.source ?? 'unknown' : 'unknown';
    const candidates = new Map<string, Candidate & { source?: Source }>();
    const rejectionCounts = new Map<string, { total: number; notices: number }>();
    for (const { record: job } of await store.list<ReviewJob>(scope, 'learning_review')) {
      const { status, createdAt, startedAt, finishedAt, lines } = job;
      const { callReason, ...classification } = labels(job);
      const task = ++taskNumber;
      const attempts = count(job.attempts) ? job.attempts : 0;
      if (job.id) tasks.set(key(job.id), { task, source: classification.source, callReason });
      for (const group of targets(classification.source)) {
        group.jobs.push({ status, createdAt, startedAt, finishedAt, task, attempts, hasContent: !!lines?.length, ...classification });
      }
      if (status === 'failed' && count(finishedAt) && finishedAt >= start && finishedAt <= end) {
        detail('review_failed', { at: finishedAt, task, attempts, ...classification });
      }
      // 兼容仍上报整个 rejected 长度的生产者。只移除明确的系统提示，不从数组推断拒绝事件。
      if (Array.isArray(job.rejected) && job.rejected.length) {
        const notices = job.rejected.filter(s => typeof s === 'string' &&
          (s === '首轮输出截断，已丢弃，限一次精简重试' || s.startsWith('复盘说明：'))).length;
        if (notices) rejectionCounts.set(key(key(job.id), job.attempts), { total: job.rejected.length, notices });
      }
    }
    const ledger = (await store.list<LedgerRow>(scope, 'learning_ledger')).map(row => row.record);
    const entrySources = new Map(ledger.map(row => [row.id, sourceOf(row.jobId)]));
    for (const rows of groupBy(ledger, row => entrySources.get(row.rollbackOf ?? row.id) ?? 'unknown')) {
      const first = rows[0]!;
      const applied = ledgerChanges(rows, start, end, now);
      for (const group of targets(entrySources.get(first.rollbackOf ?? first.id) ?? 'unknown')) {
        for (const change of applied.changes) group.changes.push(change);
        group.rollbacksToday += applied.rollbacksToday;
      }
    }
    for (const { record: c } of await store.list<CandidateRow>(scope, 'learning_candidate')) {
      if (c.createdAt <= now) candidates.set(key(scope, key(c.id)), { ...candidateState(c, now), source: sourceOf(c.jobId) });
    }
    for (const { record: e } of await store.list<Receipt>(scope, 'learning_event')) {
      if (!count(e?.at) || e.at > now) continue;
      if (e.type === 'candidate_shown' || e.type === 'decision') {
        const id = key(scope, e.candidate);
        const c = candidates.get(id) ?? {};
        if (e.job) c.source ??= tasks.get(e.job)?.source;
        if (e.type === 'candidate_shown') {
          c.shownAt ??= e.at;
          c.createdAt ??= e.createdAt;
          c.expiresAt ??= e.expiresAt;
        } else if (e.decision === 'defer') c.deferredAt = e.at;
        else c.final ??= { at: e.at, decision: e.decision, reason: e.reason };
        candidates.set(id, c);
        continue;
      }
      if (e.at < start || e.at > end) continue;
      if (e.type === 'call' && typeof e.job === 'string' && count(e.attempt) && count(e.round)) {
        if (!tasks.has(e.job)) tasks.set(e.job, { source: 'unknown', task: ++taskNumber });
        const { source, task, callReason } = tasks.get(e.job)!;
        const call = callReceipt(e, key(scope, e.job), e.at, priceSnapshot(e.price));
        for (const group of targets(source)) group.calls.push(call);
        const verified = call.failure === 'unknown' ? callReason?.(e.attempt, e.round) : undefined;
        const confirmed = !!verified && verified !== 'unknown';
        const row = { source, task, at: e.at, attempts: e.attempt, reason: confirmed ? verified : call.failure, confirmed };
        if (call.failed) detail('call_failed', row);
        if (call.truncated) detail('truncated', row);
        if (!call.usage) detail('missing_usage', row);
        if (!call.price) detail('unpriced', row);
      }
      if (e.type === 'rejection' && count(e.count)) {
        const info = rejectionCounts.get(key(e.job, e.attempt));
        for (const group of targets(tasks.get(e.job)?.source ?? 'unknown')) {
          group.rejectedOperations += info?.total === e.count ? e.count - info.notices : e.count;
        }
      }
      if (e.type === 'cleanup_failed' || e.type === 'denied') {
        for (const group of targets('unknown')) {
          if (e.type === 'cleanup_failed') group.cleanupFailures++;
          else group.denied[denial(e.reason)]++;
        }
        detail(e.type === 'denied' ? denial(e.reason) : e.type, { at: e.at, source: 'unknown' });
      }
    }
    for (const candidate of candidates.values()) {
      for (const group of targets(candidate.source ?? 'unknown')) group.candidates.push(candidate);
    }
  }
  const summarize = (group: ReturnType<typeof bucket>) => summarizeDay(group, day, start, end, now);
  return { ...summarize(all), bySource: {
    business: summarize(groups.business), test: summarize(groups.test), unknown: summarize(groups.unknown),
  } };
}

function summarizeDay(group: ReturnType<typeof bucket>, day: string, start: number, end: number, now: number) {
  const { jobs, calls, changes, rollbacksToday, candidates, rejectedOperations, denied, cleanupFailures, details } = group;
  const { reviews, health, recovery } = reviewReport(jobs, start, end, rejectedOperations);
  if (health.consecutiveFailures > 1) {
    details.consecutive_failures = jobs.filter(job => job.status === 'failed' && count(job.finishedAt) && job.finishedAt <= end)
      .slice(-health.consecutiveFailures).map(({ finishedAt, attempts, reason, source, confirmed, task }) =>
        ({ at: finishedAt!, attempts, reason, source, confirmed, task }));
  }
  for (const rows of Object.values(details)) {
    rows.sort((left, right) => right.at - left.at);
    rows.splice(20);
  }
  const usage = usageReport(calls);
  const cost = costReport(calls);
  const anomalies = Object.entries({
    review_failed: reviews.failed, consecutive_failures: health.consecutiveFailures > 1 ? health.consecutiveFailures : 0,
    call_failed: usage.failedCalls, truncated: usage.truncatedCalls, missing_usage: usage.missingUsage,
    unpriced: cost.unpricedCalls, cleanup_failed: cleanupFailures, ...denied,
  }).filter(([, n]) => n > 0).map(([code, count]) => ({ code, count }));
  return { day, reviews, recovery, details, candidates: candidateReport(candidates, start, end, now),
    changes: changeReport(changes, rollbacksToday), usage, cost, health: { ...health, denied, cleanupFailures }, anomalies };
}
