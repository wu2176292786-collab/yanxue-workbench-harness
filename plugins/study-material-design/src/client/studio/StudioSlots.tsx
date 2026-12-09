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
import { fetchCreditPricing, fetchCreditSummary } from '../credits/api.ts'
import { MATERIALS, MATERIAL_BY_ID, materialsByGroup, ratioLabel, sizeLabel, type MaterialSize, type MaterialSpec, type SizeUnit } from './materials.ts'
import { ACTIVITY_TYPES, MATERIAL_PROMPTS, MODE_LABEL, MODE_NOTE, buildPrompt, fieldRoles, missingFields, nearestRatio, type FieldSpec } from './prompts.ts'
import { applyGeneration, findGeneration, formOf, hasDraft, loadState, rememberGeneration, saveState, type StudioState } from './store.ts'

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
  selected: { id: string; prompt: string } | null
  startNew(): void
  generate(prompt: string, ratio?: string): void
}

// ── 共享状态（存在浏览器本地，刷新不丢） ─────────────────────────
const KNOWN = new Set(MATERIALS.map(m => m.id))
const storage = () => { try { return window.localStorage } catch { return undefined } }
let state: StudioState = typeof window === 'undefined' ? loadState(undefined, KNOWN) : loadState(storage(), KNOWN)
const listeners = new Set<() => void>()
let saveTimer: ReturnType<typeof setTimeout> | undefined
const update = (patch: Partial<StudioState>) => {
  state = { ...state, ...patch }
  listeners.forEach(fn => fn())
  clearTimeout(saveTimer)
  saveTimer = setTimeout(() => saveState(storage(), state), 300)
}
const useStudio = () => useSyncExternalStore(fn => { listeners.add(fn); return () => listeners.delete(fn) }, () => state)

const MATERIAL_ICON: Record<string, string> = {
  banner: '🚩', backdrop: '🖼️', flag: '🏳️', handheld: '🪧', rollup: '📜', badge: '🪪', wristband: '➰', certificate: '📃',
  award: '🏅', tentcard: '🔖', handbook: '📘', itinerary: '🗓️', taskcard: '✅', poster: '📰', socialposter: '📱',
}
/** 宽度小于这个值就不摆三栏。 */
const NARROW_WIDTH = 900

/** 选物料（或自定义创建）：切到预览画布并打开设置面板，下一步就在眼前。 */
function pickMaterial(api: StudioApi, materialId: string | null) {
  update({ materialId, view: 'settings', preferInfinite: false })
  api.showPreview()
  api.openPanel()
}

/** 当前物料选中的成品尺寸；自定义尺寸没填完时为 null。 */
function currentSize(s: StudioState, material: MaterialSpec): MaterialSize | null {
  const picked = s.sizeIndex[material.id] ?? 0
  if (picked !== 'custom') return material.sizes[picked] ?? material.sizes[0]!
  const custom = s.custom[material.id]
  return custom && Number(custom.w) > 0 && Number(custom.h) > 0 ? { w: Number(custom.w), h: Number(custom.h), unit: custom.unit } : null
}

