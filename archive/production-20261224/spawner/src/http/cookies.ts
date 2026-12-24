/** Cookie 读写（TASK-3.2）。只实现需要的子集，避免引入框架。 */

import type { SpawnerConfig } from "../config.ts";

export function parseCookies(header: string | undefined): Record<string, string> {
  const out: Record<string, string> = {};
  if (!header) return out;
  for (const part of header.split(";")) {
    const index = part.indexOf("=");
    if (index <= 0) continue;
    const name = part.slice(0, index).trim();
    const value = part.slice(index + 1).trim();
    if (!name) continue;
    try {
      out[name] = decodeURIComponent(value);
    } catch {
      out[name] = value;
    }
  }
  return out;
}

export function sessionCookie(config: SpawnerConfig, token: string, maxAgeSeconds: number): string {
  return serializeCookie(config.cookieName, token, {
    maxAgeSeconds,
    secure: config.cookieSecure,
    sameSite: config.cookieSameSite,
    httpOnly: true,
    domain: config.sessionCookieDomain,
  });
}

export function clearSessionCookie(config: SpawnerConfig): string {
  return serializeCookie(config.cookieName, "", {
    maxAgeSeconds: 0,
    secure: config.cookieSecure,
    sameSite: config.cookieSameSite,
    httpOnly: true,
    domain: config.sessionCookieDomain,
  });
}

interface CookieOptions {
  maxAgeSeconds: number;
  secure: boolean;
  sameSite: "Lax" | "Strict";
  httpOnly: boolean;
  /** 例如 example.com；设置后浏览器会把会话带到实例子域名。 */
  domain?: string | null;
}

export function serializeCookie(name: string, value: string, options: CookieOptions): string {
  const parts = [
    `${name}=${encodeURIComponent(value)}`,
    "Path=/",
    `Max-Age=${Math.max(0, Math.floor(options.maxAgeSeconds))}`,
  ];
  if (options.maxAgeSeconds <= 0) parts.push("Expires=Thu, 01 Jan 1970 00:00:00 GMT");
  if (options.domain) parts.push(`Domain=${options.domain}`);
  if (options.httpOnly) parts.push("HttpOnly");
  if (options.secure) parts.push("Secure");
  parts.push(`SameSite=${options.sameSite}`);
  return parts.join("; ");
}
