/**
 * Spawner HTTP 入口（TASK-3.1/3.2）。
 *
 * 路由清单（其余路径返回 404）：
 *   GET  /healthz                 存活 + 数据库连通性（不泄露细节）
 *   GET  /                        已登录 → 账户页；否则 303 /login
 *   GET  /login /register           服务端渲染页面；密码「眼睛」切换用 nonce 脚本
 *   GET  /privacy                   纯 HTML 页面（无脚本）
 *   POST /login /register /logout   无 JavaScript 的表单流程（303 重定向）
 *   GET  /api/auth/me             当前会话用户
 *   POST /api/auth/login           JSON 登录
 *   POST /api/auth/register        JSON 注册
 *   POST /api/auth/logout          JSON 登出
 *
 *   GET  /api/instances/me        当前用户实例状态（不返回 token / endpoint）
 *   POST /api/instances/ensure    按需创建或复用实例（登录态）
 *   POST /api/instances/stop      停止实例（保留数据卷）
 *   POST /api/instances/destroy   销毁实例与数据卷、吊销虚拟密钥
 *   GET  /api/instances/stats     实例池统计（仅管理员）
 *
 * 实例子域名的所有请求（含 WebSocket 升级）在路由前交给 InstanceProxy；
 * 本文件不接触实例 token，token / 页面 Cookie 只存在 InstanceManager 内存里。
 */

import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { createReadStream, readFileSync, statSync } from "node:fs";
import { learningForm, learningPage } from "./learning-page.ts";
import { randomBytes, randomUUID, timingSafeEqual } from "node:crypto";
import type { Pool } from "pg";
import type { SpawnerConfig } from "../config.ts";
import { pingDatabase } from "../db.ts";
import { AppError, errorBody, isAppError } from "../errors.ts";
import { createSafeLogger, redactUrl, type LogSink } from "../../../shared/log-redact.ts";
import { AuthService } from "../auth/service.ts";
import type { SessionUser } from "../auth/sessions.ts";
import type { InstanceManager } from "../instances/manager.ts";
import type { InstanceProxy } from "../proxy/instance-proxy.ts";
import type { AdminService } from "../admin/service.ts";
import type { PlatformService } from "../platform/service.ts";
import { productionDistribution } from "../platform/production.ts";
import { readBilling } from "../platform/desk-billing.ts";
import { deskReview, reviewPage } from "../platform/desk-review.ts";
import * as desk from "../platform/desk-pilot.ts";
import { boundaryFrom, parseMultipart } from "../platform/multipart.ts";
import { ProbeError, listUpstreamModels, testUpstreamModel } from "../platform/probe.ts";
import { inspectPluginTarball, inspectPluginTarballDetails } from "../platform/plugin-package.ts";
import type { CreditsService, PricingUpdateInput } from "../credits/service.ts";
import { BudgetError, type CreditBudgetService } from "../credits/budget.ts";
import {
  adminFlash,
  renderAccountDeletedPage,
  renderAdminCreditsPage,
  renderAdminForbidden,
  renderAdminInstancesPage,
  renderAdminInvitesPage,
  renderAdminModelEditPage,
  renderAdminModelsPage,
  renderAdminRoutesPage,
  renderAdminPage,
  renderAdminBuiltinPluginPage,
  renderAdminPluginsPage,
  renderAdminUploadedPluginPage,
  renderAdminUsagePage,
  renderDeleteConfirmPage,
  renderAdminRadarPage,
} from "./admin-pages.ts";
import type { RadarService } from "../radar/service.ts";
import type { RadarProviderHolder } from "../radar/provider-store.ts";
import { writeAudit } from "../audit.ts";
import { servePhotoDeckRelay } from "../photo-deck/relay.ts";
import { clearSessionCookie, parseCookies, sessionCookie } from "./cookies.ts";
import {
  ACCOUNT_CSP,
  ADMIN_CSP,
  applySecurityHeaders,
  assertSameOrigin,
  authCsp,
  HTML_CSP,
  readBody,
  readForm,
  readJson,
  requestContext,
} from "./request.ts";
import {
  friendlyError,
  PortalTheme,
  renderHomePage,
  renderLoginPage,
  renderPrivacyPage,
  renderRegisterPage,
  renderSimplePage,
  type PortalThemeName,
} from "./pages.ts";

export interface AppDeps {
  config: SpawnerConfig;
  pool: Pool;
  auth?: AuthService;
  /** TASK-3.3：实例生命周期；认证相关单测可不注入。 */
  instances?: InstanceManager | null;
  /** TASK-3.4：实例子域名反向代理；可不注入（纯 Spawner 路由）。 */
  proxy?: InstanceProxy | null;
  /** TASK-3.5/3.6：管理台与用户数据删除；认证相关单测可不注入。 */
  admin?: AdminService | null;
  /** 2026-12-04：全局模型 / 插件分发；mock 模式下为 null。 */
  platform?: PlatformService | null;
  /** 薄积分层 v1：钱包/流水/兑换码/定价；可不注入（认证单测）。 */
  credits?: CreditsService | null;
  budget?: CreditBudgetService | null;
  /** 商机雷达：管理台「商机服务管理」读这里；可不注入。 */
  radar?: RadarService | null;
  radarProvider?: RadarProviderHolder | null;
  /**
   * TASK-4.3：日志出口。默认 stdout，写入前统一脱敏——请求路径、错误消息、
   * 代理与实例日志里的密钥 / Cookie / 手机号 / 身份证号不会落原文。
   */
  logger?: LogSink;
}

export interface SpawnerApp {
  server: Server;
  auth: AuthService;
  instances: InstanceManager | null;
  proxy: InstanceProxy | null;
  admin: AdminService | null;
  credits: CreditsService | null;
  close(): Promise<void>;
}

type Handler = (req: IncomingMessage, res: ServerResponse) => Promise<void>;

