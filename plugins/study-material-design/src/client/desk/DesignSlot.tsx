import { Delivery, filtered } from './Delivery.tsx'
import { VisualSlot } from './VisualSlot.tsx'
import { FactReview } from './FactReview.tsx'
import { StyleBatch } from './StyleBatch.tsx'
import type { QuotePreset } from "./quotes.ts"
import { PaidPanel } from "./PaidPanel.tsx"
import { QuotePanel } from "./QuotePanel.tsx"
import { useLayoutEffect, useRef, useState } from 'react'
import { ReviewPanel } from './ReviewPanel.tsx'
import { DraftNotice } from './DraftNotice.tsx'
import { Plus } from 'lucide-react'
import type { DeskDoc } from './api.ts'
import { useDesk } from './context.tsx'
import { MATERIAL_BY_ID, defaultSizeIndex, sizeLabel } from '../studio/materials.ts'
import { current, dimensions, itemLabel, items, recent, statuses, type DeskItem } from './items.ts'
import { DesignPreview } from './DesignPreview.tsx'
import { DesignEditor } from './DesignEditor.tsx'
import { useDraft } from './useDraft.ts'
import { Zoom } from './Artboard.tsx'
import { formatNames } from './formats.ts'
import { TemplateShelf } from './TemplateShelf.tsx'
import { useDesignEditor } from './useDesignEditor.ts'
import { designCss } from './designCss.ts'

export function hasRecent(doc: DeskDoc) { return !!recent(doc) }

