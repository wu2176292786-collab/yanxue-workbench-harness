/**
 * Fixture 数据（仅开发期）：按 P15-API-CONTRACT.md 的真实形状构造。
 *
 * 这里的数据只在 USE_FIXTURE 打开时被 apiClient 使用。页面会用「演示数据」
 * 横幅明确标注，不会让任何人误以为是真实空间。fixture 内部保留可变状态，
 * 所以在页面上邀请成员、改角色、共享素材都会在当前会话内真实生效，
 * 用于演示交互与截图；刷新页面即回到初始数据。
 */
import type {
  InviteCreated,
  Member,
  MemberList,
  MyInvite,
  PendingInvite,
  Role,
  ShareResult,
  SharedAsset,
  Workspace,
  WorkspacePermissions,
} from '../src/client/collab/types.ts'

export const FIXTURE_NOTE = '演示数据'

export type FixtureScenario = 'ready' | 'empty' | 'error' | 'forbidden' | 'expired' | 'offline' | 'stale'

const ME_ID = 'u_demo_me'
const NOW = 1_796_300_000_000
const DAY = 24 * 60 * 60 * 1000

function perms(role: Role): WorkspacePermissions {
  return {
    canWrite: role !== 'viewer',
    canManageMembers: role === 'owner' || role === 'admin',
    canManageSettings: role === 'owner' || role === 'admin',
    canDeleteWorkspace: role === 'owner',
  }
}

function member(userId: string, name: string, phone: string, role: Role, isMe = false, joinedAt = NOW): Member {
  return { userId, name, phone, role, status: 'active', joinedAt, isMe }
}

function invite(phone: string, role: Role, id = 'wsi_demo_pending'): PendingInvite {
  return { id, phone, role, invitedBy: ME_ID, expiresAt: NOW + 6 * DAY, createdAt: NOW - DAY }
}

interface FixtureWorkspace extends Workspace {
  /** 当前登录用户在该空间的 userId，fixture 固定为同一个演示账号。 */
  meId: string
}

function makeWorkspace(
  input: Omit<FixtureWorkspace, 'permissions' | 'plan' | 'logoAssetId' | 'createdAt' | 'updatedAt' | 'meId'> & {
    createdAt?: number
    updatedAt?: number
    plan?: string
  },
): FixtureWorkspace {
  return {
    plan: 'free',
    logoAssetId: null,
    createdAt: input.createdAt ?? NOW,
    updatedAt: input.updatedAt ?? NOW,
    permissions: perms(input.role),
    meId: ME_ID,
    ...input,
  }
}

/* ------------------------------------------------------------- asset art --- */

function svgThumb(from: string, to: string, label: string): string {
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="640" height="400" viewBox="0 0 640 400">`
    + `<defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="${from}"/><stop offset="1" stop-color="${to}"/></linearGradient></defs>`
    + `<rect width="640" height="400" fill="url(#g)"/>`
    + `<circle cx="516" cy="96" r="74" fill="rgba(255,255,255,.38)"/>`
    + `<path d="M0 292Q150 236 312 292T640 288V400H0Z" fill="rgba(255,255,255,.30)"/>`
    + `<path d="M0 330Q170 286 330 330T640 326V400H0Z" fill="rgba(255,255,255,.20)"/>`
    + `<text x="34" y="362" font-family="PingFang SC,Helvetica Neue,sans-serif" font-size="26" fill="rgba(29,29,31,.55)">${label}</text>`
    + `</svg>`
  return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`
}

function sharedAsset(
  id: string,
  filename: string,
  workspaceId: string | null,
  thumb: string,
  tags: string[] = [],
): SharedAsset {
  return {
    id,
    kind: 'upload',
    filename,
    contentType: 'image/png',
    size: 268_435,
    width: 1920,
    height: 1200,
    tags,
    folderId: null,
    ownerUserId: ME_ID,
    workspaceId,
    anonKey: null,
    createdAt: new Date(NOW - 3 * DAY).toISOString(),
    updatedAt: new Date(NOW - DAY).toISOString(),
    trashedAt: null,
    url: thumb,
  }
}

/* --------------------------------------------------------------- the data --- */

interface Store {
  workspaces: FixtureWorkspace[]
  members: Record<string, Member[]>
  invites: Record<string, PendingInvite[]>
  assets: Record<string, SharedAsset[]>
  /** 素材共享的本地覆盖：assetId → workspaceId | null。 */
  assetOverrides: Map<string, string | null>
  /** 记录被 decorate 过的素材，供 share 回显完整对象。 */
  knownAssets: Map<string, SharedAsset>
  scenarios: Map<FixtureScenario, number>
}

