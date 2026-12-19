import { useRef, useState } from 'react'
import { queuePress, type PrintProof } from './print-api.ts'
import type { SheetItem } from './sheet-api.ts'

export function PressOrder({
  proof,
  signal,
  locked,
}: {
  proof: PrintProof
  signal: AbortSignal
  locked: boolean
}) {
  const [bleed, setBleed] = useState(3)
  const [message, show] = useState('')
  const [busy, setBusy] = useState(false)
  const pending = useRef(false)
  const submit = async () => {
    if (pending.current || locked || signal.aborted) return
    pending.current = true
    setBusy(true)
    show('')
    try {
      const job = await queuePress(proof, bleed, signal)
      window.dispatchEvent(new Event('study:sheet-changed'))
      show((job.state === 'ready' ? '已有相同文件。' : '已提交，可以离开页面。') + '请从物料清单查看进度和下载。')
    } catch (e) {
      if (!signal.aborted) show((e as Error).message + ' 请先查看清单中的任务状态。')
    } finally {
      pending.current = false
      setBusy(false)
    }
  }
  return (
    <section className="yx-press-order">
      <strong>后台制作印刷 PDF</strong>
      <p>
        从原底图重新裁切、放大并排入清单文字，目标 {proof.print.minimum}{' '}
        PPI。仅作独立校样，不含上传的艺术字，不会归档。原图的文字和水印会保留，请使用无字底图。
      </p>
      <label>
        四边出血{' '}
        <select
          disabled={busy}
          value={bleed}
          onChange={(e) => {
            setBleed(Number(e.target.value))
            show('')
          }}
        >
          {[0, 3, 5].map((n) => (
            <option key={n} value={n}>
              {n} mm
            </option>
          ))}
        </select>
      </label>
      <button type="button" className="yx-b-save" disabled={busy || locked} onClick={() => void submit()}>
        {busy ? '正在提交…' : '提交后台制版'}
      </button>
      <p>请按印厂要求选择出血。含出血长边超过 508 cm 时文件缩为 1∶10，交印须放大十倍。完成后保留 24 小时。</p>
      {message && <p role="status">{message}</p>}
    </section>
  )
}

export function PressStatus({
  projectId,
  row,
  reload,
}: {
  projectId: string
  row: SheetItem
  reload: () => Promise<void>
}) {
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const job = row.press
  if (!job) return null
  const url =
    '/study/api/projects/' +
    encodeURIComponent(projectId) +
    '/studio/sheet/items/' +
    encodeURIComponent(row.rowId) +
    '/press/' +
    encodeURIComponent(job.id) +
    '/'
  const stop = async () => {
    setBusy(true)
    setError('')
    try {
      const response = await fetch(url + 'cancel', {
        method: 'POST',
        credentials: 'same-origin',
        signal: AbortSignal.timeout(15000),
      })
      if (!response.ok) throw Error((await response.json()).message || '未能停止，请刷新清单')
      await reload()
    } catch (e) {
      setError((e as Error).message)
    } finally {
      setBusy(false)
    }
  }
  return (
    <div className="yx-press-state" role="status">
      {job.state === 'stale' ? (
        '印刷稿已过期，请按最新清单重新制作'
      ) : job.state === 'cancelled' ? (
        '印刷任务已停止'
      ) : job.state === 'failed' ? (
        '制版失败 · ' + job.error
      ) : job.state === 'ready' ? (
        <>
          <b>独立校样 · RGB · 1∶{job.pageScale}</b>
          <span>
            {job.width} × {job.height} px · 出血 {job.bleed} mm
          </span>
          {job.crop && (
            <span>
              裁切后原图 {job.crop[0]} × {job.crop[1]} px，放大不会还原丢失的细节。
            </span>
          )}
          {job.pageScale === 10 && <strong>交印时按 1000% 放大</strong>}
          <span>
            {job.baseScan === 'residue'
              ? '底图疑似含字。'
              : job.baseScan === 'unavailable'
              ? '底图残字未检测。'
              : ''}
            请核对裁切、文字和预留区。
          </span>
          <span>保留至 {new Date(job.expiresAt!).toLocaleString('zh-CN')}</span>
          <div>
            {(
              [
                ['proof.pdf', '校样 PDF'],
                ['type.svg', '排版 SVG'],
                ['base.jpg', '底图 JPG'],
              ] as const
            ).map(([file, label]) => (
              <a key={file} className="yx-ms-link" download href={url + file}>
                {label}
              </a>
            ))}
          </div>
        </>
      ) : !job.online ? (
        '印刷服务离线，等待恢复'
      ) : job.state === 'queued' ? (
        '印刷稿排队中'
      ) : (
        '后台制版 ' + job.progress + '%'
      )}
      {job.active && (
        <button type="button" className="yx-ms-link" onClick={() => void stop()} disabled={busy}>
          停止制版
        </button>
      )}
      {error && <span role="alert">{error}</span>}
    </div>
  )
}
