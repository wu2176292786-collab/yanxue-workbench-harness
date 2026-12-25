import { Overview } from './Overview.tsx'
import { visuals, type Direction } from './visual.ts'
import { VisualArt } from './VisualArt.tsx'
import { DeliveryList } from './DeliveryList.tsx'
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
import { Plus, Sparkles, ArrowRight } from 'lucide-react'
import type { DeskDoc } from './api.ts'
import { useDesk } from './context.tsx'
import { MATERIAL_BY_ID, defaultSizeIndex } from '../studio/materials.ts'
import { current, dimensions, itemLabel, items, recent, itemStage, statusLabel, statuses, type DeskItem } from './items.ts'
import { DesignPreview } from './DesignPreview.tsx'
import { DesignEditor } from './DesignEditor.tsx'
import { useDraft } from './useDraft.ts'
import { Zoom } from './Artboard.tsx'
import { formatNames, sizeOptions } from './formats.ts'
import { ProjectAssetsButton } from './AssetPicker.tsx'
import { TemplateShelf } from './TemplateShelf.tsx'
import { useDesignEditor } from './useDesignEditor.ts'
import { designCss } from './designCss.ts'

const purposes: Record<string,string[]> = {
  poster:['活动海报','招生海报'], banner:['欢迎条幅'], badge:['学生','教师','工作人员']
}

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
  const [sizeIndex, setSizeIndex] = useState(defaultSizeIndex(material))
  const [rowId, setRowId] = useState(proposal?.id ?? '')
  const [purpose,setPurpose] = useState<string>()
  const choices = purposes[materialId]
  const selectedPurpose = purpose ?? choices?.[0]
  const [printCount,setPrintCount] = useState<string>()
  const headcount = doc.brief?.fields.headcount
  const studentCount = selectedPurpose==='学生' && headcount?.confirmed && Number(headcount.value)>0
    ? Number(headcount.value) : 1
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
  const position=useRef({x:0,y:0})
  const selectedRow = useRef<HTMLButtonElement>(null)
  const summaryPanel = useRef<HTMLElement>(null)
  const [preview,change]=useState<Direction>()
  const direction=preview ?? visuals(doc).at(-1) ?? doc.directions?.[0]
  const showVisual=()=>{
    const panel=summaryPanel.current
    panel?.scrollTo(0,0)
    panel?.querySelector<HTMLButtonElement>('.md-visual button[aria-pressed=true],.md-visual .mv-primary')?.focus()
  }
  useLayoutEffect(()=>{
    if (intent!=='overview') setPreset(undefined)
    selectedRow.current?.scrollIntoView({block:'nearest',inline:'nearest'})
  },[intent,active?.id,editor.left])
  const available = doc.sheetRows?.filter(r => r.materialId === materialId && !all.some(i=>i.rowId === r.id))
  const source = available?.find(r=>r.id===rowId)
  const quantity = source?.quantity ?? Number(printCount ?? studentCount)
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
      if (name === 'createItem' || name === 'copyDraft') choose(items(next).at(-1)!)
      if (name === 'createItem') {
        setRowId('')
        setPrintCount(undefined)
      }
      if (name === 'removeItem') { draft.discard(); setIntent('overview') }
    } catch (err) {
      setError(err instanceof Error ? err.message : '操作失败，请重试')
    } finally {
      setBusy(false)
    }
  }
  const copy = (sizeIndex:number) => {
    if (!active || draft.dirty || !draft.design) return
    void command('copyDraft',{expectedActorId:doc.access.actorId,itemId:active.id,
      version:current(active).version,design:current(active).design,sizeIndex})
  }
  const remove = () => {
    if (!active || draft.saving) return
    const linked=((doc.state.jobs ?? []) as {itemId:string}[]).filter(j=>j.itemId===active.id)
    const paid = doc.paid?.history.filter(task=>task.item===active.id && !['quoted','cancelled'].includes(task.status)) ?? []
    const count = linked.length + paid.length
    const notice=count ? '\n关联 '+count+' 个任务。排队项会停止，已派单项仍按回执结算，结果只归原版本，不转给新件。' : ''
    if (!window.confirm('从总览移除 '+itemLabel(active)+'？未保存的修改将丢失，已保存的历史仍保留。'+notice)) return
    void command('removeItem', { itemId: active.id, version: current(active).version })
  }
  if (intent === 'brief') return null
  const overview = intent === 'overview'
  const ledger = intent==='delivery' || intent==='review'
  const visible = overview || ledger ? filtered(doc,filter) : all
  const frozen = busy || draft.saving
  const fields = doc.brief?.fields
  const openInspector=(chat:boolean)=>{
    editor.setRight(true)
    editor.setChat({...editor.chat,open:chat})
    setIntent('single')
  }
  const summary = overview && <section className="md-summary" aria-label="项目与进度" ref={summaryPanel}>
    {active && <>
      <div className="md-side-actions">
        <button type="button" onClick={()=>openInspector(true)}><Sparkles size={18}/>AI 设计助手</button>
        <button type="button" onClick={()=>openInspector(false)}>属性</button>
      </div>
      <div className="md-current">当前选择　<strong>{itemLabel(active)}</strong></div>
    </>}
    <VisualSlot preview={direction && {direction,change}}/>
    {active && <form className="md-request" onSubmit={e=>{e.preventDefault();openInspector(true)}}>
      <input aria-label="设计要求" value={editor.chat.input} maxLength={240} autoComplete="off"
        placeholder="说说你想怎么改…" disabled={draft.disabled}
        onChange={e=>editor.setChat({...editor.chat,input:e.target.value})}/>
      <button type="submit" className="md-primary" aria-label="打开设计助手" title="打开设计助手，核对后发送"><ArrowRight size={17}/></button>
    </form>}
    <strong>{fields?.name.value || doc.project.name}</strong>
    <small>{[fields?.school.value ?? doc.project.school, fields?.activityDate.value ?? doc.project.activityDate,
      fields?.location.value ?? doc.project.location].filter(Boolean).join(' · ')}</small>
    <FactReview draft={draft} choose={choose}/>
    {!!all.length && <div className="md-counts">
      {Object.entries(statuses).map(([key, label])=><span key={key}>{label} <b>{all.filter(i=>itemStage(doc,i)===key).length}</b></span>)}
    </div>}
    {doc.paid?<PaidPanel preset={preset} dirty={draft.changes}/>:<QuotePanel preset={preset} dirty={draft.changes}/>}
  </section>
  return <section className="md-design" data-overview={overview}>
    <style>{designCss}</style>
    <div className="md-tools md-actions">
      <strong>{overview ? '整套总览' : ledger ? '物料清单' : '单件设计'} · {all.length} 件</strong>
      {(overview || ledger) && !!all.length && <Delivery activeId={active?.id} filter={filter} change={setFilter} dirty={draft.changes}/>}
      {overview && <Zoom name="总览" zoom={zoom} setZoom={setZoom}/>}
      <StyleBatch direction={overview ? direction : undefined} dirty={draft.changes} onQuote={ids=>openQuote({mode:'batch',ids})}/>
      <ReviewPanel selectLayer={layer=>{openInspector(false); editor.select(layer)}} active={overview || !visible.includes(active) ? undefined : active} dirty={draft.dirty} frozen={frozen} choose={choose}/>
      {!overview && !ledger && active && doc.access.canWrite && !current(active).blocked &&
        <button type="button" disabled={frozen || draft.dirty || !draft.design} onClick={()=>copy(active.sizeIndex)}>复制此件</button>}
      {!overview && !ledger && doc.access.canWrite && <div className="md-create">
        {!!available?.length && <select aria-label="清单来源" value={rowId} disabled={frozen} onChange={e=>{setRowId(e.target.value);setPrintCount(undefined)}}>
          <option value="">独立新增</option>
          {available.map(r=><option key={r.id} value={r.id}>清单 {r.id} · {r.quantity} 份</option>)}
        </select>}
        <select aria-label="新增品类" disabled={frozen} value={materialId} onChange={e=>{
          setMaterialId(e.target.value)
          setSizeIndex(defaultSizeIndex(MATERIAL_BY_ID.get(e.target.value)!))
          setRowId('')
          setPurpose(undefined)
          setPrintCount(undefined)
        }}>
          {Object.entries(formatNames).map(([id,name])=><option key={id} value={id}>{name}</option>)}
        </select>
        {choices && choices.length>1 && <select aria-label={materialId==='badge'?'胸牌角色':'海报用途'}
          value={selectedPurpose} disabled={frozen} onChange={e=>{
            setPurpose(e.target.value)
            if (materialId==='badge') setPrintCount(undefined)
          }}>
          {choices.map(label=><option key={label}>{label}</option>)}
        </select>}
        <select aria-label={format+'规格'} disabled={frozen} value={sizeIndex} onChange={e=>setSizeIndex(Number(e.target.value))}>
          {sizeOptions(materialId,doc.longBanner).map(({index,label})=><option value={index} key={index}>{label}</option>)}
        </select>
        <label>印刷份数 <input type="number" min={1} max={100000} required disabled={frozen || !!source}
          value={source?.quantity ?? printCount ?? studentCount} onChange={e=>setPrintCount(e.target.value)}/></label>
        <button type="button" disabled={frozen || !Number.isInteger(quantity) || quantity<1 || quantity>100000}
          className="md-primary" onClick={()=>void command('createItem',
          {materialId, sizeIndex, purpose:selectedPurpose, rowId:rowId || null,
            quantity:printCount===undefined ? undefined : quantity})}><Plus size={16}/>新增{format}</button>
      </div>}
    </div>
    {error && <p role="alert">{error}</p>}
    {!overview && active && ((doc.state.jobs ?? []) as {itemId:string;status:string}[]).some(j=>
      j.itemId===active.id && ['queued','dispatched','processing','unknown'].includes(j.status)) &&
      <p role="status">此件有在途任务。改稿、锁定或移除后，已派单项仍按回执结算，结果只归原版本。</p>}
    {active && <DraftNotice item={active} draft={draft} choose={choose}/>}
    {!all.length ? <><p>尚无物料</p><VisualSlot/>{summary}</> : <div className="md-work" data-overview={overview} data-ledger={ledger}
      data-left={overview || ledger || editor.left} data-right={!ledger && editor.right}
      onKeyDown={e=>{
        if (overview || ledger || !(e.metaKey || e.ctrlKey) || e.key.toLowerCase()!=='z') return
        e.preventDefault()
        if (e.shiftKey) editor.redo?.()
        else editor.undo?.()
      }}>
      {(overview || ledger || editor.left) && <aside>
        <strong>物料清单 · {visible.length}</strong>
        {overview && direction && <button type="button" className="md-hero-row" onClick={showVisual}>
          <VisualArt direction={direction} wide/>项目主视觉
        </button>}
        <div className="md-items">
          {visible.map(i=><button key={i.id} ref={i===active?selectedRow:undefined} type="button" disabled={frozen} aria-pressed={i===active} onClick={()=>ledger ? setSelected(i.id) : choose(i)}>
            <span aria-hidden="true"><DesignPreview item={i} design={draft.changes[i.id]?.design}/></span>
            <span>{itemLabel(i)}
              {doc.factChanges?.[i.id] && i.status!=='locked' && <small style={{color:'#954800'}}>资料有变更</small>}
              <small>{dimensions(i)} · {i.quantity} 份</small>
              <small style={itemStage(doc,i)==='recheck'?{color:'#954800'}:undefined}>
                {statusLabel(doc,i)} · {draft.changes[i.id] ? '未保存' : '第 '+current(i).version+' 版'}
              </small>
            </span>
          </button>)}
        </div>
        {intent==='single' && active && !draft.disabled && <ProjectAssetsButton editor={editor}/>}
        {overview && doc.access.canWrite && <button className="md-add" type="button" onClick={()=>setIntent('single')}><Plus size={16}/>添加物料</button>}
        {!overview && !ledger && active && draft.design && <TemplateShelf item={active} design={draft.design}
          update={editor.update} disabled={draft.disabled}/>}
      </aside>}
      {ledger && active ? <DeliveryList rows={visible} active={active} select={setSelected} changes={draft.changes} disabled={frozen}/> : overview ?
        <Overview rows={visible} active={active} changes={draft.changes} direction={direction}
          disabled={frozen} select={setSelected} choose={choose} position={position} zoom={zoom}
          reset={()=>setZoom(100)} showVisual={showVisual}
          toggle={()=>void command('setLayout',{layout:doc.state.layout==='grid'?'list':'grid'})}/> : active && <DesignEditor item={active} editor={editor} draft={draft} remove={remove} copy={copy} busy={busy}/>}
      {summary}
    </div>}
  </section>
}
