/** 新建 / 编辑监测规则。校验以平台为准：服务端拒绝时原样显示中文原因，不静默修正。 */
import { useEffect, useState, type KeyboardEvent, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { X } from 'lucide-react'
import { errText, radarApi, type FilterSpec, type Rule, type RuleDraft, type Templates } from './api.ts'

/** 与服务端 spec.ts 的 BIDDABLE_NOTICE_TYPES 保持一致——templates 接口下发 defaultNoticeTypes 时以服务端为准。 */
const FALLBACK_BIDDABLE_TYPES = ['采购意向', '招标公告', '竞争性磋商', '竞争性谈判', '询价公告', '单一来源', '更正公告']

const EMPTY_FILTER: FilterSpec = {
  regions: [], includeAny: [], includeAll: [], exclude: [], excludeScope: 'title',
  budgetMinCny: null, budgetMaxCny: null, includeUnknownBudget: true,
  noticeTypes: [...FALLBACK_BIDDABLE_TYPES], minRemainingDays: null, includeUnknownDeadline: true,
}

export const blankDraft = (defaultTypes?: string[]): RuleDraft => ({
  name: '', filter: { ...EMPTY_FILTER, noticeTypes: defaultTypes?.length ? [...defaultTypes] : [...FALLBACK_BIDDABLE_TYPES] },
  schedule: { mode: 'daily', time: '09:00' }, notification: { mode: 'instant' }, enabled: true,
})

function TagInput({ value, onChange, placeholder, tone, suggestions = [] }: {
  value: string[]; onChange: (next: string[]) => void; placeholder: string; tone?: 'ex'; suggestions?: readonly string[]
}) {
  const [text, setText] = useState('')
  const add = (raw: string) => {
    const words = raw.split(/[,，、;；\n]/).map(w => w.trim()).filter(Boolean)
    if (words.length) onChange([...value, ...words.filter(w => !value.includes(w))])
    setText('')
  }
  const onKey = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'Enter' || e.key === ',' || e.key === '，') { e.preventDefault(); add(text) }
    if (e.key === 'Backspace' && !text && value.length) onChange(value.slice(0, -1))
  }
  const rest = suggestions.filter(s => !value.includes(s))
  return <>
    <div className="rd-taginput">
      {value.map(w => <span key={w} className={`rd-pill${tone ? ` ${tone}` : ''}`}>{w}<button type="button" aria-label={`移除 ${w}`} onClick={() => onChange(value.filter(x => x !== w))}><X size={12} /></button></span>)}
      <input value={text} placeholder={value.length ? '' : placeholder} onChange={e => setText(e.target.value)} onKeyDown={onKey} onBlur={() => text && add(text)} />
    </div>
    {rest.length > 0 && <div className="rd-suggest">{rest.slice(0, 14).map(s => <button key={s} type="button" onClick={() => onChange([...value, s])}>+ {s}</button>)}</div>}
  </>
}

function Field({ label, hint, children }: { label: string; hint?: string; children: ReactNode }) {
  return <div className="rd-field"><span className="rd-label">{label}</span>{children}{hint && <small>{hint}</small>}</div>
}

const toWan = (yuan: number | null) => yuan === null ? '' : String(yuan / 10_000)
const fromWan = (text: string) => text.trim() === '' ? null : Math.round(Number(text) * 10_000 * 100) / 100

