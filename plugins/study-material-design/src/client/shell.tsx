import {ConversationLink} from './ConversationLink.tsx'
import { inkEnabled } from './ink.ts'
import {TeamButton} from './TeamRoom.tsx'
import { deskVisible } from './desk/api.ts'
/** 研学外壳：左栏、顶栏、右侧项目数据工作区。数据全部来自 /study/api。 */
import { BRAND_MARK, BRAND_WORDMARK } from './brand-assets.ts'
import { useEffect, useRef, useState, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { api } from './ui.tsx'
import { Ellipsis, FolderOpen, Images, PanelsTopLeft, Plus, Trash2 } from 'lucide-react'
import { CreateProjectModal, DeleteProjectModal, PROJECTS_CHANGED } from './pages/Projects.tsx'
import { projectApi } from './pages/api-projects.ts'
import { toast, ToastHost } from './pages/kit.tsx'
import { projectConversations, rememberStudySession, type ReadFallback } from './session-focus.ts'
import { CreditsPill } from './credits/CreditsPill.tsx'
import { useCredits, useCreditsAutoRefresh } from './credits/store.ts'
import { formatCredits } from './credits/api.ts'

import { hideSessionPanel } from './session-panel.ts'

try {
  hideSessionPanel(window.localStorage)
} catch { /* localStorage 不可用（隐私模式）时保持宿主默认 */ }

// ---- shared data ---------------------------------------------------------------------

export interface WorkspaceMaterial { materialId: string; quantity: number; name?: string; note?: string }
export interface Workspace {
  teamEnabled?:boolean
  projectId: string | null
  facts: Record<string, any> | null
  materials: WorkspaceMaterial[]
  materialNames: Record<string, string>
  total: number
}

/** 切换当前项目后广播：顶栏、右侧面板、计划页的 useWorkspace 立即重读，不等下一次轮询。 */
export const WORKSPACE_CHANGED = 'study:workspace-changed'

export function useWorkspace(): { ws: Workspace | null; error: string; reload: () => void } {
  const [ws, setWs] = useState<Workspace | null>(null)
  const [error, setError] = useState('')
  const [tick, setTick] = useState(0)
  useEffect(() => {
    const onChange = () => setTick(n => n + 1)
    window.addEventListener(WORKSPACE_CHANGED, onChange)
    return () => window.removeEventListener(WORKSPACE_CHANGED, onChange)
  }, [])
  useEffect(() => {
    let stopped = false
    let timer: ReturnType<typeof setTimeout> | undefined
    const load = async () => {
      try {
        const next = await api<Workspace>('workspace')
        if (stopped) return
        setWs(next); setError('')
        timer = setTimeout(load, 8000)
      } catch (e) {
        if (stopped) return
        setError((e as Error).message); timer = setTimeout(load, 5000)
      }
    }
    void load()
    return () => { stopped = true; if (timer) clearTimeout(timer) }
  }, [tick])
  return { ws, error, reload: () => setTick(n => n + 1) }
}

const SIZE_LABEL: Record<string, string> = {
  poster: '3:4 竖版', banner: '600 × 70 cm', backdrop: '6 × 3 m', flag: '90 × 60 cm', badge: '80 × 120 mm', certificate: 'A4 横版',
  handbook: 'A5 封面', itinerary: 'A4 竖版', sign: '手举牌', rollup: '80 × 200 cm', social: '朋友圈 3:4', wristband: '202 × 25 mm',
}

export function materialRows(ws: Workspace) {
  return ws.materials.map(m => ({
    id: `${m.materialId}-${m.quantity}`,
    materialId: m.materialId,
    name: ws.materialNames[m.materialId] ?? m.name ?? m.materialId,
    size: SIZE_LABEL[m.materialId] ?? '',
    quantity: m.quantity,
  }))
}

// ---- icons ---------------------------------------------------------------------------

const p = { fill: 'none', stroke: 'currentColor', strokeWidth: 1.7, strokeLinecap: 'round' as const, strokeLinejoin: 'round' as const }
export const Icon: Record<string, ReactNode> = {
  home: <svg viewBox="0 0 24 24" {...p}><path d="M4 11 12 4l8 7v8a1 1 0 0 1-1 1h-4v-6H9v6H5a1 1 0 0 1-1-1z" /></svg>,
  expert: <svg viewBox="0 0 24 24" {...p}><path d="M2 8l10-5 10 5-10 5zM6 10v6q6 5 12 0v-6M22 8v7" /></svg>,
  agent: <svg viewBox="0 0 24 24" {...p}><rect x="5" y="7" width="14" height="11" rx="3" /><path d="M12 7V4M9 12h.01M15 12h.01M9.5 15h5" /></svg>,
  folder: <svg viewBox="0 0 24 24" {...p}><path d="M4 7h6l2 2h8v9a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1z" /></svg>,
  template: <svg viewBox="0 0 24 24" {...p}><rect x="4" y="4" width="16" height="16" rx="2" /><path d="M4 10h16M10 10v10" /></svg>,
  assets: <svg viewBox="0 0 24 24" {...p}><path d="M4 8 12 4l8 4-8 4zM4 8v8l8 4 8-4V8" /></svg>,
  team: <svg viewBox="0 0 24 24" {...p}><circle cx="9" cy="9" r="3" /><path d="M3 19a6 6 0 0 1 12 0M16 6a3 3 0 0 1 0 6M18 19a5 5 0 0 0-3-4.6" /></svg>,
  radar: <svg viewBox="0 0 24 24" {...p}><circle cx="12" cy="12" r="8" /><circle cx="12" cy="12" r="4.5" /><circle cx="12" cy="12" r="1" fill="currentColor" /><path d="M12 12l5.5-5.5" /></svg>,
  design: <svg viewBox="0 0 24 24" aria-hidden="true" {...p}><path d="M12 4H5a2 2 0 0 0-2 2v12a2 2 0 0 0 2 2h13a2 2 0 0 0 2-2v-6" /><path d="m10 14 1-4 7-7a1.5 1.5 0 0 1 2 0l1 1a1.5 1.5 0 0 1 0 2l-7 7zM16 5l3 3" /></svg>,
  deck: <svg viewBox="0 0 24 24" {...p}><path d="M8 4.5h11.5a1.5 1.5 0 0 1 1.5 1.5v10.5" /><rect x="3" y="7" width="15" height="11" rx="1.8" /><path d="M6 10.5h6M6 13.5h9" /></svg>,
  org: <svg viewBox="0 0 24 24" {...p}><rect x="4" y="4" width="16" height="16" rx="2" /><path d="M8 8h2M14 8h2M8 12h2M14 12h2M10 20v-4h4v4" /></svg>,
  back: <svg viewBox="0 0 24 24" width="18" height="18" {...p}><path d="M15 6l-6 6 6 6" /></svg>,
  share: <svg viewBox="0 0 24 24" width="15" height="15" {...p}><circle cx="17" cy="6" r="2.5" /><circle cx="7" cy="12" r="2.5" /><circle cx="17" cy="18" r="2.5" /><path d="m9.2 10.8 5.6-3.4M9.2 13.2l5.6 3.4" /></svg>,
  users: <svg viewBox="0 0 24 24" width="15" height="15" {...p}><circle cx="9" cy="9" r="3" /><path d="M3 19a6 6 0 0 1 12 0M16 6a3 3 0 0 1 0 6" /></svg>,
  bell: <svg viewBox="0 0 24 24" width="18" height="18" {...p}><path d="M6 16V11a6 6 0 0 1 12 0v5l1.5 2h-15zM10 20a2 2 0 0 0 4 0" /></svg>,
  layers: <svg viewBox="0 0 24 24" width="24" height="24" {...p}><path d="M12 3 3 8l9 5 9-5zM3 13l9 5 9-5M3 18l9 5 9-5" /></svg>,
  expand: <svg viewBox="0 0 24 24" width="15" height="15" {...p}><path d="M4 9V4h5M20 9V4h-5M4 15v5h5M20 15v5h-5" /></svg>,
  download: <svg viewBox="0 0 24 24" width="15" height="15" {...p}><path d="M12 4v11m0 0-4-4m4 4 4-4M5 20h14" /></svg>,
  more: <svg viewBox="0 0 24 24" width="16" height="16" fill="currentColor"><circle cx="5" cy="12" r="1.6" /><circle cx="12" cy="12" r="1.6" /><circle cx="19" cy="12" r="1.6" /></svg>,
  plus: <svg viewBox="0 0 24 24" {...p}><circle cx="12" cy="12" r="8" /><path d="M12 8v8M8 12h8" /></svg>,
  palette: <svg viewBox="0 0 24 24" width="15" height="15" {...p}><path d="M12 4a8 8 0 1 0 0 16c1 0 1.5-.8 1.2-1.6-.4-1 .3-2.4 1.6-2.4H17a3 3 0 0 0 3-3c0-5-3.6-9-8-9z" /></svg>,
  sparkle: <svg viewBox="0 0 24 24" width="15" height="15" {...p}><path d="M12 3v4M12 17v4M3 12h4M17 12h4M6 6l2.5 2.5M15.5 15.5 18 18M6 18l2.5-2.5M15.5 8.5 18 6" /></svg>,
  history: <svg viewBox="0 0 24 24" width="17" height="17" {...p}><path d="M3.5 12a8.5 8.5 0 1 0 2.6-6.1L3.5 8.5" /><path d="M3.5 3.5v5h5M12 7.5V12l3 2" /></svg>,
  chevron: <svg viewBox="0 0 24 24" width="13" height="13" {...p}><path d="m6 9 6 6 6-6" /></svg>,
  newChat: <svg viewBox="0 0 24 24" width="16" height="16" {...p}><path d="M4 6a2 2 0 0 1 2-2h12a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H9l-5 4z" /><path d="M12 8v6M9 11h6" /></svg>,
}

export function Mountain({ size = 40 }: { size?: number }) {
  return <svg width={size} height={size} viewBox="0 0 48 48" aria-hidden>
    <path d="M4 40 18 16l7 11 5-7 14 20z" fill="#93AACB" /><path d="M18 16l4 6.5-4-2-3 3z" fill="#EEF3FA" />
    <path d="M30 20l3.5 5-3.5-1.5-2 2z" fill="#EEF3FA" /><circle cx="37" cy="11" r="4" fill="#B7C9E2" /><path d="M4 40h40" stroke="#1d1d1f" strokeWidth="2.5" />
  </svg>
}

// ---- left sidebar ---------------------------------------------------------------------

export { NAV, navActive, navTarget } from './nav.ts'
import { NAV, navActive, navTarget } from './nav.ts'

export interface SidebarProps {
  collapsed: boolean
  drawer?: boolean
  width?: number
  toggleSidebar: () => void
  usePanelInfo: <T>(select: (info: { activePanelId: string | null }) => T) => T
  select: (panelId: string | null) => void
  openSettings: () => void
}

export function StudySidebar({ collapsed, drawer, width, toggleSidebar, usePanelInfo, select, openSettings }: SidebarProps) {
  const active = usePanelInfo(info => info.activePanelId)
  const [showDesk, setShowDesk] = useState(false)
  useEffect(() => {
    const ctrl = new AbortController()
    void deskVisible(ctrl.signal).then(visible => { if (!ctrl.signal.aborted) setShowDesk(visible) })
    return () => ctrl.abort()
  }, [])
  const [plugins, setPlugins] = useState<{ name: string; version: string }[] | null>(null)
  const list = useRef<HTMLElement | null>(null)
  useEffect(() => {
    let disposed = false
    api<{ plugins: { name: string; version: string }[]; harness: string }>('plugins').then(data => {
      if (!disposed) setPlugins(data.plugins)
    }, () => {
      if (!disposed) setPlugins([])
    })
    return () => { disposed = true }
  }, [])
  useEffect(() => {
    (list.current?.querySelector('[aria-current="page"]'))?.scrollIntoView({ block: 'nearest', inline: 'nearest' })
  }, [active, collapsed, plugins])
  if (collapsed && (drawer || width === 0)) return null
  const toggleLabel = drawer ? '关闭导航' : collapsed ? '展开导航' : '收起导航'
  const headings: Record<string, string> = {
    'study-dashboard': '工作区',
    'study-projects': '项目与资源',
    'study-team': '组织与协作',
  }
  const visible = NAV.filter(item => (item.id !== 'study-material-studio' || showDesk) &&
    (!('requires' in item) || plugins?.some(pl => pl.name === item.requires)))
  if (inkEnabled) {
    const expert = visible.findIndex(item => item.id === 'study-experts')
    if (expert >= 0) {
      const [item] = visible.splice(expert, 1)
      visible.splice(visible.findIndex(entry => entry.id === null) + 1, 0, item!)
    }
  }
  return <aside className="st-side" data-study-shell="" data-rail={collapsed || undefined} aria-label="研学实践宝导航" onKeyDown={event => {
    if (drawer && event.key === 'Escape' && !event.defaultPrevented) {
      event.preventDefault()
      event.stopPropagation()
      toggleSidebar()
    }
  }}>
    <div className="st-brand">
      <span className="st-brand-mark" aria-hidden>{inkEnabled?<em className="inkStamp">研</em>:<img src={BRAND_MARK} alt="" />}</span>
      <div className="st-brand-text">{inkEnabled ? <span className="st-brand-word">研学实践宝</span> : <img className="st-brand-word" src={BRAND_WORDMARK} alt="研学实践宝" />}{!inkEnabled&&<small>AI 研学设计与运营平台</small>}</div>
      <button className="st-side-toggle" type="button" title={toggleLabel} aria-label={toggleLabel} aria-expanded={!collapsed} data-sidebar-toggle="" data-modal-autofocus={drawer || undefined} onClick={toggleSidebar}>
        <svg viewBox="0 0 24 24" aria-hidden="true" {...p}>{drawer
          ? <path d="m6 6 12 12M6 18 18 6" />
          : <><rect x="3" y="4" width="18" height="16" rx="3" /><path d="M9 4v16" /><path d={collapsed ? 'm13 9 3 3-3 3' : 'm16 9-3 3 3 3'} /></>}</svg>
      </button>
    </div>
    <nav className="st-side-list" aria-label="功能导航" ref={list}>
      {visible.map(item => {
        const heading = item.id && headings[item.id]
        return <div key={item.label} className="st-side-entry">
          {heading && <div className="st-side-heading">{heading}</div>}
          <button type="button" className="st-nav" aria-label={item.label} title={collapsed ? item.label : undefined} aria-current={navActive(item, active, plugins) ? 'page' : undefined} onClick={() => select(navTarget(item, plugins))}>
            {Icon[item.icon]}<span>{collapsed && 'short' in item ? item.short : inkEnabled && item.id===null?'研学 Agent 工作台':item.label}</span>
          </button>
        </div>
      })}
    </nav>
    <div className="st-side-footer">
      <button type="button" className="st-nav st-settings" aria-label="设置" aria-current={active === 'study-settings' ? 'page' : undefined} onClick={openSettings} title={collapsed ? '设置' : '账号、积分与使用偏好（模型由机构统一配置，老师不能自己改）'}>
        <svg viewBox="0 0 24 24" aria-hidden="true" {...p}><path d="M10 3h4l.6 2.4 1.9 1.1 2.4-.7 2 3.5-1.8 1.7v2l1.8 1.7-2 3.5-2.4-.7-1.9 1.1L14 21h-4l-.6-2.4-1.9-1.1-2.4.7-2-3.5L4.9 13v-2L3.1 9.3l2-3.5 2.4.7 1.9-1.1Z" /><circle cx="12" cy="12" r="3.1" /></svg>
        <span>设置</span>
      </button>
    </div>
  </aside>
}

// ---- top bar (conversation.session.header) -------------------------------------

/** 新建对话：走宿主原生 startSession，不复制会话逻辑。 */
function NewChatButton({ onCreate }: { onCreate: () => void }) {
  return <button type="button" className="st-newchat-btn" aria-label="新建对话" title="新建对话" onClick={onCreate}>
    {Icon.newChat}<span>新建对话</span>
  </button>
}

// ---- recent conversations popover (moved out of the sidebar) ---------------------------

interface SessionMeta { title?: string; updatedAt: number; blank: boolean; running: boolean; parentSessionId?: string }
type SessionList = { ids: string[]; byId: Record<string, SessionMeta> }
type SessionListHook = <T>(select: (list: SessionList) => T) => T

function relativeTime(at: number): string {
  const diff = Math.max(0, Date.now() - at)
  if (diff < 60_000) return '刚刚'
  if (diff < 3_600_000) return `${Math.floor(diff / 60_000)} 分钟前`
  if (diff < 86_400_000) return `${Math.floor(diff / 3_600_000)} 小时前`
  if (diff < 7 * 86_400_000) return `${Math.floor(diff / 86_400_000)} 天前`
  const date = new Date(at)
  return `${date.getMonth() + 1}月${date.getDate()}日`
}

export function RecentSessionsMenu({ useSessionList, onOpen, currentId }: {
  useSessionList: SessionListHook
  onOpen: (sessionId: string) => void
  currentId?: string
}) {
  const [open, setOpen] = useState(false)
  const [anchor, setAnchor] = useState<{ top: number; right: number } | null>(null)
  const wrapRef = useRef<HTMLDivElement>(null)
  const btnRef = useRef<HTMLButtonElement>(null)
  const popRef = useRef<HTMLDivElement>(null)
  const recent = useSessionList(list => list)
  const rows = recent.ids
    .map(id => ({ id, ...recent.byId[id]! }))
    .filter(r => r && !r.parentSessionId && (!r.blank || r.id === currentId))
    .sort((a, b) => {
      const aTop = a.blank && a.id === currentId ? 1 : 0
      const bTop = b.blank && b.id === currentId ? 1 : 0
      return bTop - aTop || b.updatedAt - a.updatedAt
    })

  const place = () => {
    const rect = btnRef.current?.getBoundingClientRect()
    if (rect) setAnchor({ top: rect.bottom + 8, right: Math.max(12,Math.min(document.documentElement.clientWidth - rect.right,document.documentElement.clientWidth-364)) })
  }
  const toggle = () => {
    setOpen(value => {
      if (!value) place()
      return !value
    })
  }

  useEffect(() => {
    if (!open) return
    const onPointerDown = (event: PointerEvent) => {
      const target = event.target as Node
      if (!wrapRef.current?.contains(target) && !popRef.current?.contains(target)) setOpen(false)
    }
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setOpen(false)
    }
    document.addEventListener('pointerdown', onPointerDown)
    document.addEventListener('keydown', onKeyDown)
    window.addEventListener('resize', place)
    return () => {
      document.removeEventListener('pointerdown', onPointerDown)
      document.removeEventListener('keydown', onKeyDown)
      window.removeEventListener('resize', place)
    }
  }, [open])

  return <div className="st-recent-wrap" ref={wrapRef}>
    <button ref={btnRef} type="button" className="st-recent-btn" aria-label="最近对话" title="最近对话" aria-haspopup="dialog" aria-expanded={open} onClick={toggle}>
      {Icon.history}<span className="st-recent-label">最近对话</span>{rows.length > 0 && <b className="st-recent-count">{rows.length}</b>}<span className="st-chev">{Icon.chevron}</span>
    </button>
    {open && anchor && createPortal(<div ref={popRef} data-study-shell="" className="st-recent-pop" role="dialog" aria-label="最近对话" style={{ top: anchor.top, right: anchor.right }}>
      <div className="st-recent-pop-head"><b>最近对话</b><span>{rows.length ? `${rows.length} 个会话` : '暂无会话'}</span></div>
      <div className="st-recent-pop-list">
        {rows.map(row => <button key={row.id} type="button" className={`st-recent-item${row.id === currentId ? ' on' : ''}`} onClick={() => { setOpen(false); onOpen(row.id) }}>
          <span className="st-recent-item-main"><i className={`st-recent-dot${row.running ? ' run' : ''}`} aria-hidden /> <b>{row.title || '未命名对话'}</b></span>
          <small>{row.blank && row.id === currentId ? '未发送草稿' : `${row.running ? '生成中 · ' : ''}${relativeTime(row.updatedAt)}`}</small>
        </button>)}
        {!rows.length && <div className="st-recent-pop-empty">
          {Icon.agent}
          <b>还没有最近对话</b>
          <span>在下方输入框开始第一个研学项目，会话会出现在这里。</span>
        </div>}
      </div>
    </div>, document.body)}
  </div>
}

