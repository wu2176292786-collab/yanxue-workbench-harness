import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { asPrintInput } from './print-quick.ts'
import type { StudioApi } from './StudioSlots.tsx'
import type { SheetItem } from './sheet-api.ts'
import { previewPrint, queuePress, type PrintProof } from './print-api.ts'

export const bannerModel = 'gpt-image-2.6-flare'
export const bannerRatio = (ratios:string[]) => ['3:1','2:1','16:9','3:2'].find(r=>ratios.includes(r))
export type BannerRequest = { rowId: string; revision: number; prompt: string; before?: string }

type Props = {
  projectId: string
  row: SheetItem
  api: StudioApi
  signal: AbortSignal
  busy: boolean
  price?: number
  request?: BannerRequest
  reason: string
  start(file?: Blob): void
  clear(): void
  input?: { blob: Blob; rowId: string; revision: number }
}

function BannerProof({ input, row, projectId, signal, clear }: Props) {
  const dialog = useRef<HTMLDialogElement>(null)
  const [proof, setProof] = useState<PrintProof>()
  const [url, setUrl] = useState('')
  const [error, setError] = useState('')
  const [seen, setSeen] = useState(false)
  const [dpi, setDpi] = useState<75 | 150>(75)
  const [approved, approve] = useState(false)
  const [sending, setSending] = useState(false)
  const [done, setDone] = useState(false)
  const pending = useRef(false)
  useLayoutEffect(() => {
    const el = dialog.current!
    el.showModal()
    return () => el.close()
  }, [])
  useEffect(() => {
    const scope = new AbortController()
    const combined = AbortSignal.any([scope.signal, signal])
    let src = ''
    previewPrint({ projectId, rowId: row.rowId, revision: input!.revision }, input!.blob, 'banner', combined)
      .then(result => {
        if (combined.aborted) return
        src = URL.createObjectURL(result.png)
        setUrl(src)
        setProof(result)
      }).catch(e => { if (!combined.aborted) setError(e.message) })
    return () => { scope.abort(); if (src) URL.revokeObjectURL(src) }
  }, [input, projectId, row.rowId, signal])
  const issue = proof && (!proof.dualPress ? '双阶段服务暂不可用，请稍后重新排版，无需再次生图。' : proof.dualPress.reason)
  async function submit() {
    if (!proof || issue || !approved || !seen || pending.current || done || signal.aborted) return
    pending.current = true
    setSending(true)
    setError('')
    try {
      await queuePress(proof, 3, signal, undefined, 0, dpi)
      setDone(true)
      window.dispatchEvent(new Event('study:sheet-changed'))
    } catch (e) {
      if (!signal.aborted) setError((e as Error).message + ' 请先查看清单进度。')
    } finally { pending.current = false; setSending(false) }
  }
  return createPortal(<dialog ref={dialog} className="yx-b-dialog yx-print" aria-label="条幅独立排版校样"
    onKeyDown={e => e.stopPropagation()} onCancel={e => { e.preventDefault(); if (!pending.current) clear() }}>
    <header><div><h2>条幅独立排版校样</h2><p>{row.size?.text} · {dpi} DPI · 四边各出血 3 mm</p></div>
      <button type="button" disabled={sending} onClick={clear}>返回</button></header>
    <section className="yx-b-list">
      {!proof && !error && <p role="status">正在拼接两端插画，排入清单文字…</p>}
      {url && <a href={url} target="_blank" rel="noreferrer">
        <img style={{width:'100%',display:'block'}} src={url} alt="条幅净成品校样，点击放大" onLoad={() => setSeen(true)} />
        放大核对排版</a>}
      <strong>{row.values?.title}</strong>
      <p>{[row.values?.organization,row.values?.subtitle,row.values?.date].filter(Boolean).join('　｜　')}</p>
      {proof?.dualPress?.hd && !done && <fieldset disabled={sending} style={{border:0,margin:0,padding:0}}>
        <legend>印刷分辨率</legend>
        <div style={{display:'flex',gap:16,flexWrap:'wrap'}}>
          {([75,150] as const).map(value => <label key={value} className="yx-print-check">
            <input type="radio" name="banner-dpi" checked={dpi === value}
              onChange={() => { setDpi(value); approve(false) }} />
            {value === 75 ? '75 DPI 标准印刷' : '150 DPI 高清印刷'}
          </label>)}
        </div>
        <small>{dpi === 150 ? '分块增强后合成单页 PDF，适合近看，耗时较长。' : '常规条幅，制版更快。'}任务按顺序逐张处理。</small>
      </fieldset>}
      {proof && proof.baseScan !== 'clean' && <p className="yx-b-warning">
        {proof.baseScan === 'residue' ? '原图疑似含字' : '未完成底图残字检测'}，请检查插画内是否有多余文字。</p>}
      {(issue || error) && <p role="alert" className="yx-b-warning">{issue || error}</p>}
      {done ? <p role="status">已提交 {dpi} DPI 印刷任务。请在物料清单查看进度，完成后下载含字 8K 成图和印刷 PDF。</p> :
        <p>只对插画进行双阶段 AI 超分，文字以矢量轮廓排入 PDF。制版无需再次生图。</p>}
    </section>
    {!done && <footer><label className="yx-print-check"><input type="checkbox" disabled={!seen || sending}
      checked={approved} onChange={e => approve(e.target.checked)} />已核对文字、两端插画和裁切范围</label>
      <button type="button" className="yx-b-primary" disabled={!approved || !seen || sending || !!issue} onClick={() => void submit()}>
        {sending ? '正在提交…' : '提交双阶段超分并制作 PDF'}</button></footer>}
  </dialog>,document.body)
}

