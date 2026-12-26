import { useLayoutEffect, useRef, useState } from 'react'
import { useDesk } from './context.tsx'
import { downloadDesk } from './download.ts'
import { current, needsDeliveryReview, deliveryKey, designAvailable, dimensions, type DeskItem } from './items.ts'
import { useImageReview } from './ImageReview.tsx'
import { sampleName } from './sampleName.ts'

export function SampleDownload({item,disabled}:{item:DeskItem;disabled:boolean}) {
  const {doc} = useDesk()
  const pending = useRef<AbortController|null>(null)
  const [busy,setBusy] = useState(false)
  const [error,setError] = useState('')
  const saved = current(item)
  const key = deliveryKey(doc,item)
  const images = useImageReview()
  useLayoutEffect(()=>{
    setBusy(false)
    setError('')
    return ()=>pending.current?.abort()
  },[key,disabled])
  if (doc.access.role!=='owner' || !doc.access.canWrite || saved.blocked || !designAvailable(doc,saved.design)) return null
  if (needsDeliveryReview(doc,item)) return <small>请先核对资料与版本，再下载审稿图。</small>
  async function download() {
    const request = new AbortController()
    pending.current = request
    setBusy(true)
    setError('')
    try {
      await downloadDesk(doc,'sample',{itemId:item.id,version:saved.version,...images.payload(item)},sampleName(item),request.signal)
    } catch (err) {
      if (!request.signal.aborted) setError(err instanceof Error ? err.message : '下载失败，请重试')
    } finally {
      if (!request.signal.aborted) setBusy(false)
    }
  }
  return <div>
    <small>{sampleName(item)} · {dimensions(item)} · 共 1 张，禁止送印</small>
    {images.controls(item,disabled || busy)}
    <button type="button" disabled={disabled || busy || images.pending(item) || doc.proofs?.[item.id]?.externalBlocked} onClick={()=>void download()}>
      {busy ? '正在核对下载权限…' : '下载第 '+saved.version+' 版审稿 PNG'}
    </button>
    {error && <p role="alert">{error}</p>}
  </div>
}