export function DesignSlot() {
  const {doc, intent, setIntent, run, proposalRowId} = useDesk()
  const all = items(doc)
  const [filter,setFilter] = useState('')
  const [preset,setPreset] = useState<QuotePreset>()
  const [selected, setSelected] = useState('')
  const proposal = doc.sheetRows?.find(row => row.id === proposalRowId && row.proposed &&
    Object.hasOwn(formatNames, row.materialId) && !all.some(item => item.rowId === row.id))
  const [materialId,setMaterialId] = useState(proposal?.materialId ?? 'poster')
  const material = MATERIAL_BY_ID.get(materialId)!
  const format = formatNames[materialId]
  const fixedSize = materialId==='banner' || materialId==='handbook'
  const [sizeIndex, setSizeIndex] = useState(defaultSizeIndex(material))
  const [rowId, setRowId] = useState(proposal?.id ?? '')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const active = intent === 'recent' ? recent(doc) : all.find(i=>i.id===selected) ?? all[0]
  const draft = useDraft(active)
  useLayoutEffect(()=>{
    if (intent==='recent' && active) {
      setSelected(active.id)
      setIntent('single')
    }
  },[intent,active,setIntent])
  const openQuote = (selection:QuotePreset)=>{setIntent('overview');setPreset(selection)}
  const editor = useDesignEditor(active,draft,openQuote)
  const [zoom,setZoom] = useState(100)
  const focus = useRef<HTMLButtonElement>(null)
  const selectedRow = useRef<HTMLButtonElement>(null)
  useLayoutEffect(()=>{
    if (intent==='single') selectedRow.current?.scrollIntoView({block:'nearest',inline:'nearest'})
  },[intent,active?.id,editor.left])
  const previous = useRef(intent)
  useLayoutEffect(()=>{
    if (intent!=='overview') setPreset(undefined)
    if (intent==='overview' && previous.current!=='overview') {
      focus.current?.focus({preventScroll:true})
      focus.current?.scrollIntoView({block:'nearest'})
    }
    previous.current = intent
  },[intent])
  const available = doc.sheetRows?.filter(r => r.materialId === materialId && !all.some(i=>i.rowId === r.id))
  const choose = (item: DeskItem) => {
    draft.clearError()
    setSelected(item.id)
    setIntent('single')
  }
  const command = async (name: string, payload: Record<string,unknown>) => {
    setBusy(true)
    setError('')
    try {
      const next = await run(name, payload)
      if (name === 'createItem') {
        choose(items(next).at(-1)!)
        setRowId('')
      }
      if (name === 'removeItem') { draft.discard(); setIntent('overview') }
    } catch (err) {
      setError(err instanceof Error ? err.message : '操作失败，请重试')
    } finally {
      setBusy(false)
    }
  }
  const remove = () => {
    if (!active || draft.saving) return
    const linked=((doc.state.jobs ?? []) as {itemId:string}[]).filter(j=>j.itemId===active.id)
    const notice=linked.length ? '\n关联 '+linked.length+' 个任务。排队项会停止，已派单项仍按回执结算，结果只归原版本，不转给新件。' : ''
    if ((current(active).version || draft.dirty) && !window.confirm('从总览移除这一件？未保存的修改将丢失，已保存的历史仍保留。'+notice)) return
    void command('removeItem', { itemId: active.id, version: current(active).version })
  }
  if (intent === 'brief') return null
  const overview = intent === 'overview'
  const visible = overview ? filtered(doc,filter) : all
  const frozen = busy || draft.saving
  const fields = doc.brief?.fields
  const summary = overview && <section className="md-summary" aria-label="项目与进度">
    <strong>{fields?.name.value || doc.project.name}</strong>
    <small>{[fields?.school.value ?? doc.project.school, fields?.activityDate.value ?? doc.project.activityDate,
      fields?.location.value ?? doc.project.location].filter(Boolean).join(' · ')}</small>
    <FactReview draft={draft} choose={choose}/>
    {!!all.length && <div className="md-counts">
      {Object.entries(statuses).map(([key, label])=><span key={key}>{label} <b>{all.filter(i=>i.status===key).length}</b></span>)}
    </div>}
    {doc.paid?<PaidPanel preset={preset} dirty={draft.changes}/>:<QuotePanel preset={preset} dirty={draft.changes}/>}
  </section>
  return <section className="md-design">
    <style>{designCss}</style>
    <div className="md-tools md-actions">
      <strong>{overview ? '整套总览' : '单件设计'} · {all.length} 件</strong>
      {overview && !!all.length && <Delivery filter={filter} change={setFilter} dirty={draft.changes}/>}
      <StyleBatch dirty={draft.changes} onQuote={ids=>openQuote({mode:'batch',ids})}/>
      <ReviewPanel selectLayer={editor.select} active={overview ? undefined : active} dirty={draft.dirty} frozen={frozen} choose={choose}/>
      {doc.access.canWrite && <div className="md-create">
        {!!available?.length && <select aria-label="清单来源" value={rowId} onChange={e=>setRowId(e.target.value)}>
          <option value="">独立新增</option>
          {available.map(r=><option key={r.id} value={r.id}>清单 {r.id} · {r.quantity} 份</option>)}
        </select>}
        <select aria-label="新增品类" disabled={frozen} value={materialId} onChange={e=>{
          setMaterialId(e.target.value)
          setSizeIndex(defaultSizeIndex(MATERIAL_BY_ID.get(e.target.value)!))
          setRowId('')
        }}>
          {Object.entries(formatNames).map(([id,name])=><option key={id} value={id}>{name}</option>)}
        </select>
        <select aria-label={format+'规格'} disabled={frozen} value={sizeIndex} onChange={e=>setSizeIndex(Number(e.target.value))}>
          {material.sizes.map((size,index)=>(!fixedSize || index===defaultSizeIndex(material)) &&
            <option value={index} key={index}>{sizeLabel(size)}</option>)}
        </select>
        <button type="button" disabled={frozen} className="md-primary" onClick={()=>void command('createItem',
          {materialId, sizeIndex, rowId:rowId || null})}><Plus size={16}/>新增{format}</button>
      </div>}
    </div>
    {error && <p role="alert">{error}</p>}
    {!overview && active && ((doc.state.jobs ?? []) as {itemId:string;status:string}[]).some(j=>
      j.itemId===active.id && ['queued','dispatched','processing','unknown'].includes(j.status)) &&
      <p role="status">此件有在途任务。改稿、锁定或移除后，已派单项仍按回执结算，结果只归原版本。</p>}
    {active && <DraftNotice item={active} draft={draft} choose={choose}/>}
    {!all.length ? <><p>尚无物料</p><VisualSlot/>{summary}</> : <div className="md-work" data-overview={overview}
      data-left={overview || editor.left} data-right={editor.right}
      onKeyDown={e=>{
        if (overview || !(e.metaKey || e.ctrlKey) || e.key.toLowerCase()!=='z') return
        e.preventDefault()
        if (e.shiftKey) editor.redo?.()
        else editor.undo?.()
      }}>
      {(overview || editor.left) && <aside>
        <strong>物料清单 · {visible.length}</strong>
        <div className="md-items">
          {visible.map(i=><button key={i.id} ref={i===active?selectedRow:undefined} type="button" disabled={frozen} aria-pressed={i===active} onClick={()=>choose(i)}>
            <span aria-hidden="true"><DesignPreview item={i} design={draft.changes[i.id]?.design}/></span>
            <span>{itemLabel(i)}{doc.factChanges?.[i.id] && <small style={{color:'#954800'}}>{i.status==='locked'?'终稿待复核':'资料有变更'}</small>}<small>{dimensions(i)} · {i.quantity} 份</small><small>{statuses[i.status]} · {draft.changes[i.id] ? '未保存' : '第 '+current(i).version+' 版'}</small></span>
          </button>)}
        </div>
        {!overview && active && draft.design && <TemplateShelf item={active} design={draft.design}
          update={editor.update} disabled={draft.disabled}/>}
      </aside>}
      {overview ? <section className="md-board">
        <div className="md-tools">
          <strong>设计画布</strong>
          <Zoom name="总览" zoom={zoom} setZoom={setZoom}/>
          <button type="button" disabled={frozen || !doc.access.canWrite}
            onClick={()=>void command('setLayout',{layout:doc.state.layout==='list'?'grid':'list'})}>
            {doc.state.layout==='list'?'切换网格':'切换主次'}</button>
        </div>
        <VisualSlot/>
        {!visible.length && <p>当前筛选没有物料，请切换筛选范围</p>}
        <div className="md-art-grid" style={{gridTemplateColumns:
          'repeat(auto-fill,minmax(min(100%,'+Math.round((doc.state.layout==='list'?1.4:1.6)*zoom)+'px),1fr))'}}
          data-primary={doc.state.layout==='list'}>
          {visible.map(item=><button key={item.id} disabled={frozen} type="button" data-format={item.materialId}
            aria-pressed={item===active} ref={item===active?focus:undefined}
            onClick={()=>choose(item)} onDoubleClick={()=>choose(item)}>
            <DesignPreview item={item} design={draft.changes[item.id]?.design}/>
            <span>{itemLabel(item)}<small>{dimensions(item)} · {item.quantity} 份</small></span>
            </button>)}
        </div>
      </section> : active && <DesignEditor item={active} editor={editor} draft={draft} remove={remove}/>}
      {summary}
    </div>}
  </section>
}
