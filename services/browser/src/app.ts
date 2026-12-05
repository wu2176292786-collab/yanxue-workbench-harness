/**
 * 内网浏览器服务 HTTP 入口。
 *
 * 实例不直接调用本服务（调用令牌只在 web-proxy 的容器环境里）；web-proxy
 * 负责实例鉴权、限流、SSRF 预检和自动降级，然后调用这里的 /browse。
 * 本服务自身仍做一遍令牌校验、SSRF 预检与审计，避免 web-proxy 被绕过时
 * 变成裸奔的浏览器。
 */
import { timingSafeEqual } from "node:crypto";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";

import { assertSafeFetchShape, BlockedUrlError } from "../../shared/ssrf.ts";
import { BrowserAuditLog } from "./audit.ts";
import { BrowserError, BrowserRunner } from "./browser.ts";
import type { BrowserConfig } from "./config.ts";

export interface BrowserAppDeps {
  runner?: Pick<BrowserRunner, "browse"> & { active?: number; concurrency?: number };
  audit?: BrowserAuditLog;
  now?: () => number;
}

export interface BrowserApp {
  server: Server;
  close: () => Promise<void>;
}

class HttpError extends Error {
  readonly status: number;
  readonly code: string;

  constructor(status: number, code: string, message: string) {
    super(message);
    this.name = "HttpError";
    this.status = status;
    this.code = code;
  }
}

function header(req: IncomingMessage, name: string): string | null {
  const value = req.headers[name];
  if (Array.isArray(value)) return value[0] ?? null;
  return value ?? null;
}

function extractToken(req: IncomingMessage): string | null {
  const auth = header(req, "authorization");
  if (auth) {
    const match = /^Bearer\s+(.+)$/i.exec(auth.trim());
    if (match) return match[1]!.trim();
  }
  return header(req, "x-api-key")?.trim() || null;
}

function tokenMatches(provided: string | null, expected: string): boolean {
  if (!provided || !expected) return false;
  const a = Buffer.from(provided);
  const b = Buffer.from(expected);
  if (a.length !== b.length) return false;
  return timingSafeEqual(a, b);
}

function sendJson(res: ServerResponse, status: number, payload: unknown): void {
  const body = JSON.stringify(payload);
  res.writeHead(status, {
    "content-type": "application/json; charset=utf-8",
    "content-length": Buffer.byteLength(body),
    "cache-control": "no-store",
  });
  res.end(body);
}

function sendError(res: ServerResponse, status: number, code: string, message: string): void {
  sendJson(res, status, { error: { code, message } });
}

async function readJsonObject(req: IncomingMessage, maxBytes: number): Promise<Record<string, unknown>> {
  const declared = Number(header(req, "content-length") ?? "");
  if (Number.isFinite(declared) && declared > maxBytes) {
    throw new HttpError(413, "payload_too_large", "请求体过大");
  }
  const chunks: Buffer[] = [];
  let total = 0;
  for await (const chunk of req) {
    const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    total += buffer.length;
    if (total > maxBytes) throw new HttpError(413, "payload_too_large", "请求体过大");
    chunks.push(buffer);
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(Buffer.concat(chunks).toString("utf8"));
  } catch {
    throw new HttpError(400, "invalid_json", "请求体不是合法 JSON");
  }
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
    throw new HttpError(400, "invalid_request", "请求体必须是 JSON 对象");
  }
  return parsed as Record<string, unknown>;
}

function asString(value: unknown): string | undefined {
  return typeof value === "string" ? value : undefined;
}

function clampInt(value: unknown, fallback: number, min: number, max: number): number {
  const parsed = typeof value === "number" ? value : Number(value);
  if (!Number.isFinite(parsed)) return fallback;
  return Math.min(Math.max(Math.trunc(parsed), min), max);
}

