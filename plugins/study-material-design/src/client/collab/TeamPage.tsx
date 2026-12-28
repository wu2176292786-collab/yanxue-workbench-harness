/** 团队协作 · 空间首页：成员、邀请、共享素材、团队模板（诚实空态）。 */
import { useEffect, useState } from 'react'
import {
  ArrowRight,
  Check,
  FolderOpen,
  Image as ImageIcon,
  LayoutTemplate,
  LoaderCircle,
  LogOut,
  Plus,
  RefreshCw,
  UserMinus,
  UserPlus,
  UsersRound,
} from 'lucide-react'
import { PageFrame, toast } from '../pages/kit.tsx'
import { fileUrl } from '../pages/api.ts'
import { DataFailure, EmptyState, ListSkeleton, Skeleton, StaleBanner } from '../workspace/States.tsx'
import { CreateWorkspaceDialog, InviteDialog, RemoveMemberDialog, RoleChangeDialog } from './dialogs.tsx'
import {
  ASSIGNABLE_ROLES,
  ROLE_META,
  ROLE_ORDER,
  type Member,
  type MyInvite,
  type Role,
  type Workspace,
} from './types.ts'
import { useCollab } from './useCollab.ts'
import { authApi, collabApi, collabErrorMessage, getAuthUser, hasAuthToken, USE_FIXTURE } from './apiClient.ts'
import { AuthPanel } from './AuthPanel.tsx'
import { Avatar, DemoBanner, KindBadge, MemberStack, PlanBadge, RoleBadge, formatDay, formatExpiry, formatSize } from './ui.tsx'

type Tab = 'assets' | 'templates'

interface TeamPageProps {
  select: (id: string | null) => void
}

export function StudyTeamPage({ select }: TeamPageProps) {
  return <PageFrame id="team" select={select}><TeamPage select={select} /></PageFrame>
}

