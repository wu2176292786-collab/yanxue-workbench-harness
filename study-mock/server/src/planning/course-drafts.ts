import { applyPatch } from './service.ts';
import { checkCourseLock } from './course-lock.ts';
import { suggestionView } from './course-suggestions.ts';
import { randomUUID } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { can } from '../workspaces/model.ts';
import { actorOf } from '../browser-proof.ts';
import { HttpError } from '../errors.ts';
import type { ProjectRecord } from '../projects/store.ts';
import { LIMITS, type PlanningDoc } from './model.ts';
import type { PlanningRouteCtx } from './routes.ts';
import { DRAFT_LIFETIME, type DraftScope, type EditableCourse } from './course-draft-store.ts';

const fields = ['kind', 'title', 'startAt', 'endAt', 'location', 'objective', 'activity', 'assessment', 'resourceNeeds', 'risk'] as const;
const conflict = () => new HttpError(409, 'draft_conflict', '草稿已更新，请重新查看差异。');
const missing = () => new HttpError(404, 'draft_unavailable', '当前无法继续处理这项修改。');
const invalid = () => new HttpError(400, 'invalid_course_draft', '请核对本次课程改动。');

function currentDraft(drafts: EditableCourse[], body: Record<string, unknown>, now: number) {
  const draft = drafts.find(d => d.taskId === body.taskId);
  if (!draft || draft.expiresAt <= now) throw missing();
  if (draft.version !== body.version) throw conflict();
  return draft;
}

export function saveCourseDraft(access: { drafts: EditableCourse[]; key: DraftScope },
  doc: PlanningDoc, body: Record<string, unknown>, now: number) {
  const before = currentDraft(access.drafts, body, now);
  if (before.baseRevision !== doc.revision) throw new HttpError(409, 'draft_conflict', '请先核对最新项目再继续处理。');
  const values = body.values as Record<string, unknown> | undefined;
  if (!values || values.kind !== 'course' || Object.keys(values).some(k => !fields.includes(k as typeof fields[number])) ||
      Object.keys(body).some(k => !['taskId', 'version', 'expectedRevision', 'values'].includes(k))) throw invalid();
  const { itemId, day } = before;
  if (itemId) {
    if (!doc.itinerary.some(i => i.itemId === itemId && i.kind === 'course' && i.day === day)) throw conflict();
    checkCourseLock(doc, itemId);
  }
  const row: Record<string, unknown> = itemId ? { itemId } : { day, kind: 'course' };
  for (const field of fields) {
    const value = values[field] ?? before.values[field];
    if (typeof value !== 'string') throw invalid();
    if (value !== before.original[field]) row[field] = value.trim() || null;
  }
  const result = applyPatch(doc, { itinerary: { upsert: [row] } }, 'user', now);
  if (!result) throw new HttpError(409, 'draft_unchanged', '本次没有改动，如不再需要可放弃草稿。');
  return { doc: result.doc, extra: { impact: result.impact }, decision: { key: access.key, before, after: null } };
}

