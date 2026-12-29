/**
 * 工作区身份解析（账户/项目隔离的信任锚）。
 *
 * 三条通道，优先级从上到下：
 * 1. 内部密钥头（x-yx-internal + x-yx-tenant）——spawner 同源桥的浏览器通路。
 *    密钥只存在 spawner 与本服之间，走在 spawner-net 内网；桥负责按平台会话解析租户。
 * 2. 租户 JWT（Authorization: Bearer）——实例内 Agent 工具的直连通路。
 *    与研学后端同一套 HS256 契约（services/spawner/src/tenant-token.ts），
 *    sub=tenantId 即账户边界（本产品一租户=一账户），实例无法伪造他人身份。
 * 3. 什么都没配置时（本地开发）——回落 'local'，行为与单用户时代一致。
 *
 * 生产模式（配了 YX_TENANT_TOKEN_SECRET 或 YX_DECK_INTERNAL_SECRET）下，
 * 无凭据请求一律 401——实例网络是敌对环境，不存在"无身份的合理请求"。
 */
import { createHmac, timingSafeEqual } from 'node:crypto'

export interface Identity { tenant: string }

const secret = () => process.env.YX_DECK_INTERNAL_SECRET?.trim() ?? ''
const jwtSecret = () => process.env.YX_TENANT_TOKEN_SECRET?.trim() ?? ''
const jwtIss = () => process.env.YX_TENANT_TOKEN_ISSUER?.trim() ?? 'yanxue-spawner'
const jwtAud = () => process.env.YX_TENANT_TOKEN_AUDIENCE?.trim() ?? 'yanxue-study-backend'

/** 生产模式=配了任一鉴权密钥。本地开发两个都不配，全量回落 local。 */
export const productionMode = () => Boolean(secret() || jwtSecret())

function sign(data: string, key: string): string {
  return createHmac('sha256', key).update(data).digest('base64url')
}

/** HS256 校验子集：签名 + iss/aud + nbf/exp。与 spawner tenant-token.ts 同一契约。 */
export function verifyTenantJwt(token: string): string | null {
  const key = jwtSecret()
  if (!key) return null
  const parts = token.split('.')
  if (parts.length !== 3) return null
  const [header, payload, signature] = parts
  try {
    const h = JSON.parse(Buffer.from(header, 'base64url').toString('utf8'))
    if (h.alg !== 'HS256') return null
  } catch { return null }
  const expected = sign(`${header}.${payload}`, key)
  const a = Buffer.from(signature)
  const b = Buffer.from(expected)
  if (a.length !== b.length || !timingSafeEqual(a, b)) return null
  try {
    const claims = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8'))
    const now = Math.floor(Date.now() / 1000)
    if (claims.iss !== jwtIss() || claims.aud !== jwtAud()) return null
    if (typeof claims.sub !== 'string' || !claims.sub) return null
    if (typeof claims.exp !== 'number' || claims.exp <= now) return null
    if (typeof claims.nbf !== 'number' || claims.nbf > now + 60) return null
    return claims.sub as string
  } catch { return null }
}

const safeEqual = (x: string, y: string) => {
  const a = Buffer.from(x), b = Buffer.from(y)
  return a.length === b.length && timingSafeEqual(a, b)
}

/**
 * 解析请求身份。返回 null = 生产模式下的无凭据请求，必须 401。
 * 注意 x-yx-tenant 只在内部密钥匹配时才可信——直连时客户端可以随便写它。
 */
export function resolveIdentity(req: { headers: Record<string, unknown> }): Identity | null {
  const internal = req.headers['x-yx-internal']
  const tenantHeader = req.headers['x-yx-tenant']
  if (secret() && typeof internal === 'string' && safeEqual(internal, secret())) {
    if (typeof tenantHeader === 'string' && tenantHeader) return { tenant: tenantHeader }
    return null // 桥来了却没带租户——桥自身配置错误，不能放行
  }
  const auth = req.headers.authorization
  if (typeof auth === 'string' && auth.startsWith('Bearer ')) {
    const tenant = verifyTenantJwt(auth.slice(7).trim())
    if (tenant) return { tenant }
  }
  if (!productionMode()) return { tenant: 'local' }
  return null
}
