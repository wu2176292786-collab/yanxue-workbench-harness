/**
 * 团队协作 / 企业空间 API 接缝层。
 *
 * 设计目标（本任务的核心交付）：workspace / member / invite / share 的全部
 * 调用只在这里出现。页面不直接 fetch，也不认识 `/api/workspaces`。
 *
 * 正式构建始终访问真实接口。npm run build:demo 单独输出团队演示包。
 * 真实接口契约：P15-API-CONTRACT.md（冻结）。fixture 的形状与它逐字段一致。
 */
import {
  CollabError,
  CollabUnreachable,
  type AssetListResponse,
  type InviteCreated,
  type Member,
  type MemberList,
  type MyInvite,
  type Role,
  type ShareResult,
  type SharedAsset,
  type Workspace,
  type WorkspaceListResponse,
  type WorkspaceResponse,
} from './types.ts'
import {
  bumpFixtureCall,
  fixtureAcceptInvite,
  fixtureCallCount,
  fixtureCreateWorkspace,
  fixtureDecorateAssets,
  fixtureGetWorkspace,
  fixtureInviteMember,
  fixtureListMembers,
  fixtureListMyInvites,
  fixtureListTeamAssets,
  fixtureListWorkspaces,
  fixtureRemoveMember,
  fixtureShareAsset,
  fixtureUpdateMemberRole,
  FixtureApiError,
  type FixtureScenario,
} from '../../../dev/fixtures.ts'

/* ------------------------------------------------------------------ switch --- */

declare const __COLLAB_DEMO__: boolean
export const USE_FIXTURE = typeof __COLLAB_DEMO__ !== 'undefined' && __COLLAB_DEMO__

const FIXTURE_LATENCY = 240

/* ------------------------------------------------------------------- auth --- */

/**
 * 登录态来源。P15 的 workspace 端点即使 AUTH_REQUIRED=false 也要求登录，
 * 因此真实模式必须拿到 Bearer token。集成时由登录流程写入这里；
 * 未登录时页面会进入「登录已过期」态（401）。
 */
const TOKEN_KEY = 'study.auth.token'
const USER_KEY = 'study.auth.user'

/**
 * 团队素材图片由 <img> 直接请求 /study/files/...，浏览器无法给 <img> 加
 * Authorization。登录后同时写一个同站 cookie，宿主代理会把 cookie 原样
 * 转发给 8896，后端据此识别成员身份（见 P15-API-CONTRACT §5 的说明）。
 */
const AUTH_COOKIE = 'study_token'

export interface AuthUser {
  id: string
  phone: string
  name: string
  org: string
}

export interface SendCodeResult {
  expiresInMinutes: number
  /** 仅开发模式返回。 */
  devCode?: string
}

export interface LoginResult {
  token: string
  user: AuthUser
  isNewUser: boolean
  personalWorkspace?: {
    id: string
    created: boolean
    backfilled: { projects: number; assets: number; templates: number }
    adopted: { projects: number; assets: number; templates: number }
  }
}

export function getAuthToken(): string | null {
  try {
    return window.localStorage.getItem(TOKEN_KEY)
  } catch {
    return null
  }
}

export function getAuthUser(): AuthUser | null {
  try {
    const raw = window.localStorage.getItem(USER_KEY)
    if (!raw) return null
    const parsed = JSON.parse(raw) as Partial<AuthUser>
    return typeof parsed?.id === 'string' && typeof parsed?.phone === 'string' ? (parsed as AuthUser) : null
  } catch {
    return null
  }
}

export function hasAuthToken(): boolean {
  return !!getAuthToken()
}

function writeAuthCookie(token: string | null): void {
  if (typeof document === 'undefined') return
  const secure = typeof location !== 'undefined' && location.protocol === 'https:' ? '; secure' : ''
  const value = token ? encodeURIComponent(token) : ''
  document.cookie = `${AUTH_COOKIE}=${value}; path=/; max-age=${token ? 30 * 24 * 3600 : 0}; samesite=lax${secure}`
}

