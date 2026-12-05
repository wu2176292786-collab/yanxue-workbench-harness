/**
 * 内网 web 代理：把实例内的搜索/抓取插件请求转发到网关侧持有密钥的上游。
 *
 * 兼容两种插件调用协议：
 *   1) DeepSeek Search / Fetch API（实例当前使用的 web-deepseek-api 插件）
 *        POST /v1/tools/search  {query, count, need_content, ori_question?}
 *        POST /v1/tools/fetch   {url}
 *   2) Anthropic Messages + 原生 web_search（web-search-deepseek 插件，本地
 *      magpie 3425 的同类形态）
 *        POST /v1/messages      {model, messages, tools:[web_search_20250305]}
 *
 * 认证：实例侧只拿平台统一令牌（YX_WEB_PROXY_TOKEN），上游密钥只在本进程环境。
 * 审计：来源 IP + 搜索词 / 抓取 URL，不记录响应正文与请求头。
 */

import { randomUUID, timingSafeEqual } from "node:crypto";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";

import { AuditLog } from "./audit.ts";
import type { WebProxyConfig } from "./config.ts";
import { assertSafeFetchUrl, BlockedUrlError, type Lookup } from "../../shared/ssrf.ts";

export interface SearchSource {
  url: string;
  title: string;
  snippet: string;
  summary?: string;
  date: string | null;
}

export interface SanitizedSearchResult {
  results: SearchSource[];
}

class ProxyError extends Error {
  readonly status: number;
  readonly code: string;
  readonly upstreamStatus?: number;

  constructor(status: number, code: string, message: string, upstreamStatus?: number) {
    super(message);
    this.name = "ProxyError";
    this.status = status;
    this.code = code;
    this.upstreamStatus = upstreamStatus;
  }
}

export interface BrowseFnResult {
  content: string;
  title?: string;
  finalUrl?: string;
  engine: "browser";
}

export interface WebProxyDeps {
  /** 测试注入：替换全局 fetch。 */
  fetchImpl?: typeof fetch;
  /** 测试注入：DNS 解析。 */
  lookup?: Lookup;
  audit?: AuditLog;
  /** 测试注入：固定时钟。 */
  now?: () => number;
  /** 测试注入：替换浏览器调用（不启动 Chromium）。 */
  browse?: (url: string, options: { timeoutMs: number; maxChars: number }) => Promise<BrowseFnResult>;
}

interface RequestContext {
  client: string;
  startedAt: number;
  op: "search" | "fetch" | "messages" | "browse";
  query?: string;
  url?: string;
  count?: number;
  engine?: "deepseek" | "browser";
  fallback?: boolean;
  bytes?: number;
  title?: string;
  finalUrl?: string;
}

const HOP_BY_HOP = new Set([
  "connection", "keep-alive", "proxy-authenticate", "proxy-authorization",
  "te", "trailer", "transfer-encoding", "upgrade",
]);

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
  const apiKey = header(req, "x-api-key");
  return apiKey?.trim() || null;
}

function tokenMatches(provided: string | null, expected: string): boolean {
  if (!provided || !expected) return false;
  const a = Buffer.from(provided);
  const b = Buffer.from(expected);
  if (a.length !== b.length) return false;
  return timingSafeEqual(a, b);
}

function clientOf(req: IncomingMessage): string {
  return req.socket.remoteAddress ?? "unknown";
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

function tooLarge(): ProxyError {
  return new ProxyError(413, "payload_too_large", "请求体过大");
}

async function readBody(req: IncomingMessage, maxBytes: number): Promise<Buffer> {
  const declared = Number(header(req, "content-length") ?? "");
  if (Number.isFinite(declared) && declared > maxBytes) throw tooLarge();
  const chunks: Buffer[] = [];
  let total = 0;
  for await (const chunk of req) {
    const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    total += buffer.length;
    if (total > maxBytes) throw tooLarge();
    chunks.push(buffer);
  }
  return Buffer.concat(chunks);
}

async function readJsonObject(req: IncomingMessage, maxBytes: number): Promise<Record<string, unknown>> {
  const raw = await readBody(req, maxBytes);
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw.toString("utf8"));
  } catch {
    throw new ProxyError(400, "invalid_json", "请求体不是合法 JSON");
  }
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
    throw new ProxyError(400, "invalid_request", "请求体必须是 JSON 对象");
  }
  return parsed as Record<string, unknown>;
}

