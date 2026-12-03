/**
 * 实例反向代理（TASK-3.4，契约 1 §10 / DECISIONS D1 方式 B）。
 *
 * 职责：
 *   1. 按公开 authority（i-<id>.<domain>）找到实例并校验「本人」；
 *   2. 浏览器只带 Spawner 自己的会话 Cookie；Harness 的页面/API Cookie 由
 *      Spawner 在服务端换取并注入，浏览器永远看不到 launch token 或实例 Cookie；
 *   3. HTTP 走 pageCookie；每条 WebSocket 升级单独 `/connect` 换一条 apiCookie；
 *   4. 删除浏览器同名 Cookie 与上游 Set-Cookie，Host/Origin 保持公开 authority；
 *   5. 流式（SSE/分块）边收边发；WS 双向 TCP 转发，不缓冲。
 *
 * token / Cookie 只在内存中流转，日志只记实例 ID、路径与方法。
 */

import { request as httpRequest, type IncomingMessage, type ServerResponse } from "node:http";
import type { Duplex } from "node:stream";
import type { Pool } from "pg";
import { createRedactingLogger } from "../../../shared/log-redact.ts";
import type { SpawnerConfig } from "../config.ts";
import type { AuthService } from "../auth/service.ts";
import type { SessionUser } from "../auth/sessions.ts";
import { AppError, isAppError } from "../errors.ts";
import { parseCookies } from "../http/cookies.ts";
import { InstancesRepository, type InstanceRow } from "../instances/repository.ts";
import type { InstanceManager, RuntimeSessionView } from "../instances/manager.ts";

const HOP_BY_HOP = new Set([
  "connection",
  "keep-alive",
  "proxy-authenticate",
  "proxy-authorization",
  "te",
  "trailer",
  "transfer-encoding",
  "upgrade",
]);

const REQUEST_SKIP = new Set([
  ...HOP_BY_HOP,
  "host",
  "cookie",
  // 代理不做压缩转发：避免上游压缩与再编码，SSE 也能保持逐块可读。
  "accept-encoding",
]);

const RESPONSE_SKIP = new Set([...HOP_BY_HOP, "set-cookie"]);

export interface InstanceProxyDeps {
  config: SpawnerConfig;
  pool: Pool;
  auth: AuthService;
  manager: InstanceManager;
  repo?: InstancesRepository;
  logger?: (line: string) => void;
}

interface ReadyInstance {
  row: InstanceRow;
  session: RuntimeSessionView;
}

function normalizeAuthority(authority: string): string {
  try {
    const url = new URL(`http://${authority}`);
    const port = url.port && url.port !== "80" && url.port !== "443" ? `:${url.port}` : "";
    return `${url.hostname.toLowerCase()}${port}`;
  } catch {
    return authority.trim().toLowerCase();
  }
}

function hostnameOf(rawHost: string | undefined): string | null {
  if (!rawHost) return null;
  try {
    return new URL(`http://${rawHost}`).hostname.toLowerCase();
  } catch {
    return null;
  }
}

function statusText(status: number): string {
  if (status === 403) return "Forbidden";
  if (status === 404) return "Not Found";
  if (status === 429) return "Too Many Requests";
  if (status === 503) return "Service Unavailable";
  return "Bad Gateway";
}

function writePlain(res: ServerResponse, status: number, body: string, extra: Record<string, string> = {}): void {
  const payload = Buffer.from(body, "utf8");
  res.writeHead(status, {
    "content-type": "text/html; charset=utf-8",
    "content-length": String(payload.length),
    "cache-control": "no-store",
    ...extra,
  });
  res.end(payload);
}

export class InstanceProxy {
  private readonly config: SpawnerConfig;
  private readonly auth: AuthService;
  private readonly manager: InstanceManager;
  private readonly repo: InstancesRepository;
  private readonly logger: (line: string) => void;

  constructor(deps: InstanceProxyDeps) {
    this.config = deps.config;
    this.auth = deps.auth;
    this.manager = deps.manager;
    this.repo = deps.repo ?? new InstancesRepository(deps.pool);
    this.logger = deps.logger ?? createRedactingLogger((line) => console.log(`[proxy] ${line}`));
  }

  /** 是否是实例子域名（Spawner 自身域名不进入代理）。 */
  matchesHost(rawHost: string | undefined): boolean {
    const hostname = hostnameOf(rawHost);
    if (!hostname) return false;
    return hostname.endsWith(`.${this.config.instances.hostDomain}`);
  }

