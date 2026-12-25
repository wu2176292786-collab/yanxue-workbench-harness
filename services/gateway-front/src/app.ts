import { A5_GENERATE, A5_RESULT, A5_STATUS, A5_PRICE_MODEL, type A5Rejection, parseA5ImageBody, verifyA5Dispatch } from './student-a5-paid.ts';
import { createPaidPptRecovery, paidPptKey } from './paid-ppt-recovery.ts';
import { verifyShowcasePng } from "./showcase-receipts.ts";
import { inspectInlinePng, normalizeShowcaseResult } from "./showcase-result.ts";
/**
 * Gateway front: the contract §6 error envelope, the §5 model whitelist and the
 * TASK-2.3 per-user concurrency gate, in front of LiteLLM.
 *
 * Success responses are streamed through untouched (SSE included) after adding
 * advisory headers. Only non-2xx bodies are parsed and rewritten.
 */

import { createHash } from "node:crypto";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { Readable } from "node:stream";

import type { FrontConfig } from "./config.ts";
import {
  createSafeLogger,
  fingerprint,
  redactUrl,
  type LogSink,
} from "../../shared/log-redact.ts";
import {
  errorResponse,
  normalizeUpstreamError,
  requestId,
  type YxError,
} from "./errors.ts";
import { AdmissionQueue, QueueFullError, QueueTimeoutError, type Admission } from "./queue.ts";
import {
  ImageQuota,
  RedisClient,
  RedisQuotaStore,
  type QuotaReservation,
  type ReserveOutcome,
  type SettleOutcome,
} from "../../image-quota/src/index.ts";

type RouteKind = "text" | "image_generation" | "image_edit" | "other";

const TEXT_PATHS = new Set(["/v1/chat/completions", "/v1/messages", "/chat/completions", "/messages"]);
const IMAGE_GEN_PATHS = new Set(["/v1/images/generations", "/images/generations"]);
const IMAGE_EDIT_PATHS = new Set(["/v1/images/edits", "/images/edits"]);

function routeKind(path: string): RouteKind {
  if (TEXT_PATHS.has(path)) return "text";
  if (IMAGE_GEN_PATHS.has(path)) return "image_generation";
  if (IMAGE_EDIT_PATHS.has(path)) return "image_edit";
  return "other";
}

function headerValue(req: IncomingMessage, name: string): string | null {
  const value = req.headers[name];
  if (Array.isArray(value)) return value[0] ?? null;
  return value ?? null;
}

function extractKey(req: IncomingMessage): string | null {
  const auth = headerValue(req, "authorization");
  if (auth) {
    const match = /^Bearer\s+(.+)$/i.exec(auth.trim());
    if (match) return match[1]!.trim();
  }
  const apiKey = headerValue(req, "x-api-key");
  return apiKey?.trim() || null;
}

function bodyTooLarge(): YxError {
  return { status: 413, code: "image_too_large", details: { scope: "request_body" } };
}

async function readBody(req: IncomingMessage, maxBytes: number): Promise<Buffer> {
  const declared = Number(headerValue(req, "content-length") ?? "");
  if (Number.isFinite(declared) && declared > maxBytes) throw bodyTooLarge();

  const chunks: Buffer[] = [];
  let total = 0;
  for await (const chunk of req) {
    const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    total += buffer.length;
    if (total > maxBytes) throw bodyTooLarge();
    chunks.push(buffer);
  }
  return Buffer.concat(chunks);
}

function jsonModel(body: Buffer): string | null {
  try {
    const parsed = JSON.parse(body.toString("utf8")) as { model?: unknown };
    return typeof parsed.model === "string" ? parsed.model : null;
  } catch {
    return null;
  }
}

function multipartField(body: Buffer, name: string): string | null {
  const marker = Buffer.from(`name="${name}"`);
  const at = body.indexOf(marker);
  if (at < 0) return null;
  const headerEnd = body.indexOf(Buffer.from("\r\n\r\n"), at);
  if (headerEnd < 0) return null;
  const start = headerEnd + 4;
  const end = body.indexOf(Buffer.from("\r\n"), start);
  if (end < 0) return null;
  return body.subarray(start, end).toString("utf8").trim() || null;
}

function multipartModel(body: Buffer): string | null {
  return multipartField(body, "model");
}

function jsonString(body: Buffer, field: string): string | null {
  try {
    const parsed = JSON.parse(body.toString("utf8")) as Record<string, unknown>;
    const value = parsed?.[field];
    return typeof value === "string" ? value : null;
  } catch {
    return null;
  }
}

/** 请求里的 size（只认形状像尺寸的短串），仅用于日志；不校验、不转发。 */
function requestedSize(body: Buffer, kind: RouteKind): string | null {
  const raw = kind === "image_edit" ? multipartField(body, "size") : jsonString(body, "size");
  return raw && /^[0-9]{1,6}x[0-9]{1,6}$/.test(raw) ? raw : null;
}

function whitelistError(
  model: string | null,
  kind: RouteKind,
  config: FrontConfig,
): YxError | null {
  if (!model) {
    return { status: 400, code: "invalid_request", details: { scope: "model" } };
  }
  const isImage = kind === "image_generation" || kind === "image_edit";
  // 管理台新增模型后无需重启：catalog 按 mtime 缓存读取，读不到才回落
  // 启动时的环境变量白名单。
  const dynamic = config.catalog?.() ?? null;
  const textModels = dynamic?.text ?? config.textModels;
  const imageModels = dynamic?.image ?? config.imageModels;
  const allowed = isImage ? imageModels : textModels;
  const other = isImage ? textModels : imageModels;

  if (allowed.includes(model)) return null;
  if (other.includes(model)) {
    return { status: 400, code: "invalid_request", details: { scope: "endpoint_model_mismatch", model } };
  }
  return { status: 403, code: "model_not_allowed", details: { scope: "model_whitelist", model } };
}

interface BudgetEntry {
  maxBudgetUsd: number | null;
  spendUsd: number;
  fetchedAt: number;
  permanent: boolean;
}

class BudgetHeaders {
  readonly #config: FrontConfig;
  readonly #cache = new Map<string, BudgetEntry>();

  constructor(config: FrontConfig) {
    this.#config = config;
  }

