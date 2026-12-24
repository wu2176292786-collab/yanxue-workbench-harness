/**
 * 租户凭据 JWT（契约 3 §3.2）。
 *
 * 只实现 Spawner 侧签发与测试侧校验需要的 HS256 子集：
 *   header  { alg: "HS256", typ: "JWT" }
 *   claims  { iss, aud, sub: tenantId, iat, nbf, exp, jti, inst, scope }
 *
 * 签名密钥只来自配置（YX_TENANT_TOKEN_SECRET），只存在 Spawner 与研学后端；
 * 生成的 JWT 只允许进入实例环境变量 / 0400 文件，不得写日志或数据库。
 */

import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import type { InstanceConfig } from "./config.ts";

export interface TenantTokenClaims {
  iss: string;
  aud: string;
  sub: string;
  iat: number;
  nbf: number;
  exp: number;
  jti: string;
  inst: string;
  scope: string;
}

export const TENANT_TOKEN_SCOPE = "study:read study:write";

function base64url(input: Buffer | string): string {
  return Buffer.from(input).toString("base64url");
}

function sign(data: string, secret: string): string {
  return createHmac("sha256", secret).update(data).digest("base64url");
}

export function signTenantToken(options: {
  tenantId: string;
  instanceId: string;
  config: Pick<
    InstanceConfig,
    "tenantTokenSecret" | "tenantTokenTtlSeconds" | "tenantTokenIssuer" | "tenantTokenAudience"
  >;
  nowSeconds?: number;
}): { token: string; claims: TenantTokenClaims } {
  const iat = options.nowSeconds ?? Math.floor(Date.now() / 1000);
  const claims: TenantTokenClaims = {
    iss: options.config.tenantTokenIssuer,
    aud: options.config.tenantTokenAudience,
    sub: options.tenantId,
    iat,
    nbf: iat,
    exp: iat + options.config.tenantTokenTtlSeconds,
    jti: `tk_${randomBytes(9).toString("base64url")}`,
    inst: options.instanceId,
    scope: TENANT_TOKEN_SCOPE,
  };
  const header = base64url(JSON.stringify({ alg: "HS256", typ: "JWT" }));
  const payload = base64url(JSON.stringify(claims));
  const signature = sign(`${header}.${payload}`, options.config.tenantTokenSecret);
  return { token: `${header}.${payload}.${signature}`, claims };
}

/**
 * 仅供测试 / 研学后端参考实现使用的校验。生产后端应使用成熟 JWT 库并固定
 * `algorithms: ['HS256']`、校验 iss/aud/nbf/exp。
 */
export function verifyTenantToken(
  token: string,
  config: Pick<InstanceConfig, "tenantTokenSecret" | "tenantTokenIssuer" | "tenantTokenAudience">,
  nowSeconds: number = Math.floor(Date.now() / 1000),
): TenantTokenClaims | null {
  const parts = token.split(".");
  if (parts.length !== 3) return null;
  const [header, payload, signature] = parts as [string, string, string];
  let parsedHeader: { alg?: unknown; typ?: unknown };
  try {
    parsedHeader = JSON.parse(Buffer.from(header, "base64url").toString("utf8"));
  } catch {
    return null;
  }
  if (parsedHeader.alg !== "HS256") return null;

  const expected = sign(`${header}.${payload}`, config.tenantTokenSecret);
  const a = Buffer.from(signature);
  const b = Buffer.from(expected);
  if (a.length !== b.length || !timingSafeEqual(a, b)) return null;

  let claims: TenantTokenClaims;
  try {
    claims = JSON.parse(Buffer.from(payload, "base64url").toString("utf8")) as TenantTokenClaims;
  } catch {
    return null;
  }
  if (claims.iss !== config.tenantTokenIssuer) return null;
  if (claims.aud !== config.tenantTokenAudience) return null;
  if (typeof claims.sub !== "string" || claims.sub.length === 0) return null;
  if (typeof claims.exp !== "number" || claims.exp <= nowSeconds) return null;
  if (typeof claims.nbf !== "number" || claims.nbf > nowSeconds + 60) return null;
  if (typeof claims.inst !== "string" || claims.inst.length === 0) return null;
  return claims;
}
