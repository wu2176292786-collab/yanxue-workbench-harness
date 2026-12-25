import { useLayoutEffect, useRef, useState } from 'react'
import { useDesk } from './context.tsx'
import { downloadDesk } from './download.ts'
import { current, designAvailable, dimensions, type DeskItem } from './items.ts'
import { sampleName } from './sampleName.ts'

export function SampleDownload({item,disabled}:{item:DeskItem;disabled:boolean}) {
  const {doc} = useDesk()
  const pending = useRef<AbortController|null>(null)
  const [busy,setBusy] = useState(false)
  const [error,setError] = useState('')
  const saved = current(item)
  useLayoutEffect(()=>{
    setBusy(false)
    setError('')
    return ()=>pending.current?.abort()
  },[doc,disabled])
  if (doc.access.role!=='owner' || saved.blocked || !designAvailable(doc,saved.design)) return null
  async function download() {
    const request = new AbortController()
    pending.current = request
    setBusy(true)
    setError('')
    try {
      await downloadDesk(doc,'sample',{itemId:item.id,version:saved.version},sampleName(item),request.signal)
    } catch (err) {
      if (!request.signal.aborted) setError(err instanceof Error ? err.message : '下载失败，请重试')
    } finally {
      if (!request.signal.aborted) setBusy(false)
    }
  }
  return <div>
    <button type="button" disabled={disabled || busy || doc.proofs?.[item.id]?.externalBlocked} onClick={()=>void download()}>
      {busy ? '正在核对下载权限…' : '下载第 '+saved.version+' 版审稿 PNG'}
    </button>
    <small>{item.name} · {dimensions(item)} · 带审稿标记，禁止送印</small>
    {error && <p role="alert">{error}</p>}
  </div>
}