const PERSONAL: FixtureWorkspace = /* @__PURE__ */ makeWorkspace({
  id: 'ws_demo_personal',
  name: '陈晓的个人空间',
  kind: 'personal',
  brandColor: null,
  role: 'owner',
  memberCount: 1,
  invitedCount: 0,
  assetCount: 12,
  projectCount: 3,
  templateCount: 0,
})

const TEAM_DESIGN: FixtureWorkspace = /* @__PURE__ */ makeWorkspace({
  id: 'ws_demo_design',
  name: '研学设计组',
  kind: 'team',
  brandColor: '#A8C5EE',
  role: 'owner',
  memberCount: 4,
  invitedCount: 1,
  assetCount: 3,
  projectCount: 2,
  templateCount: 0,
  updatedAt: NOW - 2 * DAY,
})

const TEAM_SCHOOL: FixtureWorkspace = /* @__PURE__ */ makeWorkspace({
  id: 'ws_demo_school',
  name: '合作校研学中心',
  kind: 'team',
  brandColor: '#9FD3B4',
  role: 'editor',
  memberCount: 3,
  invitedCount: 0,
  assetCount: 1,
  projectCount: 1,
  templateCount: 0,
  updatedAt: NOW - 5 * DAY,
})

const store: Store = /* @__PURE__ */ (() => ({
  workspaces: [PERSONAL, TEAM_DESIGN, TEAM_SCHOOL],
  members: {
    [PERSONAL.id]: [member(ME_ID, '陈晓', '139****0001', 'owner', true)],
    [TEAM_DESIGN.id]: [
      member(ME_ID, '陈晓', '139****0001', 'owner', true, NOW - 30 * DAY),
      member('u_demo_lin', '林舟', '138****2210', 'admin', false, NOW - 24 * DAY),
      member('u_demo_su', '苏禾', '137****8891', 'editor', false, NOW - 18 * DAY),
      member('u_demo_zhou', '周远', '136****4402', 'viewer', false, NOW - 6 * DAY),
    ],
    [TEAM_SCHOOL.id]: [
      member('u_demo_li', '李校长', '135****1188', 'owner', false, NOW - 40 * DAY),
      member(ME_ID, '陈晓', '139****0001', 'editor', true, NOW - 12 * DAY),
      member('u_demo_wang', '王老师', '133****7721', 'viewer', false, NOW - 9 * DAY),
    ],
  },
  invites: {
    [PERSONAL.id]: [],
    [TEAM_DESIGN.id]: [invite('13920000003', 'viewer')],
    [TEAM_SCHOOL.id]: [],
  },
  assets: {
    [TEAM_DESIGN.id]: [
      sharedAsset('a_demo_poster', '秋季研学主视觉.png', TEAM_DESIGN.id, svgThumb('#C6DAF5', '#8FB4E8', '秋季研学主视觉'), ['主视觉', '2026秋']),
      sharedAsset('a_demo_badge', '营员胸牌底版.png', TEAM_DESIGN.id, svgThumb('#D9E8D4', '#9FD3B4', '营员胸牌底版'), ['胸牌']),
      sharedAsset('a_demo_map', '基地导览图.png', TEAM_DESIGN.id, svgThumb('#F2D9C4', '#E8B98F', '基地导览图'), ['导览', '地图']),
    ],
    [TEAM_SCHOOL.id]: [
      sharedAsset('a_demo_cert', '结营证书模板.png', TEAM_SCHOOL.id, svgThumb('#E3DDF7', '#B9A8EA', '结营证书模板'), ['证书']),
    ],
    [PERSONAL.id]: [],
  },
  assetOverrides: new Map(),
  knownAssets: new Map(),
  scenarios: new Map(),
}))()

/* ------------------------------------------------------------- scenario --- */

/** 记录「第一次成功、之后失败」，用于 stale 态截图。 */
export function bumpFixtureCall(scenario: FixtureScenario): void {
  store.scenarios.set(scenario, (store.scenarios.get(scenario) ?? 0) + 1)
}

export function fixtureCallCount(scenario: FixtureScenario): number {
  return store.scenarios.get(scenario) ?? 0
}

