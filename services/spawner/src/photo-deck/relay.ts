/**
 * 实例内 Agent 工具到 PPT 工作区的内网中继 `/internal/photo-deck/*`。
 *
 * 为什么存在：生产实证（2026-12-18，tcpdump 级）runsc 实例在 tenant-net 上
 * 只能到达 compose 项目内既有的服务端点，任何新挂到 tenant-net 的上游
 * （photo-deck、对照探针容器、任意 IP）SYN 全部石沉大海——而实例到
 * spawner:8080 的通路是平台既有的可靠链路。所以实例通路的最终形态是：
 *
 *   实例 host 工具 --(租户 JWT)--> spawner:8080/internal/photo-deck/*
 *      --(x-yx-internal + x-yx-tenant)--> photo-deck(spawner-net)
 *
 * 与浏览器桥（bridge.ts）同一上游、同一身份头契约，落到同一批工作区。
 *
 * 安全纪律：
 * - 只认 Authorization: Bearer <租户JWT>——verifyTenantToken 全项校验
 *   （签名/iss/aud/nbf/exp）；JWT 不是浏览器自动携带的凭据，无 CSRF 面
 * - 转发时剥掉 authorization/cookie，改注入 x-yx-internal+x-yx-tenant；
 *   上游只信内网共享密钥，即使中继本身被绕过也仿造不了身份
 * - 失败一律简洁文案，不回显上游细节
 */

import type { IncomingMessage, ServerResponse } from "node:http";
import { request as httpRequest } from "node:http";
import { verifyTenantToken } from "../tenant-token.ts";
import type { InstanceConfig } from "../config.ts";

export const PHOTO_DECK_RELAY_PREFIX = "/internal/photo-deck";

const DROP_REQUEST_HEADERS = new Set([
  "host", "connection", "keep-alive", "proxy-authenticate", "proxy-authorization",
  "te", "trailer", "transfer-encoding", "upgrade",
  "cookie", "x-yx-user", "x-yx-tenant", "x-yx-internal", "authorization",
]);

const DROP_RESPONSE_HEADERS = new Set([
  "connection", "keep-alive", "transfer-encoding",
]);

function writeJson(res: ServerResponse, status: number, error: string): void {
  const payload = Buffer.from(JSON.stringify({ error }), "utf8");
  res.writeHead(status, {
    "content-type": "application/json; charset=utf-8",
    "content-length": String(payload.length),
    "cache-control": "no-store",
  });
  res.end(payload);
}

/**
 * 命中前缀则处理并返回 true。upstream 形如 "http://photo-deck:4199"（无尾斜杠）。
 */
export async function servePhotoDeckRelay(
  upstream: string | null,
  internalSecret: string | null,
  tokenConfig: Pick<InstanceConfig, "tenantTokenSecret" | "tenantTokenIssuer" | "tenantTokenAudience">,
  req: IncomingMessage,
  res: ServerResponse,
): Promise<boolean> {
  const url = new URL(req.url ?? "/", "http://local");
  if (url.pathname !== PHOTO_DECK_RELAY_PREFIX && !url.pathname.startsWith(PHOTO_DECK_RELAY_PREFIX + "/")) {
    return false;
  }
  if (!upstream) {
    writeJson(res, 503, "PPT 工作区服务暂不可用。");
    return true;
  }
  const auth = (req.headers.authorization ?? "").trim();
  const token = auth.toLowerCase().startsWith("bearer ") ? auth.slice(7).trim() : "";
  const claims = token ? verifyTenantToken(token, tokenConfig) : null;
  if (!claims) {
    writeJson(res, 401, "unauthenticated");
    return true;
  }

  const needed = req.method === "GET" || req.method === "HEAD" ? "study:read" : "study:write";
  if (typeof claims.scope !== "string" || !claims.scope.split(/\s+/).includes(needed)) {
    writeJson(res, 403, "forbidden");
    return true;
  }

  const tail = url.pathname.slice(PHOTO_DECK_RELAY_PREFIX.length);
  const path = (tail === "" ? "/" : tail) + (url.search ?? "");

  const headers: Record<string, string> = {};
  for (const [name, value] of Object.entries(req.headers)) {
    const lower = name.toLowerCase();
    if (DROP_REQUEST_HEADERS.has(lower)) continue;
    if (typeof value === "string") headers[lower] = value;
    else if (Array.isArray(value)) headers[lower] = value.join(", ");
  }
  headers["x-yx-tenant"] = claims.sub;
  if (internalSecret) headers["x-yx-internal"] = internalSecret;

  const target = new URL(upstream);
  await new Promise<void>((resolve) => {
    const upstreamReq = httpRequest(
      {
        hostname: target.hostname,
        port: target.port || 80,
        method: req.method,
        path,
        headers,
        timeout: 120_000, // 与桥一致：AI 生图/写文案最长约一分钟
      },
      (upstreamRes) => {
        const outHeaders: Record<string, string | string[]> = {};
        for (const [name, value] of Object.entries(upstreamRes.headers)) {
          const lower = name.toLowerCase();
          if (DROP_RESPONSE_HEADERS.has(lower)) continue;
          if (value !== undefined) outHeaders[lower] = value as string | string[];
        }
        res.writeHead(upstreamRes.statusCode ?? 502, outHeaders);
        upstreamRes.pipe(res);
        res.on("finish", () => resolve());
        res.on("close", () => resolve());
      },
    );
    upstreamReq.on("timeout", () => {
      upstreamReq.destroy();
      if (!res.headersSent) writeJson(res, 504, "PPT 工作区响应超时。");
      resolve();
    });
    upstreamReq.on("error", () => {
      if (!res.headersSent) writeJson(res, 502, "PPT 工作区服务连接失败。");
      resolve();
    });
    req.on("aborted", () => upstreamReq.destroy());
    req.pipe(upstreamReq);
  });
  return true;
}
