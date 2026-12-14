/**
 * 图像工作台物料层的路由。
 *
 *   GET  /api/studio/materials  物料目录（规格、字段、预留区、风格选项）
 *   POST /api/studio/prompt     按物料 + 填写内容拼出生图提示词
 *
 * 提示词可以不带项目（纯规格）；带 projectId 时走项目自己的可见性规则（跨租户或不存在一律 404），
 * 并用上这个项目的资料和视觉规范——Agent 和界面因此拿到的是同一套。只读，不改任何数据。
 */
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { HttpError } from '../errors.ts';
import type { ProjectRecord } from '../projects/store.ts';
import { loadImageCapabilities } from '../templates/image-capabilities.ts';
import { VISUAL_LIMITS, type ScenePlan } from '../visual/model.ts';
import type { VisualStore } from '../visual/store.ts';
import { buildStudioPrompt, studioCatalog } from './service.ts';

export interface StudioRouteCtx {
  visualStore?: VisualStore;
  loadProject(req: FastifyRequest, projectId: string): Promise<{ project: ProjectRecord }>;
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
}
