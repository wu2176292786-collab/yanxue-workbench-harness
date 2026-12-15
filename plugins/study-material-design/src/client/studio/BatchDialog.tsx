import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { ChevronDown, Download, Sparkles, X } from 'lucide-react'
import { validRasterBlob } from './raster-export.ts'
import { MaterialReview } from './MaterialReview.tsx'
import { saveBatchDraft, problems, runBatch, unitPrice, type BatchEntry } from './batch.ts'
import { sizeLabel, type SizeUnit } from './materials.ts'
import { MATERIAL_PROMPTS, nearestRatio } from './prompts.ts'
import { getVisual, fetchHeroBlob, type VisualDoc } from './visual.ts'
import { caveatFor, fetchImageCapabilities, ratiosForModel, type ImageCapabilities } from './capabilities.ts'
import type { StudioApi } from './StudioSlots.tsx'
import type { ProjectScope } from './workspace.ts'
import type { StudioState } from './store.ts'

interface Setup {
  visual: VisualDoc
  reference: File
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

function Fields({ entry, change }: { entry: BatchEntry; change(patch: Partial<BatchEntry>): void }) {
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
      <label>下载格式<select value={entry.format} onChange={ev => change({ format: ev.target.value as BatchEntry['format'] })}>
        <option>PNG</option><option>JPG</option>
      </select></label>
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
      if (!referenceModel) throw Error('请更新图像工作台宿主后再批量生成')
      const visual = await getVisual(id, signal)
      if (!visual.hero) throw Error('请先在图像工作台选一张图，点「设为项目主视觉」，再回来批量生成。')
      const [blob, cost, caps] = await Promise.all([fetchHeroBlob(visual.hero, signal), unitPrice(referenceModel, signal), fetchImageCapabilities(signal)])
      if (!blob.size || !/^image\/(png|jpeg|webp)$/.test(blob.type)) throw Error('主视觉无法读取，请重新设置')
      signal.throwIfAborted()
      preview = URL.createObjectURL(blob)
      const reference = new File([blob], 'key-visual.' + blob.type.split('/')[1], { type: blob.type })
      setSetup({ visual, cost, reference, preview, caps, model: referenceModel })
    }
    setSetup(null)
    setError('')
    load(projectId).catch(e => { if (!signal.aborted) setError(e.message) })
    return () => { controller.abort(); if (preview) URL.revokeObjectURL(preview) }
  }, [scope, projectId, referenceModel])

  const ratios = ratiosForModel(api.ratios, referenceModel, setup?.caps)
  const ready = !!setup && setup.model === referenceModel && api.configured && api.canReference && !api.generating
  const done = Object.values(results).filter(r => r.status.startsWith('已生成') || r.archived).length
  const issues = entries.map(e => {
    const p = problems(e)
    const ratio = nearestRatio(e.size, ratios)
    if (!ratio || caveatFor(ratio.value, referenceModel, setup?.caps)?.kind === 'rejects') p.push('模型不支持此画幅')
    return p
  })
  const [saving, setSaving] = useState(false)
  const [queue, setQueue] = useState<BatchEntry[]>([])
  const current = queue[0]
  const archivable = entries.filter(e => e.row && results[e.key]?.blob && !results[e.key]?.archived)
  // 一次只预览一份。用户取消时保留这份素材，不上传队列中的其余图片。
  const reviewNext = async (targets: BatchEntry[]) => {
    const entry = targets[0]
    if (!entry || !entry.row || saving || !projectId || scope.signal.aborted) return
    const result = results[entry.key]
    if (!result?.blob) return
    setSaving(true)
    setError('')
    try {
      if (!result.assetId) {
        const { id } = await saveBatchDraft(projectId, entry, result.blob, scope.signal)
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
    const controller = running.current = new AbortController()
    const signal = AbortSignal.any([controller.signal, scope.signal])
    setPhase('running')
    setError('')
    api.showPreview()
    try {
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
      <p>{String(scope.facts?.name ?? '当前项目')} · {api.models.find(m => m.value === referenceModel)?.label ?? referenceModel}</p>
    </div><button type="button" className="yx-ms-icon-btn" aria-label="关闭批量窗口" disabled={phase === 'running'} onClick={close}><X size={18}/></button></header>
    {setup && <div className="yx-b-hero">
      <img src={setup.preview} alt="项目主视觉" />
      <div><b>统一使用项目主视觉</b><p>每项出 1 张稿，印刷份数不影响出图费用。历史保留原图。点「保存并验收」后先存入素材中心，逐份核对并确认后才归档到清单。</p></div>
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
                <span className="yx-b-meta">{sizeLabel(e.size)} · {e.format}{ratio && ' · 画幅 ' + ratio.value}{ratio && !ratio.exact && '（近似）'}</span>
                {!!issues[i]?.length && <span className="yx-b-warning">{issues[i].join('，')}</span>}
              </span>{reviewing && <ChevronDown size={16}/>}
            </button>
            {reviewing ? <button type="button" className="yx-ms-icon-btn" aria-label={'移除' + e.material.name} onClick={remove}><X size={15}/></button>
              : r?.blob ? <>
                <button type="button" className="yx-b-save" onClick={() => void download(r.blob!, e, i).catch(err => setError(err.message))}><Download size={14}/> 下载 {e.format}</button>
                {e.row && (r.archived ? <small>已归档</small>
                  : <button type="button" className="yx-b-save" disabled={saving || phase === 'running'} onClick={() => void reviewNext([e])}>{r.assetId ? '继续验收' : '保存并验收'}</button>)}
              </>
              : <small>{phase === 'finished' && !r?.status.startsWith('已生成') ? r?.status === '生成中' ? '请核对历史' : '未提交' : r?.status ?? '等待中'}</small>}
          </div>
          {open && <Fields entry={e} change={patch => onChange(entries.map(x => x === e ? { ...x, ...patch } : x))} />}
        </article>
      })}
      <p>厘米和毫米为成品规格，下载保留模型原图分辨率，印前请核对比例。像素稿等比适配，比例不同时留边。</p>
    </section>
    <footer>
      {error ? <p className="yx-b-warning" role="alert">{error}</p> : reviewing && !setup ? <p>正在读取项目主视觉和积分单价…</p>
        : reviewing && (!api.canReference || !api.configured) ? <p className="yx-b-warning">当前模型不可用或不支持参考图，请更换模型。</p>
        : reviewing && entries.some(e => e.row) && <p>提交即确认并保存勾选的清单行。未勾选的行保持不变。</p>}
      <div className="yx-b-actions">
        {reviewing ? <>
          <button type="button" onClick={close}>返回勾选</button>
          <button type="button" className="yx-b-primary" disabled={!ready || issues.some(p => p.length)} onClick={() => void start()}>
            <Sparkles size={15}/> 确认生成 {entries.length} 张{setup && ' · ' + +(setup.cost * entries.length).toFixed(2) + ' 积分'}
          </button>
        </> : <>
          <span role="status">已生成 {done} / {entries.length}</span>
          {phase === 'running' ? <button type="button" onClick={() => running.current?.abort()}>停止后续任务</button>
            : <>
              {archivable.length > 1 && <button type="button" disabled={saving} onClick={() => void reviewNext(archivable)}>{saving ? '正在入库…' : `逐项保存并验收（${archivable.length}）`}</button>}
              <button type="button" className="yx-b-primary" disabled={saving} onClick={close}>完成</button>
            </>}
        </>}
      </div>
    </footer>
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
