/** 固定北京时间和合成回执。临时 JSONL，配置测试数据库时另在独立 PostgreSQL schema 对账。 */
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { JsonlContextStore } from '../src/context/store.ts';
import { dailyMetrics, recordMetric } from '../src/learning/metrics.ts';

const midnight = Date.parse('2026-12-21T00:00:00+08:00');
const day = '2026-12-21';
const now = midnight + 60_000;
const scope = 'org:one/personal/one';
const shared = 'org:one/shared';
const other = 'org:two/personal/one';

function fixture(t) {
  const dir = mkdtempSync(join(tmpdir(), 'learning-metrics-'));
  const old = process.env.YX_LEARNING_PRICES_JSON;
  delete process.env.YX_LEARNING_PRICES_JSON;
  t.after(() => {
    rmSync(dir, { recursive: true, force: true });
    if (old === undefined) delete process.env.YX_LEARNING_PRICES_JSON;
    else process.env.YX_LEARNING_PRICES_JSON = old;
  });
  const file = join(dir, 'context.jsonl');
  const store = new JsonlContextStore(file);
  const ctx = { store, scope, actor: 'review', origin: 'background_review', now: () => now };
  const report = (date = day, asOf = now) => dailyMetrics(store, [scope, shared, scope], date, asOf);
  return { file, store, ctx, report };
}

const call = { type: 'call', jobId: 'job-1', attempt: 1, round: 1, model: 'stub-flash',
  durationMs: 120, usage: { promptTokens: 1_000, completionTokens: 200 } };

test('复盘按来源独立核算，重试只算一次失败，后续成功仅代表对应范围，日报不含原文', async t => {
  const { ctx, report, store } = fixture(t);
  const save = (id, sessionId, status, offset, fields = {}) => store.put(scope, 'learning_review', id, {
    id, sessionId, status, createdAt: midnight - 10, finishedAt: midnight + offset, attempts: 1,
    digest: '私人摘要', ...fields,
  }, 0);
  await save('job-1', 'itest-session-001', 'failed', 300, { attempts: 3, error: '模型预算已用完' });
  for (const attempt of [1, 2, 3]) await recordMetric(ctx, {
    ...call, attempt, at: midnight + attempt, failed: true, failure: 'budget', usage: null,
  });
  await save('ok', 'session-12345678-1234-4234-8234-123456789abc', 'done', 450);
  await save('audit', 'codex-audit-pref-01', 'done', 500);
  await save('future', 'itest-session-002', 'failed', 86400001);
  await save('unknown', 'private-info', 'failed', 100, { error: '敏感报错' });
  await store.put(scope, 'learning_candidate', 'proposal', { id: 'proposal', jobId: 'job-1',
    createdAt: midnight, firstShownAt: midnight, decidedAt: now, decision: 'accept' }, 0);
  await store.put(scope, 'learning_ledger', 'applied', { id: 'applied', jobId: 'job-1', at: now,
    actor: 'user', action: 'memory', target: { kind: 'memory', id: 'user' } }, 0);
  await recordMetric(ctx, { type: 'denied', reason: 'user_only' });
  const result = await report();
  const { business, test: sample, unknown } = result.bySource;
  assert.equal(result.recovery.successes, 1);
  assert.equal(sample.reviews.failed, 1);
  assert.equal(sample.usage.failedCalls, 3);
  assert.equal(sample.details.review_failed[0].reason, 'budget');
  assert.equal(sample.details.review_failed[0].attempts, 3);
  assert.equal(sample.details.call_failed.length, 3);
  assert.ok(sample.details.call_failed.every(row => row.task === sample.details.review_failed[0].task));
  assert.equal(sample.recovery.successes, 1);
  assert.equal(sample.recovery.firstSuccessAt, midnight + 500);
  assert.equal(sample.candidates.accepted, 1);
  assert.equal(sample.changes.applied, 1);
  assert.equal(business.reviews.completed, 1);
  assert.equal(business.recovery, null);
  assert.equal(unknown.recovery.successes, 0);
  assert.equal(unknown.details.review_failed[0].reason, 'unknown');
  assert.equal(unknown.details.unauthorized.length, 1);
  assert.doesNotMatch(JSON.stringify(result), /job-1|itest-session|codex-audit|private-info|私人摘要|敏感报错|12345678-/);
  await recordMetric(ctx, { type: 'candidate_shown', candidateId: 'proposal' });
  await recordMetric(ctx, { type: 'decision', candidateId: 'proposal', decision: 'accept' });
  await store.delete(scope, 'learning_candidate', 'proposal');
  assert.equal((await report()).bySource.test.candidates.accepted, 1);
  await save('new-failure', 'session-12345678-1234-4234-8234-123456789abc', 'failed', 600);
  await save('test-only', 'codex-audit-pref-02', 'done', 700);
  assert.equal((await report()).recovery.successes, 0);
});

