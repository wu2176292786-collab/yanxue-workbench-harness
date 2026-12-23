/** 学习策略与成员关系只在研学后端存储。平台只认会话操作者和 users 表中的账号。 */
import type { Pool } from 'pg';
import type { SpawnerConfig } from '../config.ts';
import { AppError } from '../errors.ts';
import { writeAudit } from '../audit.ts';

export type LearningConfig = NonNullable<SpawnerConfig['learningAdmin']>;
type Json = Record<string, unknown>;
const invalid = () => new AppError('invalid_request');
const identifier = (s: unknown): s is string => typeof s === 'string' && /^[A-Za-z0-9_.:-]{1,128}$/.test(s);
const roles = ['owner', 'admin', 'editor', 'viewer', 'removed'];
const changes = ['policy', 'pause', 'resume', 'member'];
const modes = ['off', 'manual', 'shadow', 'auto'];
const types = ['preference', 'insight', 'method'];
const integer = (n: unknown): n is number => typeof n === 'number' && Number.isSafeInteger(n) && n >= 0;
const object = (v: unknown): v is Json => !!v && typeof v === 'object' && !Array.isArray(v);

function checkInput(input: Json) {
  const { action, requestId, userId, expectedRevision, reason, role, orgUserId, day, startsAt, expiresAt } = input;
  if (typeof action !== 'string' || !identifier(requestId) || !identifier(userId)) throw invalid();
  const fields = ['action', 'userId', 'requestId'];
  if (changes.includes(action)) {
    fields.push('reason', 'expectedRevision');
    if (!integer(expectedRevision) || typeof reason !== 'string' || !reason.trim() || reason.length > 256) throw invalid();
  }
  switch (action) {
    case 'member':
      fields.push('orgUserId', 'role');
      if (!identifier(orgUserId) || typeof role !== 'string' || !roles.includes(role) ||
          (role === 'owner') !== (userId === orgUserId)) throw invalid();
      break;
    case 'policy':
      fields.push('maxMode', 'allowedTypes', 'startsAt', 'expiresAt');
      if (typeof input.maxMode !== 'string' || !modes.includes(input.maxMode)) throw invalid();
      if (input.allowedTypes !== undefined && (!Array.isArray(input.allowedTypes) ||
          input.allowedTypes.some(t => !types.includes(t)) || (!input.allowedTypes.length && input.maxMode !== 'off'))) throw invalid();
      for (const time of [startsAt, expiresAt]) {
        if (time !== undefined && (!integer(time) || time > 8640000000000000)) throw invalid();
      }
      if (integer(startsAt) && integer(expiresAt) && expiresAt <= startsAt) throw invalid();
      break;
    case 'receipt':
      fields.push('receiptId');
      if (input.receiptId !== undefined && !identifier(input.receiptId)) throw invalid();
      break;
    case 'metrics':
      fields.push('day');
      if (day !== undefined && (typeof day !== 'string' || !/^[0-9]{4}-[0-9]{2}-[0-9]{2}$/.test(day) ||
          !Number.isFinite(Date.parse(day)) || new Date(day).toISOString().slice(0, 10) !== day)) throw invalid();
      break;
    case 'status': case 'pause': case 'resume': case 'expiring': break;
    default: throw invalid(); // 账号停用、恢复和退出只能经账号事务触发。
  }
  if (Object.keys(input).some(k => !fields.includes(k))) throw invalid();
  return { action, requestId, userId, orgUserId: typeof orgUserId === 'string' ? orgUserId : undefined };
}

export async function callLearning(config: LearningConfig, body: Json): Promise<Json> {
  try {
    const res = await fetch(new URL('/internal/learning/admin', config.baseUrl), {
      method: 'POST', redirect: 'error', signal: AbortSignal.timeout(5000),
      headers: { 'content-type': 'application/json', 'x-yx-learning-admin-key': config.key },
      body: JSON.stringify(body),
    });
    if (!res.ok) {
      await res.body?.cancel();
      if (res.status === 409) throw new AppError('revision_conflict');
      if (res.status === 404 && body.action === 'receipt') throw new AppError('not_found');
      if (res.status === 400 || res.status === 422) throw invalid();
      throw new AppError('service_unavailable');
    }
    const data = await res.json();
    if (!object(data) || data.error || data.ok === false) throw new Error();
    if (body.action === 'receipt') {
      if (data.requestId !== (body.receiptId ?? body.requestId)) throw new Error();
    } else if (body.action === 'status') {
      if (data.tenantId !== body.tenantId) throw new Error();
    } else if (body.action !== 'expiring' && body.action !== 'metrics') {
      if (data.status !== 'completed' || data.action !== body.action || data.requestId !== body.requestId) throw new Error();
    }
    return data;
  } catch (err) {
    if (err instanceof AppError) throw err;
    throw new AppError('service_unavailable', { message: '无法确认学习服务的处理结果，请用原请求编号查询回执。' });
  }
}

// 不透传签名、自由文本、模型上下文或后端异常。
function pick(data: Json, fields: string) {
  return Object.fromEntries(fields.split(' ').filter(k => k in data && (data[k] === null || typeof data[k] !== 'object'))
    .map(k => [k, data[k]]));
}

