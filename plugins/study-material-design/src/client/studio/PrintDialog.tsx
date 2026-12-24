import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { PressOrder } from './PressJob.tsx'
import { MaterialReview } from './MaterialReview.tsx'
import {
  canPrint,
  previewPrint,
  savePrint,
  type PrintMode,
  type PrintProof,
  type PrintTarget,
} from './print-api.ts'
import type { SheetItem } from './sheet-api.ts'

type Props = PrintTarget & {
  name: string
  size: string
  allowTitle: boolean
  signal: AbortSignal
  image?: Blob
  close(): void
  skip?(): void
  saved(id: string): void
}
function useSource(blob?: Blob | null) {
  const [src, set] = useState('')
  useEffect(() => {
    if (!blob) {
      set('')
      return
    }
    const url = URL.createObjectURL(blob)
    set(url)
    return () => URL.revokeObjectURL(url)
  }, [blob])
  return src
}
function Card({
  proof,
  selected,
  pick,
  name,
  locked,
}: {
  proof: PrintProof
  selected: boolean
  pick(): void
  name: string
  locked: boolean
}) {
  const url = useSource(proof.png),
    vector = useSource(proof.vector)
  const [shown, setShown] = useState(false)
  const p = proof.print
  return (
    <div className="yx-print-card" data-active={selected}>
      <button type="button" disabled={locked || !shown} aria-pressed={selected} onClick={pick}>
        <b>{proof.label}</b>
        <span>{selected ? '已选用' : '选用此版'}</span>
        {url && <img src={url} onLoad={() => setShown(true)} alt={proof.label + '成稿'} />}
      </button>
      <p>
        {proof.width} × {proof.height} px · {p.effective.toFixed(1)} PPI
      </p>
      {proof.mode === 'ink' ? (
        <p>以 SVG 送印，PNG 用于核对。</p>
      ) : (
        <>
          {proof.baseScan === 'residue' && <p className="yx-b-warning">底图疑似含字，请检查重影和错字</p>}
          {proof.baseScan === 'unavailable' && <p className="yx-b-warning">未能检测底图残字，请人工核对</p>}
          {proof.mode === 'physical' && <p>按成品尺寸排字，不含出血</p>}
          {proof.cropped && <p className="yx-b-warning">已裁切，核对四边和主体</p>}
          {proof.offRatio && <p className="yx-b-warning">画幅与成品比例不同</p>}
          {!p.pass && <p className="yx-b-warning">低于建议的 {p.minimum} PPI</p>}
        </>
      )}
      {shown && (
        <div>
          <a href={url} target="_blank" rel="noreferrer">
            放大查看
          </a>
          <a href={url} download={name + '-' + proof.label + '.png'}>
            下载 PNG
          </a>
          {vector && (
            <a href={vector} download={name + '-艺术字.svg'}>
              下载 SVG
            </a>
          )}
        </div>
      )}
    </div>
  )
}