// ── 左：物料库（窄宽度下是顶部的选择框和页签） ─────────────────────
export function MaterialLibrary({ api }: { api: StudioApi }) {
  const s = useStudio()
  const root = useRef<HTMLElement>(null)
  const search = useRef<HTMLInputElement>(null)
  const [closed, setClosed] = useState<Set<string>>(new Set())
  const [narrow, setNarrow] = useState(false)
  const [menu, setMenu] = useState(false)
  const sections = useMemo(() => materialsByGroup(s.query), [s.query])
  const current = s.materialId ? MATERIAL_BY_ID.get(s.materialId) : undefined

  // 量工作台的宽度，决定摆三栏还是页签。
  useLayoutEffect(() => {
    const host = root.current?.closest('.dsh-ig-workbench')
    if (!host || typeof ResizeObserver === 'undefined') return
    const observer = new ResizeObserver(entries => setNarrow((entries[0]?.contentRect.width ?? NARROW_WIDTH) < NARROW_WIDTH))
    observer.observe(host)
    return () => observer.disconnect()
  }, [])

  // 把布局状态写到工作台网格上，样式据此显示对应的那一块。
  useLayoutEffect(() => {
    const grid = root.current?.parentElement
    if (!grid) return
    grid.dataset.yxNarrow = narrow ? '1' : '0'
    grid.dataset.yxView = s.view
    grid.dataset.yxMode = s.materialId ? 'material' : 'custom'
    return () => { delete grid.dataset.yxNarrow; delete grid.dataset.yxView; delete grid.dataset.yxMode }
  }, [narrow, s.view, s.materialId])

  // 打开工作台：默认进预览画布并展开设置面板。用户自己切到过无限画布的，尊重他的选择。
  useEffect(() => { if (!state.preferInfinite) { api.showPreview(); api.openPanel() } }, [])  // eslint-disable-line react-hooks/exhaustive-deps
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
    else if (now.selected && now.selected !== prev.current.selected && state.view === 'history') update({ view: 'canvas' })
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
      if (narrow) setMenu(true); else { if (!state.libraryOpen) update({ libraryOpen: true }); requestAnimationFrame(() => search.current?.focus()) }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [narrow])

  const item = (m: MaterialSpec, onPicked?: () => void) => <button key={m.id} type="button" className={`yx-ms-item${s.materialId === m.id ? ' is-active' : ''}`}
    aria-pressed={s.materialId === m.id} title={`${sizeLabel(m.sizes[0]!)} · ${m.delivery}`} onClick={() => { pickMaterial(api, m.id); onPicked?.() }}>
    <span className="yx-ms-item-icon" aria-hidden="true">{MATERIAL_ICON[m.id]}</span><span className="yx-ms-item-name">{m.name}</span>
    {hasDraft(s, m.id) && <i className="yx-ms-draft" title="填过内容" />}
  </button>
  const searchBox = <label className="yx-ms-search"><Search size={13} />
    <input ref={search} value={s.query} placeholder="搜索物料（如：条幅、手环）" aria-label="搜索研学物料" onChange={e => update({ query: e.target.value })}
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
    <span><b>自定义创建</b><small>自由填写提示词和比例</small></span>
  </button>

  if (narrow) {
    const tab = (view: StudioState['view'], label: string) => <button type="button" role="tab" aria-selected={s.view === view} className={s.view === view ? 'is-active' : ''} onClick={() => update({ view })}>{label}</button>
    return <aside ref={root} className="yx-ms-library is-topbar" aria-label="研学物料">
      <div className="yx-ms-topbar">
        <button type="button" className="yx-ms-picker" aria-haspopup="listbox" aria-expanded={menu} onClick={() => setMenu(v => !v)}>
          <span aria-hidden="true">{current ? MATERIAL_ICON[current.id] : '＋'}</span><b>{current ? current.name : '自定义创建'}</b><ChevronDown size={14} />
        </button>
        <div className="yx-ms-viewtabs" role="tablist" aria-label="工作区">{tab('settings', '设置')}{tab('canvas', '画布')}{tab('history', '历史')}</div>
      </div>
      {menu && <>
        <div className="yx-ms-menu-backdrop" onClick={() => setMenu(false)} />
        <div className="yx-ms-menu" role="listbox" aria-label="选择物料">
          {searchBox}
          <div className="yx-ms-menu-scroll">{groups(() => { setMenu(false); update({ query: '' }) })}</div>
          {customButton(() => setMenu(false))}
        </div>
      </>}
    </aside>
  }

  if (!s.libraryOpen) {
    return <aside ref={root} className="yx-ms-library is-collapsed" aria-label="研学物料库">
      <button type="button" className="yx-ms-icon-btn" title="展开物料库" onClick={() => update({ libraryOpen: true })}><PanelLeftOpen size={15} /></button>
      {materialsByGroup().flatMap(sec => sec.items).map(m => <button key={m.id} type="button" title={m.name}
        className={`yx-ms-mini${s.materialId === m.id ? ' is-active' : ''}`} onClick={() => pickMaterial(api, m.id)}>{MATERIAL_ICON[m.id]}</button>)}
      <button type="button" title="自定义创建" className={`yx-ms-mini${s.materialId === null ? ' is-active' : ''}`} onClick={() => pickMaterial(api, null)}><Plus size={14} /></button>
    </aside>
  }
  return <aside ref={root} className="yx-ms-library" aria-label="研学物料库">
    <div className="yx-ms-library-head">
      <b>研学物料</b>
      <button type="button" className="yx-ms-icon-btn" title="收起物料库" onClick={() => update({ libraryOpen: false })}><PanelLeftClose size={15} /></button>
    </div>
    {searchBox}
    <div className="yx-ms-library-scroll">{groups()}</div>
    {customButton()}
  </aside>
}

