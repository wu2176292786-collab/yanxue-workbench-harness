/**
 * 学习引擎路由：/api/learning/*。
 *
 * - 作用域只由服务端决定（和企业资料库同一个 scopeOf：tenant:<id> → user:<id> → local），
 *   请求里的租户字段一律忽略，各租户学到的内容互不可见。
 * - Agent（x-yx-actor: agent，或没有浏览器证明的请求）可以：读快照、按名加载方法、写偏好/备忘/方法、
 *   提交复盘任务、读取和确认「我记住了」通知。
 * - 只有用户本人（浏览器证明）能：撤销（回滚台账）、置顶、锁定、恢复/归档方法、开关学习功能。
 * - 不调用外部服务；后台复盘用平台密钥调模型，租户积分不变。
 */
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { actorOf } from '../browser-proof.ts';
import type { ContextStore } from '../context/store.ts';
import { HttpError } from '../errors.ts';
import { listLedger, rollbackEntry, type LearnCtx } from './ledger.ts';
import { lifecycleIfDue } from './lifecycle.ts';
import { applyMemoryOps, memoryView, readMemory, renderMemoryBlock, type MemoryOp } from './memory.ts';
import { searchMethods } from './materials.ts';
import { applyMethodOp, getMethod, listMethods, methodSummary, readMethod } from './methods.ts';
import { LearningRefusal, MEMORY_TARGETS, METHOD_NAME_RE, SESSION_ID_RE, type MemoryTarget } from './model.ts';
import { ackNotices, enqueueReview, listReviews, parseEnqueue, pendingNotices, startReviewWorker, type ReviewDeps } from './review.ts';
import { invalidateLearning, readSettings, setEnabled } from './settings.ts';
import { setFlag, setMethodState } from './usage.ts';

export interface LearningRouteCtx {
  contextStore?: ContextStore;
  scopeOf(req: FastifyRequest): string;
  review: Omit<ReviewDeps, 'store'>;
  /** 是否在本进程里跑后台复盘循环；测试里关掉，手动调 runDueReviews。 */
  startWorker?: boolean;
}

const STATUS: Record<string, number> = {
  method_not_found: 404, ledger_not_found: 404, file_not_found: 404,
  revision_conflict: 409, exists: 409, locked: 409, pinned: 409, archived: 409, not_owned: 409,
  daily_cap: 429, learning_disabled: 403,
};

const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);

