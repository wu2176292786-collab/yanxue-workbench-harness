/** 团队协作页共用的小组件：头像、角色徽标、空间徽标、演示数据横幅。 */
import type { ReactNode } from 'react'
import { FlaskConical } from 'lucide-react'
import { ROLE_META, type Role, type Workspace } from './types.ts'
import { USE_FIXTURE } from './apiClient.ts'

export function Avatar({ name, role, size = 36, me = false }: {
  name: string
  role: Role
  size?: number
  me?: boolean
}) {
  const initial = name.trim().slice(0, 1) || '?'
  return (
    <span
      className={`cl-avatar cl-tone-${ROLE_META[role].tone}`}
      style={{ width: size, height: size, fontSize: Math.max(11, Math.round(size * 0.38)) }}
      title={`${name}${me ? '（你）' : ''}`}
      aria-hidden
    >
      {initial}
    </span>
  )
}

export function RoleBadge({ role, short = false }: { role: Role; short?: boolean }) {
  const meta = ROLE_META[role]
  return <span className={`cl-role is-${meta.tone}`} title={meta.summary}>{short ? meta.label.slice(0, 2) : meta.label}</span>
}

export function PlanBadge({ plan }: { plan: string }) {
  const label = plan === 'free' ? 'Free 计划' : plan
  return <span className="cl-plan" title="当前套餐">{label}</span>
}

export function KindBadge({ kind }: { kind: Workspace['kind'] }) {
  return <span className={`cl-kind is-${kind}`}>{kind === 'team' ? '团队空间' : '个人空间'}</span>
}

export function DemoBanner({ children }: { children?: ReactNode }) {
  if (!USE_FIXTURE) return null
  return <div className="cl-demo" role="note">
    <span className="cl-demo-ic" aria-hidden><FlaskConical size={15} /></span>
    <span><b>演示数据</b>{children ?? '团队协作接口尚未接入；成员、邀请与共享均在本地模拟，刷新页面即回到初始数据。'}</span>
  </div>
}

export function MemberStack({ members, max = 5 }: { members: { userId: string; name: string; role: Role; isMe: boolean }[]; max?: number }) {
  const shown = members.slice(0, max)
  const rest = members.length - shown.length
  return <div className="cl-stack" aria-label={`共 ${members.length} 位成员`}>
    {shown.map(m => <Avatar key={m.userId} name={m.name} role={m.role} me={m.isMe} size={34} />)}
    {rest > 0 && <span className="cl-stack-more">+{rest}</span>}
  </div>
}

export function formatDay(ts: number): string {
  const d = new Date(ts)
  return `${d.getFullYear()}/${d.getMonth() + 1}/${d.getDate()}`
}

export function formatExpiry(ts: number): string {
  const days = Math.max(0, Math.ceil((ts - Date.now()) / 86_400_000))
  return days <= 0 ? '已过期' : `${days} 天后过期`
}

export function formatSize(bytes: number): string {
  if (bytes >= 1024 * 1024) return `${(bytes / 1024 / 1024).toFixed(1)} MB`
  if (bytes >= 1024) return `${Math.round(bytes / 1024)} KB`
  return `${bytes} B`
}