test('调用按开始日归入北京时间，重放跨日不重复，补读、补救和重试各记一次', async t => {
  const { file, ctx, report } = fixture(t);
  await recordMetric(ctx, { ...call, at: midnight - 1, failed: true, usage: null });
  await recordMetric(ctx, { ...call, at: midnight }); // 同一回执延迟重放
  const retry = { ...call, at: midnight, attempt: 2 };
  await Promise.all([recordMetric(ctx, retry), recordMetric(ctx, retry)]);
  await recordMetric(ctx, { ...retry, round: 2, purpose: 'read' });
  await recordMetric(ctx, { ...call, jobId: 'job-2', truncated: true });
  await recordMetric(ctx, { ...call, jobId: 'job-2', round: 2, purpose: 'rescue' });
  await recordMetric({ ...ctx, scope: other }, call);
  await recordMetric(ctx, { ...call, jobId: 'later', at: now + 1 });
  const previous = (await report('2026-12-20')).usage;
  assert.equal(previous.calls, 1);
  assert.equal(previous.failedCalls, 1);
  assert.equal(previous.missingUsage, 1);
  assert.equal(previous.promptTokens, null);
  const { usage } = await dailyMetrics(new JsonlContextStore(file), [scope, shared, scope], day, now);
  assert.equal(usage.jobs, 2);
  assert.equal(usage.calls, 4);
  assert.equal(usage.promptTokens, 4_000);
  assert.equal(usage.completionTokens, 800);
  assert.equal(usage.durationMs, 480);
  assert.equal(usage.retryCalls, 2);
  assert.equal(usage.readCalls, 1);
  assert.equal(usage.truncatedCalls, 1);
  assert.equal(usage.rescueCalls, 1);
  assert.equal(usage.byModel[0].model, 'stub-flash');
});

const price = { model: call.model, version: 'v1', effectiveAt: midnight, currency: 'CNY',
  unit: 'per_million_tokens', input: 2, output: 8 };

test('按实际调用时点锁定价格版本，分开算输入、输出和同币种账单偏差', async t => {
  const { ctx, report } = fixture(t);
  const v2 = { ...price, version: 'v2', effectiveAt: midnight + 500, input: 0.000003, output: 0.00001, unit: 'per_token' };
  process.env.YX_LEARNING_PRICES_JSON = JSON.stringify([v2, price]);
  await recordMetric(ctx, { ...call, at: midnight + 499, billed: { amount: 0.004, currency: 'CNY' } });
  await recordMetric(ctx, { ...call, at: midnight + 500, round: 2, billed: { amount: 0.005, currency: 'CNY' } });
  delete process.env.YX_LEARNING_PRICES_JSON;
  const { cost } = await report();
  assert.equal(cost.currency, 'CNY');
  assert.equal(cost.input, 0.005);
  assert.equal(cost.output, 0.0036);
  assert.equal(cost.estimated, 0.0086);
  assert.equal(cost.billed, 0.009);
  assert.equal(cost.difference, 0.0004);
  assert.equal(cost.byPrice.length, 2);
  const first = cost.byPrice.find(row => row.version === 'v1');
  assert.equal(first.estimated, 0.0036);
  assert.equal(first.promptTokens, 1000);
  assert.equal(first.completionTokens, 200);
  assert.equal(first.inputPrice, 2);
  assert.equal(first.outputPrice, 8);
  assert.equal(cost.byPrice.find(row => row.version === 'v2').estimated, 0.005);
});