async function readCapped(response: Response, maxBytes: number): Promise<Buffer> {
  const reader = response.body?.getReader();
  if (!reader) return Buffer.alloc(0);
  const chunks: Buffer[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    if (!value) continue;
    total += value.byteLength;
    if (total > maxBytes) {
      await reader.cancel().catch(() => undefined);
      throw new ProxyError(502, "upstream_too_large", "上游响应过大");
    }
    chunks.push(Buffer.from(value));
  }
  return Buffer.concat(chunks);
}

function asString(value: unknown): string | undefined {
  return typeof value === "string" ? value : undefined;
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function sanitizeSearchPayload(payload: unknown): SanitizedSearchResult {
  const record = asRecord(payload);
  const results = record?.results;
  if (!Array.isArray(results)) {
    throw new ProxyError(502, "upstream_bad_response", "上游搜索响应格式不正确");
  }
  const sources: SearchSource[] = [];
  for (const item of results) {
    const row = asRecord(item);
    if (!row) continue;
    const url = asString(row.url);
    if (!url) continue;
    const title = asString(row.title) ?? "";
    const snippet = asString(row.snippet) ?? "";
    const summary = asString(row.summary);
    const dateValue = row.date;
    const date = typeof dateValue === "string" && dateValue.length > 0 ? dateValue : null;
    sources.push({
      url,
      title,
      snippet,
      ...(summary !== undefined && summary.length > 0 ? { summary } : {}),
      date,
    });
  }
  return { results: sources };
}

export interface WebProxy {
  server: Server;
  close: () => Promise<void>;
}

export function createWebProxy(config: WebProxyConfig, deps: WebProxyDeps = {}): WebProxy {
  const fetchImpl = deps.fetchImpl ?? fetch;
  const lookup = deps.lookup;
  const audit = deps.audit ?? new AuditLog(config.auditPath);
  const now = deps.now ?? Date.now;
  const hits = new Map<string, number[]>();
  let inFlight = 0;
  let inFlightBrowser = 0;

  function rateLimited(client: string): boolean {
    if (config.rpmPerClient <= 0) return false;
    const current = now();
    const windowStart = current - 60_000;
    const list = (hits.get(client) ?? []).filter((time) => time > windowStart);
    if (list.length >= config.rpmPerClient) {
      hits.set(client, list);
      return true;
    }
    list.push(current);
    hits.set(client, list);
    return false;
  }

  async function callUpstream(
    path: "/search" | "/fetch",
    body: Record<string, unknown>,
    timeoutMs: number,
  ): Promise<unknown> {
    if (!config.upstreamKey) {
      throw new ProxyError(503, "upstream_not_configured", "搜索服务尚未配置上游密钥");
    }
    if (inFlight >= config.globalConcurrency) {
      throw new ProxyError(429, "too_many_requests", "搜索服务繁忙，请稍后再试");
    }
    inFlight += 1;
    try {
      let response: Response;
      try {
        response = await fetchImpl(`${config.upstreamBase}${path}`, {
          method: "POST",
          redirect: "error",
          headers: {
            authorization: `Bearer ${config.upstreamKey}`,
            "content-type": "application/json",
            accept: "application/json",
            "user-agent": "yx-web-proxy/1.0",
          },
          body: JSON.stringify(body),
          signal: AbortSignal.timeout(timeoutMs),
        });
      } catch {
        throw new ProxyError(502, "upstream_unreachable", "搜索服务暂时不可用");
      }
      const bytes = await readCapped(response, config.maxUpstreamBytes);
      if (!response.ok) {
        const detail = bytes.toString("utf8").slice(0, 200);
        console.error(`[web-proxy] 上游 ${path} 失败：HTTP ${response.status} ${detail}`);
        throw new ProxyError(
          502,
          response.status === 429 ? "upstream_rate_limited" : "upstream_error",
          response.status === 429 ? "搜索服务请求过于频繁" : "搜索服务暂时不可用",
          response.status,
        );
      }
      try {
        return JSON.parse(bytes.toString("utf8"));
      } catch {
        throw new ProxyError(502, "upstream_bad_response", "上游响应不是合法 JSON");
      }
    } finally {
      inFlight -= 1;
    }
  }

  async function performSearch(
    query: string,
    count: number,
    oriQuestion?: string,
  ): Promise<SanitizedSearchResult> {
    const body: Record<string, unknown> = {
      query,
      count,
      need_content: false,
    };
    if (oriQuestion !== undefined && oriQuestion.length > 0) {
      body.ori_question = Array.from(oriQuestion).slice(0, 128).join("");
    }
    const payload = await callUpstream("/search", body, config.searchTimeoutMs);
    return sanitizeSearchPayload(payload);
  }

  /** 轻量抓取返回的内容是否“薄”（JS 壳/空页），薄则改走浏览器。 */
  function isThinContent(content: string): boolean {
    const trimmed = content.trim();
    if (trimmed.length < config.browserFallbackMinChars) return true;
    return /please enable javascript|enable javascript|javascript is (required|disabled)|<noscript/i.test(trimmed);
  }

  async function performBrowse(
    url: string,
    timeoutMs: number,
  ): Promise<BrowseFnResult> {
    if (!config.browserEnabled || !config.browserToken) {
      throw new ProxyError(503, "browser_not_configured", "浏览器服务尚未配置");
    }
    if (inFlightBrowser >= config.browserConcurrency) {
      throw new ProxyError(429, "browser_busy", "浏览器服务繁忙，请稍后再试");
    }
    inFlightBrowser += 1;
    try {
      if (deps.browse) {
        return await deps.browse(url, { timeoutMs, maxChars: config.browserMaxTextChars });
      }
      let response: Response;
      try {
        response = await fetchImpl(`${config.browserBase}/browse`, {
          method: "POST",
          redirect: "error",
          headers: {
            authorization: `Bearer ${config.browserToken}`,
            "content-type": "application/json",
            accept: "application/json",
            "user-agent": "yx-web-proxy/1.0",
          },
          body: JSON.stringify({ url, timeoutMs, maxChars: config.browserMaxTextChars }),
          signal: AbortSignal.timeout(config.browserTimeoutMs + 5_000),
        });
      } catch {
        throw new ProxyError(502, "browser_unavailable", "浏览器服务暂时不可用");
      }
      const bytes = await readCapped(response, config.maxUpstreamBytes);
      let payload: unknown;
      try {
        payload = JSON.parse(bytes.toString("utf8"));
      } catch {
        throw new ProxyError(502, "browser_bad_response", "浏览器服务响应不是合法 JSON");
      }
      if (!response.ok) {
        const record = asRecord(payload);
        const upstreamCode = asString(asRecord(record?.error)?.code);
        if (response.status === 429) {
          throw new ProxyError(429, "browser_busy", "浏览器服务繁忙，请稍后再试");
        }
        if (response.status === 504) {
          throw new ProxyError(504, "browser_timeout", "页面加载超时");
        }
        if (response.status === 503) {
          throw new ProxyError(503, "browser_not_configured", "浏览器服务尚未配置");
        }
        console.error(`[web-proxy] 浏览器失败：HTTP ${response.status} ${upstreamCode ?? ""}`);
        throw new ProxyError(502, "browser_error", "浏览器无法打开该页面");
      }
      const record = asRecord(payload);
      const content = asString(record?.content);
      if (content === undefined) {
        throw new ProxyError(502, "browser_bad_response", "浏览器服务响应缺少正文");
      }
      return {
        content,
        ...(asString(record?.title) === undefined ? {} : { title: asString(record?.title) }),
        ...(asString(record?.finalUrl) === undefined ? {} : { finalUrl: asString(record?.finalUrl) }),
        engine: "browser",
      };
    } finally {
      inFlightBrowser -= 1;
    }
  }

  function auditOf(ctx: RequestContext, status: number, upstreamStatus?: number, errorCode?: string): void {
    audit.write({
      ts: new Date(now()).toISOString(),
      client: ctx.client,
      op: ctx.op,
      ...(ctx.query === undefined ? {} : { query: ctx.query }),
      ...(ctx.url === undefined ? {} : { url: ctx.url }),
      ...(ctx.count === undefined ? {} : { count: ctx.count }),
      status,
      ms: Math.max(0, now() - ctx.startedAt),
      ...(upstreamStatus === undefined ? {} : { upstreamStatus }),
      ...(errorCode === undefined ? {} : { errorCode }),
      ...(ctx.engine === undefined ? {} : { engine: ctx.engine }),
      ...(ctx.fallback === undefined ? {} : { fallback: ctx.fallback }),
      ...(ctx.bytes === undefined ? {} : { bytes: ctx.bytes }),
      ...(ctx.title === undefined ? {} : { title: ctx.title }),
      ...(ctx.finalUrl === undefined ? {} : { finalUrl: ctx.finalUrl }),
    });
  }

  async function handleSearch(req: IncomingMessage, res: ServerResponse, ctx: RequestContext): Promise<number> {
    const body = await readJsonObject(req, config.maxBodyBytes);
    const query = asString(body.query)?.trim() ?? "";
    if (query.length === 0) throw new ProxyError(400, "invalid_request", "缺少搜索词");
    const boundedQuery = Array.from(query).slice(0, config.maxSearchQueryChars).join("");
    const requested = body.count === undefined ? 10 : Number(body.count);
    const count = Number.isInteger(requested) ? Math.min(Math.max(requested, 1), config.maxCount) : 10;
    ctx.query = boundedQuery;
    ctx.count = count;
    const result = await performSearch(boundedQuery, count, asString(body.ori_question));
    sendJson(res, 200, result);
    return 200;
  }

  function sendFetchResult(
    res: ServerResponse,
    ctx: RequestContext,
    content: string,
    engine: "deepseek" | "browser",
    extra: { title?: string; finalUrl?: string; fallback?: boolean; fallbackFailed?: boolean } = {},
  ): number {
    ctx.engine = engine;
    ctx.bytes = Buffer.byteLength(content);
    if (extra.title !== undefined) ctx.title = extra.title;
    if (extra.finalUrl !== undefined) ctx.finalUrl = extra.finalUrl;
    if (extra.fallback) ctx.fallback = true;
    sendJson(res, 200, {
      content,
      engine,
      ...(extra.title === undefined ? {} : { title: extra.title }),
      ...(extra.finalUrl === undefined ? {} : { finalUrl: extra.finalUrl }),
      ...(extra.fallback ? { fallback: true } : {}),
      ...(extra.fallbackFailed ? { fallbackFailed: true } : {}),
    });
    return 200;
  }

  async function handleFetch(req: IncomingMessage, res: ServerResponse, ctx: RequestContext): Promise<number> {
    const body = await readJsonObject(req, config.maxBodyBytes);
    const rawUrl = asString(body.url)?.trim() ?? "";
    if (rawUrl.length === 0) throw new ProxyError(400, "invalid_request", "缺少抓取地址");
    let url: URL;
    try {
      url = await assertSafeFetchUrl(rawUrl, config.maxFetchUrlLength, lookup);
    } catch (error) {
      if (error instanceof BlockedUrlError) {
        throw new ProxyError(400, error.code, error.message);
      }
      throw error;
    }
    ctx.url = url.toString();
    const engine = asString(body.engine) ?? "auto";
    if (engine !== "auto" && engine !== "http" && engine !== "browser") {
      throw new ProxyError(400, "invalid_request", "engine 只能是 auto、http 或 browser");
    }

    if (engine === "browser") {
      const result = await performBrowse(url.toString(), config.browserTimeoutMs);
      return sendFetchResult(res, ctx, result.content, "browser", {
        ...(result.title === undefined ? {} : { title: result.title }),
        ...(result.finalUrl === undefined ? {} : { finalUrl: result.finalUrl }),
      });
    }

    if (engine === "http") {
      const payload = await callUpstream("/fetch", { url: url.toString() }, config.fetchTimeoutMs);
      const record = asRecord(payload);
      const content = asString(record?.content);
      if (content === undefined) {
        throw new ProxyError(502, "upstream_bad_response", "上游抓取响应格式不正确");
      }
      return sendFetchResult(res, ctx, content, "deepseek");
    }

    // auto：先走轻量抓取（便宜、快）；内容薄或失败再改走浏览器。
    let httpContent: string | undefined;
    let httpError: unknown;
    if (config.upstreamKey) {
      try {
        const payload = await callUpstream("/fetch", { url: url.toString() }, config.fetchTimeoutMs);
        const record = asRecord(payload);
        httpContent = asString(record?.content);
        if (httpContent === undefined) {
          throw new ProxyError(502, "upstream_bad_response", "上游抓取响应格式不正确");
        }
      } catch (error) {
        httpError = error;
      }
    }

    if (httpContent !== undefined && !isThinContent(httpContent)) {
      return sendFetchResult(res, ctx, httpContent, "deepseek");
    }

    if (config.browserEnabled) {
      try {
        const result = await performBrowse(url.toString(), config.browserTimeoutMs);
        return sendFetchResult(res, ctx, result.content, "browser", {
          fallback: true,
          ...(result.title === undefined ? {} : { title: result.title }),
          ...(result.finalUrl === undefined ? {} : { finalUrl: result.finalUrl }),
        });
      } catch (error) {
        // 浏览器也失败时，轻量抓取即使很薄也比直接报错有用。
        if (httpContent !== undefined) {
          return sendFetchResult(res, ctx, httpContent, "deepseek", { fallbackFailed: true });
        }
        throw error;
      }
    }

    if (httpContent !== undefined) {
      return sendFetchResult(res, ctx, httpContent, "deepseek");
    }
    if (httpError instanceof ProxyError) throw httpError;
    throw new ProxyError(503, "upstream_not_configured", "搜索服务尚未配置上游密钥");
  }

  async function handleBrowse(req: IncomingMessage, res: ServerResponse, ctx: RequestContext): Promise<number> {
    const body = await readJsonObject(req, config.maxBodyBytes);
    const rawUrl = asString(body.url)?.trim() ?? "";
    if (rawUrl.length === 0) throw new ProxyError(400, "invalid_request", "缺少打开地址");
    let url: URL;
    try {
      url = await assertSafeFetchUrl(rawUrl, config.maxFetchUrlLength, lookup);
    } catch (error) {
      if (error instanceof BlockedUrlError) {
        throw new ProxyError(400, error.code, error.message);
      }
      throw error;
    }
    ctx.url = url.toString();
    const requested = Number(body.timeoutMs);
    const timeoutMs = Number.isFinite(requested)
      ? Math.min(Math.max(Math.trunc(requested), 5_000), 60_000)
      : config.browserTimeoutMs;
    const result = await performBrowse(url.toString(), timeoutMs);
    return sendFetchResult(res, ctx, result.content, "browser", {
      ...(result.title === undefined ? {} : { title: result.title }),
      ...(result.finalUrl === undefined ? {} : { finalUrl: result.finalUrl }),
    });
  }

  function extractQuery(body: Record<string, unknown>): string {
    const messages = Array.isArray(body.messages) ? body.messages : [];
    for (let index = messages.length - 1; index >= 0; index -= 1) {
      const message = asRecord(messages[index]);
      if (asString(message?.role) !== "user") continue;
      const content = message?.content;
      let text = "";
      if (typeof content === "string") text = content;
      else if (Array.isArray(content)) {
        text = content
          .map((block) => {
            const row = asRecord(block);
            return asString(row?.type) === "text" ? asString(row?.text) ?? "" : "";
          })
          .filter(Boolean)
          .join("\n");
      }
      const trimmed = text.trim();
      if (!trimmed) continue;
      const prefixed = /Perform a web search for the query:\s*([\s\S]+)$/i.exec(trimmed);
      return (prefixed?.[1] ?? trimmed).trim().slice(0, config.maxSearchQueryChars);
    }
    return "";
  }

  async function handleMessages(req: IncomingMessage, res: ServerResponse, ctx: RequestContext): Promise<number> {
    const body = await readJsonObject(req, config.maxBodyBytes);
    const query = extractQuery(body);
    if (!query) throw new ProxyError(400, "invalid_request", "请求里没有可用的搜索词");
    ctx.query = query;
    const maxUses = Number(body.max_uses ?? 8);
    const count = Math.min(Number.isInteger(maxUses) && maxUses > 0 ? maxUses : 8, config.maxCount);
    ctx.count = count;
    const result = await performSearch(query, count);
    const pageAge = (date: string | null): string | undefined =>
      date === null ? undefined : date;
    const resultBlock = {
      type: "web_search_tool_result",
      tool_use_id: `srvtoolu_${randomUUID().replace(/-/g, "")}`,
      content: result.results.map((source) => ({
        type: "web_search_result",
        url: source.url,
        title: source.title,
        ...(pageAge(source.date) === undefined ? {} : { page_age: pageAge(source.date) }),
        encrypted_content: "",
      })),
    };
    const citations = result.results.map((source) => ({
      type: "web_search_result_location",
      url: source.url,
      title: source.title,
      cited_text: source.snippet || source.summary || source.title || source.url,
    }));
    const textBlock = {
      type: "text",
      text: `找到 ${result.results.length} 条网页搜索结果。`,
      citations,
    };
    const model = asString(body.model) ?? "yx-web-proxy";
    sendJson(res, 200, {
      id: `msg_${randomUUID().replace(/-/g, "")}`,
      type: "message",
      role: "assistant",
      model,
      content: [resultBlock, textBlock],
      stop_reason: "end_turn",
      stop_sequence: null,
      usage: { input_tokens: 0, output_tokens: 0 },
    });
    return 200;
  }

  const server = createServer((req, res) => {
    void (async () => {
      res.setHeader("x-content-type-options", "nosniff");
      const method = req.method ?? "GET";
      const pathname = (() => {
        try {
          return new URL(req.url ?? "/", "http://web-proxy.local").pathname;
        } catch {
          return "/";
        }
      })();

      if (pathname === "/healthz" && method === "GET") {
        sendJson(res, 200, {
          ok: true,
          tokenConfigured: Boolean(config.token),
          upstreamConfigured: Boolean(config.upstreamKey),
          browserConfigured: Boolean(config.browserEnabled && config.browserToken),
          browserProxyConfigured: Boolean(config.browserProxyToken),
          service: "yx-web-proxy",
        });
        return;
      }

      const route: RequestContext["op"] | null =
        pathname === "/v1/tools/search" && method === "POST"
          ? "search"
          : pathname === "/v1/tools/fetch" && method === "POST"
            ? "fetch"
            : pathname === "/v1/tools/browse" && method === "POST"
              ? "browse"
              : pathname === "/v1/messages" && method === "POST"
                ? "messages"
                : null;
      if (route === null) {
        sendError(res, 404, "not_found", "接口不存在");
        return;
      }

      if (!config.token) {
        sendError(res, 503, "proxy_not_configured", "搜索代理尚未配置平台令牌");
        return;
      }
      if (!tokenMatches(extractToken(req), config.token)) {
        sendError(res, 401, "unauthorized", "平台令牌无效");
        return;
      }

      const ctx: RequestContext = { client: clientOf(req), startedAt: now(), op: route };
      let status = 500;
      let errorCode: string | undefined;
      let upstreamStatus: number | undefined;
      try {
        if (rateLimited(ctx.client)) {
          throw new ProxyError(429, "rate_limited", "请求太频繁，请稍后再试");
        }
        status = route === "search"
          ? await handleSearch(req, res, ctx)
          : route === "fetch"
            ? await handleFetch(req, res, ctx)
            : route === "browse"
              ? await handleBrowse(req, res, ctx)
              : await handleMessages(req, res, ctx);
      } catch (error) {
        if (error instanceof ProxyError) {
          status = error.status;
          errorCode = error.code;
          upstreamStatus = error.upstreamStatus;
          if (!res.headersSent) sendError(res, error.status, error.code, error.message);
        } else {
          console.error(`[web-proxy] 未处理错误：${error instanceof Error ? error.message : String(error)}`);
          status = 500;
          errorCode = "internal_error";
          if (!res.headersSent) sendError(res, 500, "internal_error", "搜索服务内部错误");
        }
        if (res.headersSent) res.end();
      } finally {
        auditOf(ctx, status, upstreamStatus, errorCode);
      }
    })();
  });

  return {
    server,
    close: () => new Promise<void>((resolve) => {
      server.close(() => resolve());
    }),
  };
}