export function createBrowserApp(config: BrowserConfig, deps: BrowserAppDeps = {}): BrowserApp {
  const runner = deps.runner ?? new BrowserRunner(config);
  const audit = deps.audit ?? new BrowserAuditLog(config.auditPath);
  const now = deps.now ?? Date.now;
  const hits = new Map<string, number[]>();
  const rpmPerClient = 60;

  function rateLimited(client: string): boolean {
    const current = now();
    const windowStart = current - 60_000;
    const list = (hits.get(client) ?? []).filter((time) => time > windowStart);
    if (list.length >= rpmPerClient) {
      hits.set(client, list);
      return true;
    }
    list.push(current);
    hits.set(client, list);
    return false;
  }

  async function handleBrowse(req: IncomingMessage, res: ServerResponse, client: string): Promise<void> {
    const startedAt = now();
    const ctx: { url?: string; title?: string; finalUrl?: string; bytes?: number; status: number; errorCode?: string } = {
      status: 500,
    };
    try {
      if (rateLimited(client)) {
        throw new HttpError(429, "rate_limited", "请求太频繁，请稍后再试");
      }
      const body = await readJsonObject(req, 8 * 1024);
      const rawUrl = asString(body.url)?.trim() ?? "";
      if (!rawUrl) throw new HttpError(400, "invalid_request", "缺少打开地址");
      ctx.url = rawUrl.slice(0, 2_048);

      let url: URL;
      try {
        url = await assertSafeFetchShape(rawUrl, 2_048);
      } catch (error) {
        if (error instanceof BlockedUrlError) {
          throw new HttpError(400, error.code, error.message);
        }
        throw error;
      }
      ctx.url = url.toString();

      const timeoutMs = clampInt(body.timeoutMs, config.timeoutMs, 5_000, 60_000);
      const result = await runner.browse(url.toString(), { timeoutMs, waitMs: clampInt(body.waitMs, config.waitMs, 0, 10_000), maxChars: clampInt(body.maxChars, config.maxTextChars, 1_000, config.maxTextChars) });
      ctx.status = 200;
      ctx.title = result.title;
      ctx.finalUrl = result.finalUrl;
      ctx.bytes = Buffer.byteLength(result.content);
      sendJson(res, 200, {
        content: result.content,
        title: result.title,
        finalUrl: result.finalUrl,
        engine: "browser",
        ms: result.ms,
      });
    } catch (error) {
      if (error instanceof BrowserError) {
        ctx.status = error.status;
        ctx.errorCode = error.code;
        if (!res.headersSent) sendError(res, error.status, error.code, error.message);
      } else if (error instanceof HttpError) {
        ctx.status = error.status;
        ctx.errorCode = error.code;
        if (!res.headersSent) sendError(res, error.status, error.code, error.message);
      } else {
        console.error(`[browser] 未处理错误：${error instanceof Error ? error.message : String(error)}`);
        ctx.status = 500;
        ctx.errorCode = "internal_error";
        if (!res.headersSent) sendError(res, 500, "internal_error", "浏览器服务内部错误");
      }
      if (res.headersSent) res.end();
    } finally {
      audit.write({
        ts: new Date(now()).toISOString(),
        client,
        op: "browse",
        ...(ctx.url === undefined ? {} : { url: ctx.url }),
        status: ctx.status,
        ms: Math.max(0, now() - startedAt),
        ...(ctx.bytes === undefined ? {} : { bytes: ctx.bytes }),
        ...(ctx.title === undefined ? {} : { title: ctx.title }),
        ...(ctx.finalUrl === undefined ? {} : { finalUrl: ctx.finalUrl }),
        ...(ctx.errorCode === undefined ? {} : { errorCode: ctx.errorCode }),
      });
    }
  }

  const server = createServer((req, res) => {
    void (async () => {
      res.setHeader("x-content-type-options", "nosniff");
      const method = req.method ?? "GET";
      const pathname = (() => {
        try {
          return new URL(req.url ?? "/", "http://yx-browser.local").pathname;
        } catch {
          return "/";
        }
      })();

      if (pathname === "/healthz" && method === "GET") {
        sendJson(res, 200, {
          ok: true,
          service: "yx-browser",
          tokenConfigured: Boolean(config.token),
          chromiumPath: config.chromiumPath,
          active: runner.active ?? 0,
          concurrency: runner.concurrency ?? config.concurrency,
        });
        return;
      }
      if (pathname !== "/browse" || method !== "POST") {
        sendError(res, 404, "not_found", "接口不存在");
        return;
      }
      if (!config.token) {
        sendError(res, 503, "browser_not_configured", "浏览器服务尚未配置令牌");
        return;
      }
      if (!tokenMatches(extractToken(req), config.token)) {
        sendError(res, 401, "unauthorized", "浏览器服务令牌无效");
        return;
      }
      await handleBrowse(req, res, req.socket.remoteAddress ?? "unknown");
    })();
  });

  return {
    server,
    close: () => new Promise<void>((resolve) => {
      server.close(() => resolve());
    }),
  };
}
