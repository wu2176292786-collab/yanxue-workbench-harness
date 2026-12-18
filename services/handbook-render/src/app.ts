/**
 * 手册隔离渲染签名服务 HTTP API（契约 §5.1）。
 *
 *   POST /render        Authorization: Bearer <租户JWT>
 *   GET  /healthz       → { ok, libreoffice, python }
 *   POST /admin/revoke  x-yx-admin: <YX_HANDBOOK_ADMIN_TOKEN>  { tenantId, instanceId }
 *
 * 只监听 yx-tenant-net 内网，无公网端口映射。任何一步失败整体报错，不产生
 * 半成品登记。调用方身份 = JWT 的 sub/inst；渲染服务自己拉数据、自己渲染、
 * 只签自己产出的字节（D1）。
 */
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { timingSafeEqual } from "node:crypto";
import { accessSync, constants as fsConstants } from "node:fs";
import { execFile } from "node:child_process";
import type { HandbookRenderConfig } from "./config.ts";
import { bearerTokenOf, verifyTenantToken } from "./jwt.ts";
import { KeyRegistry } from "./registry.ts";
import { RenderQueue, QueueTimeoutError } from "./queue.ts";
import { fetchRenderView, parseRenderInput, renderHandbook, RenderError, type RenderDeps } from "./render.ts";
import { uploadHandbook, UploadError } from "./upload.ts";

export interface AppDeps {
  config: HandbookRenderConfig;
  registry?: KeyRegistry;
  queue?: RenderQueue;
  fetchImpl?: typeof fetch;
  renderDeps?: Partial<RenderDeps>;
  /** 测试可注入：跳过真实二进制探测。 */
  healthProbe?: () => Promise<{ libreoffice: boolean; python: boolean }>;
}

function sendJson(res: ServerResponse, status: number, body: unknown): void {
  const payload = JSON.stringify(body);
  res.writeHead(status, {
    "content-type": "application/json; charset=utf-8",
    "cache-control": "no-store",
    "content-length": Buffer.byteLength(payload),
  });
  res.end(payload);
}

async function readJsonBody(req: IncomingMessage, maxBytes: number): Promise<unknown> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req) {
    const buf = chunk as Buffer;
    size += buf.length;
    if (size > maxBytes) throw new Error("body_too_large");
    chunks.push(buf);
  }
  if (size === 0) return {};
  try {
    return JSON.parse(Buffer.concat(chunks).toString("utf8"));
  } catch {
    throw new Error("invalid_json");
  }
}

function safeEqual(a: string, b: string): boolean {
  const bufA = Buffer.from(a);
  const bufB = Buffer.from(b);
  if (bufA.length !== bufB.length) return false;
  return timingSafeEqual(bufA, bufB);
}

async function probeBinary(command: string, args: string[], timeoutMs = 8_000): Promise<boolean> {
  return new Promise((resolve) => {
    try {
      execFile(command, args, { timeout: timeoutMs }, (error) => resolve(!error));
    } catch {
      resolve(false);
    }
  });
}

export function defaultHealthProbe(config: Pick<HandbookRenderConfig, "pythonPath" | "sofficeBin">): () => Promise<{ libreoffice: boolean; python: boolean }> {
  return async () => {
    const python = await probeBinary(config.pythonPath, ["-I", "-c", "import docx; print('ok')"]);
    const libreoffice = await probeBinary(config.sofficeBin, ["--version"]);
    return { libreoffice, python };
  };
}

