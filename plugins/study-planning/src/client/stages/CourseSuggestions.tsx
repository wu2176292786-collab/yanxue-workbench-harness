import { display, ShareControls } from './DraftSharing.tsx'
import { useEffect, useState } from 'react'
import { planningApi, type CourseSuggestion } from '../api.ts'
import type { DraftTarget, StudioCtx } from '../Studio.tsx'

const restrictions = {
  locked: '整课已锁定，须先申请解锁', manual: '人工修改过，需确认', unknown: '来源不明，默认保护', schedule: '影响行程或时长，需确认', confirm: '需用户确认',
}
type Decision = (action: 'accept' | 'reject', selected?: string[]) => void
type Changes = CourseSuggestion['changes']
const courseCount = (changes: Changes) => new Set(changes.filter(c => !c.section).map(c => c.itemId ?? c.id)).size

export function SuggestionCard({ draft, busy, onDecision, projectId, onShare }: {
  onShare?: (draft: CourseSuggestion) => void
  projectId: string
  draft: CourseSuggestion; busy: boolean; onDecision: Decision
}) {
  const [selected, setSelected] = useState<string[]>([])
  const [reviewing, setReviewing] = useState(false)
  const [preview, setPreview] = useState('')
  const [checking, setChecking] = useState(false)
  const mixed = draft.requiresSelection ?? (draft.changes.some(c => c.restriction) && draft.changes.some(c => !c.restriction))
  const locked = draft.changes.some(c => c.restriction === 'locked')
  const available = draft.changes.filter(c => !c.section && c.restriction !== 'locked' && !c.conflict && !c.unavailable)
  const chosen = draft.changes.filter(c => selected.includes(c.id))
  busy ||= checking
  const cannotAccept = busy || !selected.length || chosen.some(c => c.unavailable || c.restriction === 'locked')
  const choose = (ids: string[]) => { setPreview(''); setSelected(ids) }
  const check = async () => {
    setChecking(true)
    setPreview('')
    try {
      const { pending } = await planningApi.previewCourses(projectId, draft, selected)
      setPreview('整表试算通过，尚未保存。' + (pending.length ? '相关交付仍受限。' + pending.join('。') : ''))
    } catch (error) {
      setPreview('试算未通过，未写入。' + (error instanceof Error ? error.message : '请刷新建议后重试。'))
    } finally { setChecking(false) }
  }
  const conflicts = draft.changes.some(c => c.conflict)
  const replacing = draft.changes.some(c => c.conflict && selected.includes(c.id))
  if (draft.expiresAt <= Date.now()) return null
  return <article className="sp-card" style={{ overflowWrap: 'anywhere' }}>
    <h4>课程修改对比 · 待采纳 {draft.changes.length} 项</h4>
    <p className="sp-muted">建议依据第 {draft.baseRevision} 版，当前第 {draft.reviewRevision} 版。建议保留至 {new Date(draft.expiresAt).toLocaleString('zh-CN')}。</p>
    <p>助手提供的修改理由　{draft.reason}</p>
    {mixed && <p role="alert">本批同时改动了受保护字段和其他内容。请逐项勾选，未选项不会随本次采纳。</p>}
    {conflicts && <p role="alert">课程已变化，旧建议暂停。重新核对后，勾选冲突项并确认将替换当前值。
      <button type="button" className="sp-btn small" disabled={busy || reviewing}
        onClick={() => setReviewing(true)}>重新核对</button>
      <button type="button" className="sp-btn small ghost" disabled={busy || !reviewing}
        onClick={() => { setReviewing(false); choose([]) }}>退出核对</button>
    </p>}
    {locked && <p role="alert">本批含锁定课程，整批暂停。可单独申请解锁，或改选后再试算。
      {!!available.length && <button type="button" className="sp-btn small" disabled={busy}
        onClick={() => choose(available.map(c => c.id))}>改选未锁定课程（{courseCount(available)} 节）</button>}
    </p>}
    {draft.changes.map(c => <label key={c.id} style={{ display: 'block', padding: '8px 0', whiteSpace: 'pre-wrap' }}>
      <input type="checkbox" checked={selected.includes(c.id)} disabled={busy || (c.conflict && !reviewing)}
        onChange={() => choose(selected.includes(c.id) ? selected.filter(id => id !== c.id) : [...selected, c.id])} />
      <strong>{c.title} · {c.label}</strong>　{c.restriction ? restrictions[c.restriction] : '未受限，随批暂停'}
      <br /><span className="sp-muted">原内容　{display(c.original)}</span>
      {c.unavailable ? <strong>　原课程已删除或转为其他行程，仅可拒绝</strong>
        : c.current !== undefined && <><br /><strong>当前值　{display(c.current)}{c.conflict && '（已变化）'}</strong></>}
      <br />建议值　{display(c.proposed)}
    </label>)}
    <p className="sp-muted">已选 {courseCount(chosen)} 节课程，共 {selected.length} 项。只采纳所选时，其余建议保留。采纳只更新项目草稿。</p>
    {preview && <p role="status">{preview}</p>}
    <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
      <button type="button" className="sp-btn" disabled={cannotAccept} onClick={check}>{checking ? '试算中…' : '试算所选'}</button>
      <button type="button" className="sp-btn" disabled={cannotAccept}
        onClick={() => onDecision('accept', selected)}>{replacing ? '确认替换当前值' : '采纳所选'}（{selected.length}）</button>
      <button type="button" className="sp-btn" disabled={busy || conflicts || locked || mixed} onClick={() => onDecision('accept')}>全部采纳</button>
      <button type="button" className="sp-btn ghost" disabled={busy || !selected.length} onClick={() => onDecision('reject', selected)}>拒绝所选</button>
      <button type="button" className="sp-btn ghost" disabled={busy} onClick={() => onDecision('reject')}>拒绝整批</button>
      {onShare && <ShareControls project={projectId} draft={draft} disabled={busy} onChange={onShare} />}
    </div>
  </article>
}