test('未配置、无效和未来价格不补零，未知用量与免费用量分开，多币种不直接相加', async t => {
  const { ctx, report } = fixture(t);
  const empty = await report();
  assert.equal(empty.cost.estimated, null);
  assert.equal(empty.usage.calls, 0);
  await recordMetric(ctx, call);
  process.env.YX_LEARNING_PRICES_JSON = 'bad json';
  await recordMetric(ctx, { ...call, jobId: 'invalid' });
  process.env.YX_LEARNING_PRICES_JSON = JSON.stringify([{ ...price, effectiveAt: now + 1 }]);
  await recordMetric(ctx, { ...call, jobId: 'future' });
  process.env.YX_LEARNING_PRICES_JSON = JSON.stringify([price]);
  await recordMetric(ctx, { ...call, jobId: 'missing', usage: null });
  const unknown = (await report()).cost;
  assert.equal(unknown.status, '未定价');
  assert.equal(unknown.unpricedCalls, 3);
  assert.equal(unknown.missingUsage, 1);
  assert.equal(unknown.estimated, null);
  assert.equal(unknown.billed, null);
  assert.equal(unknown.difference, null);
  assert.equal(unknown.byPrice.find(row => row.version === 'v1').status, '用量未知');
  const single = () => dailyMetrics(ctx.store, [shared], day, now);
  const team = { ...ctx, scope: shared };
  await recordMetric(team, { ...call, usage: { promptTokens: 0, completionTokens: 0 } });
  assert.equal((await single()).cost.estimated, 0);
  process.env.YX_LEARNING_PRICES_JSON = JSON.stringify([{ ...price, currency: 'USD', modelVersion: 'v3' }]);
  await recordMetric(team, { ...call, jobId: 'dollar', modelVersion: 'v3' });
  const mixed = await single();
  assert.equal(mixed.cost.status, '多币种');
  assert.equal(mixed.cost.estimated, null);
  assert.equal(mixed.cost.byPrice.find(p => p.currency === 'USD').estimated, 0.0036);
  assert.equal(mixed.usage.byModel.length, 2);
  assert.equal((await report()).usage.jobs, 6, '不同作用域复用同一任务号不能合并');
});

test('按终态归日，完成率排除取消、过期和在途，耗时使用排队到结束的最近秩', async t => {
  const { store, report, ctx } = fixture(t);
  const job = (id, status, start, finish, fields = {}) => store.put(scope, 'learning_review', id, {
    id, status, createdAt: midnight + start, finishedAt: finish === null ? undefined : midnight + finish,
    attempts: 1, ...fields,
  }, 0);
  await job('cross', 'done', -50, 50, { lines: [], rejected: ['复盘说明：无'], note: '私人说明' });
  await job('ok', 'done', 0, 200, { lines: ['私人内容'], attempts: 2 });
  await job('failed1', 'failed', 0, 300);
  await job('failed2', 'failed', 0, 700);
  await job('c', 'superseded', 0, 400);
  await job('e', 'expired', 0, 3);
  await job('old', 'done', -3000, -1, { lines: [] });
  await job('waiting', 'queued', -1000, null, { attempts: 0 });
  await job('backoff', 'queued', 700, null, { attempts: 1, error: '内部错误' });
  await job('working', 'running', 900, null, { startedAt: midnight + 1000 });
  const rejected = { type: 'rejection', jobId: 'cross', attempt: 1, count: 2 };
  await recordMetric(ctx, rejected);
  await recordMetric(ctx, rejected);
  const { reviews, health } = await report();
  assert.equal(reviews.completed, 2);
  assert.equal(reviews.failed, 2);
  assert.equal(reviews.completionRate, 0.5);
  assert.equal(reviews.cancelled, 1);
  assert.equal(reviews.expired, 1);
  assert.equal(reviews.noContent, 1);
  assert.equal(reviews.queued, 2);
  assert.equal(reviews.running, 1);
  assert.equal(reviews.rejectedOperations, 2);
  assert.equal(health.oldestQueuedMs, 61_000);
  assert.equal(health.p50Ms, 200);
  assert.equal(health.p95Ms, 700);
  assert.equal(health.consecutiveFailures, 2);
  assert.equal((await report('2026-12-20')).reviews.completed, 1);
  assert.equal((await report('2026-12-19')).reviews.completionRate, null);
});

