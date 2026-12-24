/**
 * Template-center routes (docs/backend-entries-plan.md T1).
 *
 * P3 change (2026-12-02): a template is still a generation recipe, but fill no
 * longer creates a backend task. `POST /api/templates/:id/fill` expands the
 * recipe + filled copy into a complete prompt package (material spec text,
 * negative words, aspect-ratio suggestion) that the Agent hands to
 * dsh-image-gen. All image generation is owned by that plugin.
 *
 * Endpoints:
 *   GET    /api/templates             list (material/theme/origin filters)
 *   GET    /api/templates/:id         detail
 *   POST   /api/templates             create a user template ("save as template")
 *   POST   /api/templates/:id/fill    fill copy slots → prompt package (no task)
 *   DELETE /api/templates/:id         delete a user template (seeds are 403)
 *
 * Ownership mirrors projects: `ctx.scopeToUser` decides visibility. /api/templates
 * is not in app.ts's PROTECTED_RE, so reads treat "auth required + no session"
 * as anonymous scope; writes and fill require a session exactly like projects.
 *
 * v1 single-material invariant: fill never accepts a materialId — the recipe's
 * material wins; multi-material payloads are rejected with 422.
 */
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { config } from '../config.ts';
import { HttpError } from '../errors.ts';
import {
  buildPromptPackage,
  rejectMultiMaterial,
  validateFillInput,
  validateTemplateCreate,
  resolveSlotValues,
  type TemplateOrigin,
} from './model.ts';
import { visibleTo, type TemplateStore } from './store.ts';
import type { WorkspaceStore } from '../workspaces/store.ts';
import { anonKeyOf } from '../anon.ts';

export interface TemplateRouteCtx {
  /** Absent in legacy harnesses — answer 503 template_store_unavailable like project does. */
  templateStore?: TemplateStore;
  /** Optional workspace membership lookup for team-template visibility (P16). */
  workspaceStore?: WorkspaceStore;
  /** userId scoping helper: undefined = no scoping (dev), null = anonymous scoped, string = user. */
  scopeToUser: (req: FastifyRequest) => string | null | undefined;
  /** 已验签的 tenantId；null = 非租户请求。 */
  tenantIdOf: (req: FastifyRequest) => string | null;
}

export function registerTemplateRoutes(app: FastifyInstance, ctx: TemplateRouteCtx): void {
  const requireStore = (): TemplateStore => {
    if (!ctx.templateStore) {
      throw new HttpError(503, 'template_store_unavailable', '模板存储未配置——请检查服务端存储初始化');
    }
    return ctx.templateStore;
  };

  /**
   * Read visibility. `scopeToUser` is undefined both in dev (auth off) and for
   * anonymous requests when auth is on, so disambiguate with the auth flag:
   * under enforcement anonymous means "seeds + anonymous templates", never
   * "everything".
   */
  const viewerOf = (req: FastifyRequest): string | null | undefined => {
    // 租户请求的可见性由 tenantId 决定，legacy userId 规则不参与。
    if (ctx.tenantIdOf(req)) return null;
    const scoped = ctx.scopeToUser(req);
    if (scoped !== undefined) return scoped;
    return config.auth.required ? null : undefined;
  };

  /** Writes/fill are session-gated whenever the server enforces auth (like projects). */
  const writerOf = (req: FastifyRequest): string | null => {
    if (config.auth.required && !req.user && !ctx.tenantIdOf(req)) {
      throw new HttpError(401, 'auth_required', '请先登录');
    }
    return req.user?.id ?? null;
  };

  const workspaceIdsOf = async (req: FastifyRequest): Promise<string[]> => {
    if (!ctx.workspaceStore || !req.user) return [];
    const memberships = await ctx.workspaceStore.listActiveForUser(req.user.id);
    return memberships.map((m) => m.workspace.id);
  };

  const loadVisible = async (req: FastifyRequest, id: string) => {
    const store = requireStore();
    const template = await store.get(id);
    const tenantId = ctx.tenantIdOf(req);
    if (!template || !visibleTo(template, viewerOf(req), await workspaceIdsOf(req), tenantId)) {
      throw new HttpError(404, 'template_not_found', `找不到模板 ${id}`);
    }
    return { store, template };
  };

  // ---------------------------------------------------------------- list

  app.get('/api/templates', async (req) => {
    const store = requireStore();
    const q = (req.query ?? {}) as Record<string, unknown>;
    const pick = (value: unknown): string | undefined =>
      typeof value === 'string' && value.trim() ? value.trim() : undefined;

    const material = pick(q.material) ?? pick(q.materialId);
    const theme = pick(q.theme);
    const originRaw = pick(q.origin);
    if (originRaw && originRaw !== 'seed' && originRaw !== 'user') {
      throw new HttpError(400, 'invalid_origin', "origin 只能是 'seed' 或 'user'");
    }
    const origin = originRaw as TemplateOrigin | undefined;

    const limit = Number(q.limit ?? 50);
    const offset = Number(q.offset ?? 0);
    const { templates, total } = await store.list({
      ...(material ? { material } : {}),
      ...(theme ? { theme } : {}),
      ...(origin ? { origin } : {}),
      viewerUserId: viewerOf(req),
      workspaceIds: await workspaceIdsOf(req),
      tenantId: ctx.tenantIdOf(req),
      limit: Number.isFinite(limit) ? limit : 50,
      offset: Number.isFinite(offset) ? offset : 0,
    });
    return { templates, total };
  });

  // ---------------------------------------------------------------- detail

  app.get('/api/templates/:id', async (req) => {
    const { id } = req.params as { id: string };
    const { template } = await loadVisible(req, id);
    return { template };
  });

  // ---------------------------------------------------------------- create

  app.post('/api/templates', async (req, reply) => {
    const store = requireStore();
    const userId = writerOf(req);
    const tenantId = ctx.tenantIdOf(req);
    const record = validateTemplateCreate(req.body, userId, {
      anonKey: userId || tenantId ? null : anonKeyOf(req),
      tenantId,
    });
    await store.put(record);
    void reply.status(201);
    return { template: record };
  });

  // ---------------------------------------------------------------- fill

  app.post('/api/templates/:id/fill', async (req, reply) => {
    const { id } = req.params as { id: string };
    writerOf(req);
    const { template } = await loadVisible(req, id);

    // Explicit guard with a dedicated error code: a body that expresses several
    // materials is rejected rather than silently collapsed onto this one.
    if (typeof req.body === 'object' && req.body !== null) {
      rejectMultiMaterial(req.body as Record<string, unknown>, '填充模板');
    }

    const input = validateFillInput(req.body, template);
    const resolved = resolveSlotValues(template, input.values);
    const promptPackage = buildPromptPackage(template, resolved, input.supplement);

    // No task, no billing: the caller now owns the prompt and passes it to
    // dsh-image-gen. 200 (not 202) because nothing was queued.
    void reply.status(200);
    return {
      promptPackage,
      guidance: '把 promptPackage.imageGenArgs 传给 dsh-image-gen 的 generate_image 工具；negativePrompt 可并入 prompt 或作为负向提示词。',
    };
  });

  // ---------------------------------------------------------------- delete

  app.delete('/api/templates/:id', async (req, reply) => {
    const { id } = req.params as { id: string };
    writerOf(req);
    const { store, template } = await loadVisible(req, id);
    if (template.origin === 'seed') {
      throw new HttpError(403, 'seed_template_readonly', '种子模板为只读模板，不能删除——可以复制后保存为自己的模板');
    }
    await store.delete(id);
    void reply.status(204).send();
  });
}
