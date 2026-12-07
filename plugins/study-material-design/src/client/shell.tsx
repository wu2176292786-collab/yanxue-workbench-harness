/** 研学外壳：左栏、顶栏 + 页签、右侧项目数据工作区。数据全部来自 /study/api。 */
import { BRAND_MARK, BRAND_WORDMARK } from './brand-assets.ts'
import { useEffect, useRef, useState, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { api } from './ui.tsx'
import { currentStudySession, rememberStudySession } from './session-focus.ts'
import { CreditsPill } from './credits/CreditsPill.tsx'
import { useCredits, useCreditsAutoRefresh } from './credits/store.ts'
import { formatCredits } from './credits/api.ts'
import { CreditsPricingCard } from './credits/PricingCard.tsx'

// 加载即自愈（见下方 SESSION_PANEL_* 注释）：旧版收起过会话面板的浏览器，
// 宿主 pinned 偏好停在 false，面板从此不会挂载。
try {
  if (window.localStorage.getItem('dsh.sessionPanel.pinned') === 'false') {
    window.localStorage.setItem('dsh.sessionPanel.pinned', 'true')
  }
  if (window.localStorage.getItem('study.sessionPanel.hidden') === '1') {
    document.documentElement.classList.add('st-session-panel-hidden')
  }
} catch { /* localStorage 不可用（隐私模式）时保持宿主默认 */ }

// ---- shared data ---------------------------------------------------------------------

export interface WorkspaceMaterial { materialId: string; quantity: number; name?: string; note?: string }
export interface Workspace {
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
  agent: <svg viewBox="0 0 24 24" {...p}><rect x="5" y="7" width="14" height="11" rx="3" /><path d="M12 7V4M9 12h.01M15 12h.01M9.5 15h5" /></svg>,
  folder: <svg viewBox="0 0 24 24" {...p}><path d="M4 7h6l2 2h8v9a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1z" /></svg>,
  template: <svg viewBox="0 0 24 24" {...p}><rect x="4" y="4" width="16" height="16" rx="2" /><path d="M4 10h16M10 10v10" /></svg>,
  assets: <svg viewBox="0 0 24 24" {...p}><path d="M4 8 12 4l8 4-8 4zM4 8v8l8 4 8-4V8" /></svg>,
  team: <svg viewBox="0 0 24 24" {...p}><circle cx="9" cy="9" r="3" /><path d="M3 19a6 6 0 0 1 12 0M16 6a3 3 0 0 1 0 6M18 19a5 5 0 0 0-3-4.6" /></svg>,
  radar: <svg viewBox="0 0 24 24" {...p}><circle cx="12" cy="12" r="8" /><circle cx="12" cy="12" r="4.5" /><circle cx="12" cy="12" r="1" fill="currentColor" /><path d="M12 12l5.5-5.5" /></svg>,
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

export const NAV = [
  { id: 'study-dashboard', label: '工作台', icon: 'home' },
  { id: null, label: '研学 Agent', icon: 'agent' },
  // 由 dsh-study-radar 插件提供页面；未安装该插件时不显示入口（不做死按钮）。
  { id: 'study-radar', label: '商机雷达', icon: 'radar', requires: 'dsh-study-radar' },
  { id: 'study-projects', label: '研学项目', icon: 'folder' },
  { id: 'study-templates', label: '模板中心', icon: 'template' },
  { id: 'study-assets', label: '素材中心', icon: 'assets' },
  { id: 'study-team', label: '团队协作', icon: 'team' },
  { id: 'study-org', label: '企业空间', icon: 'org' },
] as const

const PLUGIN_LABEL: Record<string, { label: string; icon: string; tint: string }> = {
  'dsh-study-material-design': { label: '研学设计插件', icon: '研', tint: 'linear-gradient(180deg, #f2f7fe, #dfeaf9)' },
  'dsh-study-agui-bridge': { label: '小程序连接插件', icon: '连', tint: 'linear-gradient(180deg, #fbfcfe, #eef2f8)' },
  'dsh-image-gen': { label: '图像生成插件', icon: '图', tint: 'linear-gradient(180deg, #fbfcfe, #eef2f8)' },
  'dsh-study-execution-canvas': { label: '执行画布插件', icon: '画', tint: 'linear-gradient(180deg, #fbfcfe, #eef2f8)' },
  'dsh-study-manual': { label: '使用手册插件', icon: '册', tint: 'linear-gradient(180deg, #fbfcfe, #eef2f8)' },
  '@deepseek-ai/dsh-web-app': { label: 'Harness Web 应用', icon: 'W', tint: 'linear-gradient(180deg, #fbfcfe, #eef2f8)' },
  '@deepseek-ai/dsh-base': { label: 'Harness 基础能力', icon: 'H', tint: 'linear-gradient(180deg, #fbfcfe, #eef2f8)' },
  'dsh-study-agent-guard': { label: '安全守护插件', icon: '护', tint: 'linear-gradient(180deg, #f3fbf5, #e2f3e7)' },
  'dsh-study-trip-workflow': { label: '研学流程插件', icon: '流', tint: 'linear-gradient(180deg, #fdf7ee, #f8ecd9)' },
  'yx-platform-config': { label: '平台配置插件', icon: '配', tint: 'linear-gradient(180deg, #fbfcfe, #eef2f8)' },
  'dsh-study-radar': { label: '商机雷达插件', icon: '雷', tint: 'linear-gradient(180deg, #f2f7fe, #dfeaf9)' },
}
const PLUGIN_DESC: Record<string, string> = {
  'dsh-study-material-design': '研学业务核心：项目、物料清单、模板与素材数据工具，以及研学设计助手的对话预设。',
  'dsh-study-agui-bridge': '连接微信小程序端，把研学项目与生成结果同步给小程序。',
  'dsh-image-gen': 'AI 图像生成能力，走 OpenAI 兼容接口，负责海报、条幅等物料的出图。',
  'dsh-study-execution-canvas': '执行画布：把 Agent 的工作步骤可视化成流程图，可查看每一步的状态。',
  'dsh-study-manual': '研学手册编写技能：按模板生成可打印的研学手册 PDF/DOCX。',
  '@deepseek-ai/dsh-web-app': 'Harness Web 应用本体：对话、会话管理、设置等宿主功能。',
  '@deepseek-ai/dsh-base': 'Harness 基础能力：模型接入、联网搜索、网页抓取、技能加载等。',
  'dsh-study-agent-guard': '安全护栏：防止 Agent 陷入循环跑飞，拦截异常的重复调用。',
  'dsh-study-trip-workflow': '研学物料流水线：海报、任务卡、研学手册的批量生成与进度跟踪。',
  'yx-platform-config': '平台级配置注入：实例的模型目录与运行参数，由平台自动管理。',
  'dsh-study-radar': '商机雷达：按地区和关键词定时监测招投标公告，筛选、去重后站内推送；监测在平台后台运行。',
}
const pg = { fill: 'none', stroke: 'currentColor', strokeWidth: 1.8, strokeLinecap: 'round' as const, strokeLinejoin: 'round' as const }
const FALLBACK_GLYPH = <svg viewBox="0 0 24 24" {...pg}><path d="M9 4h6v5h5v6h-5v5H9v-5H4V9h5z" /></svg>
const PLUGIN_GLYPH: Record<string, ReactNode> = {
  'dsh-study-material-design': <Mountain size={16} />,
  'dsh-study-agui-bridge': <svg viewBox="0 0 24 24" {...pg}><path d="M10 13a5 5 0 0 0 7 0l2-2a5 5 0 0 0-7-7l-1 1" /><path d="M14 11a5 5 0 0 0-7 0l-2 2a5 5 0 0 0 7 7l1-1" /></svg>,
  'dsh-image-gen': <svg viewBox="0 0 24 24" {...pg}><rect x="4" y="4" width="16" height="16" rx="3" /><circle cx="9" cy="9" r="1.6" /><path d="m5 18 5-5 4 3 3-2 3 4" /></svg>,
  'dsh-study-execution-canvas': <svg viewBox="0 0 24 24" {...pg}><rect x="3.5" y="4" width="6.5" height="6.5" rx="1.6" /><rect x="14" y="13.5" width="6.5" height="6.5" rx="1.6" /><path d="M10 7.2h4.2a3 3 0 0 1 3 3v3.3" /></svg>,
  'dsh-study-manual': <svg viewBox="0 0 24 24" {...pg}><path d="M5 4h9a3 3 0 0 1 3 3v13H8a3 3 0 0 1-3-3z" /><path d="M5 17a3 3 0 0 1 3-3h9M9 8h5" /></svg>,
  '@deepseek-ai/dsh-web-app': <svg viewBox="0 0 24 24" {...pg}><circle cx="12" cy="12" r="8" /><path d="M4 12h16M12 4a13 13 0 0 1 0 16M12 4a13 13 0 0 0 0 16" /></svg>,
  '@deepseek-ai/dsh-base': <svg viewBox="0 0 24 24" {...pg}><rect x="4" y="4" width="7" height="7" rx="2" /><rect x="13" y="4" width="7" height="7" rx="2" /><rect x="4" y="13" width="7" height="7" rx="2" /><rect x="13" y="13" width="7" height="7" rx="2" /></svg>,
  'dsh-study-agent-guard': <svg viewBox="0 0 24 24" {...pg}><path d="M12 3l7 3v5c0 4.5-3 8.5-7 10-4-1.5-7-5.5-7-10V6z" /><path d="m9.5 11.8 1.8 1.8 3.4-3.6" /></svg>,
  'dsh-study-trip-workflow': <svg viewBox="0 0 24 24" {...pg}><circle cx="5.5" cy="6" r="2" /><circle cx="18.5" cy="6" r="2" /><circle cx="12" cy="18" r="2" /><path d="M7.5 6h9M5.9 7.8 10.6 16M18.1 7.8 13.4 16" /></svg>,
  'yx-platform-config': <svg viewBox="0 0 24 24" {...pg}><circle cx="12" cy="12" r="3" /><path d="M12 4v2.2M12 17.8V20M4 12h2.2M17.8 12H20M6.3 6.3l1.6 1.6M16.1 16.1l1.6 1.6M17.7 6.3l-1.6 1.6M7.9 16.1l-1.6 1.6" /></svg>,
}

export interface SidebarProps {
  collapsed: boolean
  usePanelInfo: <T>(select: (info: { activePanelId: string | null }) => T) => T
  select: (panelId: string | null) => void
  openSession: (sessionId: string) => void
  openPlugins: () => void
  openSettings: () => void
}

export function StudySidebar({ collapsed, usePanelInfo, select, openSession, openPlugins, openSettings }: SidebarProps) {
  const active = usePanelInfo(info => info.activePanelId)
  const [plugins, setPlugins] = useState<{ name: string; version: string }[] | null>(null)
  const [pluginsOpen, setPluginsOpen] = useState(false)
  const [expandedPlugin, setExpandedPlugin] = useState<string | null>(null)
  const [, setRelease] = useState('')
  useEffect(() => { api<{ plugins: { name: string; version: string }[]; harness: string }>('plugins').then(r => { setPlugins(r.plugins); setRelease(r.harness) }, () => setPlugins([])) }, [])
  if (collapsed) return null
  return <aside className="st-side" data-study-shell="" aria-label="研学实践宝导航">
    <div className="st-brand"><span className="st-brand-mark" aria-hidden><img src={BRAND_MARK} alt="" /></span><div className="st-brand-text"><img className="st-brand-word" src={BRAND_WORDMARK} alt="研学实践宝" /><small>AI 研学设计与运营平台</small></div></div>
    {NAV.filter(item => !('requires' in item) || plugins?.some(pl => pl.name === item.requires)).map(item => <button key={item.label} type="button" className="st-nav" aria-current={active === item.id ? 'page' : undefined} onClick={() => select(item.id)}>
      {Icon[item.icon]}{item.label}
    </button>)}
    <button type="button" className="st-nav st-settings" onClick={openSettings} title="主题、语言等设置（模型由机构统一配置，老师不能自己改）">{Icon.org}<span>设置</span></button>
    <div className="st-plugsec">
      <div className="st-sec">插件（基于 Harness）</div>
      <button type="button" className="st-plugbar" aria-expanded={pluginsOpen} onClick={() => setPluginsOpen(o => !o)}
        title={plugins?.map(pl => pl.name).join('\n') ?? ''}>
        <span className="st-plugstack" aria-hidden>
          {(plugins ?? []).slice(0, 4).map(pl => {
            const meta = PLUGIN_LABEL[pl.name] ?? { label: pl.name.replace(/^dsh-|^yx-/, '').replace(/-/g, ' '), icon: '', tint: 'linear-gradient(180deg, #fbfcfe, #eef2f8)' }
            return <i key={pl.name} style={{ background: meta.tint }}>{PLUGIN_GLYPH[pl.name] ?? (meta.icon || FALLBACK_GLYPH)}</i>
          })}
        </span>
        <span className="st-plugbar-label">已安装插件<small>{plugins === null ? '读取中…' : `${plugins.length} 个 · 全部运行中`}</small></span>
        <span className="st-dot" aria-label="运行中" style={{ flex: 'none' }} />
        <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" style={{ transform: pluginsOpen ? 'rotate(180deg)' : 'none', transition: 'transform .2s', color: '#9aa0aa' }}><path d="m6 9 6 6 6-6" /></svg>
      </button>
      {pluginsOpen && plugins !== null && plugins.map(pl => {
        const meta = PLUGIN_LABEL[pl.name] ?? { label: pl.name.replace(/^dsh-|^yx-/, '').replace(/-/g, ' '), icon: '', tint: 'linear-gradient(180deg, #fbfcfe, #eef2f8)' }
        const expanded = expandedPlugin === pl.name
        return <div key={pl.name} className="st-plugwrap">
          <button type="button" className="st-plug" title={pl.name} aria-expanded={expanded}
            onClick={() => setExpandedPlugin(expanded ? null : pl.name)}>
            <i style={{ background: meta.tint }}>{PLUGIN_GLYPH[pl.name] ?? (meta.icon || FALLBACK_GLYPH)}</i><span>{meta.label}</span><em>v{pl.version}</em><span className="st-dot" aria-label="运行中" style={{ flex: 'none' }} />
          </button>
          {expanded && <div className="st-plugdetail">
            <p>{PLUGIN_DESC[pl.name] ?? '该插件没有填写简介。'}</p>
            <dl>
              <div><dt>包名</dt><dd>{pl.name}</dd></div>
              <div><dt>版本</dt><dd>v{pl.version}</dd></div>
              <div><dt>状态</dt><dd>运行中</dd></div>
            </dl>

          </div>}
        </div>
      })}

    </div>
  </aside>
}

// ---- top bar + tabs (conversation.session.header) -------------------------------------

export const TABS = [
  { id: null, label: '对话协同', short: '对话' },
  { id: 'study-plan', label: '任务计划', short: '计划' },
  { id: 'study-tools', label: '工具与资源', short: '工具' },
] as const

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
    if (rect) setAnchor({ top: rect.bottom + 8, right: document.documentElement.clientWidth - rect.right })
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
    {open && anchor && createPortal(<div ref={popRef} className="st-recent-pop" role="dialog" aria-label="最近对话" style={{ top: anchor.top, right: anchor.right }}>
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
export type OpenProject = (projectId: string, name: string, sessionId?: string) => void

/** 项目列表 + 每个项目仍然存在的关联对话（最近的在前）。 */
export function useProjectIndex(useSessionList: SessionListHook, enabled: boolean) {
  const [projects, setProjects] = useState<ProjectRow[] | null>(null)
  const [links, setLinks] = useState<Record<string, string[]>>({})
  const [error, setError] = useState('')
  const existing = useSessionList(list => list)
  useEffect(() => {
    if (!enabled) return
    let stopped = false
    Promise.all([api<{ projects: ProjectRow[] }>('projects'), api<{ links: Record<string, string[]> }>('project-sessions')]).then(
      ([p, l]) => { if (!stopped) { setProjects(p.projects); setLinks(l.links); setError('') } },
      e => { if (!stopped) setError((e as Error).message) },
    )
    return () => { stopped = true }
  }, [enabled])
  const sessionsOf = (projectId: string) => (links[projectId] ?? []).filter(id => existing.byId[id] && !existing.byId[id]!.parentSessionId)
  return { projects, error, sessionsOf }
}

function ProjectSwitcher({ currentId, name, useSessionList, onPick, onManage }: {
  currentId: string | null
  name: string
  useSessionList: SessionListHook
  onPick: OpenProject
  onManage: () => void
}) {
  const [open, setOpen] = useState(false)
  const [anchor, setAnchor] = useState<{ top: number; left: number } | null>(null)
  const btnRef = useRef<HTMLButtonElement>(null)
  const popRef = useRef<HTMLDivElement>(null)
  const { projects, error, sessionsOf } = useProjectIndex(useSessionList, open)
  useEffect(() => {
    if (!open) return
    const onDown = (e: PointerEvent) => { const t = e.target as Node; if (!btnRef.current?.contains(t) && !popRef.current?.contains(t)) setOpen(false) }
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') setOpen(false) }
    document.addEventListener('pointerdown', onDown); document.addEventListener('keydown', onKey)
    return () => { document.removeEventListener('pointerdown', onDown); document.removeEventListener('keydown', onKey) }
  }, [open])
  const toggle = () => {
    const rect = btnRef.current?.getBoundingClientRect()
    if (rect) setAnchor({ top: rect.bottom + 8, left: rect.left })
    setOpen(v => !v)
  }
  return <>
    <button ref={btnRef} type="button" className="st-projswitch" aria-haspopup="dialog" aria-expanded={open} title="切换研学项目" onClick={toggle}>
      <span className="st-title">{name}</span><span className="st-chev">{Icon.chevron}</span>
    </button>
    {open && anchor && createPortal(<div ref={popRef} className="st-recent-pop st-proj-pop" role="dialog" aria-label="切换研学项目" style={{ top: anchor.top, left: anchor.left }}>
      <div className="st-recent-pop-head"><b>切换项目</b><span>{projects ? `${projects.length} 个项目` : error ? '读取失败' : '读取中…'}</span></div>
      <div className="st-recent-pop-list">
        {error && <div className="st-recent-pop-empty"><span>{error}</span></div>}
        {projects?.map(p => {
          const sessions = sessionsOf(p.projectId)
          return <button key={p.projectId} type="button" className={`st-recent-item${p.projectId === currentId ? ' on' : ''}`}
            onClick={() => { setOpen(false); onPick(p.projectId, p.name, sessions[0]) }}>
            <span className="st-recent-item-main"><i className={`st-recent-dot${p.projectId === currentId ? ' run' : ''}`} aria-hidden /> <b>{p.name}</b></span>
            <small>{[p.school, p.activityDate].filter(Boolean).join(' · ') || '未填学校和日期'}{' · '}{sessions.length ? `${sessions.length} 个对话` : '还没有对话，将新建'}</small>
          </button>
        })}
        {projects?.length === 0 && <div className="st-recent-pop-empty"><b>还没有项目</b><span>把策划方案发给研学 Agent，确认后项目会出现在这里。</span></div>}
      </div>
      <button type="button" className="st-proj-pop-foot" onClick={() => { setOpen(false); onManage() }}>在工作台查看全部项目 ›</button>
    </div>, document.body)}
  </>
}

/**
 * 右侧「会话面板」（环境 / 工作目录）的开关。
 *
 * 宿主把面板开关放在 `conversation.session.header.utilities`、把右侧栏展开按钮
 * 放在 `conversation.session.header.corner`，而本插件整体替换了
 * `conversation.session.header`。插槽的子插槽只能由一个注册者声明（宿主已声明），
 * 替换者无法再声明/渲染它们 —— 所以这两个宿主入口随顶栏替换一起消失。
 *
 * 这里在顶栏自建开关：面板可见时用 CSS 隐藏/显示（宿主状态保持 pinned），
 * 若旧版收起过（localStorage pinned=false，面板根本没挂载），先恢复偏好再重载。
 */
const SESSION_PANEL_HIDDEN_KEY = 'study.sessionPanel.hidden'
const SESSION_PANEL_PINNED_KEY = 'dsh.sessionPanel.pinned'

function readSessionPanelHidden(): boolean {
  try { return window.localStorage.getItem(SESSION_PANEL_HIDDEN_KEY) === '1' } catch { return false }
}
function writeSessionPanelHidden(hidden: boolean): void {
  try { window.localStorage.setItem(SESSION_PANEL_HIDDEN_KEY, hidden ? '1' : '0') } catch { /* 隐私模式 */ }
  document.documentElement.classList.toggle('st-session-panel-hidden', hidden)
}

export interface TopBarProps {
  select: (panelId: string | null) => void
  activePanel: string | null
  back: () => void
  openWorkspace: () => void
  useSessionList: SessionListHook
  openSession: (sessionId: string) => void
  newSession: () => void
  /** 会话作用域插槽注入的标准属性：当前会话 id。 */
  sessionId?: string
  openProject: OpenProject
  /** 当前对话变化时调用：让「当前项目」跟随对话所属的项目。 */
  syncSession: (sessionId: string) => void
}

export function StudyTopBar({ select, activePanel, back, openWorkspace, useSessionList, openSession, newSession, sessionId, openProject, syncSession }: TopBarProps) {
  const [sessionPanelHidden, setSessionPanelHidden] = useState(readSessionPanelHidden)
  useEffect(() => { writeSessionPanelHidden(sessionPanelHidden) }, [sessionPanelHidden])
  const toggleSessionPanel = () => {
    // 宿主偏好为 false 时面板不会挂载：先恢复偏好再重载，让面板回到页面。
    if (document.querySelector('[data-session-panel]') === null) {
      if (!sessionId) return
      try { window.localStorage.setItem(SESSION_PANEL_PINNED_KEY, 'true') } catch { /* 隐私模式 */ }
      writeSessionPanelHidden(false)
      window.location.reload()
      return
    }
    setSessionPanelHidden(hidden => !hidden)
  }
  const { ws } = useWorkspace()
  // 记住当前会话：模板中心「回到对话」要把提示词写回这里。
  useEffect(() => { rememberStudySession(sessionId) }, [sessionId])
  useEffect(() => { if (sessionId) syncSession(sessionId) }, [sessionId, syncSession])
  useEffect(() => { try { openWorkspace() } catch (e) { console.warn('study: open workspace failed', e) } }, [openWorkspace])
  const name = String(ws?.facts?.name ?? '新的研学项目')
  const status = !ws?.projectId ? '待开始' : '已立项'
  return <div data-study-shell="" style={{ width: '100%' }}>
    <div className="st-top">
      <button type="button" className="st-iconbtn" aria-label="返回工作台" onClick={back}>{Icon.back}</button>
      <span className="st-proj" aria-hidden>{Icon.folder}</span>
      <ProjectSwitcher currentId={ws?.projectId ?? null} name={name} useSessionList={useSessionList} onPick={openProject} onManage={() => select('study-dashboard')} />
      <span className={`st-chip${status === '已立项' ? ' done' : ''}`}>{status}</span>
      <span style={{ flex: 1 }} />
      <button type="button" className="st-btn" title="展开右侧项目数据栏" onClick={openWorkspace}>{Icon.folder}<span className="st-lbl">项目数据</span></button>
      <CreditsPill />
      <AvatarMenu />
    </div>
    <div className="st-tabbar st-tabbar--dense">
      <div className="st-tabs" role="tablist" aria-label="项目视图">
        {TABS.map(tab => <button key={tab.label} type="button" role="tab" className="st-tab" aria-selected={activePanel === tab.id} title={tab.label} onClick={() => select(tab.id)}><span className="st-tab-full">{tab.label}</span><span className="st-tab-short">{tab.short}</span></button>)}
      </div>
      <div className="st-tab-actions">
        <NewChatButton onCreate={newSession} />
        <RecentSessionsMenu useSessionList={useSessionList} currentId={sessionId} onOpen={id => { select(null); openSession(id) }} />
      </div>
    </div>
  </div>
}

/** Tabs for main panels that replace the conversation (same look, rendered at the top of each page). */
export function PageTabs({ active, select, useSessionList, openSession, newSession }: {
  active: string
  select: (id: string | null) => void
  useSessionList: SessionListHook
  openSession: (sessionId: string) => void
  newSession: () => void
}) {
  return <div className="st-tabbar" data-study-shell="">
    <div className="st-tabs" role="tablist" aria-label="项目视图">
      {TABS.map(tab => <button key={tab.label} type="button" role="tab" className="st-tab" aria-selected={tab.id === active} title={tab.label} onClick={() => select(tab.id)}><span className="st-tab-full">{tab.label}</span><span className="st-tab-short">{tab.short}</span></button>)}
    </div>
    <div className="st-tab-actions">
      <CreditsPill />
      <NewChatButton onCreate={newSession} />
      <RecentSessionsMenu useSessionList={useSessionList} currentId={currentStudySession()} onOpen={id => { select(null); openSession(id) }} />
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
    setTimeout(() => { (document.querySelector('.stcr-wrap--top .stcr-pill') as HTMLButtonElement | null)?.click() }, 30)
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
        <span>我的积分</span>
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

export function PlanPage({ select, useSessionList, openSession, newSession }: { select: (id: string | null) => void; useSessionList: SessionListHook; openSession: (sessionId: string) => void; newSession: () => void }) {
  const { ws } = useWorkspace()
  return <div data-study-shell="" style={pageStyle}>
    <PageTabs active="study-plan" select={select} useSessionList={useSessionList} openSession={openSession} newSession={newSession} />
    <div style={{ padding: 18, display: 'flex', flexDirection: 'column', gap: 12 }}>
      {ws && <Steps ws={ws} />}
      <div className="st-card"><h3 style={{ margin: '0 0 12px' }}>物料清单与生成计划</h3>
        {!ws?.projectId ? <div className="st-empty">还没有项目。<button type="button" className="st-btn" onClick={() => select(null)}>回到对话开始</button></div>
          : <div className="st-checklist">{materialRows(ws).map(r => <div className="st-checkrow" key={r.id}>
            <span className="n">·</span><span className="t">{r.name}</span>
            <span className="s">{r.quantity} 份</span>
            <span className="s">在对话中生成</span>
          </div>)}</div>}
      </div>
    </div>
  </div>
}

export function ToolsPage({ select, useSessionList, openSession, newSession }: { select: (id: string | null) => void; useSessionList: SessionListHook; openSession: (sessionId: string) => void; newSession: () => void }) {
  const tools = [
    ['物料目录', 'study_list_materials — 列出全部物料与尺寸'],
    ['模板配方', 'study_list_templates — 查同物料、同主题的模板'],
    ['展开提示词', 'study_fill_template — 物料规格 + 文案 + 负面词 + 画幅建议'],
    ['记录项目', 'study_create_project — 把方案事实和物料清单写入项目'],
    ['查询项目', 'study_list_projects / study_get_project — 读取已确认的数据'],
    ['素材查询', 'study_list_assets — 最近上传的参考图与 Logo'],
    ['图像生成', 'dsh-image-gen：generate_image / generate_images / edit_image'],
  ]
  return <div data-study-shell="" style={pageStyle}>
    <PageTabs active="study-tools" select={select} useSessionList={useSessionList} openSession={openSession} newSession={newSession} />
    <div style={{ padding: 18, display: 'flex', flexDirection: 'column', gap: 12 }}>
      <CreditsPricingCard />
      <div className="st-card"><h3 style={{ margin: '0 0 12px' }}>Agent 可用的工具</h3>
        <div className="st-checklist">{tools.map(([name, desc]) => <div className="st-checkrow" key={name}><span className="n">✓</span><span className="t">{name}</span><span className="s">{desc}</span></div>)}</div>
      </div>
    </div>
  </div>
}

export function ComingSoon({ title, select }: { title: string; select: (id: string | null) => void }) {
  return <div data-study-shell="" style={{ ...pageStyle, display: 'grid', placeItems: 'center' }}>
    <div className="st-card st-empty" style={{ maxWidth: 420 }}><h4>{title} · 即将上线</h4><span>这个模块正在以插件形式接入，先回到研学 Agent 继续工作吧。</span>
      <button type="button" className="st-btn primary" onClick={() => select(null)}>回到研学 Agent</button></div>
  </div>
}
