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
import { RedisClient } from "./redis.ts";
import { createMapService, MapError } from "./map.ts";
import { MemoryWallStore, ResilientWallStore, type WallStore } from "./wall-store.ts";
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
  /** 可选的机器可读附加字段，进到响应体 error 里（P1-2）。 */
  readonly extra?: Record<string, unknown>;

  constructor(
    status: number,
    code: string,
    message: string,
    upstreamStatus?: number,
    extra?: Record<string, unknown>,
  ) {
    super(message);
    this.name = "ProxyError";
    this.status = status;
    this.code = code;
    this.upstreamStatus = upstreamStatus;
    this.extra = extra;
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
  op: "search" | "fetch" | "messages" | "browse" | "map" | "rag";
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

function sendError(
  res: ServerResponse,
  status: number,
  code: string,
  message: string,
  extra?: Record<string, unknown>,
): void {
  sendJson(res, status, { error: { code, message, ...(extra ?? {}) } });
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

  /**
   * P1-2（2026-12-05）：识别验证墙/反爬拦截页。
   *
   * 背景：微信等站点在数据中心 IP 上会返回 HTTP 200 + 一段「当前环境异常，
   * 完成验证后即可继续访问」的短页面。代理原先把它当成功正文交给模型，
   * 模型看到「没有正文」就换引擎/换链接反复重试，形成死循环。
   *
   * 只认明确的验证页特征，且对常见词加长度门槛（<1200 字），避免把
   * 「讲验证码的文章」误判成验证墙。
   */
  function detectVerificationWall(content: string): string | null {
    const text = content.replace(/\s+/g, " ");
    if (text.length === 0) return null;
    const strong = /(环境异常|完成验证后即可继续访问|checking your browser before accessing|cf-browser-verification|challenge-platform|verify you are human|are you (a )?robot)/i;
    if (strong.test(text)) return "verification_page";
    if (text.length <= 1200) {
      const weak = /(人机验证|安全验证|滑动验证|访问验证|请输入验证码|完成下方验证|完成以下验证|please complete the security check|just a moment\.\.\.|attention required|unusual traffic)/i;
      if (weak.test(text)) return "verification_page";
    }
    return null;
  }

    // 命中的 URL 10 分钟内不再真正抓取：工具层硬上限，重试同一链接只会
  // 立刻拿回同一个结论，不再消耗上游调用、也不再拖 16 秒。
  const wallStore: WallStore = config.redisUrl
    ? new ResilientWallStore(new RedisClient({ url: config.redisUrl }))
    : new MemoryWallStore();
  const WALL_URL_TTL_MS = 10 * 60_000;
  // 同一客户端 10 分钟内连续两次撞墙后，暂停自动抓取：这是第二道硬上限，
  // 防止模型改用「别的链接」继续试。只影响撞过墙的客户端，不影响正常用户。
  const WALL_WINDOW_MS = 10 * 60_000;
  const WALL_MAX_STRIKES = 2;

  /** 链接指纹：忽略协议，host + path + 排序后的查询串。 */
  function wallKey(raw: string): string | null {
    try {
      const url = new URL(raw);
      const params = [...url.searchParams.entries()]
        .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
        .map(([k, v]) => `${k}=${v}`)
        .join("&");
      return `${url.host.toLowerCase()}${url.pathname}${params ? `?${params}` : ""}`;
    } catch {
      return null;
    }
  }

  /**
   * 找出链接里藏着的目标链接（P1-2 第二道防线）。
   *
   * 实测模型撞墙后会改用镜像站绕路：r.jina.ai/<原链接>、
   * proxy.corsfix.com/?<原链接>、urlreader.vercel.app/?url=<编码后的原链接>。
   * 这些请求在代理层是「新链接」，但正文仍来自同一个被墙的地址。
   * 所以把嵌套的 http(s) 链接也解析出来，命中已记录的墙就直接拒绝。
   */
  function embeddedTargets(raw: string): string[] {
    const out = new Set<string>();
    let current = raw;
    for (let depth = 0; depth < 3; depth += 1) {
      // 每个 http(s):// 起点都切一段：既得到外层链接，也得到
      // r.jina.ai/https://目标 这种路径里嵌套的目标链接。
      for (const start of current.matchAll(/https?:\/\//gi)) {
        const candidate = current.slice(start.index).replace(/[),.;\s"'<>]+$/, "");
        if (!candidate) continue;
        out.add(candidate);
        try {
          const parsed = new URL(candidate);
          for (const value of parsed.searchParams.values()) {
            if (/^https?:\/\//i.test(value)) out.add(value);
          }
        } catch {
          // 截断/转义不完整的候选，忽略。
        }
      }
      let decoded = current;
      try {
        decoded = decodeURIComponent(current);
      } catch {
        break;
      }
      if (decoded === current) break;
      current = decoded;
    }
    return [...out];
  }

  async function noteVerificationWall(client: string): Promise<boolean> {
    const count = await wallStore.strike(client, WALL_WINDOW_MS);
    return count > WALL_MAX_STRIKES;
  }

  async function walled(ctx: RequestContext): Promise<boolean> {
    if (ctx.url === undefined) return false;
    const keys: string[] = [];
    for (const candidate of [ctx.url, ...embeddedTargets(ctx.url)]) {
      const key = wallKey(candidate);
      if (key !== null) keys.push(key);
    }
    return keys.length > 0 ? wallStore.isWalled(keys) : false;
  }

  async function refuseKnownWall(ctx: RequestContext): Promise<void> {
    if (!(await walled(ctx))) return;
    if (await noteVerificationWall(ctx.client)) {
      throw new ProxyError(
        429,
        "verification_wall_budget",
        "已连续遇到反爬验证，自动抓取暂时停用。请直接把正文粘贴给我，或换一个能打开的来源。",
        undefined,
        { retryable: false, reason: "verification_wall" },
      );
    }
    throw new ProxyError(
      422,
      "verification_wall",
      "该来源刚被反爬验证拦截，改用镜像站也读不到正文。请换一个来源，或把正文直接粘贴给我。",
      undefined,
      { retryable: false, reason: "verification_wall" },
    );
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

  async function sendFetchResult(
    res: ServerResponse,
    ctx: RequestContext,
    content: string,
    engine: "deepseek" | "browser",
    extra: { title?: string; finalUrl?: string; fallback?: boolean; fallbackFailed?: boolean } = {},
  ): Promise<number> {
    ctx.engine = engine;
    ctx.bytes = Buffer.byteLength(content);
    // P1-2：验证墙不当正文返回。给模型一句能收尾的话（换来源/粘贴正文），
    // 并标明 retryable=false；同时记账，重复抓同一链接会被直接挡回。
    //
    // 判定三条（都是实测抓到的形态）：
    //   1) 正文命中验证页特征（微信「环境异常」、Cloudflare 等）；
    //   2) 标题本身写着 Verify / 验证（微信 profile_ext 页只给 20 字节）；
    //   3) 正文短到不可能有用（<80 字）且没有标题（镜像站转发验证页时常见）。
    const trimmedContent = content.trim();
    const title = extra.title ?? "";
    const shortUnusable = trimmedContent.length < 80;
    const titleIsVerify = /^(verify|验证|安全验证|attention required|just a moment)/i.test(title.trim());
    const wallHit = detectVerificationWall(content) !== null
      || titleIsVerify
      || (engine === "browser" && shortUnusable && title.trim().length === 0);
    if (wallHit && ctx.url !== undefined) {
      // 记录直接链接和链接里嵌套的目标（镜像站绕路时，原站点同样失效）。
      const hitKeys: string[] = [];
      for (const candidate of [ctx.url, ...embeddedTargets(ctx.url)]) {
        const key = wallKey(candidate);
        if (key !== null) hitKeys.push(key);
      }
      if (hitKeys.length > 0) await wallStore.noteWalled(hitKeys, WALL_URL_TTL_MS);
      if (await noteVerificationWall(ctx.client)) {
        throw new ProxyError(
          429,
          "verification_wall_budget",
          "已连续遇到反爬验证，自动抓取暂时停用。请直接把正文粘贴给我，或换一个能打开的来源。",
          undefined,
          { retryable: false, reason: "verification_wall" },
        );
      }
      throw new ProxyError(
        422,
        "verification_wall",
        "该来源有反爬验证，无法自动读取正文。不要再重试这个链接；请换一个来源，或把正文直接粘贴给我。",
        undefined,
        { retryable: false, reason: "verification_wall" },
      );
    }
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

  // 研学智库 RAG 检索：转发到用户自部署的 PageIndex 知识库。
  // 上游地址固定由平台环境配置，实例不能控制目标主机——无 SSRF 面，无需 assertSafeFetchUrl。
  async function handleRag(req: IncomingMessage, res: ServerResponse, ctx: RequestContext): Promise<number> {
    const body = await readJsonObject(req, config.maxBodyBytes);
    const query = asString(body.query)?.trim() ?? "";
    if (query.length === 0) throw new ProxyError(400, "invalid_request", "缺少检索问题");
    if (query.length > 2000) throw new ProxyError(400, "invalid_request", "检索问题过长");
    ctx.query = query;
    let upstream: Response;
    try {
      upstream = await fetchImpl(`${config.ragBase}/api/query`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ query }),
        signal: AbortSignal.timeout(90_000),
      });
    } catch {
      throw new ProxyError(502, "upstream_unreachable", "研学智库暂时连不上，请稍后再试");
    }
    const text = await upstream.text();
    if (!upstream.ok) throw new ProxyError(502, "upstream_error", "研学智库返回错误", upstream.status);
    ctx.bytes = Buffer.byteLength(text);
    res.writeHead(200, { "content-type": "application/json; charset=utf-8" });
    res.end(text);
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
    await refuseKnownWall(ctx);
    const engine = asString(body.engine) ?? "auto";
    if (engine !== "auto" && engine !== "http" && engine !== "browser") {
      throw new ProxyError(400, "invalid_request", "engine 只能是 auto、http 或 browser");
    }

    if (engine === "browser") {
      const result = await performBrowse(url.toString(), config.browserTimeoutMs);
      return await sendFetchResult(res, ctx, result.content, "browser", {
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
      return await sendFetchResult(res, ctx, content, "deepseek");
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
      return await sendFetchResult(res, ctx, httpContent, "deepseek");
    }

    if (config.browserEnabled) {
      try {
        const result = await performBrowse(url.toString(), config.browserTimeoutMs);
        return await sendFetchResult(res, ctx, result.content, "browser", {
          fallback: true,
          ...(result.title === undefined ? {} : { title: result.title }),
          ...(result.finalUrl === undefined ? {} : { finalUrl: result.finalUrl }),
        });
      } catch (error) {
        // 浏览器也失败时，轻量抓取即使很薄也比直接报错有用。
        if (httpContent !== undefined) {
          return await sendFetchResult(res, ctx, httpContent, "deepseek", { fallbackFailed: true });
        }
        throw error;
      }
    }

    if (httpContent !== undefined) {
      return await sendFetchResult(res, ctx, httpContent, "deepseek");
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
    await refuseKnownWall(ctx);
    const requested = Number(body.timeoutMs);
    const timeoutMs = Number.isFinite(requested)
      ? Math.min(Math.max(Math.trunc(requested), 5_000), 60_000)
      : config.browserTimeoutMs;
    const result = await performBrowse(url.toString(), timeoutMs);
    return await sendFetchResult(res, ctx, result.content, "browser", {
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

  const mapService = createMapService({
    amapKey: config.mapAmapKey,
    upstreamBase: config.mapUpstreamBase,
    timeoutMs: config.mapTimeoutMs,
    maxStops: config.mapMaxStops,
  }, fetchImpl);

  /** 地图查询：密钥只在本进程；审计记录查询内容，不记录响应。 */
  async function handleMap(req: IncomingMessage, res: ServerResponse, ctx: RequestContext): Promise<number> {
    const body = await readJsonObject(req, config.maxBodyBytes);
    if (inFlight >= config.globalConcurrency) {
      throw new ProxyError(429, "too_many_requests", "当前请求较多，请稍后再试");
    }
    inFlight += 1;
    try {
      const { audit: auditText, ...result } = await mapService.handle(body);
      ctx.query = auditText;
      sendJson(res, 200, result);
      return 200;
    } catch (error) {
      if (error instanceof MapError) {
        ctx.query = typeof body.op === "string" ? body.op : undefined;
        throw new ProxyError(error.status, error.code, error.message, error.upstreamStatus);
      }
      throw error;
    } finally {
      inFlight -= 1;
    }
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
          mapConfigured: mapService.configured,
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
                : pathname === "/v1/tools/map" && method === "POST"
                ? "map"
                : pathname === "/v1/tools/rag" && method === "POST"
                  ? "rag"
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
              : route === "map"
              ? await handleMap(req, res, ctx)
              : route === "rag"
                ? await handleRag(req, res, ctx)
                : await handleMessages(req, res, ctx);
      } catch (error) {
        if (error instanceof ProxyError) {
          status = error.status;
          errorCode = error.code;
          upstreamStatus = error.upstreamStatus;
          if (!res.headersSent) sendError(res, error.status, error.code, error.message, error.extra);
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