export function TeamPage({ select }: TeamPageProps) {
  const collab = useCollab()
  const [tab, setTab] = useState<Tab>('assets')
  const [inviteOpen, setInviteOpen] = useState(false)
  const [editingSpace, editSpace] = useState<string | null>(null)
  const [createOpen, setCreateOpen] = useState(false)
  const [roleTarget, setRoleTarget] = useState<{ member: Member; role: Exclude<Role, 'owner'> } | null>(null)
  const [removeTarget, setRemoveTarget] = useState<Member | null>(null)
  const [myInvites, setMyInvites] = useState<MyInvite[]>([])
  const [accepting, setAccepting] = useState<string | null>(null)

  const { active, members, invites, assets, status, error, lastSuccessAt, detailLoading } = collab
  const [user, setUser] = useState(getAuthUser)
  const localSession = hasAuthToken()
  const signedIn = !!user || localSession
  useEffect(() => {
    if (USE_FIXTURE || status !== 'ready') return
    let active = true
    authApi.currentUser().then(me => {
      if (active) setUser(me)
    }).catch(() => { if (active) setUser(null) })
    return () => { active = false }
  }, [status])

  const me = members.find(m => m.isMe) ?? null
  const isPersonal = active?.kind === 'personal'
  const locked = status === 'expired' || status === 'forbidden'
  const hardFail = status === 'error'
  const initialLoading = status === 'loading' && collab.workspaces.length === 0

  const inviteDisabledReason = !active
    ? '还没有选中空间'
    : active.kind === 'personal'
      ? '个人空间不能邀请成员；先创建一个团队空间'
      : !active.permissions.canManageMembers
        ? `当前角色（${ROLE_META[active.role].label}）不能邀请成员`
        : ''

  const canManageTarget = (target: Member): boolean => {
    if (!active?.permissions.canManageMembers || !me) return false
    if (target.role === 'owner') return false
    if (target.isMe) return false
    if (me.role === 'admin' && target.role === 'admin') return false
    return true
  }

  const doChangeRole = async () => {
    if (!roleTarget) return
    await collab.changeRole(roleTarget.member.userId, roleTarget.role)
    toast(`已把 ${roleTarget.member.name} 改为${ROLE_META[roleTarget.role].label}`, { tone: 'success' })
  }

  const doRemove = async () => {
    if (!removeTarget) return
    const self = removeTarget.isMe
    await collab.removeMember(removeTarget.userId)
    toast(self ? '已退出该团队空间' : `已移除 ${removeTarget.name}`, { tone: 'success' })
    if (self) collab.reload()
  }

  const doInvite = async (phone: string, role: Exclude<Role, 'owner'>) => {
    return collab.invite(phone, role)
  }

  // 被邀请人视角：登录后拉取「发给我的待接受邀请」。未登录 / 网络失败时静默降级。
  useEffect(() => {
    if (!signedIn || (!USE_FIXTURE && !user?.phone)) { setMyInvites([]); return }
    let alive = true
    collabApi.listMyInvites()
      .then(list => { if (alive) setMyInvites(list) })
      .catch(() => { /* 401/网络失败不打断空间主页 */ })
    return () => { alive = false }
  }, [signedIn, status, user?.id, user?.phone])

  const acceptInvite = async (invite: MyInvite) => {
    if (accepting) return
    setAccepting(invite.id)
    try {
      const res = await collabApi.acceptInvite(invite.id)
      setMyInvites(prev => prev.filter(i => i.id !== invite.id))
      toast(`已加入「${res.workspace.name}」`, { tone: 'success' })
      // 接受后直接切到新空间：先记下目标 id，再刷新空间列表（load 会按该 id 取数）。
      collab.selectWorkspace(res.workspace.id)
      collab.reload()
    } catch (err) {
      toast(collabErrorMessage(err), { tone: 'error' })
    } finally {
      setAccepting(null)
    }
  }

  const signOut = async () => {
    await authApi.logout()
    window.location.reload()
  }

  /* ------------------------------------------------------------- states --- */

  if (initialLoading) return <TeamSkeleton />

  // 真实模式下的 401（未登录 / 登录过期）不能只给一个「重新登录」按钮：
  // 这里直接给出手机号验证码入口，登录后刷新页面重新取数。
  if (status === 'expired' && !USE_FIXTURE) {
    return <div className="cl-page">
      <TeamHeading active={null} />
      <AuthPanel expired={signedIn} />
    </div>
  }

  if (locked || (hardFail && collab.workspaces.length === 0)) {
    return <div className="cl-page">
      <TeamHeading active={null} user={signedIn ? user : null} onSignOut={localSession ? signOut : undefined} />
      <DataFailure status={status} message={error} onRetry={collab.reload} subject="团队协作" />
    </div>
  }

  if (status === 'ready' && collab.workspaces.length === 0) {
    return <div className="cl-page">
      <TeamHeading active={null} />
      <EmptyState
        icon={<UsersRound size={18} />}
        title="还没有可用的空间"
        description="登录后系统会自动创建个人空间；也可以先创建一个团队空间，把素材共享给同事。"
        action={<button type="button" className="mini-btn pj-primary" onClick={() => setCreateOpen(true)}><Plus size={15} aria-hidden />创建团队空间</button>}
      />
      <CreateWorkspaceDialog open={createOpen} onClose={() => setCreateOpen(false)} onCreate={async (name, color) => {
        const ws = await collab.createWorkspace(name, color)
        toast(`团队空间「${ws.name}」已创建`, { tone: 'success' })
        return ws
      }} />
    </div>
  }

  return <div className="cl-page">
    <TeamHeading active={active} user={signedIn ? user : null} onSignOut={localSession ? signOut : undefined} />

    <DemoBanner />
    <StaleBanner status={status} lastSuccessAt={lastSuccessAt} onRetry={collab.reload} />

    {user && !user.phone && !USE_FIXTURE && <p role="status">接收手机号邀请前，请先绑定手机号。现有团队权限不受影响。</p>}
    {myInvites.length > 0 && <MyInvitesPanel invites={myInvites} accepting={accepting} onAccept={acceptInvite} />}

    <WorkspaceBar
      workspaces={collab.workspaces}
      activeId={active?.id ?? null}
      onSelect={collab.selectWorkspace}
      onCreate={() => setCreateOpen(true)}
    />

    {active && <section className="cl-hero" aria-label="空间概览">
      <div className="cl-hero-main">
        <div className="cl-hero-top">
          <MemberStack members={members} />
          <div className="cl-hero-people">
            <b>{active.memberCount} 位成员</b>
            <span>{active.invitedCount > 0 ? `${active.invitedCount} 个邀请待接受` : '暂无待接受邀请'}</span>
          </div>
        </div>
        <div className="cl-legend" aria-label="角色说明">
          {ROLE_ORDER.map(r => <span key={r} className={`cl-legend-item is-${ROLE_META[r].tone}`}>
            <i aria-hidden />{ROLE_META[r].label}
          </span>)}
        </div>
      </div>
      <div className="cl-stats">
        <div className="cl-stat"><span>{isPersonal ? '素材' : '共享素材'}</span><b>{active.assetCount}</b></div>
        <div className="cl-stat"><span>项目</span><b>{active.projectCount}</b></div>
        <div className="cl-stat"><span>模板</span><b>{active.templateCount}</b></div>
      </div>
      <div className="cl-hero-actions">
        {!isPersonal && !USE_FIXTURE && active.permissions.canManageSettings &&
          <button type="button" className="mini-btn" onClick={()=>editSpace(active.id)}>空间设置</button>}
        <button type="button" className="mini-btn pj-primary" disabled={!!inviteDisabledReason}
          title={inviteDisabledReason || '邀请成员加入这个空间'}
          onClick={() => setInviteOpen(true)}>
          <UserPlus size={15} aria-hidden />邀请成员
        </button>
        {inviteDisabledReason && <span className="cl-hero-note">{inviteDisabledReason}</span>}
      </div>
    </section>}

    <div className="cl-tabs" role="tablist" aria-label="团队内容">
      <button type="button" role="tab" aria-selected={tab === 'assets'}
        className={`cl-tab${tab === 'assets' ? ' on' : ''}`} onClick={() => setTab('assets')}>
        <ImageIcon size={15} aria-hidden />共享素材{!isPersonal && <span className="cl-tab-count">{assets.length}</span>}
      </button>
      <button type="button" role="tab" aria-selected={tab === 'templates'}
        className={`cl-tab${tab === 'templates' ? ' on' : ''}`} onClick={() => setTab('templates')}>
        <LayoutTemplate size={15} aria-hidden />团队模板<span className="cl-tab-chip">下一期上线</span>
      </button>
    </div>

    {tab === 'assets'
      ? isPersonal
        ? <EmptyState
            icon={<FolderOpen size={18} />}
            title="个人空间没有团队共享库"
            description="创建团队空间后，把素材共享进去，团队成员就能在这里看到并使用。"
            action={<button type="button" className="mini-btn pj-primary" onClick={() => setCreateOpen(true)}><Plus size={14} aria-hidden />创建团队空间</button>}
          />
        : <SharedAssetsPanel assets={assets} loading={detailLoading} onOpenAssets={() => select('study-assets')} />
      : <EmptyState
          icon={<LayoutTemplate size={18} />}
          title="团队模板 · 下一期上线"
          description="本期先打通共享素材与成员管理。团队模板（模板带 workspaceId，官方模板仍公开）会在下一期上线。"
          action={<button type="button" className="mini-btn" onClick={() => select('study-templates')}>去模板中心<ArrowRight size={14} aria-hidden /></button>}
        />}

    <section className="cl-members" aria-label="成员管理">
      <header className="cl-section-head">
        <div>
          <h2>成员</h2>
          <p>角色由服务端判定；这里只隐藏当前角色不能执行的操作。</p>
        </div>
        <button type="button" className="mini-btn" disabled={!!inviteDisabledReason}
          title={inviteDisabledReason || '邀请成员'} onClick={() => setInviteOpen(true)}>
          <UserPlus size={15} aria-hidden />邀请成员
        </button>
      </header>

      <ul className="cl-member-list">
        {members.map(m => {
          const manageable = canManageTarget(m)
          const selfManageable = m.isMe && m.role !== 'owner' && !!active?.permissions.canManageMembers
          return <li key={m.userId} className={`cl-member${m.isMe ? ' is-me' : ''}`}>
            <Avatar name={m.name} role={m.role} me={m.isMe} size={40} />
            <div className="cl-member-id">
              <b>{m.name}{m.isMe && <span className="cl-me">你</span>}</b>
              <span>{m.phone && m.phone + ' · '}加入于 {formatDay(m.joinedAt)}</span>
            </div>
            <RoleBadge role={m.role} />
            <div className="cl-member-actions">
              {manageable ? <select className="cl-role-select" value={m.role} aria-label={`修改 ${m.name} 的角色`}
                onChange={e => {
                  const next = e.target.value as Exclude<Role, 'owner'>
                  if (next !== m.role) setRoleTarget({ member: m, role: next })
                }}>
                {ASSIGNABLE_ROLES.map(r => <option key={r} value={r}>{ROLE_META[r].label}</option>)}
              </select> : <span className="cl-member-lock">{m.role === 'owner' ? '所有者不可变更' : m.isMe ? '不能修改自己的角色' : ''}</span>}
              {manageable && <button type="button" className="cl-icon-btn danger" title={`移除 ${m.name}`}
                aria-label={`移除 ${m.name}`} onClick={() => setRemoveTarget(m)}>
                <UserMinus size={15} aria-hidden />
              </button>}
              {selfManageable && <button type="button" className="cl-text-btn" onClick={() => setRemoveTarget(m)}>退出空间</button>}
            </div>
          </li>
        })}
      </ul>

      {invites.length > 0 && <div className="cl-pending">
        <div className="cl-pending-title"><LoaderCircle size={13} aria-hidden />待接受的邀请</div>
        <ul>
          {invites.map(i => <li key={i.id}>
            <span className="cl-pending-phone">{i.phone}</span>
            <RoleBadge role={i.role} />
            <span className="cl-pending-exp">{formatExpiry(i.expiresAt)}</span>
          </li>)}
        </ul>
        <p className="cl-hint">邀请由手机号绑定；对方登录后接受即成为成员。本期没有撤销邀请的接口。</p>
      </div>}
    </section>

    <footer className="cl-foot">
      <span>团队协作 v1 · 角色与权限以服务端为准</span>
      <button type="button" className="cl-text-btn" onClick={collab.reload} disabled={status === 'loading'}>
        <RefreshCw size={13} aria-hidden />刷新
      </button>
    </footer>

    <InviteDialog open={inviteOpen} workspace={active} onClose={() => setInviteOpen(false)} onInvite={doInvite} />
    <RoleChangeDialog open={!!roleTarget} member={roleTarget?.member ?? null} nextRole={roleTarget?.role ?? null}
      onClose={() => setRoleTarget(null)} onConfirm={doChangeRole} />
    <RemoveMemberDialog open={!!removeTarget} member={removeTarget}
      onClose={() => setRemoveTarget(null)} onConfirm={doRemove} />
    {active?.kind==='team' && active.permissions.canManageSettings && editingSpace===active.id &&
      <CreateWorkspaceDialog open initial={active} onClose={()=>editSpace(null)} onCreate={async(name,color)=>{
        const updated=await collabApi.updateWorkspace(active.id,{name,brandColor:color})
        collab.reload()
        toast('团队空间已更新',{tone:'success'})
        return updated
      }} />}
    <CreateWorkspaceDialog open={createOpen} onClose={() => setCreateOpen(false)} onCreate={async (name, color) => {
      const ws = await collab.createWorkspace(name, color)
      toast(`团队空间「${ws.name}」已创建`, { tone: 'success' })
      return ws
    }} />
  </div>
}