// ---- project switcher (top bar title) --------------------------------------------------

export interface ProjectRow { projectId: string; name: string; school?: string | null; activityDate?: string | null; status?: string }
/** 进入一个项目：sessionId 为该项目已有的对话；没有时新建对话并预填续做指令。 */
export type OpenProject = (projectId: string, name: string, sessionId?: string) => void | Promise<void>
type CurrentDeleted = (read: ReadFallback) => Promise<void>

/** 项目列表 + 每个项目仍然存在的关联对话（最近的在前）。 */
export function useProjectIndex(useSessionList: SessionListHook, enabled: boolean) {
  const [projects, setProjects] = useState<ProjectRow[] | null>(null)
  const [links, setLinks] = useState<Record<string, string[]>>({})
  const [error, setError] = useState('')
  const existing = useSessionList(list => list)
  const [version, setVersion] = useState(0)
  const reload = () => setVersion(n => n + 1)
  useEffect(() => {
    if (!enabled) return
    window.addEventListener(PROJECTS_CHANGED, reload)
    return () => window.removeEventListener(PROJECTS_CHANGED, reload)
  }, [enabled])
  useEffect(() => {
    if (!enabled) return
    let stopped = false
    setError('')
    setProjects(null)
    Promise.all([projectApi.list(), api<{ links: Record<string, string[]> }>('project-sessions')]).then(
      ([p, l]) => { if (!stopped) { setProjects(p.projects); setLinks(l.links); setError('') } },
      e => { if (!stopped) setError((e as Error).message) },
    )
    return () => { stopped = true }
  }, [enabled, version])
  const sessionsOf = (projectId: string) => projectConversations(links[projectId], existing.byId)
  return { projects, error, sessionsOf, reload }
}

