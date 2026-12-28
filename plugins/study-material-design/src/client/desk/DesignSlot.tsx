import {NextTask} from './NextTask.tsx'
import { Delivery, filtered } from './Delivery.tsx'
import { VisualSlot } from './VisualSlot.tsx'
import { FactReview } from './FactReview.tsx'
import { StyleBatch } from './StyleBatch.tsx'
import type { QuotePreset } from "./quotes.ts"
import { QuotePanel } from "./QuotePanel.tsx"
import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { ReviewPanel } from './ReviewPanel.tsx'
import { DraftNotice } from './DraftNotice.tsx'
import { Plus } from 'lucide-react'
import type { DeskDoc } from './api.ts'
import { useDesk } from './context.tsx'
import { deskView, rememberView } from './entry.ts'
import { Preparation } from './Preparation.tsx'
import { current, dimensions, itemLabel, items, recent, statuses, type DeskItem } from './items.ts'
import { DesignPreview } from './DesignPreview.tsx'
import { DesignEditor } from './DesignEditor.tsx'
import { useDraft } from './useDraft.ts'
import { Zoom } from './Artboard.tsx'
import { TemplateShelf } from './TemplateShelf.tsx'
import { useDesignEditor } from './useDesignEditor.ts'
import { designCss } from './designCss.ts'

export function hasRecent(doc: DeskDoc) { return !!recent(doc) }

