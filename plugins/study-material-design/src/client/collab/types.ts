/**
 * 团队协作 / 企业空间 v1 的领域类型。
 *
 * 字段与后端契约一一对应：P15-API-CONTRACT.md §2–§5（依据
 * docs/reports/COLLAB-ENTERPRISE-REFS.md §5.2 冻结）。前端不发明字段；契约新增字段时
 * 只在这里补类型，页面按同一份类型取数。
 */

export type Role = 'owner' | 'admin' | 'editor' | 'viewer'
export type WorkspaceKind = 'personal' | 'team'
export type MemberStatus = 'active' | 'invited'

export interface WorkspacePermissions {
  canWrite: boolean
  canManageMembers: boolean
  canManageSettings: boolean
  canDeleteWorkspace: boolean
}

/** GET /api/workspaces 的单项；也是所有写操作返回的 workspace 形状。 */
export interface Workspace {
  id: string
  name: string
  kind: WorkspaceKind
  brandColor: string | null
  logoAssetId: string | null
  plan: string
  role: Role
  memberCount: number
  invitedCount: number
  assetCount: number
  projectCount: number
  templateCount: number
  createdAt: number
  updatedAt: number
  permissions: WorkspacePermissions
}

export interface Member {
  userId: string
  name: string
  /** 服务端已脱敏，如 139****0001。 */
  phone: string
  role: Role
  status: MemberStatus
  joinedAt: number
  isMe: boolean
}

/** 待接受的邀请（成员视角，手机号不脱敏，仅成员可见）。 */
export interface PendingInvite {
  id: string
  phone: string
  role: Role
  invitedBy: string
  expiresAt: number
  createdAt: number
}

export interface MemberList {
  members: Member[]
  invites: PendingInvite[]
}

/** 被邀请人视角的邀请。 */
export interface MyInvite {
  id: string
  workspaceId: string
  workspaceName: string
  role: Role
  invitedBy: string
  expiresAt: number
}

export interface InviteCreated {
  invite: {
    id: string
    workspaceId: string
    phone: string
    role: Role
    expiresAt: number
  }
  /** 只在创建时返回一次的一次性邀请码。 */
  token: string
  invitedBy: string
}

/** 素材（团队库视图）。与 pages/api-assets.ts 的 Asset 同源，只保留共享需要的字段。 */
export interface SharedAsset {
  id: string
  kind?: string
  filename: string
  contentType: string
  size: number
  width: number
  height: number
  tags: string[]
  folderId?: string | null
  ownerUserId?: string | null
  /** null = 个人素材；非 null = 已共享到该团队空间。 */
  workspaceId: string | null
  anonKey?: string | null
  createdAt: string
  updatedAt: string
  trashedAt?: string | null
  url: string
}

export interface ShareResult {
  asset: SharedAsset
  sharedTo: { id: string; name: string } | null
}

export interface WorkspaceListResponse {
  workspaces: Workspace[]
}

export interface WorkspaceResponse {
  workspace: Workspace
  member?: Member
}

export interface AssetListResponse {
  assets: SharedAsset[]
  total: number
}

/* ---------------------------------------------------------------- roles ---- */

export interface RoleMeta {
  label: string
  /** CSS 类后缀，见 collab.css 的 .cl-role.is-* */
  tone: 'owner' | 'admin' | 'editor' | 'viewer'
  /** 一句话能力说明，用于成员列表与改角色确认层。 */
  summary: string
}

export const ROLE_META: Record<Role, RoleMeta> = {
  owner: {
    label: '所有者',
    tone: 'owner',
    summary: '可管理成员、空间设置，并可删除空间或转让所有权。',
  },
  admin: {
    label: '管理员',
    tone: 'admin',
    summary: '可管理成员与空间设置；不能删除空间。',
  },
  editor: {
    label: '编辑者',
    tone: 'editor',
    summary: '可新建/编辑项目、上传与共享素材；不能管理成员。',
  },
  viewer: {
    label: '查看者',
    tone: 'viewer',
    summary: '只能查看空间内容与评论；不能编辑或共享。',
  },
}

export const ROLE_ORDER: Role[] = ['owner', 'admin', 'editor', 'viewer']

/** 可被邀请/改派的角色（owner 不可指派）。 */
export const ASSIGNABLE_ROLES: Exclude<Role, 'owner'>[] = ['admin', 'editor', 'viewer']

/* ----------------------------------------------------------------- errors --- */

/** 服务端契约错误：HTTP 状态 + 稳定 error code + 中文 message。 */
export class CollabError extends Error {
  status: number
  code: string
  constructor(status: number, code: string, message: string) {
    super(message)
    this.name = 'CollabError'
    this.status = status
    this.code = code
  }
}

/** 请求根本没拿到可用响应（服务未启动 / 网络断开）。 */
export class CollabUnreachable extends Error {
  constructor(message = '无法连接团队协作服务') {
    super(message)
    this.name = 'CollabUnreachable'
  }
}

/** 六态之一：与 workspace/types.ts 的 LoadStatus 对齐，便于复用状态组件。 */
export type CollabLoadStatus = 'loading' | 'ready' | 'error' | 'forbidden' | 'expired' | 'offline' | 'stale'