// ── 中：还没生成时的画布 ────────────────────────────────────────
export function CanvasEmpty({ api }: { api: StudioApi }) {
  const s = useStudio()
  const material = s.materialId ? MATERIAL_BY_ID.get(s.materialId) : undefined
  if (!material) return <div className="yx-ms-stage"><p className="yx-ms-stage-hint">在右侧写提示词、选比例，然后点「生成」。也可以从「历史」里选一张之前的图。</p></div>
  const size = currentSize(s, material)
  const missing = missingFields(material.id, s.values[material.id] ?? {})
  const wide = !size || size.w >= size.h
  return <div className="yx-ms-stage">
    <div className={`yx-ms-artboard${wide ? ' is-wide' : ' is-tall'}`} style={size ? { aspectRatio: `${size.w} / ${size.h}` } : undefined}>
      <span aria-hidden="true">{MATERIAL_ICON[material.id]}</span>
      <b>{material.name}</b>
      <small>{size ? `${size.w} × ${size.h} ${size.unit} · 比例 ${ratioLabel(size)}` : '请先填写宽和高'}</small>
    </div>
    <p className="yx-ms-stage-hint">{missing.length ? `在设置里填写「${missing[0]}」，然后点「生成设计」。` : '内容已填好，点「生成设计」开始。'}</p>
    {!api.panelOpen && <button type="button" className="yx-ms-stage-btn" onClick={() => api.openPanel()}>打开设置面板</button>}
  </div>
}

// ── 右：物料生成面板 ────────────────────────────────────────────
const FACT_KEY: Record<NonNullable<FieldSpec['from']>, string> = { theme: 'theme', school: 'school', date: 'activityDate', location: 'location', audience: 'audience', projectName: 'name' }