/* ----------------------------------------------------------------- reads --- */

function visible(): FixtureWorkspace[] {
  return store.workspaces
}

export function fixtureListWorkspaces(): Workspace[] {
  return visible().map(w => ({ ...w }))
}

export function fixtureGetWorkspace(id: string): Workspace {
  const ws = store.workspaces.find(w => w.id === id)
  if (!ws) throw notFound()
  return { ...ws }
}

export function fixtureListMembers(id: string): MemberList {
  const ws = store.workspaces.find(w => w.id === id)
  if (!ws) throw notFound()
  return {
    members: (store.members[id] ?? []).map(m => ({ ...m })),
    invites: (store.invites[id] ?? []).map(i => ({ ...i })),
  }
}

export function fixtureListMyInvites(): MyInvite[] {
  return []
}

export function fixtureListTeamAssets(id: string): SharedAsset[] {
  const ws = store.workspaces.find(w => w.id === id)
  if (!ws) throw notFound()
  return (store.assets[id] ?? []).map(a => ({ ...a, tags: [...a.tags] }))
}

/* ---------------------------------------------------------------- writes --- */

export function fixtureCreateWorkspace(input: { name: string; brandColor?: string | null }): {
  workspace: Workspace
  member: Member
} {
  const id = `ws_demo_${store.workspaces.length + 1}_${Date.now().toString(36)}`
  const ws: FixtureWorkspace = /* @__PURE__ */ makeWorkspace({
    id,
    name: input.name,
    kind: 'team',
    brandColor: input.brandColor ?? null,
    role: 'owner',
    memberCount: 1,
    invitedCount: 0,
    assetCount: 0,
    projectCount: 0,
    templateCount: 0,
    updatedAt: Date.now(),
  })
  store.workspaces.push(ws)
  store.members[id] = [member(ME_ID, '陈晓', '139****0001', 'owner', true, Date.now())]
  store.invites[id] = []
  store.assets[id] = []
  return {
    workspace: { ...ws },
    member: { ...store.members[id]![0]! },
  }
}

export function fixtureInviteMember(id: string, input: { phone: string; role: Role }): InviteCreated {
  const ws = store.workspaces.find(w => w.id === id)
  if (!ws) throw notFound()
  if (ws.kind === 'personal') {
    throw conflict('personal_workspace_not_shareable', '个人空间不能邀请成员')
  }
  return inviteImpl(ws, input)
}

function inviteImpl(ws: FixtureWorkspace, input: { phone: string; role: Role }): InviteCreated {
  const list = store.invites[ws.id] ?? (store.invites[ws.id] = [])
  if (list.some(i => i.phone === input.phone)) throw conflict('invite_exists', '该手机号已有待接受的邀请')
  const record: PendingInvite = {
    id: `wsi_demo_${Date.now().toString(36)}`,
    phone: input.phone,
    role: input.role,
    invitedBy: ME_ID,
    expiresAt: Date.now() + 7 * DAY,
    createdAt: Date.now(),
  }
  list.push(record)
  ws.invitedCount = list.length
  ws.updatedAt = Date.now()
  return {
    invite: {
      id: record.id,
      workspaceId: ws.id,
      phone: record.phone,
      role: record.role,
      expiresAt: record.expiresAt,
    },
    token: '9f2c4b7a1d8e5c3f6a0b9d2e7c4f1a8b5d3e6c9fa1b2c3d4',
    invitedBy: ME_ID,
  }
}

export function fixtureUpdateMemberRole(id: string, userId: string, role: Role): Member {
  const ws = store.workspaces.find(w => w.id === id)
  if (!ws) throw notFound()
  const list = store.members[id] ?? []
  const target = list.find(m => m.userId === userId)
  if (!target) throw notFound('member_not_found', '目标成员不存在')
  target.role = role
  ws.updatedAt = Date.now()
  return { ...target }
}

export function fixtureRemoveMember(id: string, userId: string): { ok: true; removed: string } {
  const ws = store.workspaces.find(w => w.id === id)
  if (!ws) throw notFound()
  const list = store.members[id] ?? []
  const idx = list.findIndex(m => m.userId === userId)
  if (idx < 0) throw notFound('member_not_found', '目标成员不存在')
  list.splice(idx, 1)
  ws.memberCount = list.length
  ws.updatedAt = Date.now()
  return { ok: true, removed: userId }
}