export function BannerStudio(props: Props) {
  const { api, projectId, row, busy, start, price, reason, request, input } = props
  const [error,setError] = useState('')
  const selected = api.selected?.projectId === projectId ? api.selected : null
  const matches = !!request && request.rowId === row.rowId && request.revision === row.revision &&
    selected?.prompt === request.prompt && selected.id !== request.before
  const [auto,setAuto] = useState<Props['input']>()
  const latest = useRef({id:selected?.id, start})
  useLayoutEffect(() => { latest.current={id:selected?.id, start} })
  const dismissed = useRef<string | undefined>(undefined)
  const activeId = matches ? selected?.id : undefined
  useEffect(() => {
    if (!activeId || busy || dismissed.current === activeId || input || !api.selectedBlob) return
    let current=true
    Promise.resolve(api.selectedBlob()).then(async blob => {
      if (!current) return
      if (!blob) throw Error('请从历史记录选择插画，再点击排版')
      const image = await asPrintInput(blob)
      if (current) setAuto({rowId:row.rowId,revision:row.revision!,blob:image})
    }).catch(e => { if (current) setError(e.message) })
    return () => { current=false }
  }, [activeId,busy,input,row.rowId,row.revision])
  const art = input ?? (matches ? auto : undefined)
  const close = () => { dismissed.current=activeId; setAuto(undefined); props.clear() }
  const pickCanvas = async () => {
    setError('')
    try {
      const blob=await api.selectedBlob?.()
      if (!blob) throw Error('无法读取当前画布，请重新选择插画')
      const image=await asPrintInput(blob)
      if (latest.current.id!==selected?.id) throw Error('画布已变化，请重新选择')
      latest.current.start(image)
    } catch(e) { setError((e as Error).message) }
  }
  const configured = api.model === bannerModel
  const available = api.models.some(m => m.value === bannerModel)
  return <section className="yx-ms-field yx-banner-flow" aria-label="AI 条幅制版">
    <strong>AI 条幅制版 · 独立排字</strong>
    <p className="yx-ms-hint">GPT Image 2.6 只画两端插画。保存当前清单文字并排版，核对后输出 8K 成图和印刷 PDF。</p>
    {reason && <p className="yx-ms-warn">{reason}</p>}
    {!configured ? available ?
      <button type="button" className="yx-ms-btn" disabled={busy} onClick={() => api.setModel(bannerModel)}>切换到 GPT Image 2.6 Flare</button>
      : <p>当前渠道没有 GPT Image 2.6 Flare，可使用已有插画。</p>
      : <>
        <p className="yx-ms-hint">以补充要求或主标题为画面主题，不附带校名、日期或参考图。</p>
        <p className="yx-ms-hint">{bannerRatio(api.ratios) ? '插画画幅 '+bannerRatio(api.ratios)+'，两端等比放置，中间独立排字。' : '当前渠道不支持横向插画。'}</p>
        <button type="button" className="yx-ms-btn" disabled={busy || !!reason || !api.configured || price === undefined || !bannerRatio(api.ratios)}
          onClick={() => {setError(''); start()}}>生成无字插画并排版 · {price === undefined ? '等待报价' : price + ' 积分 / 1 张'}</button>
      </>}
    {selected && api.selectedBlob && <button type="button" className="yx-ms-link" disabled={busy || !!reason}
      onClick={() => void pickCanvas()}>用当前画布排版 · 不生图</button>}
    <label className="yx-ms-link">上传无字双景插画排版
      <input type="file" accept="image/png,image/jpeg" disabled={busy || !!reason} onChange={e => {
        const file=e.target.files?.[0];e.target.value=''; if(file){setError(''); start(file)}
      }}/></label>
    {error && <p role="alert">{error}</p>}
    {art && art.rowId===row.rowId && art.revision===row.revision &&
      <BannerProof {...props} clear={close} input={art}/>}
  </section>
}
