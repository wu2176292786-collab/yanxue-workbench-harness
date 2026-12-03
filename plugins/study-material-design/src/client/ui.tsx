/** 研学业务界面基座：数据访问、项目一览页与品牌组件。生图不再走这里。 */
import { BRAND_MARK, BRAND_WORDMARK } from './brand-assets.ts'
import { useEffect, useState, type CSSProperties, type ReactNode } from 'react'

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

export const fileUrl = (path: string | null | undefined) => path ? `/study/files${path}` : undefined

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

export function ProjectsPage() {
  const [projects, setProjects] = useState<ProjectRow[] | null>(null)
  const [error, setError] = useState('')
  const [open, setOpen] = useState<string>('')
  const [detail, setDetail] = useState<{ materials: { materialId: string; quantity: number; status?: string }[] } | null>(null)
  const load = () => { setError(''); api<{ projects: ProjectRow[] }>('projects').then(r => setProjects(r.projects), e => setError((e as Error).message)) }
  useEffect(load, [])
  useEffect(() => { if (open) api<any>(`projects/${encodeURIComponent(open)}`).then(setDetail, () => setDetail(null)) }, [open])
  return <div style={page} data-study-page="projects">
    <h2 style={{ margin: 0, fontSize: 32, fontWeight: 600, letterSpacing: '-0.37px' }}>工作台</h2>
    <Note>在对话里让 Agent 整理方案后，项目会出现在这里。物料生成请回到对话，用 image-gen 完成。</Note>
    {error && <Card title="暂时无法读取项目"><Note tone="error">{error}</Note><div><button type="button" style={ghostBtn} onClick={load}>重试</button></div></Card>}
    {projects?.length === 0 && <Card title="还没有项目"><Note>回到对话，把策划方案发给 Agent 即可开始。</Note></Card>}
    {projects?.map(p => <div key={p.projectId} style={card}>
      <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
        <strong style={{ flex: 1 }}>{p.name}</strong>
        <span style={muted}>{[p.school, p.activityDate].filter(Boolean).join(' · ')}</span>
        <button type="button" style={ghostBtn} onClick={() => setOpen(open === p.projectId ? '' : p.projectId)}>{open === p.projectId ? '收起' : '查看物料'}</button>
      </div>
      {open === p.projectId && detail && (detail.materials.length
        ? detail.materials.map((m, i) => <div key={i} style={muted}>{m.materialId} × {m.quantity}{m.status ? ` · ${m.status}` : ''}</div>)
        : <Note>物料清单尚未确认</Note>)}
    </div>)}
  </div>
}

// ---- brand -------------------------------------------------------------------------

export function BrandMark({ size = 24 }: { size?: number }) {
  return <img src={BRAND_MARK} alt="研学实践宝标志" width={size * 1.5} height={size} style={{ objectFit: 'contain', mixBlendMode: 'multiply', filter: 'grayscale(1) sepia(1) hue-rotate(176deg) saturate(.62) brightness(1.02)' }} aria-hidden />
}

export function BrandName() {
  return <img src={BRAND_WORDMARK} alt="研学实践宝" style={{ height: 18, width: 'auto', mixBlendMode: 'multiply', verticalAlign: 'middle', filter: 'grayscale(1) contrast(1.06)' }} />
}

export function ProjectsIcon({ size }: { size: number }) {
  return <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.8} strokeLinecap="round" strokeLinejoin="round" aria-hidden><path d="M4 6h6l2 2h8v10a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1z" /></svg>
}