export function createApp(deps: AppDeps): { server: Server; close: () => Promise<void> } {
  const { config } = deps;
  const registry = deps.registry ?? new KeyRegistry(config.keysDir, config.registryFile);
  const queue = deps.queue ?? new RenderQueue(config.concurrency);
  const healthProbe = deps.healthProbe ?? defaultHealthProbe(config);
  const renderDeps: RenderDeps = {
    pythonPath: config.pythonPath,
    sofficeBin: config.sofficeBin,
    fetchImpl: deps.fetchImpl,
    ...deps.renderDeps,
  };

  const server = createServer((req, res) => {
    void handle(req, res).catch((error) => {
      if (!res.headersSent) {
        sendJson(res, 500, { error: "render_failed", message: error instanceof Error ? error.message : "服务异常，请稍后重试" });
      } else {
        res.end();
      }
    });
  });

  async function handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const url = new URL(req.url ?? "/", "http://handbook-render");
    const method = (req.method ?? "GET").toUpperCase();

    if (method === "GET" && url.pathname === "/healthz") {
      let health = { libreoffice: false, python: false };
      try { health = await healthProbe(); } catch { /* 探测失败按不可用 */ }
      sendJson(res, 200, { ok: true, ...health });
      return;
    }

    if (method === "POST" && url.pathname === "/admin/revoke") {
      const adminHeader = req.headers["x-yx-admin"];
      if (typeof adminHeader !== "string" || !config.adminToken || !safeEqual(adminHeader, config.adminToken)) {
        sendJson(res, 403, { error: "forbidden", message: "无权执行该操作" });
        return;
      }
      let body: unknown;
      try {
        body = await readJsonBody(req, config.maxBodyBytes);
      } catch {
        sendJson(res, 422, { error: "render_input", message: "请求体格式不正确" });
        return;
      }
      const { tenantId, instanceId } = (body ?? {}) as { tenantId?: unknown; instanceId?: unknown };
      if (typeof tenantId !== "string" || typeof instanceId !== "string" || !tenantId || !instanceId) {
        sendJson(res, 422, { error: "render_input", message: "需要 tenantId 与 instanceId" });
        return;
      }
      try {
        const revoked = await registry.revoke(tenantId, instanceId);
        sendJson(res, 200, { ok: true, revoked });
      } catch {
        sendJson(res, 500, { error: "revoke_failed", message: "吊销密钥失败，请稍后重试" });
      }
      return;
    }

    if (method === "POST" && url.pathname === "/render") {
      const authHeader = req.headers.authorization;
      const bearer = bearerTokenOf(authHeader);
      if (!bearer.ok || !bearer.token) {
        sendJson(res, 401, { error: "unauthorized", message: "缺少租户凭据，请从工作台重新进入" });
        return;
      }
      const verified = verifyTenantToken(bearer.token, {
        secret: config.tenantTokenSecret,
        issuer: config.tenantTokenIssuer,
        audience: config.tenantTokenAudience,
      });
      if (!verified.ok) {
        sendJson(res, 403, { error: "forbidden", message: verified.message });
        return;
      }
      const { sub: tenantId, inst: instanceId } = verified.claims;
      if (typeof instanceId !== "string" || !instanceId) {
        sendJson(res, 403, { error: "forbidden", message: "租户凭据缺少实例标识" });
        return;
      }

      let body: unknown;
      try {
        body = await readJsonBody(req, config.maxBodyBytes);
      } catch (error) {
        const tooLarge = error instanceof Error && error.message === "body_too_large";
        sendJson(res, tooLarge ? 413 : 422, { error: "render_input", message: tooLarge ? "请求体过大" : "请求体不是合法 JSON" });
        return;
      }
      let input;
      try {
        input = parseRenderInput(body);
      } catch (error) {
        if (error instanceof RenderError) {
          sendJson(res, error.status, { error: error.code, message: error.message });
          return;
        }
        throw error;
      }

      // 同一次请求的 Authorization 头原样用于拉数据、上传、回读（D3）。
      const authorization = `Bearer ${bearer.token}`;
      try {
        const result = await queue.run(async () => {
          const view = await fetchRenderView(config.studyApiBase, input, authorization, deps.fetchImpl);
          const rendered = await renderHandbook(input, view, renderDeps);
          const key = await registry.privateKeyFor(tenantId, instanceId);
          const uploaded = await uploadHandbook(
            {
              projectId: input.projectId,
              audience: input.audience,
              format: input.format,
              bytes: rendered.bytes,
              handbookVersion: rendered.handbookVersion,
              inputRevision: rendered.inputRevision,
            },
            key.privateKeyPem,
            authorization,
            { base: config.studyApiBase, fetchImpl: deps.fetchImpl },
          );
          return { rendered, uploaded };
        });
        sendJson(res, 200, {
          ok: true,
          fileName: result.uploaded.fileName,
          edition: result.uploaded.edition,
          digest: result.uploaded.digest,
          title: result.rendered.title,
          inputRevision: result.rendered.inputRevision,
          handbookVersion: result.rendered.handbookVersion,
          format: result.rendered.format,
          bytes: result.rendered.bytes.length,
        });
      } catch (error) {
        if (error instanceof QueueTimeoutError) {
          sendJson(res, 503, { error: "render_failed", message: "手册制作排队较多，请稍后重试" });
          return;
        }
        if (error instanceof RenderError) {
          sendJson(res, error.status, { error: error.code, message: error.message });
          return;
        }
        if (error instanceof UploadError) {
          sendJson(res, error.status, { error: error.code, message: error.message });
          return;
        }
        sendJson(res, 500, { error: "render_failed", message: "手册制作失败，请稍后重试" });
      }
      return;
    }

    sendJson(res, 404, { error: "not_found", message: "接口不存在" });
  }

  return {
    server,
    close: () =>
      new Promise<void>((resolve) => {
        server.close(() => resolve());
        server.closeAllConnections?.();
      }),
  };
}

/** 供 main.ts 做启动前目录权限检查（keys 卷 0700）。 */
export function ensureKeysDirWritable(keysDir: string): void {
  accessSync(keysDir, fsConstants.W_OK | fsConstants.X_OK);
}