export function RuleEditor({ rule, templates, minIntervalHours, onClose, onSaved }: {
  rule: Rule | null
  templates: Templates | null
  minIntervalHours: number
  onClose: () => void
  onSaved: (rule: Rule) => void
}) {
  const [draft, setDraft] = useState<RuleDraft>(() => rule
    ? { name: rule.name, filter: { ...EMPTY_FILTER, ...rule.filter }, schedule: rule.schedule, notification: { mode: rule.notification.mode }, enabled: rule.enabled }
    : blankDraft(templates?.defaultNoticeTypes))
  const [budgetMin, setBudgetMin] = useState(toWan(draft.filter.budgetMinCny))
  const [budgetMax, setBudgetMax] = useState(toWan(draft.filter.budgetMaxCny))
  const [picked, setPicked] = useState<string | null>(null)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')
  useEffect(() => {
    const onKey = (e: globalThis.KeyboardEvent) => { if (e.key === 'Escape') onClose() }
    document.addEventListener('keydown', onKey)
    return () => document.removeEventListener('keydown', onKey)
  }, [onClose])

  const f = draft.filter
  const setFilter = (patch: Partial<FilterSpec>) => setDraft(d => ({ ...d, filter: { ...d.filter, ...patch } }))
  const library = templates?.keywords ?? []
  const keywordPool = library.filter(g => g.group !== '默认排除候选' && g.group !== '采购主体').flatMap(g => g.words)
  const excludePool = library.find(g => g.group === '默认排除候选')?.words ?? []

  const applyTemplate = (id: string) => {
    const t = templates?.templates.find(x => x.id === id)
    if (!t) return
    setPicked(id)
    setDraft(d => ({ ...d, name: d.name || t.name, filter: { ...t.filter, regions: d.filter.regions } }))
    setBudgetMin(toWan(t.filter.budgetMinCny)); setBudgetMax(toWan(t.filter.budgetMaxCny))
  }

  const save = async () => {
    setSaving(true); setError('')
    try {
      const body: RuleDraft = { ...draft, filter: { ...f, budgetMinCny: fromWan(budgetMin), budgetMaxCny: fromWan(budgetMax) } }
      const res = await radarApi<{ rule: Rule }>(rule ? `rules/${encodeURIComponent(rule.ruleId)}` : 'rules', body)
      onSaved(res.rule)
    } catch (e) {
      setError(errText(e))
    } finally {
      setSaving(false)
    }
  }

  const s = draft.schedule
  const intervalOptions = [2, 4, 6, 8, 12, 24].filter(h => h >= minIntervalHours)
  return createPortal(<div className="rd-overlay center" role="presentation" onMouseDown={e => { if (e.target === e.currentTarget) onClose() }}>
    <div className="rd-modal" role="dialog" aria-modal="true" aria-label={rule ? '编辑监测' : '新建监测'}>
      <div className="rd-pane-head">
        <div style={{ flex: 1 }}><h2>{rule ? '编辑监测' : '新建监测'}</h2><small className="rd-muted">设置地区、关键词和执行周期，平台按北京时间定时检索招投标公告并推送到站内。</small></div>
        <button type="button" className="rd-iconbtn" aria-label="关闭" onClick={onClose}><X size={18} /></button>
      </div>
      <div className="rd-pane-body">
        <div className="rd-form">
          {!rule && templates && <Field label="从行业模板开始（可选）">
            <div className="rd-templates">{templates.templates.map(t => <button key={t.id} type="button" className="rd-template" aria-pressed={picked === t.id} onClick={() => applyTemplate(t.id)}>
              <b>{t.name}</b><small>{t.description}</small></button>)}</div>
          </Field>}
          <Field label="监测名称"><input className="rd-input" value={draft.name} maxLength={40} placeholder="例如：天津中小学研学项目" onChange={e => setDraft(d => ({ ...d, name: e.target.value }))} /></Field>
          <Field label="监测地区" hint="省、市或区县，可多选；留空表示不限地区。回车或逗号确认。">
            <TagInput value={f.regions} onChange={regions => setFilter({ regions })} placeholder="例如：天津、河北石家庄" />
          </Field>
          <Field label="关键词（任一匹配）" hint="标题、摘要或采购单位中出现任意一个即命中。">
            <TagInput value={f.includeAny} onChange={includeAny => setFilter({ includeAny })} placeholder="例如：研学旅行、劳动教育" suggestions={keywordPool} />
          </Field>
          <Field label="必含词（全部匹配，可选）">
            <TagInput value={f.includeAll} onChange={includeAll => setFilter({ includeAll })} placeholder="例如：服务" />
          </Field>
          <Field label="排除词" hint="出现即不推送。默认只看标题，避免服务类招标因正文里的设备条款被误排除。">
            <TagInput value={f.exclude} onChange={exclude => setFilter({ exclude })} placeholder="例如：道路施工" tone="ex" suggestions={excludePool} />
            <div className="rd-seg" role="group" aria-label="排除范围">
              <button type="button" aria-pressed={f.excludeScope === 'title'} onClick={() => setFilter({ excludeScope: 'title' })}>只看标题</button>
              <button type="button" aria-pressed={f.excludeScope === 'all'} onClick={() => setFilter({ excludeScope: 'all' })}>标题 + 正文摘要</button>
            </div>
          </Field>
          <Field label="预算范围（万元）">
            <div className="rd-row">
              <input className="rd-input" inputMode="decimal" placeholder="最低，不限" value={budgetMin} onChange={e => setBudgetMin(e.target.value)} />
              <input className="rd-input" inputMode="decimal" placeholder="最高，不限" value={budgetMax} onChange={e => setBudgetMax(e.target.value)} />
            </div>
            <label className="rd-check"><input type="checkbox" checked={f.includeUnknownBudget} onChange={e => setFilter({ includeUnknownBudget: e.target.checked })} />保留未公布预算的项目</label>
          </Field>
          <Field label="公告类型" hint="默认只收可投标的类型，不含已成交、已终止的公告（需要竞情分析可自行勾选）；全部取消勾选表示不限类型。">
            <div className="rd-suggest">{(templates?.noticeTypes ?? []).map(t => {
              const on = f.noticeTypes.includes(t)
              return <button key={t} type="button" className={on ? 'on' : ''} aria-pressed={on} style={on ? { borderStyle: 'solid', background: '#EAF1FB', fontWeight: 600 } : undefined}
                onClick={() => setFilter({ noticeTypes: on ? f.noticeTypes.filter(x => x !== t) : [...f.noticeTypes, t] })}>{on ? '✓ ' : ''}{t}</button>
            })}</div>
          </Field>
          <Field label="截止条件">
            <div className="rd-row">
              <input className="rd-input" inputMode="numeric" placeholder="至少剩余天数，不限" value={f.minRemainingDays ?? ''}
                onChange={e => setFilter({ minRemainingDays: e.target.value.trim() === '' ? null : Number(e.target.value) })} />
              <label className="rd-check"><input type="checkbox" checked={f.includeUnknownDeadline} onChange={e => setFilter({ includeUnknownDeadline: e.target.checked })} />保留截止日期未公布的项目</label>
            </div>
          </Field>
          <Field label="执行周期（北京时间）" hint={`当前权益最快每 ${minIntervalHours} 小时执行一次。`}>
            <div className="rd-seg" role="group" aria-label="执行周期">
              <button type="button" aria-pressed={s.mode === 'daily'} onClick={() => setDraft(d => ({ ...d, schedule: { mode: 'daily', time: 'time' in d.schedule ? d.schedule.time : '09:00' } }))}>每日</button>
              <button type="button" aria-pressed={s.mode === 'weekly'} onClick={() => setDraft(d => ({ ...d, schedule: { mode: 'weekly', weekdays: [1], time: 'time' in d.schedule ? d.schedule.time : '09:00' } }))}>每周</button>
              <button type="button" aria-pressed={s.mode === 'interval'} onClick={() => setDraft(d => ({ ...d, schedule: { mode: 'interval', everyHours: intervalOptions[0] ?? minIntervalHours } }))}>每隔几小时</button>
            </div>
            {s.mode === 'interval'
              ? <select className="rd-select" style={{ width: 160 }} value={s.everyHours} onChange={e => setDraft(d => ({ ...d, schedule: { mode: 'interval', everyHours: Number(e.target.value) } }))}>
                  {intervalOptions.map(h => <option key={h} value={h}>每 {h} 小时</option>)}
                </select>
              : <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap', alignItems: 'center' }}>
                  {s.mode === 'weekly' && <div className="rd-suggest">{[1, 2, 3, 4, 5, 6, 7].map(day => {
                    const on = s.weekdays.includes(day)
                    return <button key={day} type="button" aria-pressed={on} style={on ? { borderStyle: 'solid', background: '#EAF1FB', fontWeight: 600 } : undefined}
                      onClick={() => setDraft(d => d.schedule.mode === 'weekly' ? { ...d, schedule: { ...d.schedule, weekdays: on ? d.schedule.weekdays.filter(x => x !== day) : [...d.schedule.weekdays, day].sort() } } : d)}>
                      周{'一二三四五六日'[day - 1]}</button>
                  })}</div>}
                  <input className="rd-input" type="time" style={{ width: 130 }} value={s.time} onChange={e => setDraft(d => 'time' in d.schedule ? { ...d, schedule: { ...d.schedule, time: e.target.value } } : d)} />
                </div>}
          </Field>
          <Field label="通知方式" hint="站内消息。延期、更正等实质变更始终单独提醒；邮件、企业微信、飞书后续接入。">
            <div className="rd-seg" role="group" aria-label="通知方式">
              <button type="button" aria-pressed={draft.notification.mode === 'instant'} onClick={() => setDraft(d => ({ ...d, notification: { mode: 'instant' } }))}>每条新商机提醒</button>
              <button type="button" aria-pressed={draft.notification.mode === 'digest'} onClick={() => setDraft(d => ({ ...d, notification: { mode: 'digest' } }))}>每次执行汇总一条</button>
            </div>
          </Field>
          <label className="rd-check"><input type="checkbox" checked={draft.enabled} onChange={e => setDraft(d => ({ ...d, enabled: e.target.checked }))} />保存后立即启用定时监测</label>
          {error && <div className="rd-formerr" role="alert">{error}</div>}
        </div>
      </div>
      <div className="rd-pane-foot">
        <small className="rd-muted" style={{ marginRight: 'auto' }}>创建监测不会产生费用；数据源调用由平台额度控制。</small>
        <button type="button" className="rd-btn" onClick={onClose}>取消</button>
        <button type="button" className="rd-btn primary" disabled={saving} onClick={() => void save()}>{saving ? '保存中…' : rule ? '保存修改' : '创建监测'}</button>
      </div>
    </div>
  </div>, document.body)
}