test('去重拒绝和清理失败，只输出统计及固定异常码，计量失败不向调用者抛出', async t => {
  const { ctx, store, report } = fixture(t);
  const secret = '客户原话 13812345678';
  const denial = { type: 'denied', requestId: secret, reason: 'unauthorized', content: secret };
  for (const event of [denial, denial, { type: 'denied', reason: 'type_forbidden' },
    { type: 'denied', reason: 'daily_cap' }, { type: 'denied', reason: 'stale_context' },
    { type: 'denied', reason: 'expired' }, { type: 'denied', reason: 'model_unconfigured' },
    { type: 'denied', reason: 'auto_review_off' }, { type: 'denied', reason: secret },
    { type: 'cleanup_failed', requestId: secret }, { type: 'cleanup_failed', requestId: secret },
    { ...call, jobId: secret, model: secret, modelVersion: secret, durationMs: secret, usage: { ...call.usage, prompt: secret } },
    { ...call, jobId: 'j2', model: 'sk-exampleSensitiveKey', usage: { promptTokens: -2, completionTokens: 4 } },
    { type: 'denied', reason: 'system', at: midnight - 1 },
  ]) await recordMetric(ctx, event);
  const result = await report();
  assert.deepEqual(result.health.denied, { unauthorized: 2, daily_cap: 1, expired: 2, disabled: 1, system: 1, other: 1 });
  assert.equal(result.health.cleanupFailures, 1);
  assert.equal(result.usage.missingUsage, 1);
  assert.equal(result.usage.byModel[0].model, null);
  assert.ok(result.anomalies.some(a => a.code === 'cleanup_failed' && a.count === 1));
  assert.ok(result.anomalies.some(a => a.code === 'unpriced' && a.count === 2));
  assert.doesNotMatch(JSON.stringify([result, await store.entries(scope, 'learning_event')]), /客户原话|13812345678|exampleSensitiveKey/);
  await assert.doesNotReject(recordMetric({ ...ctx, store: { async put() { throw Error(secret); } } }, call));
  await assert.rejects(report('2026-02-30'), { code: 'invalid_args' });
});

