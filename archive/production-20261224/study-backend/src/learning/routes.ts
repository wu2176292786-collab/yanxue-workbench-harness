/**
 * 学习引擎路由：/api/learning/*。
 *
 * - 后端按登录主体和当前成员目录确定个人库和组织共享库，忽略请求体中的租户和角色。
 * - Agent（x-yx-actor: agent，或没有浏览器证明的请求）可以：读快照、按名加载方法、在试点提出建议、
 *   提交复盘任务、读取和确认「我记住了」通知。
 * - 只有用户本人（浏览器证明）能：授权、核实、清除、撤销（回滚台账）、置顶、锁定、恢复/归档方法、开关学习功能。
 * - 不调用外部服务；后台复盘用平台密钥调模型，租户积分不变。
 */
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { actorOf } from '../browser-proof.ts';
import type { ContextStore } from '../context/store.ts';
import { HttpError } from '../errors.ts';
import { registerLearningAdmin, metricsDay } from './admin-routes.ts';
import { authorize } from './consent.ts';
import { memberOf, orgScopes, personalScope, withMember } from './identity.ts';
import { dailyMetrics, recordMetric } from './metrics.ts';
import { beijingDay } from './model.ts';
import { memoryType, requireType, resolvePolicy, type Access } from './policy.ts';
import { confirmPurge, hasPendingPurge, previewPurge, purgeStatus, resumePurge, sweepLearning } from './purge.ts';
import {
  checkManager,
  checkVersion,
  methodFingerprint,
  readableMethod,
  scopedMemory,
  scopedMethods,
  shareSelected,
  SHARED,
  summarizeMethod,
  localName,
} from './scope.ts';
import {
  decideCandidate,
  markCandidateShown,
  listCandidates,
  proposeCandidate,
  type CandidateInput,
} from './candidates.ts';
import { newId, listLedger, rollbackEntry, type LearnCtx } from './ledger.ts';
import { lifecycleIfDue } from './lifecycle.ts';
import { applyMemoryOps, type MemoryOp } from './memory.ts';
import { searchMethods } from './materials.ts';
import { applyMethodOp, getMethod, type MethodOp, methodSummary, readMethod } from './methods.ts';
import { LearningRefusal, MEMORY_TARGETS, METHOD_NAME_RE, SESSION_ID_RE, type MemoryTarget } from './model.ts';
import {
  ackNotices,
  enqueueReview,
  listReviews,
  parseEnqueue,
  pendingNotices,
  startReviewWorker,
  type ReviewDeps,
} from './review.ts';
import { invalidateLearning, setEnabled } from './settings.ts';
import { setFlag, setMethodState } from './usage.ts';

export interface LearningRouteCtx {
  contextStore?: ContextStore;
  scopeOf(req: FastifyRequest): string;
  review: Omit<ReviewDeps, 'store'>;
  /** 是否在本进程里跑后台复盘循环；测试里关掉，手动调 runDueReviews。 */
  startWorker?: boolean;
}

const STATUS: Record<string, number> = {
  method_not_found: 404,
  ledger_not_found: 404,
  file_not_found: 404,
  revision_conflict: 409,
  exists: 409,
  locked: 409,
  pinned: 409,
  archived: 409,
  not_owned: 409,
  forbidden: 403,
  type_forbidden: 403,
  candidate_not_found: 404,
  candidate_expired: 410,
  candidate_conflict: 409,
  stale_candidate: 409,
  purge_not_found: 404,
  purge_expired: 410,
  purge_conflict: 409,
  daily_cap: 429,
  learning_disabled: 403,
};

const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);

