/** 研学业务界面基座：数据访问、项目一览页与品牌组件。生图不再走这里。 */
import { BRAND_MARK, BRAND_WORDMARK } from './brand-assets.ts'
import { useEffect, useState, type CSSProperties, type ReactNode } from 'react'
import { useProjectIndex, type OpenProject } from './shell.tsx'

// ---- data access ---------------------------------------------------------------------

export async function api<T>(path: string, body?: unknown): Promise<T> {
  const response = await fetch(`/study/api/${path}`, {
    method: body === undefined ? 'GET' : 'POST',
    headers: body === undefined ? {} : { 'content-type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
    credentials: 'same-origin',
  })
  const json = await response.json().catch(() => ({})) as Record<string, any>
  if (!response.ok) throw new Error(String(json.message ?? `请求失败（${response.status}）`))
  return json as T
}

export const fileUrl = (path: string | null | undefined) => path ? (path.startsWith('/study/files/') ? path : `/study/files${path}`) : undefined

// ---- primitives ----------------------------------------------------------------------

const card: CSSProperties = {
  border: '1px solid rgba(255,255,255,.85)', borderRadius: 24, padding: 22, margin: '6px 0',
  background: 'linear-gradient(180deg, rgba(255,255,255,.92), rgba(255,255,255,.70))',
  boxShadow: '0 1px 2px rgba(56,84,130,.10), 0 14px 34px -24px rgba(70,110,170,.34), inset 0 1px 0 rgba(255,255,255,.95)',
  display: 'flex', flexDirection: 'column', gap: 10, fontSize: 14,
}
const muted: CSSProperties = { color: 'var(--dsw-alias-label-secondary, #888)', fontSize: 12 }
const ghostBtn: CSSProperties = {
  background: 'linear-gradient(180deg, rgba(255,255,255,.92), rgba(255,255,255,.70))', color: '#1D1D1F',
  border: '1px solid rgba(255,255,255,.85)', borderRadius: 99999, padding: '9px 18px', fontSize: 15, cursor: 'pointer',
  boxShadow: '0 1px 2px rgba(56,84,130,.10), 0 14px 34px -24px rgba(70,110,170,.34), inset 0 1px 0 rgba(255,255,255,.95)',
}

function Card({ title, children }: { title: string; children: ReactNode }) {
  return <div style={card} data-study-card="">
    <strong style={{ fontSize: 15 }}>{title}</strong>
    {children}
  </div>
}

function Note({ tone, children }: { tone?: 'error'; children: ReactNode }) {
  const color = tone === 'error' ? 'var(--dsw-alias-state-error-primary, #e5484d)' : undefined
  return <div style={{ ...muted, ...(color ? { color } : {}) }}>{children}</div>
}

// ---- projects dashboard --------------------------------------------------------------

const page: CSSProperties = { padding: '28px 40px 64px', overflow: 'auto', height: '100%', boxSizing: 'border-box', display: 'flex', flexDirection: 'column', gap: 20, background: 'radial-gradient(120% 70% at 100% 0%, rgba(168,197,238,.10), transparent 62%), #F2F4F8', color: '#1D1D1F', fontSize: 17 }

interface ProjectRow { projectId: string; name: string; school?: string | null; theme?: string | null; activityDate?: string | null; materialCounts?: Record<string, number> }

type SessionListHook = Parameters<typeof useProjectIndex>[0]

export function ProjectsPage({ openProject, useSessionList }: { openProject: OpenProject; useSessionList: SessionListHook }) {
  const [projects, setProjects] = useState<ProjectRow[] | null>(null)
  const [error, setError] = useState('')
  const [open, setOpen] = useState<string>('')
  const [current, setCurrent] = useState<string | null>(null)
  const [detail, setDetail] = useState<{ materials: { materialId: string; quantity: number; status?: string }[] } | null>(null)
  const { sessionsOf } = useProjectIndex(useSessionList, true)
  const load = () => {
    setError('')
    api<{ projects: ProjectRow[] }>('projects').then(r => setProjects(r.projects), e => setError((e as Error).message))
    api<{ projectId: string | null }>('workspace').then(r => setCurrent(r.projectId), () => setCurrent(null))
  }
  useEffect(load, [])
  useEffect(() => { if (open) api<any>(`projects/${encodeURIComponent(open)}`).then(setDetail, () => setDetail(null)) }, [open])
  return <div style={page} data-study-page="projects">
    <h2 style={{ margin: 0, fontSize: 32, fontWeight: 600, letterSpacing: '-0.37px' }}>工作台</h2>
    <Note>点击项目进入研学 Agent 工作区继续；在对话顶部的项目名处也可以随时切换项目。</Note>
    {error && <Card title="暂时无法读取项目"><Note tone="error">{error}</Note><div><button type="button" style={ghostBtn} onClick={load}>重试</button></div></Card>}
    {projects?.length === 0 && <Card title="还没有项目"><Note>回到对话，把策划方案发给 Agent 即可开始。</Note></Card>}
    {projects?.map(p => {
      const sessions = sessionsOf(p.projectId)
      const enter = () => openProject(p.projectId, p.name, sessions[0])
      return <div key={p.projectId} style={{ ...card, cursor: 'pointer' }} data-study-project={p.projectId} role="button" tabIndex={0}
        aria-label={`进入项目：${p.name}`} onClick={enter} onKeyDown={e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); enter() } }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
          <strong style={{ flex: 1, minWidth: 160 }}>{p.name}{current === p.projectId && <span style={currentChip}>当前项目</span>}</strong>
          <span style={muted}>{[p.school, p.activityDate].filter(Boolean).join(' · ')}</span>
          <span style={muted}>{sessions.length ? `${sessions.length} 个对话` : '还没有对话'}</span>
          <button type="button" style={ghostBtn} onClick={e => { e.stopPropagation(); setOpen(open === p.projectId ? '' : p.projectId) }}>{open === p.projectId ? '收起' : '查看物料'}</button>
          <button type="button" style={primaryBtn} onClick={e => { e.stopPropagation(); enter() }}>{sessions.length ? '进入工作区' : '新建对话继续'}</button>
        </div>
        {open === p.projectId && detail && <div onClick={e => e.stopPropagation()} style={{ display: 'flex', flexDirection: 'column', gap: 4, cursor: 'default' }}>{detail.materials.length
          ? detail.materials.map((m, i) => <div key={i} style={muted}>{m.materialId} × {m.quantity}{m.status ? ` · ${m.status}` : ''}</div>)
          : <Note>物料清单尚未确认</Note>}</div>}
      </div>
    })}
  </div>
}