  #hash(key: string): string {
    return createHash("sha256").update(key).digest("hex");
  }

  async #lookup(key: string): Promise<BudgetEntry | null> {
    if (!this.#config.masterKey) return null;
    const hash = this.#hash(key);
    const cached = this.#cache.get(hash);
    if (cached && Date.now() - cached.fetchedAt < 30_000) return cached;

    try {
      const res = await fetch(
        `${this.#config.upstreamBase}/key/info?key=${encodeURIComponent(hash)}`,
        {
          headers: { authorization: `Bearer ${this.#config.masterKey}` },
          signal: AbortSignal.timeout(800),
        },
      );
      if (!res.ok) return cached ?? null;
      const payload = (await res.json()) as { info?: Record<string, unknown> };
      const info = payload.info ?? {};
      const entry: BudgetEntry = {
        maxBudgetUsd: typeof info.max_budget === "number" ? info.max_budget : null,
        spendUsd: typeof info.spend === "number" ? info.spend : 0,
        fetchedAt: Date.now(),
        permanent: false,
      };
      this.#cache.set(hash, entry);
      return entry;
    } catch {
      return cached ?? null;
    }
  }

  async remainingHeader(key: string): Promise<string | null> {
    const entry = await this.#lookup(key);
    if (!entry || entry.maxBudgetUsd === null) return null;
    const remainingUsd = Math.max(0, entry.maxBudgetUsd - entry.spendUsd);
    return (remainingUsd / this.#config.usdPerCny).toFixed(2);
  }

  observeSpend(key: string, headerSpend: string | null): void {
    if (!headerSpend) return;
    const spend = Number(headerSpend);
    if (!Number.isFinite(spend)) return;
    const hash = this.#hash(key);
    const entry = this.#cache.get(hash);
    if (entry) entry.spendUsd = spend;
  }
}

const HOP_BY_HOP = new Set([
  "connection", "keep-alive", "proxy-authenticate", "proxy-authorization",
  "te", "trailer", "transfer-encoding", "upgrade", "host", "content-length",
]);

function forwardedHeaders(req: IncomingMessage, id: string): Record<string, string> {
  const headers: Record<string, string> = {};
  for (const [name, value] of Object.entries(req.headers)) {
    if (value === undefined) continue;
    if (HOP_BY_HOP.has(name) || name === "x-yx-desk" || name === "x-yx-a5-time" || name === "x-yx-a5-dispatch") continue;
    headers[name] = Array.isArray(value) ? value.join(", ") : value;
  }
  headers["x-request-id"] = id;
  return headers;
}

function responseHeaders(upstream: Response, id: string): Record<string, string> {
  const headers: Record<string, string> = {};
  upstream.headers.forEach((value, name) => {
    const lower = name.toLowerCase();
    if (HOP_BY_HOP.has(lower)) return;
    // Provider/internal hints are not part of the client contract.
    if (lower.startsWith("x-litellm-") || lower.startsWith("llm_provider-")) return;
    if (lower === "x-request-id") return;
    headers[lower] = value;
  });
  headers["x-request-id"] = id;
  return headers;
}

/** 最近一次经 sendError 发出的错误码，按响应对象记；访问日志用它补 error_code。 */
const errorCodeByResponse = new WeakMap<ServerResponse, string>();

function sendError(res: ServerResponse, err: YxError, id: string): void {
  const payload = errorResponse(err, id);
  const code = payload.headers["x-yanxue-error-code"];
  if (code) errorCodeByResponse.set(res, code);
  if (res.headersSent) {
    res.end();
    return;
  }
  res.writeHead(payload.status, { ...payload.headers, "content-length": Buffer.byteLength(payload.body) });
  res.end(payload.body);
}

// A generic 502, an upstream failure or a missing receipt is *not* proof
// of non-billing. Only a committed pre-settlement rejection has these headers.
function sendA5Rejection(res:ServerResponse,id:string,reason:A5Rejection) {
  res.setHeader('cache-control','private, no-store');
  res.setHeader('x-yx-a5-metered','0');
  res.setHeader('x-yx-a5-rejected',reason);
  sendError(res,{status:502,code:'upstream_error',details:{}},id);
}

function queueError(err: unknown): YxError {
  if (err instanceof QueueFullError) {
    return { status: 429, code: "queue_full", details: { queue_position: err.position, retry_after_seconds: 10 } };
  }
  if (err instanceof QueueTimeoutError) {
    return { status: 503, code: "queue_timeout", details: { queue_position: err.position, retry_after_seconds: 5 } };
  }
  return { status: 500, code: "internal_error", details: {} };
}

export interface GatewayFront {
  server: Server;
  queue: AdmissionQueue;
  close(): Promise<void>;
}

/** `n` from a generation body; edits always reserve one (contract §7.3 #3). */
function generationImageCount(body: Buffer): number | null {
  try {
    const parsed = JSON.parse(body.toString("utf8")) as { n?: unknown };
    if (parsed === null || typeof parsed !== "object") return null;
    if (parsed.n === undefined || parsed.n === null) return 1;
    if (typeof parsed.n !== "number" || !Number.isInteger(parsed.n) || parsed.n < 1) return null;
    return parsed.n;
  } catch {
    return null;
  }
}

/** Number of images in a success body, or null when the shape is unexpected. */
function imageDataCount(payload: Buffer): number | null {
  try {
    const parsed = JSON.parse(payload.toString("utf8")) as { data?: unknown };
    if (parsed === null || typeof parsed !== "object") return null;
    if (!Array.isArray(parsed.data)) return null;
    return parsed.data.length;
  } catch {
    return null;
  }
}

/**
 * 实例出站白名单只放行网关，公网图片 URL 在实例内必然取不到（实测
 * `getaddrinfo EAI_AGAIN d.tokenfree.dev`）。上游返回 `data[].url` 时由
 * 网关（可出公网）下载并内联成 `b64_json`，实例只认标准 data[] 字段。
 * 下载会重试；仍然失败时由调用方明确报错并退还额度，不把 URL 交给实例——
 * 实例拿到 URL 只会报一个看不懂的 DNS 错误，而这张图已经被计了数。
 */
const INLINE_IMAGE_MAX_BYTES = 16 * 1024 * 1024;
const positiveInt = (raw: string | undefined, fallback: number) => {
  const value = Number(raw);
  return Number.isInteger(value) && value > 0 ? value : fallback;
};
/** 单次下载时限。高画质大图从上游的图床取回来，实测会超过 15 秒。 */
const inlineTimeoutMs = () => positiveInt(process.env.YX_IMAGE_INLINE_TIMEOUT_MS, 40_000);
const inlineAttempts = () => positiveInt(process.env.YX_IMAGE_INLINE_ATTEMPTS, 3);

function isPrivateImageHost(hostname: string): boolean {
  const host = hostname.trim().toLowerCase().replace(/^\[|\]$/g, "");
  if (host === "localhost" || host.endsWith(".localhost")) return true;
  if (host === "::1" || host.startsWith("fc") || host.startsWith("fd") || host.startsWith("fe80:")) return true;
  const v4 = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(host);
  if (!v4) return false;
  const [a, b] = [Number(v4[1]), Number(v4[2])];
  return a === 127 || a === 10 || a === 0 || (a === 169 && b === 254) || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168);
}

