/**
 * 图像工作台里的研学物料库、物料生成面板和画布空状态。
 *
 * 三个组件由 dsh-image-gen 的工作台直接渲染（挂载点见 deploy/images/harness/patch-image-gen.mjs 第 5 段）。
 * 生成仍然走那个插件自己的流程：这里只负责选物料、填内容、拼提示词，然后把提示词和比例交给它。
 * 所以积分扣费、画布落图、历史记录、下载和收藏都是原来的路径，这里不重复实现。
 *
 * 交互主线：选物料 → 填内容 → 生成 → 挑一张 → 导出。任何时刻只有一个明显的下一步：
 * - 选了物料就切到「预览」画布并打开设置面板（预览画布自带生成中状态、结果操作和缩放）；
 * - 没生成时画布上是成品比例的虚线框和一句引导，不留空白；
 * - 宽度不够摆三栏时，物料库收成顶部的选择框，下面用「设置 / 画布 / 历史」页签切换。
 */
import { useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react'
import { ChevronDown, ChevronRight, Info, PanelLeftClose, PanelLeftOpen, Plus, Search, Sparkles, X } from 'lucide-react'
import { fetchCreditPricing } from '../credits/api.ts'
import { MATERIALS, MATERIAL_BY_ID, defaultSizeIndex, materialsByGroup, ratioLabel, sizeLabel, type MaterialSize, type MaterialSpec, type SizeUnit } from './materials.ts'
import { MATERIAL_PROMPTS, STYLE_CHOICES, buildPrompt, materialBrief, nearestRatio, paddingEdges, type FieldSpec, type ScenePlan } from './prompts.ts'
import { requestStudioPrompt, studioPromptBody } from './core-api.ts'
import { caveatFor, fetchImageCapabilities, ratiosForModel, type ImageCapabilities } from './capabilities.ts'
import { humanizeStudioError } from './errors.ts'
import { applyGeneration, findGeneration, formOf, hasDraft, rememberGeneration, type StudioState } from './store.ts'
import { canExportRaster, downloadExactPng, type RasterSize } from './raster-export.ts'
import { createWorkspaceStore, type ProjectScope } from './workspace.ts'
import { clearHero, fetchHeroBlob, generateSpec, getVisual, requestScenePlan, saveSpec, setHero, uploadImage, type VisualDoc, type VisualSpecFields } from './visual.ts'
import { HeroBlock, PlanEditor, ProjectHeader, SpecEditor } from './visual-ui.tsx'
import { addSheetItems, confirmSheetItem, formFromItem, patchSheetItem, reopenSheetItem, sheetAddFromForm, sheetItemPrompt, sheetPatchFromForm, type Sheet, type SheetForm, type SheetItem } from './sheet-api.ts'
import { createSheetStore } from './sheet-store.ts'
import { BatchDialog } from './BatchDialog.tsx'
import { HandoverDialog } from './HandoverDialog.tsx'
import { unitPrice, eligible, entryFor, FACT_KEY, type BatchEntry } from './batch.ts'
import { PrintExisting } from './PrintDialog.tsx'
import { PrintQuick } from './PrintQuick.tsx'
import { ArtworkPanel } from './ArtworkPanel.tsx'
import { SheetBlock } from './SheetBlock.tsx'
import { BannerStudio, bannerModel, bannerRatio, type BannerRequest } from './BannerStudio.tsx'
import { inkEnabled } from '../ink.ts'
import { CustomPlan } from '../desk/CustomPlan.tsx'
import { deskEnabled } from '../desk/api.ts'
import {samples} from '../samples.ts'
import { openDesk } from '../desk/entry.ts'
import { track } from '../telemetry.ts'

interface Option { value: string; label: string }
/** dsh-image-gen 工作台通过补丁交给我们的接口。 */
export interface StudioApi {
  tick: number
  generating: boolean
  configured: boolean
  /** 当前模型支持的画面比例，例如 ['1:1', '16:9']。 */
  ratios: string[]
  error: string | null
  recentCollapsed: boolean
  collapseRecent(): void
  expandRecent(): void
  /** 'preview'：单图预览（带结果操作）；'infinite'：无限画布。 */
  surface: 'preview' | 'infinite'
  showPreview(): void
  panelOpen: boolean
  openPanel(): void
  cancel(): void
  model: string
  models: Option[]
  setModel(value: string): void
  quality: string
  qualities: Option[]
  setQuality(value: string): void
  /** 画布上当前显示的那张图。 */
  selected: { id: string; prompt: string; projectId?: string | null; historyFailed?: boolean; width?: number; height?: number } | null
  startNew(): void
  /** 以画布上当前这张图为底图，按一句话修改。 */
  refine(instruction: string, options?: { count: 1; projectId: string | null }): void
  /** 发起一次生成。第三个参数带 reference 时，把这张图作为参考图一起发给生图模型（补丁 v4）。 */
  generate(prompt: string, ratio?: string, options?: { reference?: File; count: 1; projectId: string | null }): void
  /** 画布上这张图的字节（补丁 v4）；没有这个能力时为 undefined。 */
  selectedBlob?(): Promise<Blob | null>
  /** 当前生图模型有没有图生图模式（补丁 v4）；未知时按「有」处理，失败会退回纯文字。 */
  canReference?: boolean
  referenceModel?: string
}

// ── 共享状态（存在浏览器本地，刷新不丢） ─────────────────────────
const KNOWN = new Set(MATERIALS.map(m => m.id))
const workspace = createWorkspaceStore(KNOWN)
const useStudio = () => useSyncExternalStore(workspace.subscribe, workspace.getSnapshot)
const update = workspace.update
/** 本项目的物料清单（后端那一份的缓存）和「表单当前对应清单上的哪一行」。 */
const sheets = createSheetStore()
const useSheet = () => useSyncExternalStore(sheets.subscribe, sheets.getSnapshot)
/** Agent 在对话里改了清单后，宿主可以派发这个事件让界面重读；回到窗口时也会重读。 */
export const SHEET_CHANGED = 'study:sheet-changed'
const SHEET_POLL_MS = 5000

const MATERIAL_ICON: Record<string, string> = {
  keyvisual: '🌟', banner: '🚩', backdrop: '🖼️', flag: '🏳️', sign: '🪧', rollup: '📜', badge: '🪪', wristband: '➰', certificate: '📃',
  award: '🏅', 'tent-card': '🔖', handbook: '📘', itinerary: '🗓️', checkin: '✅', poster: '📰', social: '📱',
}
/** ≥900 三栏；560–900 上面选择框、下面「设置 | 画布」两栏；更窄才用页签。 */
const NARROW_WIDTH = 900
const TABS_WIDTH = 560
type Layout = 'wide' | 'split' | 'tabs'
const layoutFor = (width: number): Layout => (width >= NARROW_WIDTH ? 'wide' : width >= TABS_WIDTH ? 'split' : 'tabs')

/** 选物料（或自定义创建）：切到预览画布并打开设置面板，下一步就在眼前。 */
function pickMaterial(api: StudioApi, materialId: string | null) {
  // 换了一种物料：表单不再对应清单上原来打开的那一行。
  if (sheets.active()?.materialId !== materialId) sheets.open(null)
  update({ materialId, view: 'settings', preferInfinite: false })
  api.showPreview()
  api.openPanel()
}

/** 当前物料选中的成品尺寸；自定义尺寸没填完时为 null。 */
function currentSize(s: StudioState, material: MaterialSpec): MaterialSize | null {
  const picked = s.sizeIndex[material.id] ?? defaultSizeIndex(material)
  if (picked !== 'custom') return material.sizes[picked] ?? material.sizes[defaultSizeIndex(material)]!
  const custom = s.custom[material.id]
  return custom && Number(custom.w) > 0 && Number(custom.h) > 0 ? { w: Number(custom.w), h: Number(custom.h), unit: custom.unit } : null
}

// ── 左：物料库（窄宽度下是顶部的选择框和页签） ─────────────────────
export function MaterialLibrary({ api }: { api: StudioApi }) {
  const { state: s, scope } = useStudio()
  const root = useRef<HTMLElement>(null)
  const search = useRef<HTMLInputElement>(null)
  const [closed, setClosed] = useState<Set<string>>(new Set())
  const [layout, setLayout] = useState<Layout>('wide')
  // 嵌入式图像台与专业画布共用同一份项目状态，切换视图不卸载编辑器。
  const inkPanel = inkEnabled && !!scope?.projectId
  const narrow = inkPanel || layout !== 'wide'
  const [section, setSection] = useState<'list'|'edit'|'spec'>(api.selected || api.generating ? 'edit' : 'list')
  const picker = useRef<HTMLDialogElement>(null)
  const pickerButton = useRef<HTMLButtonElement>(null)
  useLayoutEffect(() => {
    setSection(api.generating || (api.selected && api.selected.projectId===scope?.projectId) ? 'edit' : 'list')
    setMenu(false)
    picker.current?.close()
  }, [scope?.epoch])
  const openPicker=()=>{
    if (picker.current && !picker.current.open) picker.current.showModal()
    search.current?.focus()
  }
  const showForm=()=>{
    picker.current?.close()
    update({query:'',view:'settings'})
    setSection('edit')
    api.openPanel()
  }
  const [menu, setMenu] = useState(false)
  const sections = useMemo(() => materialsByGroup(s.query), [s.query])
  const current = s.materialId ? MATERIAL_BY_ID.get(s.materialId) : undefined
  const sheetSnap = useSheet()

  // 物料清单跟着当前项目走；回到窗口、或被告知清单变了，就重读一次；平时每隔几秒静默对一次。
  const sheetProject = scope ? scope.projectId : undefined
  useEffect(() => {
    if (sheetProject === undefined) return
    void sheets.load(sheetProject)
    const reload = () => { void sheets.reload() }
    window.addEventListener('focus', reload)
    window.addEventListener(SHEET_CHANGED, reload)
    // 助手改清单不会通知界面：窗口可见时每隔几秒静默对一次。
    const timer = setInterval(() => { if (document.visibilityState === 'visible') void sheets.refresh() }, SHEET_POLL_MS)
    return () => { clearInterval(timer); window.removeEventListener('focus', reload); window.removeEventListener(SHEET_CHANGED, reload) }
  }, [sheetProject])
  // 打开清单上的一行：它的内容就是表单内容（清单是准的那一份，覆盖这种物料在本机的草稿）。
  const openRow = (item: SheetItem, onPicked?: () => void) => {
    const form = formFromItem(item)
    if (!form) return
    const state = workspace.getSnapshot().state
    pickMaterial(api, form.materialId)
    update({
      sizeIndex: { ...state.sizeIndex, [form.materialId]: form.sizeIndex },
      ...(form.custom ? { custom: { ...state.custom, [form.materialId]: form.custom } } : {}),
      values: { ...state.values, [form.materialId]: form.values },
      style: form.style,
      extras: { ...state.extras, [form.materialId]: form.extra },
    })
    sheets.open(item.rowId)
    onPicked?.()
  }
  const [selection, setSelection] = useState<BatchEntry[]>([])
  const [review, setReview] = useState(false)
  useLayoutEffect(() => { setSelection([]); setReview(false) }, [scope?.epoch])
  const available = sheetSnap.projectId === sheetProject ? (sheetSnap.sheet?.items ?? []).filter(eligible) : []
  const checkbox = (material: MaterialSpec, row?: SheetItem) => {
    if (material.id === 'keyvisual') return null
    const matching = row ? [row] : available.filter(i => i.materialId === material.id)
    if(!matching.length && sheetSnap.sheet?.items.some(i=>i.materialId===material.id &&
      ['queued','running'].includes(i.run?.background?.state??'')))return null
    const candidates = matching.length ? matching.map(i => entryFor(material, s, scope?.facts ?? null, i, i.rowId === sheetSnap.activeRowId && s.materialId === material.id))
      : [entryFor(material, s, scope?.facts ?? null)]
    const keys = new Set(candidates.map(c => c.key))
    const picked = selection.filter(s => keys.has(s.key)).length
    const title = row ? '勾选清单中的' + row.name + (row.values?.title ? ' ' + row.values.title : '')
      : '勾选' + material.name + (matching.length ? '（清单 ' + matching.length + ' 项）' : '')
    const disabled = !sheetProject || sheetSnap.loading || !!sheetSnap.error || sheetSnap.projectId !== sheetProject
    return <label className="yx-b-check" title={disabled ? '请先选择项目并载入物料清单' : title}>
      <input type="checkbox" checked={picked === keys.size} disabled={disabled} aria-label={title}
        ref={el => { if (el) el.indeterminate = picked > 0 && picked < keys.size }}
        onChange={event => {
          const checked = event.target.checked
          setSelection(prev => {
            const rest = prev.filter(x => !keys.has(x.key) && x.key !== 'new:' + material.id)
            return checked ? [...rest, ...candidates.map(c => prev.find(x => x.key === c.key) ?? c)] : rest
          })
        }}/>
    </label>
  }
  // 交给助手生成：只能交清单上已确认、内容齐全的行（一行一张）。这是用户批准花费的那一步，助手自己批不了。
  const handable = selection.filter(e => e.row && e.row.confirmed && (e.row.state === 'ready' || e.row.state === 'changed' || e.row.state === 'requested'))
  const [handover, setHandover] = useState(false)
  const [handNote, setHandNote] = useState('')
  const approved = (sheet: Sheet) => {
    sheets.replace(sheet)
    setSelection([])
  }
  const batchBar = selection.length > 0 && <div className="yx-b-bar">
    <button type="button" className="yx-b-primary" disabled={api.generating} onClick={() => { picker.current?.close(); setMenu(false); setReview(true) }}>
      批量生成 · {selection.length} 项
    </button>
    {handable.length > 0 && <button type="button" title="批准后逐行发送确认指令，每行一张，可停止未派发的行"
      onClick={() => { picker.current?.close(); setHandNote(''); setHandover(true) }}>{`交给助手生成 · ${handable.length} 张`}</button>}
    <button type="button" className="yx-ms-icon-btn" aria-label="清空勾选" title="清空勾选" onClick={() => setSelection([])}><X size={15} /></button>
    {handNote && <p className="yx-ms-error" role="alert">{handNote}</p>}
  </div>
  const handoverDialog = handover && scope?.projectId && <HandoverDialog key={scope.epoch} api={api} scope={scope} entries={handable}
    onApproved={sheet => { setHandover(false); approved(sheet) }}
    onClose={error => { setHandover(false); if (error) setHandNote(error) }} />
  const dialog = review && scope?.projectId && <BatchDialog key={scope.epoch} scope={scope} state={s} entries={selection} api={api}
    onChange={setSelection} onReload={() => {
      const active = sheets.active()
      if (active && selection.some(e => e.row?.rowId === active.rowId)) sheets.open(null)
      void sheets.reload()
    }}
    onClose={clear => { setReview(false); if (clear) setSelection([]); else if (narrow&&!inkPanel) setMenu(true) }} />
  const sheetBlock = (onPicked?: () => void) => <SheetBlock onLocate={deskAvailable ? openDesk : undefined} store={sheets} snap={sheetSnap} checkbox={row => eligible(row) ? checkbox(MATERIAL_BY_ID.get(row.materialId!)!, row) : null} icons={MATERIAL_ICON} onOpen={item => openRow(item, onPicked)} />

  // 切换项目时清空旧预览，不中断已发出的任务；旧任务回来的图同样不能挂到新项目。
  const previous = useRef<string | null | undefined>(undefined)
  const clearCanvas = useRef(false)
  useLayoutEffect(() => {
    if (!scope) return
    if (previous.current !== undefined && previous.current !== scope.projectId) clearCanvas.current = true
    previous.current = scope.projectId
    if (api.selected && api.selected.projectId !== scope.projectId &&
        (s.materialId !== null || api.selected.projectId !== undefined)) clearCanvas.current = true
    if (clearCanvas.current && !api.generating) {
      clearCanvas.current = false
      api.startNew()
    }
  }, [scope, s.materialId, api.generating, api.selected?.id, api.selected?.projectId])

  // 量工作台的宽度，决定摆三栏还是页签。
  useLayoutEffect(() => {
    const host = root.current?.closest('.dsh-ig-workbench')
    if (!host || typeof ResizeObserver === 'undefined') return
    const observer = new ResizeObserver(entries => setLayout(layoutFor(entries[0]?.contentRect.width ?? NARROW_WIDTH)))
    observer.observe(host)
    return () => observer.disconnect()
  }, [])

  // 把布局状态写到工作台网格上，样式据此显示对应的那一块。
  useLayoutEffect(() => {
    const grid = root.current?.parentElement
    if (!grid) return
    grid.dataset.yxNarrow = narrow ? '1' : '0'
    grid.dataset.yxLayout = inkPanel ? 'tabs' : layout
    grid.dataset.yxView = s.view
    grid.dataset.yxMode = s.materialId ? 'material' : 'custom'
    return () => { delete grid.dataset.yxNarrow; delete grid.dataset.yxLayout; delete grid.dataset.yxView; delete grid.dataset.yxMode }
  }, [narrow, layout, s.view, s.materialId, inkPanel, scope?.epoch])

  // 打开工作台：默认进预览画布并展开设置面板。用户自己切到过无限画布的，尊重他的选择。
  useEffect(() => { if (scope && !s.preferInfinite) { api.showPreview(); api.openPanel() } }, [scope])  // eslint-disable-line react-hooks/exhaustive-deps
  const lastSurface = useRef(api.surface)
  useEffect(() => {
    if (lastSurface.current === 'preview' && api.surface === 'infinite') update({ preferInfinite: true })
    lastSurface.current = api.surface
  }, [api.surface])

  // 宽屏：物料库占了左边，原来的「最近生成」栏默认收起；窄屏：它是「历史」页签的内容，保持展开。
  useEffect(() => { if (narrow) api.expandRecent(); else api.collapseRecent() }, [narrow])  // eslint-disable-line react-hooks/exhaustive-deps
  // 窄屏下「设置」页签需要面板是打开的。
  useEffect(() => { if (narrow && !api.panelOpen) api.openPanel() }, [narrow, api.panelOpen])  // eslint-disable-line react-hooks/exhaustive-deps

  // 开始生成、或在历史里点了一张图：切到画布看结果。生成失败：回到设置看原因。
  const prev = useRef({ generating: api.generating, selected: api.selected?.id ?? null, error: api.error })
  useEffect(() => {
    const now = { generating: api.generating, selected: api.selected?.id ?? null, error: api.error }
    if (!prev.current.generating && now.generating) update({ view: 'canvas' })
    // 错误信息比「生成结束」晚一拍才到，所以看的是「出现了新的错误」，不是结束那一刻。
    else if (now.error && now.error !== prev.current.error && !now.generating) update({ view: 'settings' })
    else if (now.selected && now.selected !== prev.current.selected && s.view === 'history') update({ view: 'canvas' })
    if (now.generating && !prev.current.generating || now.selected && now.selected!==prev.current.selected || now.error && now.error!==prev.current.error) setSection('edit')
    prev.current = now
  }, [api.generating, api.selected?.id, api.error])

  // 「/」聚焦搜索。
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== '/' || event.ctrlKey || event.metaKey || event.altKey) return
      const target = event.target as HTMLElement | null
      if (target && (target.isContentEditable || ['INPUT', 'TEXTAREA', 'SELECT'].includes(target.tagName))) return
      if (!root.current?.isConnected || root.current.offsetParent === null) return
      event.preventDefault()
      if (inkPanel) openPicker(); else if (narrow) setMenu(true); else { if (!workspace.getSnapshot().state.libraryOpen) update({ libraryOpen: true }); requestAnimationFrame(() => search.current?.focus()) }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [narrow, inkPanel])

  const item = (m: MaterialSpec, onPicked?: () => void) => <div key={m.id} className="yx-b-pick">
    {checkbox(m)}
    <button type="button" className={`yx-ms-item${s.materialId === m.id ? ' is-active' : ''}`}
    aria-pressed={s.materialId === m.id} title={`${sizeLabel(m.sizes[defaultSizeIndex(m)]!)} · ${m.delivery}`} onClick={() => { pickMaterial(api, m.id); onPicked?.() }}>
    <span className="yx-ms-item-icon" aria-hidden="true">{inkEnabled?<img className="materialSample" src={samples[m.id]} alt=""/>:MATERIAL_ICON[m.id]}</span><span className="yx-ms-item-name">{m.name}</span>
    {hasDraft(s, m.id) && <i className="yx-ms-draft" title="填过内容" />}
    </button>
  </div>
  const searchBox = <label className="yx-ms-search"><Search size={13} />
    <input ref={search} value={s.query} placeholder="搜索" aria-label="搜索研学物料" onChange={e => update({ query: e.target.value })}
      onKeyDown={e => { if (e.key === 'Escape') { update({ query: '' }); (e.target as HTMLInputElement).blur() } }} />
    {s.query && <button type="button" className="yx-ms-clear" aria-label="清空搜索" onClick={() => update({ query: '' })}><X size={12} /></button>}
  </label>
  const groups = (onPicked?: () => void) => <>
    {sections.length === 0 && <p className="yx-ms-empty">没有叫「{s.query}」的物料。可以用「自定义创建」。</p>}
    {sections.map(sec => {
      const open = !closed.has(sec.group) || s.query !== ''
      return <div key={sec.group} className="yx-ms-group">
        <button type="button" className="yx-ms-group-head" aria-expanded={open}
          onClick={() => setClosed(prevClosed => { const next = new Set(prevClosed); if (next.has(sec.group)) next.delete(sec.group); else next.add(sec.group); return next })}>
          {open ? <ChevronDown size={13} /> : <ChevronRight size={13} />}{sec.label}
        </button>
        {open && sec.items.map(m => item(m, onPicked))}
      </div>
    })}
  </>
  const customButton = (onPicked?: () => void) => <button type="button" className={`yx-ms-custom${s.materialId === null ? ' is-active' : ''}`} onClick={() => { pickMaterial(api, null); onPicked?.() }}>
    <span className="yx-ms-custom-plus"><Plus size={16} /></span>
    <span><b>自定义创建</b></span>
  </button>

  const [deskAvailable, setDeskAvailable] = useState(false)
  useEffect(() => {
    const controller = new AbortController()
    void deskEnabled(controller.signal).then(ok => { if (!controller.signal.aborted) setDeskAvailable(ok) })
    return () => controller.abort()
  }, [])
  const deskLink = deskAvailable && scope && <button type="button" className="yx-ms-link"
    onClick={() => { setMenu(false); openDesk(scope.projectId) }}>{inkEnabled?'专业编辑 ↗':'打开物料设计台'}</button>
  const inkTools = inkEnabled && deskAvailable && scope?.projectId && <div className="md-entry yx-ink-actions">
    <CustomPlan key={scope.projectId} projectId={scope.projectId} />
    {deskLink}
  </div>
  if (!scope) return <aside ref={root} className="yx-ms-library" aria-busy="true" />
  if (inkPanel && scope.projectId) {
    const synced=sheetSnap.projectId===scope.projectId
    const empty=synced && !!sheetSnap.sheet && !sheetSnap.loading && !sheetSnap.error && sheetSnap.sheet.items.length===0
    const show=(view:StudioState['view'])=>{
      setSection('edit')
      update({view})
      if(view==='settings') api.openPanel()
      if(view==='history') api.expandRecent()
    }
    return <aside ref={root} className="yx-ms-library is-topbar inkArt39" aria-label="研学物料" data-section={section}>
      {dialog}{handoverDialog}
      <nav aria-label="图像工作台操作" className="artModes39">
        <button ref={pickerButton} type="button" aria-haspopup="dialog" onClick={openPicker}>＋ 选择物料</button>
        <button type="button" aria-pressed={section==='list'} onClick={()=>setSection('list')}>物料清单</button>
        <button type="button" aria-pressed={section==='edit'&&s.view==='settings'} onClick={()=>show('settings')}>规格与内容</button>
        <button type="button" aria-pressed={section==='spec'} onClick={()=>{
          if(!s.materialId)pickMaterial(api,'poster')
          api.openPanel()
          update({view:'settings'})
          setSection('spec')
          requestAnimationFrame(()=>root.current?.parentElement?.querySelector('.yx-ms-panel-scroll')?.scrollTo(0,0))
        }}>视觉规范</button>
        {deskLink}
      </nav>
      {section==='list' ? <div className="artSheet39">
        <header><h2>项目物料</h2>
          {deskAvailable&&<div className="md-entry"><CustomPlan key={scope.projectId} projectId={scope.projectId} refresh={async()=>{await sheets.reload()}}/></div>}
        </header>
        {empty ? <div className="artEmpty39">
          <img src={samples.poster} alt=""/>
          <h3>从一张宣传海报开始</h3>
          <p>选择物料和尺寸，项目资料会自动带入。</p>
          <button type="button" onClick={openPicker}>选择物料</button>
        </div>:synced ? sheetBlock(showForm) : <p role="status">正在读取项目物料…</p>}
        {batchBar}
      </div> : <div className="artViews39">
        <button type="button" onClick={openPicker}>{current?.name??'自定义创建'} ﹀</button>
        {section==='spec'&&<button type="button" onClick={()=>show('settings')}>返回规格</button>}
        <button type="button" aria-pressed={s.view==='canvas'} onClick={()=>show('canvas')}>画布</button>
        <button type="button" aria-pressed={s.view==='history'} onClick={()=>show('history')}>历史</button>
      </div>}
      <dialog className="artPicker39" ref={picker} aria-label="选择物料" onClose={()=>{update({query:''});pickerButton.current?.focus()}}>
        <header><h2>选择物料</h2><button type="button" aria-label="关闭" onClick={()=>picker.current?.close()}>×</button></header>
        {searchBox}
        <div className="artPicks39">{groups(showForm)}</div>
        {batchBar}{customButton(showForm)}
      </dialog>
    </aside>
  }
  if (narrow) {
    const tab = (view: StudioState['view'], label: string) => <button type="button" role="tab" aria-selected={s.view === view} className={s.view === view ? 'is-active' : ''} onClick={() => update({ view })}>{label}</button>
    return <aside ref={root} className="yx-ms-library is-topbar" aria-label="研学物料">
      {dialog}
      {handoverDialog}
      {inkTools}
      <div className="yx-ms-topbar">
        <button type="button" className="yx-ms-picker" aria-haspopup="dialog" aria-expanded={menu} onClick={() => setMenu(v => !v)}>
          <span aria-hidden="true">{current ? (inkEnabled&&samples[current.id]?<img className="materialSample" src={samples[current.id]} alt=""/>:MATERIAL_ICON[current.id]) : '＋'}</span><b>{inkEnabled?'选择物料':current ? current.name : '自定义创建'}</b><ChevronDown size={14} />
        </button>
        {layout === 'tabs'
          ? <div className="yx-ms-viewtabs" role="tablist" aria-label="工作区">{tab('settings', inkEnabled?'规格与内容':'设置')}{tab('canvas', '画布')}{tab('history', '历史')}</div>
          : <div className="yx-ms-viewtabs"><button type="button" aria-pressed={s.view === 'history'} className={s.view === 'history' ? 'is-active' : ''} onClick={() => update({ view: s.view === 'history' ? 'canvas' : 'history' })}>历史</button></div>}
      </div>
      {menu && <>
        <div className="yx-ms-menu-backdrop" onClick={() => setMenu(false)} />
        <div className="yx-ms-menu" role="dialog" aria-label="选择物料">
          {!inkTools && deskLink}
          {searchBox}
          <div className="yx-ms-menu-scroll">{sheetBlock(() => setMenu(false))}{groups(() => { setMenu(false); update({ query: '' }) })}</div>
          {batchBar}
          {customButton(() => setMenu(false))}
        </div>
      </>}
    </aside>
  }

  if (!s.libraryOpen && !review) {
    return <aside ref={root} className="yx-ms-library is-collapsed" aria-label="研学物料库">
      <button type="button" className="yx-ms-icon-btn" title="展开物料库" onClick={() => update({ libraryOpen: true })}><PanelLeftOpen size={15} /></button>
      {materialsByGroup().flatMap(sec => sec.items).map(m => <button key={m.id} type="button" title={m.name}
        className={`yx-ms-mini${s.materialId === m.id ? ' is-active' : ''}`} onClick={() => pickMaterial(api, m.id)}>{inkEnabled?<img className="materialSample" src={samples[m.id]} alt=""/>:MATERIAL_ICON[m.id]}</button>)}
      <button type="button" title="自定义创建" className={`yx-ms-mini${s.materialId === null ? ' is-active' : ''}`} onClick={() => pickMaterial(api, null)}><Plus size={14} /></button>
    </aside>
  }
  return <aside ref={root} className="yx-ms-library" aria-label="研学物料库">
    {dialog}
    {handoverDialog}
    <div className="yx-ms-library-head">
      <b>{inkEnabled?"选择物料":"研学物料"}</b>
      <button type="button" className="yx-ms-icon-btn" title="收起物料库" onClick={() => update({ libraryOpen: false })}><PanelLeftClose size={15} /></button>
    </div>
    {inkTools || deskLink}
    {searchBox}
    <div className="yx-ms-library-scroll">{sheetBlock()}{groups()}</div>
    {batchBar}
    {customButton()}
  </aside>
}