export function DesignSlot({portfolio=false,home}:{
  portfolio?:boolean
  home?:(open:(item:DeskItem)=>void)=>import('react').ReactNode
}) {
  const {doc, intent, setIntent, run} = useDesk()
  const all = items(doc)
  const [filter,setFilter] = useState('')
  const [preset,setPreset] = useState<QuotePreset>()
  const [delivery,setDelivery]=useState(false)
  const [review,setReview]=useState('')
  const summaryRef=useRef<HTMLElement>(null)
  const [selected, setSelected] = useState(()=>{
    const view=deskView()
    return view?.projectId===doc.projectId ? view.itemId ?? '' : ''
  })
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
  useLayoutEffect(()=>{
    if (intent==='delivery') {
      setDelivery(true)
      setIntent('overview')
    }
  },[intent,setIntent])
  const activeId=active?.id
  useEffect(()=>rememberView({projectId:doc.projectId,intent,itemId:activeId}),[doc.projectId,intent,activeId])
  const openQuote = (selection:QuotePreset)=>{setIntent('overview');setPreset(selection)}
  const editor = useDesignEditor(active,draft,openQuote)
  const designArea = useRef<HTMLElement>(null)
  useLayoutEffect(()=>{
    if(intent!=='assistant')return
    if(active){
      editor.setRight(true)
      editor.setChat({...editor.chat,open:true})
    }
    setIntent(active?'single':'brief')
  },[intent,active,editor,setIntent])
  const [zoom,setZoom] = useState(100)
  const focus = useRef<HTMLButtonElement>(null)
  const previous = useRef(intent)
  const selectedRow = useRef<HTMLButtonElement>(null)
  useLayoutEffect(()=>{
    if (intent==='single') selectedRow.current?.scrollIntoView({block:'nearest',inline:'nearest'})
    if (intent==='single'&&previous.current==='assistant') {
      designArea.current?.querySelector('.md-inspector')?.scrollIntoView({block:'nearest'})
    }
  },[intent,active?.id,editor.left])
  const board = useRef<HTMLElement>(null)
  const list = useRef<HTMLDivElement>(null)
  const [directionOpen,setDirectionOpen]=useState(false)
  const position = useRef({page:0,board:0,list:0,summary:0})
  useLayoutEffect(()=>{
    if (intent!=='overview') setPreset(undefined)
    const fromPreparation=previous.current==='brief'||previous.current==='add'
    const returning=previous.current!=='overview'
    previous.current = intent
    const page=board.current?.closest<HTMLElement>('.md-entry')
    if (!page || intent!=='overview') return
    const saved=position.current
    if (returning) {
      board.current?.scrollTo(0,saved.board)
      list.current?.scrollTo(0,saved.list)
      summaryRef.current?.scrollTo(0,saved.summary)
      if(fromPreparation && page.querySelector('.inkAtelier')){
        const target=designArea.current?.querySelector('.md-next')??designArea.current
        target?.scrollIntoView({block:'start'})
        saved.page=page.scrollTop
      }else page.scrollTo(0,saved.page)
      focus.current?.focus({preventScroll:true})
    }
    const remember=()=>{saved.page=page.scrollTop}
    page.addEventListener('scroll',remember)
    return ()=>page.removeEventListener('scroll',remember)
  },[intent,!!all.length])
  const choose = (item: DeskItem) => {
    if (board.current) position.current = {
      page:board.current.closest('.md-entry')?.scrollTop ?? 0,
      board:board.current.scrollTop, list:list.current?.scrollTop ?? 0, summary:summaryRef.current?.scrollTop ?? 0,
    }
    draft.clearError()
    setSelected(item.id)
    setIntent('single')
  }
  const openReview=(item:DeskItem)=>{choose(item);setReview(item.id)}
  const command = async (name: string, payload: Record<string,unknown>) => {
    setBusy(true)
    setError('')
    try {
      await run(name, payload)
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
  if (home) return home(choose)
  if (intent === 'brief' || (intent==='overview' && !all.length && !(doc.state.items as DeskItem[])?.length)) return null
  if (intent === 'add') return <Preparation onCreated={choose}/>
  const overview = intent === 'overview'
  const visible = overview ? filtered(doc,filter) : all
  const frozen = busy || draft.saving
  const fields = doc.brief?.fields
  const summary = overview && <section ref={summaryRef} onScroll={e=>{position.current.summary=e.currentTarget.scrollTop}} tabIndex={-1} className="md-summary" aria-label="项目与进度">
    <strong>{fields?.name.value || doc.project.name}</strong>
    <small>{[fields?.school.value ?? doc.project.school, fields?.activityDate.value ?? doc.project.activityDate,
      fields?.location.value ?? doc.project.location].filter(Boolean).join(' · ')}</small>
    <FactReview openReview={openReview} draft={draft} choose={choose}/>
    {!!all.length && <div className="md-counts">
      {Object.entries(statuses).map(([key, label])=><span key={key}>{label} <b>{all.filter(i=>i.status===key).length}</b></span>)}
    </div>}
    <QuotePanel preset={preset} dirty={draft.changes}/>
  </section>
  return <section className={portfolio?'md-design md-portfolio40':'md-design'} ref={designArea}>
    <style>{designCss}</style>
    {overview && <NextTask draft={draft} frozen={frozen} choose={choose} review={openReview}
      delivery={()=>{setFilter('');setDelivery(true)}} facts={target=>{
        const row=document.getElementById('md-fact-'+target.id)
        row?.focus({preventScroll:true})
        row?.scrollIntoView({block:'nearest'})
      }}/>}
    <div className="md-tools md-actions">
      <strong>{overview ? '整套总览' : '单件设计'} · {all.length} 件</strong>
      {overview && !!all.length && <Delivery open={delivery} setOpen={setDelivery} filter={filter} change={setFilter} dirty={draft.changes}/>}
      {!overview&&!editor.left&&active&&<button type="button" onClick={()=>editor.setLeft(true)}
        title="展开物料清单与模板">{itemLabel(active)} · 第 {current(active).version} 版</button>}
      <StyleBatch dirty={draft.changes} onQuote={ids=>openQuote({mode:'batch',ids})}/>
      <ReviewPanel id={review} setId={setReview} selectLayer={editor.select} active={overview ? undefined : active} dirty={draft.dirty} frozen={frozen} choose={choose}/>
      {doc.access.canWrite && <button type="button" disabled={frozen} onClick={()=>setIntent('add')}>
        <Plus size={16}/>补做一件
      </button>}
    </div>
    {error && <p role="alert">{error}</p>}
    {!overview && active && ((doc.state.jobs ?? []) as {itemId:string;status:string}[]).some(j=>
      j.itemId===active.id && ['queued','dispatched','processing','unknown'].includes(j.status)) &&
      <p role="status">此件有在途任务。改稿、锁定或移除后，已派单项仍按回执结算，结果只归原版本。</p>}
    {!overview && active && <DraftNotice item={active} draft={draft} choose={choose}/>}
    {!all.length ? <p>尚无物料</p> : <div className="md-work" data-overview={overview}
      data-left={overview || editor.left} data-right={editor.right}
      onKeyDown={e=>{
        if (overview || !(e.metaKey || e.ctrlKey) || e.key.toLowerCase()!=='z') return
        e.preventDefault()
        if (e.shiftKey) editor.redo?.()
        else editor.undo?.()
      }}>
      {!portfolio && (overview || editor.left) && <aside>
        <strong>物料清单 · {visible.length}</strong>
        <div ref={list} className="md-items" onScroll={e=>{if (overview) position.current.list=e.currentTarget.scrollTop}}>
          {visible.map(i=><button key={i.id} ref={i===active?selectedRow:undefined} type="button" disabled={frozen} aria-pressed={i===active} onClick={()=>choose(i)}>
            <span aria-hidden="true"><DesignPreview item={i} design={draft.changes[i.id]?.design}/></span>
            <span>{itemLabel(i)}{doc.factChanges?.[i.id] && <small style={{color:'#954800'}}>{i.status==='locked'?'终稿待复核':'资料有变更'}</small>}<small>{dimensions(i)} · {i.quantity} 份</small><small>{statuses[i.status]} · {draft.changes[i.id] ? '未保存' : '第 '+current(i).version+' 版'}</small></span>
          </button>)}
        </div>
        {!overview && active && draft.design && <TemplateShelf item={active} design={draft.design}
          update={editor.update} disabled={draft.disabled}/>}
      </aside>}
      {overview ? <section ref={board} className="md-board" aria-label="设计画布"
        onScroll={e=>{position.current.board=e.currentTarget.scrollTop}}>
        <div className="md-tools">
          <strong>{portfolio?'项目设计稿':'设计画布'}</strong>
          <Zoom name="总览" zoom={zoom} setZoom={setZoom}/>
          <button type="button" disabled={frozen || !doc.access.canWrite}
            onClick={()=>void command('setLayout',{layout:doc.state.layout==='list'?'grid':'list'})}>
            {doc.state.layout==='list'?'切换网格':'切换主次'}</button>
        </div>
        <details className="md-direction" open={directionOpen} onToggle={e=>setDirectionOpen(e.currentTarget.open)}><summary>项目主视觉 · 查看与调整</summary><VisualSlot/></details>
        {!visible.length && <p>当前筛选没有物料，请切换筛选范围</p>}
        <div className="md-art-grid" style={{gridTemplateColumns:
          'repeat(auto-fill,minmax(min(100%,'+Math.round((doc.state.layout==='list'?1.4:1.6)*zoom)+'px),1fr))'}}
          data-primary={doc.state.layout==='list'}>
          {visible.map(item=><button key={item.id} disabled={frozen} type="button" data-format={item.materialId}
            aria-pressed={item===active} ref={item===active?focus:undefined}
            onClick={()=>choose(item)} onDoubleClick={()=>choose(item)}>
            <DesignPreview item={item} design={draft.changes[item.id]?.design}/>
            <span>{itemLabel(item)}{portfolio&&<small>{statuses[item.status]} · {draft.changes[item.id]?'未保存':'第 '+current(item).version+' 版'}{doc.factChanges?.[item.id]?' · 资料有变更':''}</small>}<small>{dimensions(item)} · {item.quantity} 份</small></span>
            </button>)}
        </div>
      </section> : active && <DesignEditor item={active} editor={editor} draft={draft} remove={remove}/>}
      {summary}
    </div>}
  </section>
}
