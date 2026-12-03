/**
 * 租户凭据（TASK-5.1）—— 校验 Spawner 签发的 JWT。
 *
 * 契约：docs/deploy/contracts/instance-backend.md §2–§4。
 *
 * 铁律：
 * - 只认 `Authorization: Bearer <jwt>`；query / cookie / body 里的 tenantId 一律不参与鉴权。
 * - 固定 `alg: HS256`，拒绝 `none` / 非对称 / 其他 HMAC 变体。
 * - 校验 `iss` / `aud` / `nbf` / `exp`（时钟偏移 ≤ `clockSkewSeconds`）。
 * - 签名比较使用恒定时间；解析失败、签名失败统一 `tenant_credential_invalid`。
 * - 本模块不记录 token 内容；调用方也不得把 token 写入日志。
 */
import { createHmac, timingSafeEqual } from 'node:crypto';

export type TenantAuthMode = 'off' | 'optional' | 'required';

export interface TenantAuthConfig {
  mode: TenantAuthMode;
  /** 当前签名密钥；required 模式下缺失/过短会导致启动失败（见 config.ts）。 */
  secret: string | null;
  /** 轮换期仍可接受的上一个密钥。 */
  previousSecret: string | null;
  /** `kid` 匹配用；为空时按「先当前、后上一把」顺序尝试。 */
  keyId: string | null;
  previousKeyId: string | null;
  issuer: string;
  audience: string;
  clockSkewSeconds: number;
}

export interface TenantClaims {
  iss: string;
  aud: string;
  /** tenantId —— 数据隔离唯一依据。 */
  sub: string;
  iat?: number;
  nbf: number;
  exp: number;
  jti?: string;
  inst?: string;
  scope?: string;
  [key: string]: unknown;
}

export type TenantVerifyResult =
  | { ok: true; claims: TenantClaims }
  | { ok: false; error: 'tenant_credential_invalid' | 'tenant_credential_expired' | 'tenant_auth_not_configured'; message: string };

function b64urlDecode(input: string): Buffer {
  return Buffer.from(input, 'base64url');
}

function hmac(input: string, secret: string): string {
  return createHmac('sha256', secret).update(input).digest('base64url');
}

function safeEqual(a: string, b: string): boolean {
  const bufA = Buffer.from(a);
  const bufB = Buffer.from(b);
  if (bufA.length !== bufB.length) return false;
  return timingSafeEqual(bufA, bufB);
}

/**
 * 从组合后的 Authorization 头中取出 bearer token。
 * Node 会把重复的 Authorization 合并成 `a, b` —— 出现逗号即视为多个头（契约 §2.3 第 7 条）。
 */
export function bearerTokenOf(header: unknown): { ok: true; token: string | null } | { ok: false } {
  if (header === undefined || header === null) return { ok: true, token: null };
  if (typeof header !== 'string') return { ok: false };
  const value = header.trim();
  if (!value) return { ok: false };
  if (value.includes(',')) return { ok: false };
  const match = /^Bearer\s+(\S+)$/i.exec(value);
  if (!match) return { ok: false };
  return { ok: true, token: match[1]! };
}

/** 三段式 JWT 形状（不验签，只用于区分 legacy 十六进制会话 token）。 */
export function looksLikeJwt(value: string): boolean {
  const parts = value.split('.');
  return parts.length === 3 && parts.every((part) => part.length > 0);
}

interface JwtHeader {
  alg?: unknown;
  typ?: unknown;
  kid?: unknown;
}

function selectSecrets(header: JwtHeader, config: TenantAuthConfig): string[] {
  const kid = typeof header.kid === 'string' ? header.kid : null;
  const secrets: string[] = [];
  if (kid) {
    if (config.keyId && kid === config.keyId && config.secret) secrets.push(config.secret);
    else if (config.previousKeyId && kid === config.previousKeyId && config.previousSecret) secrets.push(config.previousSecret);
    if (!secrets.length) {
      // No key registered under this kid: still try the configured keys so a
      // missing/renamed kid in a rolling deploy does not lock everyone out.
      if (config.secret) secrets.push(config.secret);
      if (config.previousSecret) secrets.push(config.previousSecret);
    }
    return secrets;
  }
  if (config.secret) secrets.push(config.secret);
  if (config.previousSecret) secrets.push(config.previousSecret);
  return secrets;
}