export function createApp(deps: AppDeps): SpawnerApp {
  const { config, pool } = deps;
  const instances = deps.instances ?? null;
  const proxy = deps.proxy ?? null;
  const admin = deps.admin ?? null;
  const platform = deps.platform ?? null;
  const credits = deps.credits ?? null;
  const budget = deps.budget ?? null;
  const radar = deps.radar ?? null;
  const radarProvider = deps.radarProvider ?? null;
  const auth = deps.auth ?? new AuthService(pool, config);
  const logger = createSafeLogger(deps.logger ?? ((line) => console.log(line)));
  const routes = new Map<string, Handler>();
  /** 邀请语句里给老师打开的注册地址；未配置公网域名时不硬编码。 */
  const registerUrl = config.publicBaseUrl
    ? `${config.publicBaseUrl.replace(/\/+$/, "")}/register`
    : null;

  function route(method: string, path: string, handler: Handler): void {
    routes.set(`${method} ${path}`, handler);
  }

  /** CSP nonce：每次页面响应重新生成，只用于同一次响应的内联脚本。 */
  function newNonce(): string {
    return randomBytes(16).toString("hex");
  }

  function sendHtml(res: ServerResponse, status: number, html: string, extraHeaders: Record<string, string> = {}): void {
    const headers: Record<string, string> = {
      "content-type": "text/html; charset=utf-8",
      "content-security-policy": HTML_CSP,
      ...extraHeaders,
    };
    applySecurityHeaders(headers, config);
    res.writeHead(status, headers);
    res.end(html);
  }

  function sendJson(res: ServerResponse, status: number, payload: unknown, extraHeaders: Record<string, string> = {}): void {
    const body = JSON.stringify(payload);
    const headers: Record<string, string> = {
      "content-type": "application/json; charset=utf-8",
      "content-length": String(Buffer.byteLength(body)),
      ...extraHeaders,
    };
    applySecurityHeaders(headers, config);
    res.writeHead(status, headers);
    res.end(body);
  }

  function sendText(res: ServerResponse, status: number, text: string): void {
    const headers: Record<string, string> = {
      "content-type": "text/plain; charset=utf-8",
      "cache-control": "no-store",
      "content-length": String(Buffer.byteLength(text)),
    };
    applySecurityHeaders(headers, config);
    res.writeHead(status, headers);
    res.end(text);
  }

  function decodePathPart(value: string): string {
    try {
      return decodeURIComponent(value);
    } catch {
      return value;
    }
  }

  function redirect(res: ServerResponse, location: string, extraHeaders: Record<string, string> = {}): void {
    const headers: Record<string, string> = { location, ...extraHeaders };
    applySecurityHeaders(headers, config);
    res.writeHead(303, headers);
    res.end();
  }

  function requestTheme(req: IncomingMessage, url?: URL): PortalThemeName {
    return PortalTheme.fromRequest(req, url ?? new URL(req.url ?? "/", "http://local"));
  }

  function themeRedirect(
    req: IncomingMessage,
    res: ServerResponse,
    location: string,
    extraHeaders: Record<string, string> = {},
    theme: PortalThemeName = requestTheme(req),
  ): void {
    redirect(res, PortalTheme.href(location, theme), extraHeaders);
  }

  function withCookie(user: SessionUser | null, token: string | null, maxAge: number): Record<string, string> {
    if (!user || !token) return {};
    return { "set-cookie": sessionCookie(config, token, maxAge) };
  }

  function sessionToken(req: IncomingMessage): string | null {
    const cookies = parseCookies(req.headers.cookie);
    return cookies[config.cookieName] ?? null;
  }

  function retryAfterHeader(error: AppError): Record<string, string> {
    const seconds = error.details["retryAfterSeconds"];
    if (typeof seconds === "number" && Number.isFinite(seconds)) {
      return { "retry-after": String(Math.max(1, Math.ceil(seconds))) };
    }
    return {};
  }

  function requireAdmin(): AdminService {
    if (!admin) {
      throw new AppError("service_unavailable", { message: "管理台尚未启用，请检查部署配置。" });
    }
    return admin;
  }

  function requirePlatform(): PlatformService {
    if (!platform) {
      throw new AppError("service_unavailable", { message: "当前部署没有接入模型网关，暂不能管理模型。" });
    }
    return platform;
  }

  function sendAdminHtml(res: ServerResponse, status: number, html: string, extra: Record<string, string> = {}): void {
    // 管理台的内联脚本（复制邀请语句 / 二次确认 / 定价预览）需要放宽的 CSP；
    // 与账号页一致，只允许内联脚本与同源连接，仍无外部源、无 eval。
    sendHtml(res, status, html, {
      "cache-control": "no-store",
      "content-security-policy": ADMIN_CSP,
      ...extra,
    });
  }

  // 探测接口会让服务器对外发请求，按管理员限流：每分钟最多 20 次。
  const probeHits = new Map<string, number[]>();
  function allowProbe(userId: string, now = Date.now()): boolean {
    const recent = (probeHits.get(userId) ?? []).filter((t) => now - t < 60_000);
    if (recent.length >= 20) {
      probeHits.set(userId, recent);
      return false;
    }
    recent.push(now);
    probeHits.set(userId, recent);
    return true;
  }

  async function adminUser(req: IncomingMessage): Promise<SessionUser> {
    const user = await requireUser(req);
    if (user.role !== "admin") throw new AppError("forbidden");
    return user;
  }

  async function requireUser(req: IncomingMessage): Promise<SessionUser> {
    const user = await auth.currentUser(sessionToken(req));
    if (!user) throw new AppError("unauthenticated");
    return user;
  }

  function requireCredits(): CreditsService {
    if (!credits) {
      throw new AppError("service_unavailable", { message: "积分功能尚未启用，请检查部署配置。" });
    }
    return credits;
  }

  function requireBudget(): CreditBudgetService {
    if (!budget) throw new AppError("service_unavailable", { message: "预算控制尚未启用。" });
    return budget;
  }

  function checkBudgetToken(req: IncomingMessage): void {
    const expected = process.env.YX_BUDGET_TOKEN;
    const raw = req.headers["x-yx-budget-token"];
    if (!expected || typeof raw !== "string") throw new AppError("forbidden");
    const a = Buffer.from(raw, "utf8");
    const b = Buffer.from(expected, "utf8");
    if (a.length !== b.length || !timingSafeEqual(a, b)) throw new AppError("forbidden");
  }

  /** 从 admin 表单解析定价更新（字段名由 admin-pages 生成）。 */
  function parsePricingForm(form: URLSearchParams): PricingUpdateInput {
    const textModels: PricingUpdateInput["textModels"] = [];
    const imageModels: PricingUpdateInput["imageModels"] = [];
    for (const key of form.keys()) {
      const textMatch = /^text_model_(\d+)$/.exec(key);
      if (textMatch) {
        const suffix = textMatch[1]!;
        const model = form.get(`text_model_${suffix}`)?.trim() ?? "";
        if (!model) continue;
        textModels.push({
          model,
          costInputCnyPerMtok: Number(form.get(`text_cost_input_${suffix}`) ?? 0),
          costOutputCnyPerMtok: Number(form.get(`text_cost_output_${suffix}`) ?? 0),
        });
        continue;
      }
      const imageMatch = /^image_model_(\d+)$/.exec(key);
      if (imageMatch) {
        const suffix = imageMatch[1]!;
        const model = form.get(`image_model_${suffix}`)?.trim() ?? "";
        if (!model) continue;
        imageModels.push({
          model,
          costImageCny: Number(form.get(`image_cost_${suffix}`) ?? 0),
          imageCredits: Number(form.get(`image_credits_${suffix}`) ?? 0),
        });
      }
    }
    return {
      confirmDualWrite: form.get("confirmDualWrite") === "on",
      syncLitellm: form.get("syncLitellm") === "on",
      settings: {
        cnyPerCredit: Number(form.get("cnyPerCredit") ?? 0),
        textMarkup: Number(form.get("textMarkup") ?? 0),
        dailyFreeCredits: Number(form.get("dailyFreeCredits") ?? 0),
      },
      textModels,
      imageModels,
    };
  }

  async function renderCreditsAdmin(res: ServerResponse, flash: { kind: "ok" | "err"; text: string } | null, created?: import("../credits/service.ts").CreatedRedemptionBatch | null): Promise<void> {
    const service = requireCredits();
    const [overview, pricing] = await Promise.all([service.adminOverview(200), service.pricingRows()]);
    sendAdminHtml(res, 200, renderAdminCreditsPage({
      settings: overview.settings,
      totals: overview.totals,
      wallets: overview.wallets,
      recentLedger: overview.recentLedger,
      redemptions: overview.redemptions,
      mismatches: overview.mismatches,
      pricing,
      created: created ?? null,
      canRestartGateway: Boolean(service.config.litellmContainer),
      flash,
    }));
  }

  function requireInstances(): InstanceManager {
    if (!instances) {
      throw new AppError("service_unavailable", { message: "实例服务尚未启用，请检查部署配置。" });
    }
    return instances;
  }

  // ---- 健康检查 ----
  route("GET", "/healthz", async (_req, res) => {
    const databaseUp = await pingDatabase(pool);
    sendJson(res, databaseUp ? 200 : 503, {
      status: databaseUp ? "ok" : "degraded",
      database: databaseUp ? "up" : "down",
    });
  });

  // ---- 页面 ----
  route("GET", "/login", async (req, res) => {
    const url = new URL(req.url ?? "/login", "http://local");
    const theme = requestTheme(req, url);
    const user = await auth.currentUser(sessionToken(req));
    if (user) return themeRedirect(req, res, "/");
    const nonce = newNonce();
    sendHtml(res, 200, renderLoginPage({ errorCode: url.searchParams.get("error"), nonce, theme }), {
      "content-security-policy": authCsp(nonce),
    });
  });

  route("GET", "/register", async (req, res) => {
    const url = new URL(req.url ?? "/register", "http://local");
    const theme = requestTheme(req, url);
    const user = await auth.currentUser(sessionToken(req));
    if (user) return themeRedirect(req, res, "/");
    const nonce = newNonce();
    sendHtml(res, 200, renderRegisterPage({ errorCode: url.searchParams.get("error"), nonce, theme }), {
      "content-security-policy": authCsp(nonce),
    });
  });

  route("GET", "/privacy", async (req, res) => {
    sendHtml(res, 200, renderPrivacyPage(requestTheme(req)));
  });

  async function homeInstanceView(user: SessionUser): Promise<import("./pages.ts").HomeInstanceView> {
    if (!instances) return { status: "none", ready: false, url: null, host: null };
    const instance = await instances.getInstance(user.userId);
    if (!instance) return { status: "none", ready: false, url: null, host: null };
    const running = instance.status === "ready" || instance.status === "idle";
    const scheme = config.publicBaseUrl.startsWith("https://") ? "https" : "http";
    const url = running && instance.host
      ? `${scheme}://${instances.publicAuthority(instance.host)}`
      : null;
    return { status: instance.status, ready: running, url, host: instance.host };
  }

  route("GET", "/", async (req, res) => {
    const user = await auth.currentUser(sessionToken(req));
    if (!user) return themeRedirect(req, res, "/login");
    const view = await homeInstanceView(user);
    const url = new URL(req.url ?? "/", "http://local");
    const theme = requestTheme(req, url);
    let creditsView: { summary: import("../credits/service.ts").CreditWalletSummary; entries: import("../credits/service.ts").LedgerEntryView[]; flash: string | null } | null = null;
    if (credits?.enabled) {
      const summary = await credits.summary(user.userId);
      const entries = await credits.ledger(user.userId, 10);
      const ok = url.searchParams.get("credits_ok");
      const error = url.searchParams.get("credits_error");
      const flash = ok === "redeemed"
        ? "兑换成功，积分已到账。"
        : error === "redeem_failed"
          ? "兑换码无效、已使用或已过期。"
          : error === "invalid_request"
            ? "兑换码格式不正确，请检查后重试。"
            : null;
      creditsView = { summary, entries, flash };
    }
    // 账号页是唯一允许内联脚本的页面（等待/加载态轮询同源 API），
    // 用放宽的 ACCOUNT_CSP；其余页面仍是严格无脚本 CSP。
    sendHtml(res, 200, renderHomePage(user, view, creditsView, theme), { "content-security-policy": ACCOUNT_CSP });
  });

  // 无 JavaScript 兜底：账号页兑换码表单直接 POST。
  route("POST", "/credits/redeem", async (req, res) => {
    assertSameOrigin(req, config);
    const user = await requireUser(req);
    let form: URLSearchParams;
    try {
      form = await readForm(req, config.bodyLimitBytes);
    } catch {
      return themeRedirect(req, res, "/?credits_error=invalid_request");
    }
    try {
      await requireCredits().redeem(user, form.get("code") ?? "", requestContext(req, config).ip);
      themeRedirect(req, res, "/?credits_ok=redeemed");
    } catch (error) {
      const code = isAppError(error) ? error.code : "redeem_failed";
      themeRedirect(req, res, `/?credits_error=${encodeURIComponent(code === "invalid_request" ? "redeem_failed" : code)}`);
    }
  });

  // 无 JavaScript 环境下的表单兜底：同步创建/复用实例后回到账号页。
  route("POST", "/instance/ensure", async (req, res) => {
    assertSameOrigin(req, config);
    const user = await requireUser(req);
    await requireInstances().ensureInstance({ userId: user.userId, tenantId: user.tenantId });
    themeRedirect(req, res, "/");
  });

  // ---- 表单流程 ----
  route("POST", "/login", async (req, res) => {
    assertSameOrigin(req, config);
    const requested = requestTheme(req);
    let form: URLSearchParams;
    try {
      form = await readForm(req, config.bodyLimitBytes);
    } catch (error) {
      const code = isAppError(error) ? error.code : "invalid_request";
      return themeRedirect(req, res, `/login?error=${encodeURIComponent(code)}`, {}, requested);
    }
    const theme = PortalTheme.coerce(requested, PortalTheme.fromForm(form));
    try {
      const session = await auth.login(
        {
          username: form.get("username") ?? "",
          password: form.get("password") ?? "",
        },
        requestContext(req, config),
      );
      themeRedirect(req, res, "/", withCookie(session.user, session.token, config.sessionTtlSeconds), theme);
    } catch (error) {
      const appError = isAppError(error) ? error : error instanceof BudgetError
        ? new AppError(error.code === "insufficient_credits" ? "budget_insufficient" : "reservation_not_found")
        : new AppError("internal_error");
      themeRedirect(req, res, `/login?error=${encodeURIComponent(appError.code)}`, {}, theme);
    }
  });

  route("POST", "/register", async (req, res) => {
    assertSameOrigin(req, config);
    let form: URLSearchParams;
    try {
      form = await readForm(req, config.bodyLimitBytes);
    } catch (error) {
      const code = isAppError(error) ? error.code : "invalid_request";
      return themeRedirect(req, res, `/register?error=${encodeURIComponent(code)}`);
    }
    try {
      const password = form.get("password") ?? "";
      if ((form.get("passwordConfirm") ?? "") !== password) {
        return themeRedirect(req, res, `/register?error=${encodeURIComponent("password_mismatch")}`);
      }
      const session = await auth.register(
        {
          inviteCode: form.get("inviteCode") ?? "",
          username: form.get("username") ?? "",
          password: password,
          displayName: form.get("displayName") ?? undefined,
        },
        requestContext(req, config),
      );
      themeRedirect(req, res, "/", withCookie(session.user, session.token, config.sessionTtlSeconds));
    } catch (error) {
      const appError = isAppError(error) ? error : new AppError("internal_error");
      themeRedirect(req, res, `/register?error=${encodeURIComponent(appError.code)}`);
    }
  });

  route("POST", "/logout", async (req, res) => {
    assertSameOrigin(req, config);
    await auth.logout(sessionToken(req), requestContext(req, config));
    themeRedirect(req, res, "/login", { "set-cookie": clearSessionCookie(config) });
  });

  // ---- JSON API ----
  route("POST", "/api/admin/learning", async (req, res) => {
    const actor = await adminUser(req);
    assertSameOrigin(req, config);
    sendJson(res, 200, await requireAdmin().learning(actor, await readJson(req, config.bodyLimitBytes)));
  });

  route("GET", "/api/admin/learning/tasks", async (req, res) => {
    const actor = await adminUser(req);
    sendJson(res, 200, await requireAdmin().learningTasks(actor));
  });

  route("POST", "/api/admin/learning/tasks/retry", async (req, res) => {
    const actor = await adminUser(req);
    assertSameOrigin(req, config);
    const { requestId } = await readJson(req, config.bodyLimitBytes);
    const result = await requireAdmin().retryLearningTask(actor, requestId);
    sendJson(res, result.status === "completed" ? 200 : 202, result);
  });

  route("GET", "/api/auth/me", async (req, res) => {
    const user = await requireUser(req);
    sendJson(res, 200, { user: publicUser(user) });
  });

  route("POST", "/api/auth/login", async (req, res) => {
    assertSameOrigin(req, config);
    const body = await readJson(req, config.bodyLimitBytes);
    const session = await auth.login(
      {
        username: typeof body.username === "string" ? body.username : "",
        password: typeof body.password === "string" ? body.password : "",
      },
      requestContext(req, config),
    );
    sendJson(
      res,
      200,
      { user: publicUser(session.user), expiresAt: session.expiresAt.toISOString() },
      withCookie(session.user, session.token, config.sessionTtlSeconds),
    );
  });

  route("POST", "/api/auth/register", async (req, res) => {
    assertSameOrigin(req, config);
    const body = await readJson(req, config.bodyLimitBytes);
    const session = await auth.register(
      {
        inviteCode: typeof body.inviteCode === "string" ? body.inviteCode : "",
        username: typeof body.username === "string" ? body.username : "",
        password: typeof body.password === "string" ? body.password : "",
        displayName: typeof body.displayName === "string" ? body.displayName : undefined,
      },
      requestContext(req, config),
    );
    sendJson(
      res,
      201,
      { user: publicUser(session.user), expiresAt: session.expiresAt.toISOString() },
      withCookie(session.user, session.token, config.sessionTtlSeconds),
    );
  });

  route("POST", "/api/auth/logout", async (req, res) => {
    assertSameOrigin(req, config);
    await auth.logout(sessionToken(req), requestContext(req, config));
    sendJson(res, 200, { ok: true }, { "set-cookie": clearSessionCookie(config) });
  });

  // ---- 积分只读 API（我的消耗） ----
  route("GET", "/api/credits/me", async (req, res) => {
    const user = await requireUser(req);
    const summary = await requireCredits().summary(user.userId);
    sendJson(res, 200, { summary });
  });

  route("POST", "/internal/credits/reserve", async (req, res) => {
    checkBudgetToken(req); const body = await readJson(req, config.bodyLimitBytes);
    const result = await requireBudget().reserve({ userId: String(body.userId ?? ""), tenantId: String(body.tenantId ?? ""), amountCredits: Number(body.amountCredits), idempotencyKey: String(body.idempotencyKey ?? "") });
    sendJson(res, 201, result);
  });
  route("POST", "/internal/credits/settle", async (req, res) => {
    checkBudgetToken(req); const body = await readJson(req, config.bodyLimitBytes);
    sendJson(res, 200, await requireBudget().settle(String(body.reservationId ?? ""), Number(body.actualCredits)));
  });
  route("POST", "/internal/credits/release", async (req, res) => {
    checkBudgetToken(req); const body = await readJson(req, config.bodyLimitBytes);
    sendJson(res, 200, await requireBudget().release(String(body.reservationId ?? "")));
  });

  route("GET", "/api/credits/transactions", async (req, res) => {
    const user = await requireUser(req);
    const url = new URL(req.url ?? "/", "http://local");
    const limit = Number(url.searchParams.get("limit") ?? 50);
    const entries = await requireCredits().ledger(user.userId, Number.isFinite(limit) ? limit : 50);
    sendJson(res, 200, { entries });
  });

  route("POST", "/api/credits/redeem", async (req, res) => {
    assertSameOrigin(req, config);
    const user = await requireUser(req);
    const body = await readJson(req, config.bodyLimitBytes);
    const outcome = await requireCredits().redeem(
      user,
      typeof body.code === "string" ? body.code : "",
      requestContext(req, config).ip,
    );
    sendJson(res, 200, { credits: outcome.credits, summary: outcome.summary });
  });

  // ---- 实例生命周期（TASK-3.3） ----
  route("GET", "/api/instances/me", async (req, res) => {
    const user = await requireUser(req);
    const instance = await requireInstances().getInstance(user.userId);
    sendJson(res, 200, { instance });
  });

  route("POST", "/api/instances/ensure", async (req, res) => {
    assertSameOrigin(req, config);
    const user = await requireUser(req);
    const outcome = await requireInstances().ensureInstance({
      userId: user.userId,
      tenantId: user.tenantId,
    });
    sendJson(res, 200, outcome);
  });

  route("POST", "/api/instances/stop", async (req, res) => {
    assertSameOrigin(req, config);
    const user = await requireUser(req);
    const instance = await requireInstances().stopInstance(user.userId, "user_requested");
    sendJson(res, 200, { instance });
  });

  route("POST", "/api/instances/destroy", async (req, res) => {
    assertSameOrigin(req, config);
    const user = await requireUser(req);
    const destroyed = await requireInstances().destroyInstance(user.userId);
    sendJson(res, 200, { destroyed });
  });

  route("GET", "/api/instances/stats", async (req, res) => {
    const user = await requireUser(req);
    if (user.role !== "admin") throw new AppError("forbidden");
    const stats = await requireInstances().stats();
    sendJson(res, 200, stats);
  });

  // ---- 分发 ----
  const server = createServer((req, res) => {
    void handle(req, res);
  });
  server.on("upgrade", (req, socket, head) => {
    if (proxy?.matchesHost(req.headers.host)) {
      void proxy.handleUpgrade(req, socket, head);
      return;
    }
    socket.destroy();
  });
  // 实例 ensure 可能先排队（默认最多 30s）再冷启动（默认 15s），给足余量。
  server.requestTimeout = 120_000;
  server.headersTimeout = 10_000;
  server.keepAliveTimeout = 5_000;

  // ---- 管理台 / 账号删除（TASK-3.5 / 3.6） ----
  async function handleAdmin(req: IncomingMessage, res: ServerResponse, path: string, url: URL): Promise<boolean> {
    if (path !== "/admin" && !path.startsWith("/admin/") && path !== "/account/delete") return false;
    const method = req.method ?? "GET";

    // Caddy forward_auth 子请求：只有管理员会话能通过，LiteLLM 原生
    // Dashboard 的整条反向代理（子域）挂在这个门后面。这里只回状态码，
    // 不回任何用户信息，避免经由网关日志泄露账号。
    if (path === "/admin/litellm-auth" && method === "GET") {
      const user = await auth.currentUser(sessionToken(req));
      if (!user || user.role !== "admin") {
        res.writeHead(401, { "cache-control": "no-store", "content-length": "0" });
        res.end();
        return true;
      }
      res.writeHead(204, { "cache-control": "no-store" });
      res.end();
      return true;
    }

    if (path === "/admin" && method === "GET") {
      await adminUser(req);
      const service = requireAdmin();
      const [users, summary] = await Promise.all([service.listUsers(200), service.summary()]);
      const flash = adminFlash(url.searchParams.get("ok") ?? url.searchParams.get("error"));
      sendAdminHtml(res, 200, renderAdminPage({ users, ...summary, flash }));
      return true;
    }

    const learningUser = /^\/admin\/users\/([A-Za-z0-9_-]+)\/learning$/.exec(path)?.[1];
    if (learningUser && (method === 'GET' || method === 'POST')) {
      const actor = await adminUser(req);
      const service = requireAdmin();
      if (method === 'POST') {
        assertSameOrigin(req, config);
        const body = learningForm(learningUser,await readForm(req, config.bodyLimitBytes));
        const receipt = await service.learning(actor,body);
        redirect(res, path + '?receipt=' + encodeURIComponent(String(receipt.requestId)));
        return true;
      }
      const report = url.searchParams.get('report');
      const user = await service.getUser(learningUser);
      if (!user) throw new AppError('not_found');
      if (report === 'metrics' || report === 'expiring') {
        const day = url.searchParams.get('day');
        sendJson(res,200,await service.learning(actor,{action:report,userId:user.id,requestId:randomUUID(),...(day && report==='metrics' ? {day} : {})}));
        return true;
      }
      const status = await service.learning(actor,{action:'status',userId:user.id,requestId:randomUUID()});
      const receiptId = url.searchParams.get('receipt');
      const receipt = receiptId ? await service.learning(actor,{action:'receipt',userId:user.id,receiptId,requestId:randomUUID()}) : null;
      sendAdminHtml(res,200,learningPage(user,status,receipt ? String(receipt.requestId) : null));
      return true;
    }

    if (path === "/admin/invites" && method === "GET") {
      await adminUser(req);
      const service = requireAdmin();
      const invites = await service.listInvites(200);
      const flash = adminFlash(url.searchParams.get("ok") ?? url.searchParams.get("error"));
      sendAdminHtml(res, 200, renderAdminInvitesPage({ invites, flash, registerUrl }));
      return true;
    }

    if (path === "/admin/invites" && method === "POST") {
      const user = await adminUser(req);
      assertSameOrigin(req, config);
      const service = requireAdmin();
      const form = await readForm(req, config.bodyLimitBytes);
      const rawUses = (form.get("maxUses") ?? "").trim();
      const rawDays = (form.get("expiresDays") ?? "").trim();
      try {
        const invite = await service.createInvite(
          user,
          {
            note: form.get("note") ?? null,
            maxUses: rawUses === "" ? 1 : Number(rawUses),
            expiresDays: rawDays === "" ? 7 : Number(rawDays),
          },
          requestContext(req, config).ip,
        );
        const invites = await service.listInvites(200);
        sendAdminHtml(res, 200, renderAdminInvitesPage({ invites, invite, flash: adminFlash("invite"), registerUrl }));
      } catch (error) {
        const code = isAppError(error) ? error.code : "internal_error";
        redirect(res, `/admin/invites?error=${encodeURIComponent(code)}`);
      }
      return true;
    }

    const revokeMatch = /^\/admin\/invites\/([A-Za-z0-9_-]+)\/revoke$/.exec(path);
    if (revokeMatch && method === "POST") {
      const user = await adminUser(req);
      assertSameOrigin(req, config);
      const service = requireAdmin();
      try {
        const outcome = await service.revokeInvite(user, revokeMatch[1]!, requestContext(req, config).ip);
        redirect(res, `/admin/invites?ok=${outcome === "revoked" ? "invite_revoked" : "invite_revoked"}`);
      } catch (error) {
        const code = isAppError(error) ? error.code : "internal_error";
        redirect(res, `/admin/invites?error=${encodeURIComponent(code)}`);
      }
      return true;
    }

    if (path === "/admin/instances" && method === "GET") {
      await adminUser(req);
      const service = requireAdmin();
      const list = await service.listInstances();
      const flash = adminFlash(url.searchParams.get("ok") ?? url.searchParams.get("error"));
      sendAdminHtml(res, 200, renderAdminInstancesPage({ instances: list, flash }));
      return true;
    }

    const reclaimMatch = /^\/admin\/instances\/([A-Za-z0-9_-]+)\/reclaim$/.exec(path);
    if (reclaimMatch && method === "POST") {
      const user = await adminUser(req);
      assertSameOrigin(req, config);
      const service = requireAdmin();
      try {
        const outcome = await service.forceReclaimInstance(user, reclaimMatch[1]!, requestContext(req, config).ip);
        if (outcome === "not_found") {
          redirect(res, "/admin/instances?error=not_found");
        } else if (outcome === "not_live") {
          redirect(res, "/admin/instances?error=not_live");
        } else {
          redirect(res, `/admin/instances?ok=${outcome === "destroyed" ? "prewarm_destroyed" : "reclaimed"}`);
        }
      } catch (error) {
        const code = isAppError(error) ? error.code : "internal_error";
        redirect(res, `/admin/instances?error=${encodeURIComponent(code)}`);
      }
      return true;
    }

    if (path === "/admin/usage" && method === "GET") {
      await adminUser(req);
      const service = requireAdmin();
      // 只接受 YYYY-MM-DD；非法值回落到今天，不把任意字符串带进 SQL。
      const requestedDay = url.searchParams.get("day") ?? "";
      const day = /^\d{4}-\d{2}-\d{2}$/.test(requestedDay) ? requestedDay : undefined;
      const [dashboard, creditSettings] = await Promise.all([
        service.usageDashboard(500, day),
        credits ? credits.settings() : Promise.resolve(null),
      ]);
      const flash = adminFlash(url.searchParams.get("ok") ?? url.searchParams.get("error"));
      sendAdminHtml(res, 200, renderAdminUsagePage({
        rows: dashboard.rows,
        totals: dashboard.totals,
        cnyPerCredit: creditSettings?.cnyPerCredit ?? null,
        litellmUiUrl: config.usage.litellmUiUrl || null,
        flash,
      }));
      return true;
    }

    // ── 模型管理（2026-12-04）─────────────────────────────────────
    if (path === "/admin/models" && method === "GET") {
      await adminUser(req);
      const service = requirePlatform();
      const [models, health, summary] = await Promise.all([
        service.listModels(true),
        service.listModelHealth(),
        // 发布确认要说清会重启多少个在线工作台；读不到就显示通用文案。
        admin ? admin.summary().catch(() => null) : Promise.resolve(null),
      ]);
      sendAdminHtml(res, 200, renderAdminModelsPage({
        models,
        builtinText: service.builtinText(),
        builtinImage: service.builtinImage(),
        liveInstances: summary?.liveInstances ?? null,
        health,
        flash: adminFlash(url.searchParams.get("ok") ?? url.searchParams.get("error")),
      }));
      return true;
    }

    if (path === "/admin/models" && method === "POST") {
      const user = await adminUser(req);
      assertSameOrigin(req, config);
      const service = requirePlatform();
      const form = await readForm(req, config.bodyLimitBytes);
      const kind = form.get("kind") === "image" ? "image" : "text";
      try {
        const displayPrice = parseMoneyField(form.get("displayPrice"));
        await service.addModel({
          modelName: (form.get("modelName") ?? "").trim(),
          kind,
          upstreamModel: (form.get("upstreamModel") ?? "").trim(),
          apiBase: (form.get("apiBase") ?? "").trim(),
          apiKey: (form.get("apiKey") ?? "").trim(),
          displayPriceCny: displayPrice ?? 0,
          inputPriceCny: parseMoneyField(form.get("inputPrice")),
          outputPriceCny: parseMoneyField(form.get("outputPrice")),
          contextWindow: parseIntField(form.get("contextWindow")),
          maxTokens: parseIntField(form.get("maxTokens")),
          supportsImage: kind === "image",
        }, user.userId);
        redirect(res, "/admin/models?ok=model_added");
      } catch (error) {
        const code = isAppError(error)
          ? (error.code === "invalid_request" ? "invalid_model" : error.code)
          : "key_sync_failed";
        redirect(res, `/admin/models?error=${encodeURIComponent(code)}`);
      }
      return true;
    }

    // 添加/调整模型时的探测：按管理员填的地址和密钥，问上游有哪些模型 / 做一次最小连通测试。
    // 只回 JSON；密钥只在本次请求的内存里用，不落盘、不进日志、不回显。
    // 调整已有模型时密钥可以留空：填了 modelId 就用服务器上已保存的那把密钥（不会发回浏览器）。
    if ((path === "/admin/models/probe" || path === "/admin/models/test") && method === "POST") {
      const user = await adminUser(req);
      assertSameOrigin(req, config);
      const service = requirePlatform();
      if (!allowProbe(user.userId)) {
        sendJson(res, 429, { ok: false, message: "探测太频繁了，请等一分钟再试。" }, { "cache-control": "no-store" });
        return true;
      }
      const form = await readForm(req, config.bodyLimitBytes);
      const apiBase = (form.get("apiBase") ?? "").trim();
      const modelId = (form.get("modelId") ?? "").trim();
      let apiKey = (form.get("apiKey") ?? "").trim();
      if (!apiKey && modelId && apiBase) apiKey = (await service.readStoredKey(modelId, apiBase)) ?? "";
      const noStore = { "cache-control": "no-store" };
      if (!apiBase || !apiKey) {
        const message = !apiKey && modelId && apiBase
          ? "地址已更改或没有找到这个模型原来的密钥，请重新填写渠道密钥。"
          : "请先填写接口地址和 API Key（渠道密钥）。";
        sendJson(res, 200, { ok: false, message }, noStore);
        return true;
      }
      try {
        if (path === "/admin/models/probe") {
          const found = await listUpstreamModels({ apiBase, apiKey });
          sendJson(res, 200, { ok: true, models: found.models, durationMs: found.durationMs }, noStore);
        } else {
          const result = await testUpstreamModel({
            apiBase,
            apiKey,
            model: (form.get("upstreamModel") ?? "").trim(),
            kind: form.get("kind") === "image" ? "image" : "text",
          });
          sendJson(res, 200, result, noStore);
        }
      } catch (error) {
        // ProbeError 的文案本身就是写给管理员看的；其余错误不外泄细节（更不能带出密钥）。
        const message = error instanceof ProbeError ? error.message : "探测失败了，请稍后再试。";
        sendJson(res, 200, { ok: false, message, code: error instanceof ProbeError ? error.code : "internal" }, noStore);
      }
      return true;
    }

    // 调整已添加的模型：打开带现有配置的编辑页（密钥不回显）。
    const editModelMatch = /^\/admin\/models\/([^/]+)\/edit$/.exec(path);
    if (editModelMatch && method === "GET") {
      await adminUser(req);
      const service = requirePlatform();
      const model = await service.findModel(decodeURIComponent(editModelMatch[1]!));
      if (!model) {
        redirect(res, "/admin/models?error=not_found");
        return true;
      }
      const summary = admin ? await admin.summary().catch(() => null) : null;
      sendAdminHtml(res, 200, renderAdminModelEditPage({
        model,
        usdPerCny: service.usdPerCny(),
        liveInstances: summary?.liveInstances ?? null,
        flash: adminFlash(url.searchParams.get("error")),
      }));
      return true;
    }

    const updateModelMatch = /^\/admin\/models\/([^/]+)\/update$/.exec(path);
    if (updateModelMatch && method === "POST") {
      const user = await adminUser(req);
      assertSameOrigin(req, config);
      const service = requirePlatform();
      const id = decodeURIComponent(updateModelMatch[1]!);
      const form = await readForm(req, config.bodyLimitBytes);
      const kind = form.get("kind") === "image" ? "image" : "text";
      try {
        await service.updateModel(id, {
          modelName: (form.get("modelName") ?? "").trim(),
          kind,
          upstreamModel: (form.get("upstreamModel") ?? "").trim(),
          apiBase: (form.get("apiBase") ?? "").trim(),
          apiKey: (form.get("apiKey") ?? "").trim(),
          displayPriceCny: parseMoneyField(form.get("displayPrice")) ?? 0,
          inputPriceCny: parseMoneyField(form.get("inputPrice")),
          outputPriceCny: parseMoneyField(form.get("outputPrice")),
          contextWindow: parseIntField(form.get("contextWindow")),
          maxTokens: parseIntField(form.get("maxTokens")),
          supportsImage: kind === "image",
        }, user.userId);
        redirect(res, "/admin/models?ok=model_updated");
      } catch (error) {
        const message = error instanceof Error ? error.message : "";
        const code = isAppError(error)
          ? (error.code === "invalid_request"
              ? (message.includes("正在被路由组") ? "model_in_use" : "invalid_model")
              : error.code)
          : "key_sync_failed";
        redirect(res, `/admin/models/${encodeURIComponent(id)}/edit?error=${encodeURIComponent(code)}`);
      }
      return true;
    }

    // 发布失败（例如同步存量密钥时网关抖动）后的重试入口：模型已入库，
    // 只需重新物化 + 刷新实例 + 对齐密钥。
    if (path === "/admin/models/republish" && method === "POST") {
      await adminUser(req);
      assertSameOrigin(req, config);
      const service = requirePlatform();
      try {
        await service.publish();
        redirect(res, "/admin/models?ok=republished");
      } catch (error) {
        const code = isAppError(error) ? error.code : "key_sync_failed";
        redirect(res, `/admin/models?error=${encodeURIComponent(code)}`);
      }
      return true;
    }

    const deleteModelMatch = /^\/admin\/models\/([^/]+)\/delete$/.exec(path);
    if (deleteModelMatch && method === "POST") {
      await adminUser(req);
      assertSameOrigin(req, config);
      const service = requirePlatform();
      try {
        await service.deleteModel(decodeURIComponent(deleteModelMatch[1]!));
        redirect(res, "/admin/models?ok=model_deleted");
      } catch (error) {
        const message = error instanceof Error ? error.message : "";
        const code = isAppError(error)
          ? (error.code === "invalid_request" && message.includes("正在被路由组") ? "model_in_use" : error.code)
          : "internal_error";
        redirect(res, `/admin/models?error=${encodeURIComponent(code)}`);
      }
      return true;
    }

    // ── 路由组（主备 / 渠道池）与渠道体检（2026-12-18）──────────────
    if (path === "/admin/routes" && method === "GET") {
      await adminUser(req);
      const service = requirePlatform();
      const [groups, models, health, summary] = await Promise.all([
        service.listRouteGroups(),
        service.listModels(true),
        service.listModelHealth(),
        admin ? admin.summary().catch(() => null) : Promise.resolve(null),
      ]);
      let flash = adminFlash(url.searchParams.get("ok") ?? url.searchParams.get("error"));
      if (url.searchParams.get("ok") === "health_checked") {
        const checked = Math.max(0, Math.min(500, Number(url.searchParams.get("checked") ?? "0") || 0));
        const bad = Math.max(0, Math.min(checked, Number(url.searchParams.get("bad") ?? "0") || 0));
        flash = checked === 0
          ? { kind: "ok", text: "体检完成：当前没有已添加的模型需要体检。" }
          : {
              kind: bad > 0 ? "err" : "ok",
              text: `体检完成：检查了 ${checked} 个已添加模型，${checked - bad} 个正常，${bad} 个异常。结果见「模型管理」和路由组成员列表。`,
            };
      }
      sendAdminHtml(res, 200, renderAdminRoutesPage({
        groups,
        models,
        builtinText: service.builtinText(),
        builtinImage: service.builtinImage(),
        health,
        liveInstances: summary?.liveInstances ?? null,
        flash,
      }));
      return true;
    }

    // 表单里同名 checkbox（name=member）可重复出现；每个成员的优先级放在 priority:<模型名> 字段里。
    const readRouteMembers = (form: URLSearchParams): Array<{ modelName: string; priority: number }> =>
      form.getAll("member").map((modelName) => {
        const raw = form.get(`priority:${modelName}`);
        const priority = raw === null || raw.trim() === "" ? Number.NaN : Number(raw);
        return { modelName, priority };
      });
    const routeGroupErrorCode = (error: unknown): string => {
      if (isAppError(error)) {
        if (error.code === "not_found") return "not_found";
        if (error.code === "invalid_request") {
          const text = error instanceof Error ? error.message : "";
          if (text.includes("网关")) return "route_gateway_failed";
          if (text.includes("这个名字")) return "route_name_taken";
          return "invalid_route";
        }
        return error.code;
      }
      return "invalid_route";
    };

    if (path === "/admin/routes" && method === "POST") {
      const user = await adminUser(req);
      assertSameOrigin(req, config);
      const service = requirePlatform();
      const form = await readForm(req, config.bodyLimitBytes);
      try {
        await service.createRouteGroup({ name: (form.get("name") ?? "").trim(), members: readRouteMembers(form) }, user.userId);
        redirect(res, "/admin/routes?ok=route_added");
      } catch (error) {
        redirect(res, `/admin/routes?error=${encodeURIComponent(routeGroupErrorCode(error))}`);
      }
      return true;
    }

    if (path === "/admin/routes/health" && method === "POST") {
      const user = await adminUser(req);
      assertSameOrigin(req, config);
      const service = requirePlatform();
      if (!allowProbe(user.userId)) {
        redirect(res, "/admin/routes?error=too_many_probes");
        return true;
      }
      try {
        const result = await service.checkModelsHealth();
        redirect(res, `/admin/routes?ok=health_checked&checked=${result.checked}&bad=${result.bad}`);
      } catch {
        redirect(res, "/admin/routes?error=service_unavailable");
      }
      return true;
    }

    const updateRouteMatch = /^\/admin\/routes\/([^/]+)\/update$/.exec(path);
    if (updateRouteMatch && method === "POST") {
      await adminUser(req);
      assertSameOrigin(req, config);
      const service = requirePlatform();
      const id = decodeURIComponent(updateRouteMatch[1]!);
      const form = await readForm(req, config.bodyLimitBytes);
      try {
        await service.updateRouteGroup(id, { name: "", members: readRouteMembers(form) });
        redirect(res, "/admin/routes?ok=route_updated");
      } catch (error) {
        redirect(res, `/admin/routes?error=${encodeURIComponent(routeGroupErrorCode(error))}`);
      }
      return true;
    }

    const deleteRouteMatch = /^\/admin\/routes\/([^/]+)\/delete$/.exec(path);
    if (deleteRouteMatch && method === "POST") {
      await adminUser(req);
      assertSameOrigin(req, config);
      const service = requirePlatform();
      try {
        await service.deleteRouteGroup(decodeURIComponent(deleteRouteMatch[1]!));
        redirect(res, "/admin/routes?ok=route_deleted");
      } catch (error) {
        redirect(res, `/admin/routes?error=${encodeURIComponent(routeGroupErrorCode(error))}`);
      }
      return true;
    }

    // ---- 商机服务管理 ----
    if (path === "/admin/radar" && method === "GET") {
      await adminUser(req);
      const view = radar ? await radar.adminSummary().catch(() => null) : null;
      const flash = adminFlash(url.searchParams.get("ok") ?? url.searchParams.get("error"));
      const detail = url.searchParams.get("msg");
      sendAdminHtml(res, 200, renderAdminRadarPage(view, radarProvider?.status() ?? null, flash, detail ? detail.slice(0, 600) : null));
      return true;
    }

    // 数据源密钥 / 测试 / 启停：管理员 + 同源；密钥只写不读，审计不含密钥。
    const providerAction = /^\/admin\/radar\/provider(?:\/(test|enable|disable))?$/.exec(path);
    if (providerAction && method === "POST") {
      const user = await adminUser(req);
      assertSameOrigin(req, config);
      if (!radarProvider) {
        redirect(res, "/admin/radar?error=service_unavailable");
        return true;
      }
      const action = providerAction[1] ?? "save";
      const ip = requestContext(req, config).ip;
      try {
        if (action === "save") {
          const form = await readForm(req, config.bodyLimitBytes);
          radarProvider.saveKey(form.get("apiKey") ?? "", user.userId);
          await writeAudit(pool, { actorUserId: user.userId, actorIp: ip, action: "radar.provider_key_saved", targetType: "radar_provider", targetId: "jianyu" });
          redirect(res, "/admin/radar?ok=radar_key_saved");
        } else if (action === "test") {
          const outcome = await radarProvider.test();
          redirect(res, `/admin/radar?${outcome.ok ? "ok=radar_test_ok" : "error=radar_test_failed"}&msg=${encodeURIComponent(outcome.message.slice(0, 600))}`);
        } else {
          radarProvider.setEnabled(action === "enable", user.userId);
          await writeAudit(pool, { actorUserId: user.userId, actorIp: ip, action: action === "enable" ? "radar.provider_enabled" : "radar.provider_disabled", targetType: "radar_provider", targetId: "jianyu" });
          redirect(res, `/admin/radar?ok=${action === "enable" ? "radar_enabled" : "radar_disabled"}`);
        }
      } catch (error) {
        const message = error instanceof Error ? error.message : "操作失败";
        redirect(res, `/admin/radar?error=radar_provider_failed&msg=${encodeURIComponent(message.slice(0, 200))}`);
      }
      return true;
    }

    // ---- 积分与定价（薄积分层 v1） ----
    if (path === "/admin/credits" && method === "GET") {
      await adminUser(req);
      const flash = adminFlash(url.searchParams.get("ok") ?? url.searchParams.get("error"));
      await renderCreditsAdmin(res, flash);
      return true;
    }

    if (path === "/admin/credits/adjust" && method === "POST") {
      const user = await adminUser(req);
      assertSameOrigin(req, config);
      const form = await readForm(req, config.bodyLimitBytes);
      try {
        await requireCredits().adjust(
          user,
          {
            userId: form.get("userId") ?? "",
            deltaCredits: Number(form.get("deltaCredits") ?? 0),
            reason: form.get("reason") ?? "",
          },
          requestContext(req, config).ip,
        );
        redirect(res, "/admin/credits?ok=credits_adjusted");
      } catch (error) {
        const code = isAppError(error) ? error.code : "internal_error";
        const message = isAppError(error) ? error.message : "";
        const flashCode = /负数/.test(message) ? "credits_negative" : code;
        redirect(res, `/admin/credits?error=${encodeURIComponent(flashCode)}`);
      }
      return true;
    }

    // ── 插件管理（2026-12-04）─────────────────────────────────────
    if (path === "/admin/plugins" && method === "GET") {
      await adminUser(req);
      const service = requirePlatform();
      const center = await service.listPluginCenter();
      sendAdminHtml(res, 200, renderAdminPluginsPage({
        center,
        flash: adminFlash(url.searchParams.get("ok") ?? url.searchParams.get("error")),
      }));
      return true;
    }

    if (path === "/admin/plugins/desk-review") {
      const admin = await adminUser(req);
      const pilot = config.instances.deskPilot;
      if (!pilot?.paid || !await desk.bound(pool, pilot, true)) throw new AppError("forbidden");
      if (method === "GET") {
        sendAdminHtml(res, 200, reviewPage);
        return true;
      }
      if (method !== "POST" || !req.headers.origin) throw new AppError("forbidden");
      assertSameOrigin(req, config);
      const result = await deskReview(config, pilot, admin.userId, await readJson(req, 4096));
      sendJson(res, 200, result, { "cache-control": "private, no-store" });
      return true;
    }

    if (path === "/admin/plugins/desk-pilot" && method === "POST") {
      const user = await adminUser(req);
      assertSameOrigin(req, config);
      requirePlatform();
      const pilot = config.instances.deskPilot;
      const boundary = boundaryFrom(req.headers["content-type"]);
      if (!pilot || !boundary || !req.headers.origin) throw new AppError("forbidden");
      const form = parseMultipart(await readBody(req, 21 * 1024 * 1024), boundary);
      const action = form.fields.get("action");
      if (form.fields.get("instance") !== pilot.instance || form.fields.get("sha256") !== pilot.sha) {
        throw new AppError("invalid_request");
      }
      let data: Buffer | null;
      const file = form.files[0];
      if (action === "stage" && form.files.length === 1 && file?.name === "pilotPackage") {
        if (!(await desk.bound(pool, pilot, true))) throw new AppError("forbidden");
        data = file.data;
      } else if (action === "remove" && form.files.length === 0) {
        data = null;
      } else {
        throw new AppError("invalid_request");
      }
      await desk.stage(config, pilot, data, () => writeAudit(pool, {
        actorUserId: user.userId,
        actorIp: requestContext(req, config).ip,
        action: data ? "plugin.uploaded" : "plugin.disabled",
        targetType: "desk_pilot",
        targetId: pilot.instance,
        metadata: { version: pilot.version, sha256: pilot.sha, globalPublish: false },
      }));
      sendJson(res, 200, { staged: Boolean(data), instance: pilot.instance, sha256: pilot.sha, globalPublish: false });
      return true;
    }

    if (path === "/admin/plugins" && method === "POST") {
      const user = await adminUser(req);
      assertSameOrigin(req, config);
      const service = requirePlatform();
      const boundary = boundaryFrom(req.headers["content-type"]);
      if (!boundary) {
        redirect(res, "/admin/plugins?error=plugin_invalid");
        return true;
      }
      try {
        const body = await readBody(req, 21 * 1024 * 1024);
        const form = parseMultipart(body, boundary);
        const file = form.files.find((part) => part.name === "package");
        if (!file) throw new AppError("invalid_request", { message: "请选择插件包。" });
        const info = inspectPluginTarball(file.data);
        if (desk.reserved(info)) throw new AppError("invalid_request");
        const replacesBuiltin = (form.fields.get("replacesBuiltin") ?? "").trim() || null;
        await service.addPlugin({
          packageName: info.packageName,
          version: info.version,
          tarball: file.data,
          originalFilename: file.filename ?? "package.tgz",
          replacesBuiltin,
        }, user.userId);
        await writeAudit(pool, {
          actorUserId: user.userId,
          actorIp: requestContext(req, config).ip,
          action: replacesBuiltin ? "plugin.builtin_replaced" : "plugin.uploaded",
          targetType: replacesBuiltin ? "builtin_plugin" : "plugin",
          targetId: replacesBuiltin || info.packageName,
          metadata: { packageName: info.packageName, version: info.version },
        });
        redirect(res, replacesBuiltin ? "/admin/plugins?ok=plugin_builtin_replaced" : "/admin/plugins?ok=plugin_added");
      } catch (error) {
        const code = isAppError(error) && error.code !== "invalid_request"
          ? error.code
          : "plugin_invalid";
        redirect(res, `/admin/plugins?error=${encodeURIComponent(code)}`);
      }
      return true;
    }

    // ── 插件内容审查与镜像内置插件控制（2026-12-08）──────────────
    const builtinFileMatch = /^\/admin\/plugins\/builtin\/([^/]+)\/file$/.exec(path);
    if (builtinFileMatch && method === "GET") {
      await adminUser(req);
      const service = requirePlatform();
      const packageName = decodePathPart(builtinFileMatch[1]!);
      const file = service.builtinFile(packageName, url.searchParams.get("path") ?? "");
      if (!file || file.kind !== "text" || file.content === undefined) {
        sendJson(res, 404, errorBody(new AppError("not_found")));
        return true;
      }
      sendText(res, 200, file.content);
      return true;
    }

    const uploadedFileMatch = /^\/admin\/plugins\/uploaded\/(pp_[0-9a-f]{16})\/file$/.exec(path);
    if (uploadedFileMatch && method === "GET") {
      await adminUser(req);
      const service = requirePlatform();
      const row = await service.findPlugin(uploadedFileMatch[1]!);
      const tarball = row ? service.pluginTarballPath(row.tarball_file) : null;
      if (!row || !tarball) {
        sendJson(res, 404, errorBody(new AppError("not_found")));
        return true;
      }
      const details = inspectPluginTarballDetails(readFileSync(tarball));
      const file = details.files.find((item) => item.path === (url.searchParams.get("path") ?? ""));
      if (!file || file.kind !== "text" || file.content === undefined) {
        sendJson(res, 404, errorBody(new AppError("not_found")));
        return true;
      }
      sendText(res, 200, file.content);
      return true;
    }

    const builtinDetailMatch = /^\/admin\/plugins\/builtin\/([^/]+)$/.exec(path);
    if (builtinDetailMatch && method === "GET") {
      await adminUser(req);
      const service = requirePlatform();
      const packageName = decodePathPart(builtinDetailMatch[1]!);
      const center = await service.listPluginCenter();
      const state = center.builtin.find((item) => item.packageName === packageName);
      if (!state) throw new AppError("not_found", { message: "没有找到这个镜像内置插件。" });
      const replacement = state.replacedBy
        ? center.uploaded.find((row) => row.package_name === state.replacedBy) ?? null
        : null;
      sendAdminHtml(res, 200, renderAdminBuiltinPluginPage({
        state,
        replacement,
        flash: adminFlash(url.searchParams.get("ok") ?? url.searchParams.get("error")),
      }));
      return true;
    }

    const uploadedDetailMatch = /^\/admin\/plugins\/uploaded\/(pp_[0-9a-f]{16})$/.exec(path);
    if (uploadedDetailMatch && method === "GET") {
      await adminUser(req);
      const service = requirePlatform();
      const row = await service.findPlugin(uploadedDetailMatch[1]!);
      const tarball = row ? service.pluginTarballPath(row.tarball_file) : null;
      if (!row || !tarball) throw new AppError("not_found", { message: "没有找到这个上传插件。" });
      const details = inspectPluginTarballDetails(readFileSync(tarball));
      sendAdminHtml(res, 200, renderAdminUploadedPluginPage({
        row,
        details,
        flash: adminFlash(url.searchParams.get("ok") ?? url.searchParams.get("error")),
      }));
      return true;
    }

    const builtinReplaceMatch = /^\/admin\/plugins\/builtin\/([^/]+)\/replace$/.exec(path);
    if (builtinReplaceMatch && method === "POST") {
      const user = await adminUser(req);
      assertSameOrigin(req, config);
      const service = requirePlatform();
      const packageName = decodePathPart(builtinReplaceMatch[1]!);
      const detailBase = `/admin/plugins/builtin/${encodeURIComponent(packageName)}`;
      const boundary = boundaryFrom(req.headers["content-type"]);
      if (!boundary) {
        redirect(res, `${detailBase}?error=plugin_invalid`);
        return true;
      }
      try {
        const body = await readBody(req, 21 * 1024 * 1024);
        const form = parseMultipart(body, boundary);
        const file = form.files.find((part) => part.name === "package");
        if (!file) throw new AppError("invalid_request", { message: "请选择插件包。" });
        const info = inspectPluginTarball(file.data);
        if (desk.reserved(info)) throw new AppError("invalid_request");
        await service.addPlugin({
          packageName: info.packageName,
          version: info.version,
          tarball: file.data,
          originalFilename: file.filename ?? "package.tgz",
          replacesBuiltin: packageName,
        }, user.userId);
        await writeAudit(pool, {
          actorUserId: user.userId,
          actorIp: requestContext(req, config).ip,
          action: "plugin.builtin_replaced",
          targetType: "builtin_plugin",
          targetId: packageName,
          metadata: { replacement: info.packageName, version: info.version },
        });
        redirect(res, `${detailBase}?ok=plugin_builtin_replaced`);
      } catch (error) {
        const code = isAppError(error) && error.code !== "invalid_request" ? error.code : "plugin_invalid";
        redirect(res, `${detailBase}?error=${encodeURIComponent(code)}`);
      }
      return true;
    }

    const builtinActionMatch = /^\/admin\/plugins\/builtin\/([^/]+)\/(enable|disable)$/.exec(path);
    if (builtinActionMatch && method === "POST") {
      const user = await adminUser(req);
      assertSameOrigin(req, config);
      const service = requirePlatform();
      const packageName = decodePathPart(builtinActionMatch[1]!);
      const enable = builtinActionMatch[2] === "enable";
      try {
        await service.setBuiltinPluginEnabled(packageName, enable, user.userId);
        await writeAudit(pool, {
          actorUserId: user.userId,
          actorIp: requestContext(req, config).ip,
          action: enable ? "plugin.builtin_enabled" : "plugin.builtin_disabled",
          targetType: "builtin_plugin",
          targetId: packageName,
        });
        redirect(res, `/admin/plugins?ok=${enable ? "plugin_builtin_enabled" : "plugin_builtin_disabled"}`);
      } catch (error) {
        const code = isAppError(error) ? error.code : "internal_error";
        redirect(res, `/admin/plugins?error=${encodeURIComponent(code)}`);
      }
      return true;
    }

    if (path === "/admin/credits/redemptions" && method === "POST") {
      const user = await adminUser(req);
      assertSameOrigin(req, config);
      const form = await readForm(req, config.bodyLimitBytes);
      const rawDays = (form.get("expiresDays") ?? "").trim();
      try {
        const created = await requireCredits().createRedemptionCodes(
          user,
          {
            credits: Number(form.get("credits") ?? 0),
            count: Number(form.get("count") ?? 1),
            note: form.get("note") ?? null,
            expiresDays: rawDays === "" ? null : Number(rawDays),
          },
          requestContext(req, config).ip,
        );
        await renderCreditsAdmin(res, adminFlash("redemption_batch"), created);
      } catch (error) {
        const code = isAppError(error) ? error.code : "internal_error";
        redirect(res, `/admin/credits?error=${encodeURIComponent(code)}`);
      }
      return true;
    }

    const pluginActionMatch = /^\/admin\/plugins\/(pp_[0-9a-f]{16})\/(enable|disable|delete)$/.exec(path);
    if (pluginActionMatch && method === "POST") {
      const user = await adminUser(req);
      assertSameOrigin(req, config);
      const service = requirePlatform();
      const [, pluginId, action] = pluginActionMatch;
      try {
        if (action === "delete") {
          await service.deletePlugin(pluginId!);
          await writeAudit(pool, {
            actorUserId: user.userId,
            actorIp: requestContext(req, config).ip,
            action: "plugin.deleted",
            targetType: "plugin",
            targetId: pluginId!,
          });
          redirect(res, "/admin/plugins?ok=plugin_deleted");
        } else {
          await service.setPluginEnabled(pluginId!, action === "enable");
          await writeAudit(pool, {
            actorUserId: user.userId,
            actorIp: requestContext(req, config).ip,
            action: action === "enable" ? "plugin.enabled" : "plugin.disabled",
            targetType: "plugin",
            targetId: pluginId!,
          });
          redirect(res, `/admin/plugins?ok=${action === "enable" ? "plugin_enabled" : "plugin_disabled"}`);
        }
      } catch (error) {
        const code = isAppError(error) ? error.code : "internal_error";
        redirect(res, `/admin/plugins?error=${encodeURIComponent(code)}`);
      }
      return true;
    }

    const revokeRedemptionMatch = /^\/admin\/credits\/redemptions\/([A-Za-z0-9_-]+)\/revoke$/.exec(path);
    if (revokeRedemptionMatch && method === "POST") {
      const user = await adminUser(req);
      assertSameOrigin(req, config);
      try {
        await requireCredits().revokeRedemption(user, revokeRedemptionMatch[1]!, requestContext(req, config).ip);
        redirect(res, "/admin/credits?ok=redemption_revoked");
      } catch (error) {
        const code = isAppError(error) ? error.code : "internal_error";
        redirect(res, `/admin/credits?error=${encodeURIComponent(code)}`);
      }
      return true;
    }

    if (path === "/admin/credits/pricing" && method === "POST") {
      const user = await adminUser(req);
      assertSameOrigin(req, config);
      const form = await readForm(req, config.bodyLimitBytes);
      try {
        const result = await requireCredits().updatePricing(
          user,
          parsePricingForm(form),
          requestContext(req, config).ip,
        );
        if (result.sync && result.sync.status === "failed") {
          redirect(res, "/admin/credits?error=pricing_sync_failed");
        } else {
          redirect(res, "/admin/credits?ok=pricing_saved");
        }
      } catch (error) {
        const code = isAppError(error) ? error.code : "internal_error";
        redirect(res, `/admin/credits?error=${encodeURIComponent(code)}`);
      }
      return true;
    }

    if (path === "/admin/credits/apply-gateway" && method === "POST") {
      const user = await adminUser(req);
      assertSameOrigin(req, config);
      const form = await readForm(req, config.bodyLimitBytes);
      if (form.get("confirmRestart") !== "on") {
        redirect(res, "/admin/credits?error=invalid_request");
        return true;
      }
      try {
        const result = await requireCredits().applyGatewayConfig(user, requestContext(req, config).ip);
        redirect(res, `/admin/credits?${result.ok ? "ok=gateway_applied" : "error=gateway_failed"}`);
      } catch (error) {
        const code = isAppError(error) ? error.code : "internal_error";
        redirect(res, `/admin/credits?error=${encodeURIComponent(code)}`);
      }
      return true;
    }

    const confirmMatch = /^\/admin\/users\/([A-Za-z0-9_-]+)\/delete$/.exec(path);
    if (confirmMatch && method === "GET") {
      await adminUser(req);
      const service = requireAdmin();
      const target = await service.getUser(confirmMatch[1]!);
      if (!target) {
        sendAdminHtml(res, 404, renderSimplePage("账号不存在", "这个账号已经不存在或已被删除。"));
      } else if (target.role === "admin") {
        sendAdminHtml(res, 403, renderAdminForbidden());
      } else {
        sendAdminHtml(res, 200, renderDeleteConfirmPage({
          target: { id: target.id, username: target.username, displayName: target.displayName },
          self: false,
        }));
      }
      return true;
    }

    const actionMatch = /^\/admin\/users\/([A-Za-z0-9_-]+)\/(disable|enable|delete|promote|demote)$/.exec(path);
    if (actionMatch && method === "POST") {
      const user = await adminUser(req);
      assertSameOrigin(req, config);
      const service = requireAdmin();
      const [, targetId, action] = actionMatch;
      try {
        if (action === "delete") {
          const result = await service.deleteUser(user, targetId!, "admin", requestContext(req, config).ip);
          redirect(res, result.learningPending ? "/admin?ok=deleted_pending" : "/admin?ok=deleted");
        } else if (action === "promote" || action === "demote") {
          await service.setRole(user, targetId!, action === "promote" ? "admin" : "user", requestContext(req, config).ip);
          redirect(res, `/admin?ok=${action === "promote" ? "promoted" : "demoted"}`);
        } else {
          const pending = await service.setDisabled(user, targetId!, action === "disable", requestContext(req, config).ip);
          redirect(res, `/admin?ok=${action === "disable" ? "disabled" : "enabled"}${pending ? "_pending" : ""}`);
        }
      } catch (error) {
        const code = isAppError(error) ? error.code : "internal_error";
        redirect(res, `/admin?error=${encodeURIComponent(code)}`);
      }
      return true;
    }

    if (path === "/account/delete" && method === "GET") {
      const user = await requireUser(req);
      sendAdminHtml(res, 200, renderDeleteConfirmPage({
        target: { id: user.userId, username: user.username, displayName: user.displayName },
        self: true,
      }));
      return true;
    }

    if (path === "/account/delete" && method === "POST") {
      const user = await requireUser(req);
      assertSameOrigin(req, config);
      const service = requireAdmin();
      try {
        const result = await service.deleteUser(user, user.userId, "self", requestContext(req, config).ip);
        sendAdminHtml(res, 200, renderAccountDeletedPage(result.learningPending), { "set-cookie": clearSessionCookie(config) });
      } catch (error) {
        const code = isAppError(error) ? error.code : "internal_error";
        sendAdminHtml(res, code === "forbidden" ? 403 : 503, renderSimplePage(
          "删除没有完成",
          "账号删除可能已开始，请联系管理员核对并继续清理。",
        ));
      }
      return true;
    }

    return false;
  }

  /**
   * 内网分发接口（2026-12-04）：实例启动时拉 catalog、下载插件包。
   * 只认 Bearer 分发令牌；未配置令牌时整段 404，不暴露任何内容。
   */
  function distributionAuthorized(req: IncomingMessage, expected = config.platform.token): boolean {
    if (!expected) return false;
    const header = req.headers.authorization ?? "";
    const supplied = header.startsWith("Bearer ") ? header.slice(7) : "";
    const a = Buffer.from(supplied);
    const b = Buffer.from(expected);
    return a.length === b.length && timingSafeEqual(a, b);
  }

  async function handleInternal(
    req: IncomingMessage,
    res: ServerResponse,
    path: string,
  ): Promise<boolean> {
    if (!path.startsWith("/internal/")) return false;
    // /internal/credits/*（预算 reserve/settle/release）走主路由表，
    // 由 x-yx-budget-token 独立鉴权——与平台分发令牌是两套语义，此处放行。
    if (path.startsWith("/internal/credits/")) return false;
    const configured = config.instances.deskPilot;
    if (path === "/internal/desk-paid") {
      res.setHeader("cache-control", "no-store");
      if (!configured?.paid || req.method !== "POST" || !distributionAuthorized(req, configured.paid.billing)) {
        sendJson(res, 404, {});
        return true;
      }
      try {
        const body = await readJson(req, 2048);
        sendJson(res, 200, await readBilling(config, pool, configured, body));
      } catch {
        sendJson(res, 503, {});
      }
      return true;
    }
    const pilot = configured && desk.scopedToken(req.headers.authorization, configured) ? configured : null;
    const profile = config.instances.production;
    const production = profile && distributionAuthorized(req, profile.catalogToken) ? profile : null;
    const reader = config.instances.platformConfigToken !== config.platform.token &&
      distributionAuthorized(req, config.instances.platformConfigToken);
    const allowed = production || reader ? req.method === "GET" : pilot
      ? req.method === "GET" && await desk.bound(pool, pilot)
      : distributionAuthorized(req);
    if (!allowed) {
      sendJson(res, 404, errorBody(new AppError("not_found")));
      return true;
    }
    if (!platform) {
      sendJson(res, 503, errorBody(new AppError("service_unavailable")));
      return true;
    }
    const method = req.method ?? "GET";
    if (path === "/internal/instance-pricing" && method === "GET") {
      // Same user-visible model prices as the browser, behind instance distribution authentication.
      const { imageModels } = await requireCredits().userPricing();
      sendJson(res, 200, { imageModels }, { "cache-control": "no-store" });
      return true;
    }
    const pluginMatch = /^\/internal\/plugins\/(pp_[0-9a-f]{16})\.tgz$/.exec(path);
    if (production) {
      if (path !== "/internal/instance-config" && !pluginMatch) throw new AppError("not_found");
      const published = platform.readCatalog();
      if (!published) throw new AppError("service_unavailable");
      const result = await productionDistribution(production, published, platform, config.platform.internalBaseUrl, pluginMatch?.[1]);
      if (!pluginMatch) {
        sendJson(res, 200, result.catalog, { "cache-control": "private, no-store" });
      } else {
        if (!result.bytes) throw new AppError("not_found");
        const headers = { "content-type": "application/gzip", "cache-control": "private, no-store", "content-length": String(result.bytes.length) };
        applySecurityHeaders(headers, config);
        res.writeHead(200, headers);
        res.end(result.bytes);
      }
      return true;
    }
    const pilotDownload = pilot && (pluginMatch || path === desk.downloadPath(pilot));
    if (method === "GET" && (path === "/internal/instance-config" || pilotDownload || (reader && pluginMatch))) {
      const catalog = platform.readCatalog() ?? (await platform.materialize());
      const choice = pilot ? desk.candidate(config, pilot, catalog) : null;
      // Once the reader is separated, do not silently downgrade the bound
      // workbench to the global plugin if its pinned package is unavailable.
      if (pilot && config.instances.platformConfigToken !== config.platform.token && !choice) {
        throw new AppError(pilotDownload ? "not_found" : "service_unavailable");
      }
      const visible = choice?.catalog ?? catalog;
      if (path === "/internal/instance-config") {
        sendJson(res, 200, visible, { "cache-control": "private, no-store" });
        return true;
      }
      if (choice && path === choice.path) {
        const headers = { "content-type": "application/gzip", "cache-control": "private, no-store", "content-length": String(choice.bytes.length) };
        applySecurityHeaders(headers, config);
        res.writeHead(200, headers);
        res.end(choice.bytes);
        return true;
      }
      if (!pluginMatch || !visible.plugins.some(plugin => plugin.url === config.platform.internalBaseUrl + path)) {
        sendJson(res, 404, errorBody(new AppError("not_found")));
        return true;
      }
    }
    if (pluginMatch && method === "GET") {
      const row = await platform.findPlugin(pluginMatch[1]!);
      const file = row ? platform.pluginTarballPath(row.tarball_file) : null;
      if (!row || !file) {
        sendJson(res, 404, errorBody(new AppError("not_found")));
        return true;
      }
      const stat = statSync(file);
      const headers: Record<string, string> = {
        "content-type": "application/gzip",
        "content-length": String(stat.size),
        "content-disposition": `attachment; filename="${row.package_name}-${row.version}.tgz"`,
        "cache-control": "no-store",
      };
      applySecurityHeaders(headers, config);
      res.writeHead(200, headers);
      createReadStream(file).pipe(res);
      return true;
    }
    sendJson(res, 404, errorBody(new AppError("not_found")));
    return true;
  }

  async function handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const url = new URL(req.url ?? "/", "http://local");
    const path = url.pathname;
    const startedAt = Date.now();
    try {
      // 实例子域名的所有路径都交给代理；Spawner 自己的路由不受影响。
      if (proxy?.matchesHost(req.headers.host)) {
        await proxy.handleHttp(req, res);
        return;
      }
      // 实例 Agent 工具的 photo-deck 中继：租户 JWT 鉴权，必须在 handleInternal 之前
      //（/internal/* 默认要求平台分发令牌，实例不持有）。
      if (await servePhotoDeckRelay(config.photoDeckUpstream, config.photoDeckInternalSecret, config.instances, req, res)) return;
      if (await handleInternal(req, res, path)) return;
      if (await handleAdmin(req, res, path, url)) return;
      const handler = routes.get(`${req.method ?? "GET"} ${path}`);
      if (handler) {
        await handler(req, res);
        return;
      }
      // HEAD 与 GET 同语义（Node 会丢弃 body）。
      if (req.method === "HEAD") {
        const getHandler = routes.get(`GET ${path}`);
        if (getHandler) {
          await getHandler(req, res);
          return;
        }
      }
      if (path.startsWith("/api/")) {
        sendJson(res, 404, errorBody(new AppError("not_found")));
      } else {
        sendHtml(res, 404, renderSimplePage("页面不存在", "你访问的页面不存在或已移动。", requestTheme(req)), {});
      }
    } catch (error) {
      const appError = isAppError(error) ? error : new AppError("internal_error");
      if (!isAppError(error)) {
        const kind = error instanceof Error ? error.name : "UnknownError";
        // 错误消息可能带上游返回内容；只记类名，且整行仍过脱敏。
        logger(`[http] ${req.method ?? "GET"} ${redactUrl(req.url)} 未处理异常 kind=${kind}`);
      }
      if (res.headersSent) {
        res.end();
        return;
      }
      if (path.startsWith("/api/")) {
        sendJson(res, appError.status, errorBody(appError), retryAfterHeader(appError));
      } else if (appError.code === "unauthenticated") {
        themeRedirect(req, res, "/login");
      } else if (path.startsWith("/admin") && appError.code === "forbidden") {
        sendAdminHtml(res, 403, renderAdminForbidden());
      } else {
        const title = appError.status === 429 ? "请稍后再试" : "操作没有完成";
        sendHtml(res, appError.status, renderSimplePage(title, friendlyError(appError.code) ?? appError.message, requestTheme(req)), retryAfterHeader(appError));
      }
    } finally {
      // 访问日志：只写方法、脱敏路径、状态与耗时；请求头/请求体不落盘。
      logger.event({
        event: "spawner_request",
        method: req.method ?? "GET",
        path: redactUrl(req.url),
        status: res.headersSent ? res.statusCode : 0,
        duration_ms: Date.now() - startedAt,
        kind: proxy?.matchesHost(req.headers.host) ? "instance" : "spawner",
      });
    }
  }

  async function close(): Promise<void> {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }

  return { server, auth, instances, proxy, admin, credits, close };
}

function parseMoneyField(raw: string | null | undefined): number | undefined {
  const value = (raw ?? "").trim();
  if (!value) return undefined;
  const parsed = Number(value);
  if (!Number.isFinite(parsed) || parsed < 0) {
    throw new AppError("invalid_request", { message: "单价必须是非负数字。" });
  }
  return parsed;
}

function parseIntField(raw: string | null | undefined): number | undefined {
  const value = (raw ?? "").trim();
  if (!value) return undefined;
  const parsed = Number(value);
  if (!Number.isInteger(parsed) || parsed <= 0) {
    throw new AppError("invalid_request", { message: "上下文窗口/最大输出必须是正整数。" });
  }
  return parsed;
}

function publicUser(user: SessionUser): {
  id: string;
  tenantId: string;
  username: string;
  displayName: string | null;
  role: "user" | "admin";
} {
  return {
    id: user.userId,
    tenantId: user.tenantId,
    username: user.username,
    displayName: user.displayName,
    role: user.role,
  };
}
