/**
 * 图像工作台第一期的路由，全部挂在项目下面：/api/projects/:id/visual/*。
 *
 * - 可见性和写权限沿用项目自己的规则（loadProject / assertProjectWrite）：
 *   跨租户或不存在一律 404，租户身份只来自平台签发的凭据。
 * - 视觉规范带版本号：写入要带 expectedRevision，对不上返回 409，不覆盖别人的新编辑。
 * - 画面方案是「AI 的建议」，不是事实：模型没配置、超时、输出不合格时返回
 *   { plan: null, fallback: true, reason }，由界面退回固定模板并把原因告诉用户。
 *   这里不做 5xx——退回固定模板是设计好的路径，不是错误。
 */
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { HttpError } from '../errors.ts';
import type { ProjectRecord } from '../projects/store.ts';
import type { PlanningStore } from '../planning/store.ts';
import { upgradeDoc } from '../planning/model.ts';
import { studioLlmConfig, textLlmConfigured } from '../plans/llm.ts';
import { cleanValues, knownFactsOf, validateVisualSpecInput, VISUAL_LIMITS, type ProjectFacts, type VisualHero, type VisualSpec } from './model.ts';
import { failureReason, generateScenePlan, generateVisualSpec, type MaterialBrief } from './llm.ts';
import type { VisualStore } from './store.ts';

export interface VisualRouteCtx {
  visualStore?: VisualStore;
  /** 策划文档：行程里的课程名称和学习目标是画面方案的主要依据；没有时只读项目资料。 */
  planningStore?: PlanningStore;
  loadProject(req: FastifyRequest, projectId: string): Promise<{ project: ProjectRecord }>;
  assertProjectWrite(req: FastifyRequest, project: ProjectRecord): Promise<void>;
  /** 读一个素材并校验当前请求看得见它；不提供时不能设置项目主视觉。 */
  readAsset?(req: FastifyRequest, assetId: string): Promise<{ id: string; url: string; trashedAt?: string | null; mediaKind?: string }>;
  /** LLM 成本型端点：租户模式下按租户限流。 */
  enforceTenantRate?(req: FastifyRequest): void;
  now?: () => number;
}

const briefText = (value: unknown, max: number, what: string): string => {
  if (typeof value !== 'string') throw new HttpError(400, 'invalid_visual', `${what}需要是文字`);
  return value.replace(/\s+/g, ' ').trim().slice(0, max);
};

/** 客户端带来的物料规则：只取结构化字段，长度封顶，不接受任意对象。 */
function materialBriefOf(raw: unknown): MaterialBrief {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) throw new HttpError(400, 'invalid_visual', 'brief 需要是对象');
  const b = raw as Record<string, unknown>;
  const drawn = Array.isArray(b.drawn) ? b.drawn.slice(0, 20).map((item) => {
    const d = (typeof item === 'object' && item !== null ? item : {}) as Record<string, unknown>;
    return { label: briefText(d.label, 40, '文字标签'), value: briefText(d.value, 400, '文字内容') };
  }) : [];
  const reserved = Array.isArray(b.reserved) ? b.reserved.slice(0, 20).map((item) => briefText(item, 40, '预留区')) : [];
  return {
    materialId: briefText(b.materialId, 40, '物料 id'),
    name: briefText(b.name, 40, '物料名称'),
    ratio: briefText(b.ratio, 24, '成品比例'),
    directive: briefText(b.directive, 1200, '构图规则'),
    craft: typeof b.craft === 'string' && b.craft.trim() ? briefText(b.craft, 400, '工艺限制') : null,
    drawn: drawn.filter((d) => d.value),
    reserved: reserved.filter(Boolean),
  };
}