export function setAuthToken(token: string | null): void {
  try {
    if (token) window.localStorage.setItem(TOKEN_KEY, token)
    else window.localStorage.removeItem(TOKEN_KEY)
  } catch {
    /* 隐私模式：仅本次会话不可持久化 */
  }
  writeAuthCookie(token)
}

function setAuthUser(user: AuthUser | null): void {
  try {
    if (user) window.localStorage.setItem(USER_KEY, JSON.stringify(user))
    else window.localStorage.removeItem(USER_KEY)
  } catch {
    /* 同上 */
  }
}

/** 清空登录态（本地 + cookie）。 */
export function clearAuthSession(): void {
  setAuthToken(null)
  setAuthUser(null)
}

// 老会话（只有 token、没有 cookie）在页面加载时补一次 cookie，保证 <img> 能带凭证。
if (typeof window !== 'undefined') {
  const existing = getAuthToken()
  if (existing) writeAuthCookie(existing)
}

/* --------------------------------------------------------------- scenario --- */

const SCENARIOS: FixtureScenario[] = ['ready', 'empty', 'error', 'forbidden', 'expired', 'offline', 'stale']

function readScenario(): FixtureScenario {
  if (typeof window === 'undefined') return 'ready'
  const value = new URLSearchParams(window.location.search).get('collab')
  return value && (SCENARIOS as string[]).includes(value) ? (value as FixtureScenario) : 'ready'
}

/** 仅用于 fixture 演示六态；真实模式恒为 ready。 */
export const FIXTURE_SCENARIO: FixtureScenario = USE_FIXTURE ? readScenario() : 'ready'

/* ------------------------------------------------------------------- http --- */

async function call<T>(path: string, init: RequestInit = {}): Promise<T> {
  const headers = new Headers(init.headers)
  headers.set('accept', 'application/json')
  if (init.body && !headers.has('content-type')) headers.set('content-type', 'application/json')
  const token = getAuthToken()
  if (token) headers.set('authorization', `Bearer ${token}`)

  let res: Response
  try {
    res = await fetch(`/study${path}`, { ...init, headers })
  } catch {
    throw new CollabUnreachable()
  }
  let body: unknown = null
  try {
    body = await res.json()
  } catch {
    /* 非 JSON 错误体 */
  }
  if (!res.ok) {
    const record = (body ?? {}) as { error?: unknown; message?: unknown }
    const code = typeof record.error === 'string' ? record.error : 'unknown_error'
    const message = typeof record.message === 'string' ? record.message : `请求失败（HTTP ${res.status}）`
    throw new CollabError(res.status, code, message)
  }
  return body as T
}

const json = (body: unknown): RequestInit => ({
  method: 'POST',
  headers: { 'content-type': 'application/json' },
  body: JSON.stringify(body),
})

const patch = (body: unknown): RequestInit => ({
  method: 'PATCH',
  headers: { 'content-type': 'application/json' },
  body: JSON.stringify(body),
})

/* --------------------------------------------------------------- fixture --- */

const sleep = (ms: number) => new Promise<void>(resolve => { window.setTimeout(resolve, ms) })

async function fixture<T>(fn: () => T): Promise<T> {
  await sleep(FIXTURE_LATENCY)
  try {
    return fn()
  } catch (error) {
    if (error instanceof FixtureApiError) throw new CollabError(error.status, error.code, error.message)
    throw error
  }
}

/**
 * 场景闸门：只拦 listWorkspaces，保证「先成功、后失败」的 stale/offline
 * 能保住上一次数据，而不是一进来就空。
 */
async function fixtureGate(): Promise<void> {
  const scenario = FIXTURE_SCENARIO
  if (scenario === 'ready' || scenario === 'empty') return
  bumpFixtureCall(scenario)
  if (scenario === 'stale' || scenario === 'offline') {
    if (fixtureCallCount(scenario) === 1) return // 第一次放行，让页面先有数据
    await sleep(120)
    if (scenario === 'offline') throw new CollabUnreachable('演示数据：模拟断线')
    throw new CollabError(500, 'fixture_stale', '演示数据：模拟刷新失败')
  }
  await sleep(120)
  if (scenario === 'expired') throw new CollabError(401, 'auth_required', '演示数据：登录状态已过期')
  if (scenario === 'forbidden') throw new CollabError(403, 'role_not_permitted', '演示数据：当前角色没有权限')
  throw new CollabError(500, 'fixture_error', '演示数据：模拟服务端错误')
}

