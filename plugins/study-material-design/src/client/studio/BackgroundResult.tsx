import { useState, useEffect } from 'react'
import type { SheetItem } from './sheet-api.ts'
import { canPrint } from './print-api.ts'
import { PrintDialog } from './PrintDialog.tsx'
import { MaterialReview } from './MaterialReview.tsx'

export function BackgroundResult({
  row,
  projectId,
  reload,
  stop,
}: {
  row: SheetItem
  projectId: string
  reload(): void
  stop(): void
}) {
  const [controller] = useState(() => new AbortController())
  useEffect(() => () => controller.abort(), [controller])
  const signal = controller.signal
  const [raw, setRaw] = useState<Blob>()
  const [asset, setAsset] = useState('')
  const [error, setError] = useState('')
  const [loading, setLoading] = useState(false)
  const bg = row.run?.background
  if (!bg || row.assetId || row.revision === undefined) return null
  const url = bg.rawUrl?.startsWith('/api/files/') ? '/study/files' + bg.rawUrl : bg.rawUrl
  const print = async () => {
    if (!url?.startsWith('/study/files/api/files/') || loading) return
    setLoading(true)
    setError('')
    try {
      const response = await fetch(url, { signal, credentials: 'same-origin' })
      if (!response.ok) throw Error()
      const blob = await response.blob()
      if (!/^image\/(png|jpeg)$/.test(blob.type)) throw Error()
      setRaw(blob)
    } catch {
      if (!signal.aborted) setError('底图读取失败，请在素材中心核对文件')
    } finally {
      if (!signal.aborted) setLoading(false)
    }
  }
  const ratio = row.size ? row.size.w / row.size.h : 0
  return (
    <div className="yx-press-state" role="status">
      {bg.reason && <strong>{bg.reason}</strong>}
      {bg.state === 'queued' && (
        <div>
          可关闭页面，完成后回清单验收。
          <button type="button" className="yx-ms-link" onClick={stop}>
            停止本批未发起任务
          </button>
        </div>
      )}
      {bg.state === 'running' && <span>可关闭页面，已派发的图片无法撤回。</span>}
      {bg.state === 'candidate' && !row.run?.valid && <strong>清单已变，旧稿请在素材中心核对。</strong>}
      <div>
        {bg.candidateAssetId && row.run?.valid && (
          <button type="button" className="yx-ms-link" onClick={() => setAsset(bg.candidateAssetId!)}>
            验收候选
          </button>
        )}
        {url && (
          <a className="yx-ms-link" href={url} download>
            下载底图
          </a>
        )}
        {url && row.run?.valid && row.size && canPrint(row, row.size.unit) && (
          <button type="button" disabled={loading} className="yx-ms-link" onClick={() => void print()}>
            {loading ? '正在读取…' : '制作印刷稿'}
          </button>
        )}
      </div>
      {error && <strong>{error}</strong>}
      {raw && row.size && (
        <PrintDialog
          projectId={projectId}
          rowId={row.rowId}
          revision={row.revision}
          name={row.name}
          size={row.size.text}
          image={raw}
          signal={signal}
          allowTitle={row.materialId === 'banner' && !!row.values?.title && ratio >= 3 && ratio <= 20}
          close={() => setRaw(undefined)}
          saved={(id) => {
            setRaw(undefined)
            setAsset(id)
          }}
        />
      )}
      {asset && (
        <MaterialReview
          projectId={projectId}
          rowId={row.rowId}
          assetId={asset}
          expectedRevision={row.revision}
          signal={signal}
          onClose={() => setAsset('')}
          onAccepted={() => {
            setAsset('')
            reload()
          }}
        />
      )}
    </div>
  )
}