function ProjectSwitcher({ currentId, name, useSessionList, onPick, onManage, onCurrentDeleted }: {
  currentId: string | null
  name: string
  useSessionList: SessionListHook
  onPick: OpenProject
  onManage: () => void
  onCurrentDeleted: CurrentDeleted
}) {
  const [open, setOpen] = useState(false)
  const [action, setAction] = useState<'create' | ProjectRow | null>(null)
  const [busy, setBusy] = useState(false)
  const [anchor, setAnchor] = useState<{ top: number; left: string } | null>(null)
  const btnRef = useRef<HTMLButtonElement>(null)
  const popRef = useRef<HTMLDivElement>(null)
  const { projects, error, sessionsOf, reload } = useProjectIndex(useSessionList, open)
  const active = useRef(currentId)
  active.current = currentId
  const names = new Map<string, number>()
  for (const p of projects ?? []) names.set(p.name, (names.get(p.name) ?? 0) + 1)
  const place = () => {
    const rect = btnRef.current?.getBoundingClientRect()
    if (!rect) return
    // CSS 在视口变化的同一帧约束左右边距，避免等待 resize 时菜单短暂移出屏幕。
    setAnchor({ top: Math.max(12, Math.min(rect.bottom + 8, window.innerHeight - 192)),
      left: `clamp(12px, ${rect.left}px, 100vw - var(--project-menu-width) - 12px)` })
  }
  const close = () => { setOpen(false); btnRef.current?.focus({ preventScroll: true }) }
  useEffect(() => {
    if (!open) return
    const onDown = (e: PointerEvent) => { const t = e.target as Node; if (!btnRef.current?.contains(t) && !popRef.current?.contains(t)) setOpen(false) }
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') close() }
    document.addEventListener('pointerdown', onDown); document.addEventListener('keydown', onKey)
    window.addEventListener('resize', place)
    popRef.current?.querySelector<HTMLButtonElement>('.st-proj-create')?.focus({ preventScroll: true })
    return () => {
      document.removeEventListener('pointerdown', onDown); document.removeEventListener('keydown', onKey)
      window.removeEventListener('resize', place)
    }
  }, [open])
  const begin = (next: 'create' | ProjectRow) => { setOpen(false); setAction(next) }
  useEffect(()=>{
    const onRequest=(event:Event)=>{
      if(!btnRef.current?.isConnected||!btnRef.current.getClientRects().length)return
      const mode=(event as CustomEvent).detail
      if(mode==='create')begin('create')
      else {place();setOpen(true)}
    }
    window.addEventListener('study:choose-project',onRequest)
    return ()=>window.removeEventListener('study:choose-project',onRequest)
  },[])
  const cancel = () => { setAction(null); place(); setOpen(true) }
  const enter = async (p: ProjectRow, created = false) => {
    setBusy(true)
    setAction(null)
    close()
    try {
      await onPick(p.projectId, p.name, created ? undefined : sessionsOf(p.projectId)[0])
    } catch (err) {
      const reason = err instanceof Error ? err.message : '请稍后重试。'
      toast(created ? `项目已创建，未能打开。${reason}` : reason, { tone: 'error' })
    } finally { setBusy(false) }
  }
  const deleted = async (target: ProjectRow) => {
    setAction(null)
    toast(`已删除「${target.name}」`)
    if (target.projectId !== active.current) { place(); setOpen(true); return }
    setBusy(true)
    try {
      await onCurrentDeleted(async () => {
        const ws = await api<Workspace>('workspace')
        if (!ws.projectId) return { project: null }
        return { project: { projectId: ws.projectId, name: String(ws.facts?.name ?? '') }, sessionId: sessionsOf(ws.projectId)[0] }
      })
    } catch {
      toast('项目已删除，请从项目列表重新进入工作台。', { tone: 'error' })
    } finally { setBusy(false) }
  }
  return <>
    <button ref={btnRef} type="button" className="st-projswitch" aria-haspopup="dialog" aria-expanded={open} disabled={busy}
      title="切换研学项目" onClick={() => { place(); setOpen(v => !v) }}>
      {inkEnabled&&<FolderOpen size={16} aria-hidden/>}<span className="st-title">{inkEnabled?"切换项目":name}</span><span className="st-chev">{Icon.chevron}</span>
    </button>
    {open && anchor && createPortal(<div ref={popRef} data-study-shell="" className="st-recent-pop st-proj-pop" role="dialog" aria-label="切换研学项目"
      style={{ ...anchor, maxHeight: `calc(100dvh - ${anchor.top + 12}px)` }}>
      <div className="st-recent-pop-head">
        <b>切换项目</b><span>{projects ? `${projects.length} 个项目` : error ? '读取失败' : '读取中…'}</span>
        <button type="button" className="st-proj-create" onClick={() => begin('create')}><Plus size={16} aria-hidden />新建项目</button>
      </div>
      <div className="st-recent-pop-list">
        {error && <div className="st-recent-pop-empty" role="alert"><span>{error}</span><button type="button" onClick={reload}>重试</button></div>}
        {projects?.map(p => {
          const sessions = sessionsOf(p.projectId)
          const current = p.projectId === currentId
          const suffix = names.get(p.name)! > 1 ? ` · ${p.projectId.slice(-6)}` : ''
          return <div key={p.projectId} className={`st-proj-row${current ? ' on' : ''}`}>
            <button type="button" className="st-recent-item" aria-current={current ? 'true' : undefined} title={p.name + suffix} onClick={() => void enter(p)}>
              <span className="st-recent-item-main"><i className={`st-recent-dot${current ? ' run' : ''}`} aria-hidden /><b>{p.name}</b>{suffix && <span className="st-proj-suffix">{suffix}</span>}</span>
              <small>{[p.school, p.activityDate].filter(Boolean).join(' · ') || '未填学校和日期'}{' · '}{sessions.length ? `${sessions.length} 个对话` : '还没有对话，将新建'}</small>
            </button>
            <button type="button" className="st-proj-delete" title="删除项目" aria-label={`删除项目 ${p.name}${suffix}`} onClick={() => begin(p)}><Trash2 size={16} aria-hidden /></button>
          </div>
        })}
        {projects?.length === 0 && <div className="st-recent-pop-empty"><b>还没有项目</b><span>点右上角的「新建项目」开始策划。</span></div>}
      </div>
      <button type="button" className="st-proj-pop-foot" onClick={() => { setOpen(false); onManage() }}>查看全部项目 ›</button>
    </div>, document.body)}
    {action === 'create' && <CreateProjectModal onClose={cancel} onCreated={p => void enter(p, true)} />}
    {action && action !== 'create' && <DeleteProjectModal project={action} onClose={cancel} onDeleted={() => void deleted(action)} />}
    <ToastHost />
  </>
}