// ── 中：还没生成时的画布 ────────────────────────────────────────
export function CanvasEmpty({ api }: { api: StudioApi }) {
  const { state: s } = useStudio()
  const material = s.materialId ? MATERIAL_BY_ID.get(s.materialId) : undefined
  const size = material ? currentSize(s, material) : null
  return <div className="yx-ms-stage">
    <div className={`yx-ms-artboard${!size || size.w >= size.h ? ' is-wide' : ' is-tall'}`} style={size ? { aspectRatio: `${size.w} / ${size.h}` } : undefined}>
      {inkEnabled&&material&&samples[material.id]&&size&&size.w/size.h<3
        ? <img className="inkSampleArt" src={samples[material.id]} alt="物料示意图"/>
        : <span aria-hidden="true">{material ? MATERIAL_ICON[material.id] : '＋'}</span>}
      <b>{material ? material.name : '自定义创建'}</b>
      {size && <small>目标 {size.w} × {size.h} {size.unit}</small>}
    </div>
    {!api.panelOpen && <button type="button" className="yx-ms-stage-btn" onClick={() => api.openPanel()}>{inkEnabled?'规格与内容':'设置'}</button>}
  </div>
}

// ── 右：物料生成面板 ────────────────────────────────────────────
/** 「复制提示词」：复制失败也不悄悄吞掉——按钮上如实说。 */
function CopyPromptButton({ text }: { text: string }) {
  const [state, setState] = useState<'idle' | 'done' | 'failed'>('idle')
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(text)
      setState('done')
    } catch {
      // 剪贴板被浏览器拦住时的退路：按钮上如实说，用户全选后手动复制。
      setState('failed')
    }
    setTimeout(() => setState('idle'), 1600)
  }
  return <button type="button" className={`yx-ms-copy${state === 'done' ? ' is-done' : ''}`} onClick={() => void copy()}>
    {state === 'done' ? '已复制' : state === 'failed' ? '复制失败，请全选后手动复制' : '复制提示词'}
  </button>
}