export function MaterialPanel({ api }: { api: StudioApi }) {
  const s = useStudio()
  const material = s.materialId ? MATERIAL_BY_ID.get(s.materialId) : undefined
  const spec = s.materialId ? MATERIAL_PROMPTS[s.materialId] : undefined
  const [advanced, setAdvanced] = useState(false)
  const [showPrompt, setShowPrompt] = useState(false)
  const [facts, setFacts] = useState<Record<string, unknown> | null>(null)
  const [factsNote, setFactsNote] = useState('')
  const [filledKeys, setFilledKeys] = useState<string[]>([])
  const [price, setPrice] = useState<Record<string, number> | null>(null)
  const [balance, setBalance] = useState<number | null>(null)
  const scroller = useRef<HTMLDivElement>(null)
  // 报错是哪种物料生成时出的：换了物料就不再显示上一种物料的错误。
  const [errorOwner, setErrorOwner] = useState<{ error: string; materialId: string | null } | null>(null)
  useEffect(() => { setErrorOwner(api.error ? { error: api.error, materialId: state.materialId } : null) }, [api.error])

  // 每张消耗和积分余额：读不到就不显示数字，不猜。生成结束后刷新余额。
  useEffect(() => {
    const controller = new AbortController()
    fetchCreditPricing(controller.signal).then(p => setPrice(Object.fromEntries(p.imageModels.map(m => [m.model, m.creditsPerImage])))).catch(() => {})
    return () => controller.abort()
  }, [])
  useEffect(() => {
    if (api.generating) return
    const controller = new AbortController()
    fetchCreditSummary(controller.signal).then(b => setBalance(b.summary.availableCredits)).catch(() => {})
    return () => controller.abort()
  }, [api.generating])

  useEffect(() => {
    let alive = true
    fetch('/study/api/workspace', { credentials: 'same-origin' }).then(r => (r.ok ? r.json() : null)).then(d => { if (alive && d?.facts) setFacts(d.facts) }).catch(() => {})
    return () => { alive = false }
  }, [])

  // 自定义创建：不渲染我们的表单，data-mode 让样式把原来的生成面板显示出来。
  if (!material || !spec) return <div className="yx-ms-panel" data-mode="custom"><p className="yx-ms-custom-note">自定义创建：下面是原来的生成面板，提示词、比例和参考图都由你自己填。</p></div>

  const id = material.id
  const values = s.values[id] ?? {}
  const picked = s.sizeIndex[id] ?? 0
  const custom = s.custom[id] ?? { w: '', h: '', unit: material.sizes[0]!.unit }
  const size = currentSize(s, material)
  const setValue = (key: string, value: string) => update({ values: { ...s.values, [id]: { ...values, [key]: value } } })

  const roles = fieldRoles(id)
  const missing = missingFields(id, values)
  const model = size ? nearestRatio(size, api.ratios) : null
  const prompt = size && missing.length === 0 ? buildPrompt({ materialId: id, size, values, style: s.style, activityType: s.activityType || undefined, extra: s.extra, ...(model && !model.exact ? { canvasRatio: model.value } : {}) }) : ''
  const blocked = !size ? '请填写宽和高' : missing.length ? `还需要填写：${missing.join('、')}` : !api.configured ? '当前生图模型还没有配置好' : ''

  const fillFromProject = () => {
    if (!facts) { setFactsNote('没有读到当前项目的资料。'); return }
    const next = { ...values }
    const filled: string[] = []
    for (const field of spec.fields) {
      if (!field.from || (next[field.key] ?? '').trim()) continue
      const value = facts[FACT_KEY[field.from]]
      if (typeof value === 'string' && value.trim()) { next[field.key] = value.trim().slice(0, field.max ?? 200); filled.push(field.label) }
    }
    update({ values: { ...s.values, [id]: next } })
    // 带入的输入框闪一下，方便逐项核对。
    setFilledKeys(spec.fields.filter(f => filled.includes(f.label)).map(f => f.key))
    setTimeout(() => setFilledKeys([]), 1800)
    setFactsNote(filled.length ? `已带入：${filled.join('、')}。已经填过的没有覆盖，请核对。` : '项目资料里没有可以带入的内容，或者这些项已经填过了。')
  }

  const cost = price?.[api.model]
  const canGenerate = !blocked && !api.generating && Boolean(prompt)
  const run = () => {
    if (!canGenerate) return
    rememberGeneration(storage(), prompt, formOf(s), Date.now())
    api.generate(prompt, model?.value)
  }
  // 画布上这张图如果是从物料面板生成的，可以把当时的填写内容载回来。
  const shown = api.selected ? findGeneration(storage(), api.selected.prompt, KNOWN) : null
  const shownDiffers = shown !== null && api.selected!.prompt !== prompt
  const sameAsShown = api.selected !== null && api.selected.prompt === prompt

  return <div className="yx-ms-panel" data-mode="material" onKeyDown={e => { if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) { e.preventDefault(); run() } }}>
    <div className="yx-ms-panel-scroll" ref={scroller}>
      {shownDiffers && <div className="yx-ms-restore">
        <span>画布上这张图是用「{MATERIAL_BY_ID.get(shown.materialId)?.name}」的另一组内容生成的。</span>
        <button type="button" className="yx-ms-link" onClick={() => { update(applyGeneration(state, shown)); scroller.current?.scrollTo({ top: 0 }) }}>载入那次的填写内容</button>
      </div>}
      <section>
        <h4>物料类型</h4>
        <div className="yx-ms-type"><span aria-hidden="true">{MATERIAL_ICON[id]}</span><b>{material.name}</b><small>{MODE_LABEL[spec.mode]}</small></div>
        <p className="yx-ms-hint">{MODE_NOTE[spec.mode]}</p>
      </section>

      <section>
        <h4>尺寸设置 <small>宽 × 高</small></h4>
        <div className="yx-ms-tabs" role="tablist">
          <button type="button" role="tab" aria-selected={picked !== 'custom'} onClick={() => update({ sizeIndex: { ...s.sizeIndex, [id]: 0 } })}>常用尺寸</button>
          <button type="button" role="tab" aria-selected={picked === 'custom'} onClick={() => update({ sizeIndex: { ...s.sizeIndex, [id]: 'custom' } })}>自定义尺寸</button>
        </div>
        {picked !== 'custom'
          ? <div className="yx-ms-sizes">{material.sizes.map((option, index) => <button key={index} type="button" aria-pressed={picked === index}
              className={picked === index ? 'is-active' : ''} onClick={() => update({ sizeIndex: { ...s.sizeIndex, [id]: index } })}>{sizeLabel(option)}</button>)}</div>
          : <div className="yx-ms-custom-size">
              <input inputMode="decimal" aria-label="宽" placeholder="宽" value={custom.w} onChange={e => update({ custom: { ...s.custom, [id]: { ...custom, w: e.target.value.replace(/[^\d.]/g, '') } } })} />
              <span>×</span>
              <input inputMode="decimal" aria-label="高" placeholder="高" value={custom.h} onChange={e => update({ custom: { ...s.custom, [id]: { ...custom, h: e.target.value.replace(/[^\d.]/g, '') } } })} />
              <select aria-label="单位" value={custom.unit} onChange={e => update({ custom: { ...s.custom, [id]: { ...custom, unit: e.target.value as SizeUnit } } })}>
                {(material.digitalOnly ? ['px'] : ['cm', 'mm']).map(unit => <option key={unit} value={unit}>{unit}</option>)}
              </select>
            </div>}
        {size && <div className="yx-ms-preview">
          <div className="yx-ms-preview-box"><div style={{ aspectRatio: `${size.w} / ${size.h}`, ...(size.w >= size.h ? { width: '100%' } : { height: '100%' }) }} /></div>
          <p><Info size={12} />成品 {size.w} × {size.h} {size.unit}（比例 {ratioLabel(size)}）</p>
        </div>}
        {size && model && !model.exact && <p className="yx-ms-warn">当前模型没有 {ratioLabel(size)} 这个比例，会按最接近的 {model.value} 生成：成品画面会居中放在画布里，多出来的地方留白，裁掉留白后比例才是对的，清晰度也会比较低。</p>}
        {size && !model && api.ratios.length > 0 && <p className="yx-ms-warn">当前模型的比例选项无法和成品比例对应，会按模型默认比例生成。</p>}
        {material.needsStructure && <p className="yx-ms-hint">这类物料有缝边、夹持或粘贴等结构区域，成品尺寸只是初始规格，下单前需要按厂家模板确认。</p>}
        {material.digitalOnly && <p className="yx-ms-hint">这是手机传播用的数字图，不是印刷品。</p>}
      </section>

      <section>
        <div className="yx-ms-section-head"><h4>内容设置</h4><button type="button" className="yx-ms-link" onClick={fillFromProject}>从当前项目带入</button></div>
        {factsNote && <p className="yx-ms-hint">{factsNote}</p>}
        {spec.fields.map(field => <Field key={field.key} field={field} value={values[field.key] ?? ''} flash={filledKeys.includes(field.key)} onChange={v => setValue(field.key, v)} />)}
        <label className="yx-ms-field"><span>活动类型</span>
          <select value={s.activityType} onChange={e => update({ activityType: e.target.value })}>
            <option value="">不指定</option>{ACTIVITY_TYPES.map(t => <option key={t} value={t}>{t}</option>)}
          </select>
        </label>
        <p className="yx-ms-hint">会画进图里：{roles.drawn.join('、')}。请填准确，AI 会照着写。</p>
        {roles.reserved.length > 0 && <p className="yx-ms-hint">不画、只留出位置：{roles.reserved.join('、')}。这几项 AI 画出来是假的或容易出错，需要后续用真实内容叠加。</p>}
      </section>

      <section>
        <h4>设计风格</h4>
        <label className="yx-ms-field"><span>风格要求<em>{s.style.length} / 80</em></span>
          <textarea rows={2} maxLength={80} value={s.style} placeholder="例如：国潮水墨、未来科技感、手绘自然插画；不填则由 AI 按主题判断" onChange={e => update({ style: e.target.value })} />
        </label>
        <div className="yx-ms-chips" aria-label="风格参考">{['手绘自然插画', '国潮水墨', '简约教育风', '活力卡通'].map(text =>
          <button key={text} type="button" onClick={() => update({ style: text })}>{text}</button>)}</div>
        <p className="yx-ms-hint">点上面的词可以直接填入，也可以自己写风格、色彩和画面感觉；留空时由 AI 按主题判断。</p>
      </section>

      <section>
        <button type="button" className="yx-ms-advanced" aria-expanded={advanced} onClick={() => setAdvanced(v => !v)}>高级设置{advanced ? <ChevronDown size={14} /> : <ChevronRight size={14} />}</button>
        {advanced && <>
          {api.models.length > 1 && <label className="yx-ms-field"><span>生图模型</span>
            <select value={api.model} onChange={e => api.setModel(e.target.value)}>
              {api.models.map(m => <option key={m.value} value={m.value}>{m.label}{price?.[m.value] !== undefined ? `（${price[m.value]} 积分 / 张）` : ''}</option>)}
            </select>
          </label>}
          {api.qualities.length > 1 && <label className="yx-ms-field"><span>画质</span>
            <select value={api.quality} onChange={e => api.setQuality(e.target.value)}>
              {api.qualities.map(q => <option key={q.value} value={q.value}>{q.label}</option>)}
            </select>
          </label>}
          <label className="yx-ms-field"><span>补充要求</span>
            <textarea rows={3} maxLength={200} value={s.extra} placeholder="例如：以蓝色为主色；画面里要有帐篷和营火" onChange={e => update({ extra: e.target.value })} />
          </label>
          <dl className="yx-ms-specs">
            <dt>建议有效 PPI</dt><dd>{material.ppi ?? '不适用'}</dd>
            <dt>交付形态</dt><dd>{material.delivery}</dd>
          </dl>
          <p className="yx-ms-hint">高清输出、出血和印前检查还没有接入。现在生成的是设计稿，分辨率通常不够直接印刷大尺寸物料。</p>
          <button type="button" className="yx-ms-link" disabled={!prompt} onClick={() => setShowPrompt(v => !v)}>{showPrompt ? '收起提示词' : '查看将要发送的提示词'}</button>
          {showPrompt && prompt && <pre className="yx-ms-prompt">{prompt}</pre>}
        </>}
      </section>
    </div>

    <div className="yx-ms-footer">
      {api.error && errorOwner?.error === api.error && errorOwner.materialId === id && <p className="yx-ms-error" role="alert">{api.error}<br /><small>填写的内容都还在，可以直接重试。</small></p>}
      {blocked && !api.generating && <p className="yx-ms-blocked">{blocked}</p>}
      {api.generating
        ? <button type="button" className="yx-ms-generate is-cancel" onClick={() => api.cancel()}>生成中… 点击取消</button>
        : <button type="button" className="yx-ms-generate" disabled={!canGenerate} title="Ctrl / ⌘ + Enter" onClick={run}>
            <Sparkles size={16} />{sameAsShown ? '再生成一张' : '生成设计'}
          </button>}
      <p className="yx-ms-cost">
        {cost !== undefined ? `本次消耗 ${cost} 积分` : '生成会消耗积分'}{balance !== null ? ` · 余额 ${balance}` : ''}{cost !== undefined && balance !== null && balance < cost ? '（余额不足）' : ''}
        <br />画面里的文字由 AI 绘制，可能有错字，请逐字核对。
      </p>
    </div>
  </div>
}