export function registerLearningRoutes(app: FastifyInstance, ctx: LearningRouteCtx): void {
  const store = (): ContextStore => {
    if (!ctx.contextStore) throw new HttpError(503, 'learning_store_unavailable', '学习库的存储没有配置');
    return ctx.contextStore;
  };
  registerLearningAdmin(app, ctx.contextStore, ctx.review);
  const requests = new WeakMap<FastifyRequest, { c: LearnCtx; a: Access }>();
  const learnCtx = (req: FastifyRequest) => requests.get(req)!.c;
  const access = (req: FastifyRequest) => requests.get(req)!.a;
  const userOnly = (req: FastifyRequest) => {
    if (actorOf(req) === 'agent')
      throw new HttpError(403, 'user_only', '这项操作只能由用户本人在企业空间「学到的内容」里完成');
  };
  const bodyOf = (req: FastifyRequest): Record<string, unknown> => (isObj(req.body) ? req.body : {});
  const nameParam = (req: FastifyRequest): string => {
    const name = (req.params as Record<string, string>).name ?? '';
    if (!METHOD_NAME_RE.test(name)) throw new HttpError(404, 'method_not_found', '找不到这个方法');
    if (req.method !== 'GET' && name.startsWith(SHARED))
      throw new LearningRefusal('forbidden', '请从企业共享台账管理共享条目。');
    return req.method === 'GET' ? name : localName(name);
  };
  // 先提交冻结和可重试的任务，再做擦除、物理压缩和复验。禁止在外层未提交时压缩 JSONL。
  const cleanup = new WeakMap<FastifyRequest, { target: LearnCtx; id: string }>();
  type Handler = (req: FastifyRequest, reply: FastifyReply) => Promise<unknown>;
  const handle =
    (fn: Handler): Handler =>
    async (req, reply) => {
      try {
        reply.header('Cache-Control', 'private, no-store');
        const principal = ctx.scopeOf(req);
        const agent = actorOf(req) === 'agent';
        const response = await withMember(store(), principal, async (m) => {
          const c: LearnCtx = {
            store: store(),
            scope: personalScope(m),
            principal,
            now: ctx.review.now,
            actor: agent ? 'agent' : 'user',
            origin: agent ? 'foreground' : 'user',
          };
          const a = await resolvePolicy(c, ctx.review, m);
          requests.set(req, { c, a });
          const route = req.routeOptions.url;
          const publicRead =
            req.method === 'GET' && (route === '/api/learning/settings' || route === '/api/learning/snapshot');
          // 旧 Host 仅检查 enabled。不能等它构造并传输摘要后才在入队时拒绝。
          if (publicRead && agent && req.headers['x-yx-learning-client'] !== 'pilot-v1') {
            return {
              enabled: false,
              epoch: a.view.epoch,
              autoReview: false,
              canSubmitReview: false,
              canAutoApply: false,
              effectiveMode: 'off',
              reasonCodes: ['client_upgrade_required'],
              prompt: '',
              memory: [],
              methods: [],
            };
          }
          if (!a.active && !publicRead) throw new LearningRefusal('forbidden', '企业成员关系已失效。');
          const enqueue = route === '/api/learning/reviews' && req.method === 'POST';
          if (agent && !publicRead && !enqueue && !a.view.enabled)
            throw new LearningRefusal('learning_disabled', '学习已暂停。');
          if (
            agent &&
            a.view.enrolled &&
            req.method === 'GET' &&
            ['/api/learning/ledger', '/api/learning/reviews'].includes(route ?? '')
          )
            userOnly(req);
          if (
            !publicRead &&
            !route?.startsWith('/api/learning/purge') &&
            ((await hasPendingPurge(c)) || (await hasPendingPurge(a.shared)))
          )
            throw new LearningRefusal('purge_conflict', '学习数据正在清除，请稍后重试。');
          return fn(req, reply);
        });
        const task = cleanup.get(req);
        if (!task) return response;
        const result = await resumePurge(task.target, task.id);
        if (result.status === 'failed') await recordMetric(task.target, { type: 'cleanup_failed', requestId: task.id });
        return result;
      } catch (error) {
        const current = requests.get(req);
        if (
          current?.a.active &&
          ((error instanceof HttpError && error.status === 403) ||
            (error instanceof LearningRefusal && STATUS[error.code] === 403))
        ) {
          await recordMetric(current.c, { type: 'denied', reason: error.code });
        }
        if (!(error instanceof LearningRefusal)) throw error;
        return reply
          .status(STATUS[error.code] ?? 422)
          .send({ error: error.code, message: error.message, ...error.extra });
      }
    };

  const propose = (req: FastifyRequest, input: CandidateInput) => {
    const c = learnCtx(req),
      { view } = access(req);
    checkVersion(access(req), bodyOf(req).reviewToken);
    return proposeCandidate(c, input, {
      scope: 'personal',
      source: '对话中的保存建议',
      operationId: newId('fg', c.now()),
      reviewToken: view.reviewToken,
      allowedTypes: view.allowedTypes,
    });
  };
  const managed = (req: FastifyRequest) => access(req).view.enrolled && learnCtx(req).actor === 'agent';
  const targetCtx = (req: FastifyRequest, shared: boolean) => {
    if (!shared) return learnCtx(req);
    userOnly(req);
    checkManager(access(req));
    return access(req).shared;
  };
  const sharedQuery = (req: FastifyRequest) => (req.query as { scope?: string }).scope === 'shared';
  app.get(
    '/api/learning/snapshot',
    handle(async (req) => {
      const c = learnCtx(req),
        a = access(req);
      if (!a.view.enabled) return { ...a.view, prompt: '', memory: [], sharedMemory: [], methods: [] };
      if (!a.view.enrolled || (a.view.canAutoApply && a.view.allowedTypes.includes('method'))) {
        const transitions = await lifecycleIfDue(c);
        if (transitions?.checked)
          a.view.contentRevision = (await resolvePolicy(c, ctx.review, a.member)).view.contentRevision;
      }
      const methods = (await scopedMethods(c, a, false, true)).map((m) => summarizeMethod(m, m.scope));
      return { ...a.view, ...(await scopedMemory(c, a, true)), methods };
    }),
  );

  // ── 记忆 ───────────────────────────────────────────────────────
  app.get(
    '/api/learning/memory',
    handle(async (req) => {
      const c = learnCtx(req);
      const { memory, sharedMemory } = await scopedMemory(c, access(req));
      return { memory, sharedMemory };
    }),
  );

  app.post(
    '/api/learning/memory',
    handle(async (req) => {
      const c = learnCtx(req);
      const body = bodyOf(req);
      const target = body.target as MemoryTarget;
      if (!MEMORY_TARGETS.includes(target))
        throw new LearningRefusal('invalid_args', 'target 只能是 user（偏好）或 memory（企业备忘）');
      // 兼容单条写法（原版也接受顶层 action/content/old_text，以及 new_text 作为 content 的别名）。
      if ('operations' in body && !Array.isArray(body.operations))
        throw new LearningRefusal('invalid_args', 'operations 必须是数组。');
      const raw = Array.isArray(body.operations) ? body.operations : typeof body.action === 'string' ? [body] : [];
      const bad = raw.findIndex((op) => !isObj(op) || typeof op.action !== 'string');
      if (bad !== -1) throw new LearningRefusal('invalid_args', `第 ${bad + 1} 条操作格式不正确，整批没有写入。`);
      const ops: MemoryOp[] = raw.map((op) => ({
        action: String(op.action ?? ''),
        ...(typeof op.content === 'string'
          ? { content: op.content }
          : typeof op.new_text === 'string'
            ? { content: op.new_text }
            : {}),
        ...(typeof op.old_text === 'string' ? { old_text: op.old_text } : {}),
      }));
      requireType(access(req), memoryType(target));
      if (managed(req)) return propose(req, { kind: 'memory', target, ops });
      const result = await applyMemoryOps(c, target, ops);
      return {
        ok: true,
        done: true,
        target,
        usage: result.usage,
        entryCount: result.outcome.entries.length,
        added: result.outcome.added,
        patched: result.outcome.patched,
        removed: result.outcome.removed,
        ledgerId: result.ledgerId,
        message: result.message,
      };
    }),
  );

  // ── 方法 ───────────────────────────────────────────────────────
  app.get(
    '/api/learning/methods',
    handle(async (req) => {
      const c = learnCtx(req);
      const all = (req.query as Record<string, string | undefined>).state === 'all';
      return { methods: (await scopedMethods(c, access(req), all)).map((m) => summarizeMethod(m, m.scope)) };
    }),
  );

  app.get(
    '/api/learning/method-search',
    handle(async (req) => {
      const query = (req.query as { q?: unknown }).q ?? '';
      if (typeof query !== 'string' || query.length > 100)
        throw new LearningRefusal('invalid_args', '检索词最多 100 字。');
      const result = searchMethods(await scopedMethods(learnCtx(req), access(req)), query);
      return {
        ...result,
        matches: result.matches.map((m) => ({ ...m, scope: m.name.startsWith(SHARED) ? 'shared' : 'personal' })),
      };
    }),
  );

  app.post(
    '/api/learning/material-methods',
    handle(async (req, reply) => {
      const c = learnCtx(req);
      const { name, title, source, text } = bodyOf(req);
      if (
        typeof name !== 'string' ||
        typeof title !== 'string' ||
        !title.trim() ||
        typeof source !== 'string' ||
        typeof text !== 'string'
      ) {
        throw new LearningRefusal('invalid_args', '缺少方法名、标题或所选材料。');
      }
      requireType(access(req), 'method');
      if (/^(shared|personal)\./.test(name)) throw new LearningRefusal('invalid_args', '该方法名前缀已保留。');
      const op = {
        action: 'create',
        name,
        title,
        source,
        description: '处理“' + title + '”时使用，按章节读取资料原文。',
      };
      if (managed(req)) return propose(req, { kind: 'method', op, material: { source, text } });
      const result = await applyMethodOp(c, op, { material: { source, text } });
      void reply.status(201);
      return { method: methodSummary(result.method!), ledgerId: result.ledgerId };
    }),
  );

  app.get(
    '/api/learning/methods/:name',
    handle(async (req) => {
      const c = learnCtx(req);
      const alias = nameParam(req);
      const { ctx: target, scope, name } = readableMethod(c, access(req), alias);
      const q = req.query as Record<string, string | undefined>;
      if (q.full === '1') {
        // 企业空间看完整记录（含归档）
        const method = await getMethod(target, name);
        if (!method) throw new LearningRefusal('method_not_found', '找不到这个方法');
        return { method: { ...method, name: alias, scope, fingerprint: methodFingerprint(method) } };
      }
      const count = q.use === '1' ? 'use' : q.file || q.view === '1' ? 'view' : 'none';
      const { method, content } = await readMethod(target, name, { ...(q.file ? { filePath: q.file } : {}), count });
      return { method: { ...methodSummary(method), name: alias, scope }, content };
    }),
  );

  app.post(
    '/api/learning/methods',
    handle(async (req, reply) => {
      const c = learnCtx(req);
      const body = bodyOf(req);
      requireType(access(req), 'method');
      const op: MethodOp = {
        action: String(body.action ?? ''),
        ...Object.fromEntries(
          ['name', 'title', 'description', 'body', 'old_string', 'new_string', 'file_path', 'file_content', 'source']
            .filter((k) => typeof body[k] === 'string')
            .map((k) => [k, body[k]]),
        ),
        ...(body.replace_all === true ? { replace_all: true } : {}),
      };
      if (op.name?.startsWith(SHARED) || (op.action === 'create' && op.name?.startsWith('personal.')))
        throw new LearningRefusal('forbidden', '请使用个人方法名。');
      if (op.name) op.name = localName(op.name);
      if (managed(req)) return propose(req, { kind: 'method', op });
      const result = await applyMethodOp(c, op);
      if (result.action === 'create') void reply.status(201);
      return {
        ok: true,
        action: result.action,
        name: result.name,
        message: result.message,
        ledgerId: result.ledgerId,
        method: result.method ? methodSummary(result.method) : null,
      };
    }),
  );

  const checkedName = async (req: FastifyRequest) => {
    const name = nameParam(req);
    const a = access(req);
    const body = bodyOf(req);
    if (a.view.enrolled || a.view.membershipRevision > 0 || body.reviewToken !== undefined) {
      checkVersion(a, body.reviewToken);
      const m = await getMethod(learnCtx(req), name);
      if (!m || body.fingerprint !== methodFingerprint(m))
        throw new LearningRefusal('revision_conflict', '请刷新后确认当前方法。');
    }
    return name;
  };
  const flagRoute = (flag: 'pinned' | 'locked', path: string) =>
    app.post(
      `/api/learning/methods/:name/${path}`,
      handle(async (req) => {
        userOnly(req);
        const value = bodyOf(req)[flag];
        if (typeof value !== 'boolean') throw new LearningRefusal('invalid_args', `需要 ${flag}: true/false`);
        return { method: methodSummary(await setFlag(learnCtx(req), await checkedName(req), flag, value)) };
      }),
    );
  flagRoute('pinned', 'pin');
  flagRoute('locked', 'lock');

  app.post(
    '/api/learning/methods/:name/restore',
    handle(async (req) => {
      userOnly(req);
      return { method: methodSummary(await setMethodState(learnCtx(req), await checkedName(req), 'active', '恢复了')) };
    }),
  );
  app.post(
    '/api/learning/methods/:name/archive',
    handle(async (req) => {
      userOnly(req);
      const c = learnCtx(req);
      const name = await checkedName(req);
      const method = await getMethod(c, name);
      if (method?.pinned) throw new LearningRefusal('pinned', '置顶的方法不能归档，先取消置顶。');
      return { method: methodSummary(await setMethodState(c, name, 'archived', '归档了')) };
    }),
  );

  // ── 台账与撤销 ─────────────────────────────────────────────────
  app.get(
    '/api/learning/ledger',
    handle(async (req) => {
      const limit = Math.min(
        200,
        Math.max(1, Number((req.query as Record<string, string | undefined>).limit ?? 100) || 100),
      );
      const shared = sharedQuery(req);
      const entries = await listLedger(store(), targetCtx(req, shared).scope, limit);
      return { entries: entries.map((e) => ({ ...e, scope: shared ? 'shared' : 'personal' })) };
    }),
  );
  app.post(
    '/api/learning/ledger/:id/rollback',
    handle(async (req) => {
      userOnly(req);
      const id = (req.params as Record<string, string>).id ?? '';
      if (!/^lg_[a-z0-9]+$/.test(id)) throw new LearningRefusal('ledger_not_found', '找不到这条变更记录');
      const c = targetCtx(req, sharedQuery(req));
      const reason = bodyOf(req).reason;
      if (reason !== undefined && reason !== 'correction' && reason !== 'cleanup')
        throw new LearningRefusal('invalid_args', '请选择纠错或主动整理。');
      const entry = await rollbackEntry(c, id, reason);
      await invalidateLearning(c);
      return { entry };
    }),
  );

  // ── 设置 ───────────────────────────────────────────────────────
  app.get(
    '/api/learning/settings',
    handle(async (req) => {
      const { settings, view } = access(req);
      const today = beijingDay(ctx.review.now());
      return {
        ...view,
        dailyCap: ctx.review.config.dailyCap,
        usedToday: settings.daily.day === today ? settings.daily.count : 0,
        today,
      };
    }),
  );
  app.patch(
    '/api/learning/settings',
    handle(async (req) => {
      userOnly(req);
      const enabled = bodyOf(req).enabled;
      if (typeof enabled !== 'boolean') throw new LearningRefusal('invalid_args', '需要 enabled: true/false');
      const c = learnCtx(req);
      await setEnabled(c, enabled);
      return { enabled: (await resolvePolicy(c, ctx.review)).view.enabled };
    }),
  );

  // ── 后台复盘 ───────────────────────────────────────────────────
  const deps = (): ReviewDeps => ({ ...ctx.review, store: store() });
  app.post(
    '/api/learning/reviews',
    handle(async (req, reply) => {
      const c = learnCtx(req);
      const body = bodyOf(req);
      const result = await enqueueReview(c, deps(), parseEnqueue(body));
      if (result.queued) void reply.status(202);
      return result;
    }),
  );
  app.get(
    '/api/learning/reviews',
    handle(async (req) => ({ reviews: await listReviews(learnCtx(req)) })),
  );

  app.get(
    '/api/learning/notices',
    handle(async (req) => {
      const sessionId = (req.query as Record<string, string | undefined>).sessionId ?? '';
      if (!SESSION_ID_RE.test(sessionId)) throw new LearningRefusal('invalid_args', 'sessionId 不正确');
      return { notices: await pendingNotices(learnCtx(req), sessionId, access(req).view.reviewToken) };
    }),
  );
  app.post(
    '/api/learning/notices/ack',
    handle(async (req) => {
      const ids = bodyOf(req).jobIds;
      return {
        acknowledged: await ackNotices(
          learnCtx(req),
          Array.isArray(ids) ? ids.filter((x): x is string => typeof x === 'string') : [],
        ),
      };
    }),
  );

  for (const action of ['consent', 'pause'])
    app.post(
      '/api/learning/' + action,
      handle(async (req) => {
        userOnly(req);
        const body = bodyOf(req);
        return authorize(learnCtx(req), access(req), action === 'pause' ? { ...body, mode: 'off' } : body);
      }),
    );
  app.post(
    '/api/learning/share',
    handle(async (req) => {
      userOnly(req);
      return shareSelected(learnCtx(req), access(req), bodyOf(req));
    }),
  );
  // 共享候选只能在提议人的原企业和授权仍然有效时展示，已发布资产按企业所有权管理。
  async function proposalAccess(a: Access, proposer?: string) {
    if (!proposer) return null;
    const m = await memberOf(store(), proposer);
    if (m.org !== a.member.org || m.disabled || m.exited || m.role === 'removed' || m.role === 'viewer') return null;
    const source = await resolvePolicy({ ...a.shared, principal: proposer, scope: personalScope(m) }, ctx.review, m);
    return source.view.canShare ? source.view.reviewToken : null;
  }
  app.get(
    '/api/learning/candidates',
    handle(async (req) => {
      userOnly(req);
      const a = access(req);
      const q = req.query as { scope?: string; status?: string; cursor?: string; limit?: string };
      const contexts = [learnCtx(req), ...(a.view.canManageOrg ? [a.shared] : [])];
      const items = [];
      const sources = new Map<string, string | null>();
      for (const c of contexts)
        for (const row of await listCandidates(c, { markShown: false })) {
          if (row.scope === 'shared') {
            const original = (
              await store().get<{ proposer: string; reviewToken: string }>(c.scope, 'learning_candidate', row.id)
            )?.record;
            if (!original?.proposer) continue;
            if (!sources.has(original.proposer))
              sources.set(original.proposer, await proposalAccess(a, original.proposer));
            if (sources.get(original.proposer) !== original.reviewToken) continue;
          }
          items.push(row);
        }
      const rows = items
        .filter((r) => (!q.scope || r.scope === q.scope) && (!q.status || r.status === q.status))
        .sort((x, y) => y.createdAt - x.createdAt || x.id.localeCompare(y.id));
      const start = q.cursor ? rows.findIndex((r) => r.id === q.cursor) + 1 : 0;
      const limit = Math.min(200, Math.max(1, Number(q.limit) || 100));
      const candidates = rows.slice(start, start + limit);
      for (const row of candidates) {
        const target = targetCtx(req, row.scope === 'shared');
        await markCandidateShown(target, row.id);
        await recordMetric(target, {
          type: 'candidate_shown',
          candidateId: row.id,
          createdAt: row.createdAt,
          expiresAt: row.expiresAt,
        });
      }
      return { candidates, nextCursor: rows.length > start + limit ? candidates.at(-1)?.id : null };
    }),
  );
  app.post(
    '/api/learning/candidates/:id/decision',
    handle(async (req) => {
      userOnly(req);
      const id = (req.params as { id: string }).id;
      const a = access(req),
        body = bodyOf(req);
      const shared = id.startsWith('sc_');
      const target = targetCtx(req, shared);
      if (!a.view.enabled) throw new LearningRefusal('learning_disabled', '请在学习恢复后再处理。');
      let token = a.view.reviewToken;
      if (shared && (body.decision === 'accept' || body.decision === 'edit')) {
        const item = await store().get<{ proposer?: string; status: string }>(target.scope, 'learning_candidate', id);
        if (item && ['pending', 'deferred'].includes(item.record.status)) {
          const current = await proposalAccess(a, item.record.proposer);
          if (!current) throw new LearningRefusal('stale_candidate', '共享授权已经变化。');
          token = current;
        }
      }
      const result = await decideCandidate(target, id, body, {
        scope: shared ? 'shared' : 'personal',
        reviewToken: token,
        allowedTypes: a.view.allowedTypes,
        source: '人工核实',
        operationId: id,
      });
      await recordMetric(target, {
        type: 'decision',
        candidateId: id,
        decision: body.decision as 'accept' | 'edit' | 'reject' | 'defer',
        reason: body.reason as 'incorrect' | 'duplicate' | 'scope' | 'one_time' | undefined,
      });
      return result;
    }),
  );
  const purgeCtx = (req: FastifyRequest) => {
    userOnly(req);
    const scope = bodyOf(req).scope;
    if (scope !== 'shared' && scope !== 'personal') throw new LearningRefusal('invalid_args', '需要指定清除范围。');
    return targetCtx(req, scope === 'shared');
  };
  app.post(
    '/api/learning/purge/preview',
    handle(async (req) => previewPurge(purgeCtx(req), bodyOf(req).scope as 'personal' | 'shared')),
  );
  app.post(
    '/api/learning/purge',
    handle(async (req) => {
      const target = purgeCtx(req);
      const job = await confirmPurge(target, bodyOf(req), { defer: true });
      if (job.status !== 'completed') cleanup.set(req, { target, id: job.id });
      return job;
    }),
  );
  app.get(
    '/api/learning/purge/:id',
    handle(async (req) => {
      userOnly(req);
      const { id } = req.params as { id: string };
      try {
        return await purgeStatus(learnCtx(req), id);
      } catch (err) {
        if (!access(req).view.canManageOrg || !(err instanceof LearningRefusal)) throw err;
        return purgeStatus(access(req).shared, id);
      }
    }),
  );
  app.get(
    '/api/learning/metrics',
    handle(async (req) => {
      userOnly(req);
      const a = access(req);
      checkManager(a);
      const now = ctx.review.now();
      return dailyMetrics(
        store(),
        await orgScopes(store(), a.member.org),
        metricsDay((req.query as { day?: string }).day, now),
        now,
      );
    }),
  );

  if (ctx.startWorker && ctx.contextStore) {
    const stop = startReviewWorker(deps());
    let stopped = false;
    let timer: NodeJS.Timeout;
    const sweep = async () => {
      try {
        const groups = await Promise.all(
          (['learning_review', 'learning_candidate', 'learning_purge'] as const).map((kind) => store().scopes(kind)),
        );
        for (const scope of new Set(groups.flat())) {
          if (stopped) return;
          const c: LearnCtx = { scope, store: store(), now: ctx.review.now, actor: 'lifecycle', origin: 'lifecycle' };
          try {
            await sweepLearning(c);
          } catch {
            await recordMetric(c, { type: 'cleanup_failed' });
          }
        }
      } finally {
        if (!stopped) timer = setTimeout(() => void sweep().catch(() => {}), 3600_000).unref();
      }
    };
    timer = setTimeout(() => void sweep().catch(() => {}), 10_000).unref();
    app.addHook('onClose', async () => {
      stopped = true;
      clearTimeout(timer);
      stop();
    });
  }
}
