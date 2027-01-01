import type {} from './request-identity.ts';
/**
 * Fastify application for the 研学 data backend.
 *
 * P3 change (2026-12-02): the self-built generation pipeline was retired.
 * Image generation now belongs to the dsh-image-gen plugin, so this server
 * keeps only the data domains the front-end pages use:
 *
 *   auth · materials catalog · projects + material checklists · templates
 *   (CRUD + prompt-package fill) · assets · plan parsing · file serving.
 *
 * Removed with the pipeline: /api/generate, /api/edits, /api/upscale,
 * /api/composite, /api/compose, /api/suites, /api/tasks/*, /api/library,
 * /api/prompt-preview, /api/router/preview, /api/enhance, /api/extract-textspec,
 * project produce/reproduce, and the legacy agent/workflow control plane.
 */
import Fastify, { type FastifyInstance, type FastifyRequest } from 'fastify';
import { createHash } from 'node:crypto';
import { createReadStream, existsSync, mkdirSync, statSync, writeFileSync } from 'node:fs';
import { extname, join, normalize } from 'node:path';
import { config, DATA_DIR, FILES_DIR, TEMPLATE_REFS_DIR, cosConfigured } from './config.ts';
import { negotiateImageFile } from './image-opt.ts';
import { HttpError } from './errors.ts';
import { UnverifiedRoute } from './planning/transport.ts';
import { CourseInfeasible } from './planning/course-checks.ts';
import { CourseConfirmationRequired } from './planning/course-fields.ts';
import { MATERIALS, generationPixelsFor, printPixelsFor } from './materials.ts';
import type { StorageDriver, CosStorageDriver } from './storage/index.ts';
import type { AuthStore, AuthUser } from './auth/store.ts';
import {
  AuthError,
  issueVerificationCode,
  loginWithCode,
  resolveSession,
  logout,
  isValidPhone,
} from './auth/service.ts';
import { loginWithWechat, wechatConfigured } from './auth/wechat.ts';
import type { SmsSender } from './auth/sms.ts';
import { parseMultipart } from './multipart.ts';
import {
  ProjectError,
  validateProjectCreate,
  validateProjectPatch,
  validateMaterialRows,
  materialRowsFromInput,
  aggregateMaterials,
  countMaterials,
  materialViewOf,
  buildProjectCopy,
} from './projects/index.ts';
import type { ProjectStore } from './projects/store.ts';
import { extractDocxText, DocxError } from './extract/docx.ts';
import { extractPdfText } from './extract/pdf.ts';
import { parsePlanText, suggestMaterials, fallbackSuggest, textLlmConfigured, TextLlmError } from './plans/parse.ts';
import { buildWorkspaceOverview } from './workspace/overview.ts';
import { registerTemplateRoutes } from './templates/routes.ts';
import { channelAspects, loadImageCapabilities } from './templates/image-capabilities.ts';
import { registerTemplateRefRoutes } from './templates/refs.ts';
import type { TemplateStore } from './templates/store.ts';
import { printContext, staleProof } from './studio/print-proof.ts';
import { assetFileUrl, registerAssetRoutes, savePressPdfAsset, savePrintAsset } from './assets/routes.ts';
import type { AssetStore } from './assets/store.ts';
import { registerWorkspaceRoutes } from './workspaces/routes.ts';
import { actorOf, rememberBody, registerDeckProof } from './browser-proof.ts';
import { registerPlanningRoutes } from './planning/routes.ts';
import { mapClientFromEnv, type MapClient } from './planning/map-client.ts';
import type { PlanningStore } from './planning/store.ts';
import type { ContextStore } from './context/store.ts';
import { registerVisualRoutes } from './visual/routes.ts';
import { registerDeskRoutes } from './studio/desk/routes.ts';
import { registerStudioRoutes } from './studio/routes.ts';
import { pendingJobs,visualMatches } from './studio/background.ts';
import { backgroundOf, studioSpecOf, itemView, withOutputCheck } from './studio/sheet.ts';
import { MATERIAL_BY_ID as STUDIO_MATERIAL_BY_ID } from './studio/materials.ts';
import { registerTelemetry, type TelemetrySink } from './telemetry/index.ts';
import type { VisualStore } from './visual/store.ts';
import { registerContextRoutes } from './context/routes.ts';
import { learningConfig } from './learning/model.ts';
import type { LlmFn } from './learning/review.ts';
import { ADMIN_PATH, verifyAdmin } from './learning/admin-routes.ts';
import { registerLearningRoutes } from './learning/routes.ts';
import { callTextLlm, studioLlmConfig, type TextLlmConfig } from './plans/llm.ts';
import { contextHubBridge } from './context/planning-link.ts';
import type { WorkspaceStore } from './workspaces/store.ts';
import { ensurePersonalWorkspace } from './workspaces/service.ts';
import { can, type WorkspaceRole } from './workspaces/model.ts';
import { anonKeyOf } from './anon.ts';
import { BidHttpError } from './bid/errors.ts';
import { registerBidRoutes } from './bid/routes.ts';
import type { BidStore } from './bid/store.ts';
import type { BidTaskExecutor } from './bid/tasks/types.ts';
import type { TaskStore } from './bid/tasks/task-store.ts';
import type { BidLlm } from './bid/analysis/llm.ts';
import type { AuditStore } from './bid/audit.ts';
import {
  bearerTokenOf,
  hasScope,
  looksLikeJwt,
  verifyTenantToken,
  TenantRateLimiter,
  type TenantClaims,
} from './tenant/auth.ts';

// Re-exported for callers/tests that imported HttpError from the app module.
export { HttpError };

/**
 * 无需租户凭据的公开面（契约 §6.6）：
 * 健康检查、物料目录、生图能力表、认证端点、公共种子文件。
 */
export function tenantPublicPath(url: string): boolean {
  const path = (url.split('?')[0] ?? '').replace(/\/+$/, '') || '/';
  if (path === '/api/health' || path === '/api/materials' || path === '/api/image-capabilities') return true;
  if (path === '/api/auth' || path.startsWith('/api/auth/')) return true;
  if (path === '/api/files/public' || path.startsWith('/api/files/public/')) return true;
  return false;
}

export interface AppDeps {
  storage: StorageDriver;
  authStore: AuthStore;
  smsSender: SmsSender;
  drivers: { storage: string; authStore: string };
  /** Project-layer bookkeeping; when absent, project/plan endpoints answer 503. */
  projectStore?: ProjectStore;
  /** Template-center bookkeeping; when absent, /api/templates answers 503. */
  templateStore?: TemplateStore;
  /** Asset-center bookkeeping; when absent, /api/assets answers 503. */
  assetStore?: AssetStore;
  /** Workspace/membership bookkeeping; when absent, team routes answer 503. */
  workspaceStore?: WorkspaceStore;
  /** Study Planning Studio documents; routes return 503 when absent. */
  planningStore?: PlanningStore;
  /** 独立推进策划草稿时钟，凭据和浏览器签名仍按实际时间验证。 */
  planningNow?: () => number;
  /** 地图查询（路线/车程）；默认从进程环境装配，测试可注入 mock。 */
  mapClient?: MapClient;
  /** 企业业务上下文中心（供应商库、参考库、企业档案）；不提供时 /api/context/* 返回 503。 */
  contextStore?: ContextStore;
  /** 参考库原文目录；默认 DATA_DIR/context-files（不在 /api/files 公开目录下）。 */
  contextFilesDir?: string;
  /** 项目视觉规范与项目主视觉；不提供时 /api/projects/:id/visual/* 返回 503。 */
  visualStore?: VisualStore;
  /** 使用埋点（只记元数据）；不提供时不记录。 */
  telemetry?: TelemetrySink;
  /** 学习引擎的复盘模型；不传时用平台密钥（YX_LEARNING_LLM_* → STUDIO_LLM_* → ENHANCE_*），都没配为 null。 */
  learningLlm?: LlmFn | null;
  /** 是否在本进程跑后台复盘循环；默认非测试环境且 YX_LEARNING_WORKER 不是 off。 */
  learningWorker?: boolean;
  /** 学习引擎的时钟（测试注入）。 */
  learningNow?: () => number;
  /** 研学标书域：项目/文件/解析结果、任务记录与执行器；都提供时才注册 /api/bid/*。 */
  bidStore?: BidStore;
  bidTaskStore?: TaskStore;
  bidTaskExecutor?: BidTaskExecutor;
  bidLlm?: BidLlm;
  bidAuditStore?: AuditStore;
}