/* --------------------------------------------------------------- pieces --- */

function TeamHeading({ active, user, onSignOut }: {
  active: Workspace | null
  user?: { name: string; phone: string } | null
  onSignOut?: () => void
}) {
  return <header className="cl-head">
    <div className="cl-head-copy">
      <span className="cl-eyebrow">团队协作</span>
      <h1>
        {active?.name ?? '团队协作'}
        {active && <PlanBadge plan={active.plan} />}
        {active && <KindBadge kind={active.kind} />}
      </h1>
      <p>{active?.kind === 'personal'
        ? '个人空间只有你自己。创建团队空间后，可以邀请成员并共享素材。'
        : '把素材和项目放进同一个空间，团队成员按角色协作。'}</p>
    </div>
    {user && <div className="cl-session">
      <span className="cl-session-ic" aria-hidden>{(user.name || user.phone).trim().slice(0, 1) || '我'}</span>
      <span className="cl-session-name" title={user.phone}>{user.name || '已登录'}</span>
      {onSignOut && <button type="button" className="cl-text-btn" onClick={onSignOut}>
        <LogOut size={13} aria-hidden />退出登录
      </button>}
    </div>}
  </header>
}

function MyInvitesPanel({ invites, accepting, onAccept }: {
  invites: MyInvite[]
  accepting: string | null
  onAccept: (invite: MyInvite) => void
}) {
  return <section className="cl-myinvites" aria-label="我的邀请">
    <header>
      <div>
        <b>你收到 {invites.length} 个团队邀请</b>
        <p>接受后，这个空间会出现在空间切换里，成员和共享素材按角色可见。</p>
      </div>
    </header>
    <ul>
      {invites.map(invite => <li key={invite.id}>
        <div className="cl-myinvite-id">
          <b>{invite.workspaceName}</b>
          <span>邀请你以「{ROLE_META[invite.role].label}」身份加入 · {formatExpiry(invite.expiresAt)}</span>
        </div>
        <RoleBadge role={invite.role} />
        <button type="button" className="mini-btn pj-primary" disabled={!!accepting}
          onClick={() => onAccept(invite)}>
          {accepting === invite.id
            ? <LoaderCircle size={14} className="cl-spin" aria-hidden />
            : <Check size={14} aria-hidden />}
          {accepting === invite.id ? '正在加入…' : '接受邀请'}
        </button>
      </li>)}
    </ul>
  </section>
}

