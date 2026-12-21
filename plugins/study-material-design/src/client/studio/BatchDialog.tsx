import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { ChevronDown, Download, Sparkles, X } from 'lucide-react'
import { validRasterBlob } from './raster-export.ts'
import { PrintDialog } from './PrintDialog.tsx'
import { canPrint } from './print-api.ts'
import { MaterialReview } from './MaterialReview.tsx'
import { saveBatchDraft, problems, runBatch, unitPrice, type BatchEntry } from './batch.ts'
import { sizeLabel, type SizeUnit } from './materials.ts'
import { MATERIAL_PROMPTS, nearestRatio } from './prompts.ts'
import { getVisual, fetchHeroBlob, type VisualDoc } from './visual.ts'
import { approveBackground, backgroundAvailable } from './background-batch.ts'
import { ratiosForApproval, caveatFor, fetchImageCapabilities, ratiosForModel, type ImageCapabilities } from './capabilities.ts'
import type { StudioApi } from './StudioSlots.tsx'
import type { ProjectScope } from './workspace.ts'
import type { StudioState } from './store.ts'

interface Setup {
  visual: VisualDoc
  background: boolean
  reference?: File
  preview: string
  cost: number
  caps: ImageCapabilities | null
  model: string
}

interface Result { status: string; blob?: Blob; archived?: boolean; assetId?: string; revision?: number }

async function download(image: Blob, entry: BatchEntry, index: number) {
  if (!validRasterBlob(image)) throw Error('原图过大或格式不支持，请从画布下载原图')
  const source = await createImageBitmap(image)
  try {
    const canvas = document.createElement('canvas')
    const px = entry.size.unit === 'px'
    canvas.width = px ? entry.size.w : source.width
    canvas.height = px ? entry.size.h : source.height
    const ctx = canvas.getContext('2d')
    if (!ctx) throw Error('当前浏览器无法转换图片，请在历史中下载原图')
    const scale = Math.min(canvas.width / source.width, canvas.height / source.height)
    const w = source.width * scale, h = source.height * scale
    if (entry.format === 'JPG') {
      ctx.fillStyle = 'white'
      ctx.fillRect(0, 0, canvas.width, canvas.height)
    }
    ctx.imageSmoothingQuality = 'high'
    ctx.drawImage(source, (canvas.width - w) / 2, (canvas.height - h) / 2, w, h)
    const blob = await new Promise<Blob | null>(resolve => canvas.toBlob(resolve, entry.format === 'PNG' ? 'image/png' : 'image/jpeg', .96))
    if (!blob) throw Error('转换失败，请在历史中下载原图')
    const link = document.createElement('a')
    link.href = URL.createObjectURL(blob)
    link.download = String(index + 1) + '-' + entry.material.name.replaceAll('/', '-') + '.' + entry.format.toLowerCase()
    link.click()
    setTimeout(() => URL.revokeObjectURL(link.href), 30000)
  } finally { source.close() }
}

function Fields({ entry, change, background }: { background?:boolean; entry: BatchEntry; change(patch: Partial<BatchEntry>): void }) {
  const { material, picked, size } = entry
  const set = (key: string, value: string) => change({ values: { ...entry.values, [key]: value } })
  return <>
    <div className="yx-b-inputs">
      <label>成品尺寸<select value={picked} onChange={ev => {
        const i = ev.target.value
        change(i === 'custom' ? { picked: i } : { picked: +i, size: material.sizes[+i]! })
      }}>
        {material.sizes.map((s, i) => <option key={i} value={i}>{sizeLabel(s)}</option>)}
        <option value="custom">自定义尺寸</option>
      </select></label>
      {!background && <label>下载格式<select value={entry.format} onChange={ev => change({ format: ev.target.value as BatchEntry['format'] })}>
        <option>PNG</option><option>JPG</option>
      </select></label>}
    </div>
    {picked === 'custom' && <div className="yx-b-inputs is-size">
      {(['w', 'h'] as const).map(key => <label key={key}>{key === 'w' ? '宽' : '高'}<input type="number" min="0" max="20000" step="any"
        value={size[key] || ''} onChange={ev => change({ size: { ...size, [key]: Number(ev.target.value) } })} /></label>)}
      <label>单位<select value={size.unit} onChange={ev => change({ size: { ...size, unit: ev.target.value as SizeUnit } })}>
        <option>cm</option><option>mm</option><option>px</option>
      </select></label>
    </div>}
    <div className="yx-b-inputs">
      {MATERIAL_PROMPTS[material.id]!.fields.map(f => {
        const props = { value: entry.values[f.key] ?? '', required: !!f.required, onChange: (ev: { target: { value: string } }) => set(f.key, ev.target.value) }
        return <label key={f.key}>{f.label}{f.required && ' *'}
          {f.options ? <select {...props}><option value="">未指定</option>{f.options.map(v => <option key={v}>{v}</option>)}</select>
            : f.multiline ? <textarea {...props} maxLength={f.max} rows={2} />
            : <input {...props} placeholder={f.placeholder} maxLength={f.max} />}
        </label>
      })}
      <label>风格<input value={entry.style} maxLength={80} placeholder="沿用项目风格" onChange={ev => change({ style: ev.target.value })} /></label>
      <label>补充要求<input value={entry.extra} maxLength={200} onChange={ev => change({ extra: ev.target.value })} /></label>
    </div>
  </>
}

