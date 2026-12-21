/**
 * 实例子域的 PPT 工作区桥 `/__yx/photo-deck/*`（反向代理式，与雷达桥同一安家位置）。
 *
 * PPT 工作区是独立运行的平台侧服务（plugins/study-photo-deck/server/workspace.ts），
 * 按 x-yx-user 头隔离每用户的 state/照片/导出。浏览器在工作台同源访问；
 * Spawner 在解析实例之前代理到上游，请求不进容器、实例零配置。
 *
 * 安全纪律：
 * - 账户身份=x-yx-tenant（取值=平台会话 tenantId；本产品一租户=一账户，与实例 Agent
 *   所持 JWT 的 sub 对齐，两条通路落到同一批工作区）。同名头客户端自传一律剥掉
 * - x-yx-internal 是桥↔上游的内网共享密钥——上游只凭它信任 x-yx-tenant；
 *   实例网络里的直连者不知道密钥，仿造头无效（实例通路只能走租户 JWT）
 * - authorization / 平台会话 Cookie 一律不转发（上游不需要，也不该够得着）
 * - 写方法（POST/PUT/DELETE）要求同源 Origin，与雷达桥同一 CSRF 姿势
 */

import type { IncomingMessage, ServerResponse } from "node:http";
import { Agent as HttpAgent, request as httpRequest } from "node:http";

const photoDeckAgent = new HttpAgent({
  keepAlive: true,
  keepAliveMsecs: 30_000,
  maxSockets: 128,
  maxFreeSockets: 32,
});
import type { SessionUser } from "../auth/sessions.ts";

export const PHOTO_DECK_BRIDGE_PREFIX = "/__yx/photo-deck/";

/** 客户端→上游 透传时一律丢弃的头（逐跳头 + 平台凭据 + 身份伪造面） */
const DROP_REQUEST_HEADERS = new Set([
  "host", "connection", "keep-alive", "proxy-authenticate", "proxy-authorization",
  "te", "trailer", "transfer-encoding", "upgrade",
  "cookie", "x-yx-user", "x-yx-tenant", "x-yx-internal", "authorization",
]);

const DROP_RESPONSE_HEADERS = new Set([
  "connection", "keep-alive", "transfer-encoding", "set-cookie",
]);

function writePlain(res: ServerResponse, status: number, body: string): void {
  const payload = Buffer.from(body, "utf8");
  res.writeHead(status, {
    "content-type": "text/plain; charset=utf-8",
    "content-length": String(payload.length),
    "cache-control": "no-store",
  });
  res.end(payload);
}

/**
 * 代理一个请求到 PPT 工作区上游。
 * upstream 形如 "http://photo-deck:4199"（无尾部斜杠）；空 = 未配置，一律 503。
 */
export async function servePhotoDeckBridge(
  upstream: string | null,
  internalSecret: string | null,
  user: SessionUser,
  req: IncomingMessage,
  res: ServerResponse,
): Promise<void> {
  if (!upstream) return writePlain(res, 503, "PPT 工作区服务暂不可用。");

  const url = new URL(req.url ?? "/", "http://local");
  // 去掉桥前缀转发；前缀之后为空视为根
  const tail = url.pathname.slice(PHOTO_DECK_BRIDGE_PREFIX.length);
  const path = "/" + tail + (url.search ?? "");

  const headers: Record<string, string> = {};
  for (const [name, value] of Object.entries(req.headers)) {
    const lower = name.toLowerCase();
    if (DROP_REQUEST_HEADERS.has(lower)) continue;
    if (typeof value === "string") headers[lower] = value;
    else if (Array.isArray(value)) headers[lower] = value.join(", ");
  }
  headers["x-yx-tenant"] = user.tenantId;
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
        agent: photoDeckAgent,
        timeout: 120_000, // AI 生图/写文案最长约一分钟，留足余量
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
      if (!res.headersSent) writePlain(res, 504, "PPT 工作区响应超时。");
      resolve();
    });
    upstreamReq.on("error", () => {
      if (!res.headersSent) writePlain(res, 502, "PPT 工作区服务连接失败。");
      resolve();
    });
    req.on("aborted", () => upstreamReq.destroy());
    req.pipe(upstreamReq);
  });
}