/**
 * 校验租户 JWT。`nowSeconds` 可注入，便于测试过期与 nbf。
 * 注意：返回 ok 的 claims 才可信；任何失败都不得使用已解析的 claims。
 */
export function verifyTenantToken(
  token: string,
  config: TenantAuthConfig,
  nowSeconds: number = Math.floor(Date.now() / 1000),
): TenantVerifyResult {
  if (!config.secret && !config.previousSecret) {
    return {
      ok: false,
      error: 'tenant_auth_not_configured',
      message: '服务端未配置租户验签密钥，无法校验租户凭据',
    };
  }

  const parts = token.split('.');
  if (parts.length !== 3) return invalid('凭据格式不正确');
  const [headerPart, payloadPart, signature] = parts as [string, string, string];

  let header: JwtHeader;
  try {
    const parsed = JSON.parse(b64urlDecode(headerPart).toString('utf8')) as unknown;
    if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) return invalid('凭据头格式不正确');
    header = parsed as JwtHeader;
  } catch {
    return invalid('凭据头无法解析');
  }
  if (header.alg !== 'HS256') return invalid('凭据算法不受支持');
  if (header.typ !== undefined && header.typ !== 'JWT') return invalid('凭据类型不正确');

  const signedPart = `${headerPart}.${payloadPart}`;
  const secrets = selectSecrets(header, config);
  if (!secrets.some((secret) => safeEqual(signature, hmac(signedPart, secret)))) {
    return invalid('凭据签名校验失败');
  }

  let claims: TenantClaims;
  try {
    const parsed = JSON.parse(b64urlDecode(payloadPart).toString('utf8')) as unknown;
    if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) return invalid('凭据载荷格式不正确');
    claims = parsed as TenantClaims;
  } catch {
    return invalid('凭据载荷无法解析');
  }

  if (claims.iss !== config.issuer) return invalid('凭据签发者不匹配');
  if (claims.aud !== config.audience) return invalid('凭据受众不匹配');
  if (typeof claims.sub !== 'string' || !claims.sub.trim()) return invalid('凭据缺少租户标识');

  const skew = Math.max(0, config.clockSkewSeconds);
  if (typeof claims.exp !== 'number' || !Number.isFinite(claims.exp)) return invalid('凭据缺少过期时间');
  if (typeof claims.nbf !== 'number' || !Number.isFinite(claims.nbf)) return invalid('凭据缺少生效时间');
  if (claims.exp <= nowSeconds - skew) {
    return { ok: false, error: 'tenant_credential_expired', message: '租户凭据已过期，请重新进入工作台' };
  }
  if (claims.nbf > nowSeconds + skew) {
    return { ok: false, error: 'tenant_credential_expired', message: '租户凭据尚未生效' };
  }

  return { ok: true, claims };
}

function invalid(message: string): TenantVerifyResult {
  return { ok: false, error: 'tenant_credential_invalid', message: `租户凭据无效：${message}` };
}

/** scope 校验：读写接口的最小权限。`*` 供未来管理员作用域使用。 */
export function hasScope(claims: TenantClaims, needed: 'study:read' | 'study:write'): boolean {
  const raw = typeof claims.scope === 'string' ? claims.scope : '';
  const scopes = new Set(raw.split(/\s+/).filter(Boolean));
  return scopes.has('*') || scopes.has(needed);
}

/**
 * 每租户限流（契约 §4.2 可选项）。仅内存、进程级；网关层仍是第一道限流。
 * `limit <= 0` 关闭。
 */
export class TenantRateLimiter {
  private readonly hits = new Map<string, number[]>();
  private readonly limitPerMinute: number;
  private readonly now: () => number;

  constructor(limitPerMinute: number, now: () => number = Date.now) {
    this.limitPerMinute = limitPerMinute;
    this.now = now;
  }

  /** 返回 true 表示放行；false 表示超出限额。 */
  take(tenantId: string): boolean {
    if (this.limitPerMinute <= 0) return true;
    const now = this.now();
    const windowStart = now - 60_000;
    const hits = (this.hits.get(tenantId) ?? []).filter((at) => at > windowStart);
    if (hits.length >= this.limitPerMinute) {
      this.hits.set(tenantId, hits);
      return false;
    }
    hits.push(now);
    this.hits.set(tenantId, hits);
    return true;
  }
}
