/**
 * 图像工作台物料层的路由。
 *
 *   GET  /api/studio/materials  物料目录（规格、字段、预留区、风格选项）
 *   POST /api/studio/prompt     按物料 + 填写内容拼出生图提示词
 *
 *   物料任务单（项目物料清单在工作台里的样子，规则见 sheet.ts）：
 *   GET   /api/projects/:id/studio/sheet                      整张清单 + 每行状态
 *   POST  /api/projects/:id/studio/sheet/items                加物料（Agent 加的待确认）
 *   PATCH /api/projects/:id/studio/sheet/items/:rowId         改内容、尺寸、份数
 *   POST  /api/projects/:id/studio/sheet/items/:rowId/confirm 用户确认（不带 rowId 的 /sheet/confirm 确认全部）
 *   POST  /api/projects/:id/studio/sheet/items/:rowId/reopen  用户撤回归档
 *   POST  /api/projects/:id/studio/sheet/items/:rowId/prompt  按这一行拼提示词并记下「已发起生成」
 *   POST  /api/projects/:id/studio/sheet/runs                 用户批准一个生成批次（哪几行可以交给助手生成）
 *   POST  /api/projects/:id/studio/sheet/runs/:runId/cancel   用户停掉批次里还没发起的行
 *   归档仍走 /api/projects/:id/materials/:rowId/complete，删除仍走 DELETE /api/projects/:id/materials/:rowId。
 *   谁是用户由浏览器操作证明决定（../browser-proof.ts）：没有实例代理签名的请求一律按 Agent 处理。
 *
 * 提示词可以不带项目（纯规格）；带 projectId 时走项目自己的可见性规则（跨租户或不存在一律 404），
 * 并用上这个项目的资料和视觉规范——Agent 和界面因此拿到的是同一套。只读，不改任何数据。
 */
import { randomUUID } from 'node:crypto';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { HttpError } from '../errors.ts';
import type { MaterialRow, ProjectRecord, ProjectStore } from '../projects/store.ts';
import { loadImageCapabilities } from '../templates/image-capabilities.ts';
import { VISUAL_LIMITS, type ScenePlan } from '../visual/model.ts';
import type { VisualStore } from '../visual/store.ts';
import { buildStudioPrompt, studioCatalog } from './service.ts';
import { approveRun, cancelRun, confirmRow, editRow, fieldStats, itemView, newRows, reopenRow, requestInput, sheetView, studioSpecOf, withRequest, type StudioRowSpec } from './sheet.ts';
import { noteTelemetry } from '../telemetry/index.ts';
import { actorOf } from '../browser-proof.ts';

export interface StudioRouteCtx {
  visualStore?: VisualStore;
  loadProject(req: FastifyRequest, projectId: string): Promise<{ project: ProjectRecord; projectStore: ProjectStore }>;
  assertProjectWrite(req: FastifyRequest, project: ProjectRecord): Promise<void>;
  now?: () => number;
}

/**
 * 调用方带来的画面方案：模型写的那份在生成时已经过了「没编造事实」检查，用户之后可能亲手改过。
 * 这里只看结构和长度——用户自己写的内容不按模型输出的规则去拦。
 */
function scenePlanOf(raw: unknown): ScenePlan {
  const invalid = (what: string): never => { throw new HttpError(400, 'invalid_studio', `画面方案的${what}不对`); };
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return invalid('格式');
  const r = raw as Record<string, unknown>;
  const text = (value: unknown, max: number, what: string): string => {
    if (typeof value !== 'string') return invalid(what);
    const cleaned = value.replace(/\s+/g, ' ').trim();
    return [...cleaned].length > max * 2 ? invalid(`${what}长度`) : cleaned;
  };
  if (!Array.isArray(r.coreElements) || r.coreElements.length > VISUAL_LIMITS.coreElements * 2) return invalid('核心元素');
  return {
    mainVisual: text(r.mainVisual, VISUAL_LIMITS.mainVisual, '主视觉'),
    coreElements: r.coreElements.map((item) => text(item, VISUAL_LIMITS.element, '核心元素')).filter(Boolean),
    primaryColor: text(r.primaryColor, VISUAL_LIMITS.color, '主色'),
    secondaryColor: text(r.secondaryColor, VISUAL_LIMITS.color, '辅色'),
    titleDirection: text(r.titleDirection, VISUAL_LIMITS.titleDirection, '标题设计方向'),
    mood: text(r.mood, VISUAL_LIMITS.mood, '整体氛围'),
    styleSummary: text(r.styleSummary, VISUAL_LIMITS.styleSummary, '风格总结'),
  };
}

