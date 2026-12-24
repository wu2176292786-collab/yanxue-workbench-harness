/** 策划工作台的通用小部件：行内编辑表单、空状态、状态标签。 */
import { useState, type ReactNode } from 'react'
import type { QualityIssue } from './api.ts'

export interface FormField {
  key: string
  label: string
  type: 'text' | 'textarea' | 'time' | 'date' | 'select' | 'decimal'
  options?: { value: string; label: string }[]
  required?: boolean
  wide?: boolean
  placeholder?: string
  hint?: string
}

/**
 * 行内编辑表单。保存失败（比如版本冲突）时表单不关闭、输入不丢，用户核对后可以再提交。
 * onSave 返回 true 表示已保存。
 */
export function EditForm({ title, fields, initial, busy, onSave, onCancel, onKeep, onDelete }: {
  title: string
  fields: FormField[]
  initial: Record<string, string>
  busy: boolean
  onSave: (values: Record<string, string>) => Promise<boolean>
  onCancel: () => void
  onKeep?: (values: Record<string, string>) => Promise<boolean>
  onDelete?: () => Promise<boolean>
}) {
  const [values, setValues] = useState(initial)
  const [error, setError] = useState('')
  const set = (key: string, value: string) => setValues(v => ({ ...v, [key]: value }))
  const submit = async (event: { preventDefault(): void }) => {
    event.preventDefault()
    const missing = fields.filter(f => f.required && !(values[f.key] ?? '').trim()).map(f => f.label)
    if (missing.length) { setError(`请填写：${missing.join('、')}`); return }
    const bad = fields.find(f => f.type === 'decimal' && (values[f.key] ?? '').trim() && !/^\d+(\.\d+)?$/.test(values[f.key]!.trim().replace(/,/g, '')))
    if (bad) { setError(`${bad.label}需要是数字`); return }
    setError('')
    if (await onSave(values)) onCancel()
  }
  return <form className="sp-form" onSubmit={e => void submit(e)} aria-label={title}>
    <div className="sp-form-title">{title}</div>
    <div className="sp-form-grid">
      {fields.map(f => <label key={f.key} className={`sp-form-field${f.wide ? ' wide' : ''}`}>
        <span>{f.label}{f.required && <em aria-hidden="true"> *</em>}</span>
        {f.type === 'textarea'
          ? <textarea className="sp-input" rows={2} value={values[f.key] ?? ''} placeholder={f.placeholder} onChange={e => set(f.key, e.target.value)} />
          : f.type === 'select'
            ? <select className="sp-input" value={values[f.key] ?? ''} onChange={e => set(f.key, e.target.value)}>{f.options!.map(o => <option key={o.value} value={o.value}>{o.label}</option>)}</select>
            : <input className="sp-input" type={f.type === 'time' ? 'time' : f.type === 'date' ? 'date' : 'text'} inputMode={f.type === 'decimal' ? 'decimal' : undefined}
                value={values[f.key] ?? ''} placeholder={f.placeholder} onChange={e => set(f.key, e.target.value)} />}
        {f.hint && <small>{f.hint}</small>}
      </label>)}
    </div>
    {error && <div className="sp-form-error" role="alert">{error}</div>}
    <div className="sp-form-actions">
      {onDelete && <button type="button" className="sp-btn danger" disabled={busy} onClick={() => { void onDelete().then(ok => { if (ok) onCancel() }) }}>删除</button>}
      <span className="sp-grow" />
      {onKeep && values.kind === 'course' && <button type="button" className="sp-btn" disabled={busy}
        onClick={() => void onKeep(values).then(ok => { if (ok) onCancel() })}>暂存私有草稿</button>}
      <button type="button" className="sp-btn" onClick={onCancel}>取消</button>
      <button type="submit" className="sp-btn primary" disabled={busy}>{busy ? '保存中…' : '保存'}</button>
    </div>
  </form>
}

export function Empty({ title, children, action }: { title: string; children?: ReactNode; action?: ReactNode }) {
  return <div className="sp-empty"><h4>{title}</h4>{children && <p>{children}</p>}{action}</div>
}

export function Chip({ tone = 'gray', children, title }: { tone?: 'gray' | 'blue' | 'green' | 'orange' | 'red'; children: ReactNode; title?: string }) {
  return <span className={`sp-chip ${tone}`} title={title}>{children}</span>
}

/** 某条数据（行程、成本项、成果）上挂着的检查问题。 */
export function IssueNotes({ issues }: { issues: QualityIssue[] }) {
  if (issues.length === 0) return null
  return <ul className="sp-issue-notes">{issues.map(i => <li key={i.id} className={i.severity}>{i.message}</li>)}</ul>
}

export function SectionHead({ title, sub, right }: { title: string; sub?: ReactNode; right?: ReactNode }) {
  return <div className="sp-section-head"><div><h3>{title}</h3>{sub && <p>{sub}</p>}</div>{right && <div className="sp-section-right">{right}</div>}</div>
}
