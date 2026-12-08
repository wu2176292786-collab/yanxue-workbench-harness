/**
 * 图像工作台里的研学物料库（左）和物料生成面板（右）。
 *
 * 这两个组件由 dsh-image-gen 的工作台直接渲染（挂载点见 deploy/images/harness/patch-image-gen.mjs 第 5 段），
 * 生成仍然走那个插件自己的流程：这里只负责选物料、填内容、拼提示词，然后把提示词和比例交给它。
 * 所以模型选择、积分扣费、画布落图、历史记录都是原来的路径，这里不重复实现。
 */
import { useEffect, useMemo, useState, useSyncExternalStore } from 'react'
import { ChevronDown, ChevronRight, Info, PanelLeftClose, PanelLeftOpen, Plus, Search, Sparkles } from 'lucide-react'
import { MATERIAL_BY_ID, materialsByGroup, ratioLabel, sizeLabel, type MaterialSize, type SizeUnit } from './materials.ts'
import { ACTIVITY_TYPES, MATERIAL_PROMPTS, MODE_LABEL, MODE_NOTE, buildPrompt, fieldRoles, missingFields, nearestRatio, type FieldSpec } from './prompts.ts'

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
  generate(prompt: string, ratio?: string): void
}

// ── 两个组件共享的状态（生成面板收起再展开、切到图库再回来都不丢） ──────────
interface StudioState {
  /** null = 自定义创建：用工作台原来的生成面板。 */
  materialId: string | null
  libraryOpen: boolean
  query: string
  sizeIndex: Record<string, number | 'custom'>
  custom: Record<string, { w: string; h: string; unit: SizeUnit }>
  values: Record<string, Record<string, string>>
  style: string
  activityType: string
  extra: string
}
let state: StudioState = { materialId: 'banner', libraryOpen: true, query: '', sizeIndex: {}, custom: {}, values: {}, style: '', activityType: '', extra: '' }
const listeners = new Set<() => void>()
const update = (patch: Partial<StudioState>) => { state = { ...state, ...patch }; listeners.forEach(fn => fn()) }
const useStudio = () => useSyncExternalStore(fn => { listeners.add(fn); return () => listeners.delete(fn) }, () => state)

const MATERIAL_ICON: Record<string, string> = {
  banner: '🚩', backdrop: '🖼️', flag: '🏳️', handheld: '🪧', rollup: '📜', badge: '🪪', wristband: '➰', certificate: '📃',
  award: '🏅', tentcard: '🔖', handbook: '📘', itinerary: '🗓️', taskcard: '✅', poster: '📰', socialposter: '📱',
}