export function registerStudioRoutes(app: FastifyInstance, ctx: StudioRouteCtx): void {
  const capabilities = loadImageCapabilities();

  app.get('/api/studio/materials', async () => studioCatalog());

  app.post('/api/studio/prompt', async (req) => {
    const body = typeof req.body === 'object' && req.body !== null && !Array.isArray(req.body) ? req.body as Record<string, unknown> : {};
    let project: ProjectRecord | null = null;
    if (body.projectId !== undefined && body.projectId !== null) {
      if (typeof body.projectId !== 'string') throw new HttpError(400, 'invalid_studio', 'projectId 需要是文字');
      ({ project } = await ctx.loadProject(req, body.projectId));
    }
    const visualSpec = project && ctx.visualStore && body.useVisualSpec !== false ? (await ctx.visualStore.get(project.projectId)).spec : null;
    const scenePlan = body.scenePlan === undefined || body.scenePlan === null ? null : scenePlanOf(body.scenePlan);
    return buildStudioPrompt(body, { capabilities, facts: project, visualSpec, scenePlan });
  });

  // ── 物料任务单 ──────────────────────────────────────────────
  const now = ctx.now ?? (() => Date.now());
  const bodyOf = (req: FastifyRequest): Record<string, unknown> =>
    typeof req.body === 'object' && req.body !== null && !Array.isArray(req.body) ? req.body as Record<string, unknown> : {};

  const visualOf = async (projectId: string) => {
    const doc = ctx.visualStore ? await ctx.visualStore.get(projectId) : null;
    return { doc, summary: { specRevision: doc?.spec?.revision ?? null, hasHero: Boolean(doc?.hero) } };
  };
  const sheetOf = async (project: ProjectRecord, projectStore: ProjectStore) =>
    ({ projectId: project.projectId, ...sheetView(await projectStore.listMaterials(project.projectId), (await visualOf(project.projectId)).summary) });

  const open = async (req: FastifyRequest, write: boolean) => {
    const { id } = req.params as { id: string };
    const { project, projectStore } = await ctx.loadProject(req, id);
    if (write) await ctx.assertProjectWrite(req, project);
    return { project, projectStore };
  };
  const rowOf = async (req: FastifyRequest, projectStore: ProjectStore, projectId: string): Promise<MaterialRow> => {
    const { rowId } = req.params as { rowId: string };
    const row = (await projectStore.listMaterials(projectId)).find((r) => r.id === rowId);
    if (!row) throw new HttpError(404, 'material_not_found', '找不到该物料行');
    return row;
  };
  const freshItem = async (projectStore: ProjectStore, projectId: string, rowId: string) =>
    itemView((await projectStore.listMaterials(projectId)).find((r) => r.id === rowId)!);

  app.get('/api/projects/:id/studio/sheet', async (req) => {
    const { project, projectStore } = await open(req, false);
    return sheetOf(project, projectStore);
  });

  app.post('/api/projects/:id/studio/sheet/items', async (req, reply) => {
    const { project, projectStore } = await open(req, true);
    const existing = await projectStore.listMaterials(project.projectId);
    const rows = newRows(bodyOf(req).items, actorOf(req), project, existing.length, now());
    await projectStore.addMaterials(project.projectId, rows);
    noteTelemetry(req, { rows: rows.length, agentFieldsWritten: rows.reduce((n, row) => n + fieldStats(null, row.specs.studio as StudioRowSpec, actorOf(req)).agentFieldsWritten, 0) });
    void reply.status(201);
    return { added: rows.map(itemView), sheet: await sheetOf(project, projectStore) };
  });

  app.patch('/api/projects/:id/studio/sheet/items/:rowId', async (req) => {
    const { project, projectStore } = await open(req, true);
    const row = await rowOf(req, projectStore, project.projectId);
    const patch = editRow(row, bodyOf(req), actorOf(req), project);
    if (patch) await projectStore.patchMaterial(project.projectId, row.id, patch);
    if (patch?.specs) noteTelemetry(req, fieldStats(studioSpecOf(row)?.spec ?? null, patch.specs.studio as StudioRowSpec, actorOf(req)));
    return { changed: patch !== null, item: await freshItem(projectStore, project.projectId, row.id) };
  });

  app.post('/api/projects/:id/studio/sheet/items/:rowId/confirm', async (req) => {
    const { project, projectStore } = await open(req, true);
    const row = await rowOf(req, projectStore, project.projectId);
    const patch = confirmRow(row, actorOf(req), bodyOf(req).expectedRevision);
    if (patch) await projectStore.patchMaterial(project.projectId, row.id, patch);
    return { changed: patch !== null, item: await freshItem(projectStore, project.projectId, row.id) };
  });

  app.post('/api/projects/:id/studio/sheet/confirm', async (req) => {
    const { project, projectStore } = await open(req, true);
    if (actorOf(req) !== 'user') throw new HttpError(403, 'user_only', '确认物料清单只能由用户在界面上操作');
    let confirmed = 0;
    for (const row of await projectStore.listMaterials(project.projectId)) {
      const item = itemView(row);
      if (!item.supported || item.confirmed) continue;
      const patch = confirmRow(row, 'user');
      if (patch) { await projectStore.patchMaterial(project.projectId, row.id, patch); confirmed += 1; }
    }
    return { confirmed, sheet: await sheetOf(project, projectStore) };
  });

  app.post('/api/projects/:id/studio/sheet/items/:rowId/reopen', async (req) => {
    const { project, projectStore } = await open(req, true);
    const row = await rowOf(req, projectStore, project.projectId);
    const patch = reopenRow(row, bodyOf(req), actorOf(req));
    if (patch) await projectStore.patchMaterial(project.projectId, row.id, patch);
    return { changed: patch !== null, item: await freshItem(projectStore, project.projectId, row.id) };
  });

  app.post('/api/projects/:id/studio/sheet/items/:rowId/prompt', async (req) => {
    const { project, projectStore } = await open(req, true);
    const row = await rowOf(req, projectStore, project.projectId);
    const body = bodyOf(req);
    const actor = actorOf(req);
    const { spec, body: content, claim } = requestInput(row, actor, body.expectedRevision);
    const { doc } = await visualOf(project.projectId);
    const scenePlan = body.scenePlan === undefined || body.scenePlan === null ? null : scenePlanOf(body.scenePlan);
    const built = buildStudioPrompt({ ...content, model: body.model, ratios: body.ratios }, { capabilities, facts: project, visualSpec: doc?.spec ?? null, scenePlan });
    const model = typeof body.model === 'string' && body.model.trim() ? body.model.trim() : null;
    // 助手对同一行再来一次：把提示词原样给它（方便它接着做），但不再记一次发起，并明确告诉它别重复生成。
    if (claim !== 'repeat') {
      await projectStore.patchMaterial(project.projectId, row.id, withRequest(row, spec, {
        at: now(), by: actor, aspectRatio: built.aspectRatio, exactRatio: built.exactRatio, model, visualSpecRevision: built.visualSpecRevision,
      }, claim));
    }
    noteTelemetry(req, { claim: claim ?? 'user' });
    return { ...built, rowId: row.id, hasHero: Boolean(doc?.hero), alreadyRequested: claim === 'repeat', item: await freshItem(projectStore, project.projectId, row.id) };
  });

  app.post('/api/projects/:id/studio/sheet/runs', async (req, reply) => {
    const { project, projectStore } = await open(req, true);
    const rows = await projectStore.listMaterials(project.projectId);
    const runId = `run_${randomUUID().replaceAll('-', '').slice(0, 16)}`;
    const patches = approveRun(rows, bodyOf(req), actorOf(req), runId, now());
    for (const patch of patches) await projectStore.patchMaterial(project.projectId, patch.rowId, { specs: patch.specs });
    noteTelemetry(req, { rows: patches.length });
    void reply.status(201);
    return { runId, sheet: await sheetOf(project, projectStore) };
  });

  app.post('/api/projects/:id/studio/sheet/runs/:runId/cancel', async (req) => {
    const { project, projectStore } = await open(req, true);
    const { runId } = req.params as { runId: string };
    const patches = cancelRun(await projectStore.listMaterials(project.projectId), runId, actorOf(req));
    for (const patch of patches) await projectStore.patchMaterial(project.projectId, patch.rowId, { specs: patch.specs });
    return { cancelled: patches.length, sheet: await sheetOf(project, projectStore) };
  });
}