const currentChip: CSSProperties = { marginLeft: 10, fontSize: 12, fontWeight: 500, padding: '2px 9px', borderRadius: 99, background: 'rgba(168,197,238,.35)', color: '#2f4f7f', verticalAlign: 'middle' }
const primaryBtn: CSSProperties = { ...ghostBtn, background: 'linear-gradient(180deg, #bcd3f3, #a8c5ee)', border: '1px solid rgba(255,255,255,.7)', fontWeight: 600 }

// ---- brand -------------------------------------------------------------------------

export function BrandMark({ size = 24 }: { size?: number }) {
  return <img src={BRAND_MARK} alt="研学实践宝标志" width={size * 1.5} height={size} style={{ objectFit: 'contain', mixBlendMode: 'multiply', filter: 'grayscale(1) sepia(1) hue-rotate(176deg) saturate(.62) brightness(1.02)' }} aria-hidden />
}

/** 会话首页的产品标题。宿主自带的标语由 FRAMEWORK_LEAK_CSS 隐藏，避免一页出现两个品牌。 */
export function HeroBrand() {
  return <span data-study-hero="" style={{ display: 'inline-flex', alignItems: 'center', gap: 12, whiteSpace: 'nowrap' }}><BrandMark size={34} />研学实践宝</span>
}

export function BrandName() {
  return <img src={BRAND_WORDMARK} alt="研学实践宝" style={{ height: 18, width: 'auto', mixBlendMode: 'multiply', verticalAlign: 'middle', filter: 'grayscale(1) contrast(1.06)' }} />
}

export function ProjectsIcon({ size }: { size: number }) {
  return <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.8} strokeLinecap="round" strokeLinejoin="round" aria-hidden><path d="M4 6h6l2 2h8v10a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1z" /></svg>
}
