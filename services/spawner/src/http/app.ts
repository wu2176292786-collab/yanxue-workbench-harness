/**
 * Spawner HTTP 入口（TASK-3.1/3.2）。
 *
 * 路由清单（其余路径返回 404）：
 *   GET  /healthz                 存活 + 数据库连通性（不泄露细节）
 *   GET  /                        已登录 → 账户页；否则 303 /login
 *   GET  /login /register /privacy  纯 HTML 页面（无脚本）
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
import {
  adminFlash,
  renderAccountDeletedPage,
  renderAdminForbidden,
  renderAdminInstancesPage,
  renderAdminInvitesPage,
  renderAdminPage,
  renderAdminUsagePage,
  renderDeleteConfirmPage,
} from "./admin-pages.ts";
import { clearSessionCookie, parseCookies, sessionCookie } from "./cookies.ts";
import {
  ACCOUNT_CSP,
  applySecurityHeaders,
  assertSameOrigin,
  HTML_CSP,
  readForm,
  readJson,
  requestContext,
} from "./request.ts";
import {
  friendlyError,
  renderHomePage,
  renderLoginPage,
  renderPrivacyPage,
  renderRegisterPage,
  renderSimplePage,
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
  close(): Promise<void>;
}

type Handler = (req: IncomingMessage, res: ServerResponse) => Promise<void>;

export function createApp(deps: AppDeps): SpawnerApp {
  const { config, pool } = deps;
  const instances = deps.instances ?? null;
  const proxy = deps.proxy ?? null;
  const admin = deps.admin ?? null;
  const auth = deps.auth ?? new AuthService(pool, config);
  const logger = createSafeLogger(deps.logger ?? ((line) => console.log(line)));
  const routes = new Map<string, Handler>();

  function route(method: string, path: string, handler: Handler): void {
    routes.set(`${method} ${path}`, handler);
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

  function redirect(res: ServerResponse, location: string, extraHeaders: Record<string, string> = {}): void {
    const headers: Record<string, string> = { location, ...extraHeaders };
    applySecurityHeaders(headers, config);
    res.writeHead(303, headers);
    res.end();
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

  function sendAdminHtml(res: ServerResponse, status: number, html: string, extra: Record<string, string> = {}): void {
    sendHtml(res, status, html, { "cache-control": "no-store", ...extra });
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
    const user = await auth.currentUser(sessionToken(req));
    if (user) return redirect(res, "/");
    sendHtml(res, 200, renderLoginPage({ errorCode: url.searchParams.get("error") }));
  });

  route("GET", "/register", async (req, res) => {
    const url = new URL(req.url ?? "/register", "http://local");
    const user = await auth.currentUser(sessionToken(req));
    if (user) return redirect(res, "/");
    sendHtml(res, 200, renderRegisterPage({ errorCode: url.searchParams.get("error") }));
  });

  route("GET", "/privacy", async (_req, res) => {
    sendHtml(res, 200, renderPrivacyPage());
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
    if (!user) return redirect(res, "/login");
    const view = await homeInstanceView(user);
    // 账号页是唯一允许内联脚本的页面（等待/加载态轮询同源 API），
    // 用放宽的 ACCOUNT_CSP；其余页面仍是严格无脚本 CSP。
    sendHtml(res, 200, renderHomePage(user, view), { "content-security-policy": ACCOUNT_CSP });
  });

  // 无 JavaScript 环境下的表单兜底：同步创建/复用实例后回到账号页。
  route("POST", "/instance/ensure", async (req, res) => {
    assertSameOrigin(req, config);
    const user = await requireUser(req);
    await requireInstances().ensureInstance({ userId: user.userId, tenantId: user.tenantId });
    redirect(res, "/");
  });

  // ---- 表单流程 ----
  route("POST", "/login", async (req, res) => {
    assertSameOrigin(req, config);
    let form: URLSearchParams;
    try {
      form = await readForm(req, config.bodyLimitBytes);
    } catch (error) {
      const code = isAppError(error) ? error.code : "invalid_request";
      return redirect(res, `/login?error=${encodeURIComponent(code)}`);
    }
    try {
      const session = await auth.login(
        {
          username: form.get("username") ?? "",
          password: form.get("password") ?? "",
        },
        requestContext(req, config),
      );
      redirect(res, "/", withCookie(session.user, session.token, config.sessionTtlSeconds));
    } catch (error) {
      const appError = isAppError(error) ? error : new AppError("internal_error");
      redirect(res, `/login?error=${encodeURIComponent(appError.code)}`);
    }
  });

  route("POST", "/register", async (req, res) => {
    assertSameOrigin(req, config);
    let form: URLSearchParams;
    try {
      form = await readForm(req, config.bodyLimitBytes);
    } catch (error) {
      const code = isAppError(error) ? error.code : "invalid_request";
      return redirect(res, `/register?error=${encodeURIComponent(code)}`);
    }
    try {
      const session = await auth.register(
        {
          inviteCode: form.get("inviteCode") ?? "",
          username: form.get("username") ?? "",
          password: form.get("password") ?? "",
          displayName: form.get("displayName") ?? undefined,
        },
        requestContext(req, config),
      );
      redirect(res, "/", withCookie(session.user, session.token, config.sessionTtlSeconds));
    } catch (error) {
      const appError = isAppError(error) ? error : new AppError("internal_error");
      redirect(res, `/register?error=${encodeURIComponent(appError.code)}`);
    }
  });

  route("POST", "/logout", async (req, res) => {
    assertSameOrigin(req, config);
    await auth.logout(sessionToken(req), requestContext(req, config));
    redirect(res, "/login", { "set-cookie": clearSessionCookie(config) });
  });

  // ---- JSON API ----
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
      const user = await adminUser(req);
      const service = requireAdmin();
      const [users, summary] = await Promise.all([service.listUsers(200), service.summary()]);
      const flash = adminFlash(url.searchParams.get("ok") ?? url.searchParams.get("error"));
      sendAdminHtml(res, 200, renderAdminPage({ users, ...summary, flash }));
      return true;
    }

    if (path === "/admin/invites" && method === "GET") {
      await adminUser(req);
      const service = requireAdmin();
      const invites = await service.listInvites(200);
      const flash = adminFlash(url.searchParams.get("ok") ?? url.searchParams.get("error"));
      sendAdminHtml(res, 200, renderAdminInvitesPage({ invites, flash }));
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
        sendAdminHtml(res, 200, renderAdminInvitesPage({ invites, invite, flash: adminFlash("invite") }));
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
      const dashboard = await service.usageDashboard(500);
      const flash = adminFlash(url.searchParams.get("ok") ?? url.searchParams.get("error"));
      sendAdminHtml(res, 200, renderAdminUsagePage({
        rows: dashboard.rows,
        totals: dashboard.totals,
        litellmUiUrl: config.usage.litellmUiUrl || null,
        flash,
      }));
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

    const actionMatch = /^\/admin\/users\/([A-Za-z0-9_-]+)\/(disable|enable|delete)$/.exec(path);
    if (actionMatch && method === "POST") {
      const user = await adminUser(req);
      assertSameOrigin(req, config);
      const service = requireAdmin();
      const [, targetId, action] = actionMatch;
      try {
        if (action === "delete") {
          await service.deleteUser(user, targetId!, "admin", requestContext(req, config).ip);
          redirect(res, "/admin?ok=deleted");
        } else {
          await service.setDisabled(user, targetId!, action === "disable", requestContext(req, config).ip);
          redirect(res, `/admin?ok=${action === "disable" ? "disabled" : "enabled"}`);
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
        await service.deleteUser(user, user.userId, "self", requestContext(req, config).ip);
        sendAdminHtml(res, 200, renderAccountDeletedPage(), { "set-cookie": clearSessionCookie(config) });
      } catch (error) {
        const code = isAppError(error) ? error.code : "internal_error";
        sendAdminHtml(res, code === "forbidden" ? 403 : 503, renderSimplePage(
          "删除没有完成",
          "数据仍保留在系统中，请稍后重试或联系管理员。",
        ));
      }
      return true;
    }

    return false;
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
        sendHtml(res, 404, renderSimplePage("页面不存在", "你访问的页面不存在或已移动。"), {});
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
        redirect(res, "/login");
      } else if (path.startsWith("/admin") && appError.code === "forbidden") {
        sendAdminHtml(res, 403, renderAdminForbidden());
      } else {
        const title = appError.status === 429 ? "请稍后再试" : "操作没有完成";
        sendHtml(res, appError.status, renderSimplePage(title, friendlyError(appError.code) ?? appError.message), retryAfterHeader(appError));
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

  return { server, auth, instances, proxy, admin, close };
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