/* ------------------------------------------------------------------- api --- */

export const collabApi = {
  /** GET /api/workspaces */
  async listWorkspaces(): Promise<Workspace[]> {
    if (USE_FIXTURE) {
      await fixtureGate()
      if (FIXTURE_SCENARIO === 'empty') return []
      return fixture(() => fixtureListWorkspaces())
    }
    const res = await call<WorkspaceListResponse>('/api/workspaces')
    return res.workspaces
  },

  /** GET /api/workspaces/:id */
  async getWorkspace(id: string): Promise<Workspace> {
    if (USE_FIXTURE) return fixture(() => fixtureGetWorkspace(id))
    const res = await call<WorkspaceResponse>(`/api/workspaces/${encodeURIComponent(id)}`)
    return res.workspace
  },

  /** POST /api/workspaces —— 只能创建团队空间。 */
  async updateWorkspace(id: string, input: {name: string; brandColor: string | null}): Promise<Workspace> {
    const result = await call<WorkspaceResponse>('/api/workspaces/' + encodeURIComponent(id), {...json(input), method:'PATCH'})
    return result.workspace
  },

  async createWorkspace(input: { name: string; brandColor?: string | null }): Promise<Workspace> {
    if (USE_FIXTURE) return fixture(() => fixtureCreateWorkspace(input).workspace)
    const res = await call<WorkspaceResponse>('/api/workspaces', json(input))
    return res.workspace
  },

  /** GET /api/workspaces/:id/members */
  async listMembers(id: string): Promise<MemberList> {
    if (USE_FIXTURE) return fixture(() => fixtureListMembers(id))
    return call<MemberList>(`/api/workspaces/${encodeURIComponent(id)}/members`)
  },

  /** POST /api/workspaces/:id/invites —— role ∈ admin|editor|viewer。 */
  async inviteMember(id: string, input: { phone: string; role: Exclude<Role, 'owner'> }): Promise<InviteCreated> {
    if (USE_FIXTURE) return fixture(() => fixtureInviteMember(id, input))
    return call<InviteCreated>(`/api/workspaces/${encodeURIComponent(id)}/invites`, json(input))
  },

  /** PATCH /api/workspaces/:id/members/:userId */
  async updateMemberRole(id: string, userId: string, role: Exclude<Role, 'owner'>): Promise<Member> {
    if (USE_FIXTURE) return fixture(() => fixtureUpdateMemberRole(id, userId, role))
    const res = await call<{ member: Member }>(
      `/api/workspaces/${encodeURIComponent(id)}/members/${encodeURIComponent(userId)}`,
      patch({ role }),
    )
    return res.member
  },

  /** DELETE /api/workspaces/:id/members/:userId */
  async removeMember(id: string, userId: string): Promise<void> {
    if (USE_FIXTURE) {
      await fixture(() => fixtureRemoveMember(id, userId))
      return
    }
    await call<{ ok: true; removed: string }>(
      `/api/workspaces/${encodeURIComponent(id)}/members/${encodeURIComponent(userId)}`,
      { method: 'DELETE' },
    )
  },

  /** GET /api/workspaces/invites —— 被邀请人视角。 */
  async listMyInvites(): Promise<MyInvite[]> {
    if (USE_FIXTURE) return fixture(() => fixtureListMyInvites())
    const res = await call<{ invites: MyInvite[] }>('/api/workspaces/invites')
    return res.invites
  },

  /** POST /api/workspaces/invites/:token/accept */
  async acceptInvite(tokenOrId: string): Promise<{ workspace: Workspace; alreadyMember: boolean }> {
    if (USE_FIXTURE) return fixture(() => {
      const res = fixtureAcceptInvite(tokenOrId)
      return { workspace: res.workspace, alreadyMember: res.alreadyMember }
    })
    return call<{ workspace: Workspace; alreadyMember: boolean }>(
      `/api/workspaces/invites/${encodeURIComponent(tokenOrId)}/accept`,
      json({}),
    )
  },

  /** GET /api/assets?workspaceId=... —— 团队共享库。 */
  async listTeamAssets(workspaceId: string): Promise<SharedAsset[]> {
    if (USE_FIXTURE) return fixture(() => fixtureListTeamAssets(workspaceId))
    const res = await call<AssetListResponse>(`/api/assets?workspaceId=${encodeURIComponent(workspaceId)}`)
    return res.assets
  },

  /**
   * POST /api/assets/:id/share —— workspaceId=null 表示收回个人空间。
   * 契约：共享后 folderId 会被清空（文件夹是个人容器）。
   */
  async shareAsset(assetId: string, workspaceId: string | null): Promise<ShareResult> {
    if (USE_FIXTURE) return fixture(() => fixtureShareAsset(assetId, workspaceId))
    return call<ShareResult>(`/api/assets/${encodeURIComponent(assetId)}/share`, json({ workspaceId }))
  },
}

