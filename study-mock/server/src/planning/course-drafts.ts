import { suggestionView } from './course-suggestions.ts';
import { randomUUID } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { actorOf } from '../browser-proof.ts';
import { HttpError } from '../errors.ts';
import type { ProjectRecord } from '../projects/store.ts';
import { LIMITS, type PlanningDoc } from './model.ts';
import type { PlanningRouteCtx } from './routes.ts';
import type { EditableCourse } from './course-draft-store.ts';

const fields = ['kind', 'title', 'startAt', 'endAt', 'location', 'objective', 'activity', 'assessment', 'resourceNeeds', 'risk'] as const;
const conflict = () => new HttpError(409, 'draft_conflict', '草稿已更新，请重新查看差异。');
const missing = () => new HttpError(404, 'draft_unavailable', '当前无法继续处理这项修改。');
const invalid = () => new HttpError(400, 'invalid_course_draft', '请核对本次课程改动。');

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
  async function access(req: FastifyRequest) {
    const { project, doc } = await load(req);
    await ctx.assertProjectWrite(req, project);
    // Spawner users.tenant_id 唯一对应账号。实例、设备和短期令牌均不作为所有者。
    const owner = req.tenant ? 'tenant:' + req.tenant.sub : req.user ? 'user:' + req.user.id : null;
    if (!owner || (req.tenant ? actorOf(req) !== 'user' : req.headers['x-yx-actor'] === 'agent'))
      throw new HttpError(403, 'user_only', '请登录工作台再处理私有草稿。');
    if (project.status !== 'active' || (!req.tenant && !project.workspaceId && project.userId !== req.user?.id)) throw missing();
    const key = { projectId: project.projectId, owner, scope: project.workspaceId ? 'workspace:' + project.workspaceId : owner };
    const store = ctx.planningStore!.drafts;
    const active = (await store.list(key)).filter(d => d.expiresAt > now());
    const drafts = active.filter((d): d is EditableCourse => !('changes' in d));
    const suggestions = active.filter(d => 'changes' in d);
    return { key, doc, drafts, store, suggestions };
  }
  app.get(path, async (req, reply) => {
    reply.header('Cache-Control', 'private, no-store');
    return { drafts: (await access(req)).drafts };
  });
  app.get(path + '/suggestions', async (req, reply) => {
    reply.header('Cache-Control', 'private, no-store');
    const { suggestions, doc } = await access(req);
    return { suggestions: suggestions.map(draft => suggestionView(draft, doc)) };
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
    const draft = { taskId: before?.taskId ?? randomUUID(), version: randomUUID(), baseRevision: baseRevision!,
      day, itemId, original, values: next, editedAt, expiresAt: editedAt + 7 * 86400000 };
    if (!await store.replace(key, before, draft)) throw conflict();
    return { draft };
  }
  app.post(path, req => change(req, false));
  app.post(path + '/discard', req => change(req, true));
  return access;
}
