/**
 * 图像工作台里和「项目」有关的几块界面：顶部的项目与视觉规范、规范编辑器、
 * 画面方案编辑器、项目主视觉。全部是展示和输入，不自己发请求——请求在 visual.ts。
 *
 * 界面尽量不增加用户要填的东西：默认路径仍然是 选物料 → 内容已填好 → 点生成。
 * 规范和画面方案都可以看、可以改，但不强制；模型失败时这里负责把原因说出来。
 */
import { useState } from 'react'
import { ChevronDown, ChevronRight, Pencil } from 'lucide-react'
import type { ScenePlan, VisualSpec } from './prompts.ts'
import type { VisualHero, VisualSpecFields } from './visual.ts'

/** 颜色写的是色名或带色值的文字（「湿地绿 #2E7D32」）；能取出色值就画色块，取不出就画斜纹。 */
function swatchColor(text: string): string | null {
  const hit = /#[0-9a-fA-F]{6}\b|#[0-9a-fA-F]{3}\b/.exec(text)
  return hit ? hit[0] : null
}

export function Swatch({ color, label }: { color: string; label: string }) {
  const value = swatchColor(color)
  return <i className={`yx-ms-swatch${value ? '' : ' is-unknown'}`} style={value ? { background: value } : undefined} title={`${label}：${color}`} aria-label={`${label}：${color}`} />
}

const splitList = (value: string): string[] => value.split(/[、,，\n]/).map(item => item.trim()).filter(Boolean)

// ── 顶部：当前项目和它的视觉规范 ─────────────────────────────────
export function ProjectHeader({ projectName, spec, onEdit, onCreate, busy }: {
  projectName: string | null
  spec: VisualSpec | null
  onEdit(): void
  onCreate(): void
  busy: boolean
}) {
  if (!projectName) {
    return <div className="yx-ms-project is-empty">
      <p>还没有选择项目：画面不会带上项目资料和视觉规范。</p>
      <p className="yx-ms-hint">在「项目」页选一个项目，再回到这里生成物料。</p>
    </div>
  }
  if (!spec) {
    return <div className="yx-ms-project">
      <div className="yx-ms-project-head"><b title={projectName}>{projectName}</b><span className="yx-ms-chip">未设风格</span></div>
      <p className="yx-ms-hint">首次生成时自动创建，也可<button type="button" className="yx-ms-link" disabled={busy} onClick={onCreate}>现在创建</button>。</p>
    </div>
  }
  return <div className="yx-ms-project">
    <div className="yx-ms-project-head">
      <b title={projectName}>{projectName}</b>
      <span className="yx-ms-version" title={(spec.source === 'ai' ? '自动创建' : '已修改') + ' · 第 ' + spec.revision + ' 版'}>项目风格</span>
      <button type="button" className="yx-ms-icon-btn" title="编辑视觉规范" aria-label="编辑视觉规范" onClick={onEdit}><Pencil size={13} /></button>
    </div>
    <div className="yx-ms-project-spec">
      <Swatch color={spec.primaryColor} label="主色" /><Swatch color={spec.secondaryColor} label="辅色" /><Swatch color={spec.accentColor} label="强调色" />
      <span title={spec.illustrationStyle}>{spec.illustrationStyle}</span>
    </div>
  </div>
}