  async handleHttp(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const hostname = hostnameOf(req.headers.host);
    if (!hostname) return writePlain(res, 400, "请求地址无效。");

    const user = await this.currentUser(req);
    if (!user) {
      // 浏览器在实例子域上没有会话时，回到 Spawner 登录；不透露实例信息。
      res.writeHead(303, { location: `${this.config.publicBaseUrl}/login`, "cache-control": "no-store" });
      res.end();
      return;
    }

    let resolved: ReadyInstance | null;
    try {
      resolved = await this.resolveInstance(user, hostname);
    } catch (error) {
      if (isAppError(error)) {
        return writePlain(res, error.status, error.message);
      }
      this.logger(`HTTP 代理准备失败 host=${hostname} kind=${error instanceof Error ? error.name : "unknown"}`);
      return writePlain(res, 503, "工作台暂时不可用，请稍后重试。");
    }
    if (!resolved) return writePlain(res, 404, "这个工作台不存在或已经删除。");

    const { row, session } = resolved;
    if (!this.sameOrigin(req, session)) {
      return writePlain(res, 403, "请求来源不被允许。");
    }

    this.manager.touch(row.id);
    this.manager.beginConnection(row.id);
    let ended = false;
    const done = () => {
      if (ended) return;
      ended = true;
      this.manager.endConnection(row.id);
    };
    res.on("close", done);

    const retryable = req.method === "GET" || req.method === "HEAD";
    try {
      const first = await this.forward(req, res, session);
      if (first.statusCode === 401 && retryable) {
        this.logger(`实例 ${row.id} 上游 401，重换会话后重试一次`);
        const refreshed = await this.manager.refreshSession(row.id);
        if (refreshed) {
          first.resume();
          const second = await this.forward(req, res, refreshed);
          this.stream(second, res);
          return;
        }
      }
      this.stream(first, res);
    } catch (error) {
      this.logger(`实例 ${row.id} 代理失败 kind=${error instanceof Error ? error.name : "unknown"}`);
      if (!res.headersSent) writePlain(res, 502, "工作台连接中断，请刷新重试。");
      else res.destroy();
    } finally {
      if (!res.writableEnded) res.once("finish", done);
    }
  }

  async handleUpgrade(req: IncomingMessage, socket: Duplex, head: Buffer): Promise<void> {
    const hostname = hostnameOf(req.headers.host);
    if (!hostname) {
      socket.destroy();
      return;
    }
    const user = await this.currentUser(req);
    if (!user) {
      socket.end("HTTP/1.1 401 Unauthorized\r\nConnection: close\r\nContent-Length: 0\r\n\r\n");
      return;
    }
    let resolved: ReadyInstance | null;
    try {
      resolved = await this.resolveInstance(user, hostname);
    } catch (error) {
      const status = isAppError(error) ? error.status : 503;
      socket.end(
        `HTTP/1.1 ${status} ${statusText(status)}\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`,
      );
      return;
    }
    if (!resolved) {
      socket.end("HTTP/1.1 404 Not Found\r\nConnection: close\r\nContent-Length: 0\r\n\r\n");
      return;
    }
    const { row, session } = resolved;
    if (!this.sameOrigin(req, session)) {
      socket.end("HTTP/1.1 403 Forbidden\r\nConnection: close\r\nContent-Length: 0\r\n\r\n");
      return;
    }

    this.manager.touch(row.id);
    this.manager.beginConnection(row.id);
    let finished = false;
    const finish = () => {
      if (finished) return;
      finished = true;
      this.manager.endConnection(row.id);
    };

    try {
      const api = await this.manager.issueApiCookie(row.id);
      if (!api) throw new Error("无法获取 API Cookie");
      await this.upgrade(req, socket, head, session, api.apiCookie);
    } catch (error) {
      this.logger(`实例 ${row.id} WebSocket 代理失败 kind=${error instanceof Error ? error.name : "unknown"}`);
      if (!socket.destroyed) {
        // 该用户、该实例或上游拒绝时保留真实语义，其余按网关错误处理。
        const status = isAppError(error) ? error.status : 502;
        socket.end(
          `HTTP/1.1 ${status} ${statusText(status)}\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`,
        );
      }
    } finally {
      socket.once("close", finish);
      if (socket.destroyed) finish();
    }
  }

  // ── 转发 ────────────────────────────────────────────────────────

  private forward(
    req: IncomingMessage,
    res: ServerResponse,
    session: RuntimeSessionView,
  ): Promise<IncomingMessage> {
    return new Promise((resolve, reject) => {
      const headers = this.requestHeaders(req, session.publicAuthority, session.pageCookie);
      const upstream = httpRequest(
        {
          host: session.endpoint.host,
          port: session.endpoint.port,
          method: req.method,
          path: req.url,
          headers,
        },
        (upstreamRes) => resolve(upstreamRes),
      );
      upstream.on("error", reject);
      req.on("aborted", () => upstream.destroy());
      req.pipe(upstream);
    });
  }

  private stream(upstreamRes: IncomingMessage, res: ServerResponse): void {
    const headers: Record<string, string | string[]> = {};
    for (const [name, value] of Object.entries(upstreamRes.headers)) {
      if (!value) continue;
      if (RESPONSE_SKIP.has(name.toLowerCase())) continue;
      headers[name] = value;
    }
    res.writeHead(upstreamRes.statusCode ?? 502, headers);
    res.flushHeaders();
    upstreamRes.pipe(res);
    upstreamRes.on("error", () => res.destroy());
    res.on("close", () => upstreamRes.destroy());
  }