function WorkspaceBar({ workspaces, activeId, onSelect, onCreate }: {
  workspaces: Workspace[]
  activeId: string | null
  onSelect: (id: string) => void
  onCreate: () => void
}) {
  return <div className="cl-spacebar" role="group" aria-label="切换空间">
    {workspaces.map(w => <button key={w.id} type="button" aria-pressed={w.id === activeId}
      className={`cl-space${w.id === activeId ? ' on' : ''}`} onClick={() => onSelect(w.id)}>
      <span className="cl-space-dot" style={w.brandColor ? { background: w.brandColor } : undefined} aria-hidden />
      <span className="cl-space-name">{w.name}</span>
      <span className={`cl-space-role is-${ROLE_META[w.role].tone}`}>{ROLE_META[w.role].label}</span>
    </button>)}
    <button type="button" className="cl-space cl-space-new" onClick={onCreate}>
      <Plus size={14} aria-hidden />新建团队
    </button>
  </div>
}

function SharedAssetsPanel({ assets, loading, onOpenAssets }: {
  assets: { id: string; filename: string; width: number; height: number; size: number; tags: string[]; url: string }[]
  loading: boolean
  onOpenAssets: () => void
}) {
  if (loading && assets.length === 0) return <ListSkeleton rows={2} />
  if (assets.length === 0) {
    return <EmptyState
      icon={<FolderOpen size={18} />}
      title="共享库还是空的"
      description="在素材中心把个人素材「共享到团队」，团队成员就能在这里看到并使用。"
      action={<button type="button" className="mini-btn" onClick={onOpenAssets}>去素材中心<ArrowRight size={14} aria-hidden /></button>}
    />
  }
  return <section className="cl-assets" aria-label="团队共享素材">
    <div className="cl-assets-head">
      <span>团队共享素材</span>
      <button type="button" className="cl-text-btn" onClick={onOpenAssets}>在素材中心管理<ArrowRight size={13} aria-hidden /></button>
    </div>
    <div className="cl-asset-grid">
      {assets.map(a => <a key={a.id} className="cl-asset" href={fileUrl(a.url)} target="_blank" rel="noreferrer" title={`${a.filename} · 打开原图`}>
        <span className="cl-asset-thumb"><img src={fileUrl(a.url)} alt={a.filename} loading="lazy" /></span>
        <span className="cl-asset-meta">
          <b title={a.filename}>{a.filename}</b>
          <span>{a.width} × {a.height} · {formatSize(a.size)}</span>
          {a.tags.length > 0 && <span className="cl-asset-tags">{a.tags.slice(0, 2).map(t => <i key={t}>{t}</i>)}</span>}
        </span>
      </a>)}
    </div>
  </section>
}

function TeamSkeleton() {
  return <div className="cl-page" aria-busy="true">
    <TeamHeading active={null} />
    <div className="cl-hero cl-skel-hero">
      <div className="cl-hero-main"><Skeleton width={180} height={34} radius={999} /><Skeleton width={240} height={14} /></div>
      <div className="cl-stats">{Array.from({ length: 3 }, (_, i) => <Skeleton key={i} width={92} height={58} radius={16} />)}</div>
    </div>
    <ListSkeleton rows={3} />
  </div>
}