// ── 视觉规范编辑器 ───────────────────────────────────────────────
export function SpecEditor({ spec, busy, error, onSave, onCancel }: {
  spec: VisualSpec
  busy: boolean
  error: string | null
  onSave(fields: VisualSpecFields): void
  onCancel(): void
}) {
  const [draft, setDraft] = useState({
    primaryColor: spec.primaryColor, secondaryColor: spec.secondaryColor, accentColor: spec.accentColor,
    illustrationStyle: spec.illustrationStyle, coreElements: spec.coreElements.join('、'),
    titleStyle: spec.titleStyle, forbiddenElements: spec.forbiddenElements.join('、'),
  })
  const set = (key: keyof typeof draft, value: string) => setDraft(current => ({ ...current, [key]: value }))
  const field = (label: string, key: keyof typeof draft, multiline = false) => <label className="yx-ms-field"><span>{label}</span>
    {multiline
      ? <textarea rows={2} value={draft[key]} onChange={e => set(key, e.target.value)} />
      : <input value={draft[key]} onChange={e => set(key, e.target.value)} />}
  </label>
  return <div className="yx-ms-spec-edit">
    {field('主色', 'primaryColor')}
    {field('辅色', 'secondaryColor')}
    {field('强调色', 'accentColor')}
    {field('插画风格', 'illustrationStyle', true)}
    {field('核心元素（用「、」隔开）', 'coreElements')}
    {field('标题风格', 'titleStyle', true)}
    {field('禁用元素（用「、」隔开）', 'forbiddenElements')}
    <p className="yx-ms-hint">改了之后，新生成的物料按新规范做；已经生成的图不会自动重做。</p>
    {error && <p className="yx-ms-error" role="alert">{error}</p>}
    <div className="yx-ms-row">
      <button type="button" className="yx-ms-btn is-primary" disabled={busy} onClick={() => onSave({
        primaryColor: draft.primaryColor, secondaryColor: draft.secondaryColor, accentColor: draft.accentColor,
        illustrationStyle: draft.illustrationStyle, coreElements: splitList(draft.coreElements),
        titleStyle: draft.titleStyle, forbiddenElements: splitList(draft.forbiddenElements),
      })}>{busy ? '保存中…' : '保存'}</button>
      <button type="button" className="yx-ms-btn" disabled={busy} onClick={onCancel}>取消</button>
    </div>
  </div>
}

// ── 画面方案：查看和修改 ─────────────────────────────────────────
export function PlanEditor({ plan, edited, noText, onChange }: { plan: ScenePlan; noText?: boolean; edited: boolean; onChange(next: ScenePlan): void }) {
  const [open, setOpen] = useState(false)
  const set = (key: keyof ScenePlan, value: string) => onChange(key === 'coreElements' ? { ...plan, coreElements: splitList(value) } : { ...plan, [key]: value })
  const field = (label: string, key: keyof ScenePlan, multiline = false) => <label className="yx-ms-field"><span>{label}</span>
    {multiline
      ? <textarea rows={2} value={plan[key]} onChange={e => set(key, e.target.value)} />
      : <input value={key === 'coreElements' ? plan.coreElements.join('、') : plan[key]} onChange={e => set(key, e.target.value)} />}
  </label>
  return <div className="yx-ms-plan">
    <button type="button" className="yx-ms-advanced" aria-expanded={open} onClick={() => setOpen(v => !v)}>
      <span>这次的画面方案{edited ? '（已修改）' : ''}</span>{open ? <ChevronDown size={14} /> : <ChevronRight size={14} />}
    </button>
    {open && <>
      <p className="yx-ms-hint">只描述画面，不写要出现在图里的文字。改过之后，下次生成直接用这一份，不再调用文字模型。</p>
      {field('主视觉', 'mainVisual', true)}
      {field('核心元素（用「、」隔开）', 'coreElements')}
      {field('主色', 'primaryColor')}
      {field('辅色', 'secondaryColor')}
      {!noText && field('标题设计方向', 'titleDirection', true)}
      {field('整体氛围', 'mood')}
      {field('一句话风格总结', 'styleSummary')}
    </>}
  </div>
}

// ── 项目主视觉 ───────────────────────────────────────────────────
export function HeroBlock({ hero, specRevision, useHero, canReference, onToggle, onClear, busy }: {
  hero: VisualHero
  specRevision: number | null
  useHero: boolean
  canReference: boolean
  onToggle(next: boolean): void
  onClear(): void
  busy: boolean
}) {
  const stale = specRevision !== null && hero.specRevision !== specRevision
  return <div className="yx-ms-hero">
    <img src={hero.url.startsWith('/study/files/') ? hero.url : `/study/files${hero.url}`} alt="项目主视觉" />
    <div className="yx-ms-hero-body">
      <label className="yx-ms-check">
        <input type="checkbox" checked={useHero && canReference} disabled={!canReference} onChange={e => onToggle(e.target.checked)} />
        <span>参考项目主视觉</span>
      </label>
      {!canReference && <p className="yx-ms-hint">当前生图模型没有图生图模式，这次不带参考图，只按文字描述生成。</p>}
      {stale && <p className="yx-ms-warn">主视觉是按旧规范（v{hero.specRevision}）做的，当前规范是 v{specRevision}；可以在「项目主视觉」里重新做一张。</p>}
      <button type="button" className="yx-ms-link" disabled={busy} onClick={onClear}>取消项目主视觉</button>
    </div>
  </div>
}