export function CourseSuggestions({ ctx, disabled, target, canShare }: { ctx: StudioCtx; canShare?: boolean; target?: DraftTarget; disabled: boolean }) {
  const { projectId, revision } = ctx.snap
  const [suggestions, setSuggestions] = useState<CourseSuggestion[]>([])
  const [refresh, setRefresh] = useState(0)
  const [notice, setNotice] = useState('')
  const [loaded, setLoaded] = useState(false)
  const [error, setError] = useState(false)
  // 受保护字段暂停后策划版本不会变化，因此要独立刷新。
  useEffect(() => {
    let active = true
    let timer: ReturnType<typeof setTimeout>
    const load = async () => {
      try {
        const result = await planningApi.courseSuggestions(projectId)
        if (active) {
          setSuggestions(result.suggestions.filter(d => !target || (d.taskId === target.taskId && d.expiresAt === target.expiresAt)))
          setLoaded(true)
          setError(false)
        }
      } catch {
        if (active) { setSuggestions([]); setError(true) }
      }
      if (active) timer = setTimeout(load, 15000)
    }
    void load()
    return () => { active = false; clearTimeout(timer) }
  }, [projectId, revision, refresh, target])
  useEffect(() => {
    if (!suggestions.length) return
    const deadline = Math.min(...suggestions.map(d => d.expiresAt))
    const timer = setTimeout(() => setSuggestions(rows => rows.filter(d => d.expiresAt > Date.now())), Math.max(0, deadline - Date.now()))
    return () => clearTimeout(timer)
  }, [suggestions])
  const decide = ({ taskId, version, reviewRevision, changes }: CourseSuggestion): Decision => async (action, selected) => {
    setNotice('')
    const saved = await ctx.post('course-drafts/suggestions', { taskId, version, action, selected, expectedRevision: reviewRevision })
    if (saved) {
      setSuggestions(rows => rows.filter(row => row.version !== version))
      const savedItems = changes.filter(c => !selected || selected.includes(c.id))
      setNotice(action === 'reject' ? '已拒绝，原内容不变。' :
        `已采纳，课程草稿已更新。共 ${courseCount(savedItems)} 节课程，${savedItems.length} 项。` +
        savedItems.map(c => c.title + ' · ' + c.label).join('、'))
    }
    setRefresh(n => n + 1)
  }
  return <>
    <button type="button" className="sp-btn small" disabled={disabled} onClick={() => setRefresh(n => n + 1)}>刷新课程建议</button>
    {target && loaded && !suggestions.length && !error && !notice && <p role="status">提醒已失效，建议已变更或已处理。</p>}
    {error && <p role="alert">无法读取课程建议，请核对登录及项目权限。</p>}
    {notice && <p role="status">{notice}</p>}
    {notice && ctx.snap.quality.courseChecks?.filter(c => c.kind === 'pending').map((c, i) =>
      <p key={i}>相关交付仍受限。{c.message}</p>)}
    {suggestions.map(draft => <SuggestionCard projectId={projectId} key={draft.version + draft.reviewRevision} draft={draft} busy={disabled || draft.reviewRevision < revision}
      onShare={canShare ? updated => setSuggestions(rows => rows.map(s => s.version === draft.version ? updated : s)) : undefined}
      onDecision={decide(draft)} />)}
  </>
}
