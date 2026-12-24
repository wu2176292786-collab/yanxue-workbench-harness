import { useEffect, useState } from 'react'
import { errText, planningApi, type CourseDraft, type DraftMember, type SharedCourse, type SharedSummary } from '../api.ts'
import type { FormField } from '../parts.tsx'

export function ShareControls({ project, draft, disabled, onChange }: {
  project: string; draft: CourseDraft; disabled: boolean; onChange: (draft: CourseDraft) => void
}) {
  const [members, setMembers] = useState<DraftMember[] | null>(null)
  const [selected, select] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const change = async (userId?: string, grant = false) => {
    setBusy(true)
    setError('')
    try {
      if (userId) onChange((await planningApi.share(project, draft, userId, grant)).draft)
      else setMembers((await planningApi.members(project, draft.taskId)).members)
    } catch (e) { setError(errText(e)); setMembers(null) }
    finally { setBusy(false); select('') }
  }
  const label = (m: DraftMember) => m.name + ' · ' + m.userId.slice(-6)
  const available = members?.filter(m => !m.shared)
  return <>
    <button type="button" className="sp-btn" disabled={disabled || busy}
      onClick={() => members ? setMembers(null) : void change()}>
      {members ? '收起分享' : draft.shares?.length ? '管理分享' : '分享草稿'}
    </button>
    {error && <p role="alert">{error}</p>}
    {members && <fieldset disabled={disabled || busy}>
      <legend>项目成员只读分享</legend>
      <p className="sp-muted">仅限有编辑权限的项目成员。对方可查看当前及后续暂存的差异，不能修改或转分享这份草稿。</p>
      {members.filter(m => m.shared).map(m => <p key={m.userId}>{label(m)}　
        <button type="button" className="sp-btn danger" onClick={() => void change(m.userId)}>撤销分享</button></p>)}
      {available?.length ? <>
        <select aria-label="选择项目成员" value={selected} onChange={event => select(event.target.value)}>
          <option value="">选择项目成员</option>
          {available.map(m => <option key={m.userId} value={m.userId}>{label(m)}</option>)}
        </select>
        <button type="button" className="sp-btn primary" disabled={!selected} onClick={() => void change(selected, true)}>确认分享</button>
      </> : <p>暂无其他可分享的成员。</p>}
    </fieldset>}
  </>
}

export function SharedDraftCard({ project, summary, fields }: {
  project: string; summary: SharedSummary; fields: FormField[]
}) {
  const [open, setOpen] = useState(false)
  const [expired, setExpired] = useState(false)
  const [draft, setDraft] = useState<SharedCourse | null>(null)
  const [error, setError] = useState('')
  useEffect(() => {
    let live = true
    const close = () => { setDraft(null); setOpen(false) }
    const deadline = setTimeout(() => { close(); setExpired(true) }, Math.max(0, summary.expiresAt - Date.now()))
    document.addEventListener('visibilitychange', close)
    const read = async () => {
      try {
        const result = await planningApi.shared(project, summary.taskId)
        if (live) setDraft(result.draft)
      } catch {
        if (live) { close(); setError('分享已失效或暂时无法读取，请重新核对权限。') }
      }
    }
    if (open) void read()
    const refresh = open ? setInterval(read, 30_000) : undefined
    return () => {
      live = false
      clearTimeout(deadline)
      clearInterval(refresh)
      document.removeEventListener('visibilitychange', close)
    }
  }, [project, summary, open])
  if (expired || Date.now() >= summary.expiresAt) return null
  return <article className="sp-card">
    <b>第 {summary.day} 天 · 同事分享的课程草稿（只读）</b>
    <p className="sp-muted">{new Date(summary.expiresAt).toLocaleString('zh-CN')} 到期</p>
    <button type="button" className="sp-btn" onClick={() => { setDraft(null); setError(''); setOpen(!open) }}>
      {open ? '收起共享差异' : '查看共享差异'}
    </button>
    {error && <p role="alert">{error}</p>}
    {open && draft && fields.filter(f => draft.original[f.key] !== draft.values[f.key]).map(f =>
      <p key={f.key}><b>{f.label}</b>　原值 {draft.original[f.key] || '空'} → 草稿 {draft.values[f.key] || '空'}</p>)}
  </article>
}