export interface TopBarProps {
  select: (panelId: string | null) => void
  back: () => void
  openWorkspace: (sessionId?: string, automatic?: boolean) => void
  showConversation?: () => void
  useSessionList: SessionListHook
  openSession: (sessionId: string) => void
  newSession: () => void
  /** 会话作用域插槽注入的标准属性：当前会话 id。 */
  sessionId?: string
  openProject: OpenProject
  onCurrentDeleted: CurrentDeleted
  /** 当前对话变化时调用：让「当前项目」跟随对话所属的项目。 */
  syncSession: (sessionId: string) => void
}

export function StudyTopBar({ select, back, openWorkspace, showConversation, useSessionList, openSession, newSession, sessionId, openProject, onCurrentDeleted, syncSession }: TopBarProps) {
  const { ws } = useWorkspace()
  // 记住当前会话：模板中心「回到对话」要把提示词写回这里。
  useEffect(() => { rememberStudySession(sessionId) }, [sessionId])
  useEffect(() => { if (sessionId) syncSession(sessionId) }, [sessionId, syncSession])
  useEffect(() => { try { openWorkspace(sessionId, true) } catch (e) { console.warn('study: open workspace failed', e) } }, [openWorkspace, sessionId])
  useEffect(() => {
    if (!inkEnabled || !showConversation) return
    const query = window.matchMedia('(max-width: 760px)')
    const onChange = () => { if (query.matches) showConversation() }
    query.addEventListener('change',onChange)
    return () => query.removeEventListener('change',onChange)
  },[showConversation])
  const name = String(ws?.facts?.name ?? '新的研学项目')
  const status = !ws?.projectId ? '待开始' : '已立项'
  const projectPicker = <ProjectSwitcher currentId={ws?.projectId ?? null} name={name} useSessionList={useSessionList} onPick={openProject} onCurrentDeleted={onCurrentDeleted} onManage={() => select('study-projects')} />
  const link = inkEnabled && sessionId && ws?.projectId
    ? <ConversationLink key={JSON.stringify([sessionId,ws.projectId])} id={sessionId} project={ws.projectId}/>
    : inkEnabled&&!ws?.projectId ? <button type="button" className="inkLink" onClick={()=>select('study-projects')}>选择或新建项目</button>
    : <span className={`st-chip${status === '已立项' ? ' done' : ''}`}>{status}</span>
  const team = ws?.teamEnabled && ws.projectId && sessionId &&
    <TeamButton key={ws.projectId+sessionId} facts={[ws.facts?.school,ws.facts?.activityDate,ws.facts?.headcount && ws.facts.headcount+' 人'].filter(Boolean).join(' · ')} project={ws.projectId} session={sessionId} name={name}/>
  const backButton = <button type="button" className="st-iconbtn" aria-label="返回工作看板" title="返回工作看板" onClick={back}>{Icon.back}</button>
  const chats = <>
    <NewChatButton onCreate={newSession} />
    <RecentSessionsMenu useSessionList={useSessionList} currentId={sessionId} onOpen={id => { select(null); openSession(id) }} />
  </>
  if (inkEnabled) return <div data-study-shell="" className="inkDialogue" style={{width:'100%'}}>
    <div className="inkProjectName">
      {backButton}<span className="inkSubject" title={name}>{name}</span>{link}
      <div className="inkBalance" aria-hidden="true"><CreditsPill /></div>
      <AvatarMenu />
    </div>
    <div className="inkConversationBar" role="group" aria-label="专家对话操作">
      <strong className="inkTalk">专家对话</strong>
      {projectPicker}
      <span className="inkChatTools">{chats}</span>
      <ConversationTools workspace={()=>openWorkspace()}>{team}</ConversationTools>
    </div>
  </div>
  return <div data-study-shell="" style={{width:'100%'}}>
    <div className="st-top">
      {backButton}<span className="st-proj" aria-hidden>{Icon.folder}</span>
      {projectPicker}{link}
      <span style={{flex:1}}/>
      <button type="button" className="st-btn" aria-label="展开右侧工作区" title="展开右侧工作区" onClick={()=>openWorkspace()}>{Icon.folder}<span className="st-lbl">项目数据</span></button>
      <CreditsPill /><AvatarMenu />
    </div>
    <div className="st-tabbar st-tabbar--dense"><div className="st-tab-actions">{team}{chats}</div></div>
  </div>
}

