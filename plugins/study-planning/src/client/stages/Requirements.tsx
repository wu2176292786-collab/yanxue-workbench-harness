/** 01 需求采集：每个字段带来源和确认状态；缺失的核心信息单独列出，不补默认值。 */
import { pendingFields } from '../suggestions.ts'
import { Suggestions } from './Suggestions.tsx'
import { useEffect, useRef, useState } from 'react'
import { Check, Sparkles } from 'lucide-react'
import type { FieldSpec, RequirementField } from '../api.ts'
import { SOURCE_LABEL, inputToMinor, minorToInput } from '../format.ts'
import { Chip, SectionHead } from '../parts.tsx'
import type { StudioCtx } from '../Studio.tsx'

const GROUPS: { title: string; keys: string[] }[] = [
  { title: '学校与人数', keys: ['school', 'schoolStage', 'grade', 'students', 'teachers', 'contact'] },
  { title: '时间、地点与主题', keys: ['startDate', 'endDate', 'departure', 'destination', 'theme'] },
  { title: '预算口径', keys: ['budgetPerHead', 'budgetBasis'] },
  { title: '偏好与照护', keys: ['transportPref', 'lodgingPref', 'mealPref', 'specialCare', 'notes'] },
]
const WIDE = new Set(['specialCare', 'notes', 'transportPref', 'lodgingPref', 'mealPref'])

export function RequirementsStage({ ctx }: { ctx: StudioCtx }) {
  const { snap } = ctx
  const ink = typeof window !== 'undefined' && new URLSearchParams(window.location.search).get('ink') !== '0'
  const core = Object.entries(snap.fields).filter(([, spec]) => spec.core)
  const missing = core.filter(([key]) => (snap.requirements[key]?.value ?? null) === null)
  const pending = pendingFields(snap)
  const confirmAll = () => void ctx.patch({ requirements: Object.fromEntries(pending.map(key => [key, { status: 'confirmed' }])) })
  const ask = () => ctx.askAgent(`请帮我整理项目 ${snap.projectId} 的研学需求：从我们的对话和我上传的文件里提取学校、学段年级、师生人数、起止日期、出发地、目的地、课程主题和交通住宿餐饮偏好。只列为需求建议，不直接改表，每项附原文和出处，没有依据的留空，最后把还缺的问题合并问我。`)

  return <section>
    <SectionHead title={ink ? '研学任务书' : '需求采集'} sub={ink ? '填写后自动保存，核对后再确认本环节。' : "提取结果请逐项采用。表中已有的待确认项，你核对后点确认；你自己改的直接算已确认。已确认的学校、年级、人数、日期、目的地和主题会同步到「项目数据」。"}
      right={<button type="button" className="sp-btn" onClick={ask}><Sparkles size={14} />从资料提取需求</button>} />
    {ink ? <div className="sp-ink-brief">
      <strong aria-live="polite">核心信息已填 {core.length - missing.length} / {core.length}</strong>
      {missing.length > 0 && <span>待补齐</span>}
      {missing.map(([key, field]) => <button key={key} type="button" className="sp-btn small"
        disabled={ctx.busy} onClick={e => {
          const input = e.currentTarget.closest('section')?.querySelector<HTMLElement>('#sp-req-' + CSS.escape(key))
          input?.focus({ preventScroll: true })
          input?.scrollIntoView({ block: 'center' })
        }}>{field.label}</button>)}
    </div> : missing.length > 0 && <div className="sp-callout warn">还缺核心信息：{missing.map(([, spec]) => spec.label).join('、')}。补齐后才能确认需求。</div>}
    <Suggestions ctx={ctx} kind="requirement" />
    {pending.length > 0 && <div className="sp-callout">
      <span>有 {pending.length} 项待确认：{pending.map(key => snap.fields[key]!.label).join('、')}</span>
      <button type="button" className="sp-btn small" disabled={ctx.busy} onClick={confirmAll}><Check size={13} />确认表内这几项</button>
    </div>}
    {GROUPS.map(group => <div key={group.title} className="sp-card">
      <h4>{group.title}</h4>
      <div className="sp-fields">
        {group.keys.filter(key => snap.fields[key]).map(key => <ReqField key={key} ctx={ctx} name={key} spec={snap.fields[key]!} field={snap.requirements[key]} wide={WIDE.has(key)} />)}
      </div>
    </div>)}
  </section>
}