function Field({ field, value, flash, onChange }: { field: FieldSpec; value: string; flash?: boolean; onChange(value: string): void }) {
  const cls = `yx-ms-field${flash ? ' is-flash' : ''}`
  const label = <span>{field.label}{field.required && <i aria-hidden="true"> *</i>}{field.max && !field.options ? <em>{value.length} / {field.max}</em> : null}</span>
  if (field.options) return <label className={cls}>{label}
    <select value={value} onChange={e => onChange(e.target.value)}><option value="">请选择</option>{field.options.map(o => <option key={o} value={o}>{o}</option>)}</select>
  </label>
  if (field.multiline) return <label className={cls}>{label}
    <textarea rows={3} value={value} maxLength={field.max} placeholder={field.placeholder} onChange={e => onChange(e.target.value)} />
  </label>
  return <label className={cls}>{label}
    <input value={value} maxLength={field.max} placeholder={field.placeholder} onChange={e => onChange(e.target.value)} />
  </label>
}

declare global { interface Window { __yxStudioSlots?: { Left: typeof MaterialLibrary; Right: typeof MaterialPanel; Canvas: typeof CanvasEmpty } } }

/** 把三个组件交给图像工作台；返回的函数用于卸载。工作台已经打开时会立刻重新渲染。 */
export function registerStudioSlots(): () => void {
  window.__yxStudioSlots = { Left: MaterialLibrary, Right: MaterialPanel, Canvas: CanvasEmpty }
  window.dispatchEvent(new Event('yx-studio-slots'))
  return () => { delete window.__yxStudioSlots; window.dispatchEvent(new Event('yx-studio-slots')) }
}