export function registerCourseDrafts(app: FastifyInstance, ctx: PlanningRouteCtx,
  load: (req: FastifyRequest) => Promise<{ project: ProjectRecord; doc: PlanningDoc }>) {
  const path = '/api/projects/:id/planning/course-drafts';
  const now = ctx.now ?? (() => Date.now());
  const store = ctx.planningStore?.drafts;
  if (store) {
    let running: Promise<void> | undefined;
    let timer: ReturnType<typeof setInterval> | undefined;
    const sweep = () => running ??= store.purgeExpired(now())
      .catch(() => { app.log.warn('课程草稿清理未完成，将在下一轮重试。'); })
      .finally(() => { running = undefined; });
    app.addHook('onReady', async () => {
      await sweep();
      timer = setInterval(sweep, 5 * 60_000);
      timer.unref();
    });
    app.addHook('onClose', async () => {
      clearInterval(timer);
      await running;
    });
  }
  function creator(req: FastifyRequest) {
    // Spawner users.tenant_id 唯一对应账号。实例、设备和短期令牌均不作为所有者。
    const owner = req.tenant ? 'tenant:' + req.tenant.sub : req.user ? 'user:' + req.user.id : null;
    if (!owner || (req.tenant ? actorOf(req) !== 'user' : req.headers['x-yx-actor'] === 'agent'))
      throw new HttpError(403, 'user_only', '请登录工作台再处理私有草稿。');
    return owner;
  }
  function scopeFor(req: FastifyRequest, project: ProjectRecord, owner: string) {
    if (project.status !== 'active' || (!req.tenant && !project.workspaceId && project.userId !== req.user?.id)) throw missing();
    return project.workspaceId ? 'workspace:' + project.workspaceId : owner;
  }
  // 直接投影当前期限。两渠道使用各自的稳定编号，不写通知副本，不受刷新或设备数量影响。
  app.get('/api/workspace/draft-reminders', async (req, reply) => {
    reply.header('Cache-Control', 'private, no-store');
    const owner = creator(req);
    const at = now();
    const due = await store?.due(owner, at, at + 86_400_000) ?? [];
    const reminders: (Omit<(typeof due)[number], 'scope'> & { projectName: string })[] = [];
    const groups = new Map<string, typeof due>();
    for (const row of due) {
      const rows = groups.get(row.projectId) ?? [];
      rows.push(row);
      groups.set(row.projectId, rows);
    }
    for (const [projectId, rows] of groups) {
      try {
        const { project } = await ctx.loadProject(req, projectId);
        await ctx.assertProjectWrite(req, project);
        const scope = scopeFor(req, project, owner);
        for (const row of rows) {
          if (row.scope !== scope || row.expiresAt <= now()) continue;
          const { taskId, expiresAt, kind } = row;
          reminders.push({ projectId, projectName: project.name, taskId, expiresAt, kind });
        }
      } catch (error) {
        if (!(error instanceof HttpError) || ![403, 404].includes(error.status)) throw error;
      }
    }
    reminders.sort((a, b) => a.expiresAt - b.expiresAt || a.taskId.localeCompare(b.taskId));
    const channel = (name: string) => reminders.map(row => ({
      ...row, id: [name, row.projectId, row.taskId, row.expiresAt].join(':'),
    }));
    return { todos: channel('todo'), messages: channel('message') };
  });
  async function access(req: FastifyRequest) {
    const { project, doc } = await load(req);
    await ctx.assertProjectWrite(req, project);
    const owner = creator(req);
    const key = { projectId: project.projectId, owner, scope: scopeFor(req, project, owner) };
    const store = ctx.planningStore!.drafts;
    const workspace = !req.tenant && req.user && project.workspaceId;
    const team = workspace && ctx.draftMembers ? await ctx.draftMembers(workspace) : [];
    const members = team.filter(m => m.status === 'active' && can(m.role, 'write'));
    const active = (await store.list(key)).filter(d => d.expiresAt > now());
    const drafts = active.filter((d): d is EditableCourse => !('changes' in d));
    const suggestions = active.filter(d => 'changes' in d);
    for (const draft of active) {
      if (draft.shares) draft.shares = draft.shares.filter(s => members.some(m => m.userId === s.userId && m.updatedAt === s.updatedAt));
    }
    return { key, doc, active, drafts, store, suggestions, members };
  }
  async function shared(req: FastifyRequest, { key, members, store }: Awaited<ReturnType<typeof access>>) {
    const member = members.find(m => m.userId === req.user?.id);
    if (!member) return [];
    // 绑定本次成员资格。退出再加入，或角色变化后重新获得写权，均需重新授权。
    const rows = await store.shared(key, { userId: member.userId, updatedAt: member.updatedAt });
    return rows.filter(d => d.expiresAt > now());
  }
  app.get(path + '/shared/:taskId', async (req, reply) => {
    reply.header('Cache-Control', 'private, no-store');
    const { taskId } = req.params as { taskId: string };
    const state = await access(req);
    const current = (await shared(req, state)).find(d => d.taskId === taskId);
    if (!current) throw missing();
    if ('changes' in current) {
      const { reason, changes, expiresAt } = suggestionView(current, state.doc);
      return { draft: { taskId, reason, expiresAt, changes: changes.map(({ title, label, original, proposed }) =>
        ({ title, label, original, proposed })) } };
    }
    const { shares, version, ...draft } = current;
    return { draft };
  });
  app.get(path + '/share', async (req, reply) => {
    reply.header('Cache-Control', 'private, no-store');
    const { active, members } = await access(req);
    const draft = active.find(d => d.taskId === (req.query as { taskId?: string }).taskId);
    if (!draft) throw missing();
    const others = members.filter(m => m.userId !== req.user?.id);
    return { members: await Promise.all(others.map(async ({ userId, updatedAt }) => ({
      userId, name: await ctx.draftMemberName?.(userId) || '未命名成员',
      shared: !!draft.shares?.some(m => m.userId === userId && m.updatedAt === updatedAt),
    }))) };
  });
  app.post(path + '/share', async req => {
    const { active, members, key, store, doc } = await access(req);
    const { taskId, version, userId, grant } = (req.body ?? {}) as Record<string, unknown>;
    const before = active.find(d => d.taskId === taskId);
    if (!before) throw missing();
    if (before.version !== version) throw conflict();
    const member = members.find(m => m.userId === userId);
    if (!member || member.userId === req.user?.id || typeof grant !== 'boolean') throw invalid();
    const shares = (before.shares ?? []).filter(m => m.userId !== userId);
    if (grant) shares.push({ userId: member.userId, updatedAt: member.updatedAt });
    const draft = { ...before, version: randomUUID(), shares };
    if (before.expiresAt <= now() || !await store.replace(key, before, draft)) throw conflict();
    return { draft: 'changes' in draft ? suggestionView(draft, doc) : draft };
  });
  app.get(path, async (req, reply) => {
    reply.header('Cache-Control', 'private, no-store');
    const state = await access(req);
    const received = await shared(req, state);
    return { drafts: state.drafts, canShare: state.members.length > 0,
      shared: received.map(d => ({ taskId: d.taskId, expiresAt: d.expiresAt,
        ...('changes' in d ? { kind: 'suggestion' } : { day: d.day }) })) };
  });
  app.get(path + '/suggestions', async (req, reply) => {
    reply.header('Cache-Control', 'private, no-store');
    const { suggestions, doc } = await access(req);
    return { suggestions: suggestions.map(draft => suggestionView(draft, doc)) };
  });
  // 用户查看差异后才更新私有草稿的依据。此步不改项目，也不重置保留期限。
  app.post(path + '/rebase', async req => {
    const { drafts, key, store, doc } = await access(req);
    const body = (req.body ?? {}) as Record<string, unknown>;
    const before = currentDraft(drafts, body, now());
    if (body.expectedRevision !== doc.revision || before.baseRevision >= doc.revision) throw conflict();
    const item = doc.itinerary.find(i => i.itemId === before.itemId);
    if (before.itemId && (item?.kind !== 'course' || item.day !== before.day))
      throw new HttpError(409, 'draft_conflict', '原课程已删除、改期或改为其他行程，不能合并。');
    const original = Object.fromEntries(fields.map(k => [k, item?.[k] ?? '']));
    const values = { ...original };
    for (const field of fields) {
      if (before.original[field] === before.values[field]) continue;
      if (original[field] !== before.original[field])
        throw new HttpError(409, 'draft_conflict', '同一字段已被修改，请对照最新课程另行编辑。');
      values[field] = before.values[field]!;
    }
    const draft = { ...before, version: randomUUID(), original, values, baseRevision: doc.revision };
    if (!await store.replace(key, before, draft)) throw conflict();
    return { draft };
  });
  async function change(req: FastifyRequest, discard: boolean) {
    const { key, doc, drafts, store } = await access(req);
    const body = (req.body ?? {}) as Partial<EditableCourse>;
    const before = drafts.find(d => d.taskId === body.taskId) ?? null;
    if (discard || body.taskId !== undefined || body.version !== undefined) {
      if (!before) throw missing();
      if (before.version !== body.version) throw conflict();
      if (discard) {
        if (!await store.replace(key, before, null)) throw conflict();
        return { discarded: true };
      }
    }
    const { day, baseRevision, itemId = null, values } = body;
    if (!day || !Number.isInteger(day) || day < 1 || day > LIMITS.tripDays || values?.kind !== 'course') throw invalid();
    if (before && (before.day !== day || before.itemId !== itemId || before.baseRevision !== baseRevision)) throw conflict();
    if (!before && baseRevision !== doc.revision) throw new HttpError(409, 'revision_conflict', '项目已更新，请核对最新课程。');
    const item = doc.itinerary.find(i => i.itemId === itemId);
    if (!before && itemId !== null && (item?.kind !== 'course' || item.day !== day)) throw invalid();
    const original = before?.original ?? Object.fromEntries(fields.map(k => [k, item?.[k] ?? '']));
    const next = { ...original };
    for (const k of fields) {
      const value = values[k] ?? original[k];
      if (typeof value !== 'string' || value.length > 4000) throw invalid();
      next[k] = value;
    }
    if (before && isDeepStrictEqual(before.values, next)) return { draft: before };
    if (isDeepStrictEqual(original, next)) throw invalid();
    const editedAt = now();
    const draft = { shares: before?.shares, taskId: before?.taskId ?? randomUUID(), version: randomUUID(), baseRevision: baseRevision!,
      day, itemId, original, values: next, editedAt, expiresAt: editedAt + DRAFT_LIFETIME };
    if (!await store.replace(key, before, draft)) throw conflict();
    return { draft };
  }
  app.post(path, req => change(req, false));
  app.post(path + '/discard', req => change(req, true));
  return access;
}