test('候选按首次展示去重，未展示不进分母，稍后转采纳只计一次，跨日另列当天决策', async t => {
  const { ctx, report, store } = fixture(t);
  const show = (candidateId, at = midnight) => recordMetric(ctx, { type: 'candidate_shown', candidateId, at });
  const decide = (candidateId, decision, reason, at = now) => recordMetric(ctx, { type: 'decision', candidateId, decision, reason, at });
  for (const id of ['a', 'b', 'c', 'd', 'e', 'f', 'never-shown']) {
    await store.put(scope, 'learning_candidate', id, {
      id, createdAt: midnight, expiresAt: id === 'f' ? now : now + 1, status: 'pending', content: '未公开原文',
    }, 0);
    if (id !== 'never-shown') await show(id);
  }
  await show('a', now);
  await decide('a', 'defer', undefined, midnight + 100);
  await decide('a', 'accept');
  await decide('a', 'accept');
  await decide('b', 'edit');
  await decide('c', 'reject', 'duplicate');
  await decide('c', 'reject', 'incorrect'); // 重放不能改原因
  await decide('d', 'defer');
  await show('yesterday', midnight - 100);
  await show('yesterday', now);
  await decide('yesterday', 'reject', 'one_time');
  await recordMetric({ ...ctx, scope: other }, { type: 'candidate_shown', candidateId: 'secret' });
  const { candidates: c } = await report();
  assert.equal(c.created, 7);
  assert.equal(c.shown, 6);
  assert.equal(c.evaluated, 3);
  assert.equal(c.coverageRate, 0.5);
  assert.equal(c.unevaluated, 1);
  assert.equal(c.deferred, 1);
  assert.equal(c.expired, 1);
  assert.equal(c.accepted, 1);
  assert.equal(c.edited, 1);
  assert.equal(c.rejected, 1);
  assert.equal(c.acceptRate, 1 / 3);
  assert.equal(c.editRate, 1 / 3);
  assert.equal(c.rejectRate, 1 / 3);
  assert.equal(c.rejectReasons.duplicate, 1);
  assert.equal(c.rejectReasons.incorrect, 0);
  assert.equal(c.decisionsToday.evaluated, 4);
  assert.equal(c.decisionsToday.rejectReasons.one_time, 1);
  assert.equal((await report('2026-12-20')).candidates.coverageRate, 1);
  assert.equal((await report('2026-12-20', midnight - 1)).candidates.coverageRate, 0);
  assert.equal((await report('2026-12-19')).candidates.coverageRate, null);
  assert.doesNotMatch(JSON.stringify(c), /未公开原文|never-shown|yesterday|secret/);
});

test('候选持久化字段可补丢失回执，事件重放不覆盖原决策时间和原因', async t => {
  const { ctx, store, report } = fixture(t);
  const original = { id: 'sc_1', createdAt: midnight - 500, firstShownAt: midnight - 400,
    expiresAt: now + 500, decidedAt: midnight - 1, decision: 'reject', reason: 'scope', status: 'rejected',
    summary: '个人摘要', proposer: '个人账户', input: { content: '内部材料' }, reviewToken: '不应出现' };
  await store.put(shared, 'learning_candidate', original.id, original, 0);
  await recordMetric({ ...ctx, scope: shared }, { type: 'decision', candidateId: 'sc_1', decision: 'reject', reason: 'duplicate' });
  const prev = (await report('2026-12-20')).candidates;
  assert.equal(prev.shown, 1);
  assert.equal(prev.decisionsToday.rejected, 1);
  assert.equal(prev.rejectReasons.scope, 1);
  assert.equal((await report()).candidates.decisionsToday.rejected, 0);
  assert.doesNotMatch(JSON.stringify(prev), /个人|内部材料|不应出现|sc_1/);
});

