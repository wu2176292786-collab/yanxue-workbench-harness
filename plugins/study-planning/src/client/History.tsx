import { useState } from 'react'
import type { StudioCtx } from './Studio.tsx'
import { errText, planningApi, type DiffView, type Version } from './api.ts'
import { SOURCE_LABEL } from './format.ts'

function formatValue(value: string | number | null): string {
  if (value === null) return '—'
  return String(value)
}

export function Versions({ ctx }: { ctx: StudioCtx }) {
  const [versions, setVersions] = useState<Version[] | null>(null)
  const [error, setError] = useState('')
  const [pending, setPending] = useState<number | null>(null)
  const [loading, setLoading] = useState(false)
  const [diff, setDiff] = useState<{ revision: number; view: DiffView } | null>(null)

  async function open() {
    setLoading(true)
    setError('')
    try { setVersions((await planningApi.history(ctx.snap.projectId)).versions) }
    catch (e) { setError(errText(e)) }
    finally { setLoading(false) }
  }

  async function compare(revision: number) {
    setError('')
    try {
      const view = await planningApi.diff(ctx.snap.projectId, revision)
      setDiff({ revision, view })
    } catch (e) { setError(errText(e)) }
  }

  const regenerate = () => {
    const modules = diff?.view.impacts.length ? diff.view.impacts.join('、') : '下游草稿'
    ctx.askAgent(`需求已变更，请基于当前已确认的策划数据，重新生成受影响的${modules}草稿；旧草稿先保留，不要覆盖已确认的方案、报价或已发送文件。`)
  }

  return <>
    <button className="sp-link" type="button" disabled={loading} onClick={() => {
      if (versions) { setVersions(null); setPending(null); setDiff(null) } else void open()
    }}>{loading ? '读取中…' : versions ? '收起历史版本' : '查看历史版本'}</button>
    {error && <span role="alert">{error}</span>}
    {versions && <ol aria-label="历史版本">{versions.map(v => <li key={v.revision}>
      <small>第 {v.revision} 版</small>
      <span>{v.updatedBy === 'agent' ? 'Agent' : '用户'} · {new Date(v.updatedAt).toLocaleString()}</span>
      {v.revision === ctx.snap.revision ? '当前版本' :
        pending === v.revision ? <>
          <span>将另存为新版本，同步已确认需求，阶段与交付需重新核对。不会恢复外部文件或再次扣费。</span>
          <button type="button" className="sp-link" disabled={ctx.busy} onClick={() => void ctx.post('restore', { revision: v.revision })}>确认恢复第 {v.revision} 版</button>
          <button type="button" className="sp-link" onClick={() => setPending(null)}>取消</button>
        </> : <>
          <button type="button" className="sp-link" disabled={ctx.busy} onClick={() => setPending(v.revision)}>恢复</button>
          <button type="button" className="sp-link" onClick={() => void compare(v.revision)}>对比变更</button>
        </>}
    </li>)}</ol>}
    {diff && <div className="sp-diff" aria-label={`与第 ${diff.revision} 版的对比`}>
      <div className="sp-diff-head">
        <b>第 {diff.revision} 版 → 第 {diff.view.currentRevision} 版</b>
        <button type="button" className="sp-link" onClick={() => setDiff(null)}>稍后处理</button>
      </div>
      {diff.view.impacts.length > 0 && <div className="sp-action-impacts">
        {diff.view.impacts.map((m) => <span key={m} className="sp-chip">{m}</span>)}
      </div>}
      {diff.view.fields.length === 0
        ? <p className="sp-action-detail">这两个版本之间没有需求字段变化。</p>
        : <table className="sp-diff-table">
          <thead><tr><th>字段</th><th>修改前</th><th>修改后</th><th>来源</th><th>时间</th></tr></thead>
          <tbody>
            {diff.view.fields.map(f => <tr key={f.key}>
              <td>{f.label}</td>
              <td>{formatValue(f.before)}</td>
              <td>{formatValue(f.after)}</td>
              <td>{f.source ? SOURCE_LABEL[f.source] ?? f.source : '—'}</td>
              <td>{f.updatedAt ? new Date(f.updatedAt).toLocaleString() : '—'}</td>
            </tr>)}
          </tbody>
        </table>}
      <div className="sp-action-actions">
        <button type="button" className="sp-btn ghost small" onClick={() => void ctx.post('stages/requirements/confirm')}>仅确认需求</button>
        <button type="button" className="sp-btn ghost small" onClick={regenerate}>重新生成受影响草稿</button>
      </div>
    </div>}
  </>
}
