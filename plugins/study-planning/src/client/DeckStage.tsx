import { useEffect, useRef, useState } from 'react'
import { ShowcasePilot } from './ShowcasePilot.tsx'
import type { Artifact } from './api.ts'
import { chooseDeckPage, deckFeedbackNote, type DeckFeedbackKind, type DeckFeedbackRequest } from './deck-feedback.ts'
import type { StudioCtx } from './Studio.tsx'

import { stageInfo, type StageInfo } from './deck-entry.ts'

export function DeckStage({ artifact, ctx, close, entry = false, open = true, returnPage, onFeedback }: {
  artifact: Artifact; ctx: StudioCtx; close: () => void; entry?: boolean; open?: boolean; returnPage?: number; onFeedback?: (request: DeckFeedbackRequest) => void
}) {
  const [info, setInfo] = useState<StageInfo | null>(null)
  const [version, setVersion] = useState(0)
  const [page, setPage] = useState(returnPage ?? 1)
  const [all, setAll] = useState(false)
  const stage = useRef<HTMLElement>(null)
  useEffect(() => {
    if (open && returnPage) { setPage(returnPage); setAll(false); stage.current?.scrollIntoView?.({ block: 'nearest' }) }
  }, [returnPage, open])
  const [follow, setFollow] = useState(true)
  const [err, setErr] = useState('')
  const [imgFailed, setImgFailed] = useState(false)
  const [instruction, setInstruction] = useState('')
  const [image, setImage] = useState<{ file: File; url: string } | null>(null)
  const [zoom, setZoom] = useState(false)
  const [uploading, setUploading] = useState(false)
  const [uploadError, setUploadError] = useState('')
  useEffect(() => () => { if (image) URL.revokeObjectURL(image.url) }, [image])
  function choose(file?: File) {
    if (!file) return
    setUploadError('')
    if (file.type !== 'image/png' || file.size > 6 * 1024 * 1024) {
      setUploadError('请选择一张不超过 6 MB 的 PNG。'); return
    }
    setImage({ file, url: URL.createObjectURL(file) }); setZoom(false)
  }
  const strip = useRef<HTMLDivElement>(null)
  const current = useRef<HTMLImageElement>(null)
  const params = new URLSearchParams({ project: ctx.snap.projectId, artifact: artifact.artifactId })
  const api = '/study-deck/api/stage?' + params
  useEffect(() => {
    const abort = new AbortController()
    setErr(''); setImgFailed(false)
    fetch(api, { signal: abort.signal, redirect: 'error', credentials: 'same-origin', cache: 'no-store' })
      .then(async response => {
        const value = await response.json()
        if (!response.ok) throw new Error(value?.message || '暂时无法读取文稿。')
        const metadata = stageInfo(value, artifact.url)
        if (!metadata) throw new Error('文稿已更新或页数未核实，请重新读取。')
        if (!abort.signal.aborted) {
          setInfo(metadata); setPage(n => Math.min(n, metadata.pages))
        }
      }).catch(error => { if (!abort.signal.aborted) { setInfo(null); setErr(error.message) } })
    return () => abort.abort()
  }, [api, version, artifact.url])
  useEffect(() => { setImgFailed(false) }, [page, all])
  const relativeToViewport = (img: HTMLImageElement) => {
    const r = img.getBoundingClientRect(), scroller = strip.current?.getBoundingClientRect()
    if (!img.complete || !img.naturalWidth || !r.width || !r.height) return 0
    const x = Math.max(0, Math.min(innerWidth, scroller?.right ?? innerWidth, r.right) - Math.max(0, scroller?.left ?? 0, r.left))
    const y = Math.max(0, Math.min(innerHeight, scroller?.bottom ?? innerHeight, r.bottom) - Math.max(0, scroller?.top ?? 0, r.top))
    return x * y / (r.width * r.height)
  }
  function feedback(kind: DeckFeedbackKind) {
    if (!onFeedback) return ''
    const token = crypto.randomUUID()
    onFeedback({ project: ctx.snap.projectId, source: artifact.artifactId, token, kind, at: Date.now() })
    return ` 请把 feedbackRequestId=${token} 原样传给精修/撤销工具。只在工具成功并返回 registrationNote 时，把该值原样填到登记成果的 note，展播厅才能带我回到改过的页；不写自制回执。`
  }
  function undo() {
    if (!canEdit || !info || all || imgFailed || uploading) return
    ctx.askAgent(`请只撤销演示文稿第 ${page} 页的最近一次精修。调用 study_undo_slide，传 deckPath=${JSON.stringify(info.deckPath)}、slideIndex=${page}、projectId=${ctx.snap.projectId}、artifactId=${artifact.artifactId}、stageVersion=${info.version}。只在撤销成功时按工具返回值登记新草稿。没有快照就说明，不改文件，不生图，不替我审核。${feedback('undo')}`)
  }
  const canEdit = !!info?.editable && !artifact.stale && artifact.reviewStatus !== 'approved' && !err
  async function ask() {
    if (!info || !info.editable || artifact.stale || artifact.reviewStatus === 'approved' || err || !instruction.trim()) return
    const observed = !follow || document.visibilityState !== 'visible' ? [] : all
      ? Array.from(strip.current?.querySelectorAll('img[data-page]') ?? []) as HTMLImageElement[]
      : current.current ? [current.current] : []
    const likely = chooseDeckPage(observed.map(img => ({ slideIndex: Number(img.dataset.page), visibleRatio: relativeToViewport(img) })))
    const context = likely ? { ...likely, deckPath: info.deckPath, totalPages: info.pages,
      observedAt: Date.now(), follow: true, version: info.version } : null
    const target = context ? '未明写页码时，将下面的展播信息原样传给 study_inspect_slide 的 stageContext；不能用就问页码。'
      : '没读到清楚的当前页。如果我没明写页码，先问我。'
    let attachment = ''
    if (image) {
      setUploading(true); setUploadError('')
      try {
        const response = await fetch('/study-deck/api/stage/attachment?' + params + '&version=' + info.version, {
          method: 'POST', headers: { 'content-type': 'image/png' }, credentials: 'same-origin', body: image.file,
        })
        const result = await response.json()
        if (!response.ok) throw new Error(result.message || '图片没有上传。')
        attachment = result.attachment
      } catch (error) { setUploadError((error as Error).message); return } finally { setUploading(false) }
    }
    ctx.askAgent(`请精修项目 ${ctx.snap.projectId} 的演示文稿 ${JSON.stringify(info.deckPath)}，只改我点名的元素。写明了页码时优先用它。${target} 先用 study_inspect_slide 查看，再用 study_edit_slide 核对当前文稿并另存新稿；编辑时传 projectId=${ctx.snap.projectId}、artifactId=${artifact.artifactId}、stageVersion=${info.version} 和刚取得的核对码，不原地改文件。成功后登记新草稿，不替我审核。不生图。${feedback('edit')}\n${context ? '展播信息：' + JSON.stringify(context) + '\n' : ''}${attachment ? '已上传用于替换的 PNG，只有明确要求替换某个已有图片时，传 replacementImage，attachment=' + attachment + '；需从查看结果选出唯一图片编号，不确定就问。\n' : ''}我的要求：${instruction.trim()}`)
  }
  function src(n: number) { return api + '&page=' + n + '&version=' + info!.version }
  function refresh() { setInfo(null); setVersion(v => v + 1) }
  return <>
  {entry && !open && !info && (err ? <div className="sp-callout warn" role="alert">{err}
    <button type="button" className="sp-btn small" onClick={refresh}>重新读取</button>
  </div> : <p role="status">正在核对页数，查询美化所需积分…</p>)}
  {open && <section ref={stage} className="sp-card" aria-label="演示文稿展播厅">
    <div className="sp-day-head"><h4>展播厅 · {artifact.title}</h4></div>
    <div className="sp-row-actions">
      <button type="button" className="sp-btn small" onClick={refresh}>刷新预览</button>
      {!entry && artifact.url && <a className="sp-btn small" href={artifact.url} download>下载 PPTX</a>}
      <button type="button" className="sp-btn small" onClick={close}>关闭展播</button>
    </div>
    {err ? <p role="alert">{err}</p> : !info ? <p role="status">正在排版预览…</p> : <>
      <div className="sp-row-actions">
        <button type="button" className="sp-btn small" aria-pressed={!all} onClick={() => setAll(false)}>单页</button>
        <button type="button" className="sp-btn small" aria-pressed={all} onClick={() => setAll(true)}>平铺</button>
        <label><input type="checkbox" checked={follow} onChange={e => setFollow(e.target.checked)} /> 优先看当前页</label>
      </div>
      {!all && <div className="sp-row-actions">
        <button type="button" className="sp-btn small" onClick={() => setPage(n => n - 1)} disabled={page <= 1}>上一页</button>
        <label>第 <select value={page} aria-label="幻灯片页码" onChange={e => setPage(Number(e.target.value))}>
          {Array.from({ length: info.pages }, (_, i) => <option key={i} value={i + 1}>{i + 1}</option>)}
        </select> / {info.pages} 页</label>
        <button type="button" className="sp-btn small" onClick={() => setPage(n => n + 1)} disabled={page >= info.pages}>下一页</button>
      </div>}
      <div ref={strip} style={{ maxHeight: '54vh', overflowY: 'auto' }}>
        {all ? Array.from({ length: info.pages }, (_, i) =>
          <figure key={i} style={{ margin: '0 0 1em', minHeight: 110 }}>
            <img data-page={i + 1} src={src(i + 1)} alt={'第 ' + (i + 1) + ' 页'} loading="lazy" style={{ display: 'block', width: '100%' }} />
            <figcaption><button type="button" className="sp-btn small" onClick={() => { setPage(i + 1); setAll(false) }}>打开第 {i + 1} 页</button></figcaption>
          </figure>) : <img key={src(page)} ref={current} data-page={page} src={src(page)} alt={'第 ' + page + ' 页'} onError={() => setImgFailed(true)}
            style={{ display: 'block', width: '100%' }} />}
      </div>
      {imgFailed && <p role="alert">这页未加载，文稿可能已经更新。请刷新后再定位。</p>}
      {canEdit ? <>
        {returnPage && <p role="status">已回到新稿第 {returnPage} 页，原稿保留。</p>}
        {!all && deckFeedbackNote(artifact.note)?.kind !== 'undo' && artifact.url?.startsWith('/study-deck/files/proposal-edit-') &&
          <button type="button" className="sp-btn small" disabled={imgFailed || uploading} onClick={undo}>请助手撤销本页修改</button>}
        <label>想改哪里？<textarea className="sp-input" rows={2} value={instruction} onChange={e => setInstruction(e.target.value)}
          onPaste={e => { const file = Array.from(e.clipboardData.files)[0]; if (file) { e.preventDefault(); choose(file) } }} /></label>
        <div className="sp-row-actions">
          <label>替换图片（也可以粘贴）<input type="file" aria-label="选择替换图片" accept="image/png" onChange={e => { choose(e.currentTarget.files?.[0]); e.currentTarget.value = '' }} /></label>
          {image && <><button className="sp-btn small" type="button" aria-expanded={zoom} onClick={() => setZoom(x => !x)}>查看所选图片</button>
            <button className="sp-btn small" type="button" onClick={() => setImage(null)}>移除图片</button></>}
        </div>
        {image && <img alt="所选替换图片" src={image.url} style={{ maxWidth: zoom ? '100%' : 120, maxHeight: zoom ? '55vh' : 85 }} />}
        {uploadError && <p role="alert">{uploadError}</p>}
        <button type="button" className="sp-btn small" disabled={!instruction.trim() || imgFailed || uploading} onClick={() => void ask()}>填入对话，确认后发送</button>
      </> : <p className="sp-muted">这份文稿仅供查看。更新策划或手册正文后，可另做新版本。</p>}
    </>}
  </section>}
  {/* Opening or closing the preview must not remount a running batch. */}
  {info && !err && !artifact.stale && artifact.type === 'proposal' &&
    <ShowcasePilot key={JSON.stringify([ctx.snap.projectId, artifact.artifactId, info.version, info.pages])}
      entry={entry} pageCount={info.pages} project={ctx.snap.projectId} artifact={artifact.artifactId} version={info.version} />}
  </>
}
