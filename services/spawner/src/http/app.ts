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
 *
 * 本文件是组合根：具体路由按域注册在 ./routes/*。
 */

import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import type { Pool } from "pg";
import type { SpawnerConfig } from "../config.ts";
import { AppError, errorBody, isAppError } from "../errors.ts";
import { redactUrl, type LogSink } from "../../../shared/log-redact.ts";
import { AuthService } from "../auth/service.ts";
import type { InstanceManager } from "../instances/manager.ts";
import type { InstanceProxy } from "../proxy/instance-proxy.ts";
import type { AdminService } from "../admin/service.ts";
import type { PlatformService } from "../platform/service.ts";
import type { CreditsService } from "../credits/service.ts";
import type { CreditBudgetService } from "../credits/budget.ts";
import type { RadarService } from "../radar/service.ts";
import type { RadarProviderHolder } from "../radar/provider-store.ts";
import type { RadarRemote } from "../radar-remote.ts";
import { servePhotoDeckRelay } from "../photo-deck/relay.ts";
import { renderAdminForbidden } from "./admin-pages.ts";
import { friendlyError, renderSimplePage } from "./pages.ts";
import { HttpRuntime } from "./runtime.ts";
import { PublicRoutes } from "./routes/public.ts";
import { AdminRoutes } from "./routes/admin.ts";
import { InternalRoutes } from "./routes/internal.ts";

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
  radarRemote?: RadarRemote | null;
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

export function createApp(deps: AppDeps): SpawnerApp {
  const rt = new HttpRuntime(deps);
  PublicRoutes.register(rt);

  async function handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const url = new URL(req.url ?? "/", "http://local");
    const path = url.pathname;
    const startedAt = Date.now();
    try {
      if (rt.proxy?.matchesHost(req.headers.host)) {
        await rt.proxy.handleHttp(req, res);
        return;
      }
      if (await servePhotoDeckRelay(rt.config.photoDeckUpstream, rt.config.photoDeckInternalSecret, rt.config.instances, req, res)) return;
      if (await InternalRoutes.handle(rt, req, res, path)) return;
      if (await AdminRoutes.handle(rt, req, res, path, url)) return;
      const handler = rt.routes.get(`${req.method ?? "GET"} ${path}`);
      if (handler) {
        await handler(req, res);
        return;
      }
      if (req.method === "HEAD") {
        const getHandler = rt.routes.get(`GET ${path}`);
        if (getHandler) {
          await getHandler(req, res);
          return;
        }
      }
      if (path.startsWith("/api/")) {
        rt.sendJson(res, 404, errorBody(new AppError("not_found")));
      } else {
        rt.sendHtml(res, 404, renderSimplePage("页面不存在", "你访问的页面不存在或已移动。", rt.requestTheme(req)), {});
      }
    } catch (error) {
      const appError = isAppError(error) ? error : new AppError("internal_error");
      if (!isAppError(error)) {
        const kind = error instanceof Error ? error.name : "UnknownError";
        rt.logger(`[http] ${req.method ?? "GET"} ${redactUrl(req.url)} 未处理异常 kind=${kind}`);
      }
      if (res.headersSent) {
        res.end();
        return;
      }
      if (path.startsWith("/api/")) {
        rt.sendJson(res, appError.status, errorBody(appError), rt.retryAfterHeader(appError));
      } else if (appError.code === "unauthenticated") {
        rt.themeRedirect(req, res, "/login");
      } else if (path.startsWith("/admin") && appError.code === "forbidden") {
        rt.sendAdminHtml(res, 403, renderAdminForbidden());
      } else {
        const title = appError.status === 429 ? "请稍后再试" : "操作没有完成";
        rt.sendHtml(res, appError.status, renderSimplePage(title, friendlyError(appError.code) ?? appError.message, rt.requestTheme(req)), rt.retryAfterHeader(appError));
      }
    } finally {
      rt.logger.event({
        event: "spawner_request",
        method: req.method ?? "GET",
        path: redactUrl(req.url),
        status: res.headersSent ? res.statusCode : 0,
        duration_ms: Date.now() - startedAt,
        kind: rt.proxy?.matchesHost(req.headers.host) ? "instance" : "spawner",
      });
    }
  }

  const server = createServer((req, res) => {
    void handle(req, res);
  });
  server.on("upgrade", (req, socket, head) => {
    if (rt.proxy?.matchesHost(req.headers.host)) {
      void rt.proxy.handleUpgrade(req, socket, head);
      return;
    }
    socket.destroy();
  });
  server.requestTimeout = 120_000;
  server.headersTimeout = 10_000;
  server.keepAliveTimeout = 5_000;

  async function close(): Promise<void> {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }

  return {
    server,
    auth: rt.auth,
    instances: rt.instances,
    proxy: rt.proxy,
    admin: rt.admin,
    credits: rt.credits,
    close,
  };
}