test('仅以正式台账计生效数，按原写入日、来源和类型追踪撤销，整理、纠错、未注明分列', async t => {
  const { store, report } = fixture(t);
  const privateText = '敏感客户学习内容';
  const add = (id, actor, target, action, fields = {}, s = scope) => store.put(s, 'learning_ledger', id, {
    id, actor, target, action, at: midnight, before: privateText, after: privateText, summary: privateText, ...fields,
  }, 0);
  const pref = { kind: 'memory', id: 'user' };
  const memo = { kind: 'memory', id: 'memory' };
  const method = { kind: 'method', id: privateText };
  await add('a', 'review', pref, 'memory');
  await add('b', 'agent', memo, 'memory');
  await add('c', 'user', method, 'create', { jobId: 'from-shadow' });
  await add('a', 'user', method, 'patch', {}, shared);
  await add('d', 'user', method, 'locked');
  await add('e', 'lifecycle', method, 'stale');
  await add('prior', 'user', pref, 'memory', { at: midnight - 1 });
  await add('u1', 'user', pref, 'rollback', { rollbackOf: 'a', at: midnight + 1, rollbackReason: 'correction' });
  await add('u2', 'user', memo, 'rollback', { rollbackOf: 'b', at: midnight + 2, rollbackReason: 'cleanup' });
  await add('u3', 'user', method, 'rollback', { rollbackOf: 'c', at: midnight + 3 });
  await add('u4', 'user', pref, 'rollback', { rollbackOf: 'prior', at: midnight + 4 });
  await add('u5', 'user', method, 'rollback', { rollbackOf: 'a', at: now + 10 }, shared);
  await store.put(scope, 'learning_candidate', 'not-applied', { id: 'not-applied', status: 'pending', createdAt: midnight }, 0);
  const { changes } = await report();
  assert.equal(changes.applied, 4);
  assert.equal(changes.rolledBack, 3);
  assert.equal(changes.rollbackRate, 0.75);
  assert.equal(changes.rollbacksToday, 4);
  assert.deepEqual(changes.rollbackReasons, { correction: 1, cleanup: 1, unknown: 1 });
  const group = (source, type) => changes.bySourceAndType.find(x => x.source === source && x.type === type);
  assert.equal(group('background_review', 'preference').rolledBack, 1);
  assert.equal(group('foreground', 'insight').applied, 1);
  assert.equal(group('background_review', 'method').rolledBack, 1);
  assert.equal(group('user', 'method').rolledBack, 0);
  assert.equal((await report('2026-12-20')).changes.rollbackRate, 1);
  assert.equal((await report('2026-12-20', midnight - 1)).changes.rollbackRate, 0);
  assert.equal((await report('2026-12-19')).changes.rollbackRate, null);
  assert.doesNotMatch(JSON.stringify(changes), /敏感客户|from-shadow|not-applied/);
});

test('候选原文到期清理后，按首次展示日仍能核对过期与已评价，主动清除会移除事件', async t => {
  const { store, ctx } = fixture(t);
  const { sweepLearning, purgeAccount } = await import('../src/learning/purge.ts');
  const future = { ...ctx, now: () => now + 10 };
  for (const id of ['expired', 'decided']) {
    await store.put(scope, 'learning_candidate', id, { id, status: 'pending', createdAt: midnight, firstShownAt: now,
      content: '应当消失的原文', expiresAt: now + 5 }, 0);
    await recordMetric(ctx, { type: 'candidate_shown', candidateId: id });
  }
  await recordMetric(ctx, { type: 'decision', candidateId: 'decided', decision: 'reject', reason: 'scope' });
  await sweepLearning(future);
  assert.equal((await store.list(scope, 'learning_candidate')).length, 0);
  const { candidates } = await dailyMetrics(store, [scope], day, future.now());
  assert.equal(candidates.created, 2);
  assert.equal(candidates.expired, 1);
  assert.equal(candidates.rejected, 1);
  assert.equal(candidates.coverageRate, 0.5);
  assert.doesNotMatch(JSON.stringify(await store.list(scope, 'learning_event')), /应当消失的原文/);
  assert.equal((await purgeAccount(future, 'purge-1')).status, 'completed');
  assert.equal((await dailyMetrics(store, [scope], day, future.now())).candidates.shown, 0);
});