function PixelDownload({ read, source, target, name, signal }: {
  read: () => Promise<Blob | null>; source: RasterSize; target: RasterSize; name: string; signal: AbortSignal
}) {
  const [error, setError] = useState('')
  const [saving, setSaving] = useState(false)
  const attached = useRef(true)
  useLayoutEffect(() => { attached.current = true; return () => { attached.current = false } }, [])
  if (!canExportRaster(source, target)) return null
  const download = async () => {
    if (saving || signal.aborted) return
    setSaving(true); setError('')
    try {
      const blob = await read()
      if (!attached.current || signal.aborted) return
      if (!blob) throw new Error('当前图读取失败')
      await downloadExactPng(blob, target, name)
    } catch {
      setError('目标尺寸导出失败，请核对原图比例或下载原图。')
    } finally { setSaving(false) }
  }
  return <>
    <button type="button" className="yx-ms-btn" disabled={saving} onClick={download}>
      {saving ? '正在导出…' : `下载 ${target.width}×${target.height} PNG`}
    </button>
    {(source.width < target.width || source.height < target.height) && <p className="yx-ms-hint">放大到目标像素，不会增加图像细节。</p>}
    {error && <p className="yx-ms-error" role="alert">{error}</p>}
  </>
}

export function MaterialPanel({ api }: { api: StudioApi }) {
  const { state, scope, failed } = useStudio()
  if (!scope) return <div className="yx-ms-panel" data-mode="material" role="status">
    {failed ? <><p>当前项目读取失败，请重试后再生成。</p><button type="button" onClick={workspace.retry}>重试</button></> : '正在读取当前项目…'}
  </div>
  return <ProjectPanel key={scope.epoch} api={api} scope={scope} s={state} />
}