function ReqField({ ctx, name, spec, field, wide }: { ctx: StudioCtx; name: string; spec: FieldSpec; field: RequirementField | undefined; wide: boolean }) {
  const server = field?.value ?? null
  const serverText = server === null ? '' : spec.type === 'money' ? minorToInput(server as number) : String(server)
  const [draft, setDraft] = useState(serverText)
  const [error, setError] = useState('')
  // 没保存成功的输入不能被后台刷新冲掉：只有在用户没动过时才跟随服务端的值。
  const dirty = useRef(false)
  useEffect(() => { if (!dirty.current) setDraft(serverText) }, [serverText])

  const commit = async (text: string) => {
    const trimmed = text.trim()
    if (trimmed === serverText) { dirty.current = false; setError(''); return }
    let value: string | number | null = trimmed
    if (trimmed === '') value = null
    else if (spec.type === 'money') {
      const minor = inputToMinor(trimmed)
      if (minor === null) { setError('请输入金额，例如 1500 或 1500.50'); return }
      value = minor
    } else if (spec.type === 'int') {
      if (!/^\d{1,6}$/.test(trimmed)) { setError('请输入整数'); return }
      value = Number(trimmed)
    }
    setError('')
    if (name === 'endDate' && ctx.snap.requirements.startDate?.value && trimmed &&
        trimmed < String(ctx.snap.requirements.startDate.value)) {
      setError('结束日期不能早于开始日期，当天往返可选同一天。')
      return
    }
    if (await ctx.patch({ requirements: { [name]: { value } } })) dirty.current = false
    else setError('该项未保存。请待上次保存完成并核对最新内容后重试。')
  }
  const change = (text: string) => { dirty.current = true; setDraft(text) }
  const id = `sp-req-${name}`
  const filled = server !== null

  return <div className={`sp-field${wide ? ' wide' : ''}`}>
    <label htmlFor={id}>{spec.label}{spec.core && <em title="核心信息"> *</em>}</label>
    {spec.type === 'enum'
      ? <select disabled={ctx.busy} id={id} className="sp-input" value={draft} onChange={e => { change(e.target.value); void commit(e.target.value) }}>
          <option value="">未填</option>
          {spec.options!.map(o => <option key={o.value} value={o.value}>{o.label}</option>)}
        </select>
      : <input id={id} className="sp-input" type={spec.type === 'date' ? 'date' : 'text'} inputMode={spec.type === 'int' ? 'numeric' : spec.type === 'money' ? 'decimal' : undefined}
          value={draft} maxLength={spec.max} placeholder={spec.hint ?? '未填'} aria-invalid={error ? true : undefined}
          onChange={e => change(e.target.value)} onBlur={e => void commit(e.target.value)}
          onKeyDown={e => { if (e.key === 'Enter') (e.target as HTMLInputElement).blur() }} />}
    {name === 'endDate' && !!ctx.snap.requirements.startDate?.value &&
      <button type="button" className="sp-btn small" disabled={ctx.busy} onMouseDown={e => e.preventDefault()}
        onClick={() => { const date = String(ctx.snap.requirements.startDate.value); change(date); void commit(date) }}>当天往返</button>}
    {error && <small className="sp-field-error" role="alert">{error}</small>}
    {filled && field && <div className="sp-field-meta">
      <Chip tone={field.source === 'agent' || field.source === 'document' ? 'blue' : 'gray'} title={field.sourceRef ?? undefined}>{SOURCE_LABEL[field.source] ?? field.source}{field.sourceRef ? ` · ${field.sourceRef}` : ''}</Chip>
      {field.status === 'confirmed'
        ? <button type="button" className="sp-status ok" disabled={ctx.busy} title="点击改回待确认" onClick={() => void ctx.patch({ requirements: { [name]: { status: 'pending' } } })}><Check size={12} />已确认</button>
        : <button type="button" className="sp-status" disabled={ctx.busy} onClick={() => void ctx.patch({ requirements: { [name]: { status: 'confirmed' } } })}>待确认 · 点击确认</button>}
    </div>}
  </div>
}