/** 复盘模型：复用图像工作台的平台文字模型，可用 YX_LEARNING_LLM_* 单独指定（计划 §6）。不经租户虚拟密钥。 */
function learningLlmConfig(): TextLlmConfig {
  const base = studioLlmConfig();
  return {
    apiKey: process.env.YX_LEARNING_LLM_API_KEY?.trim() || base.apiKey,
    baseUrl: process.env.YX_LEARNING_LLM_BASE_URL?.trim() || base.baseUrl,
    model: process.env.YX_LEARNING_LLM_MODEL?.trim() || base.model,
  };
}

const CONTENT_TYPES: Record<string, string> = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.pdf': 'application/pdf',
  '.html': 'text/html; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.json': 'application/json; charset=utf-8',
};

const phoneSchema = {
  type: 'object',
  required: ['phone'],
  properties: {
    phone: { type: 'string' },
  },
  additionalProperties: true,
} as const;

const loginSchema = {
  type: 'object',
  required: ['phone', 'code'],
  properties: {
    phone: { type: 'string' },
    code: { type: 'string' },
    name: { type: 'string', maxLength: 100 },
    org: { type: 'string', maxLength: 200 },
  },
  additionalProperties: true,
} as const;

/**
 * Session token from either channel:
 *  - `Authorization: Bearer <token>` — every API call from the client;
 *  - same-site cookie `study_token` — only for <img>/<a> file requests, which
 *    the browser cannot attach an Authorization header to. The harness proxy
 *    forwards the cookie verbatim (see plugins/study-material-design/src/index.ts).
 * The cookie is set by the team page after login and cleared on logout.
 */
function sessionTokenOf(req: FastifyRequest): string | null {
  const header = req.headers.authorization;
  if (typeof header === 'string' && header.startsWith('Bearer ')) return header.slice(7).trim() || null;
  const raw = req.headers.cookie;
  if (typeof raw !== 'string' || !raw) return null;
  for (const part of raw.split(';')) {
    const eq = part.indexOf('=');
    if (eq < 0) continue;
    if (part.slice(0, eq).trim() !== 'study_token') continue;
    const value = part.slice(eq + 1).trim();
    if (!value) return null;
    try {
      return decodeURIComponent(value);
    } catch {
      return value;
    }
  }
  return null;
}

