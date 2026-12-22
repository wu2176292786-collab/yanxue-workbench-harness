import { timingSafeEqual } from 'node:crypto';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import type { ContextStore } from '../context/store.ts';
import { HttpError } from '../errors.ts';
import { isWorkspaceRole } from '../workspaces/model.ts';
import { DIRECTORY, memberOf, orgScopes, personalScope, sharedScope, withMember, type Membership } from './identity.ts';
import { mutate, type LearnCtx } from './ledger.ts';
import { dailyMetrics } from './metrics.ts';
import { beijingDay, LearningRefusal } from './model.ts';
import {
  fingerprint,
  getPolicy,
  parseMode,
  parseTypes,
  requestIdOf,
  resolvePolicy,
  TYPES,
  type Policy,
  type Runtime,
} from './policy.ts';
import { hasPendingPurge, purgeAccount, relatedSharedScope, resumePurge } from './purge.ts';
import { invalidateLearning, readSettings, setEnabled } from './settings.ts';

export const ADMIN_PATH = '/internal/learning/admin';
export function verifyAdmin(req: FastifyRequest) {
  const key = process.env.YX_LEARNING_ADMIN_KEY?.trim();
  const supplied = req.headers['x-yx-learning-admin-key'];
  if (
    !key ||
    key.length < 32 ||
    key === process.env.TENANT_TOKEN_SECRET ||
    key === process.env.YX_BROWSER_PROOF_KEY ||
    typeof supplied !== 'string' ||
    Buffer.byteLength(key) !== Buffer.byteLength(supplied) ||
    !timingSafeEqual(Buffer.from(key), Buffer.from(supplied)) ||
    req.headers.authorization
  ) {
    throw new HttpError(403, 'learning_admin_only', '需要内部学习管理凭据。');
  }
}
const conflict = () => new LearningRefusal('revision_conflict', '版本已变化，请刷新后重试。');
const bad = () => new LearningRefusal('invalid_args', '请检查企业、操作人、变更理由和策略参数。');
function account(id: unknown) {
  if (typeof id !== 'string' || !/^[a-zA-Z0-9_.-]{1,128}$/.test(id)) throw bad();
  return 'tenant:' + id;
}
const tenantId = (principal: string) => principal.replace(/^tenant:/, '');
export function metricsDay(value: unknown, now: number) {
  if (value === undefined) return beijingDay(now);
  if (
    typeof value !== 'string' ||
    !/^\d{4}-\d{2}-\d{2}$/.test(value) ||
    !Number.isFinite(Date.parse(value)) ||
    new Date(value).toISOString().slice(0, 10) !== value
  )
    throw bad();
  return value;
}
interface Receipt {
  requestId: string;
  action: string;
  actor: string;
  at: number;
  reason: string;
  signature: string;
  revision: number;
  membershipRevision: number;
  status: string;
}
export async function manageLearning(
  store: ContextStore,
  runtime: Runtime & { now: () => number },
  body: Record<string, unknown>,
) {
  const { action, actor } = body;
  if (typeof actor !== 'string' || !actor.trim() || actor.length > 128 || typeof action !== 'string') throw bad();
  const now = runtime.now();
  if (action === 'expiring') {
    const rows = await Promise.all((await store.scopes('learning_policy')).map((org) => getPolicy({ store }, org)));
    return {
      items: rows
        .filter((p) => p?.expiresAt && p.expiresAt >= now && p.expiresAt <= now + 7 * 86400000)
        .map((p) => ({
          tenantId: tenantId(p!.org),
          expiresAt: p!.expiresAt,
          revision: p!.revision,
          paused: p!.paused,
        })),
    };
  }
  const principal = account(body.tenantId);
  const destination = action === 'member' && body.role !== 'removed' ? account(body.orgTenantId) : undefined;
  const previous = await memberOf(store, principal);
  const extra = destination
    ? [destination, sharedScope(destination), personalScope({ org: destination, principal })]
    : [];
  if (action === 'exit') {
    for (const scope of [principal, ...(previous.previous ?? [])]) {
      extra.push(scope);
      const shared = relatedSharedScope(scope);
      if (shared) extra.push(shared);
    }
  }
  const exits: { scope: string; id: string }[] = [];
  const result = await withMember(
    store,
    principal,
    async (m) => {
      if (m.revision !== previous.revision) throw conflict();
      const c: LearnCtx = {
        store,
        scope: personalScope(m),
        principal,
        actor: 'user',
        origin: 'user',
        now: runtime.now,
      };
      const p = await getPolicy(c, m.org);
      if (action === 'status') {
        const { view } = await resolvePolicy(c, runtime, m);
        return {
          tenantId: body.tenantId,
          orgTenantId: tenantId(m.org),
          role: m.role,
          disabled: !!m.disabled,
          exited: !!m.exited,
          revision: p?.revision ?? 0,
          policy: p ?? null,
          ...view,
          reviewToken: undefined,
          scopeKey: undefined,
        };
      }
      if (action === 'metrics')
        return dailyMetrics(store, await orgScopes(store, m.org), metricsDay(body.day, now), now);
      const requestId = requestIdOf(action === 'receipt' ? (body.receiptId ?? body.requestId) : body.requestId);
      const id = 'admin:' + requestId;
      const prior = await store.get<Receipt>(principal, 'learning_receipt', id);
      if (action === 'receipt') {
        if (!prior) throw new HttpError(404, 'receipt_missing', '未找到对应管理回执。');
        return prior.record;
      }
      const signature = fingerprint(Object.entries(body).sort(([a], [b]) => a.localeCompare(b)));
      if (prior) {
        if (prior.record.signature !== signature) throw conflict();
        if (action === 'exit' && prior.record.status !== 'completed') {
          for (const scope of new Set([principal, c.scope, ...(m.previous ?? [])])) {
            const job = await purgeAccount({ ...c, scope }, requestId, { defer: true });
            exits.push({ scope, id: job.id });
          }
        }
        return prior.record;
      }
      const reason = typeof body.reason === 'string' ? body.reason.trim() : '';
      if (!reason || reason.length > 256) throw bad();
      let revision = p?.revision ?? 0;
      let membershipRevision = m.revision;
      if (['policy', 'pause', 'resume'].includes(action)) {
        if (m.org !== principal || m.role !== 'owner' || m.exited) throw bad();
        if (body.expectedRevision !== revision) throw conflict();
        if (!p && action !== 'policy') throw bad();
        const startsAt = body.startsAt ?? p?.startsAt ?? now;
        const expiresAt = body.expiresAt === undefined ? (p?.expiresAt ?? null) : body.expiresAt;
        if (
          typeof startsAt !== 'number' ||
          !Number.isSafeInteger(startsAt) ||
          (expiresAt !== null &&
            (typeof expiresAt !== 'number' ||
              !Number.isSafeInteger(expiresAt) ||
              expiresAt <= startsAt ||
              expiresAt > 8640000000000000))
        )
          throw bad();
        const maxMode = action === 'policy' ? parseMode(body.maxMode) : p!.maxMode;
        const allowedTypes =
          action === 'policy' ? parseTypes(body.allowedTypes ?? p?.allowedTypes ?? TYPES) : p!.allowedTypes;
        if (maxMode !== 'off' && !allowedTypes.length) throw bad();
        revision++;
        await mutate<Policy>(store, m.org, 'learning_policy', 'policy', () => ({
          org: m.org,
          maxMode,
          allowedTypes,
          startsAt,
          expiresAt,
          revision,
          paused: action === 'policy' ? (p?.paused ?? false) : action === 'pause',
          updatedBy: actor,
          updatedAt: now,
          reason,
        }));
      } else if (['member', 'disable', 'enable', 'exit'].includes(action)) {
        if (m.exited && action !== 'exit') throw bad();
        const next: Membership = { ...m, revision: ++membershipRevision };
        if (action === 'member') {
          if (body.expectedRevision !== m.revision) throw conflict();
          if (body.role === 'removed') {
            if (m.org === principal || (body.orgTenantId && account(body.orgTenantId) !== m.org)) throw bad();
            next.role = 'removed';
          } else {
            if (!isWorkspaceRole(body.role) || !destination || (body.role === 'owner') !== (principal === destination))
              throw bad();
            const root = await memberOf(store, destination);
            if (
              destination !== principal &&
              (root.org !== destination || root.disabled || root.exited || !(await getPolicy(c, destination)))
            )
              throw bad();
            if (m.org === principal && p && destination !== principal) throw bad();
            next.org = destination;
            next.role = body.role;
            // 已手动关闭的成员换到新空间后仍保持关闭，不继承其他机构的同意书。
            if (
              next.org !== m.org &&
              !(await readSettings(c)).enabled &&
              !(await hasPendingPurge({ ...c, scope: personalScope(next) }))
            ) {
              await setEnabled({ ...c, scope: personalScope(next) }, false);
            }
          }
          next.previous = [...new Set([...(m.previous ?? []), c.scope])];
        } else {
          next.disabled = action !== 'enable';
          if (action === 'exit') next.exited = true;
        }
        await mutate<Membership>(store, DIRECTORY, 'learning_member', principal, () => next);
        if (!(await hasPendingPurge(c))) await invalidateLearning(c);
        if (action === 'exit') {
          for (const scope of new Set([principal, c.scope, ...(m.previous ?? [])])) {
            const job = await purgeAccount({ ...c, scope }, requestId, { defer: true });
            exits.push({ scope, id: job.id });
          }
        }
      } else throw bad();
      const receipt: Receipt = {
        action,
        requestId,
        actor,
        reason,
        signature,
        at: now,
        revision,
        membershipRevision,
        status: exits.length ? 'pending' : 'completed',
      };
      if ((await store.put(principal, 'learning_receipt', id, receipt, 0)) === null) throw conflict();
      return receipt;
    },
    extra,
  );
  if (!exits.length) return result;
  // 账号退出时先永久撤销身份，清除失败仍保留重试任务与原回执。
  for (const { scope, id } of exits) {
    const job = await resumePurge({ store, scope, principal, actor: 'user', origin: 'user', now: runtime.now }, id);
    if (job.status !== 'completed') throw new HttpError(503, 'cleanup_pending', '退出清理待重试。');
  }
  return store.transaction(
    principal,
    async () =>
      (
        await mutate<Receipt>(store, principal, 'learning_receipt', 'admin:' + requestIdOf(body.requestId), (prior) => {
          if (!prior) throw conflict();
          return { ...prior, status: 'completed' };
        })
      ).after!,
  );
}

export function registerLearningAdmin(
  app: FastifyInstance,
  store: ContextStore | undefined,
  runtime: Runtime & { now: () => number },
) {
  app.post(ADMIN_PATH, async (req, reply) => {
    verifyAdmin(req);
    if (!store) throw new HttpError(503, 'learning_store_unavailable', '学习库未配置。');
    try {
      return await manageLearning(store, runtime, (req.body ?? {}) as Record<string, unknown>);
    } catch (err) {
      if (!(err instanceof LearningRefusal)) throw err;
      return reply.status(err.code === 'revision_conflict' ? 409 : 422).send({ error: err.code, message: err.message });
    }
  });
}