// Keep the collaboration dialog mounted when the popover closes. The image plugin
// owns the tab's toggle state and may be absent on some hosts.
function ConversationTools({workspace,children}:{workspace:()=>void;children:ReactNode}) {
  const root = useRef<HTMLDivElement>(null)
  const trigger = useRef<HTMLButtonElement>(null)
  const [open,setOpen] = useState(false)
  const [imageLabel,setImageLabel] = useState('')
  const imageButton = () => {
    const selector='[data-composer-card] button.dsh-image-quick-button'
    const local=root.current?.closest('[data-phase]')?.querySelector<HTMLButtonElement>(selector)
    return local ?? Array.from(document.querySelectorAll<HTMLButtonElement>(selector))
      .find(el=>el.closest('[data-composer-card]')?.getClientRects().length)
  }
  useEffect(()=>{
    if (!open) return
    const outside=(e:Event)=>{if(!root.current?.contains(e.target as Node))setOpen(false)}
    const key=(e:KeyboardEvent)=>{
      if(e.key==='Escape'){setOpen(false);trigger.current?.focus()}
    }
    document.addEventListener('pointerdown',outside)
    document.addEventListener('focusin',outside)
    document.addEventListener('keydown',key)
    return ()=>{
      document.removeEventListener('pointerdown',outside)
      document.removeEventListener('focusin',outside)
      document.removeEventListener('keydown',key)
    }
  },[open])
  return <div className="inkMore" ref={root}>
    <button type="button" ref={trigger} title="更多对话操作" aria-label="更多对话操作" aria-expanded={open}
      onClick={()=>{
        const image=imageButton()
        setImageLabel(image?.ariaLabel || image?.title || '')
        setOpen(!open)
      }}><Ellipsis size={19}/></button>
    <div className="inkMoreList" hidden={!open} onClick={e=>{
      if ((e.target as Element).closest('button')) {setOpen(false);trigger.current?.focus()}
    }}>
      {children}
      <button type="button" onClick={workspace}><PanelsTopLeft size={16}/>展开右侧工作区</button>
      {imageLabel&&<button type="button" onClick={()=>imageButton()?.click()}><Images size={16}/>{imageLabel}</button>}
    </div>
  </div>
}