test('模型拒绝、超时和格式错误只保存安全分类，普通 422 不推测预算，历史核实不覆盖真实错误', async t => {
  const { store } = fixture(t);
  const { failureMessage } = await import('../src/learning/diagnostics.ts');
  const { enrollFixture } = await import('../evals/pilot-fixture.mjs');
  const { enqueueReview, runDueReviews } = await import('../src/learning/review.ts');
  const { learningConfig } = await import('../src/learning/model.ts');
  const old = process.env.YX_LEARNING_REVIEW_LABELS_JSON;
  t.after(() => {
    if (old === undefined) delete process.env.YX_LEARNING_REVIEW_LABELS_JSON;
    else process.env.YX_LEARNING_REVIEW_LABELS_JSON = old;
  });
  assert.equal(failureMessage(Error('文本模型服务返回 422：参数错误')), '模型服务未接受请求');
  assert.equal(failureMessage(Error('文本模型服务返回 429：slow down')), '模型请求过于频繁');
  assert.equal(failureMessage(Error('复盘模型没有返回 JSON')), '模型回复格式异常');
  assert.equal(failureMessage(Error('timeout')), '模型调用超时');
  const tenant = 'tenant:diagnostics';
  const user = { store, scope: tenant, principal: tenant, actor: 'user', origin: 'user', now: () => now };
  const deps = { store, now: user.now, config: { ...learningConfig(), autoReview: true, maxAttempts: 1 },
    llm: async () => { throw Error('文本模型服务返回 422：[YX:budget_exhausted] 私密网关原文'); } };
  const access = await enrollFixture(user, deps, 'shadow');
  const queued = await enqueueReview(user, deps, { ...access, reviewMemory: true, reviewSkills: true,
    loadedMethods: [], digest: '用户：内部资料', sessionId: 'itest-fixture' });
  assert.equal(queued.queued, true);
  await runDueReviews(deps);
  const read = () => dailyMetrics(store, [tenant], day, now);
  const result = await read();
  assert.equal(result.recovery.reason, 'budget');
  assert.equal(result.details.call_failed[0].reason, 'budget');
  assert.equal(result.recovery.successes, 0);
  assert.doesNotMatch(JSON.stringify([result, await store.list(tenant, 'learning_review'),
    await store.list(tenant, 'learning_event')]), /私密网关原文|内部资料/);
  await store.put(tenant, 'learning_review', 'past', { id: 'past', createdAt: midnight, finishedAt: midnight + 1,
    status: 'failed', error: '复盘未完成' }, 0);
  await recordMetric(user, { ...call, jobId: 'past', failed: true, usage: null, at: midnight });
  process.env.YX_LEARNING_REVIEW_LABELS_JSON = JSON.stringify({
    past: { reason: 'budget', source: 'test', calls: { '1.1': 'budget' } }, [queued.jobId]: { reason: 'timeout' },
  });
  assert.equal((await read()).bySource.test.details.call_failed[1].confirmed, true);
  const checked = (await read()).bySource.test.details.review_failed;
  assert.deepEqual(checked.map(row => [row.reason, row.confirmed]), [['budget', false], ['budget', true]]);
  process.env.YX_LEARNING_REVIEW_LABELS_JSON = 'invalid';
  assert.equal((await read()).bySource.unknown.recovery.reason, 'unknown');
});

test('模拟模型跑真实复盘队列，跨日失败重试、截断补救和说明与业务拒绝分开', async t => {
  const { store } = fixture(t);
  const { enrollFixture } = await import('../evals/pilot-fixture.mjs');
  const { enqueueReview, runDueReviews } = await import('../src/learning/review.ts');
  const { learningConfig } = await import('../src/learning/model.ts');
  const tenant = 'tenant:metrics-fixture';
  let clock = midnight - 500, invocation = 0;
  const user = { store, scope: tenant, principal: tenant, actor: 'user', origin: 'user', now: () => clock };
  const llm = async () => {
    invocation++;
    if (invocation === 1) throw Error('上游错误及隐私');
    return { model: call.model, usage: call.usage, durationMs: 100, truncated: invocation === 2,
      content: JSON.stringify({ memory: [], methods: [], note: '属于模型的解释' }) };
  };
  const deps = { store, now: user.now, config: { ...learningConfig(), autoReview: true, maxAttempts: 3 }, llm };
  const access = await enrollFixture(user, deps, 'shadow');
  const queued = await enqueueReview(user, deps, { ...access, reviewMemory: true, reviewSkills: true,
    loadedMethods: [], digest: '用户：这是一段私人对话', sessionId: 'private-session' });
  assert.equal(queued.queued, true);
  await runDueReviews(deps);
  clock = now;
  await runDueReviews(deps);
  assert.equal(invocation, 3);
  const yesterday = await dailyMetrics(store, [tenant], '2026-12-20', clock);
  const today = await dailyMetrics(store, [tenant], day, clock);
  assert.equal(yesterday.usage.failedCalls, 1);
  assert.equal(yesterday.reviews.queued, 1);
  assert.equal(yesterday.reviews.failed, 0);
  assert.equal(today.reviews.completed, 1);
  assert.equal(today.reviews.noContent, 1);
  assert.equal(today.usage.calls, 2);
  assert.equal(today.usage.jobs, 1);
  assert.equal(today.usage.retryCalls, 2);
  assert.equal(today.usage.truncatedCalls, 1);
  assert.equal(today.usage.rescueCalls, 1);
  assert.equal(today.usage.promptTokens, 2_000);
  assert.equal(today.reviews.rejectedOperations, 0);
  assert.doesNotMatch(JSON.stringify([yesterday, today, await store.list(tenant, 'learning_event')]),
    /上游错误|模型的解释|私人对话|private-session|tenant:metrics-fixture/);
});

