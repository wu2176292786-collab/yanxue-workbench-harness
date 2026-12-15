/**
 * 从研学数据后端读一份策划快照。
 *
 * 为什么工具要自己取数，而不是让 Agent 把 study_planning_get 的结果传进来：
 * 工具结果到模型手里是**文本**，模型没法「原样」把一个对象再传回来，只能凭记忆重建。
 * 2026-12-11 的真实用户测试里，Agent 就是这么重建了一个形状像、内容空的快照，
 * 生成的 17 页 PPT 里全是「尚未填写」。所以取数这一步不能交给模型。
 *
 * 路径与凭据口径与 study-planning 插件一致（GET /api/projects/{id}/planning，
 * x-yx-actor 只用于标记「这是 Agent 读的」，租户凭据走环境变量）。
 */
import { readFileSync } from 'node:fs'
import { DeckFileError } from './deck-file.ts'

export interface PlanningClientConfig {
  /** 研学数据后端地址；缺省读 YX_STUDY_API_BASE，再不行本机 8896。 */
  base?: string
  /** 注入用（测试）；缺省全局 fetch。 */
  fetchImpl?: typeof fetch
  /** 租户凭据；缺省按环境变量解析。 */
  token?: string | null
}

export function resolveTenantToken(env: NodeJS.ProcessEnv = process.env): string | null {
  // 预热实例（__prewarm__）创建时凭据文件还是空的，用户原地认领后才写入；
  // 空文件/文件缺失按 null 处理而不是抛错，否则预热实例的插件激活一次失败就再也起不来。
  const prewarm = env.YX_TENANT_ID?.trim() === '__prewarm__'
  const file = env.YX_TENANT_TOKEN_FILE?.trim()
  if (file) {
    let value: string
    try { value = readFileSync(file, 'utf8').trim() }
    catch {
      if (prewarm) return null
      throw new DeckFileError('planning_auth', 'dsh-study-deck-studio: 租户凭据暂时无法读取。')
    }
    if (!/^[\w-]+\.[\w-]+\.[\w-]+$/.test(value)) {
      if (prewarm && !value) return null
      throw new DeckFileError('planning_auth', 'dsh-study-deck-studio: 租户凭据为空或格式错误。')
    }
    return value
  }
  const inline = env.YX_TENANT_TOKEN?.trim()
  if (inline) return inline
  const tenantId = env.YX_TENANT_ID?.trim()
  // 预热实例的租户是占位符 __prewarm__：不属于任何租户、不服务真实流量；认领时销毁重建。
  if ((tenantId && tenantId !== '__prewarm__') || env.YX_TENANT_REQUIRED === 'true') {
    throw new DeckFileError('planning_auth', 'dsh-study-deck-studio: 租户实例缺少租户凭据（YX_TENANT_TOKEN / YX_TENANT_TOKEN_FILE）')
  }
  return null
}

export async function fetchPlanningSnapshot(projectId: unknown, config: PlanningClientConfig = {}): Promise<unknown> {
  return fetchPlanning(projectId, '', config)
}

export async function fetchHandbookRender(projectId: string, audience: 'teacher' | 'student', config: PlanningClientConfig = {}) {
  if (audience !== 'student' && audience !== 'teacher') throw new DeckFileError('invalid_audience', '请选择学生手册或教师带队手册。')
  return fetchPlanning(projectId, '/handbooks/' + audience + '/render', config)
}

async function fetchPlanning(projectId: unknown, suffix: string, config: PlanningClientConfig): Promise<unknown> {
  if (typeof projectId !== 'string' || !/^p_[A-Za-z0-9]{1,40}$/.test(projectId)) {
    throw new DeckFileError('invalid_project_id', 'projectId 不正确，应该是 p_ 开头的项目编号；不知道就先调 study_list_projects。')
  }
  const base = (config.base ?? process.env.YX_STUDY_API_BASE ?? 'http://127.0.0.1:8896').replace(/\/+$/, '')
  const token = (config.token === undefined || process.env.YX_TENANT_TOKEN_FILE?.trim()) ? resolveTenantToken() : config.token
  const doFetch = config.fetchImpl ?? fetch
  const headers: Record<string, string> = { 'x-yx-actor': 'agent' }
  if (token) headers.authorization = `Bearer ${token}`

  let response: Response
  try {
    response = await doFetch(`${base}/api/projects/${projectId}/planning${suffix}`, { headers, redirect: 'error' })
  } catch {
    throw new DeckFileError('planning_unreachable', '连不上研学数据后端，请稍后重试。')
  }
  const text = await response.text()
  let body: any
  try {
    body = text ? JSON.parse(text) : {}
  } catch {
    body = {}
  }
  if (!response.ok) {
    throw new DeckFileError(
      'planning_fetch_failed',
      `读取策划数据失败（HTTP ${response.status}）：${body?.message ?? body?.error ?? (text.slice(0, 200) || '后端没有给出原因')}`
    )
  }
  return body
}