/** 右上角头像菜单：只放有真实落点的功能——积分/账号安全/退出登录。
 *  空间管理、系统设置、帮助与反馈在宿主侧尚无真实页面，不做死按钮。 */
function AvatarMenu() {
  const [open, setOpen] = useState(false)
  const ref = useRef<HTMLSpanElement>(null)
  const credits = useCredits()
  useCreditsAutoRefresh()
  const summary = credits.bundle?.summary ?? null
  const accountUrl = credits.bundle?.links.accountUrl ?? null

  useEffect(() => {
    if (!open) return
    const onDown = (event: PointerEvent) => {
      if (!ref.current?.contains(event.target as Node)) setOpen(false)
    }
    const onKey = (event: KeyboardEvent) => { if (event.key === 'Escape') setOpen(false) }
    document.addEventListener('pointerdown', onDown)
    document.addEventListener('keydown', onKey)
    return () => {
      document.removeEventListener('pointerdown', onDown)
      document.removeEventListener('keydown', onKey)
    }
  }, [open])

  const openCredits = () => {
    setOpen(false)
    // 积分面板由 CreditsPill 持有：菜单点击转译为胶囊点击，单一数据源。
    const pill = ref.current?.closest('.inkDialogue')?.querySelector<HTMLButtonElement>('.stcr-pill')
      ?? document.querySelector<HTMLButtonElement>('.stcr-wrap--top .stcr-pill')
    setTimeout(() => pill?.click(), 30)
  }
  const openAccount = () => {
    setOpen(false)
    if (accountUrl) window.open(accountUrl, '_blank', 'noopener,noreferrer')
  }
  const logout = async () => {
    setOpen(false)
    // 动态 form 导航会被宿主 CSP 的 form-action 拦死（点了毫无反应的根因）；
    // fetch 走 connect-src（积分桥已实证同源可用）。桥在响应里吊销会话+清 cookie，
    // 之后 reload 撞代理未登录分流，自动 303 回主站登录页。
    try {
      await fetch('/__yx/logout', { method: 'POST', credentials: 'same-origin', redirect: 'manual' })
    } catch { /* 即使请求失败也 reload，代理分流会兜底 */ }
    window.location.reload()
  }

  return <span ref={ref} className={`st-avatar st-avatar--menu${open ? ' open' : ''}`}>
    <button type="button" className="st-avatar-btn" aria-haspopup="menu" aria-expanded={open} aria-label="账号菜单" onClick={() => setOpen(v => !v)}>
      <i>研</i><span className="st-lbl">研学运营部</span>
    </button>
    {open && <span className="st-avatar-pop" role="menu">
      <span className="st-avatar-head"><i>研</i><span><b>研学运营部</b><small>默认空间</small></span></span>
      <button type="button" role="menuitem" onClick={openCredits}>
        <span>{inkEnabled?'积分与充值':'我的积分'}</span>
        <em>{summary ? `${formatCredits(summary.availableCredits)} 积分` : '—'}</em>
      </button>
      {accountUrl && <button type="button" role="menuitem" onClick={openAccount}><span>账号与安全</span></button>}
      <span className="st-avatar-sep" aria-hidden />
      <button type="button" role="menuitem" className="danger" onClick={logout}><span>退出登录</span></button>
    </span>}
  </span>
}