async function inlineImageUrls(
  payload: Buffer,
  logger: ReturnType<typeof createSafeLogger>,
  requestIdValue: string,
): Promise<{ payload: Buffer; inlined: number; failed: number } | null> {
  let parsed: unknown;
  try {
    parsed = JSON.parse(payload.toString("utf8"));
  } catch {
    return null;
  }
  if (parsed === null || typeof parsed !== "object") return null;
  const data = (parsed as { data?: unknown }).data;
  if (!Array.isArray(data) || data.length === 0) return null;

  let inlined = 0;
  let failed = 0;
  let bytesIn = 0;
  await Promise.all(data.map(async (entry) => {
    if (entry === null || typeof entry !== "object" || Array.isArray(entry)) return;
    const item = entry as Record<string, unknown>;
    const url = typeof item.url === "string" ? item.url.trim() : "";
    if (!url || url.startsWith("data:")) return;
    let target: URL;
    try {
      target = new URL(url);
    } catch {
      return;
    }
    if (target.protocol !== "http:" && target.protocol !== "https:") return;
    // 防 SSRF：上游返回的 URL 不能指向内网。测试用本地图片服务时显式放行。
    if (isPrivateImageHost(target.hostname) && process.env.YX_IMAGE_INLINE_ALLOW_PRIVATE !== "1") {
      logger.event({ event: "image_url_inline_blocked", request_id: requestIdValue, host: target.host });
      return;
    }
    const attempts = inlineAttempts();
    let lastError = "";
    for (let attempt = 1; attempt <= attempts; attempt += 1) {
      try {
        const response = await fetch(target, {
          redirect: "follow",
          signal: AbortSignal.timeout(inlineTimeoutMs()),
        });
        if (!response.ok) throw new Error(`HTTP ${response.status}`);
        const declared = Number(response.headers.get("content-length") ?? "");
        if (Number.isFinite(declared) && declared > INLINE_IMAGE_MAX_BYTES) throw new Error("image too large");
        const bytes = Buffer.from(await response.arrayBuffer());
        if (bytes.length === 0) throw new Error("empty image body");
        if (bytes.length > INLINE_IMAGE_MAX_BYTES) throw new Error("image too large");
        const mediaType = (response.headers.get("content-type") ?? "").split(";")[0]!.trim().toLowerCase();
        item.b64_json = bytes.toString("base64");
        if (mediaType.startsWith("image/")) item.mime_type = mediaType;
        delete item.url;
        inlined += 1;
        bytesIn += bytes.length;
        if (attempt > 1) logger.event({ event: "image_url_inline_retried", request_id: requestIdValue, host: target.host, attempt });
        return;
      } catch (error) {
        lastError = error instanceof Error ? error.message : String(error);
        // 图片太大重试也没用。
        if (lastError === "image too large") break;
      }
    }
    failed += 1;
    logger.event({
      event: "image_url_inline_failed",
      request_id: requestIdValue,
      host: target.host,
      attempts,
      error: lastError,
    });
  }));

  if (inlined === 0) return { payload, inlined, failed };
  logger.event({
    event: "image_url_inlined",
    request_id: requestIdValue,
    inlined,
    failed,
    bytes: bytesIn,
  });
  return { payload: Buffer.from(JSON.stringify(parsed)), inlined, failed };
}

async function writeChunk(res: ServerResponse, chunk: Uint8Array): Promise<void> {
  if (res.write(chunk)) return;
  await new Promise<void>((resolve) => res.once("drain", resolve));
}

/**
 * 薄积分层 v1：生图结算成功后的记账事件出口。
 * 只写「明文密钥 SHA-256 + 张数 + 自然日」，不写密钥明文与提示词。
 */
export interface CreditEventSink {
  recordImage(input: {
    keyHash: string;
    count: number;
    day: string;
    idempotencyKey: string;
    /** 用户请求的生图模型 id；Spawner 按它归因到对应定价行。 */
    model?: string | null;
  }): Promise<void>;
  close?(): Promise<void>;
}

export class RedisCreditEventSink implements CreditEventSink {
  readonly #redis: RedisClient;
  readonly #streamKey: string;

  constructor(redis: RedisClient, streamKey: string) {
    this.#redis = redis;
    this.#streamKey = streamKey;
  }

  async recordImage(input: {
    keyHash: string;
    count: number;
    day: string;
    idempotencyKey: string;
    model?: string | null;
  }): Promise<void> {
    const fields = [
      "hash",
      input.keyHash,
      "count",
      String(input.count),
      "day",
      input.day,
      // 幂等键本身可能是用户提供的，做一次摘要再入流，避免把任意文本写进事件。
      "idem",
      createHash("sha256").update(input.idempotencyKey).digest("hex").slice(0, 32),
    ];
    if (input.model) fields.push("model", input.model);
    await this.#redis.command([
      "XADD",
      this.#streamKey,
      "MAXLEN",
      "~",
      "50000",
      "*",
      ...fields,
    ]);
  }

  async close(): Promise<void> {
    await this.#redis.close().catch(() => undefined);
  }
}

export interface GatewayFrontDeps {
  /**
   * 日志出口（TASK-4.3）。默认 stdout；测试注入捕获器。任何一条日志都会
   * 先经过 shared/log-redact，密钥 / Cookie / 手机号 / 身份证号不会落原文。
   */
  logger?: LogSink;
  /** 测试可注入假 sink；生产由 config.creditEvents 自动创建。 */
  creditSink?: CreditEventSink | null;
}