/* --------------------------------------------------------------- auth api --- */

/**
 * 登录接缝。P15F 交付不含登录 UI，P15I 在团队页补了手机号验证码入口；
 * 所有认证调用仍然只出现在这一层。
 */
export const authApi = {
  async currentUser(): Promise<AuthUser> {
    return (await call<{ user: AuthUser }>('/api/auth/me')).user
  },

  /** POST /api/auth/send-code —— 开发模式会在响应里带 devCode。 */
  async requestCode(phone: string): Promise<SendCodeResult> {
    if (USE_FIXTURE) throw new CollabError(400, 'fixture_mode', '演示模式无需登录')
    return call<SendCodeResult>('/api/auth/send-code', json({ phone: phone.trim() }))
  },

  /** POST /api/auth/login —— 成功后写入 token、用户资料与图片用的同站 cookie。 */
  async login(phone: string, code: string, name?: string): Promise<LoginResult> {
    if (USE_FIXTURE) throw new CollabError(400, 'fixture_mode', '演示模式无需登录')
    const body: Record<string, string> = { phone: phone.trim(), code: code.trim() }
    if (name?.trim()) body.name = name.trim()
    const result = await call<LoginResult>('/api/auth/login', json(body))
    setAuthToken(result.token)
    setAuthUser(result.user)
    return result
  },

  /** POST /api/auth/logout —— 服务端会话作废；本地无论成败都清空。 */
  async logout(): Promise<void> {
    try {
      if (!USE_FIXTURE) await call<{ ok: true }>('/api/auth/logout', { method: 'POST' })
    } finally {
      clearAuthSession()
    }
  },
}

/* ------------------------------------------------------- asset decoration --- */

/**
 * 素材列表装饰：真实模式下是恒等函数（后端已返回 workspaceId）；
 * fixture 模式下给一部分素材打上团队归属，让「个人/团队」徽标与共享交互
 * 可以在没有后端时被看到。demoIds 用于 UI 标注「演示数据」。
 */
export function decorateAssets<T extends { id: string; workspaceId?: string | null }>(
  assets: T[],
): { assets: T[]; demoIds: Set<string> } {
  if (!USE_FIXTURE) return { assets, demoIds: new Set() }
  return fixtureDecorateAssets(assets)
}

/** 手机号格式：与后端 isValidPhone 一致。 */
export function isValidPhone(phone: string): boolean {
  return /^1[3-9]\d{9}$/.test(phone.trim())
}

/** 把错误翻译成页面可读的文案。 */
export function collabErrorMessage(error: unknown): string {
  if (error instanceof CollabUnreachable) return error.message
  if (error instanceof CollabError) return error.message
  if (error instanceof Error && error.message) return error.message
  return '请求失败，请稍后重试'
}
