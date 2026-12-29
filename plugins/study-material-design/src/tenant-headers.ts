/**
 * 租户凭据的读取与请求头构造（TASK-5.2 / 契约 3 §5）。
 *
 * 单独成模块：没有 @deepseek-ai 依赖，便于用真实 Node 直接做端到端回归
 * （见 backend/study/scripts/m5-tenant-e2e.mjs）。
 */
import { existsSync, readFileSync } from 'node:fs'

export interface HeaderBag {
  authorization?: string | string[]
  cookie?: string | string[]
}

function firstHeader(value: string | string[] | undefined): string | undefined {
  return Array.isArray(value) ? value[0] : value
}

/**
 * 读取 Spawner 注入的租户凭据：
 *   YX_TENANT_TOKEN        直接注入的 JWT（兼容单机配置）
 *   YX_TENANT_TOKEN_FILE   云端 0400 文件，Spawner 续签后下一次请求读取新值
 *
 * 两者都没有时：
 * - 单机版（无 YX_TENANT_ID）→ null，保持 legacy 行为；
 * - 已运行在租户实例里（有 YX_TENANT_ID）或显式 YX_TENANT_REQUIRED=true
 *   → 抛错（不打印凭据值），避免带着缺失凭据静默跑成「公开后端」。
 */
export function resolveTenantToken(env: NodeJS.ProcessEnv = process.env): string | null {
  // 预热实例（__prewarm__）创建时凭据文件还是空的，用户原地认领后才写入；
  // 空文件/文件缺失按 null 处理而不是抛错，否则预热实例的插件激活一次失败就再也起不来。
  const prewarm = env.YX_TENANT_ID?.trim() === '__prewarm__'
  const tokenFile = env.YX_TENANT_TOKEN_FILE?.trim()
  if (tokenFile) {
    if (!existsSync(tokenFile)) {
      if (prewarm) return null
      throw new Error('dsh-study-material-design: YX_TENANT_TOKEN_FILE 指向的文件不存在')
    }
    const value = readFileSync(tokenFile, 'utf8').trim()
    if (/^[\w-]+\.[\w-]+\.[\w-]+$/.test(value)) return value
    if (prewarm && !value) return null
    if (value) throw new Error('租户凭据文件格式不正确')
    throw new Error('dsh-study-material-design: YX_TENANT_TOKEN_FILE 为空')
  }
  const inline = env.YX_TENANT_TOKEN?.trim()
  if (inline) return inline
  // 预热实例的租户是占位符 __prewarm__：它不属于任何租户、不服务真实流量，
  // 用户认领时会被销毁重建。把它当租户要求凭据只会让预热池里的插件全部起不来。
  const tenantId = env.YX_TENANT_ID?.trim()
  if ((tenantId && tenantId !== '__prewarm__') || env.YX_TENANT_REQUIRED === 'true') {
    throw new Error('dsh-study-material-design: 租户实例缺少租户凭据（YX_TENANT_TOKEN / YX_TENANT_TOKEN_FILE）')
  }
  return null
}

/**
 * 发往研学后端的请求头。
 * - 租户模式：只带 Spawner 签发的 JWT，**删除**浏览器带来的 authorization
 *   （避免用户伪造/覆盖），也不转发 legacy cookie（两套凭据不得混用）。
 * - 单机版：沿用 legacy 行为，转发浏览器的 Authorization 与同站 cookie。
 */
export function buildBackendHeaders(headers: HeaderBag, tenantToken: string | null): Record<string, string> {
  if (tenantToken) return { authorization: `Bearer ${tenantToken}` }
  const out: Record<string, string> = {}
  const authorization = firstHeader(headers.authorization)
  if (authorization) out.authorization = authorization
  const cookie = firstHeader(headers.cookie)
  if (cookie) out.cookie = cookie
  return out
}
