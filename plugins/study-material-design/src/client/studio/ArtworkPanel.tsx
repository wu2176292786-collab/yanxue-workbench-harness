import { useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import type { SheetItem } from './sheet-api.ts'

const choices = [
  ['ink', '艺术字描摹', '黑字白底，去白底输出透明 SVG。请核对笔画和字形。'],
  ['color', '彩色矢量化', '适合少色插画。细小纹理和渐变可能失真。'],
  ['upscale', '底图放大 2×', '只选无字、不透明的插画或照片。超分可能改变局部细节。'],
] as const
type Mode = (typeof choices)[number][0]
type Asset = { mimeType: string; data: string }
type Result = {
  draftWarning: string | null
  output: { width: number; height: number; mimeType: string }
  original: { width: number; height: number }
  paths: number | null
  engine: string
  draft: Asset | null
  outputPrint: { effective: number; minimum: number } | null
  sourcePrint: { effective: number } | null
  mode: Mode
}
type Props = { projectId: string; row: SheetItem; readCanvas?: () => Promise<Blob | null> }

function useUrl(blob: Blob | null) {
  const [url, setUrl] = useState('')
  useEffect(() => {
    if (!blob) {
      setUrl('')
      return
    }
    const next = URL.createObjectURL(blob)
    setUrl(next)
    return () => URL.revokeObjectURL(next)
  }, [blob])
  return url
}
function decode(asset: Asset) {
  if (!['image/svg+xml', 'image/png'].includes(asset.mimeType)) throw Error('返回格式无法预览')
  return new Blob([Uint8Array.from(atob(asset.data), (c) => c.charCodeAt(0))], { type: asset.mimeType })
}
export function ArtworkPanel(props: Props) {
  const [open, setOpen] = useState(false)
  return (
    <>
      <button type="button" className="yx-ms-btn" onClick={() => setOpen(true)}>
        素材处理 · 矢量化与高清放大
      </button>
      {open && createPortal(<Compare {...props} close={() => setOpen(false)} />, document.body)}
    </>
  )
}
function Compare({ projectId, row, readCanvas, close }: Props & { close: () => void }) {
  const dialog = useRef<HTMLDialogElement>(null)
  const [file, setFile] = useState<Blob | null>(null)
  const [mode, setMode] = useState<Mode>('ink')
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const [layout, setLayout] = useState(false)
  const [checked, setChecked] = useState(false)
  const [result, setResult] = useState<{ meta: Result; layer: Blob; draft: Blob | null } | null>(null)
  const [zoom, setZoom] = useState(false)
  const input = useRef<HTMLInputElement>(null)
  const pending = useRef<AbortController | null>(null)
  const original = useUrl(file),
    after = useUrl(result?.layer ?? null),
    proof = useUrl(result?.draft ?? null)
  const r = result?.meta
  useEffect(() => {
    const el = dialog.current!
    el.showModal()
    return () => {
      pending.current?.abort()
      el.close()
    }
  }, [])
  function reset() {
    setError('')
    setChecked(false)
    setResult(null)
  }
  function choose(blob: Blob | null) {
    reset()
    if (!blob || !['image/png', 'image/jpeg'].includes(blob.type) || blob.size > 11 * 1024 ** 2 || !blob.size) {
      setFile(null)
      setError('请选择 11 MB 以内的 PNG 或 JPEG。')
      return
    }
    setFile(blob)
  }
  async function run() {
    if (!file || busy || pending.current) return
    reset()
    setBusy(true)
    const ctrl = (pending.current = new AbortController())
    const form = new FormData()
    form.set('file', file, 'layer')
    form.set('mode', mode)
    form.set('expectedRevision', String(row.revision))
    if (layout && mode === 'upscale') form.set('layout', 'yes')
    try {
      const url =
        '/study/api/projects/' +
        encodeURIComponent(projectId) +
        '/studio/sheet/items/' +
        encodeURIComponent(row.rowId) +
        '/artwork'
      const response = await fetch(url, {
        method: 'POST',
        body: form,
        signal: AbortSignal.any([ctrl.signal, AbortSignal.timeout(60000)]),
      })
      const body = await response.json().catch(() => null)
      if (!response.ok) throw Error(body?.message || '处理失败，请检查素材或稍后再试')
      if (
        !body ||
        body.projectId !== projectId ||
        body.rowId !== row.rowId ||
        body.revision !== row.revision ||
        body.mode !== mode
      )
        throw Error('返回结果与物料不一致，请刷新后再试')
      setResult({
        meta: body,
        layer: decode({ data: body.data, mimeType: body.output.mimeType }),
        draft: body.draft ? decode(body.draft) : null,
      })
    } catch (e) {
      if (!ctrl.signal.aborted) setError((e as Error).message)
    } finally {
      pending.current = null
      setBusy(false)
    }
  }
  const ext = mode === 'upscale' ? 'png' : 'svg'
  return (
    <dialog
      ref={dialog}
      className="yx-quality"
      onKeyDown={(e) => e.stopPropagation()}
      onCancel={close}
      aria-label="素材处理"
    >
      <header>
        <div>
          <small>
            {row.name}　/　{row.size?.text}　·　清单 v{row.revision}
          </small>
          <h2>素材处理</h2>
        </div>
        <button type="button" onClick={close}>
          关闭
        </button>
      </header>
      <main>
        <div className="yx-quality-tools">
          {choices.map(([key, name]) => (
            <button
              type="button"
              key={key}
              disabled={busy}
              aria-pressed={mode === key}
              onClick={() => {
                reset()
                setMode(key)
              }}
            >
              {name}
            </button>
          ))}
        </div>
        <p>{choices.find((c) => c[0] === mode)![2]}</p>
        <input
          hidden
          type="file"
          ref={input}
          accept="image/png,image/jpeg"
          onChange={(e) => {
            if (e.target.files?.length) choose(e.target.files[0]!)
            e.target.value = ''
          }}
        />
        <div className="yx-quality-tools">
          <button type="button" disabled={busy} onClick={() => input.current?.click()}>
            选择文件
          </button>
          {readCanvas && (
            <button
              type="button"
              disabled={busy}
              onClick={async () => {
                setBusy(true)
                try {
                  choose(await readCanvas())
                } catch {
                  setError('无法读取画布')
                } finally {
                  setBusy(false)
                }
              }}
            >
              取当前画布图
            </button>
          )}
          <button type="button" disabled={!file} onClick={() => setZoom(!zoom)}>
            {zoom ? '适应窗口' : '放大对比'}
          </button>
          <button type="button" data-primary disabled={!file || busy} onClick={() => void run()}>
            {busy ? '正在处理…' : '开始处理'}
          </button>
        </div>
        {mode === 'upscale' && row.confirmed && row.materialId !== 'keyvisual' && (
          <p>
            <label>
              <input
                type="checkbox"
                checked={layout}
                disabled={busy}
                onChange={(e) => {
                  reset()
                  setLayout(e.target.checked)
                }}
              />{' '}
              使用已保存的清单文字另出排版预览
            </label>
          </p>
        )}
        {error && <p role="alert">{error}</p>}
        <div className={'yx-quality-pair' + (zoom ? ' zoom' : '')}>
          <figure>
            <figcaption>原图 {r && r.original.width + ' × ' + r.original.height}</figcaption>
            <div>
              {original ? <img alt="原始素材" src={original} /> : <span>PNG / JPEG · 最高 419 万像素</span>}
            </div>
          </figure>
          <figure>
            <figcaption>
              {r
                ? r.engine +
                  ' · ' +
                  (r.paths === null ? r.output.width + ' × ' + r.output.height : r.paths + ' 条路径')
                : '处理结果'}
            </figcaption>
            <div>
              {after ? (
                <img alt="处理后素材" src={after} />
              ) : (
                <span role="status">{busy ? '正在计算…' : '原图会保留'}</span>
              )}
            </div>
          </figure>
        </div>
        {r?.outputPrint && (
          <p>
            按清单全幅估算，原图 {r.sourcePrint?.effective.toFixed(2)} PPI，放大后{' '}
            {r.outputPrint.effective.toFixed(2)} PPI，建议至少 {r.outputPrint.minimum} PPI。放大不保证细节达标。
          </p>
        )}
        {proof && (
          <figure>
            <figcaption>清单套版预览 · 待核对</figcaption>
            <img src={proof} alt="套版预览" />
          </figure>
        )}
        {r?.draftWarning && <p role="alert">{r.draftWarning}</p>}
        {layout && r && !r.draftWarning && mode === 'upscale' && !proof && (
          <p>未套版。请核对清单文字、成品比例及输出尺寸（排版预览限 600 万像素）。</p>
        )}
        {r && mode === 'ink' && (
          <p>
            请逐字核对{row.values?.title ? '「' + row.values.title + '」' : ''}
            ，尤其是细笔画和字内空白。描摹不会纠正错字。
          </p>
        )}
        {r && (
          <label>
            <input type="checkbox" checked={checked} onChange={(e) => setChecked(e.target.checked)} />{' '}
            我已对照原图检查细节和文字
          </label>
        )}
      </main>
      <footer>
        <small>不调用生图 · 不扣积分 · 不自动归档</small>
        {checked && result && after && (
          <a download={row.name + '-素材.' + ext} href={after}>
            下载 {ext.toUpperCase()}
          </a>
        )}
        {checked && proof && (
          <a download={row.name + '-套版预览.' + ext} href={proof}>
            下载套版预览
          </a>
        )}
      </footer>
    </dialog>
  )
}
