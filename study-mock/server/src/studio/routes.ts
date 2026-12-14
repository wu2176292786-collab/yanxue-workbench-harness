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
import { normalizeScenePlan } from '../visual/model.ts';
import type { VisualStore } from '../visual/store.ts';
import { buildStudioPrompt, studioCatalog } from './service.ts';

export interface StudioRouteCtx {
  visualStore?: VisualStore;
  loadProject(req: FastifyRequest, projectId: string): Promise<{ project: ProjectRecord }>;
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
    // 画面方案由调用方带来（界面刚构思出来的那一份）：按和模型输出同一套规则再校验一遍，不合格就拒绝。
    const known = [
      project?.name, project?.school, project?.theme, project?.activityDate, project?.location, project?.audience, ...(project?.courses ?? []),
      ...(typeof body.values === 'object' && body.values !== null ? Object.values(body.values) : []),
    ].filter((v): v is string => typeof v === 'string' && v.trim() !== '').join(' ');
    const scenePlan = body.scenePlan === undefined || body.scenePlan === null ? null : normalizeScenePlan(body.scenePlan, known);
    return buildStudioPrompt(body, { capabilities, facts: project, visualSpec, scenePlan });
  });
}