export function fixtureAcceptInvite(tokenOrId: string): { workspace: Workspace; member: Member; alreadyMember: boolean } {
  for (const ws of store.workspaces) {
    const list = store.invites[ws.id] ?? []
    const idx = list.findIndex(i => i.id === tokenOrId)
    if (idx < 0) continue
    const [inv] = list.splice(idx, 1)
    ws.invitedCount = list.length
    const m = member(ME_ID, '陈晓', '139****0001', inv!.role, true, Date.now())
    store.members[ws.id]!.push(m)
    ws.memberCount = store.members[ws.id]!.length
    return { workspace: { ...ws }, member: { ...m }, alreadyMember: false }
  }
  throw notFound('invite_not_found', '邀请码无效、已使用或已过期')
}

/* ------------------------------------------------------------ asset share --- */

/** 用 asset id 做确定性分桶，让 fixture 里一部分素材天然是「团队」素材。 */
function hash(id: string): number {
  let h = 0
  for (let i = 0; i < id.length; i++) h = (h * 31 + id.charCodeAt(i)) >>> 0
  return h
}

export function fixtureDecorateAssets<T extends { id: string; workspaceId?: string | null }>(
  assets: T[],
): { assets: T[]; demoIds: Set<string> } {
  const team = store.workspaces.find(w => w.kind === 'team' && w.role === 'owner')
  const demoIds = new Set<string>()
  if (!team) return { assets, demoIds }
  const seed = (asset: T): T => {
    store.assetOverrides.set(asset.id, team.id)
    demoIds.add(asset.id)
    return { ...asset, workspaceId: team.id }
  }
  let next = assets.map(asset => {
    store.knownAssets.set(asset.id, asset as unknown as SharedAsset)
    if (store.assetOverrides.has(asset.id)) {
      const wsId = store.assetOverrides.get(asset.id) ?? null
      if (wsId) demoIds.add(asset.id)
      return { ...asset, workspaceId: wsId }
    }
    // 真实后端已有 workspaceId 的素材保持原样（集成后 fixture 关闭，不走这里）。
    if (asset.workspaceId) return asset
    if (hash(asset.id) % 5 === 0) return seed(asset)
    return asset
  })
  // 素材 id 是随机的，可能一个都不落在演示桶里；保证首屏至少两张
  // 「团队」素材，让徽标与取消共享在没有后端时也能被看到/验收。
  if (demoIds.size === 0 && next.length > 0) {
    next = next.map((asset, i) => (i === 0 || i === 2) && !asset.workspaceId ? seed(asset) : asset)
  }
  return { assets: next, demoIds }
}

export function fixtureShareAsset(assetId: string, workspaceId: string | null): ShareResult {
  const ws = workspaceId ? store.workspaces.find(w => w.id === workspaceId) : null
  if (workspaceId && !ws) throw notFound()
  if (ws && ws.kind === 'personal') {
    throw conflict('personal_workspace_not_shareable', '个人空间不能作为共享目标')
  }
  // 取消共享 / 换团队时，先从旧的团队共享库移除。
  for (const list of Object.values(store.assets)) {
    const idx = list.findIndex(a => a.id === assetId)
    if (idx >= 0) list.splice(idx, 1)
  }
  store.assetOverrides.set(assetId, workspaceId)
  const base = store.knownAssets.get(assetId)
  const asset: SharedAsset = base
    ? { ...base, workspaceId, folderId: null }
    : {
        id: assetId,
        kind: 'upload',
        filename: '素材',
        contentType: 'image/png',
        size: 0,
        width: 1,
        height: 1,
        tags: [],
        folderId: null,
        ownerUserId: ME_ID,
        workspaceId,
        anonKey: null,
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
        trashedAt: null,
        url: '',
      }
  if (ws) {
    const list = store.assets[ws.id] ?? (store.assets[ws.id] = [])
    if (!list.some(a => a.id === asset.id)) list.unshift(asset)
  }
  return { asset, sharedTo: ws ? { id: ws.id, name: ws.name } : null }
}

/* -------------------------------------------------------------- errors --- */

function notFound(code = 'workspace_not_found', message = '空间不存在或你不是成员') {
  return new FixtureApiError(404, code, message)
}
function conflict(code: string, message: string) {
  return new FixtureApiError(409, code, message)
}

export class FixtureApiError extends Error {
  status: number
  code: string
  constructor(status: number, code: string, message: string) {
    super(message)
    this.status = status
    this.code = code
  }
}