// ── 左：物料库 ──────────────────────────────────────────────────
export function MaterialLibrary({ api }: { api: StudioApi }) {
  const s = useStudio()
  const [closed, setClosed] = useState<Set<string>>(new Set())
  // 左边换成物料库后，原来的「最近生成」栏默认收起，免得画布被挤没；工具栏上仍然能打开它。
  useEffect(() => { if (!api.recentCollapsed) api.collapseRecent() }, [])  // eslint-disable-line react-hooks/exhaustive-deps
  const sections = useMemo(() => materialsByGroup(s.query), [s.query])

  if (!s.libraryOpen) {
    return <aside className="yx-ms-library is-collapsed" aria-label="研学物料库">
      <button type="button" className="yx-ms-icon-btn" title="展开物料库" onClick={() => update({ libraryOpen: true })}><PanelLeftOpen size={15} /></button>
      {materialsByGroup().flatMap(sec => sec.items).map(m => <button key={m.id} type="button" title={m.name}
        className={`yx-ms-mini${s.materialId === m.id ? ' is-active' : ''}`} onClick={() => update({ materialId: m.id })}>{MATERIAL_ICON[m.id]}</button>)}
      <button type="button" title="自定义创建" className={`yx-ms-mini${s.materialId === null ? ' is-active' : ''}`} onClick={() => update({ materialId: null })}><Plus size={14} /></button>
    </aside>
  }
  return <aside className="yx-ms-library" aria-label="研学物料库">
    <div className="yx-ms-library-head">
      <b>研学物料</b>
      <button type="button" className="yx-ms-icon-btn" title="收起物料库" onClick={() => update({ libraryOpen: false })}><PanelLeftClose size={15} /></button>
    </div>
    <label className="yx-ms-search"><Search size={13} />
      <input value={s.query} placeholder="搜索物料（如：条幅、手环）" aria-label="搜索研学物料" onChange={e => update({ query: e.target.value })} />
    </label>
    <div className="yx-ms-library-scroll">
      {sections.length === 0 && <p className="yx-ms-empty">没有叫「{s.query}」的物料。可以用下面的「自定义创建」。</p>}
      {sections.map(sec => {
        const open = !closed.has(sec.group) || s.query !== ''
        return <div key={sec.group} className="yx-ms-group">
          <button type="button" className="yx-ms-group-head" aria-expanded={open}
            onClick={() => setClosed(prev => { const next = new Set(prev); if (next.has(sec.group)) next.delete(sec.group); else next.add(sec.group); return next })}>
            {open ? <ChevronDown size={13} /> : <ChevronRight size={13} />}{sec.label}
          </button>
          {open && sec.items.map(m => <button key={m.id} type="button" className={`yx-ms-item${s.materialId === m.id ? ' is-active' : ''}`}
            aria-pressed={s.materialId === m.id} onClick={() => update({ materialId: m.id })}>
            <span className="yx-ms-item-icon" aria-hidden="true">{MATERIAL_ICON[m.id]}</span>{m.name}
          </button>)}
        </div>
      })}
    </div>
    <button type="button" className={`yx-ms-custom${s.materialId === null ? ' is-active' : ''}`} onClick={() => update({ materialId: null })}>
      <span className="yx-ms-custom-plus"><Plus size={16} /></span>
      <span><b>自定义创建</b><small>自由填写提示词和比例</small></span>
    </button>
  </aside>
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
  const customSize: MaterialSize | null = Number(custom.w) > 0 && Number(custom.h) > 0 ? { w: Number(custom.w), h: Number(custom.h), unit: custom.unit } : null
  const size: MaterialSize | null = picked === 'custom' ? customSize : material.sizes[picked] ?? material.sizes[0]!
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
    setFactsNote(filled.length ? `已带入：${filled.join('、')}。已经填过的没有覆盖，请核对。` : '项目资料里没有可以带入的内容，或者这些项已经填过了。')
  }

  return <div className="yx-ms-panel" data-mode="material">
    <div className="yx-ms-panel-scroll">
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
        {spec.fields.map(field => <Field key={field.key} field={field} value={values[field.key] ?? ''} onChange={v => setValue(field.key, v)} />)}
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
        <p className="yx-ms-hint">这里不是固定选项。直接写想要的风格、色彩和画面感觉；留空时不会套用默认风格。</p>
      </section>

      <section>
        <button type="button" className="yx-ms-advanced" aria-expanded={advanced} onClick={() => setAdvanced(v => !v)}>高级设置{advanced ? <ChevronDown size={14} /> : <ChevronRight size={14} />}</button>
        {advanced && <>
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
      {api.error && <p className="yx-ms-error" role="alert">{api.error}</p>}
      {blocked && <p className="yx-ms-blocked">{blocked}</p>}
      <button type="button" className="yx-ms-generate" disabled={Boolean(blocked) || api.generating}
        onClick={() => { if (prompt) api.generate(prompt, model?.value) }}>
        <Sparkles size={16} />{api.generating ? '生成中…' : '生成设计'}
      </button>
      <p className="yx-ms-cost">生成会消耗积分，以实际计费为准。画面里的文字由 AI 绘制，可能有错字，请逐字核对。</p>
    </div>
  </div>
}

function Field({ field, value, onChange }: { field: FieldSpec; value: string; onChange(value: string): void }) {
  const label = <span>{field.label}{field.required && <i aria-hidden="true"> *</i>}{field.max && !field.options ? <em>{value.length} / {field.max}</em> : null}</span>
  if (field.options) return <label className="yx-ms-field">{label}
    <select value={value} onChange={e => onChange(e.target.value)}><option value="">请选择</option>{field.options.map(o => <option key={o} value={o}>{o}</option>)}</select>
  </label>
  if (field.multiline) return <label className="yx-ms-field">{label}
    <textarea rows={3} value={value} maxLength={field.max} placeholder={field.placeholder} onChange={e => onChange(e.target.value)} />
  </label>
  return <label className="yx-ms-field">{label}
    <input value={value} maxLength={field.max} placeholder={field.placeholder} onChange={e => onChange(e.target.value)} />
  </label>
}

declare global { interface Window { __yxStudioSlots?: { Left: typeof MaterialLibrary; Right: typeof MaterialPanel } } }

/** 把两个组件交给图像工作台；返回的函数用于卸载。工作台已经打开时会立刻重新渲染。 */
export function registerStudioSlots(): () => void {
  window.__yxStudioSlots = { Left: MaterialLibrary, Right: MaterialPanel }
  window.dispatchEvent(new Event('yx-studio-slots'))
  return () => { delete window.__yxStudioSlots; window.dispatchEvent(new Event('yx-studio-slots')) }
}
