import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { fileUrl, request } from '../pages/api.ts'
import type { SheetItem } from './sheet-api.ts'

interface Target { projectId: string; rowId: string; assetId: string }
interface Review extends Target {
  printMode?: string
  printLabel?: string
  projectName: string
  name: string
  quantity: number
  filename: string
  mediaKind: 'image' | 'document'
  revision: number | null
  url: string
  check: SheetItem['check']
  reviewKey: string
  archived: boolean
  acceptance: SheetItem['acceptance']
}
interface ReviewProps extends Target {
  signal?: AbortSignal
  expectedRevision?: number
  onClose(): void
  onAccepted(): void
}

/** 素材中心和批量出稿共用。只有用户最终点击确认时才写入清单。 */
export function MaterialReview({ projectId, rowId, assetId, signal, expectedRevision, onClose, onAccepted }: ReviewProps) {
  const dialog = useRef<HTMLDialogElement>(null)
  const [review, setReview] = useState<Review | null>(null)
  const [opened, setOpened] = useState(false)
  const [risks, setRisks] = useState(false)
  const [error, setError] = useState('')
  const [submitting, setSubmitting] = useState(false)
  const pending = useRef(false)
  const endpoint = `/api/projects/${encodeURIComponent(projectId)}/materials/${encodeURIComponent(rowId)}`
  useLayoutEffect(() => {
    const el = dialog.current!
    el.showModal()
    return () => el.close()
  }, [])
  useEffect(() => {
    const local = new AbortController()
    const combined = signal ? AbortSignal.any([local.signal, signal]) : local.signal
    setError(''); setOpened(false); setReview(null); setRisks(false)
    request<Review>(`${endpoint}/review`, {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ assetId }), signal: AbortSignal.any([combined, AbortSignal.timeout(30000)]),
    }).then(data => {
      if (combined.aborted) return
      if (data.assetId !== assetId || data.rowId !== rowId || data.projectId !== projectId || !data.reviewKey)
        throw Error('无法确认目标成品，请刷新素材中心再试。')
      if (expectedRevision !== undefined && expectedRevision !== data.revision)
        throw Error('出图后清单已更改。请在素材中心按最新内容重新核对这份成品。')
      setReview(data)
    }).catch(e => { if (!combined.aborted) setError(e.message) })
    return () => local.abort()
  }, [projectId, rowId, assetId, endpoint, expectedRevision, signal])
  const warning = review?.check?.level === 'warn'
  const archivedLabel = review?.acceptance ? '已验收并归档。' : '已归档，历史记录中没有人工验收信息。'
  const ready = review && opened && !review.archived && !error && (!warning || risks)
  const accept = async () => {
    if (!review || !ready || pending.current || signal?.aborted) return
    pending.current = true
    setSubmitting(true)
    try {
      const response = await request<{ assetId: string; material: { id: string; status: string }; acceptance?: { assetId: string } }>(`${endpoint}/complete`, {
        method: 'POST', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ assetId, accepted: true, reviewKey: review.reviewKey, acceptedWarnings: warning && risks }),
        signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(30000)]) : AbortSignal.timeout(30000),
      })
      if (signal?.aborted) return
      if (response.acceptance?.assetId !== assetId || response.material?.id !== rowId || response.material.status !== 'done')
        throw Error('无法确认验收结果，请返回清单核对。')
      window.dispatchEvent(new Event('study:sheet-changed'))
      onAccepted()
    } catch (e) {
      if (!signal?.aborted) setError(`${(e as Error).message} 请返回清单核对后再操作。`)
    } finally { pending.current = false; setSubmitting(false) }
  }
  const close = () => { if (!pending.current) onClose() }
  return createPortal(<dialog className="yx-b-dialog yx-accept" ref={dialog} aria-label="验收物料" onKeyDown={e=>e.stopPropagation()}
    onCancel={e => { e.preventDefault(); close() }}>
    <header><div><h2>验收物料</h2>
      {review && <p>{review.projectName} · {review.name} × {review.quantity} · 清单行 {rowId.slice(-6)}</p>}
    </div></header>
    <section className="yx-b-list">
      {!review && !error && <p role="status">正在读取清单和自检结果…</p>}
      {review && <>
        <a className="yx-accept-file" href={fileUrl(review.url)} target="_blank" rel="noreferrer"
          onClick={() => { if (review.mediaKind === 'document') setOpened(true) }}>
          {review.mediaKind === 'image' && <img src={fileUrl(review.url)} alt={review.filename} onLoad={() => setOpened(true)}
            onError={() => setError('成品预览加载失败，请稍后重新查看。')} />}
          <span>{review.mediaKind === 'image' ? '查看原图' : '打开文档核对'} · {review.filename}</span>
        </a>
        {review.printLabel && <p>选用稿　{review.printLabel}　<a download={review.filename} href={fileUrl(review.url)}>下载成稿 PNG</a>
          {review.printMode==='ink'&& <a download="条幅.svg" href={'/study/api/assets/'+encodeURIComponent(assetId)+'/print-source'}>　下载印刷 SVG</a>}</p>}
        {review.check?.items.map(item => <p key={item.key} className={item.level === 'warn' ? 'yx-b-warning' : undefined}>
          {item.level === 'warn' ? '注意　' : item.level === 'ok' ? '✓　' : ''}{item.text}
        </p>)}
        {!review.check && <p>这份成品需要人工核对。请先打开文件，检查内容和版式。</p>}
        {review.archived ? <p role="status">{archivedLabel}{review.acceptance?.acceptedWarnings && <span>用户已接受自检风险。</span>}</p>
          : warning && <label className="yx-accept-risk"><input type="checkbox" checked={risks} disabled={submitting}
            onChange={e => setRisks(e.target.checked)} />我已核对以上问题，接受这些风险</label>}
      </>}
      {error && <p className="yx-b-warning" role="alert">{error}</p>}
    </section>
    <footer>
      {!review?.archived && <p>素材已保存在素材中心。暂不验收时，物料仍保留原状态。</p>}
      <div className="yx-b-actions"><button type="button" disabled={submitting} onClick={close}>{review?.archived ? '关闭' : '暂不验收'}</button>
        {!review?.archived && <button type="button" className="yx-b-primary" disabled={submitting || !ready} onClick={() => void accept()}>
          {submitting ? '正在归档…' : '确认验收并归档'}
        </button>}
      </div>
    </footer>
  </dialog>, document.body)
}