export function registerVisualRoutes(app: FastifyInstance, ctx: VisualRouteCtx): void {
  const now = ctx.now ?? (() => Date.now());
  const store = (): VisualStore => {
    if (!ctx.visualStore) throw new HttpError(503, 'visual_store_unavailable', '视觉规范的存储没有配置');
    return ctx.visualStore;
  };
  const bodyOf = (req: FastifyRequest): Record<string, unknown> =>
    typeof req.body === 'object' && req.body !== null && !Array.isArray(req.body) ? req.body as Record<string, unknown> : {};

  const load = async (req: FastifyRequest) => {
    const { id } = req.params as { id: string };
    const { project } = await ctx.loadProject(req, id);
    return { project, doc: await store().get(id) };
  };

  /** 项目资料 + 策划文档里行程的课程（名称和学习目标）。 */
  const factsOf = async (project: ProjectRecord): Promise<ProjectFacts> => {
    const courses: ProjectFacts['courses'] = project.courses.map((title) => ({ title, objective: null }));
    if (ctx.planningStore) {
      try {
        const stored = await ctx.planningStore.get(project.projectId);
        if (stored) {
          for (const item of upgradeDoc(stored).itinerary) {
            if (item.kind !== 'course' || !item.title.trim()) continue;
            const existing = courses.find((c) => c.title === item.title);
            if (existing) existing.objective ??= item.objective;
            else courses.push({ title: item.title, objective: item.objective });
          }
        }
      } catch (error) {
        // 策划文档读不到只影响「课程细节」，不影响生成；记一行日志，不阻断。
        console.error('[visual] planning doc unavailable:', error instanceof Error ? error.message : 'unknown');
      }
    }
    return {
      name: project.name,
      school: project.school,
      theme: project.theme,
      activityDate: project.activityDate,
      location: project.location,
      audience: project.audience,
      headcount: project.headcount,
      courses: courses.slice(0, 40),
    };
  };

  const nextSpec = (project: ProjectRecord, revision: number, source: VisualSpec['source'], fields: ReturnType<typeof validateVisualSpecInput>): VisualSpec => ({
    projectId: project.projectId,
    tenantId: project.tenantId,
    revision,
    updatedAt: now(),
    source,
    ...fields,
  });

  // ── 读 ──────────────────────────────────────────────────────
  app.get('/api/projects/:id/visual', async (req) => {
    const { doc } = await load(req);
    return { spec: doc.spec, hero: doc.hero };
  });

  // ── 视觉规范 ────────────────────────────────────────────────
  /**
   * 由文字模型根据项目资料生成一份视觉规范。已经有了就直接返回，不重复调用模型。
   * 模型侧失败时返回 fallback + reason，界面据此说明。
   */
  app.post('/api/projects/:id/visual/spec/generate', async (req) => {
    ctx.enforceTenantRate?.(req);
    const { project, doc } = await load(req);
    await ctx.assertProjectWrite(req, project);
    if (doc.spec) return { spec: doc.spec, created: false, model: null, durationMs: 0, billed: false };
    if (!textLlmConfigured(studioLlmConfig())) {
      return { spec: null, created: false, fallback: true, reason: '文字模型还没有配置', model: null, durationMs: 0, billed: false };
    }
    const facts = await factsOf(project);
    try {
      const result = await generateVisualSpec(facts, knownFactsOf(facts));
      const spec = nextSpec(project, 1, 'ai', result.value);
      if (!(await store().saveSpec(spec, 0))) {
        // 并发下另一个请求刚写了一份：返回库里那一份，不覆盖。
        const fresh = await store().get(project.projectId);
        return { spec: fresh.spec, created: false, model: null, durationMs: 0, billed: false };
      }
      return { spec, created: true, model: result.model, durationMs: result.durationMs, billed: false };
    } catch (error) {
      return { spec: null, created: false, fallback: true, reason: failureReason(error), model: null, durationMs: 0, billed: false };
    }
  });

  /** 用户改视觉规范：整份提交，带 expectedRevision；版本对不上返回 409。 */
  app.put('/api/projects/:id/visual/spec', async (req) => {
    const { project, doc } = await load(req);
    await ctx.assertProjectWrite(req, project);
    const b = bodyOf(req);
    const expected = b.expectedRevision;
    if (typeof expected !== 'number' || !Number.isInteger(expected) || expected < 0) {
      throw new HttpError(400, 'invalid_visual', 'expectedRevision 需要是整数');
    }
    const current = doc.spec?.revision ?? 0;
    if (expected !== current) throw new HttpError(409, 'revision_conflict', '视觉规范已经被改过，请刷新后重试');
    const fields = validateVisualSpecInput(b);
    const spec = nextSpec(project, current + 1, 'user', fields);
    if (!(await store().saveSpec(spec, current))) throw new HttpError(409, 'revision_conflict', '视觉规范已经被改过，请刷新后重试');
    return { spec };
  });

  // ── 画面方案 ────────────────────────────────────────────────
  /**
   * 这一张图的画面方案 = 项目视觉规范 + 这种物料的规则。
   * 第一次在项目里生成物料时还没有视觉规范：先让文字模型生成一份并存下来（revision 1），
   * 之后同项目的所有物料都引用它。
   */
  app.post('/api/projects/:id/visual/scene-plan', async (req) => {
    ctx.enforceTenantRate?.(req);
    const { project, doc } = await load(req);
    const b = bodyOf(req);
    const brief = materialBriefOf(b.brief);
    const values = cleanValues(b.values);
    const facts = await factsOf(project);
    const known = knownFactsOf(facts, values);

    const base = { spec: doc.spec, specCreated: false, billed: false };
    if (!textLlmConfigured(studioLlmConfig())) {
      return { ...base, plan: null, fallback: true, reason: '文字模型还没有配置，画面按固定模板生成', model: null, durationMs: 0 };
    }

    let spec = doc.spec;
    let specCreated = false;
    let model: string | null = null;
    let durationMs = 0;
    try {
      if (!spec) {
        const generated = await generateVisualSpec(facts, knownFactsOf(facts));
        spec = nextSpec(project, 1, 'ai', generated.value);
        if (await store().saveSpec(spec, 0)) specCreated = true;
        else spec = (await store().get(project.projectId)).spec;
        if (!spec) throw new HttpError(409, 'revision_conflict', '视觉规范刚被其他请求改过，请重试');
        model = generated.model;
        durationMs = generated.durationMs;
      }
      const plan = await generateScenePlan({
        facts,
        spec,
        brief,
        values,
        style: typeof b.style === 'string' && b.style.trim() ? briefText(b.style, VISUAL_LIMITS.brief, '风格') : null,
        activityType: typeof b.activityType === 'string' && b.activityType.trim() ? briefText(b.activityType, 40, '活动类型') : null,
        extra: typeof b.extra === 'string' && b.extra.trim() ? briefText(b.extra, 400, '补充要求') : null,
        known,
      });
      return { plan: plan.value, spec, specCreated, fallback: false, model: plan.model, durationMs: durationMs + plan.durationMs, billed: false };
    } catch (error) {
      // 规范已经存下来的就如实带回去（界面上要显示），只是这次没有画面方案。
      return { plan: null, spec, specCreated, fallback: true, reason: failureReason(error), model, durationMs, billed: false };
    }
  });

  // ── 项目主视觉 ──────────────────────────────────────────────
  /** 把一张已登记进素材中心的图设为项目主视觉；之后生成其他物料时作为参考图。 */
  app.put('/api/projects/:id/visual/hero', async (req) => {
    if (!ctx.readAsset) throw new HttpError(503, 'asset_store_unavailable', '素材存储没有配置，暂时不能设置项目主视觉');
    const { project, doc } = await load(req);
    await ctx.assertProjectWrite(req, project);
    const assetId = typeof bodyOf(req).assetId === 'string' ? (bodyOf(req).assetId as string).trim() : '';
    if (!/^a_[0-9a-f-]+$/.test(assetId)) throw new HttpError(400, 'invalid_field', 'assetId 必须是素材中心返回的 a_ 开头 id');
    const asset = await ctx.readAsset(req, assetId);
    if (asset.trashedAt) throw new HttpError(409, 'asset_trashed', '该素材在回收站中，请先恢复再设为主视觉');
    if (asset.mediaKind && asset.mediaKind !== 'image') throw new HttpError(409, 'asset_not_image', '项目主视觉需要是一张图片');
    const hero: VisualHero = { assetId, url: asset.url, specRevision: doc.spec?.revision ?? 0, setAt: now() };
    await store().saveHero(project.projectId, project.tenantId, hero);
    return { hero };
  });

  app.delete('/api/projects/:id/visual/hero', async (req) => {
    const { project } = await load(req);
    await ctx.assertProjectWrite(req, project);
    await store().saveHero(project.projectId, project.tenantId, null);
    return { ok: true };
  });
}