export function createGatewayFront(config: FrontConfig, deps: GatewayFrontDeps = {}): GatewayFront {
  const logger = createSafeLogger(deps.logger ?? ((line) => console.log(line)));
  const quotaLogger: LogSink = (line) => logger(line);

  // Keep the client so shutdown closes the socket (tests inject a store and
  // create no client).
  let quotaRedis: RedisClient | null = null;
  // Keep duplicate detection and settlement even for uncapped deployments.
  const quotaSettings = config.quota ?? (config.creditEvents ? {
    dailyLimit: 0, maxPerRequest: 10, maxSettleBytes: 32 * 1024 * 1024,
    redisUrl: config.creditEvents.redisUrl,
  } : null);
  let quotaStore = config.quota?.store ?? null;
  const sharedStream = !quotaStore && !deps.creditSink && config.creditEvents &&
    config.creditEvents.redisUrl === quotaSettings?.redisUrl ? config.creditEvents.streamKey : undefined;
  if (quotaSettings && !quotaStore) {
    quotaRedis = new RedisClient({ url: quotaSettings.redisUrl });
    quotaStore = new RedisQuotaStore(quotaRedis, sharedStream);
  }
  const pptRecovery = config.pptRecovery && config.masterKey && sharedStream && quotaRedis
    ? createPaidPptRecovery({ ...config.pptRecovery, masterKey:config.masterKey, upstreamBase:config.upstreamBase },quotaRedis)
    : null;
  const a5Recovery = config.studentA5Recovery && config.masterKey && sharedStream && quotaRedis
    ? createPaidPptRecovery({ ...config.studentA5Recovery, namespace:'student-a5',
        masterKey:config.masterKey,upstreamBase:config.upstreamBase },quotaRedis)
    : null;
  const quota: ImageQuota | null = quotaSettings && quotaStore
    ? new ImageQuota({ dailyLimit: quotaSettings.dailyLimit, store: quotaStore, logger: quotaLogger })
    : null;


  // 生图记账事件出口：与配额共用 Redis；测试可注入。
  const deskHash=process.env.YX_DESK_GATEWAY_KEY_HASH;
  const deskInstance=process.env.YX_DESK_ROTATING==='on'?process.env.YX_DESK_PILOT_INSTANCE:undefined;
  const deskRedis=(deskInstance?/^inst_[a-f0-9]{16}$/.test(deskInstance):deskHash&&/^[a-f0-9]{64}$/.test(deskHash))&&config.creditEvents
    ?new RedisClient({url:config.creditEvents.redisUrl}):null;
  let creditSink: CreditEventSink | null = deps.creditSink ?? null;
  let creditRedis: RedisClient | null = null;
  if (!sharedStream && !creditSink && config.creditEvents) {
    creditRedis = new RedisClient({ url: config.creditEvents.redisUrl });
    creditSink = new RedisCreditEventSink(creditRedis, config.creditEvents.streamKey);
  }

  const queue = new AdmissionQueue({
    perUser: config.perUserConcurrency,
    global: config.globalConcurrency,
    maxWaitMs: config.queueMaxWaitMs,
    capacity: config.queueCapacity,
  });
  const budgets = new BudgetHeaders(config);

  const server = createServer(async (req, res) => {
    const url = new URL(req.url ?? "/", "http://gateway.local");
    const path = url.pathname;
    const id = requestId(headerValue(req, "x-request-id"));
    // Reject a misplaced pilot marker before any image handling or reservation.
    const deskMarker=headerValue(req,'x-yx-desk');
    if(deskMarker!==null&&(deskMarker!=='v1'||req.url!=='/v1/chat/completions'||req.method!=='POST')){
      sendError(res,{status:400,code:'invalid_request',details:{}},id);return;
    }
    const isA5 = path === A5_GENERATE;
    const kind = isA5 ? 'image_generation' : routeKind(path);
    if (path === A5_RESULT || path === A5_STATUS) {
      const attempt = url.searchParams.get('key');
      res.setHeader('cache-control','private, no-store');
      if (req.method !== 'GET' || !a5Recovery || !await a5Recovery.authorize(extractKey(req)) ||
          (path === A5_RESULT && !paidPptKey(attempt))) {
        sendError(res,{status:404,code:'invalid_request',details:{}},id);return;
      }
      if (path === A5_STATUS) {
        res.writeHead(200,{'content-type':'application/json'});
        res.end(JSON.stringify({mode:'student-a5-existing-credits-v1',model:A5_PRICE_MODEL}));return;
      }
      try {
        const png = await a5Recovery.get(attempt!);
        if (!png) {
          const reason=await a5Recovery.a5Rejection(attempt!);
          if(reason) return sendA5Rejection(res,id,reason);
        }
        if (!png) { res.writeHead(202,{'content-type':'application/json'});res.end('{"state":"pending"}');return; }
        res.writeHead(200,{'content-type':'application/json','x-yx-a5-metered':'1','x-content-type-options':'nosniff'});
        res.end(JSON.stringify({data:[{b64_json:png.toString('base64')}]}));return;
      } catch {
        sendError(res,{status:503,code:'upstream_error',details:{}},id);return;
      }
    }
    const pptMarker=headerValue(req,"x-yx-ppt-page")==="v1";
    const pptPaid=config.pptMeterOnly===true && !!sharedStream;
    if(path==="/v1/showcase/paid-status" && req.method==="GET" && pptPaid &&
       extractKey(req) && extractKey(req)!==config.masterKey){
      const paidResult = headerValue(req,'x-yx-ppt-receipt')==='v1' && pptRecovery && await pptRecovery.authorize(extractKey(req));
      res.writeHead(200,{"cache-control":"private, no-store","content-type":"application/json"});
      res.end(JSON.stringify({mode:"ppt-existing-credits-v1",...(paidResult?{paidResult:true}:{})}));
      return;
    }
    if(path==="/v1/showcase/paid-result" && req.method==="GET") {
      const attempt=url.searchParams.get('key');
      res.setHeader('cache-control','private, no-store');
      if (!pptRecovery || !paidPptKey(attempt) || !await pptRecovery.authorize(extractKey(req))) {
        sendError(res,{status:404,code:"invalid_request",details:{}},id);return;
      }
      try {
        const png=await pptRecovery.get(attempt);
        if (!png) {res.writeHead(202,{'content-type':'application/json'});res.end('{"state":"pending"}');return;}
        res.writeHead(200,{'content-type':'application/json','x-yx-ppt-metered':'1','x-content-type-options':'nosniff'});
        res.end(JSON.stringify({data:[{b64_json:png.toString('base64')}]}));return;
      } catch {
        sendError(res,{status:503,code:"upstream_error",details:{}},id);return;
      }
    }
    const wantsReceipt=headerValue(req,'x-yx-ppt-receipt');
    if (wantsReceipt!==null && (!pptMarker || wantsReceipt!=='v1' || !pptRecovery ||
        !await pptRecovery.authorize(extractKey(req)))) {
      sendError(res,{status:403,code:"invalid_request",details:{}},id);return;
    }
    if(pptMarker && (!pptPaid || kind!=="image_edit" || req.method!=="POST" ||
       !/^[0-9a-f]{64}$/.test(headerValue(req,"idempotency-key")??""))){
      sendError(res,{status:503,code:"upstream_error",details:{}},id);return;
    }
    if (isA5 && (!a5Recovery || req.method !== 'POST' || url.search ||
        !paidPptKey(headerValue(req,'idempotency-key')) || pptMarker || wantsReceipt ||
        headerValue(req,'content-type')?.split(';')[0] !== 'application/json')) {
      sendError(res,{status:404,code:'invalid_request',details:{}},id);return;
    }
    const startedAt = Date.now();

    let admission: Admission | null = null;
    let closed = false;
    let reservation: QuotaReservation | null = null;
    let proxyStarted = false;
    let keyFingerprint: string | null = null;
    // 访问日志要能按模型 / 尺寸 / 错误码定位（生图比例问题排查）；只记这三个
    // 字段，请求体与请求头一律不落盘。
    let requestModel: string | null = null;
    let requestSize: string | null = null;

    try {
      if (path === "/v1/showcase" || path.startsWith("/v1/showcase/") ||
          path === "/showcase" || path.startsWith("/showcase/")) {
        // Until the trusted control-plane adapter is mounted, this namespace is never forwarded.
        sendError(res, { status: 503, code: "upstream_error", details: { scope: "showcase_disabled" } }, id);
        return;
      }
      if (config.isolatedShowcase && (req.method !== "POST" || req.url !== "/v1/images/edits" ||
          !/^[a-f0-9]{64}$/.test(headerValue(req, "idempotency-key") ?? ""))) {
        sendError(res, { status: 400, code: "invalid_request", details: {} }, id);
        return;
      }
      if (kind === "other") {
        // Health, model listing, management API: forward untouched (body
        // included), no whitelist and no queue.
        const raw = await readBody(req, config.maxBodyBytes);
        await proxy(req, res, id, raw, null);
        return;
      }

      const key = extractKey(req);
      if (!key || (config.isolatedShowcase && key === config.masterKey)) {
        sendError(res, { status: 401, code: "invalid_api_key", details: {} }, id);
        return;
      }
      // 只记录指纹，不记录密钥本身；同一密钥在日志里仍可关联。
      keyFingerprint = fingerprint(key);

      const body = await readBody(req, isA5 ? 8192 : config.maxBodyBytes);
      const a5Request = isA5 ? parseA5ImageBody(body) : null;
      if (isA5 && (!a5Request || !a5Recovery || !config.studentA5Recovery ||
          !verifyA5Dispatch({secret:config.studentA5Recovery.secret,key,attempt:headerValue(req,'idempotency-key')!,
            stamp:headerValue(req,'x-yx-a5-time'),signature:headerValue(req,'x-yx-a5-dispatch'),body,now:Date.now()}) ||
          !await a5Recovery.authorize(key))) {
        sendError(res,{status:403,code:'invalid_request',details:{}},id);return;
      }
      const model = kind === "image_edit" ? multipartModel(body) : jsonModel(body);
      requestModel = model;
      if (kind === "image_generation" || kind === "image_edit") requestSize = requestedSize(body, kind);

      const rejected = whitelistError(model, kind, config);
      if (rejected) {
        sendError(res, rejected, id);
        return;
      }

      const isImage = kind === "image_generation" || kind === "image_edit";
      const keyHash = createHash("sha256").update(key).digest("hex");

      // §7.1 order: auth -> whitelist -> (budget, LiteLLM-side) -> image count
      // -> concurrency queue -> upstream. The count is reserved before the
      // queue so a queued request cannot bypass the daily limit; every queue
      // failure releases it.
      if (pptMarker && key === config.masterKey) { sendError(res,{status:403,code:"invalid_request",details:{}},id);return; }
      // 2026-12-15（用户决策）：所有非 master key 的生图统一计量——pptMeterOnly 试点
      // 模式下普通生图曾整体绕过配额与积分，等于免费出图。现在普通生图与 PPT/A5
      // 走同一条预订-结算-记账管线；试点的回执恢复通道（receipt/paid-status/paid-result）
      // 由 pptMarker/isA5 各自独立控制，不受影响。
      if (isImage && quota && quotaSettings && key !== config.masterKey) {
        const requested = kind === "image_edit" ? 1 : generationImageCount(body);
        if (requested === null) {
          sendError(res, {
            status: 400,
            code: "invalid_request",
            details: { scope: "image_count" },
          }, id);
          return;
        }
        if (requested > quotaSettings.maxPerRequest) {
          sendError(res, {
            status: 400,
            code: "invalid_request",
            details: { scope: "image_count", max_per_request: quotaSettings.maxPerRequest },
          }, id);
          return;
        }

        // A client-supplied idempotency key wins; otherwise the gateway's own
        // per-request id (already unique) keeps retries from double counting.
        const idempotencyKey = headerValue(req, "idempotency-key")?.trim() || id;
        let outcome: ReserveOutcome;
        try {
          outcome = await quota.reserve({ userKeyHash: keyHash, idempotencyKey, count: requested });
        } catch (error) {
          logger.event({
            event: "image_quota_unavailable",
            request_id: id,
            error,
          });
          sendError(res, {
            status: 500,
            code: "internal_error",
            details: { scope: "image_quota", retry_after_seconds: 5 },
          }, id);
          return;
        }

        if (outcome.status === "exhausted") {
          sendError(res, imageQuotaError(quota, outcome, requested), id);
          return;
        }
        if (outcome.status === "duplicate") {
          sendError(res, {
            status: 429,
            code: "concurrency_limited",
            details: {
              scope: "duplicate_idempotency_key",
              state: outcome.state,
              retry_after_seconds: 1,
            },
          }, id);
          return;
        }
        reservation = outcome.reservation;
      }

      if (key !== config.masterKey) {
        const controller = new AbortController();
        const onClose = () => {
          if (!closed) controller.abort();
        };
        res.on("close", () => {
          closed = true;
          onClose();
        });
        try {
          admission = await queue.acquire(key, controller.signal);
        } catch (error) {
          await releaseReservation(reservation, "queue_unavailable");
          if (error instanceof QueueFullError || error instanceof QueueTimeoutError) {
            sendError(res, queueError(error), id);
            return;
          }
          // Client disconnected while waiting: nothing was charged.
          res.destroy();
          return;
        }
      }

      const recovery = isA5 ? a5Recovery : wantsReceipt === 'v1' ? pptRecovery : null;
      if (recovery && (!reservation || !await recovery.claim(reservation.idempotencyKey))) {
        await releaseReservation(reservation,'ppt_receipt_claim_denied');
        res.writeHead(202,{'content-type':'application/json','cache-control':'private, no-store'});
        res.end('{"state":"pending"}');return;
      }
      proxyStarted = true;
      if (isImage) {
        await proxyImage(req, res, id, body, admission, key, reservation, model, pptMarker || isA5, recovery, a5Request?.size);
      } else {
        await proxy(req, res, id, body, admission, key);
      }
    } catch (error) {
      // Never reached the upstream: the reservation is unused and must go back.
      // If proxyImage threw mid-flight it handles its own accounting; a
      // reservation left in `reserved` is the conservative outcome.
      if (reservation && !proxyStarted) {
        await releaseReservation(reservation, "handler_error");
      }
      const tooLarge = error as YxError;
      if (typeof tooLarge === "object" && tooLarge !== null && "status" in tooLarge && "code" in tooLarge) {
        sendError(res, tooLarge, id);
      } else {
        sendError(res, { status: 500, code: "internal_error", details: {} }, id);
      }
    } finally {
      admission?.release();
      // 访问日志只写路由、状态、耗时与密钥指纹；请求体、请求头一律不落盘。
      logger.event({
        event: "gateway_request",
        request_id: id,
        method: req.method ?? "GET",
        path: redactUrl(req.url),
        route: kind,
        status: res.headersSent ? res.statusCode : 0,
        duration_ms: Date.now() - startedAt,
        key_fingerprint: keyFingerprint,
        model: requestModel,
        size: requestSize,
        error_code: errorCodeByResponse.get(res) ?? null,
      });
    }
  });

  function imageQuotaError(
    instance: ImageQuota,
    outcome: Extract<ReserveOutcome, { status: "exhausted" }>,
    requested: number,
  ): YxError {
    return {
      status: 422,
      code: "image_quota_exhausted",
      details: {
        scope: "user_daily_image_quota",
        limit: outcome.limit,
        used: outcome.used,
        remaining: outcome.remaining,
        requested,
        reset_at: instance.resetAt(),
        retry_after_seconds: instance.secondsToReset(),
      },
    };
  }

  async function releaseReservation(
    reservation: QuotaReservation | null,
    reason: string,
  ): Promise<void> {
    if (!quota || !reservation) return;
    try {
      const result = await quota.release({ reservation });
      if (!result.applied) {
        logger.event({
          event: "image_quota_release_skipped",
          reason,
          day: reservation.day,
          detail: "reservation was not in state reserved",
        });
      }
    } catch (error) {
      // Fail safe: the reservation stays counted. Reconciliation handles it.
      logger.event({
        event: "image_quota_release_failed",
        reason,
        day: reservation.day,
        error,
      });
    }
  }

  async function settleReservation(
    reservation: QuotaReservation | null,
    actual: number,
    model: string | null = null,
    pptReceipt?: { key:string; digest:string },
  ): Promise<SettleOutcome | null> {
    if (!quota || !reservation) return null;
    try {
      const outcome = await quota.settle({ reservation, actual, model, pptReceipt });
      // 记账事件只在状态真正从 reserved → committed 时发一次；
      // 重复 settle 不会重复扣费（Spawner 侧还有幂等键兜底）。
      if (outcome.applied && creditSink && outcome.actual > 0) {
        await creditSink
          .recordImage({
            keyHash: reservation.userKeyHash,
            count: outcome.actual,
            day: reservation.day,
            idempotencyKey: reservation.idempotencyKey,
            model,
          })
          .catch((error: unknown) => {
            logger.event({ event: "credits_image_event_failed", error });
          });
      }
      return outcome;
    } catch (error) {
      // The image was produced; keep the reservation counted and tell ops.
      logger.event({
        event: "image_quota_settle_failed",
        day: reservation.day,
        actual,
        error,
      });
      return null;
    }
  }

  async function keepUnknownReservation(
    reservation: QuotaReservation | null,
    reason: string,
  ): Promise<void> {
    if (!quota || !reservation) return;
    try {
      await quota.markUnknown({ reservation, detail: `reason=${reason}` });
      logger.event({
        event: "image_quota_unknown",
        reason,
        day: reservation.day,
        reserved: reservation.reserved,
      });
    } catch (error) {
      logger.event({
        event: "image_quota_unknown_failed",
        reason,
        error,
      });
    }
  }

  function queueHeaders(admission: Admission | null): Record<string, string> {
    if (admission?.queued) {
      return {
        "x-yanxue-queue-wait-ms": String(admission.waitMs),
        "x-yanxue-queue-position": "1",
      };
    }
    return { "x-yanxue-queue-wait-ms": "0" };
  }

  async function proxyImage(
    req: IncomingMessage,
    res: ServerResponse,
    id: string,
    body: Buffer,
    admission: Admission | null,
    key: string,
    reservation: QuotaReservation | null,
    model: string | null,
    paidPpt: boolean,
    recovery: ReturnType<typeof createPaidPptRecovery> | null,
    a5Size?: '1024x1536' | '1536x1024',
  ): Promise<void> {
    const strictImage = config.isolatedShowcase || paidPpt;
    async function rejectA5(reason:A5Rejection) {
      // The provider may have done work. Hold its quota, never issue another
      // submission, and only assert zero Workbench charge after the CAS.
      await keepUnknownReservation(reservation,'a5_invalid_'+reason);
      if (reservation && recovery && await recovery.rejectA5(reservation.idempotencyKey,reason).catch(()=>false))
        return sendA5Rejection(res,id,reason);
      sendError(res,{status:502,code:'upstream_error',details:{}},id);
    }
    const upstreamUrl = `${config.upstreamBase}${a5Size ? "/v1/images/generations" : req.url ?? "/"}`;
    const imageHeaders=forwardedHeaders(req,id);
    delete imageHeaders["x-yx-ppt-page"];
    delete imageHeaders["x-yx-ppt-receipt"];
    delete imageHeaders["x-yx-a5-time"];
    delete imageHeaders["x-yx-a5-dispatch"];
    let upstream: Response;
    try {
      upstream = await fetch(upstreamUrl, {
        method: req.method,
        ...(strictImage ? { redirect: "error" as const, signal: AbortSignal.timeout(290_000) } : {}),
        headers: imageHeaders,
        body: body.length > 0 ? body : undefined,
      });
    } catch (cause) {
      if (config.isolatedShowcase) logger.event({
        event: "showcase_edit_upstream_transport", request_id: id,
        failure: cause instanceof Error && cause.name === "TimeoutError" ? "timeout" : "transport_error",
      });
      // Connection failed: the provider may still have generated the image.
      // Contract §7.3 #6 keeps the reservation rather than risking a free image.
      await keepUnknownReservation(reservation, "upstream_connect_error");
      sendError(res, {
        status: 504,
        code: "upstream_timeout",
        details: {
          scope: "image_generation",
          outcome: "unknown",
          retry_after_seconds: null,
        },
      }, id);
      return;
    }

    if (config.isolatedShowcase) {
      const upstreamId = upstream.headers.get("x-litellm-call-id") ?? upstream.headers.get("x-request-id");
      logger.event({
        event: "showcase_edit_upstream_response", request_id: id, http_status: upstream.status,
        upstream_request_id: upstreamId && /^(?:req[_-][a-zA-Z0-9]{8,80}|[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12})$/i.test(upstreamId) ? upstreamId : null,
      });
    }
    if (strictImage && upstream.status !== 200) {
      await upstream.body?.cancel().catch(() => {});
      await keepUnknownReservation(reservation, "isolated_upstream_failure");
      sendError(res, { status: 502, code: "upstream_error", details: {} }, id);
      return;
    }
    if (upstream.status >= 400) {
      const text = await upstream.text().catch(() => "");
      let parsed: unknown = null;
      try {
        parsed = text ? JSON.parse(text) : null;
      } catch {
        parsed = { error: { message: text.slice(0, 500) } };
      }
      const normalized = normalizeUpstreamError(
        upstream.status,
        parsed,
        upstream.headers.get("retry-after"),
      );
      if (normalized.code === "upstream_timeout") {
        await keepUnknownReservation(reservation, "upstream_timeout");
      } else {
        // An explicit upstream error means no image was delivered.
        await releaseReservation(reservation, `upstream_${upstream.status}`);
      }
      sendError(res, normalized, id);
      return;
    }

    const headersOut = responseHeaders(upstream, id);
    Object.assign(headersOut, queueHeaders(admission));
    if (a5Size) {
      delete headersOut['x-yx-a5-rejected'];
      delete headersOut['x-yx-a5-metered'];
    }
    if (key) {
      budgets.observeSpend(key, upstream.headers.get("x-litellm-key-spend"));
      const budgetRemaining = await budgets.remainingHeader(key);
      if (budgetRemaining !== null) headersOut["x-yanxue-budget-remaining-cny"] = budgetRemaining;
    }

    const settleCap = quotaSettings?.maxSettleBytes ?? 32 * 1024 * 1024;
    const declared = Number(upstream.headers.get("content-length") ?? "");
    const tooLargeToInspect = Number.isFinite(declared) && declared > settleCap;

    if (strictImage && (tooLargeToInspect || !upstream.body)) {
      await upstream.body?.cancel().catch(() => {});
      if (a5Size) return rejectA5('envelope');
      await keepUnknownReservation(reservation, "isolated_invalid_body");
      sendError(res, { status: 502, code: "upstream_error", details: {} }, id);
      return;
    }
    if (tooLargeToInspect || !upstream.body) {
      // Body too large to buffer safely: settle at the reserved count (never
      // under-counts) and forward as-is.
      if (reservation) {
        const settled = await settleReservation(reservation, reservation.reserved, model);
        if (settled && settled.limit > 0) headersOut["x-yanxue-image-remaining"] = String(settled.remaining);
      }
      res.writeHead(upstream.status, headersOut);
      if (upstream.body) {
        const stream = Readable.fromWeb(upstream.body as never);
        stream.on("error", () => res.destroy());
        stream.pipe(res);
        await new Promise<void>((resolve) => {
          res.on("close", resolve);
          res.on("finish", resolve);
        });
      } else {
        res.end();
      }
      return;
    }

    const reader = upstream.body.getReader();
    const chunks: Uint8Array[] = [];
    let size = 0;
    let overflow = false;
    try {
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        if (!value) continue;
        chunks.push(value);
        size += value.length;
        if (size > settleCap) {
          overflow = true;
          break;
        }
      }
    } catch {
      // The body broke mid-stream: the outcome is unknown, keep the reservation.
      await keepUnknownReservation(reservation, "response_stream_error");
      sendError(res, {
        status: 504,
        code: "upstream_timeout",
        details: { scope: "image_generation", outcome: "unknown", retry_after_seconds: null },
      }, id);
      return;
    }

    if (strictImage && overflow) {
      await reader.cancel().catch(() => {});
      if (a5Size) return rejectA5('envelope');
      await keepUnknownReservation(reservation, "isolated_response_overflow");
      sendError(res, { status: 502, code: "upstream_error", details: {} }, id);
      return;
    }
    if (overflow) {
      if (reservation) {
        const settled = await settleReservation(reservation, reservation.reserved, model);
        if (settled && settled.limit > 0) headersOut["x-yanxue-image-remaining"] = String(settled.remaining);
      }
      res.writeHead(upstream.status, headersOut);
      try {
        for (const chunk of chunks) await writeChunk(res, chunk);
        for (;;) {
          const { done, value } = await reader.read();
          if (done) break;
          if (value) await writeChunk(res, value);
        }
        res.end();
      } catch {
        await keepUnknownReservation(reservation, "response_stream_error");
        res.destroy();
      }
      return;
    }

    const payload = Buffer.concat(chunks.map((chunk) => Buffer.from(chunk)));
    // 实例无公网出口：上游若只给 URL，网关先下载并内联成 b64_json。
    if (config.isolatedShowcase && normalizeShowcaseResult(payload).kind !== "png") {
      await keepUnknownReservation(reservation, "isolated_missing_png");
      sendError(res, { status: 502, code: "upstream_error", details: {} }, id);
      return;
    }
    let pptReceipt: { key:string; digest:string }|undefined;
    if (a5Size) {
      const candidate=inspectInlinePng(payload);
      if (candidate.kind!=='png') return rejectA5(candidate.reason);
      const w=candidate.bytes.readUInt32BE(16), h=candidate.bytes.readUInt32BE(20);
      const requested=a5Size==='1024x1536' ? 2/3 : 3/2;
      if (w<640 || h<640 || w*h>16_000_000 || Math.abs((w/h)/requested-1)>.02)
        return rejectA5('dimensions');
      try { verifyShowcasePng(candidate.bytes,'student-a5'); }
      catch { return rejectA5('format'); }
      if (!reservation || !recovery) return rejectA5('staging');
      try { pptReceipt=await recovery.stage(reservation.idempotencyKey,candidate.bytes); }
      catch { return rejectA5('staging'); }
    } else if (paidPpt) {
      try {
        const normalized=normalizeShowcaseResult(payload);
        if(normalized.kind!=="png")throw Error("no inline PNG");
        verifyShowcasePng(normalized.bytes,"ppt");
        if (recovery) pptReceipt=await recovery.stage(reservation!.idempotencyKey,normalized.bytes);
      } catch {
        await keepUnknownReservation(reservation,"ppt_invalid_image");
        sendError(res,{status:502,code:"upstream_error",details:{}},id);return;
      }
    }
    const inlined = strictImage ? null : await inlineImageUrls(payload, logger, id);
    if (inlined !== null && inlined.failed > 0) {
      // 图已经在上游生成，但取不回来：实例没有公网，URL 交给它也打不开。
      // 明确告诉用户重试，并退还这次占用的张数。
      await releaseReservation(reservation, "image_download_failed");
      sendError(res, {
        status: 502,
        code: "upstream_error",
        details: { scope: "image_generation", reason: "image_download_failed" },
      }, id);
      return;
    }
    const outbound = inlined !== null && inlined.inlined > 0 ? inlined.payload : payload;
    if (outbound !== payload) {
      delete headersOut["content-length"];
      delete headersOut["content-encoding"];
    }
    const actual = imageDataCount(outbound);

    if (actual === 0) {
      // D15: an empty data array is an upstream error, never a delivered image.
      await releaseReservation(reservation, "empty_image_data");
      sendError(res, {
        status: 502,
        code: "upstream_error",
        details: { scope: "image_generation", reason: "empty_image_data" },
      }, id);
      return;
    }

    if (actual === null) {
      // Unparseable success body: conservative — keep the reservation counted
      // and pass the body through so the client sees the same failure.
      await keepUnknownReservation(reservation, "unparseable_image_body");
      res.writeHead(upstream.status, headersOut);
      res.end(payload);
      return;
    }

    const settled = await settleReservation(reservation, actual, model,pptReceipt);
    if(paidPpt && (!settled?.applied || settled.actual!==1)){
      sendError(res,{status:502,code:"upstream_error",details:{}},id);return;
    }
    if(paidPpt)headersOut[a5Size ? "x-yx-a5-metered" : "x-yx-ppt-metered"]="1";
    if (settled && settled.limit > 0) headersOut["x-yanxue-image-remaining"] = String(settled.remaining);
    res.writeHead(upstream.status, headersOut);
    res.end(outbound);
  }

  async function proxy(
    req: IncomingMessage,
    res: ServerResponse,
    id: string,
    body: Buffer | null,
    admission: Admission | null,
    key?: string,
  ): Promise<void> {
    const upstreamUrl = `${config.upstreamBase}${req.url ?? "/"}`;
    const headers = forwardedHeaders(req, id);
    // The opt-in single-item pilot uses the same admission, authentication and credit path.
    // Keep the join independent of the worker-reported response id. No prompts in Redis.
    let receiptKey:string|undefined;
    let receiptHash=deskHash;
    if(headerValue(req,'x-yx-desk')==='v1'){
      const task=headerValue(req,'idempotency-key')??'';
      if(!deskRedis){sendError(res,{status:503,code:'upstream_error',details:{}},id);return}
      if(!body||!/^[a-f0-9-]{36}$/.test(task)||
         !jsonModel(body)||JSON.parse(body.toString()).stream!==false){
        sendError(res,{status:400,code:'invalid_request',details:{}},id);return;
      }
      if(deskInstance){
        const issued=await deskRedis.command(['GET','yx:desk:permit:'+deskInstance+':'+task]);
        receiptHash=typeof issued==='string'?issued:undefined;
      }
      if(!key||createHash('sha256').update(key).digest('hex')!==receiptHash||jsonModel(body)!=='MiniMax-M3.1-Flash'){
        sendError(res,{status:403,code:'model_not_allowed',details:{}},id);return;
      }
      receiptKey='yx:desk:v1:'+task;
      const ok=await deskRedis.command(['SET',receiptKey,'pending','NX','EX',2592000]);
      if(ok!=='OK'){sendError(res,{status:409,code:'invalid_request',details:{}},id);return}
    }
    let upstream: Response;
    try {
      upstream = await fetch(upstreamUrl, {
        method: req.method,
        headers,
        body: body && body.length > 0 ? body : undefined,
      });
    } catch {
      sendError(res, { status: 502, code: "upstream_error", details: { retry_after_seconds: 5 } }, id);
      return;
    }

    if (upstream.status >= 400) {
      const text = await upstream.text().catch(() => "");
      let parsed: unknown = null;
      try {
        parsed = text ? JSON.parse(text) : null;
      } catch {
        parsed = { error: { message: text.slice(0, 500) } };
      }
      const normalized = normalizeUpstreamError(upstream.status, parsed, upstream.headers.get("retry-after"));
      sendError(res, normalized, id);
      return;
    }

    const headersOut = responseHeaders(upstream, id);
    if (admission?.queued) {
      headersOut["x-yanxue-queue-wait-ms"] = String(admission.waitMs);
      headersOut["x-yanxue-queue-position"] = "1";
    } else {
      headersOut["x-yanxue-queue-wait-ms"] = "0";
    }

    if (key) {
      budgets.observeSpend(key, upstream.headers.get("x-litellm-key-spend"));
      const remaining = await budgets.remainingHeader(key);
      if (remaining !== null) headersOut["x-yanxue-budget-remaining-cny"] = remaining;
    }

    if(receiptKey&&deskRedis){
      const chunks:Buffer[]=[];
      let size=0;
      if(upstream.body)for await(const chunk of Readable.fromWeb(upstream.body as never)){
        size+=chunk.length;
        if(size>1024*1024)throw Error('oversize desk response');
        chunks.push(Buffer.from(chunk));
      }
      const bytes=Buffer.concat(chunks);
      const refs=[upstream.headers.get('x-litellm-call-id'),jsonString(bytes,'id')]
        .filter((v):v is string=>typeof v==='string'&&/^[\w.:/-]{1,200}$/.test(v));
      if(refs.length){
        const record=JSON.stringify({refs:[...new Set(refs)],hash:receiptHash,model:'MiniMax-M3.1-Flash'});
        await deskRedis.command(['SET',receiptKey,record,'XX','EX',2592000]);
      }
      delete headersOut['content-encoding'];
      headersOut['content-length']=String(bytes.length);
      res.writeHead(upstream.status,headersOut);res.end(bytes);return;
    }
    res.writeHead(upstream.status, headersOut);
    if (!upstream.body) {
      res.end();
      return;
    }
    const stream = Readable.fromWeb(upstream.body as never);
    stream.on("error", () => res.destroy());
    stream.pipe(res);
    await new Promise<void>((resolve) => {
      res.on("close", resolve);
      res.on("finish", resolve);
    });
  }

  return {
    server,
    queue,
    close: async () => {
      await new Promise<void>((resolve, reject) => {
        const forceTimer = setTimeout(() => server.closeAllConnections(), 3000);
        forceTimer.unref();
        server.close((error) => {
          clearTimeout(forceTimer);
          if (error) reject(error);
          else resolve();
        });
        server.closeIdleConnections();
      });
      await quotaRedis?.close().catch(() => undefined);
      if (deskRedis) await deskRedis.close().catch(()=>undefined);
      if (creditRedis) await creditRedis.close().catch(() => undefined);
      else await creditSink?.close?.().catch(() => undefined);
    },
  };
}