export function BatchDialog({ api, scope, entries, state, onChange, onClose, onReload }: {
  api: StudioApi; scope: ProjectScope; state: StudioState; entries: BatchEntry[]
  onChange(next: BatchEntry[]): void; onClose(clear: boolean): void; onReload(): void
}) {
  const dialog = useRef<HTMLDialogElement>(null)
  const host = useRef(api)
  const running = useRef<AbortController | null>(null)
  const [setup, setSetup] = useState<Setup | null>(null)
  const [error, setError] = useState('')
  const [phase, setPhase] = useState<'review' | 'running' | 'finished'>('review')
  const [results, setResults] = useState<Record<string, Result>>({})
  const [expanded, setExpanded] = useState(entries[0]?.key)
  const reviewing = phase === 'review'
  const { projectId } = scope
  const referenceModel = api.referenceModel ?? ''
  const selectedModel = api.model
  useLayoutEffect(() => { host.current = api }, [api])
  useLayoutEffect(() => {
    const el = dialog.current!
    el.showModal()
    return () => { running.current?.abort(); el.close() }
  }, [])
  useEffect(() => {
    if (!projectId) return
    const controller = new AbortController()
    const signal = AbortSignal.any([controller.signal, scope.signal])
    let preview = ''
    async function load(id: string) {
      const visual = await getVisual(id, signal)
      const model=visual.hero?referenceModel:selectedModel
      if(!model)throw Error('请先选择支持当前生成方式的模型')
      const [cost,caps]=await Promise.all([unitPrice(model,signal),fetchImageCapabilities(signal)])
      const background=await backgroundAvailable(model,!!visual.hero,cost,signal)
      if(!visual.hero && !background)throw Error('当前未开启后台生成，请先设置项目主视觉')
      let reference:File|undefined
      if(visual.hero){
        const blob=await fetchHeroBlob(visual.hero,signal)
        if(!blob.size || !(background?/^image\/(png|jpeg)$/:/^image\/(png|jpeg|webp)$/).test(blob.type))throw Error('请使用 PNG 或 JPEG 项目主视觉')
        signal.throwIfAborted()
        preview=URL.createObjectURL(blob)
        reference=new File([blob],'key-visual.'+blob.type.split('/')[1],{type:blob.type})
      }
      setSetup({visual,cost,reference,preview,caps,model,background})
    }
    setSetup(null)
    setError('')
    load(projectId).catch(e => { if (!signal.aborted) setError(e.message) })
    return () => { controller.abort(); if (preview) URL.revokeObjectURL(preview) }
  }, [scope, projectId, referenceModel,selectedModel])

  const model=setup?.visual.hero?referenceModel:selectedModel
  const ratios = setup?.background?ratiosForApproval(api.ratios,model,setup.caps):ratiosForModel(api.ratios, model, setup?.caps)
  const ready = !!setup && setup.model === model && api.configured && (!setup.visual.hero||api.canReference) && (setup.background||!api.generating)
  const done = Object.values(results).filter(r => r.status.startsWith('已生成') || r.archived).length
  const issues = entries.map(e => {
    const p = problems(e)
    const ratio = nearestRatio(e.size, ratios)
    if (!ratio || caveatFor(ratio.value, model, setup?.caps)?.kind === 'rejects') p.push('模型不支持此画幅')
    return p
  })
  const [receipt,setReceipt]=useState(false)
  const [saving, setSaving] = useState(false)
  const [queue, setQueue] = useState<BatchEntry[]>([])
  const current = queue[0]
  const draft = current ? results[current.key] : undefined
  const archivable = entries.filter(e => e.row && results[e.key]?.blob && !results[e.key]?.archived)
  // 一次只预览一份。用户取消时保留这份素材，不上传队列中的其余图片。
  const reviewNext = async (targets: BatchEntry[]) => {
    const entry = targets[0]
    if (!entry || !entry.row || saving || !projectId || scope.signal.aborted) return
    const result = results[entry.key]
    if (!result?.blob) return
    setError('')
    if(!result.assetId && canPrint(entry.row,entry.size.unit)){
      if(result.revision===undefined){setError('缺少出图时的清单版本，请刷新后核对');return}
      setQueue(targets)
      return
    }
    setSaving(true)
    try {
      if (!result.assetId) {
        const { id } = await saveBatchDraft(projectId, entry, result.blob, scope.signal, undefined, undefined, result.revision)
        if (scope.signal.aborted) return
        setResults(prev => ({ ...prev, [entry.key]: { ...result, assetId: id } }))
      }
      setQueue(targets)
    } catch (e) {
      if (!scope.signal.aborted) setError((e as Error).message)
    } finally { setSaving(false) }
  }
  const close = () => { if (!running.current && !saving && !current) onClose(!reviewing) }
  const start = async () => {
    if (!ready || !setup || !reviewing || running.current || issues.some(p => p.length)) return
    if(setup.background && entries.some(e=>e.row?.run?.background?.state==='unknown') &&
      !window.confirm('上次派单结果未知，可能已扣费。请核对素材中心和积分记录。确认再次付费生成？')) return
    const controller = running.current = new AbortController()
    const signal = AbortSignal.any([controller.signal, scope.signal])
    setPhase('running')
    setError('')
    try {
      if(setup.background && projectId){
        const guard=()=>{
          signal.throwIfAborted()
          const h=host.current
          if(!h.configured || (setup.visual.hero?h.referenceModel:h.model)!==model || (setup.visual.hero&&!h.canReference))
            throw Error('模型已变化，请重新核对')
        }
        await approveBackground(projectId,entries,setup.visual,model,ratios,setup.cost,signal,guard)
        setReceipt(true)
        return
      }
      if(!setup.reference)throw Error('请先选择项目主视觉')
      api.showPreview()
      await runBatch({ entries, scope, state, visual: setup.visual, reference: setup.reference, ratios, price: setup.cost,
        signal, host: () => host.current,
        progress(key, status, blob, revision) {
          if (!signal.aborted) setResults(prev => ({ ...prev, [key]: { status, blob, revision } }))
        },
      })
    } catch (e) {
      setError(signal.aborted ? '后续任务已停止。已提交的图片仍可能生成和扣费，请在历史中核对。' : (e as Error).message)
    } finally {
      running.current = null
      setPhase('finished')
      if (!scope.signal.aborted) onReload()
    }
  }
  return createPortal(<dialog className="yx-b-dialog" ref={dialog} aria-labelledby="yx-b-title"
    onCancel={ev => { ev.preventDefault(); close() }}>
    <header><div>
      <h2 id="yx-b-title">{reviewing ? '核对批量物料' : '批量生成'} <small>{entries.length} 项</small></h2>
      <p>{String(scope.facts?.name ?? '当前项目')} · {api.models.find(m => m.value === model)?.label ?? model}</p>
    </div><button type="button" className="yx-ms-icon-btn" aria-label="关闭批量窗口" disabled={phase === 'running'} onClick={close}><X size={18}/></button></header>
    {setup && <div className="yx-b-hero">
      {setup.preview && <img src={setup.preview} alt="项目主视觉" />}
      {setup.background ? <div><b>{setup.visual.hero?'统一参考项目主视觉':'无主视觉，按清单直接生成'} · 后台处理</b>
      <p>每项一张，提交时保存并确认清单。收到批准回执后可关闭页面。底图和候选稿保存在素材中心，返回清单验收或制作印刷文件。</p></div> :
      <div><b>当前为前台生成，请保持页面打开</b><p>每项出 1 张稿，印刷份数不影响出图费用。历史保留原图。印刷稿可逐张比较后保存。核对并确认验收后才归档到清单。</p></div>}
    </div>}
    <section className="yx-b-list">
      {entries.map((e, i) => {
        const ratio = nearestRatio(e.size, ratios)
        const r = results[e.key]
        const open = reviewing && expanded === e.key
        const title = e.values.title || Object.values(e.values).find(Boolean)
        const remove = () => { if (entries.length === 1) onClose(true); else onChange(entries.filter(x => x !== e)) }
        return <article key={e.key} className={open ? 'is-open' : ''}>
          <div className="yx-b-row">
            <button type="button" disabled={!reviewing} aria-expanded={open} onClick={() => setExpanded(open ? '' : e.key)}>
              <span className="yx-b-index">{i+1}</span><span>
                <strong>{e.material.name}</strong> {e.row && <small>{!reviewing || e.row.confirmed ? '清单' : '待确认'} ×{e.row.quantity}</small>}
                {title && <span className="yx-b-caption">{title}</span>}
                <span className="yx-b-meta">{sizeLabel(e.size)} · {setup?.background?'候选稿':e.format}{ratio && ' · 画幅 ' + ratio.value}{ratio && !ratio.exact && '（近似）'}</span>
                {!!issues[i]?.length && <span className="yx-b-warning">{issues[i].join('，')}</span>}
              </span>{reviewing && <ChevronDown size={16}/>}
            </button>
            {reviewing ? <button type="button" className="yx-ms-icon-btn" aria-label={'移除' + e.material.name} onClick={remove}><X size={15}/></button>
              : r?.blob ? <>
                <button type="button" className="yx-b-save" onClick={() => void download(r.blob!, e, i).catch(err => setError(err.message))}><Download size={14}/> 底图 {e.format}</button>
                {e.row && (r.archived ? <small>已归档</small>
                  : <button type="button" className="yx-b-save" disabled={saving || phase === 'running'} onClick={() => void reviewNext([e])}>{r.assetId ? '继续验收' : canPrint(e.row,e.size.unit)?'核对印刷稿':'保存并验收'}</button>)}
              </>
              : setup?.background ? <small>{receipt?'已提交后台':phase==='running'?'核对中':'请核对清单'}</small>
              : <small>{phase === 'finished' && !r?.status.startsWith('已生成') ? r?.status === '生成中' ? '请核对历史' : '未提交' : r?.status ?? '等待中'}</small>}
          </div>
          {open && <Fields background={setup?.background} entry={e} change={patch => onChange(entries.map(x => x === e ? { ...x, ...patch } : x))} />}
        </article>
      })}
      {setup?.background ? <p>每批最多 20 张。生成失败将停止后续任务，已派发的图片可能已扣费。印刷制版需另行确认。</p>
        : <p>底图下载不含清单文字。印刷稿请从核对窗口下载。像素稿等比适配，比例不同时留边。</p>}
    </section>
    <footer>
      {error ? <p className="yx-b-warning" role="alert">{error}</p> : reviewing && !setup ? <p>正在读取项目主视觉和积分单价…</p>
        : reviewing && ((setup?.visual.hero && !api.canReference) || !api.configured) ? <p className="yx-b-warning">当前模型不可用或不支持参考图，请更换模型。</p>
        : reviewing && entries.some(e => e.row) && <p>提交即确认并保存勾选的清单行。未勾选的行保持不变。</p>}
      <div className="yx-b-actions">
        {reviewing ? <>
          <button type="button" onClick={close}>返回勾选</button>
          <button type="button" className="yx-b-primary" disabled={!ready || !!setup?.background && entries.length>20 || issues.some(p => p.length)} onClick={() => void start()}>
            <Sparkles size={15}/> {setup?.background?'批准后台生成':'确认生成'} {entries.length} 张{setup && ' · ' + +(setup.cost * entries.length).toFixed(2) + ' 积分'}
          </button>
        </> : setup?.background ? <>
          <span role="status">{receipt?'已提交后台，可关闭页面。请在物料清单查看进度。':phase==='running'?'正在核对并提交，请稍候…':'未收到批准回执，请先刷新清单核对，避免重复提交。'}</span>
          {phase==='finished' && <button type="button" className="yx-b-primary" onClick={close}>返回清单</button>}
        </> : <>
          <span role="status">已生成 {done} / {entries.length}</span>
          {phase === 'running' ? <button type="button" onClick={() => running.current?.abort()}>停止后续任务</button>
            : <>
              {archivable.length > 1 && <button type="button" disabled={saving} onClick={() => void reviewNext(archivable)}>{saving ? '正在入库…' : `逐项核对与验收（${archivable.length}）`}</button>}
              <button type="button" className="yx-b-primary" disabled={saving} onClick={close}>完成</button>
            </>}
        </>}
      </div>
    </footer>
    {current?.row && projectId && draft?.blob && !draft.assetId && draft.revision!==undefined && <PrintDialog
      key={current.key} projectId={projectId} rowId={current.row.rowId} revision={draft.revision}
      name={current.material.name} size={sizeLabel(current.size)} image={draft.blob} signal={scope.signal}
      allowTitle={current.materialId==='banner' && !!current.values.title && current.size.w/current.size.h>=3 && current.size.w/current.size.h<=20}
      close={()=>setQueue([])}
      skip={queue.length>1?()=>{setQueue([]);void reviewNext(queue.slice(1))}:undefined}
      saved={assetId=>setResults(old=>({...old,[current.key]:{...old[current.key]!,assetId}}))}/>}
    {current?.row && projectId && results[current.key]?.assetId && <MaterialReview key={current.key}
      projectId={projectId} rowId={current.row.rowId} assetId={results[current.key]!.assetId!}
      expectedRevision={results[current.key]!.revision} signal={scope.signal}
      onClose={() => setQueue([])} onAccepted={() => {
        setResults(prev => ({ ...prev, [current.key]: { ...prev[current.key]!, archived: true } }))
        setQueue([])
        onReload()
        if (queue.length > 1) void reviewNext(queue.slice(1))
      }} />}
  </dialog>, document.body)
}