export function registerLearningRoutes(app: FastifyInstance, ctx: LearningRouteCtx): void {
  const store = (): ContextStore => {
    if (!ctx.contextStore) throw new HttpError(503, 'learning_store_unavailable', '学习库的存储没有配置');
    return ctx.contextStore;
  };
  const learnCtx = (req: FastifyRequest): LearnCtx => {
    const agent = actorOf(req) === 'agent';
    return { store: store(), scope: ctx.scopeOf(req), now: ctx.review.now, actor: agent ? 'agent' : 'user', origin: agent ? 'foreground' : 'user' };
  };
  const userOnly = (req: FastifyRequest) => {
    if (actorOf(req) === 'agent') throw new HttpError(403, 'user_only', '这项操作只能由用户本人在企业空间「学到的内容」里完成');
  };
  const requireEnabled = async (c: LearnCtx) => {
    if (!(await readSettings(c)).enabled) throw new LearningRefusal('learning_disabled', '企业已关闭学习功能。');
  };
  const bodyOf = (req: FastifyRequest): Record<string, unknown> => (isObj(req.body) ? req.body : {});
  const nameParam = (req: FastifyRequest): string => {
    const name = (req.params as Record<string, string>).name ?? '';
    if (!METHOD_NAME_RE.test(name)) throw new HttpError(404, 'method_not_found', '找不到这个方法');
    return name;
  };
  type Handler = (req: FastifyRequest, reply: FastifyReply) => Promise<unknown>;
  const handle = (fn: Handler): Handler => async (req, reply) => {
    try {
      const c = learnCtx(req);
      const route = req.routeOptions.url;
      const invoke = async () => {
        const publicRead = route === '/api/learning/settings' || route === '/api/learning/snapshot';
        const enqueue = route === '/api/learning/reviews' && req.method === 'POST';
        if (c.actor === 'agent' && !publicRead && !enqueue) await requireEnabled(c);
        return fn(req, reply);
      };
      // 快照会推进生命周期，读取方法可能更新计数。写入与台账共享同一提交边界。
      const writes = req.method !== 'GET' || route === '/api/learning/snapshot' || route === '/api/learning/methods/:name';
      return await (writes ? c.store.transaction(c.scope, invoke) : invoke());
    } catch (error) {
      if (!(error instanceof LearningRefusal)) throw error;
      return reply.status(STATUS[error.code] ?? 422).send({ error: error.code, message: error.message, ...error.extra });
    }
  };

  // ── 快照：会话开始时插件取一次，偏好进提示词，方法进技能目录 ───────────────
  app.get('/api/learning/snapshot', handle(async (req) => {
    const c = learnCtx(req);
    const settings = await readSettings(c);
    if (!settings.enabled) return { enabled: false, epoch: settings.epoch ?? 0, prompt: '', memory: [], methods: [] };
    await lifecycleIfDue(c);
    const [user, memory, methods] = await Promise.all([readMemory(c, 'user'), readMemory(c, 'memory'), listMethods(c)]);
    const prompt = [renderMemoryBlock('user', user), renderMemoryBlock('memory', memory)].filter(Boolean).join('\n\n');
    return { enabled: true, epoch: settings.epoch ?? 0, prompt, memory: [memoryView('user', user), memoryView('memory', memory)], methods: methods.map(methodSummary) };
  }));

  // ── 记忆 ───────────────────────────────────────────────────────
  app.get('/api/learning/memory', handle(async (req) => {
    const c = learnCtx(req);
    return { memory: await Promise.all(MEMORY_TARGETS.map(async (t) => memoryView(t, await readMemory(c, t)))) };
  }));

  app.post('/api/learning/memory', handle(async (req) => {
    const c = learnCtx(req);
    await requireEnabled(c);
    const body = bodyOf(req);
    const target = body.target as MemoryTarget;
    if (!MEMORY_TARGETS.includes(target)) throw new LearningRefusal('invalid_args', "target 只能是 user（偏好）或 memory（企业备忘）");
    // 兼容单条写法（原版也接受顶层 action/content/old_text，以及 new_text 作为 content 的别名）。
    if ('operations' in body && !Array.isArray(body.operations)) throw new LearningRefusal('invalid_args', 'operations 必须是数组。');
    const raw = Array.isArray(body.operations) ? body.operations : typeof body.action === 'string' ? [body] : [];
    const bad = raw.findIndex(op => !isObj(op) || typeof op.action !== 'string');
    if (bad !== -1) throw new LearningRefusal('invalid_args', `第 ${bad + 1} 条操作格式不正确，整批没有写入。`);
    const ops: MemoryOp[] = raw.map((op) => ({
      action: String(op.action ?? ''),
      ...(typeof op.content === 'string' ? { content: op.content } : typeof op.new_text === 'string' ? { content: op.new_text } : {}),
      ...(typeof op.old_text === 'string' ? { old_text: op.old_text } : {}),
    }));
    const result = await applyMemoryOps(c, target, ops);
    return { ok: true, done: true, target, usage: result.usage, entryCount: result.outcome.entries.length, added: result.outcome.added, patched: result.outcome.patched, removed: result.outcome.removed, ledgerId: result.ledgerId, message: result.message };
  }));

  // ── 方法 ───────────────────────────────────────────────────────
  app.get('/api/learning/methods', handle(async (req) => {
    const c = learnCtx(req);
    const all = (req.query as Record<string, string | undefined>).state === 'all';
    return { methods: (await listMethods(c, { includeArchived: all })).map(methodSummary) };
  }));

  app.get('/api/learning/method-search', handle(async req => {
    const query = (req.query as {q?: unknown}).q ?? '';
    if (typeof query !== 'string' || query.length > 100) throw new LearningRefusal('invalid_args', '检索词最多 100 字。');
    return searchMethods(await listMethods(learnCtx(req)), query);
  }));

  app.post('/api/learning/material-methods', handle(async (req, reply) => {
    const c = learnCtx(req);
    await requireEnabled(c);
    const {name, title, source, text} = bodyOf(req);
    if (typeof name !== 'string' || typeof title !== 'string' || !title.trim() || typeof source !== 'string' || typeof text !== 'string') {
      throw new LearningRefusal('invalid_args', '缺少方法名、标题或所选材料。');
    }
    const result = await applyMethodOp(c, {action:'create', name, title, source, description: '处理“' + title + '”时使用，按章节读取资料原文。'}, {material:{source, text}});
    void reply.status(201);
    return { method: methodSummary(result.method!), ledgerId: result.ledgerId };
  }));

  app.get('/api/learning/methods/:name', handle(async (req) => {
    const c = learnCtx(req);
    const name = nameParam(req);
    const q = req.query as Record<string, string | undefined>;
    if (q.full === '1') { // 企业空间看完整记录（含归档）
      const method = await getMethod(c, name);
      if (!method) throw new LearningRefusal('method_not_found', '找不到这个方法');
      return { method };
    }
    const count = q.use === '1' ? 'use' : q.file || q.view === '1' ? 'view' : 'none';
    const { method, content } = await readMethod(c, name, { ...(q.file ? { filePath: q.file } : {}), count });
    return { method: methodSummary(method), content };
  }));

  app.post('/api/learning/methods', handle(async (req, reply) => {
    const c = learnCtx(req);
    await requireEnabled(c);
    const body = bodyOf(req);
    const result = await applyMethodOp(c, {
      action: String(body.action ?? ''),
      ...(Object.fromEntries(['name', 'title', 'description', 'body', 'old_string', 'new_string', 'file_path', 'file_content', 'source']
        .filter((k) => typeof body[k] === 'string').map((k) => [k, body[k]]))),
      ...(body.replace_all === true ? { replace_all: true } : {}),
    });
    if (result.action === 'create') void reply.status(201);
    return { ok: true, action: result.action, name: result.name, message: result.message, ledgerId: result.ledgerId, method: result.method ? methodSummary(result.method) : null };
  }));

  const flagRoute = (flag: 'pinned' | 'locked', path: string) => app.post(`/api/learning/methods/:name/${path}`, handle(async (req) => {
    userOnly(req);
    const value = bodyOf(req)[flag];
    if (typeof value !== 'boolean') throw new LearningRefusal('invalid_args', `需要 ${flag}: true/false`);
    return { method: methodSummary(await setFlag(learnCtx(req), nameParam(req), flag, value)) };
  }));
  flagRoute('pinned', 'pin');
  flagRoute('locked', 'lock');

  app.post('/api/learning/methods/:name/restore', handle(async (req) => {
    userOnly(req);
    return { method: methodSummary(await setMethodState(learnCtx(req), nameParam(req), 'active', '恢复了')) };
  }));
  app.post('/api/learning/methods/:name/archive', handle(async (req) => {
    userOnly(req);
    const c = learnCtx(req);
    const method = await getMethod(c, nameParam(req));
    if (method?.pinned) throw new LearningRefusal('pinned', '置顶的方法不能归档，先取消置顶。');
    return { method: methodSummary(await setMethodState(c, nameParam(req), 'archived', '归档了')) };
  }));

  // ── 台账与撤销 ─────────────────────────────────────────────────
  app.get('/api/learning/ledger', handle(async (req) => {
    const limit = Math.min(200, Math.max(1, Number((req.query as Record<string, string | undefined>).limit ?? 100) || 100));
    return { entries: await listLedger(store(), ctx.scopeOf(req), limit) };
  }));
  app.post('/api/learning/ledger/:id/rollback', handle(async (req) => {
    userOnly(req);
    const id = (req.params as Record<string, string>).id ?? '';
    if (!/^lg_[a-z0-9]+$/.test(id)) throw new LearningRefusal('ledger_not_found', '找不到这条变更记录');
    const c = learnCtx(req);
    const entry = await rollbackEntry(c, id);
    await invalidateLearning(c);
    return { entry };
  }));

  // ── 设置 ───────────────────────────────────────────────────────
  app.get('/api/learning/settings', handle(async (req) => {
    const settings = await readSettings(learnCtx(req));
    return { enabled: settings.enabled, epoch: settings.epoch ?? 0, autoReview: ctx.review.config.autoReview, dailyCap: ctx.review.config.dailyCap, usedToday: settings.daily.count, today: settings.daily.day, modelConfigured: ctx.review.llm !== null };
  }));
  app.patch('/api/learning/settings', handle(async (req) => {
    userOnly(req);
    const enabled = bodyOf(req).enabled;
    if (typeof enabled !== 'boolean') throw new LearningRefusal('invalid_args', '需要 enabled: true/false');
    return { enabled: (await setEnabled(learnCtx(req), enabled)).enabled };
  }));

  // ── 后台复盘 ───────────────────────────────────────────────────
  const deps = (): ReviewDeps => ({ ...ctx.review, store: store() });
  app.post('/api/learning/reviews', handle(async (req, reply) => {
    const c = learnCtx(req);
    const result = await enqueueReview(c, deps(), parseEnqueue(bodyOf(req)));
    if (result.queued) void reply.status(202);
    return result;
  }));
  app.get('/api/learning/reviews', handle(async (req) => ({ reviews: await listReviews(learnCtx(req)) })));

  app.get('/api/learning/notices', handle(async (req) => {
    const sessionId = (req.query as Record<string, string | undefined>).sessionId ?? '';
    if (!SESSION_ID_RE.test(sessionId)) throw new LearningRefusal('invalid_args', 'sessionId 不正确');
    return { notices: await pendingNotices(learnCtx(req), sessionId) };
  }));
  app.post('/api/learning/notices/ack', handle(async (req) => {
    const ids = bodyOf(req).jobIds;
    return { acknowledged: await ackNotices(learnCtx(req), Array.isArray(ids) ? ids.filter((x): x is string => typeof x === 'string') : []) };
  }));

  if (ctx.startWorker && ctx.contextStore) {
    const stop = startReviewWorker(deps());
    app.addHook('onClose', async () => stop());
  }
}
