import { useEffect, useRef, useState } from 'react'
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
  const offer = proof.dualPress
  const [top, setTop] = useState(Math.max(0, Math.floor((offer?.maxTop ?? 0) / 2)))
  const [approved, setApproved] = useState(false)
  const [loaded, setLoaded] = useState(false)
  const [preview, setPreview] = useState('')
  useEffect(() => {
    setLoaded(false)
    setApproved(false)
    setTop(Math.max(0, Math.floor((offer?.maxTop ?? 0) / 2)))
    if (!offer || offer.reason) return
    const url = URL.createObjectURL(proof.input)
    setPreview(url)
    return () => URL.revokeObjectURL(url)
  }, [proof.input, offer])
  const submit = async (dual = false) => {
    if (pending.current || locked || signal.aborted) return
    pending.current = true
    setBusy(true)
    show('')
    try {
      const job = await queuePress(proof, dual ? 3 : bleed, signal, undefined, dual ? top : undefined)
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
        {proof.modelText ? '保留原稿中的文字，不再叠字。' : '从无字底图重新裁切并排入清单文字，不含单独上传的艺术字。'}
        目标 {proof.print.minimum} PPI。请在物料清单查看进度和归档状态。
      </p>
      {offer && (
        <details className="yx-dual" open={offer.large || undefined}>
          <summary>双阶段 AI 印刷增强</summary>
          <p>使用当前原稿生成 8K 底图和印刷 PDF，四边出血 3 mm。无需再次生图。</p>
          {offer.reason ? <p role="alert">{offer.reason}</p> : (
            <>
              {preview && <img onLoad={() => setLoaded(true)} onError={() => setLoaded(false)} alt="条幅净裁切预览，不含另排的文字和出血" src={preview}
                style={{ aspectRatio: String((proof.sourceWidth ?? proof.width) / offer.cropHeight),
                  objectPosition: '50% ' + (offer.maxTop ? top * 100 / offer.maxTop : 0) + '%' }} />}
              {offer.maxTop > 0 && <label>调整裁切位置 · 距顶部 {top} px
                <input type="range" min={0} max={offer.maxTop} value={top} disabled={busy}
                  onChange={e => { setTop(Number(e.target.value)); setApproved(false); show('') }} />
              </label>}
              <label>
                <input type="checkbox" disabled={busy || !loaded} checked={approved}
                  onChange={e => setApproved(e.target.checked)} />
                已核对裁切范围{offer.compensate ? '，同意在 16 倍超分后额外放大最多 2.6% 以补足尺寸' : ''}
              </label>
              <button type="button" className="yx-b-primary" disabled={!loaded || !approved || busy || locked}
                onClick={() => void submit(true)}>{busy ? '正在提交…' : '提交双阶段增强'}</button>
            </>
          )}
        </details>
      )}
      {offer?.large ? <p>12 米整幅超过标准制版上限，请使用上方的双阶段增强。</p> : <>
      <label>
        {offer ? '标准制版 · ' : ''}四边出血{' '}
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
      </>}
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
          <b>{job.engine === 'dual-v1' ? '双阶段增强' : '独立校样'} · {job.dpi} DPI · RGB · 1∶{job.pageScale}</b>
          {job.asset && <span>PDF 已存入素材库</span>}
          {job.compensate && <span>已在超分后补足输出尺寸</span>}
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
            {job.bannerLayout && <a className="yx-ms-link" download href={url+'banner-8k.png'}>8K 含字成图 PNG</a>}
            {job.engine === 'dual-v1' && <a className="yx-ms-link" download href={url+'base-8k.png'}>8K 底图 PNG</a>}
            {(
              [
                ['proof.pdf', job.bannerLayout ? '印刷 PDF · 文字已转曲' : '校样 PDF'],
                ['type.svg', '排版 SVG'],
                ...(job.bannerLayout && job.dpi === 150
                  ? [['base-0.jpg', '左幅 JPG'], ['base-1.jpg', '右幅 JPG']] as const
                  : [['base.jpg', '底图 JPG']] as const),
              ] as const
            ).filter(([file]) => file !== 'type.svg' || job.hasType !== false).map(([file, label]) => (
              <a key={file} className="yx-ms-link" download href={url + file}>
                {label}
              </a>
            ))}
          </div>
        </>
      ) : !job.online ? (
        '印刷服务离线，等待恢复'
      ) : job.state === 'queued' ? (
        job.engine === 'dual-v1' ? job.dpi + ' DPI 双阶段增强排队中' : '印刷稿排队中'
      ) : (
        (job.engine === 'dual-v1' ? job.dpi + ' DPI 双阶段增强 ' : '后台制版 ') + job.progress + '%'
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