export function PrintDialog(props: Props) {
  const { name, size, image, signal, allowTitle } = props
  const [proofs, setProofs] = useState<PrintProof[]>([])
  const [selected, choose] = useState<PrintProof | null>(null)
  const [checked, check] = useState(false)
  const [error, setError] = useState('')
  const [busy, setBusy] = useState('')
  const dialog = useRef<HTMLDialogElement>(null)
  const pending = useRef<AbortController | null>(null)
  const saving = useRef(false)
  const original = useSource(image)
  const pick = (proof: PrintProof | null) => {
    choose(proof)
    check(false)
  }
  const calculate = async (input: Blob, mode: PrintMode) => {
    if (pending.current || signal.aborted) return
    const run = (pending.current = new AbortController())
    const scope = AbortSignal.any([signal, run.signal])
    setError('')
    if (mode === 'standard') {
      setProofs([])
      pick(null)
    }
    if (mode === 'ink') {
      setProofs((old) => old.filter((p) => p.mode !== 'ink'))
      pick(null)
    }
    const render = async (kind: PrintMode) => {
      setBusy(
        kind === 'standard'
          ? '正在准备原稿…'
          : kind === 'ink'
          ? '正在描摹字样并套版…'
          : '正在按成品比例裁切并放大…'
      )
      const proof = await previewPrint(props, input, kind, scope)
      scope.throwIfAborted()
      setProofs((old) => [...old.filter((p) => p.mode !== kind), proof])
      return proof
    }
    try {
      const proof = await render(mode)
      if (mode === 'standard' && (!proof.print.pass || proof.offRatio)) await render('upscale')
    } catch (e) {
      if (!scope.aborted) setError((e as Error).message + ' 可保留已有版本或更换素材。')
    } finally {
      if (pending.current === run) {
        pending.current = null
        setBusy('')
      }
    }
  }
  useLayoutEffect(() => {
    const el = dialog.current!
    el.showModal()
    return () => {
      pending.current?.abort()
      pending.current = null
      el.close()
    }
  }, [])
  useEffect(() => {
    if (image) void calculate(image, 'standard')
  }, [image])
  const save = async () => {
    if (!selected || !checked || pending.current || saving.current || signal.aborted) return
    saving.current = true
    setBusy('正在核对版本并保存到素材中心…')
    setError('')
    try {
      const id = await savePrint(selected, signal)
      if (!signal.aborted) props.saved(id)
    } catch (e) {
      if (!signal.aborted) setError((e as Error).message + ' 若网络中断，请先在素材中心核实。')
    } finally {
      saving.current = false
      setBusy('')
    }
  }
  const standard = proofs.find((p) => p.mode === 'standard')
  const title = proofs[0]?.title
  const upload = (mode: 'ink' | 'standard', label: string) => (
    <label className="yx-print-upload">
      {label}
      <input
        type="file"
        disabled={!!busy}
        accept="image/png,image/jpeg"
        onChange={(e) => {
          const file = e.target.files?.[0]
          e.target.value = ''
          if (file) void calculate(file, mode)
        }}
      />
    </label>
  )
  return createPortal(
    <dialog
      ref={dialog}
      className="yx-b-dialog yx-print"
      aria-label="核对印刷稿"
      onKeyDown={(e) => e.stopPropagation()}
      onCancel={(e) => {
        e.preventDefault()
        if (!saving.current) props.close()
      }}
    >
      <header>
        <div>
          <h2>
            核对印刷稿 <small>{name}</small>
          </h2>
          <p>
            {size} · 清单 v{props.revision} · 不生图，不扣积分
          </p>
        </div>
        <button type="button" disabled={saving.current} onClick={props.close}>
          返回
        </button>
      </header>
      <section className="yx-b-list">
        <p>请核对原稿文字和清单内容。低于建议精度或比例不符时，自动准备高清候选。放大后仍需核对细节。</p>
        <div className="yx-print-options">
          {original && (
            <a target="_blank" href={original} rel="noreferrer">
              查看原底图
            </a>
          )}
          {!image && upload('standard', '上传原稿')}
          {allowTitle && upload('ink', '上传独立艺术字')}
          {standard?.physical && !proofs.some((p) => p.mode === 'physical') && !busy && (
            <button type="button" className="yx-b-save" onClick={() => void calculate(standard.input, 'physical')}>
              按成品尺寸制作 {standard.physical.width} × {standard.physical.height} px
            </button>
          )}
          {standard && !proofs.some((p) => p.mode === 'upscale') && !busy && (
            <button type="button" className="yx-b-save" onClick={() => void calculate(standard.input, 'upscale')}>
              制作 2× 高清版
            </button>
          )}
        </div>
        {allowTitle && <p>请传白底黑字。艺术字版会替换原背景，按项目配色单独套版。描摹不会纠错。</p>}
        {title && (
          <p>
            <strong>清单标题　{title}</strong>
          </p>
        )}
        {busy && <p role="status">{busy}</p>}
        {error && (
          <p className="yx-b-warning" role="alert">
            {error}
          </p>
        )}
        <div className="yx-print-grid">
          {proofs.map((proof) => (
            <Card
              key={proof.proofId}
              proof={proof}
              selected={proof === selected}
              name={name.replaceAll('/', '-')}
              locked={!!busy}
              pick={() => pick(proof)}
            />
          ))}
        </div>
        {standard?.pressAvailable === false && <p>后台印刷服务暂时离线，仍可核对和下载当前版本。</p>}
        {standard?.pressAvailable && (
          <PressOrder key={standard.proofId} proof={standard} signal={signal} locked={!!busy} />
        )}
      </section>
      <footer>
        <label className="yx-print-check">
          <input
            type="checkbox"
            checked={checked}
            disabled={!selected || !!busy}
            onChange={(e) => check(e.target.checked)}
          />
          {selected ? '我已逐字核对' + selected.label + '，检查过版式和裁切范围' : '请先选择一版成稿'}
        </label>
        <p>保存成稿后仍须确认验收，后台印刷 PDF 单独管理。高清版的像素增加不保证细节真实。</p>
        <div className="yx-b-actions">
          {props.skip ? (
            <button type="button" disabled={saving.current} onClick={props.skip}>
              跳过这张
            </button>
          ) : (
            <span />
          )}
          <button
            type="button"
            className="yx-b-primary"
            disabled={!checked || !selected || !!busy}
            onClick={() => void save()}
          >
            保存选用稿并验收
          </button>
        </div>
      </footer>
    </dialog>,
    document.body
  )
}

// An existing file can enter the same review flow without a generation request.
export function PrintExisting({
  row,
  projectId,
  signal,
}: {
  row: SheetItem
  projectId: string
  signal: AbortSignal
}) {
  const [open, setOpen] = useState(false)
  const [asset, setAsset] = useState('')
  if (
    !row.size ||
    !row.confirmed ||
    row.missing?.length ||
    !canPrint(row, row.size.unit) ||
    row.revision === undefined
  )
    return null
  const ratio = row.size.w / row.size.h
  return (
    <>
      <button className="yx-ms-btn" type="button" onClick={() => setOpen(true)}>
        {asset ? '继续验收印刷稿' : '用已有素材制作印刷稿'}
      </button>
      {open &&
        (asset ? (
          <MaterialReview
            projectId={projectId}
            rowId={row.rowId}
            assetId={asset}
            signal={signal}
            expectedRevision={row.revision}
            onClose={() => setOpen(false)}
            onAccepted={() => {
              setOpen(false)
              setAsset('')
            }}
          />
        ) : (
          <PrintDialog
            projectId={projectId}
            rowId={row.rowId}
            revision={row.revision}
            name={row.name}
            size={row.size.text}
            signal={signal}
            allowTitle={row.materialId === 'banner' && !!row.values?.title && ratio >= 3 && ratio <= 20}
            close={() => setOpen(false)}
            saved={setAsset}
          />
        ))}
    </>
  )
}