function safeResult(action: string, data: Json): Json {
  if (action === 'expiring') {
    if (!Array.isArray(data.items)) throw new AppError('service_unavailable');
    return { items: data.items.filter(object).map(item => pick(item, 'tenantId expiresAt revision paused')) };
  }
  if (action === 'metrics') return aggregates(data);
  if (action === 'status') {
    const result = pick(data, 'tenantId orgTenantId role disabled exited revision effectiveMode enabled memberMode orgMode ' +
      'maxMode enrolled canManageOrg policyRevision consentVersion membershipRevision epoch canSubmitReview ' +
      'canAutoApply expiresAt autoReview modelConfigured canShare requiresBoundSession');
    if (data.policy === null) result.policy = null;
    if (object(data.policy)) {
      const p = data.policy;
      const policy = pick(p, 'maxMode startsAt expiresAt revision paused updatedBy updatedAt');
      if (Array.isArray(p.allowedTypes)) policy.allowedTypes = p.allowedTypes.filter(t => types.includes(t));
      result.policy = policy;
    }
    for (const k of ['platformTypes','orgTypes','memberTypes','allowedTypes']) {
      if (Array.isArray(data[k])) result[k] = data[k].filter(t => types.includes(t));
    }
    if (Array.isArray(data.reasonCodes)) result.reasonCodes = data.reasonCodes.filter(identifier);
    return result;
  }
  return pick(data, 'ok requestId action actor status at revision membershipRevision');
}

// 仅汇总数字、空值和报表维度可出控制面，禁止转发逐条记录和任意文本。
const groups = new Set(['reviews', 'health', 'usage', 'cost', 'anomalies', 'candidates', 'changes',
  'byModel', 'byPrice', 'denied', 'bySourceAndType', 'rollbackReasons', 'rejectReasons', 'decisionsToday']);
const labels = new Set(['day', 'code', 'source', 'type', 'model', 'modelVersion', 'version', 'currency', 'unit']);
const values = new Set([
  'count', 'completed', 'failed', 'completionRate', 'cancelled', 'expired', 'queued', 'running', 'noContent', 'rejectedOperations',
  'oldestQueuedMs', 'p50Ms', 'p95Ms', 'consecutiveFailures', 'cleanupFailures', 'unauthorized', 'daily_cap', 'disabled', 'system', 'other',
  'created', 'shown', 'coverageRate', 'evaluated', 'accepted', 'edited', 'rejected', 'deferred', 'unevaluated',
  'incorrect', 'duplicate', 'scope', 'one_time', 'unknown', 'acceptRate', 'editRate', 'rejectRate',
  'applied', 'rolledBack', 'rollbackRate', 'rollbacksToday', 'correction', 'cleanup',
  'jobs', 'calls', 'promptTokens', 'completionTokens', 'missingUsage', 'durationMs', 'retryCalls', 'readCalls',
  'rescueCalls', 'truncatedCalls', 'failedCalls', 'effectiveAt', 'inputPrice', 'outputPrice',
  'input', 'output', 'estimated', 'billed', 'difference', 'unpricedCalls',
]);
function aggregates(data: Json): Json {
  const result: Json = {};
  for (const [k, v] of Object.entries(data)) {
    if (values.has(k) && (v === null || typeof v === 'number')) result[k] = v;
    else if (labels.has(k) && (v === null || (typeof v === 'string' && /^[a-zA-Z0-9_./:-]{1,96}$/.test(v)
      && !/^(sk-|bearer)|[0-9]{11}|:[/][/]/i.test(v)))) result[k] = v;
    else if (k === 'status' && typeof v === 'string' && ['无调用','未定价','用量未知','多币种','已估算'].includes(v)) result[k] = v;
    else if (groups.has(k) && object(v)) result[k] = aggregates(v);
    else if (groups.has(k) && Array.isArray(v)) result[k] = v.filter(object).map(aggregates);
  }
  return result;
}

export async function manageLearning(pool: Pool, config: LearningConfig, actor: string, input: Json) {
  const { action, requestId, userId, orgUserId } = checkInput(input);
  const { rows } = await pool.query<{id: string; tenant_id: string; status: string}>(
    'SELECT id, tenant_id, status FROM users WHERE id = ANY($1::text[])', [orgUserId ? [userId, orgUserId] : [userId]],
  );
  const user = rows.find(r => r.id === userId);
  const org = rows.find(r => r.id === orgUserId);
  if (!user || (orgUserId && !org)) throw new AppError('not_found');
  if (org && input.role !== 'removed' && (user.status !== 'active' || org.status !== 'active')) throw new AppError('account_disabled');
  const { userId: _user, orgUserId: _org, ...params } = input;
  const audit = { actorUserId: actor, targetId: userId, targetType: 'user', action: 'learning.admin' as const };
  const metadata = { action, requestId, orgUserId, expectedRevision: input.expectedRevision };
  let result: Json;
  try {
    const data = await callLearning(config, { ...params, actor, tenantId: user.tenant_id, orgTenantId: org?.tenant_id });
    result = safeResult(action, data);
  } catch (err) {
    await writeAudit(pool, { ...audit, metadata: { ...metadata, outcome: err instanceof AppError ? err.code : 'unknown' } });
    throw err;
  }
  await writeAudit(pool, { ...audit, metadata: { ...metadata, outcome: 'ok',
    revision: integer(result.revision) ? result.revision : undefined,
    membershipRevision: integer(result.membershipRevision) ? result.membershipRevision : undefined } });
  return result;
}