function ProjectPanel({ api, scope, s }: { api: StudioApi; scope: ProjectScope; s: StudioState }) {
  const { facts, projectId, storage, signal } = scope
  const update = (patch: Partial<StudioState>) => workspace.update(patch, scope)
  const material = s.materialId ? MATERIAL_BY_ID.get(s.materialId) : undefined
  const spec = s.materialId ? MATERIAL_PROMPTS[s.materialId] : undefined
  const [more, setMore] = useState(false)
  const [showPrompt, setShowPrompt] = useState(false)
  /** 项目视觉规范与项目主视觉；存在项目上，不存在浏览器里。 */
  const [visual, setVisual] = useState<VisualDoc | null>(null)
  const [editingSpec, setEditingSpec] = useState(false)
  const [specBusy, setSpecBusy] = useState(false)
  const [specError, setSpecError] = useState<string | null>(null)
  const [heroBusy, setHeroBusy] = useState(false)
  const [heroNote, setHeroNote] = useState<{ text: string; bad: boolean } | null>(null)
  /** 准备包括构思和读参考图；同步锁要覆盖宿主接手前的间隙。 */
  const [preparing, setPreparing] = useState(false)
  const pending = useRef<AbortController | null>(null)
  const [bannerRequest,setBannerRequest]=useState<BannerRequest>()
  const [bannerInput,setBannerInput]=useState<{rowId:string; revision:number; blob:Blob}>()
  const [awaitingHost, setAwaitingHost] = useState(false)
  const lock = useRef(false)
  const busy = api.generating || preparing || awaitingHost
  useLayoutEffect(() => {
    if (api.generating || api.error) {
      setAwaitingHost(false)
      lock.current = false
    }
  }, [api.generating, api.error])
  useEffect(() => {
    if (!awaitingHost) return
    // 兼容不回传状态的旧宿主：解除界面等待，绝不自动重提。
    const timer = setTimeout(() => {
      lock.current = false
      setAwaitingHost(false)
      setPlanNote('尚未收到提交结果，请先查看历史记录，避免重复生成。')
    }, 15000)
    return () => clearTimeout(timer)
  }, [awaitingHost])
  const [visualLoading, setVisualLoading] = useState(!!projectId)
  /** 最近一次构思出来的画面方案；key 是当时的输入，输入变了就不再适用。 */
  const [planState, setPlanState] = useState<{ key: string; plan: ScenePlan; edited: boolean } | null>(null)
  /** 构思没成功时的原因，或者这次没带参考图的原因——都要让用户看见。 */
  const [planNote, setPlanNote] = useState<string | null>(null)
  const sheetSnap = useSheet()
  const [sheetBusy, setSheetBusy] = useState(false)
  const [filledKeys, setFilledKeys] = useState<string[]>([])
  const [invalid, setInvalid] = useState<string[]>([])
  const [customStyle, setCustomStyle] = useState(() => s.style !== '' && !STYLE_CHOICES.some(c => c.prompt === s.style))
  const [fix, setFix] = useState('')
  const [price, setPrice] = useState<Record<string, number> | null>(null)
  /** 生图模型能力表；读不到就是 null，按「不过滤」处理。 */
  const [capabilities, setCapabilities] = useState<ImageCapabilities | null>(null)
  const [readingCaps, setReadingCaps] = useState(true)
  const form = useRef<HTMLDivElement>(null)
  // 只显示本项目、这种物料发起的任务错误，不把旧项目的错误认给当前项目。
  const submittedMaterial = useRef<string | null>(null)
  const [errorOwner, setErrorOwner] = useState<{ error: string; materialId: string | null } | null>(null)
  useEffect(() => { setErrorOwner(api.error && submittedMaterial.current ? { error: api.error, materialId: submittedMaterial.current } : null) }, [api.error])

  useEffect(() => {
    const controller = new AbortController()
    fetchCreditPricing(controller.signal).then(p => setPrice(Object.fromEntries(p.imageModels.map(m => [m.model, m.creditsPerImage])))).catch(() => {})
    // 哪些比例在当前模型下真的能用（7:1 在 minimax-H3 下必然被上游拒绝）。
    fetchImageCapabilities(controller.signal).then(setCapabilities).finally(() => setReadingCaps(false))
    return () => controller.abort()
  }, [])

  useEffect(() => {
    if (!projectId) return
    const controller = new AbortController()
    const aborted = () => signal.aborted || controller.signal.aborted
    getVisual(projectId, controller.signal).then(result => {
      if (!aborted()) setVisual(result)
    }).catch(() => {
      if (!aborted()) setPlanNote('未能读取项目主视觉与规范，本次无法自动带入。')
    }).finally(() => { if (!aborted()) setVisualLoading(false) })
    return () => controller.abort()
  }, [projectId, signal])

  // 物料模式默认用最高画质：出图明显更好，代价是更慢。用户改过就不再动。
  const qualityTouched = useRef(false)
  useEffect(() => {
    if (!material || qualityTouched.current || api.quality === 'high' || !api.qualities.some(q => q.value === 'high')) return
    api.setQuality('high')
  }, [material?.id, api.quality, api.qualities.length])  // eslint-disable-line react-hooks/exhaustive-deps

  // 第一次进某种物料：把项目里已有的学校、主题、日期等填进空着的输入框，闪一下提示核对。
  const id = material?.id
  useEffect(() => {
    if (!id || !spec || !facts || signal.aborted) return
    const { state } = workspace.getSnapshot()
    if (state.materialId !== id) return
    const next = { ...(state.values[id] ?? {}) }
    const filled: string[] = []
    for (const field of spec.fields) {
      if (!field.from || Object.hasOwn(next, field.key)) continue
      // 项目没填课程主题时，标题先用项目名称。
      const value = facts[FACT_KEY[field.from]] ?? (field.from === 'theme' ? facts.name : undefined)
      if (typeof value === 'string' && value.trim()) { next[field.key] = value.trim().slice(0, field.max ?? 200); filled.push(field.key) }
    }
    if (!filled.length) return
    update({ values: { ...state.values, [id]: next } })
    setFilledKeys(filled)
    const timer = setTimeout(() => setFilledKeys([]), 1800)
    return () => clearTimeout(timer)
  }, [id, facts])  // eslint-disable-line react-hooks/exhaustive-deps
  // 换了物料：上一次生成留下的「为什么没用画面方案 / 为什么没带参考图」说的是另一种物料，不再显示。
  useEffect(() => { setInvalid([]); setPlanNote(null); setPlanState(null) }, [id])
  useLayoutEffect(() => { setFix('') }, [id, api.selected?.id])
  const extra = id ? s.extras[id] ?? '' : ''
  const inputKey = JSON.stringify([projectId, id, id && s.sizeIndex[id], id && s.custom[id], id && s.values[id], s.style, s.activityType, extra, s.smart, s.useHero, api.model, api.quality])
  // 输入改变后，旧构思或旧主视觉即使晚到也不能替用户提交生成。
  useLayoutEffect(() => {
    setPreparing(false)
    return () => { pending.current?.abort(); pending.current = null }
  }, [inputKey])

  // 自定义创建：不渲染我们的表单，data-mode 让样式把原来的生成面板显示出来。
  if (!material || !spec || !id) return <div className="yx-ms-panel" data-mode="custom" />

  const values = s.values[id] ?? {}
  const picked = s.sizeIndex[id] ?? defaultSizeIndex(material)
  const custom = s.custom[id] ?? { w: '', h: '', unit: material.sizes[0]!.unit }
  const size = currentSize(s, material)
  const setValue = (key: string, value: string) => { update({ values: { ...s.values, [id]: { ...values, [key]: value } } }); if (invalid.includes(key)) setInvalid(invalid.filter(k => k !== key)) }

  const missingKeys = spec.fields.filter(f => f.required && !(values[f.key] ?? '').trim()).map(f => f.key)
  // 插件的比例表是「渠道级」的，下拉里却能换模型：先按当前模型过滤，再吸附，
  // 免得条幅、手环这类超宽物料吸到一个会被上游 400 拒绝的比例。
  const usableRatios = ratiosForModel(api.ratios, api.model, capabilities)
  const model = size ? nearestRatio(size, usableRatios) : null
  const caveat = model ? caveatFor(model.value, api.model, capabilities) : null
  const ready = Boolean(size) && missingKeys.length === 0
  const projectSpec = visual?.spec ?? null
  const hero = visual?.hero ?? null
  const canReference = api.canReference !== false
  // 画面方案只对「同样的输入」有效：换了物料、尺寸、填写内容或风格，就重新构思。
  const currentPlan = planState?.key === inputKey ? planState.plan : null
  // 表单对应清单上的哪一行：只有这一行确实是当前这种物料时才算数。
  const opened = sheetSnap.sheet?.items.find(item => item.rowId === sheetSnap.activeRowId)
  const activeRow = sheetSnap.projectId === projectId && opened && opened.supported && opened.materialId === id ? opened : null
  /** 这一行里哪些内容是助手填的（不是项目资料、也不是用户填的）：生成前请用户看一眼。 */
  const agentFilled = activeRow ? spec!.fields.filter(f => activeRow.sources?.[f.key] === 'agent' && values[f.key] === activeRow.values?.[f.key]).map(f => f.label) : []
  const sheetForm = (): SheetForm => ({ materialId: id, picked, size: size!, values, style: s.style, extra })
  const promptInput = { materialId: id, size: size!, values, style: s.style, extra, ...(model && !model.exact ? { canvasRatio: model.value } : {}) }
  const prompt = ready ? buildPrompt({ ...promptInput, visualSpec: projectSpec, scenePlan: currentPlan }) : ''
  const cost = price?.[api.model]

  // 相同提示词可能被多个项目复用，不能把相同文字当作图片归属证明。
  const selected = api.selected?.projectId === projectId ? api.selected : null
  const shown = selected ? findGeneration(storage, selected.prompt, KNOWN) : null

  const mm = size?.unit === 'cm' ? 10 : 1
  const bw = (size?.w ?? 0)*mm, bh = (size?.h ?? 0)*mm
  const bannerReason = !size || size.unit==='px' || bw < 3000 || bh<=0 || bh>1000 ||
    (bw>10000 && !(bw===12000 && bh===1000)) || bw/bh<5 || bw/bh>12
    ? '请选择 3 至 10 米或 12 米 × 1 米条幅，高度最多 1 米，宽高比 5∶1 至 12∶1。'
    : !values.title?.trim() || !values.organization?.trim() || !values.date?.trim()
    ? '请填写主标题、学校或机构名称和日期。'
    : activeRow?.press?.active ? '请先等待当前制版完成或停止任务。' : ''
  const run = async (banner = false, file?: Blob) => {
    if (banner && (bannerReason || !activeRow || !projectId || sheetBusy)) return
    if (banner && !file && (api.model!==bannerModel || !bannerRatio(usableRatios) || cost===undefined)) return
    if (signal.aborted || busy || pending.current || lock.current || visualLoading || heroBusy || specBusy) return
    if (activeRow && activeRow.revision !== sheetSnap.openedRevision) {
      setPlanNote('这行物料已经更新，请重新打开清单行核对后再生成。')
      return
    }
    // 没填完：不弹说明文字，直接把没填的框标红并把光标放进去。
    if (!ready) {
      setInvalid(size ? missingKeys : [...missingKeys, '__size'])
      const target = form.current?.querySelector<HTMLElement>(size ? `[data-field="${missingKeys[0]}"] input, [data-field="${missingKeys[0]}"] select, [data-field="${missingKeys[0]}"] textarea` : '[data-field="__size"] input')
      target?.focus()
      return
    }
    if (!file && (!api.configured || readingCaps || (!banner && caveat?.kind === 'rejects'))) return
    track('ui.generate_click', projectId, { materialId: id, fromSheet: activeRow !== null, smart: s.smart })
    const controller = pending.current = new AbortController()
    const abort = () => controller.abort()
    signal.addEventListener('abort', abort, { once: true })
    const current = () => !controller.signal.aborted && pending.current === controller && workspace.getSnapshot().state.materialId === id
      && sheets.getSnapshot().activeRowId === sheetSnap.activeRowId
    setPreparing(true)
    try {
      // 这一步只是「构思」：模型失败、超时、输出不合格都退回固定模板，并把原因记下来给用户看。
      const notes: string[] = []
      let scenePlan: ScenePlan | null = null
      let spec = projectSpec
      if (!banner && s.smart) {
        if (!projectId) notes.push('还没有选择项目，这次按固定模板生成。')
        else if (planState?.key === inputKey && planState.edited) scenePlan = planState.plan
        else {
          try {
            const result = await requestScenePlan(projectId, { brief: materialBrief(id, size!, values), values, style: s.style, activityType: s.activityType, extra }, controller.signal)
            if (!current()) return
            if (result.spec) { spec = result.spec; setVisual(current => ({ spec: result.spec!, hero: current?.hero ?? null })) }
            if (result.plan) { scenePlan = result.plan; setPlanState({ key: inputKey, plan: result.plan, edited: false }) }
            else notes.push(`${result.reason ?? '画面构思没有成功'}，这次按固定模板生成。`)
          } catch (error) {
            if (!current()) return
            notes.push(`画面构思没有成功（${(error as Error).message}），这次按固定模板生成。`)
          }
        }
      }
      // 有项目主视觉时把它作为参考图一起发出去；读不到就退回纯文字描述，并说明。
      let reference: File | undefined
      if (!banner && id !== 'keyvisual' && s.useHero && hero && canReference) {
        try {
          const blob = await fetchHeroBlob(hero, controller.signal)
          reference = new File([blob], 'key-visual.png', { type: blob.type || 'image/png' })
        } catch (error) { notes.push(`${(error as Error).message}，这次不带参考图。`) }
      }
      if (!current()) return
      setPlanNote(notes.length ? notes.join(' ') : null)
      // 发给生图模型的这一段由后端拼：和 Agent 用的是同一个入口。拿不到就不生成，不退回本地拼的那份。
      // 表单属于清单上的一行时：先把表单内容写回这一行，再按这一行拼——清单上记的和发出去的是同一份。
      let built: { prompt: string; aspectRatio: string; visualSpecRevision: number | null }
      try {
        if (activeRow && projectId) {
          if (banner) {
            setBannerInput(undefined)
            setBannerRequest(undefined)
            if (!file && await unitPrice(bannerModel,controller.signal)!==cost) throw Error('积分单价已变化，请刷新后核对')
            if (!current()) return
          }
          // 用户自己点生成，就是确认要做这一种。
          let { item } = await patchSheetItem(projectId, activeRow.rowId, sheetPatchFromForm(activeRow, sheetForm()), controller.signal)
          if (!current()) return
          if (!item.confirmed) item = (await confirmSheetItem(projectId, item.rowId, controller.signal, fetch, item.revision)).item
          if (!current()) return
          if (banner && file) {
            sheets.put(projectId,item,activeRow.revision)
            setBannerInput({rowId:item.rowId,revision:item.revision!,blob:file})
            return
          }
          const reply = await sheetItemPrompt(projectId, item.rowId, {
            expectedRevision: item.revision, ...(banner ? { bannerLayout: true } : {}),
            ...(api.model ? { model: api.model } : {}), ...(usableRatios.length ? { ratios: usableRatios } : {}), ...(scenePlan ? { scenePlan } : {}),
          }, controller.signal)
          if (!current()) return
          sheets.put(projectId, reply.item, activeRow.revision)
          if (banner) {
            if (!reply.bannerLayout || reply.aspectRatio!==bannerRatio(usableRatios) || reply.item.rowId!==item.rowId || reply.item.revision===undefined)
              throw Error('当前服务未返回独立排版方案，请刷新后重试')
            setBannerRequest({rowId:item.rowId,revision:reply.item.revision,prompt:reply.prompt,before:selected?.id})
          }
          built = reply
        } else {
          built = await requestStudioPrompt(studioPromptBody({
            materialId: id, picked, size: size!, values, style: s.style, extra, projectId, model: api.model, ratios: usableRatios, scenePlan,
          }), controller.signal)
        }
      } catch (error) {
        if ((error as Error).name === 'AbortError') return
        if (current()) setPlanNote(`没有生成：${(error as Error).message}`)
        // 清单上这一行可能刚被别人（或助手）改过：重读，让用户看到最新内容再决定。
        if (activeRow) void sheets.reload()
        return
      }
      if (!current()) return
      lock.current = true
      setAwaitingHost(true)
      submittedMaterial.current = id
      api.generate(built.prompt, built.aspectRatio, { count: 1, projectId, reference })
      rememberGeneration(storage, built.prompt, formOf(s), Date.now(), built.visualSpecRevision ?? spec?.revision ?? null)
    } catch {
      lock.current = false
      setAwaitingHost(false)
      if (current()) setPlanNote('未能提交，请查看历史记录，确认后再试。')
    } finally {
      signal.removeEventListener('abort', abort)
      if (pending.current === controller) {
        pending.current = null
        setPreparing(false)
      }
    }
  }
  const addToSheet = async () => {
    if (signal.aborted || !projectId || !size || sheetBusy || busy) return
    setSheetBusy(true)
    try {
      const { added, sheet } = await addSheetItems(projectId, [sheetAddFromForm(sheetForm())], signal)
      if (signal.aborted) return
      sheets.replace(sheet)
      sheets.open(added[0]?.rowId ?? null)
      setPlanNote(null)
    } catch (error) {
      if (!signal.aborted) setPlanNote(`没有加入清单：${(error as Error).message}`)
    } finally { setSheetBusy(false) }
  }
  const reopenRow = async () => {
    if (signal.aborted || !projectId || !activeRow || sheetBusy || busy) return
    if (activeRow.revision !== sheetSnap.openedRevision) {
      setPlanNote('这行物料已经更新，请重新打开清单行核对后再撤回。')
      return
    }
    setSheetBusy(true)
    try {
      const { item } = await reopenSheetItem(projectId, activeRow.rowId, activeRow.revision ?? 0, signal)
      if (!signal.aborted) sheets.put(projectId, item, activeRow.revision)
    } catch (error) {
      if (!signal.aborted) { setPlanNote(`没有撤回：${(error as Error).message}`); void sheets.reload() }
    } finally { setSheetBusy(false) }
  }
  const refine = () => {
    const text = fix.trim()
    if (signal.aborted || !text || busy || pending.current || lock.current || !selected || !api.configured) return
    lock.current = true
    setAwaitingHost(true)
    try {
      submittedMaterial.current = id
      api.refine(text, { count: 1, projectId })
      setFix('')
    } catch {
      lock.current = false
      setAwaitingHost(false)
      setPlanNote('修改未能提交，请查看历史记录，确认后再试。')
    }
  }
  const createSpec = async () => {
    if (signal.aborted || visualLoading || !projectId || busy || specBusy) return
    setSpecBusy(true); setSpecError(null)
    try {
      const result = await generateSpec(projectId, signal)
      if (signal.aborted) return
      if (result.spec) setVisual(current => ({ spec: result.spec!, hero: current?.hero ?? null }))
      else setSpecError(result.reason ?? '视觉规范没有生成成功')
    } catch (error) { setSpecError((error as Error).message) } finally { setSpecBusy(false) }
  }
  const editSpec = async (fields: VisualSpecFields) => {
    if (signal.aborted || !projectId || !projectSpec || busy || specBusy) return
    setSpecBusy(true); setSpecError(null)
    try {
      const { spec: saved } = await saveSpec(projectId, projectSpec.revision, fields, signal)
      if (signal.aborted) return
      setVisual(current => ({ spec: saved, hero: current?.hero ?? null }))
      setEditingSpec(false)
    } catch (error) { setSpecError((error as Error).message) } finally { setSpecBusy(false) }
  }
  const makeHero = async () => {
    if (signal.aborted || visualLoading || !projectId || !selected || !api.selectedBlob || busy || heroBusy) return
    setHeroBusy(true); setHeroNote(null)
    try {
      const blob = await api.selectedBlob()
      if (signal.aborted) return
      if (!blob) throw new Error('画布上还没有图')
      // 素材中心按文件内容校验类型，只收 PNG / JPEG；别的格式如实说明，不悄悄转码。
      if (!/^image\/(png|jpeg)$/.test(blob.type)) throw new Error(`这张图是 ${blob.type || '未知格式'}，素材中心只收 PNG / JPEG，暂时不能设为项目主视觉`)
      const asset = await uploadImage(blob, `项目主视觉-${Date.now()}.png`, projectId, signal)
      if (signal.aborted) return
      const { hero: saved } = await setHero(projectId, asset.id, signal)
      if (signal.aborted) return
      setVisual(current => ({ spec: current?.spec ?? null, hero: saved }))
      setHeroNote({ text: '已设为项目主视觉。以后生成其他物料时会参考它。', bad: false })
    } catch (error) { setHeroNote({ text: (error as Error).message, bad: true }) } finally { setHeroBusy(false) }
  }
  const dropHero = async () => {
    if (signal.aborted || !projectId || busy || heroBusy) return
    setHeroBusy(true); setHeroNote(null)
    try {
      await clearHero(projectId, signal)
      if (signal.aborted) return
      setVisual(current => ({ spec: current?.spec ?? null, hero: null }))
    } catch (error) { setHeroNote({ text: (error as Error).message, bad: true }) } finally { setHeroBusy(false) }
  }
  // 只载入本项目这张图对应的填写内容。
  const shownDiffers = selected && shown !== null && selected.prompt !== prompt
  const hasResult = selected !== null
  // 成品比例和生成比例不一致时要说清楚；当前模型还会把这个比例改掉（flare 压超宽）时也说出来。
  const ratioNote = caveat?.kind === 'rejects' ? caveat.reason : size && model && !model.exact
    ? `模型没有 ${ratioLabel(size)} 这个比例，将按 ${model.value} 请求，并要求${paddingEdges(size, model.value)}留白${caveat?.kind === 'distorts' ? `；注意：${caveat.reason}` : ''}`
    : caveat ? `注意：${caveat.reason}` : ''
  // 改了视觉规范之后，之前生成的图不自动重做，只如实标出来。
  const staleNote = shown && projectSpec && shown.specRevision !== projectSpec.revision
    ? shown.specRevision === null
      ? `这张图没有用视觉规范（固定模板），当前规范是 v${projectSpec.revision}；不会自动重做。`
      : `这张图按旧规范（v${shown.specRevision}）生成，当前规范是 v${projectSpec.revision}；不会自动重做。`
    : ''
  const projectName = projectId && typeof facts?.name === 'string' ? facts.name : null

  return <div className="yx-ms-panel" data-mode="material" onKeyDown={e => {
    if(e.currentTarget.closest('.dsh-ig-workbench-grid')?.querySelector('.inkArt39[data-section=spec]'))return
    if (e.key !== 'Enter' || !(e.ctrlKey || e.metaKey)) return
    e.stopPropagation()
    if (e.nativeEvent.isComposing) return
    e.preventDefault()
    if (!e.repeat && !e.altKey && !editingSpec && !(e.target as HTMLElement).closest('button, .yx-ms-fix')) void run()
  }}>
    <div className="yx-ms-panel-scroll" ref={form}>
      <div className="artVisual39" style={{display:'contents'}}>
      {editingSpec && projectSpec
        ? <SpecEditor spec={projectSpec} busy={specBusy || busy || visualLoading} error={specError} onSave={editSpec} onCancel={() => { setEditingSpec(false); setSpecError(null) }} />
        : <ProjectHeader projectName={projectName} spec={projectSpec} busy={specBusy || busy || visualLoading} onEdit={() => { setSpecError(null); setEditingSpec(true) }} onCreate={createSpec} />}
      {specError && !editingSpec && <p className="yx-ms-error" role="alert">{specError}</p>}

      </div>
      {projectId && id==='banner' && !activeRow && <p className="yx-ms-hint">要用 GPT Image 2.6 独立排字并制作印刷 PDF，请先加入物料清单。</p>}
      {projectId && id==='banner' && activeRow?.artworkEnabled && !activeRow.assetId &&
        <BannerStudio key={activeRow.rowId} projectId={projectId} row={activeRow} api={api} signal={signal}
          reason={bannerReason} busy={busy || sheetBusy || readingCaps || visualLoading || heroBusy || specBusy}
          price={price?.[bannerModel]} request={bannerRequest} input={bannerInput}
          clear={() => {setBannerRequest(undefined); setBannerInput(undefined)}} start={file => void run(true, file)} />}
      {projectId && activeRow?.artworkEnabled && <ArtworkPanel key={JSON.stringify([projectId,activeRow.rowId,activeRow.revision,selected?.id])}
        projectId={projectId} row={activeRow} readCanvas={selected && !busy ? api.selectedBlob : undefined} />}
      {projectId && activeRow?.artworkEnabled && !busy && <PrintExisting key={JSON.stringify([projectId,activeRow.rowId,activeRow.revision])} projectId={projectId} row={activeRow} signal={signal}/>}
      {shownDiffers && <button type="button" className="yx-ms-restore" onClick={() => update(applyGeneration(s, shown))}>载入这张图的内容</button>}

      <div className={`yx-ms-field${invalid.includes('__size') ? ' is-invalid' : ''}`} data-field="__size">
        <span>目标尺寸{ratioNote && <i className="yx-ms-note" title={ratioNote} aria-label={ratioNote}><Info size={12} /></i>}</span>
        <select aria-label="尺寸" value={String(picked)} onChange={e => update({ sizeIndex: { ...s.sizeIndex, [id]: e.target.value === 'custom' ? 'custom' : Number(e.target.value) } })}>
          {material.sizes.map((option, index) => <option key={index} value={index}>{sizeLabel(option)}</option>)}
          <option value="custom">自定义</option>
        </select>
        {size && <p className="yx-ms-hint">{ratioNote && <>{ratioNote}。<br /></>}
          {size.unit === 'px' ? '按目标比例构图，实际像素以出图为准。' : '按成品比例构图，送印前请核对分辨率和裁切。'}
          {selected?.width && selected?.height ? <> 当前图：{selected.width} × {selected.height} px</> : null}
        </p>}
        {size?.unit === 'px' && selected?.width && selected.height && api.selectedBlob && !busy
          ? <PixelDownload key={JSON.stringify([selected.id, id, size.w, size.h])} name={material.name} read={api.selectedBlob} signal={signal}
              source={{ width: selected.width, height: selected.height }} target={{ width: size.w, height: size.h }} />
          : null}
        {picked === 'custom' && <div className="yx-ms-custom-size">
          <input inputMode="decimal" aria-label="宽" placeholder="宽" value={custom.w} onChange={e => update({ custom: { ...s.custom, [id]: { ...custom, w: e.target.value.replace(/[^\d.]/g, '') } } })} />
          <span>×</span>
          <input inputMode="decimal" aria-label="高" placeholder="高" value={custom.h} onChange={e => update({ custom: { ...s.custom, [id]: { ...custom, h: e.target.value.replace(/[^\d.]/g, '') } } })} />
          <select aria-label="单位" value={custom.unit} onChange={e => update({ custom: { ...s.custom, [id]: { ...custom, unit: e.target.value as SizeUnit } } })}>
            {(material.digitalOnly ? ['px'] : ['cm', 'mm']).map(unit => <option key={unit} value={unit}>{unit}</option>)}
          </select>
        </div>}
      </div>

      {spec.fields.map(field => <Field key={field.key} field={field} value={values[field.key] ?? ''} flash={filledKeys.includes(field.key)} invalid={invalid.includes(field.key)} onChange={v => setValue(field.key, v)} />)}

      <div className="yx-ms-field">
        <span>风格</span>
        <div className="yx-ms-chips" role="radiogroup" aria-label="风格">
          {STYLE_CHOICES.map(choice => <button key={choice.label} type="button" role="radio" aria-checked={!customStyle && s.style === choice.prompt}
            className={!customStyle && s.style === choice.prompt ? 'is-active' : ''} onClick={() => { setCustomStyle(false); update({ style: choice.prompt }) }}>{choice.label}</button>)}
          <button type="button" role="radio" aria-checked={customStyle} className={customStyle ? 'is-active' : ''} onClick={() => { setCustomStyle(true); update({ style: '' }) }}>自定义</button>
        </div>
        {customStyle && <input aria-label="自定义风格" maxLength={80} value={s.style} placeholder="例如：水彩、暖色调" onChange={e => update({ style: e.target.value })} />}
      </div>

      {id === 'keyvisual' && <div className="yx-ms-keyvisual">
        <p className="yx-ms-hint">只画插画，不排标题。设为项目主视觉前，请确认没有误画文字；不直接送印。</p>
        <button type="button" className="yx-ms-btn is-primary" disabled={!selected || !api.selectedBlob || !projectId || heroBusy || busy || visualLoading} onClick={makeHero}>{heroBusy ? '正在设置…' : '设为项目主视觉'}</button>
        {!projectId && <p className="yx-ms-hint">需要先在「项目」页选一个项目。</p>}
        {api.selected && !api.selectedBlob && <p className="yx-ms-hint">当前环境读不到画布上的图，暂时不能设置。</p>}
      </div>}
      {heroNote && <p className={heroNote.bad ? 'yx-ms-error' : 'yx-ms-hint'} role={heroNote.bad ? 'alert' : undefined}>{heroNote.text}</p>}

      <button type="button" className="yx-ms-advanced" aria-expanded={more} onClick={() => setMore(v => !v)}>更多设置{more ? <ChevronDown size={14} /> : <ChevronRight size={14} />}</button>
      {more && <>
        {api.models.length > 1 && <label className="yx-ms-field"><span>模型</span>
          <select value={api.model} onChange={e => api.setModel(e.target.value)}>{api.models.map(m => <option key={m.value} value={m.value}>{m.label}</option>)}</select>
        </label>}
        {api.qualities.length > 1 && <label className="yx-ms-field"><span>画质</span>
          <select value={api.quality} onChange={e => { qualityTouched.current = true; api.setQuality(e.target.value) }}>{api.qualities.map(q => <option key={q.value} value={q.value}>{q.label}</option>)}</select>
        </label>}
        <label className="yx-ms-check">
          <input type="checkbox" checked={s.smart} onChange={e => update({ smart: e.target.checked })} />
          <span>智能构思</span>
        </label>
        <p className="yx-ms-hint">生成前先让文字模型根据项目资料和这种物料的规则写一份画面方案。每次生成会多调用一次文字模型，按平台的文字计费。关掉就按固定模板生成，只带上项目视觉规范。</p>
        {currentPlan && <PlanEditor noText={id === 'keyvisual'} plan={currentPlan} edited={planState!.edited} onChange={next => setPlanState({ key: inputKey, plan: next, edited: true })} />}
        {id !== 'keyvisual' && (hero
          ? <HeroBlock hero={hero} specRevision={projectSpec?.revision ?? null} useHero={s.useHero} canReference={canReference} busy={heroBusy || busy} onToggle={next => update({ useHero: next })} onClear={dropHero} />
          : <p className="yx-ms-hint">还没有项目主视觉：在「项目主视觉」里生成一张并设为项目主视觉后，其他物料会参考它。</p>)}
        <label className="yx-ms-field"><span>补充要求</span>
          <textarea rows={2} maxLength={200} value={extra} onChange={e => update({ extras: { ...s.extras, [id]: e.target.value } })} />
        </label>
        <div className="yx-ms-prompt-bar">
          <button type="button" className="yx-ms-link" disabled={!prompt} onClick={() => setShowPrompt(v => !v)}>{showPrompt ? '收起提示词' : '查看提示词'}</button>
          {showPrompt && prompt && <CopyPromptButton text={prompt} />}
        </div>
        {showPrompt && prompt && <pre className="yx-ms-prompt">{prompt}</pre>}
      </>}
    </div>

    <div className="yx-ms-footer">
      {api.error && errorOwner?.error === api.error && errorOwner.materialId === id && <p className="yx-ms-error" role="alert">{humanizeStudioError(api.error)}</p>}
      {staleNote && <p className="yx-ms-tag">{staleNote}</p>}
      {id !== 'keyvisual' && projectId && (activeRow
        ? <p className="yx-ms-sheet-status" role="status">
            <span>物料清单：{activeRow.stateLabel}{activeRow.addedBy === 'agent' && !activeRow.confirmed ? '（助手提议，点生成即确认）' : ''}</span>
            {agentFilled.length > 0 && <span>助手填的，请核对：{agentFilled.join('、')}</span>}
            {activeRow.state === 'done' && <button type="button" className="yx-ms-link" disabled={sheetBusy || busy} onClick={() => void reopenRow()}>撤回归档</button>}
          </p>
        : <p className="yx-ms-sheet-status">
            <span>这份内容还不在物料清单里</span>
            <button type="button" className="yx-ms-link" disabled={sheetBusy || busy || !size} onClick={() => void addToSheet()}>加入清单</button>
          </p>)}
      {planNote && !api.generating && <p className="yx-ms-warn" role="status">{planNote}</p>}
      {hasResult && !api.generating && <div className="yx-ms-fix">
        <input aria-label="修改这张图" value={fix} maxLength={120} placeholder="改一下：标题再大一点" onChange={e => setFix(e.target.value)}
          onKeyDown={e => {
            if (e.key !== 'Enter') return
            e.stopPropagation()
            if (e.nativeEvent.isComposing) return
            e.preventDefault()
            if (!e.repeat && !e.altKey) refine()
          }} />
        <button type="button" disabled={!fix.trim() || busy || !api.configured} onClick={refine}>修改{cost !== undefined && <> · {cost} 积分</>}</button>
      </div>}
      <div className="yx-ms-actions">
        {api.generating
          ? <button type="button" className="yx-ms-generate is-cancel" onClick={() => api.cancel()}>取消</button>
          : preparing || awaitingHost || visualLoading || readingCaps
            ? <button type="button" className="yx-ms-generate" disabled>{visualLoading || readingCaps ? '正在读取设置…' : awaitingHost ? '正在提交…' : '正在准备画面…'}</button>
            : <button type="button" className="yx-ms-generate" disabled={!api.configured || heroBusy || specBusy || caveat?.kind === 'rejects'} title="Ctrl / ⌘ + Enter" onClick={() => void run()}>
                <Sparkles size={16} />{hasResult ? '换一版' : '生成'}{cost !== undefined && <small>1 张 · {cost} 积分</small>}
              </button>}
        {projectId && id !== 'keyvisual' && <PrintQuick
          key={id}
          projectId={projectId} row={activeRow} form={sheetForm}
          ensureRow={async () => {
            const { added, sheet } = await addSheetItems(projectId, [sheetAddFromForm(sheetForm())], signal)
            if (signal.aborted) return null
            sheets.replace(sheet)
            sheets.open(added[0]?.rowId ?? null)
            return added[0] ?? null
          }}
          selected={selected ? { id: selected.id } : null}
          readCanvas={selected && !busy ? api.selectedBlob : undefined}
          openedRevision={sheetSnap.openedRevision}
          signal={signal} disabled={busy || heroBusy || specBusy} />}
      </div>
    </div>
  </div>
}