// ---- right data workspace (rightbar) ----------------------------------------------------

const STEPS = ['整理方案', '确认物料', '生成图像', '校对交付']

function stepIndex(ws: Workspace): number {
  if (!ws.projectId) return 0
  if (!ws.materials.length) return 1
  return 2
}

export function Steps({ ws }: { ws: Workspace }) {
  const at = stepIndex(ws)
  return <div className="st-steps" aria-label="项目进度">
    {STEPS.map((label, i) => <>
      {i > 0 && <span className="st-sep" key={`sep-${i}`} />}
      <span key={label} className={`st-step${i < at ? ' done' : i === at ? ' active' : ''}`} aria-current={i === at ? 'step' : undefined}><b>{i < at ? '✓' : i + 1}</b>{label}</span>
    </>)}
  </div>
}

export function StudyWorkspace({ canShow, select }: { canShow: boolean; select?: (id: string | null) => void }) {
  const { ws, error, reload } = useWorkspace()
  if (!canShow) return null
  if (!ws) return <div className="st-work" data-study-shell="">{error ? <div className="st-card st-empty"><h4>暂时连不上研学服务</h4><span>{error}</span><button type="button" className="st-btn" onClick={reload}>重试</button></div> : <div className="st-empty">读取项目中…</div>}</div>
  if (!ws.projectId) return <div className="st-work" data-study-shell="">
    <Steps ws={ws} />
    <div className="st-card st-empty">
      <h4>还没有进行中的研学项目</h4>
      <span>在左侧对话里把策划方案发给研学 Agent。它会整理项目、确认物料，再用图像生成插件出图。</span>
      <button type="button" className="st-btn primary" onClick={() => select?.(null)}>回到对话开始</button>
    </div>
  </div>
  const rows = materialRows(ws)
  const facts = ws.facts ?? {}
  return <div className="st-work" data-study-shell="">
    <Steps ws={ws} />
    <div className="st-card" style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
      <div className="st-head">
        <span className="ic">{Icon.layers}</span>
        <div style={{ flex: 1 }}><h3>项目物料清单（{rows.length} 项）</h3><p>物料由 Agent 在对话中按清单生成，本面板只展示已确认的数据</p></div>
        <button type="button" className="st-btn" onClick={reload}>刷新</button>
      </div>
      <div className="st-kv">
        <span>{Icon.folder}项目</span><span>{String(facts.name ?? '—')}</span>
        <span>{Icon.users}参与对象</span><span>{String(facts.audience ?? '—')}</span>
        <span>{Icon.sparkle}主题</span><span>{String(facts.theme ?? '—')}</span>
        <span>{Icon.palette}人数</span><span>{facts.headcount != null ? `${facts.headcount} 人` : '—'}</span>
        <span>{Icon.palette}地点</span><span>{String(facts.location ?? '—')}</span>
      </div>
      {rows.length ? <div className="st-grid">{rows.map(row => <div className="st-tile" key={row.id}>
        <div className="img"><span>待生成</span></div>
        <div className="meta"><b>{row.name}</b><small>{row.quantity} 份 · {row.size || '—'}</small></div>
      </div>)}</div> : <div className="st-empty" style={{ padding: 20 }}>物料清单尚未确认</div>}
    </div>
    <div className="st-card" style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
      <h4 style={{ margin: 0 }}>怎么生成这些物料？</h4>
      <p style={{ margin: 0, fontSize: 15, lineHeight: 1.7, color: '#6e6e73' }}>
        回到对话说「按物料清单开始生成」。Agent 会先用模板中心展开提示词，再调用图像生成插件逐项出图。
        中文校名和日期生成后请校对；印刷前按物料实际比例裁切并保留出血。
      </p>
      <div><button type="button" className="st-btn primary" onClick={() => select?.(null)}>回到对话，让 Agent 生成</button></div>
    </div>
  </div>
}

// ---- pages behind tabs and nav ----------------------------------------------------------

const pageStyle = { height: '100%', overflowY: 'auto' as const, background: '#f2f3f6' }

export function ComingSoon({ title, select }: { title: string; select: (id: string | null) => void }) {
  return <div data-study-shell="" style={{ ...pageStyle, display: 'grid', placeItems: 'center' }}>
    <div className="st-card st-empty" style={{ maxWidth: 420 }}><h4>{title} · 即将上线</h4><span>这个模块正在以插件形式接入，先回到研学 Agent 继续工作吧。</span>
      <button type="button" className="st-btn primary" onClick={() => select(null)}>回到研学 Agent</button></div>
  </div>
}
