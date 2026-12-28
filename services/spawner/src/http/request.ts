/**
 * HTTP 基础工具：请求体读取、客户端 IP、同源校验、统一安全响应头。
 * 不引入 Express/Koa，减少依赖面；行为对测试可注入。
 */

import type { IncomingMessage } from "node:http";
import type { SpawnerConfig } from "../config.ts";
import { AppError } from "../errors.ts";

export interface RequestContext {
  ip: string;
  userAgent: string | null;
}

export function clientIp(req: IncomingMessage, config: Pick<SpawnerConfig, "trustProxy">): string {
  if (config.trustProxy) {
    const forwarded = req.headers["x-forwarded-for"];
    const raw = Array.isArray(forwarded) ? forwarded[0] : forwarded;
    if (raw) {
      const first = raw.split(",")[0]?.trim();
      if (first) return first;
    }
  }
  const address = req.socket.remoteAddress ?? "unknown";
  return address.startsWith("::ffff:") ? address.slice(7) : address;
}

export function requestContext(req: IncomingMessage, config: Pick<SpawnerConfig, "trustProxy">): RequestContext {
  const ua = req.headers["user-agent"];
  return {
    ip: clientIp(req, config),
    userAgent: typeof ua === "string" ? ua : null,
  };
}

export async function readBody(req: IncomingMessage, limitBytes: number): Promise<Buffer> {
  const chunks: Buffer[] = [];
  let total = 0;
  for await (const chunk of req) {
    const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    total += buf.length;
    if (total > limitBytes) {
      throw new AppError("payload_too_large");
    }
    chunks.push(buf);
  }
  return Buffer.concat(chunks);
}

function mediaType(req: IncomingMessage): string {
  const raw = req.headers["content-type"];
  if (typeof raw !== "string") return "";
  return raw.split(";")[0]!.trim().toLowerCase();
}

export async function readJson(
  req: IncomingMessage,
  limitBytes: number,
): Promise<Record<string, unknown>> {
  const type = mediaType(req);
  if (type !== "application/json") throw new AppError("unsupported_media_type");
  const body = await readBody(req, limitBytes);
  if (body.length === 0) throw new AppError("invalid_request");
  try {
    const parsed = JSON.parse(body.toString("utf8")) as unknown;
    if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
      throw new AppError("invalid_request");
    }
    return parsed as Record<string, unknown>;
  } catch (error) {
    if (error instanceof AppError) throw error;
    throw new AppError("invalid_request", { message: "提交的数据不是合法的 JSON。" });
  }
}

export async function readForm(
  req: IncomingMessage,
  limitBytes: number,
): Promise<URLSearchParams> {
  const type = mediaType(req);
  if (type !== "application/x-www-form-urlencoded") {
    throw new AppError("unsupported_media_type");
  }
  const body = await readBody(req, limitBytes);
  return new URLSearchParams(body.toString("utf8"));
}

/**
 * 同源校验（CSRF 纵深防御）：
 * - 浏览器提交表单/JSON 时会带 Origin；Host 必须与公开基址或当前 Host 同源；
 * - 没有 Origin 的非浏览器客户端（curl/测试）放行，真正的保护仍是 SameSite Cookie；
 * - 带 Origin 且不匹配 → 403，不区分具体原因。
 */
export function assertSameOrigin(req: IncomingMessage, config: Pick<SpawnerConfig, "publicBaseUrl">): void {
  const origin = req.headers.origin;
  if (typeof origin !== "string" || origin === "") return;
  const allowed = new Set<string>();
  try {
    allowed.add(new URL(config.publicBaseUrl).origin);
  } catch {
    // 配置已校验，这里只是兜底。
  }
  const host = req.headers.host;
  if (host) {
    const proto = req.headers["x-forwarded-proto"] === "https" ? "https" : "http";
    allowed.add(`${proto}://${host}`);
  }
  if (!allowed.has(origin)) throw new AppError("forbidden");
}

export function applySecurityHeaders(headers: Record<string, string>, config: Pick<SpawnerConfig, "env">): void {
  headers["x-content-type-options"] = "nosniff";
  headers["referrer-policy"] = "same-origin";
  headers["x-frame-options"] = "DENY";
  headers["cache-control"] = "no-store";
  if (config.env === "production") {
    headers["strict-transport-security"] = "max-age=31536000; includeSubDomains";
  }
}

/** HTML 页面专用 CSP：不允许任何脚本，样式只允许内联（页面无 JS）。 */
export const HTML_CSP =
  "default-src 'none'; style-src 'unsafe-inline'; img-src 'self' data:; form-action 'self'; frame-ancestors 'none'; base-uri 'none'";

/**
 * 登录 / 注册页 CSP：密码框「眼睛」切换需要一小段脚本，但只放行本次响应
 * 带 nonce 的内联脚本——不用 'unsafe-inline'、不引入外部源、禁止 eval。
 * nonce 每次请求随机生成，响应头与页面 script 标签必须一致。
 */
export function authCsp(nonce: string): string {
  return `default-src 'none'; script-src 'nonce-${nonce}'; style-src 'unsafe-inline'; img-src 'self' data:; font-src 'self'; form-action 'self'; frame-ancestors 'none'; base-uri 'none'`;
}

/**
 * 账号页专用 CSP（运营控制台 v1）：工作台冷启动需要等待/加载态，
 * 页面内联一小段脚本轮询同源实例 API。只允许内联脚本与同源连接——
 * 无外部源、无 eval；其余页面仍然是无脚本 CSP。
 */
export const ACCOUNT_CSP =
  "default-src 'none'; script-src 'unsafe-inline'; connect-src 'self'; style-src 'unsafe-inline'; img-src 'self' data:; font-src 'self'; form-action 'self'; frame-ancestors 'none'; base-uri 'none'";

/**
 * 管理台专用 CSP：复制邀请语句、二次确认、定价预览需要一小段内联脚本，
 * 因此与账号页同样只放开内联脚本和同源连接（无外部源、无 eval）。
 */
export const ADMIN_CSP =
  "default-src 'none'; script-src 'unsafe-inline'; connect-src 'self'; style-src 'unsafe-inline'; img-src 'self' data:; form-action 'self'; frame-ancestors 'none'; base-uri 'none'";