export function buildApp(deps: AppDeps): FastifyInstance {
  const { storage, authStore, smsSender, drivers } = deps;

  const app = Fastify({
    logger: false,
    bodyLimit: 512 * 1024,
  });

  // The legacy contract treats a JSON POST without a body as {} (e.g. cancel
  // carries no payload). Parse empty bodies accordingly.
  app.addContentTypeParser('application/json', { parseAs: 'string' }, (req, body, done) => {
    rememberBody(req, body);
    const text = typeof body === 'string' ? body : body.toString('utf8');
    if (!text.trim()) {
      done(null, {});
      return;
    }
    try {
      done(null, JSON.parse(text));
    } catch {
      const err = new Error('request body is not valid JSON') as Error & { statusCode: number; code: string };
      err.statusCode = 400;
      err.code = 'FST_ERR_CTP_INVALID_JSON';
      done(err);
    }
  });

  // Multipart bodies (logo/reference upload, plan-parse document) arrive as a
  // raw buffer; the routes parse them with the minimal parser in multipart.ts.
  app.addContentTypeParser('multipart/form-data', { parseAs: 'buffer' }, (req, body, done) => {
    rememberBody(req, body);
    done(null, body);
  });

  // ---- error shape: every failure answers { error, message } ---------------
  app.setErrorHandler((err, req, reply) => {
    if (err instanceof BidHttpError) {
      void reply.status(err.status).send({ error: err.code, message: err.message, ...err.payload });
      return;
    }
    if (err instanceof HttpError || err instanceof AuthError || err instanceof ProjectError) {
      void reply.status(err.status).send({ error: err.code, message: err.message,
        ...(err instanceof UnverifiedRoute ? { candidate: err.candidate } : {}),
        ...(err instanceof CourseInfeasible ? { courseChecks: err.courseChecks } : {}),
        ...(err instanceof CourseConfirmationRequired ? { restricted: err.restricted } : {}),
      });
      return;
    }
    const fastifyErr = err as { statusCode?: number; code?: string; message?: string };
    // Request-body limit is a size contract, not a content-type error: keep 413 first
    // (including oversized uploads, which must stay 413 bid_file_too_large).
    if (fastifyErr.statusCode === 413 || fastifyErr.code === 'FST_ERR_CTP_BODY_TOO_LARGE') {
      if ((req.url ?? '').startsWith('/api/bid/')) {
        void reply.status(413).send({ error: 'bid_file_too_large', message: '文件超过大小上限' });
        return;
      }
      void reply.status(413).send({ error: 'body_too_large', message: 'request body exceeds 512KB' });
      return;
    }
    // Upload endpoint: content-type parser failures other than body-size limits
    // are a non-multipart request → 400 invalid_multipart.
    const pathname = (req.url ?? '').split('?')[0] ?? '';
    if (req.method === 'POST' && /^\/api\/bid\/projects\/[^/]+\/files$/.test(pathname)
      && typeof fastifyErr.code === 'string' && fastifyErr.code.startsWith('FST_ERR_CTP_')) {
      void reply.status(400).send({ error: 'invalid_multipart', message: '上传请求必须为 multipart/form-data' });
      return;
    }
    if (fastifyErr.code === 'FST_ERR_CTP_EMPTY_JSON_BODY') {
      void reply.status(400).send({ error: 'invalid_json', message: 'request body is empty' });
      return;
    }
    if (fastifyErr.statusCode === 400 && fastifyErr.code === 'FST_ERR_CTP_INVALID_JSON') {
      void reply.status(400).send({ error: 'invalid_json', message: 'request body is not valid JSON' });
      return;
    }
    if (typeof fastifyErr.code === 'string' && fastifyErr.code.startsWith('FST_ERR_CTP_') && (req.url ?? '').startsWith('/api/bid/')) {
      void reply.status(415).send({ error: 'bid_file_invalid', message: '不支持的请求 Content-Type' });
      return;
    }
    if (fastifyErr.statusCode === 400 && typeof fastifyErr.code === 'string' && fastifyErr.code.startsWith('FST_ERR_VALIDATION')) {
      void reply.status(400).send({ error: 'invalid_body', message: fastifyErr.message ?? 'request validation failed' });
      return;
    }
    console.error('[server] unhandled error:', err);
    // Bid API never echoes raw upstream/storage exception text to clients.
    if ((req.url ?? '').startsWith('/api/bid/')) {
      void reply.status(500).send({ error: 'internal_error', message: '服务暂时不可用，请稍后重试' });
      return;
    }
    void reply.status(500).send({ error: 'internal_error', message: fastifyErr.message ?? 'internal error' });
  });

  app.setNotFoundHandler((_req, reply) => {
    void reply.status(404).send({ error: 'not_found', message: 'no such route' });
  });

  // ---- CORS: off unless configured ------------------------------------------
  const corsOrigin = config.corsOrigin;
  if (corsOrigin) {
    const originValue = corsOrigin === true ? '*' : String(corsOrigin);
    app.addHook('onRequest', async (req, reply) => {
      void reply.header('access-control-allow-origin', originValue);
      void reply.header('access-control-allow-methods', 'GET, POST, PATCH, DELETE, OPTIONS');
      void reply.header('access-control-allow-headers', 'content-type, authorization');
      if (req.method === 'OPTIONS') {
        void reply.status(204).send();
      }
    });
  }

  // ---- no-store on API responses ---------------------------------------------
  app.addHook('onSend', async (_req, reply) => {
    if (!reply.getHeader('cache-control')) {
      void reply.header('cache-control', 'no-store');
    }
  });

  // ---- auth hook: resolve bearer token, enforce when required -----------------
  // Generation/task endpoints are gone; the remaining protected surfaces are
  // project + plan writes. Templates and assets gate themselves.
  const PROTECTED_RE = /^\/api\/(projects|plans)(\/|$)/;
  app.decorateRequest('user', null);
  app.decorateRequest('sessionToken', null);
  app.decorateRequest('tenant', null);
  const tenantMode = config.tenantAuth.mode;
  const tenantLimiter = new TenantRateLimiter(config.tenantAuth.rateLimitRpm);

  app.addHook('preHandler', async (req) => {
    // 精确匹配独立内网控制入口，绝不将其纳入公共路径。
    if (req.routeOptions.url === ADMIN_PATH) return verifyAdmin(req);
    // ---- 租户凭据（契约 3 §4.1）------------------------------------------
    // 只认 Authorization: Bearer <jwt>。legacy 会话 token 是 32 字节十六进制，
    // 与三段式 JWT 形状可区分，因此 optional 模式可以把两者并存。
    const authHeader = req.headers.authorization;
    const bearer = bearerTokenOf(authHeader);
    let tenant: TenantClaims | null = null;
    if (tenantMode !== 'off' && bearer.ok && bearer.token && looksLikeJwt(bearer.token)) {
      const verified = verifyTenantToken(bearer.token, config.tenantAuth);
      if (!verified.ok) {
        const status = verified.error === 'tenant_auth_not_configured' ? 503 : 401;
        throw new HttpError(status, verified.error, verified.message);
      }
      const needed = req.method === 'GET' || req.method === 'HEAD' ? 'study:read' : 'study:write';
      if (!hasScope(verified.claims, needed)) {
        throw new HttpError(403, 'tenant_scope_forbidden', '租户凭据的权限范围不足');
      }
      tenant = verified.claims;
    }
    req.tenant = tenant;

    // ---- legacy 会话（单机版 / 小程序路径）---------------------------------
    // 租户 JWT 不是 legacy 会话；resolveSession 查不到就保持匿名。
    const token = sessionTokenOf(req);
    req.sessionToken = token;
    req.user = token ? await resolveSession(authStore, token) : null;

    if (tenantMode === 'required' && req.method !== 'OPTIONS' && !tenantPublicPath(req.url)) {
      if (authHeader === undefined) {
        throw new HttpError(401, 'tenant_auth_required', '缺少租户凭据，请重新进入工作台');
      }
      // 结构非法、重复头、legacy 会话 token、非 JWT Bearer 一律按无效凭据处理，
      // 不能回落到 legacy 会话（契约 §9 required 行）。
      if (!bearer.ok || !tenant) {
        throw new HttpError(401, 'tenant_credential_invalid', '租户凭据无效或不是 Spawner 签发的凭据');
      }
    }

    // legacy 门只在没有租户凭据时生效；租户 JWT 已由上面的规则独立鉴权。
    if (config.auth.required && PROTECTED_RE.test(req.url) && !req.user && !tenant) {
      throw new AuthError(401, 'auth_required', '请先登录');
    }
  });

  /** 当前请求的 tenantId；null = 非租户模式/未携带凭据。 */
  const tenantIdOf = (req: FastifyRequest): string | null => req.tenant?.sub ?? null;

  /** LLM 成本型端点：租户模式下按租户限流（契约 §6.4 第 20/30 行）。 */
  const enforceTenantRate = (req: FastifyRequest): void => {
    const tenantId = tenantIdOf(req);
    if (!tenantId) return;
    if (!tenantLimiter.take(tenantId)) {
      throw new HttpError(429, 'tenant_rate_limited', '请求过于频繁，请稍后再试');
    }
  };

  const scopeToUser = (req: FastifyRequest): string | null | undefined =>
    config.auth.required ? req.user?.id : undefined;

  /** Active workspace ids for the caller; [] when anonymous or workspace store absent. */
  const workspaceIdsOf = async (req: FastifyRequest): Promise<string[]> => {
    if (!deps.workspaceStore || !req.user) return [];
    const memberships = await deps.workspaceStore.listActiveForUser(req.user.id);
    return memberships.map((m) => m.workspace.id);
  };

  const roleInWorkspace = async (req: FastifyRequest, workspaceId: string): Promise<WorkspaceRole | null> => {
    if (!deps.workspaceStore || !req.user) return null;
    const member = await deps.workspaceStore.getMember(workspaceId, req.user.id);
    return member?.status === 'active' ? member.role : null;
  };

  /**
   * First login: create the personal space and move legacy/anonymous rows into
   * it. Failure is logged but must not block authentication.
   */
  const bootstrapWorkspace = async (user: AuthUser, anonKey: string | null) => {
    if (!deps.workspaceStore) return null;
    try {
      return await ensurePersonalWorkspace(
        {
          workspaceStore: deps.workspaceStore,
          projectStore: deps.projectStore,
          assetStore: deps.assetStore,
          templateStore: deps.templateStore,
        },
        user,
        { anonKey },
      );
    } catch (err) {
      console.error('[workspace] personal workspace bootstrap failed:', err);
      return null;
    }
  };

  // =========================================================================
  // routes
  // =========================================================================

  app.get('/api/health', async () => ({
    ok: true,
    service: 'yanxue-data-server',
    version: '0.3.0',
    pipeline: 'external:dsh-image-gen',
    drivers: {
      storage: drivers.storage,
      authStore: drivers.authStore,
    },
    auth: { required: config.auth.required, devMode: config.auth.devMode, wechat: wechatConfigured() || config.wechat.devMode },
    // 只暴露模式与 keyId；绝不返回密钥（契约 §6.1 第 1 行）。
    tenantAuth: {
      mode: config.tenantAuth.mode,
      keyId: config.tenantAuth.keyId,
      issuer: config.tenantAuth.issuer,
      audience: config.tenantAuth.audience,
    },
  }));

  // 生图模型能力表（比例 ↔ 像素 ↔ 哪些模型真的接受）。与实例入口、模板中心
  // 读的是同一份 src/image-model-capabilities.json；物料模式用它按当前模型
  // 过滤比例，不吸附到会被上游 400 拒绝的项。不含任何租户数据，公开可读。
  app.get('/api/image-capabilities', async (_req, reply) => {
    const capabilities = loadImageCapabilities();
    void reply.header('cache-control', 'public, max-age=300');
    return {
      version: capabilities.version,
      updatedAt: capabilities.updatedAt,
      aspects: channelAspects(capabilities),
      models: capabilities.models,
      unknownModel: capabilities.unknownModel,
    };
  });

  app.get('/api/materials', async (_req, reply) => {
    void reply.header('cache-control', 'public, max-age=3600');
    return {
    materials: Object.values(MATERIALS).map((m) => ({
      id: m.id,
      name: m.name,
      physicalMm: m.physicalMm,
      bleedMm: m.bleedMm,
      safeZone: m.safeZone,
      negativeSpaceHint: m.negativeSpaceHint,
      aspectLabel: m.aspectLabel,
      hasTemplate: m.hasTemplate,
      // 图像工作台有没有这种物料的规格（字段、构图规则）。物料只有这一张表，工作台做得了的是其中一部分。
      workbench: STUDIO_MATERIAL_BY_ID.has(m.id),
      generationPx: generationPixelsFor(m),
      printPx: printPixelsFor(m),
    })),
  };
  });;

  // ---- auth endpoints ---------------------------------------------------------

  app.post('/api/auth/send-code', { schema: { body: phoneSchema } }, async (req) => {
    const body = req.body as { phone: string };
    if (!isValidPhone(body.phone)) {
      throw new HttpError(400, 'invalid_phone', '手机号格式不正确');
    }
    const result = await issueVerificationCode(authStore, body.phone, (phone, code) => smsSender.send(phone, code));
    return { ok: true, expiresInMinutes: result.expiresInMinutes, ...(result.devCode ? { devCode: result.devCode } : {}) };
  });

  app.post('/api/auth/login', { schema: { body: loginSchema } }, async (req) => {
    const body = req.body as { phone: string; code: string; name?: string; org?: string; anonKey?: string };
    if (!isValidPhone(body.phone)) {
      throw new HttpError(400, 'invalid_phone', '手机号格式不正确');
    }
    const result = await loginWithCode(authStore, body.phone, body.code, { name: body.name, org: body.org });
    const anonKey =
      typeof body.anonKey === 'string' && body.anonKey.trim() ? body.anonKey.trim().slice(0, 128) : anonKeyOf(req);
    const bootstrap = await bootstrapWorkspace(result.user, anonKey ?? null);
    return {
      token: result.token,
      user: {
        id: result.user.id,
        phone: result.user.phone,
        name: result.user.name,
        org: result.user.org,
      },
      isNewUser: result.isNewUser,
      ...(bootstrap
        ? {
            personalWorkspace: {
              id: bootstrap.workspace.id,
              created: bootstrap.created,
              backfilled: bootstrap.backfilled,
              adopted: bootstrap.adopted,
            },
          }
        : {}),
    };
  });

  app.get('/api/auth/me', async (req) => {
    if (!req.user) throw new AuthError(401, 'auth_required', '请先登录');
    return {
      user: { id: req.user.id, phone: req.user.phone, name: req.user.name, org: req.user.org },
    };
  });

  app.post('/api/auth/logout', async (req) => {
    await logout(authStore, req.sessionToken ?? undefined);
    return { ok: true };
  });

  // ---- wechat mini-program login ------------------------------------------------

  const wechatLoginSchema = {
    type: 'object',
    required: ['code'],
    properties: {
      code: { type: 'string', maxLength: 256 },
      nickname: { type: 'string', maxLength: 100 },
      org: { type: 'string', maxLength: 200 },
    },
    additionalProperties: true,
  } as const;

  app.post('/api/auth/wechat-login', { schema: { body: wechatLoginSchema } }, async (req) => {
    if (!wechatConfigured() && !config.wechat.devMode) {
      throw new HttpError(503, 'wechat_not_configured', '微信登录未配置（服务端缺少 WECHAT_APPID/WECHAT_SECRET）');
    }
    const body = req.body as { code: string; nickname?: string; org?: string };
    const result = await loginWithWechat(authStore, body.code, { nickname: body.nickname, org: body.org });
    await bootstrapWorkspace(result.user, anonKeyOf(req));
    return {
      token: result.token,
      user: {
        id: result.user.id,
        phone: result.user.phone,
        name: result.user.name,
        org: result.user.org,
        ...(result.user.wechatOpenId ? { wechatOpenId: result.user.wechatOpenId } : {}),
      },
      isNewUser: result.isNewUser,
    };
  });

  // ---- uploads (Logo / reference image) -----------------------------------------
  //
  // Stores one PNG/JPEG under data/files/uploads/ with a `ref_` prefix. No task
  // is created; the returned uploadId can be attached to a project as a logo.
  app.post('/api/uploads', { bodyLimit: 32 * 1024 * 1024 }, async (req, reply) => {
    const contentType = String(req.headers['content-type'] ?? '');
    if (!contentType.startsWith('multipart/form-data')) {
      throw new HttpError(400, 'invalid_multipart', '仅接受 multipart/form-data 上传');
    }
    let parsed;
    try {
      parsed = parseMultipart(req.body as Buffer, contentType);
    } catch (err) {
      throw new HttpError(400, 'invalid_multipart', (err as Error).message);
    }
    const file = parsed.files.find((f) => f.fieldName === 'file') ?? parsed.files[0];
    if (!file) {
      throw new HttpError(400, 'missing_file', 'multipart 中需要 file 字段（PNG/JPEG 图片）');
    }
    if (file.data.length === 0) {
      throw new HttpError(400, 'missing_file', '上传的文件为空');
    }
    if (!/png|jpe?g/i.test(file.contentType) && !/\.(png|jpe?g)$/i.test(file.filename)) {
      throw new HttpError(400, 'unsupported_format', '仅支持 PNG / JPEG 输入');
    }
    const ext = /png/i.test(file.contentType) || /\.png$/i.test(file.filename) ? '.png' : '.jpg';
    const filename = `ref_${Date.now()}_${Math.random().toString(36).slice(2, 8)}${ext}`;
    // 租户模式：文件落到 tenants/<tenantId>/uploads/；无租户凭据保持旧目录。
    const tenantId = tenantIdOf(req);
    const relDir = tenantId ? `tenants/${tenantId}/uploads` : 'uploads';
    const stageDir = join(FILES_DIR, relDir);
    mkdirSync(stageDir, { recursive: true });
    writeFileSync(join(stageDir, filename), file.data);
    void reply.status(201).send({
      uploadId: filename.slice(0, filename.length - ext.length),
      url: `/api/files/${relDir}/${filename}`,
      size: file.data.length,
      contentType: ext === '.png' ? 'image/png' : 'image/jpeg',
    });
  });

  // ---- 项目层：研学项目 + 方案解析 (API.md §4) ------------------------------------
  //
  // 导入方案 → 确认信息 → 选择物料. Production is no longer triggered here:
  // the Agent turns the confirmed checklist into dsh-image-gen calls.

  const requireProjectStore = (): ProjectStore => {
    if (!deps.projectStore) {
      throw new HttpError(503, 'project_store_unavailable', 'project storage is not configured on this server');
    }
    return deps.projectStore;
  };

  /**
   * Ownership gate mirroring templates/assets: valid sessions never see others'
   * projects. Workspace projects are stricter than legacy ones — they require
   * an active membership even when AUTH_REQUIRED=false, because a team space is
   * never part of the anonymous single-user pool.
   */
  const loadProject = async (req: FastifyRequest, projectId: string) => {
    const projectStore = requireProjectStore();
    const project = await projectStore.getProject(projectId);
    if (!project) throw new HttpError(404, 'project_not_found', `找不到项目 ${projectId}`);
    // 租户边界优先且唯一：跨租户与不存在返回同一个 404（契约 §1 核心原则 2）。
    const tenantId = tenantIdOf(req);
    if (tenantId) {
      if ((project.tenantId ?? null) !== tenantId) {
        throw new HttpError(404, 'project_not_found', `找不到项目 ${projectId}`);
      }
      return { projectStore, project };
    }
    // 纵深防御：即使在 optional 模式下，无租户凭据调用方也绝不允许访问租户归属项目。
    if (project.tenantId) {
      throw new HttpError(404, 'project_not_found', `找不到项目 ${projectId}`);
    }
    if (project.workspaceId) {
      const workspaceIds = await workspaceIdsOf(req);
      if (!workspaceIds.includes(project.workspaceId)) {
        throw new HttpError(404, 'project_not_found', `找不到项目 ${projectId}`);
      }
    } else if (scopeToUser(req) !== undefined && project.userId && project.userId !== req.user?.id) {
      throw new HttpError(404, 'project_not_found', `找不到项目 ${projectId}`);
    }
    return { projectStore, project };
  };

  /** Workspace projects need editor+ for every mutation; personal rows keep the owner rule. */
  const assertProjectWrite = async (req: FastifyRequest, project: { workspaceId: string | null }) => {
    // 租户内没有 legacy 成员角色可查；租户凭据已经是写权限边界。
    if (tenantIdOf(req)) return;
    if (!project.workspaceId) return;
    const role = await roleInWorkspace(req, project.workspaceId);
    if (!role) throw new HttpError(404, 'project_not_found', '找不到项目');
    if (!can(role, 'write')) throw new HttpError(403, 'role_not_permitted', '只读成员不能修改团队项目');
  };

  const PARSE_TEXT_CAP = 20_000;

  app.get('/api/plans/parse-status', async () => ({ available: textLlmConfigured() }));

  app.post('/api/plans/parse', { bodyLimit: 10 * 1024 * 1024 }, async (req) => {
    // 解析会调用 LLM（成本外溢），租户模式下按租户限流；不写库。
    enforceTenantRate(req);
    const contentType = String(req.headers['content-type'] ?? '');
    let sourceText: string | null = null;
    let partialText = false;

    if (contentType.startsWith('multipart/form-data')) {
      let parsed;
      try {
        parsed = parseMultipart(req.body as Buffer, contentType);
      } catch (err) {
        throw new HttpError(400, 'invalid_multipart', (err as Error).message);
      }
      const file = parsed.files.find((f) => f.fieldName === 'file') ?? parsed.files[0];
      if (!file || file.data.length === 0) {
        throw new HttpError(400, 'missing_input', 'multipart 中需要 file 字段（.docx/.pdf/.txt 方案文件）');
      }
      if (file.data.length > 10 * 1024 * 1024) {
        throw new HttpError(400, 'file_too_large', '方案文件不能超过 10MB');
      }
      const ext = (file.filename.match(/\.([a-z0-9]+)$/i)?.[1] ?? '').toLowerCase();
      if (ext === 'docx') {
        try {
          sourceText = extractDocxText(file.data);
        } catch (err) {
          if (err instanceof DocxError) throw new HttpError(422, 'docx_invalid', err.message);
          throw err;
        }
      } else if (ext === 'pdf') {
        const result = extractPdfText(file.data);
        sourceText = result.text;
        partialText = result.partial;
      } else if (ext === 'txt' || ext === 'md' || ext === '') {
        sourceText = file.data.toString('utf8');
      } else {
        throw new HttpError(400, 'unsupported_format', `不支持的文件类型 .${ext}——仅支持 .docx / .pdf / .txt`);
      }
    } else if (typeof req.body === 'object' && req.body !== null) {
      const b = req.body as Record<string, unknown>;
      if (typeof b.text !== 'string' || !b.text.trim()) {
        throw new HttpError(400, 'missing_input', '需要 multipart 文件或 JSON {text}');
      }
      sourceText = b.text;
    } else {
      throw new HttpError(400, 'missing_input', '需要 multipart 文件或 JSON {text}');
    }

    if (!sourceText || !sourceText.trim()) {
      throw new HttpError(
        422,
        'empty_document',
        partialText
          ? '未能从该文件中提取到任何文字——扫描件/图片型 PDF 无法解析，请改用文字版方案或直接粘贴文本'
          : '方案内容为空，请检查文件或文本',
      );
    }

    const truncated = sourceText.length > PARSE_TEXT_CAP;
    const effective = sourceText.slice(0, PARSE_TEXT_CAP);

    if (!textLlmConfigured()) {
      throw new HttpError(503, 'parse_not_configured', '文本解析服务未配置——你仍可手动填写项目信息');
    }
    try {
      const result = await parsePlanText(effective);
      return {
        parsed: result.parsed,
        confidence: result.confidence,
        partialText,
        textTruncated: truncated,
        rawExcerpt: effective.replace(/\s+/g, ' ').slice(0, 300) || effective.slice(0, 300),
        model: result.model,
        durationMs: result.durationMs,
        billed: false,
      };
    } catch (err) {
      if (err instanceof TextLlmError) {
        if (err.kind === 'config') throw new HttpError(503, 'parse_not_configured', err.message);
        throw new HttpError(502, 'parse_upstream', `${err.message}——你仍可手动填写项目信息`);
      }
      throw err;
    }
  });

  /**
   * Mission Control aggregate. Derived from projects + material statuses;
   * no counters are invented. Kept outside /api/projects so it is read-only
   * and available without a project id.
   */
  app.get('/api/workspace/overview', async (req) => {
    const projectStore = requireProjectStore();
    return await buildWorkspaceOverview(projectStore, {
      userId: scopeToUser(req),
      workspaceIds: await workspaceIdsOf(req),
      tenantId: tenantIdOf(req),
      planningStore: deps.planningStore,
    });
  });

  app.post('/api/projects', async (req, reply) => {
    const projectStore = requireProjectStore();
    const tenantId = tenantIdOf(req);
    const body = (typeof req.body === 'object' && req.body !== null ? req.body : {}) as Record<string, unknown>;
    const requestedWorkspace =
      typeof body.workspaceId === 'string' && body.workspaceId.trim() ? body.workspaceId.trim() : null;
    let workspaceId: string | null = null;
    // 租户模式下项目只归属租户；legacy 工作空间不属于任何租户，忽略该字段。
    if (requestedWorkspace && !tenantId) {
      if (!req.user) throw new HttpError(401, 'auth_required', '请先登录后再往团队空间创建项目');
      const role = await roleInWorkspace(req, requestedWorkspace);
      if (!role) throw new HttpError(404, 'workspace_not_found', '找不到该工作空间');
      if (!can(role, 'write')) throw new HttpError(403, 'role_not_permitted', '只读成员不能创建项目');
      workspaceId = requestedWorkspace;
    }
    const record = validateProjectCreate(body, req.user?.id ?? null, {
      workspaceId,
      anonKey: req.user ? null : anonKeyOf(req),
      tenantId,
    });
    await projectStore.createProject(record);
    void reply.status(201);
    return { project: record };
  });

  app.get('/api/studio/background/pending', async (req,reply) => {
    const tenant=tenantIdOf(req);
    if (!tenant || actorOf(req)!=='agent') throw new HttpError(403,'tenant_required','后台任务需要实例身份');
    reply.header('Cache-Control','private, no-store');
    const store=requireProjectStore();
    const jobs=[];
    let active=false;
    for (const id of await store.backgroundProjects(tenant)) {
      const project=await store.getProject(id);
      if (project?.tenantId!==tenant || project.status!=='active') continue;
      const rows=await store.listMaterials(id);
      jobs.push(...pendingJobs(id,rows));
      active ||= rows.some(row=>backgroundOf(studioSpecOf(row)?.spec.run)?.state==='running');
    }
    return {active:active || jobs.length>0, jobs:jobs.sort((a,b)=>a.approvedAt-b.approvedAt).slice(0,20)};
  });

  app.get('/api/projects', async (req) => {
    const projectStore = requireProjectStore();
    const query = req.query as { limit?: string; offset?: string; status?: string };
    const limit = Number(query.limit ?? 50);
    const offset = Number(query.offset ?? 0);
    const status = query.status === 'active' || query.status === 'archived' ? query.status : undefined;
    const workspaceIds = await workspaceIdsOf(req);
    const { projects, total } = await projectStore.listProjects({
      limit: Number.isFinite(limit) ? limit : 50,
      offset: Number.isFinite(offset) ? offset : 0,
      userId: scopeToUser(req),
      workspaceIds,
      tenantId: tenantIdOf(req),
      ...(status ? { status } : {}),
    });
    const items = await Promise.all(
      projects.map(async (project) => {
        const rows = await projectStore.listMaterials(project.projectId);
        const views = aggregateMaterials(rows);
        return { ...project, materialCounts: countMaterials(views) };
      }),
    );
    return { projects: items, total };
  });

  app.get('/api/projects/:id', async (req) => {
    const { id } = req.params as { id: string };
    const { projectStore, project } = await loadProject(req, id);
    const rows = await projectStore.listMaterials(id);
    return { project, materials: aggregateMaterials(rows) };
  });

  app.patch('/api/projects/:id', async (req) => {
    const { id } = req.params as { id: string };
    const { projectStore, project } = await loadProject(req, id);
    await assertProjectWrite(req, project);
    const patch = validateProjectPatch(req.body);
    if (Object.keys(patch).length) {
      await projectStore.patchProject(id, patch);
    }
    return { project: await projectStore.getProject(id) };
  });

  app.post('/api/projects/:id/archive', async (req) => {
    const { id } = req.params as { id: string };
    const { projectStore, project } = await loadProject(req, id);
    await assertProjectWrite(req, project);
    if (project.status !== 'archived') {
      await projectStore.patchProject(id, { status: 'archived', updatedAt: Date.now() });
    }
    return { project: await projectStore.getProject(id) };
  });

  /** Archive is a reversible organization state — never a one-way door. */
  app.post('/api/projects/:id/unarchive', async (req) => {
    const { id } = req.params as { id: string };
    const { projectStore, project } = await loadProject(req, id);
    await assertProjectWrite(req, project);
    if (project.status !== 'active') {
      await projectStore.patchProject(id, { status: 'active', updatedAt: Date.now() });
    }
    return { project: await projectStore.getProject(id) };
  });

  /** Permanently delete a project and its material checklist rows. */
  app.delete('/api/projects/:id', async (req) => {
    const { id } = req.params as { id: string };
    const { projectStore, project } = await loadProject(req, id);
    await assertProjectWrite(req, project);
    await projectStore.deleteProject(id);
    await deps.planningStore?.delete(id);
    await deps.visualStore?.delete(id);
    return { ok: true, deleted: id };
  });

  /** Duplicate a project and its material checklist (fresh ids, no lineage). */
  app.post('/api/projects/:id/duplicate', async (req, reply) => {
    const { id } = req.params as { id: string };
    const { projectStore, project } = await loadProject(req, id);
    await assertProjectWrite(req, project);
    const sourceRows = await projectStore.listMaterials(id);
    const { project: copy, materials } = buildProjectCopy(
      project,
      sourceRows,
      req.user?.id ?? null,
      Date.now(),
      tenantIdOf(req),
    );
    await projectStore.createProject(copy, materials);
    void reply.status(201);
    return { project: copy, materials: materials.map(materialViewOf) };
  });

  /**
   * Claim ONE anonymous project (userId null) into the signed-in account.
   *  - no session            → 401 auth_required
   *  - unknown id            → 404 project_not_found
   *  - already mine          → 200 { ok: true, adopted: 0 } (idempotent)
   *  - owned by someone else → 409 project_owned
   *  - claimed in a race     → 409 adopt_conflict
   */
  app.post('/api/projects/:id/adopt', async (req) => {
    const user = req.user;
    const tenantId = tenantIdOf(req);
    if (!user && !tenantId) throw new HttpError(401, 'auth_required', '请先登录再认领项目');
    const projectStore = requireProjectStore();
    const { id } = req.params as { id: string };
    const project = await projectStore.getProject(id);
    if (!project) throw new HttpError(404, 'project_not_found', `找不到项目 ${id}`);
    if (project.workspaceId) {
      throw new HttpError(409, 'project_owned', '团队空间中的项目不能通过认领转为个人项目');
    }
    if (tenantId) {
      // 租户认领：只允许「无租户」或 legacy 项目；已被其他租户拥有 → 409。
      const owner = project.tenantId ?? null;
      if (owner && owner !== 'legacy') {
        if (owner === tenantId) return { ok: true, adopted: 0, project };
        throw new HttpError(409, 'project_owned', '该项目已归属其他租户，不能认领');
      }
      const claimed = await projectStore.adoptProject(id, user?.id ?? null, tenantId);
      if (!claimed) {
        const current = await projectStore.getProject(id);
        if (!current) throw new HttpError(404, 'project_not_found', `找不到项目 ${id}`);
        if ((current.tenantId ?? null) === tenantId) return { ok: true, adopted: 0, project: current };
        throw new HttpError(409, 'adopt_conflict', '项目刚被其他租户认领，请刷新后重试');
      }
      return { ok: true, adopted: 1, project: await projectStore.getProject(id) };
    }
    if (project.userId) {
      if (project.userId === user!.id) return { ok: true, adopted: 0, project };
      throw new HttpError(409, 'project_owned', '该项目已归属其他账号，不能认领');
    }
    const claimed = await projectStore.adoptProject(id, user!.id);
    if (!claimed) {
      const current = await projectStore.getProject(id);
      if (!current) throw new HttpError(404, 'project_not_found', `找不到项目 ${id}`);
      if (current.userId === user!.id) return { ok: true, adopted: 0, project: current };
      throw new HttpError(409, 'adopt_conflict', '项目刚被其他账号认领，请刷新后重试');
    }
    return { ok: true, adopted: 1, project: await projectStore.getProject(id) };
  });

  app.post('/api/projects/:id/materials/suggest', async (req) => {
    enforceTenantRate(req);
    const { id } = req.params as { id: string };
    const { project } = await loadProject(req, id);
    const b = (typeof req.body === 'object' && req.body !== null ? req.body : {}) as Record<string, unknown>;
    let headcountOverride: number | null = null;
    if (b.headcount !== undefined && b.headcount !== null) {
      if (typeof b.headcount !== 'number' || !Number.isInteger(b.headcount) || b.headcount < 1 || b.headcount > 100000) {
        throw new HttpError(400, 'invalid_field', 'headcount must be an integer within 1..100000');
      }
      headcountOverride = b.headcount;
    }
    const notes = typeof b.notes === 'string' && b.notes.trim() ? b.notes.trim().slice(0, 200) : null;

    if (!textLlmConfigured()) {
      throw new HttpError(503, 'suggest_not_configured', '文本建议服务未配置');
    }
    const input = {
      name: project.name,
      school: project.school,
      theme: project.theme,
      activityDate: project.activityDate,
      location: project.location,
      audience: project.audience,
      headcount: project.headcount,
      courses: project.courses,
      notes,
      headcountOverride,
    };
    try {
      const result = await suggestMaterials(input);
      return {
        materials: result.materials.map((m) => ({ ...m, specs: {} })),
        model: result.model,
        durationMs: result.durationMs,
        billed: false,
      };
    } catch (err) {
      if (err instanceof TextLlmError && err.kind !== 'config') {
        // Honest degradation: the fixed business-rule checklist, flagged so the
        // UI can disclose it is not AI-personalized.
        return {
          materials: fallbackSuggest(input).map((m) => ({ ...m, specs: {} })),
          fallback: true,
          model: null,
          durationMs: 0,
          billed: false,
        };
      }
      if (err instanceof TextLlmError) throw new HttpError(503, 'suggest_not_configured', err.message);
      throw err;
    }
  });

  app.post('/api/projects/:id/materials', async (req, reply) => {
    const { id } = req.params as { id: string };
    const { projectStore, project } = await loadProject(req, id);
    await assertProjectWrite(req, project);
    const input = validateMaterialRows(req.body);
    const rows = materialRowsFromInput(input);
    await projectStore.addMaterials(id, rows);
    void reply.status(201);
    return { materials: rows.map(materialViewOf) };
  });

  app.patch('/api/projects/:id/materials/:materialRowId', async (req) => {
    const { id, materialRowId } = req.params as { id: string; materialRowId: string };
    const { projectStore, project } = await loadProject(req, id);
    await assertProjectWrite(req, project);
    const rows = await projectStore.listMaterials(id);
    const row = rows.find((r) => r.id === materialRowId);
    if (!row) throw new HttpError(404, 'material_not_found', '找不到该物料行');

    const b = (typeof req.body === 'object' && req.body !== null ? req.body : {}) as Record<string, unknown>;
    const patch: { quantity?: number; specs?: Record<string, unknown> } = {};
    if ('quantity' in b) {
      if (typeof b.quantity !== 'number' || !Number.isInteger(b.quantity) || b.quantity < 1 || b.quantity > 10000) {
        throw new HttpError(400, 'invalid_field', 'quantity must be an integer within 1..10000');
      }
      patch.quantity = b.quantity;
    }
    if ('specs' in b) {
      if (typeof b.specs !== 'object' || b.specs === null || Array.isArray(b.specs)) {
        throw new HttpError(400, 'invalid_field', 'specs must be an object');
      }
      if (JSON.stringify(b.specs).length > 2048) throw new HttpError(400, 'invalid_field', 'specs must serialize to at most 2KB');
      // specs.studio 是物料任务单的内容（studio/sheet.ts），只能经任务单的接口改；这里整份替换 specs 时原样保留它。
      const { studio: _ignored, acceptance: _acceptance, composite: _composite, ...rest } = b.specs as Record<string, unknown>;
      patch.specs = {
        ...rest,
        ...(row.specs.composite !== undefined ? {composite:row.specs.composite} : {}),
        ...(row.specs.studio !== undefined ? { studio: row.specs.studio } : {}),
        ...(row.specs.acceptance !== undefined ? { acceptance: row.specs.acceptance } : {}),
      };
    }
    if (Object.keys(patch).length) {
      await projectStore.patchMaterial(id, materialRowId, patch, row);
    }
    const fresh = (await projectStore.listMaterials(id)).find((r) => r.id === materialRowId)!;
    return { material: materialViewOf(fresh) };
  });

  // 预览是只读操作。验收时在同一套规则下重新计算，不能用此前预览确认另一份稿件。
  const reviewMaterial = async (req: FastifyRequest) => {
    if (actorOf(req) !== 'user') throw new HttpError(403, 'user_only', '请用户在工作台中查看并验收成品');
    const { id, materialRowId } = req.params as { id: string; materialRowId: string };
    if (!deps.assetStore) {
      throw new HttpError(503, 'asset_store_unavailable', '素材存储未配置，暂时不能归档物料');
    }
    const { projectStore, project } = await loadProject(req, id);
    await assertProjectWrite(req, project);
    const rows = await projectStore.listMaterials(id);
    const row = rows.find((r) => r.id === materialRowId);
    if (!row) throw new HttpError(404, 'material_not_found', '找不到该物料行');

    const b = (typeof req.body === 'object' && req.body !== null ? req.body : {}) as Record<string, unknown>;
    const assetId = typeof b.assetId === 'string' ? b.assetId.trim() : '';
    if (!/^a_[0-9a-f-]+$/.test(assetId)) {
      throw new HttpError(400, 'invalid_field', 'assetId 必须是素材中心返回的 a_ 开头 id');
    }
    const scope = scopeToUser(req);
    const workspaceIds = await workspaceIdsOf(req);
    const tenantId = tenantIdOf(req);
    const asset = await deps.assetStore.read(assetId, scope, workspaceIds, tenantId);
    if (asset.trashedAt) throw new HttpError(409, 'asset_trashed', '该素材在回收站中，请先恢复再归档');
    if (asset.projectId && asset.projectId !== id) {
      throw new HttpError(409, 'asset_project_mismatch', '该素材已归属其他项目，不能挂到本项目');
    }
    if (asset.materialRowId && asset.materialRowId !== materialRowId) {
      throw new HttpError(409, 'asset_material_mismatch', '该素材已关联其他物料行');
    }
    if (asset.materialId && asset.materialId !== row.materialId) {
      throw new HttpError(409, 'asset_material_mismatch', '该素材的物料类型与这一行不一致');
    }

    if (!asset.projectId || !asset.materialRowId || !asset.materialId) {
      throw new HttpError(409, 'asset_unlinked', '这份素材尚未指定项目、物料和清单行，请按目标清单行重新登记');
    }
    if (row.status === 'done' && row.assetId && row.assetId !== assetId) {
      throw new HttpError(409, 'archived_row', '该行已有归档成品，请先撤回归档');
    }
    const item = itemView(row);
    if (item.supported && !item.confirmed) throw new HttpError(409, 'unconfirmed_row', '请先在物料清单确认该行');
    const mediaKind = asset.contentType.startsWith('image/') ? 'image' : 'document';
    if (mediaKind === 'document' && row.materialId !== 'handbook') {
      throw new HttpError(409, 'asset_media_mismatch', '此物料需要图片，不能用手册文档验收');
    }
    if(asset.source==='studio-candidate' && row.status!=='done'){
      const run=studioSpecOf(row)?.spec.run;
      const doc=deps.visualStore ? await deps.visualStore.get(id) : null;
      if(!run || !item.supported || !item.run?.valid || run.background?.candidateAssetId!==asset.id ||
         !visualMatches(run,doc)) throw staleProof();
    }
    const recipe=asset.printRecipe;
    if(recipe && row.status!=='done'){
      const doc=deps.visualStore ? await deps.visualStore.get(id) : null;
      if(printContext(id,row,doc).key!==recipe.contextKey)throw staleProof();
    }
    const checked = mediaKind === 'image' ? withOutputCheck(row, asset, Date.now()) : null;
    const check = checked?.check ?? null;
    const { at: _time, ...result } = check ?? {};
    const reviewKey = createHash('sha256').update(JSON.stringify([
      id, project.name, row.id, row.materialId, row.quantity, row.specs, asset.id, asset.filename, result,
    ])).digest('hex');
    const review = {
      projectId: id, projectName: project.name, rowId: row.id, name: item.name, quantity: row.quantity,
      revision: item.supported ? item.revision : null, assetId, mediaKind, filename: asset.filename,
      url: assetFileUrl(asset), check, reviewKey, archived: row.status === 'done' && row.assetId === assetId,
      acceptance: item.acceptance,
      ...(recipe ? { printMode: recipe.mode, printLabel: recipe.label, cropped:recipe.cropped } : {}),
    };
    return { projectStore, row, review, checked, body: b };
  };

  app.post('/api/projects/:id/materials/:materialRowId/review', async req => (await reviewMaterial(req)).review);
  app.post('/api/projects/:id/materials/:materialRowId/complete', async req => {
    const { projectStore, row, review, checked, body } = await reviewMaterial(req);
    const { assetId, reviewKey, projectId, check } = review;
    if (body.accepted !== true || typeof body.reviewKey !== 'string') {
      throw new HttpError(409, 'acceptance_required', '请先查看并确认验收这份成品');
    }
    if (review.archived) {
      const previous = row.specs.acceptance as { reviewKey?: string } | undefined;
      if (review.acceptance && previous?.reviewKey === body.reviewKey) {
        return { material: materialViewOf(row), assetId, check, acceptance: previous };
      }
      throw new HttpError(409, 'archived_row', '这一行已经归档，请刷新物料清单');
    }
    if (body.reviewKey !== reviewKey) throw new HttpError(409, 'review_outdated', '物料或素材已变化，请重新查看再验收');
    const warnings = check?.level === 'warn';
    if (warnings && body.acceptedWarnings !== true) throw new HttpError(409, 'risk_acceptance_required', '请核对自检风险，并明确接受后再归档');
    const acceptance = {
      by: 'user', at: Date.now(), assetId, revision: review.revision, reviewKey,
      ...(review.printMode ? {printMode:review.printMode} : {}),
      acceptedWarnings: warnings, userId: req.user?.id ?? tenantIdOf(req),
    };
    const specs = { ...(checked?.specs ?? row.specs), acceptance };
    const patch = { status: 'done' as const, assetId, taskId: null, specs };
    await projectStore.patchMaterial(projectId, row.id, patch, row);
    return { material: materialViewOf({ ...row, ...patch }), assetId, check, acceptance };
  });

  app.delete('/api/projects/:id/materials/:materialRowId', async (req) => {
    const { id, materialRowId } = req.params as { id: string; materialRowId: string };
    const { projectStore, project } = await loadProject(req, id);
    await assertProjectWrite(req, project);
    const rows = await projectStore.listMaterials(id);
    const row = rows.find((r) => r.id === materialRowId);
    if (!row) throw new HttpError(404, 'material_not_found', '找不到该物料行');
    await projectStore.deleteMaterial(id, materialRowId);
    return { ok: true, deleted: materialRowId };
  });

  // ---- 入口后端：模板中心 + 素材中心 (docs/backend-entries-plan.md) ----------------
  // Seam registration — modules own their routes. Template fill now returns a
  // prompt package; no generation engine is passed anywhere.
  registerTemplateRoutes(app, {
    templateStore: deps.templateStore,
    workspaceStore: deps.workspaceStore,
    scopeToUser,
    tenantIdOf,
  });
  // 平台级参考图：所有租户共享的只读内容，由内网研学后端统一提供。
  registerTemplateRefRoutes(app, TEMPLATE_REFS_DIR);
  registerAssetRoutes(app, {
    assetStore: deps.assetStore,
    workspaceStore: deps.workspaceStore,
    storage,
    scopeToUser,
    tenantIdOf,
  });
  /**
   * 企业资料库的作用域（契约 §0）：租户凭据 → 要求登录时按用户 → 本机单用户池。
   * 请求里带的任何 tenantId 都不看。
   */
  const contextScopeOf = (req: FastifyRequest): string => {
    const tenantId = tenantIdOf(req);
    if (tenantId) return `tenant:${tenantId}`;
    if (config.auth.required) {
      if (!req.user) throw new AuthError(401, 'auth_required', '请先登录');
      return `user:${req.user.id}`;
    }
    return 'local';
  };
  const contextHub = deps.contextStore ? contextHubBridge(deps.contextStore, contextScopeOf) : undefined;
  registerContextRoutes(app, {
    contextStore: deps.contextStore,
    scopeOf: contextScopeOf,
    filesDir: deps.contextFilesDir ?? join(DATA_DIR, 'context-files'),
    // 报价影响分析：只看当前请求能看到的项目（和项目自己的可见性规则一致）。
    visiblePlanning: async (req) => {
      if (!deps.planningStore || !deps.projectStore) return [];
      contextScopeOf(req);
      const out = [];
      for (const doc of await deps.planningStore.listByTenant(tenantIdOf(req))) {
        try {
          const { project } = await loadProject(req, doc.projectId);
          out.push({ doc, projectName: project.name });
        } catch { /* 看不到的项目不计入 */ }
      }
      return out;
    },
  });
  registerDeckProof(app);
  const learningCfg = learningLlmConfig();
  registerLearningRoutes(app, {
    contextStore: deps.contextStore,
    scopeOf: contextScopeOf,
    review: {
      now: deps.learningNow ?? (() => Date.now()),
      config: learningConfig(),
      llm: deps.learningLlm !== undefined ? deps.learningLlm : learningCfg.apiKey ? (opts) => callTextLlm({ ...opts, cfg: learningCfg }) : null,
    },
    startWorker: deps.learningWorker ?? (process.env.NODE_ENV !== 'test' && process.env.YX_LEARNING_WORKER !== 'off'),
  });
  registerPlanningRoutes(app, {
    now: deps.planningNow,
    draftMembers: async id => {
      const store = deps.workspaceStore;
      return store && (await store.getWorkspace(id))?.kind === 'team' ? store.listMembers(id) : [];
    },
    draftMemberName: async id => (await authStore.findUserById(id))?.name || '未命名成员',
    roleInWorkspace,
    planningStore: deps.planningStore,
    hub: contextHub,
    map: deps.mapClient ?? mapClientFromEnv(),
    loadProject,
    assertProjectWrite,
    patchProject: async (projectId, patch) => { await requireProjectStore().patchProject(projectId, patch); },
  });
  registerTelemetry(app, { sink: deps.telemetry, tenantIdOf });
  const press = registerStudioRoutes(app, { visualStore: deps.visualStore, loadProject, assertProjectWrite,
    backgroundAsset: async (req,pid,row,id,raw)=>{
      if(!deps.assetStore || !/^a_[a-f0-9-]+$/.test(id)) throw new HttpError(400,'invalid_asset','素材无效');
      const asset=await deps.assetStore.read(id,scopeToUser(req),await workspaceIdsOf(req),tenantIdOf(req));
      if(asset.trashedAt || asset.projectId!==pid || !asset.contentType.startsWith('image/') ||
        (raw ? asset.materialRowId || asset.source!=='studio-background' :
        asset.materialRowId!==row.id || asset.materialId!==row.materialId || asset.source!=='studio-candidate'))
        throw new HttpError(409,'asset_mismatch','素材与本次任务不匹配');
      return assetFileUrl(asset);
    },
    savePrint: (req,materialId,name,recipe,png)=>savePrintAsset(req,deps.assetStore,tenantIdOf(req)??null,materialId,name,recipe,png),
    savePressPdf: (req,meta,pdf)=>savePressPdfAsset(req,deps.assetStore,tenantIdOf(req)??null,meta,pdf),
  });
  registerDeskRoutes(app, {
    press,
    workspaceStore: deps.workspaceStore,
    planningStore: deps.planningStore,
    loadProject, assertProjectWrite, requireProjectStore, workspaceIdsOf, roleInWorkspace,
    assetStore: deps.assetStore, storage,
  });
  registerVisualRoutes(app, {
    visualStore: deps.visualStore,
    planningStore: deps.planningStore,
    loadProject,
    assertProjectWrite,
    enforceTenantRate,
    // 主视觉必须是当前请求看得见的素材；租户边界和素材中心自己的规则在这里把关。
    readAsset: deps.assetStore
      ? async (req, assetId) => {
          const asset = await deps.assetStore!.read(assetId, scopeToUser(req), await workspaceIdsOf(req), tenantIdOf(req));
          return { id: asset.id, url: assetFileUrl(asset), trashedAt: asset.trashedAt, ...(asset.mediaKind ? { mediaKind: asset.mediaKind } : {}) };
        }
      : undefined,
  });
  registerWorkspaceRoutes(app, {
    workspaceStore: deps.workspaceStore,
    authStore,
    projectStore: deps.projectStore,
    assetStore: deps.assetStore,
    templateStore: deps.templateStore,
  });

  // ---- 研学标书（/api/bid/*）：私有文件只经鉴权后的 /api/bid/files/:id/content 读取 ----
  if (deps.bidStore && deps.bidTaskStore && deps.bidTaskExecutor) {
    registerBidRoutes(app, {
      bidStore: deps.bidStore,
      taskStore: deps.bidTaskStore,
      storage,
      executor: deps.bidTaskExecutor,
      ...(deps.bidLlm ? { bidLlm: deps.bidLlm } : {}),
      ...(deps.bidAuditStore ? { auditStore: deps.bidAuditStore } : {}),
    });
  }

  // ---- static files -------------------------------------------------------------
  app.get('/api/files/*', async (req, reply) => {
    const wildcard = (req.params as Record<string, string>)['*'] ?? '';
    const rel = decodeURIComponent(wildcard);
    const normalized = normalize(rel).replace(/^(\.\.[/\\])+/, '');
    const privatePath = normalized.replace(/^\/+/, '');
    if (normalized.includes('..') || privatePath === 'bid' || privatePath.startsWith('bid/')) {
      void reply.status(404).send({ error: 'file_not_found', message: 'no such file' });
      return;
    }
    const filePath = join(FILES_DIR, normalized);
    if (!filePath.startsWith(FILES_DIR)) {
      void reply.status(404).send({ error: 'file_not_found', message: 'no such file' });
      return;
    }

    // ---- 租户文件隔离（契约 §8）------------------------------------------
    // tenants/<tenantId>/… 必须携带与该段一致的租户凭据；猜中别人的路径也只得到 404。
    // 租户凭据读不到单机版的旧 uploads/ 文件。
    const tenantId = tenantIdOf(req);
    if (normalized.startsWith('tenants/')) {
      const segment = normalized.split('/')[1] ?? '';
      if (!tenantId || segment !== tenantId) {
        void reply.status(404).send({ error: 'file_not_found', message: 'no such file' });
        return;
      }
    } else if (tenantId && !normalized.startsWith('public/')) {
      void reply.status(404).send({ error: 'file_not_found', message: 'no such file' });
      return;
    }

    // COS mode: prefer redirecting to a pre-signed URL when the object exists
    // remotely; fall back to the local copy (covers upload-failure gaps).
    if (cosConfigured()) {
      const cos = storage as CosStorageDriver & { hasRemote?: (key: string) => Promise<boolean> };
      const remote = typeof cos.hasRemote === 'function' ? await cos.hasRemote(normalized).catch(() => false) : true;
      if (remote) {
        void reply.redirect(cos.signedGetUrl(normalized));
        return;
      }
    }

    if (!existsSync(filePath)) {
      void reply.status(404).send({ error: 'file_not_found', message: 'no such file' });
      return;
    }
    const srcStat = statSync(filePath);
    if (!srcStat.isFile()) {
      void reply.status(404).send({ error: 'file_not_found', message: 'no such file' });
      return;
    }
    const defaultType = CONTENT_TYPES[extname(filePath).toLowerCase()] ?? 'application/octet-stream';
    const opt = await negotiateImageFile({
      srcPath: filePath,
      srcSize: srcStat.size,
      srcMtimeMs: srcStat.mtimeMs,
      defaultMime: defaultType,
      acceptHeader: req.headers.accept,
      query: req.query as Record<string, unknown> | undefined,
      cacheDir: join(DATA_DIR, '.webp-cache'),
    });
    const outStat = opt.path === filePath ? srcStat : statSync(opt.path);
    const etag = `"f-${outStat.size.toString(36)}-${Math.round(outStat.mtimeMs).toString(36)}"`;
    const cacheControl = normalized.startsWith('public/')
      ? 'public, max-age=86400'
      : normalized.includes('/assets/')
        ? 'private, max-age=604800, immutable'
        : 'private, max-age=3600';
    if (req.headers['if-none-match'] === etag) {
      void reply
        .status(304)
        .header('etag', etag)
        .header('vary', 'Accept')
        .header('cache-control', cacheControl)
        .send();
      return;
    }
    void reply
      .header('content-type', opt.mime)
      .header('content-length', outStat.size)
      .header('etag', etag)
      .header('vary', 'Accept')
      .header('cache-control', cacheControl);
    return reply.send(createReadStream(opt.path));
  });

  return app;
}
