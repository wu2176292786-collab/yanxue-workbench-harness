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
  errorResponse,
  normalizeUpstreamError,
  requestId,
  type YxError,
} from "./errors.ts";
import { AdmissionQueue, QueueFullError, QueueTimeoutError, type Admission } from "./queue.ts";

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

function multipartModel(body: Buffer): string | null {
  const marker = Buffer.from('name="model"');
  const at = body.indexOf(marker);
  if (at < 0) return null;
  const headerEnd = body.indexOf(Buffer.from("\r\n\r\n"), at);
  if (headerEnd < 0) return null;
  const start = headerEnd + 4;
  const end = body.indexOf(Buffer.from("\r\n"), start);
  if (end < 0) return null;
  return body.subarray(start, end).toString("utf8").trim() || null;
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
  const allowed = isImage ? config.imageModels : config.textModels;
  const other = isImage ? config.textModels : config.imageModels;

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
    if (HOP_BY_HOP.has(name)) continue;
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

function sendError(res: ServerResponse, err: YxError, id: string): void {
  const payload = errorResponse(err, id);
  if (res.headersSent) {
    res.end();
    return;
  }
  res.writeHead(payload.status, { ...payload.headers, "content-length": Buffer.byteLength(payload.body) });
  res.end(payload.body);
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

export function createGatewayFront(config: FrontConfig): GatewayFront {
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
    const kind = routeKind(path);

    let admission: Admission | null = null;
    let closed = false;

    try {
      if (kind === "other") {
        // Health, model listing, management API: forward untouched (body
        // included), no whitelist and no queue.
        const raw = await readBody(req, config.maxBodyBytes);
        await proxy(req, res, id, raw, null);
        return;
      }

      const key = extractKey(req);
      if (!key) {
        sendError(res, { status: 401, code: "invalid_api_key", details: {} }, id);
        return;
      }

      const body = await readBody(req, config.maxBodyBytes);
      const model = kind === "image_edit" ? multipartModel(body) : jsonModel(body);

      const rejected = whitelistError(model, kind, config);
      if (rejected) {
        sendError(res, rejected, id);
        return;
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
          if (error instanceof QueueFullError || error instanceof QueueTimeoutError) {
            sendError(res, queueError(error), id);
            return;
          }
          // Client disconnected while waiting: nothing was charged.
          res.destroy();
          return;
        }
      }

      await proxy(req, res, id, body, admission, key);
    } catch (error) {
      const tooLarge = error as YxError;
      if (typeof tooLarge === "object" && tooLarge !== null && "status" in tooLarge && "code" in tooLarge) {
        sendError(res, tooLarge, id);
      } else {
        sendError(res, { status: 500, code: "internal_error", details: {} }, id);
      }
    } finally {
      admission?.release();
    }
  });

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
    close: () =>
      new Promise<void>((resolve, reject) => {
        const forceTimer = setTimeout(() => server.closeAllConnections(), 3000);
        forceTimer.unref();
        server.close((error) => {
          clearTimeout(forceTimer);
          if (error) reject(error);
          else resolve();
        });
        server.closeIdleConnections();
      }),
  };
}