test('损坏的旧回执不能经模型维度、数字列、价目或异常透出原文', async t => {
  const { store, report } = fixture(t);
  const secret = '不可见的顾客原文';
  const unsafe = { type: 'call', job: 'legacy-opaque-id', attempt: 1, round: 1, at: midnight,
    model: secret, modelVersion: secret, durationMs: secret, usage: { promptTokens: secret, completionTokens: 4 },
    price: { ...price, version: secret, unit: secret, currency: secret }, billed: { currency: secret, amount: 1 } };
  await store.put(scope, 'learning_event', 'legacy', unsafe, 0);
  const result = await report();
  assert.doesNotMatch(JSON.stringify(result), /不可见|legacy-opaque-id/);
  assert.equal(result.usage.promptTokens, null);
  assert.equal(result.cost.estimated, null);
  await assert.rejects(dailyMetrics({ list: async () => { throw new Error(secret); } }, [scope], day, now),
    e => !e.message.includes(secret));
});

test('PostgreSQL 跨连接重复调用只记一次，事件写入故障不影响同事务内的业务变更',
  { skip: !process.env.YX_TEST_DATABASE_URL }, async t => {
    const { createPool } = await import('../src/db/pool.ts');
    const { PostgresContextStore } = await import('../src/context/store.ts');
    const { readFileSync } = await import('node:fs');
    const schema = 'metrics_' + crypto.randomUUID().replaceAll('-', '');
    const pool = createPool(process.env.YX_TEST_DATABASE_URL, { options: '-c search_path=' + schema });
    await pool.query('CREATE SCHEMA ' + schema);
    t.after(async () => {
      try { await pool.query('DROP SCHEMA IF EXISTS ' + schema + ' CASCADE'); }
      finally { await pool.end(); }
    });
    await pool.query(readFileSync(new URL('../migrations/015_context_hub.sql', import.meta.url), 'utf8'));
    const store = new PostgresContextStore(pool);
    const ctx = { store, scope, now: () => now, actor: 'review', origin: 'background_review' };
    const second = new PostgresContextStore(pool);
    await Promise.all([recordMetric(ctx, call), recordMetric({ ...ctx, store: second }, call)]);
    assert.equal((await dailyMetrics(second, [scope], day, now)).usage.calls, 1);
    await pool.query("ALTER TABLE context_entities ADD CONSTRAINT deny_event CHECK (kind <> 'learning_event') NOT VALID");
    await store.transaction(scope, async () => {
      await store.put(scope, 'learning_review', 'preserved', { status: 'queued', createdAt: midnight }, 0);
      await recordMetric(ctx, { type: 'denied', reason: 'daily_cap' });
    });
    assert.equal((await dailyMetrics(second, [scope], day, now)).reviews.queued, 1);
  });