  private upgrade(
    req: IncomingMessage,
    downstream: Duplex,
    head: Buffer,
    session: RuntimeSessionView,
    apiCookie: string,
  ): Promise<void> {
    return new Promise((resolve, reject) => {
      const headers = this.requestHeaders(req, session.publicAuthority, apiCookie, true);
      headers.connection = "Upgrade";
      headers.upgrade = req.headers.upgrade ?? "websocket";
      const upstream = httpRequest({
        host: session.endpoint.host,
        port: session.endpoint.port,
        method: "GET",
        path: req.url,
        headers,
      });

      let settled = false;
      const fail = (error: Error) => {
        if (settled) return;
        settled = true;
        reject(error);
      };

      upstream.on("upgrade", (upstreamRes, upstreamSocket, upstreamHead) => {
        if (settled) {
          upstreamSocket.destroy();
          return;
        }
        settled = true;
        const lines = ["HTTP/1.1 101 Switching Protocols"];
        for (let i = 0; i < upstreamRes.rawHeaders.length; i += 2) {
          const name = upstreamRes.rawHeaders[i] ?? "";
          const value = upstreamRes.rawHeaders[i + 1] ?? "";
          if (!name || name.toLowerCase() === "set-cookie") continue;
          lines.push(`${name}: ${value}`);
        }
        downstream.write(`${lines.join("\r\n")}\r\n\r\n`);
        if (upstreamHead.length > 0) downstream.write(upstreamHead);
        if (head.length > 0) upstreamSocket.write(head);

        const closeBoth = () => {
          upstreamSocket.destroy();
          downstream.destroy();
        };
        downstream.on("error", closeBoth);
        upstreamSocket.on("error", closeBoth);
        downstream.on("close", closeBoth);
        upstreamSocket.on("close", closeBoth);
        downstream.pipe(upstreamSocket);
        upstreamSocket.pipe(downstream);
        resolve();
      });

      upstream.on("response", (upstreamRes) => {
        upstreamRes.resume();
        const status = upstreamRes.statusCode ?? 502;
        const reason = status === 401 ? "Unauthorized" : status === 409 ? "Conflict" : "Bad Gateway";
        if (!settled) {
          settled = true;
          resolve();
        }
        if (!downstream.destroyed) {
          downstream.end(`HTTP/1.1 ${status} ${reason}\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`);
        }
      });
      upstream.on("error", fail);
      downstream.on("error", () => upstream.destroy());
      downstream.on("close", () => upstream.destroy());
      upstream.end();
    });
  }

  private requestHeaders(
    req: IncomingMessage,
    authority: string,
    cookie: string,
    upgrade = false,
  ): Record<string, string> {
    const headers: Record<string, string> = {};
    for (const [name, value] of Object.entries(req.headers)) {
      const lower = name.toLowerCase();
      if (typeof value === "undefined") continue;
      if (REQUEST_SKIP.has(lower)) continue;
      if (lower.startsWith("proxy-")) continue;
      if (upgrade && (lower === "sec-websocket-key" || lower === "sec-websocket-version" ||
          lower === "sec-websocket-protocol" || lower === "sec-websocket-extensions")) {
        headers[lower] = Array.isArray(value) ? value.join(", ") : value;
        continue;
      }
      if (!upgrade && lower.startsWith("sec-websocket-")) continue;
      headers[lower] = Array.isArray(value) ? value.join(", ") : value;
    }
    headers.host = authority;
    headers.cookie = cookie;
    return headers;
  }

  // ── 身份与实例 ──────────────────────────────────────────────────

  private async currentUser(req: IncomingMessage): Promise<SessionUser | null> {
    const cookies = parseCookies(req.headers.cookie);
    return this.auth.currentUser(cookies[this.config.cookieName] ?? null);
  }

  private sameOrigin(req: IncomingMessage, session: RuntimeSessionView): boolean {
    const expected = normalizeAuthority(session.publicAuthority);
    const host = normalizeAuthority(req.headers.host ?? "");
    if (host !== expected) return false;
    const origin = req.headers.origin;
    if (!origin) return true;
    try {
      const url = new URL(origin);
      return normalizeAuthority(url.host) === expected;
    } catch {
      return false;
    }
  }

  private async resolveInstance(user: SessionUser, hostname: string): Promise<ReadyInstance | null> {
    let row = await this.repo.findByHost(hostname);
    if (!row || row.status === "destroyed") return null;
    if (row.user_id !== user.userId) {
      throw new AppError("forbidden", { message: "这个工作台不属于当前账号。" });
    }

    let session = this.manager.getRuntimeSession(row.id);
    if (row.status !== "ready" && row.status !== "idle") {
      const outcome = await this.manager.ensureInstance({ userId: user.userId, tenantId: user.tenantId });
      row = (await this.repo.findById(outcome.instance.id)) ?? row;
      session = this.manager.getRuntimeSession(row.id);
    }
    if (!session) {
      session = await this.manager.refreshSession(row.id);
    }
    if (!session) {
      const outcome = await this.manager.ensureInstance({ userId: user.userId, tenantId: user.tenantId });
      row = (await this.repo.findById(outcome.instance.id)) ?? row;
      session = this.manager.getRuntimeSession(row.id);
    }
    if (!session) return null;
    return { row, session };
  }
}