function Field({ field, value, flash, invalid, onChange }: { field: FieldSpec; value: string; flash?: boolean; invalid?: boolean; onChange(value: string): void }) {
  const cls = `yx-ms-field${flash ? ' is-flash' : ''}${invalid ? ' is-invalid' : ''}`
  const label = <span>{field.label}{field.required && <i aria-hidden="true"> *</i>}</span>
  if (field.options) return <label className={cls} data-field={field.key}>{label}
    <select value={value} onChange={e => onChange(e.target.value)}><option value="">请选择</option>{field.options.map(o => <option key={o} value={o}>{o}</option>)}</select>
  </label>
  if (field.multiline) return <label className={cls} data-field={field.key}>{label}
    <textarea rows={2} value={value} maxLength={field.max} onChange={e => onChange(e.target.value)} />
  </label>
  return <label className={cls} data-field={field.key}>{label}
    <input value={value} maxLength={field.max} onChange={e => onChange(e.target.value)} />
  </label>
}

declare global { interface Window { __yxStudioSlots?: { Left: typeof MaterialLibrary; Right: typeof MaterialPanel; Canvas: typeof CanvasEmpty } } }

/** 把三个组件交给图像工作台；返回的函数用于卸载。工作台已经打开时会立刻重新渲染。 */
export function registerStudioSlots(): () => void {
  window.__yxStudioSlots = { Left: MaterialLibrary, Right: MaterialPanel, Canvas: CanvasEmpty }
  window.dispatchEvent(new Event('yx-studio-slots'))
  return () => { delete window.__yxStudioSlots; window.dispatchEvent(new Event('yx-studio-slots')) }
}
