/**
 * 租户 JWT 验签（契约 §5.2 / 计划 D2）。
 *
 * 与研学后端 study-mock/server/src/tenant/auth.ts 同一套语义：只认 HS256、
 * 校验 iss/aud/sub/nbf/exp，恒定时间比较签名。调用方身份 = sub(租户) + inst(实例)，
 * 这是密钥注册表的键，也是签名绑定（hash(authorization)）的依据。
 *
 * 不记录 token 内容；错误信息不包含签名或载荷。
 */
import { createHmac, timingSafeEqual } from "node:crypto";

export interface TenantClaims {
  iss: string;
  aud: string;
  sub: string;
  iat?: number;
  nbf: number;
  exp: number;
  jti?: string;
  inst?: string;
  scope?: string;
  [key: string]: unknown;
}

export interface JwtVerifyConfig {
  secret: string;
  issuer: string;
  audience: string;
  /** 时钟偏移容忍秒数（默认 60）。 */
  clockSkewSeconds?: number;
}

export type JwtVerifyResult =
  | { ok: true; claims: TenantClaims }
  | { ok: false; error: "invalid" | "expired" | "not_configured"; message: string };

function b64urlDecode(input: string): Buffer {
  return Buffer.from(input, "base64url");
}

function hmac(input: string, secret: string): string {
  return createHmac("sha256", secret).update(input).digest("base64url");
}

function safeEqual(a: string, b: string): boolean {
  const bufA = Buffer.from(a);
  const bufB = Buffer.from(b);
  if (bufA.length !== bufB.length) return false;
  return timingSafeEqual(bufA, bufB);
}

/**
 * 从 Authorization 头里取 Bearer token。
 * 重复的 Authorization 头会被 Node 合并成 `a, b`——出现逗号视为非法。
 */
export function bearerTokenOf(header: unknown): { ok: true; token: string | null } | { ok: false } {
  if (header === undefined || header === null) return { ok: true, token: null };
  if (typeof header !== "string") return { ok: false };
  const value = header.trim();
  if (!value) return { ok: true, token: null };
  if (value.includes(",")) return { ok: false };
  const match = /^Bearer\s+(\S+)$/i.exec(value);
  if (!match) return { ok: false };
  return { ok: true, token: match[1]! };
}

export function verifyTenantToken(
  token: string,
  config: JwtVerifyConfig,
  nowSeconds: number = Math.floor(Date.now() / 1000),
): JwtVerifyResult {
  if (!config.secret) {
    return { ok: false, error: "not_configured", message: "渲染服务未配置租户验签密钥" };
  }
  const parts = token.split(".");
  if (parts.length !== 3 || parts.some((p) => p.length === 0)) return invalid("凭据格式不正确");
  const [headerPart, payloadPart, signature] = parts as [string, string, string];

  let header: { alg?: unknown; typ?: unknown };
  try {
    const parsed = JSON.parse(b64urlDecode(headerPart).toString("utf8")) as unknown;
    if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) return invalid("凭据头格式不正确");
    header = parsed as { alg?: unknown; typ?: unknown };
  } catch {
    return invalid("凭据头无法解析");
  }
  if (header.alg !== "HS256") return invalid("凭据算法不受支持");
  if (header.typ !== undefined && header.typ !== "JWT") return invalid("凭据类型不正确");

  if (!safeEqual(signature, hmac(`${headerPart}.${payloadPart}`, config.secret))) {
    return invalid("凭据签名校验失败");
  }

  let claims: TenantClaims;
  try {
    const parsed = JSON.parse(b64urlDecode(payloadPart).toString("utf8")) as unknown;
    if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) return invalid("凭据载荷格式不正确");
    claims = parsed as TenantClaims;
  } catch {
    return invalid("凭据载荷无法解析");
  }

  if (claims.iss !== config.issuer) return invalid("凭据签发者不匹配");
  if (claims.aud !== config.audience) return invalid("凭据受众不匹配");
  if (typeof claims.sub !== "string" || !claims.sub.trim()) return invalid("凭据缺少租户标识");
  if (typeof claims.inst !== "string" || !claims.inst.trim()) return invalid("凭据缺少实例标识");

  const skew = Math.max(0, config.clockSkewSeconds ?? 60);
  if (typeof claims.exp !== "number" || !Number.isFinite(claims.exp)) return invalid("凭据缺少过期时间");
  if (typeof claims.nbf !== "number" || !Number.isFinite(claims.nbf)) return invalid("凭据缺少生效时间");
  if (claims.exp <= nowSeconds - skew) return { ok: false, error: "expired", message: "租户凭据已过期，请重新进入工作台" };
  if (claims.nbf > nowSeconds + skew) return { ok: false, error: "expired", message: "租户凭据尚未生效" };

  return { ok: true, claims };
}

function invalid(message: string): JwtVerifyResult {
  return { ok: false, error: "invalid", message: `租户凭据无效：${message}` };
}
