import { useState } from 'react'
import type { StudioCtx } from './Studio.tsx'
import { errText, planningApi, type Version } from './api.ts'

export function Versions({ ctx }: { ctx: StudioCtx }) {
  const [versions, setVersions] = useState<Version[] | null>(null)
  const [error, setError] = useState('')
  const [pending, setPending] = useState<number | null>(null)
  const [loading, setLoading] = useState(false)
  async function open() {
    setLoading(true)
    setError('')
    try { setVersions((await planningApi.history(ctx.snap.projectId)).versions) }
    catch (e) { setError(errText(e)) }
    finally { setLoading(false) }
  }
  return <>
    <button className="sp-link" type="button" disabled={loading} onClick={() => {
      if (versions) { setVersions(null); setPending(null) } else void open()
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
        </> : <button type="button" className="sp-link" disabled={ctx.busy} onClick={() => setPending(v.revision)}>恢复</button>}
    </li>)}</ol>}
  </>
}
