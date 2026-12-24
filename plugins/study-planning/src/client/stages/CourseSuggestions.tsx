import { useEffect, useState } from 'react'
import { planningApi, type CourseSuggestion } from '../api.ts'
import type { DraftTarget, StudioCtx } from '../Studio.tsx'

const restrictions = {
  manual: '人工修改过，需确认', unknown: '来源不明，默认保护', schedule: '影响行程或时长，需确认', confirm: '需用户确认',
}
const labels: Record<string, string> = {
  day: '活动日', startAt: '开始', endAt: '结束', title: '名称', location: '地点',
  objective: '学习目标', activity: '教学活动', assessment: '学习评价', resourceNeeds: '所需资源', risk: '风险提示',
}
function display(value: CourseSuggestion['changes'][number]['proposed']) {
  if (value === null || value === '') return '（空）'
  if (typeof value !== 'object') return String(value)
  return Object.entries(value).filter(([, v]) => v != null).map(([k, v]) => labels[k] + ' · ' + v).join('，')
}

type Decision = (action: 'accept' | 'reject', selected?: string[]) => void
export function SuggestionCard({ draft, busy, onDecision }: {
  draft: CourseSuggestion; busy: boolean; onDecision: Decision
}) {
  const [selected, setSelected] = useState<string[]>([])
  if (draft.expiresAt <= Date.now()) return null
  return <article className="sp-card" style={{ overflowWrap: 'anywhere' }}>
    <h4>课程修改对比 · 待采纳 {draft.changes.length} 项</h4>
    <p className="sp-muted">依据第 {draft.baseRevision} 版，整批尚未保存。建议保留至 {new Date(draft.expiresAt).toLocaleString('zh-CN')}。</p>
    <p>修改理由　{draft.reason}</p>
    {draft.changes.map(c => <label key={c.id} style={{ display: 'block', padding: '8px 0', whiteSpace: 'pre-wrap' }}>
      <input type="checkbox" checked={selected.includes(c.id)} disabled={busy}
        onChange={() => setSelected(ids => ids.includes(c.id) ? ids.filter(id => id !== c.id) : [...ids, c.id])} />
      <strong>{c.title} · {c.label}</strong>　{c.restriction ? restrictions[c.restriction] : '未受限，随批暂停'}
      <br /><span className="sp-muted">原内容　{display(c.original)}</span>
      <br />专家建议　{display(c.proposed)}
    </label>)}
    <p className="sp-muted">只采纳所选时，其余建议保留。采纳只更新项目草稿。</p>
    <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
      <button type="button" className="sp-btn" disabled={busy || !selected.length} onClick={() => onDecision('accept', selected)}>采纳所选（{selected.length}）</button>
      <button type="button" className="sp-btn" disabled={busy} onClick={() => onDecision('accept')}>全部采纳</button>
      <button type="button" className="sp-btn ghost" disabled={busy || !selected.length} onClick={() => onDecision('reject', selected)}>拒绝所选</button>
      <button type="button" className="sp-btn ghost" disabled={busy} onClick={() => onDecision('reject')}>拒绝整批</button>
    </div>
  </article>
}

export function CourseSuggestions({ ctx, disabled, target }: { ctx: StudioCtx; target?: DraftTarget; disabled: boolean }) {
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
  const decide = ({ taskId, version }: CourseSuggestion): Decision => async (action, selected) => {
    setNotice('')
    const saved = await ctx.post('course-drafts/suggestions', { taskId, version, action, selected, expectedRevision: revision })
    if (saved) {
      setSuggestions(rows => rows.filter(row => row.version !== version))
      setNotice(action === 'reject' ? '已拒绝，原内容不变。' : '已采纳，课程草稿已更新。')
    }
    setRefresh(n => n + 1)
  }
  return <>
    <button type="button" className="sp-btn small" disabled={disabled} onClick={() => setRefresh(n => n + 1)}>刷新课程建议</button>
    {target && loaded && !suggestions.length && !error && !notice && <p role="status">提醒已失效，建议已变更或已处理。</p>}
    {error && <p role="alert">无法读取课程建议，请核对登录及项目权限。</p>}
    {notice && <p role="status">{notice}</p>}
    {suggestions.map(draft => <SuggestionCard key={draft.version} draft={draft} busy={disabled} onDecision={decide(draft)} />)}
  </>
}
