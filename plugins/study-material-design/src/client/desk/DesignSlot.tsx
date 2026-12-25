import {useEffect,useLayoutEffect,useRef,useState} from 'react'
import {Image,PanelsTopLeft,ArrowRight,CalendarDays,Check,ChevronRight,Clock,Cloud,CloudUpload,Download,Eye,History,LayoutGrid,Layers,List,Palette,PanelLeft,PanelRight,Plus,Printer,Redo2,Scan,ScanLine,SquarePen,Undo2,Wallet,X} from 'lucide-react'
import {useDesk} from './context.tsx'
import {items,current,itemLabel,itemStage,recent,statusLabel,dimensions,type DeskItem} from './items.ts'
import {useDraft} from './useDraft.ts'
import {useDesignEditor} from './useDesignEditor.ts'
import type {QuotePreset} from './quotes.ts'
import {ReviewPanel} from './ReviewPanel.tsx'
import {StyleBatch,openStyleBatch} from './StyleBatch.tsx'
import {DeliveryDialog,filtered} from './Delivery.tsx'
import {FactReview} from './FactReview.tsx'
import {VisualSlot} from './VisualSlot.tsx'
import {BriefSlot} from './BriefSlot.tsx'
import {visuals,type Direction} from './visual.ts'
import {DraftNotice} from './DraftNotice.tsx'
import {PaidPanel,paidStatusLabels} from './PaidPanel.tsx'
import {QuotePanel} from './QuotePanel.tsx'
import {DesignPreview} from './DesignPreview.tsx'
import {Cover,Starter,Swatches} from './Starter.tsx'
import {Workspace} from './board/Workspace.tsx'
import {scopeKey} from './board/storage.ts'
import {DesignEditor} from './DesignEditor.tsx'
import {Artboard,Zoom} from './Artboard.tsx'
import {DeskDialog} from './DeskDialog.tsx'
import {designCss} from './designCss.ts'
import {imageCss} from './ImageWords.tsx'
import {workspaceCss} from './workspaceCss.ts'
import {Reschedule} from './Reschedule.tsx'
import type {Layer} from './layout.ts'

type Modal='firstImage'|'add'|'set'|'tasks'|'visual'|'export'|'preview'|'date'|'progress'|''
export function DesignSlot(){
  const {doc,head,intent,setIntent,run,reload}=useDesk()
  const all=items(doc)
  const [id,select]=useState('')
  const [modal,open]=useState<Modal>('')
  const [error,report]=useState('')
  const [busy,wait]=useState(false)
  const [preset,setPreset]=useState<QuotePreset>()
  const [preview,change]=useState<Direction>()
  const [filter,setFilter]=useState('')
  const [list,setList]=useState(doc.state.layout==='list')
  const [zoom,setZoom]=useState(100)
  const [narrow,compact]=useState(false)
  const root=useRef<HTMLElement>(null)
  const selected=useRef<HTMLButtonElement>(null)
  const reviewButton=useRef<HTMLButtonElement>(null)
  const [drawer,setDrawer]=useState<'left'|'right'|''>('')
  const overview=intent==='overview'
  const workspace=intent==='workspace'
  const [board,setBoard]=useState({used:workspace,blank:0,overview:false})
  const [bring,put]=useState<{id:string}>()
  const [fromBoard,setFromBoard]=useState<{id:string;index:number}>()
  const enterBoard=(blank=false)=>{
    setBoard({used:true,blank:board.blank+Number(blank),overview})
    setFromBoard(undefined)
    open('');setDrawer('');setIntent('workspace')
  }
  const navigation=<div className="dw-toggle">
    <button aria-pressed={!overview&&!workspace} onClick={()=>setIntent('single')}><SquarePen size={15}/>单件编辑</button>
    <button aria-pressed={overview} onClick={()=>setIntent('overview')}><LayoutGrid size={15}/>整套总览</button>
    <button aria-label="自由工作区" title="Workspace · 自由摆放、对比和自定义尺寸" aria-pressed={workspace} onClick={()=>{if(!workspace)enterBoard()}}><PanelsTopLeft size={15}/>工作区</button>
  </div>
  const active=all.find(i=>i.id===id)??recent(doc)??all[0]
  const draft=useDraft(active)
  const openQuote=(next?:QuotePreset)=>{setPreset(next);open('tasks')}
  const generate=doc.paid?.lettering&&doc.access.canWrite?(item?:DeskItem,task?:string)=>{
    const target=item??active
    if(task||doc.paid?.history.some(t=>(t.status==='quoted'&&!t.expired)||['queued','sent','checking','unknown'].includes(t.status))){
      openQuote({mode:'single',ids:[],showTask:task})
      return
    }
    if(!target){
      open('firstImage')
      return
    }
    openQuote({mode:'single',ids:[target.id],lettering:'all'})
  }:undefined
  const editor=useDesignEditor(active,draft,openQuote)
  const visible=filtered(doc,filter)
  const version=active?current(active).version:0
  const frozen=busy||draft.saving
  const fields=doc.brief?.fields
  const direction=preview??visuals(doc).at(-1)??doc.directions?.[0]
  const left=narrow?drawer==='left':editor.left
  const right=narrow?drawer==='right':editor.right
  const toggleLeft=()=>narrow?setDrawer(left?'':'left'):editor.setLeft(!left)
  const toggleRight=()=>narrow?setDrawer(right?'':'right'):editor.setRight(!right)
  const pending=doc.paid?.history.filter(t=>['queued','sent','checking','unknown'].includes(t.status))??[]
  const changes=Object.keys(doc.factChanges??{}).length
  const tasks=doc.paid?.history??[]
  const choose=(item:DeskItem)=>{
    draft.clearError()
    report('')
    setFromBoard(undefined)
    select(item.id)
    setIntent('single')
    setDrawer('')
    open('')
  }
  const close=()=>{setFromBoard(undefined);open('')}
  const properties=(layer:Layer)=>{
    setIntent('single')
    editor.setChat({...editor.chat,open:false,template:false})
    editor.select(layer)
    if(narrow)setDrawer('right')
  }
  const review=()=>reviewButton.current?.click()
  const showFacts=()=>{close();setDrawer('');setIntent('brief')}
  useLayoutEffect(()=>{
    const listener=new ResizeObserver(([entry])=>compact(entry.contentRect.width<900))
    listener.observe(root.current!)
    return ()=>listener.disconnect()
  },[])
  useLayoutEffect(()=>{selected.current?.scrollIntoView({block:'nearest',inline:'nearest'})},[active?.id,left])
  useEffect(()=>{
    if(!pending.length||modal==='tasks')return
    let stop=false,reading=false
    const timer=setInterval(()=>{
      if(stop||reading)return
      reading=true
      void reload().catch(()=>{if(!stop)report('任务进度暂时不可用，请打开后台任务刷新。')}).finally(()=>{reading=false})
    },pending.some(t=>t.status!=='unknown')?3500:20000)
    return ()=>{stop=true;clearInterval(timer)}
  },[pending.length,modal,reload])
  async function command(name:string,payload:Record<string,unknown>){
    wait(true);report('')
    try{
      const next=await run(name,payload)
      if(name==='copyDraft')choose(items(next).at(-1)!)
      if(name==='removeItem'){draft.discard();setIntent('overview');setDrawer('')}
    }catch(e){report(e instanceof Error?e.message:'操作失败，请重试')}
    finally{wait(false)}
  }
  const copy=(sizeIndex:number)=>{
    if(!active||draft.dirty||!draft.design)return
    void command('copyDraft',{expectedActorId:doc.access.actorId,itemId:active.id,
      version,design:current(active).design,sizeIndex})
  }
  const remove=()=>{
    if(!active||frozen)return
    const linked=((doc.state.jobs??[]) as {itemId:string}[]).filter(j=>j.itemId===active.id)
    const count=linked.length+tasks.filter(t=>t.item===active.id&&!['quoted','cancelled'].includes(t.status)).length
    const note=count?'关联 '+count+' 个任务。已发出请求仍按实际消费核账，结果保留在原版本。':''
    if(window.confirm('移除 '+itemLabel(active)+'？已保存的历史保留，未保存的修改会丢失。'+note))
      void command('removeItem',{itemId:active.id,version})
  }
  const running=pending.find(t=>t.item===active?.id)
  const row=(item:DeskItem,grid=false)=><button type="button" key={item.id} ref={!grid&&active===item?selected:undefined}
    className="dw-item" data-shape={item.materialId} disabled={frozen} aria-label={itemLabel(item)+' · 第 '+current(item).version+' 版 · '+statusLabel(doc,item)} title={itemLabel(item)+' · '+dimensions(item)}
    aria-pressed={active===item && !overview} onClick={()=>choose(item)}>
    <span className="dw-thumb"><DesignPreview item={item} design={draft.changes[item.id]?.design}/></span>
    <span className="dw-desc"><b>{current(item).design.pictureText?.words.title||item.name}</b><small>{grid?dimensions(item)+' · ':''}第 {current(item).version} 版　{item.quantity} 份</small>
      <span className="dw-status" data-state={doc.factChanges?.[item.id]?'recheck':itemStage(doc,item)}>
        {draft.changes[item.id]?'尚未同步':doc.factChanges?.[item.id]?'资料有变更':statusLabel(doc,item)}
      </span>
    </span>
  </button>
  const keyed={...editor,select:properties}
  const progress=<FactReview draft={draft} choose={choose}/>
  return <section ref={root} className="md-design dw" aria-label="设计工作区"
    onKeyDown={e=>{
      if(e.key==='Escape'&&!document.querySelector('dialog[open]'))setDrawer('')
      if(workspace||overview||e.defaultPrevented||!(e.metaKey||e.ctrlKey)||e.key.toLowerCase()!=='z'||
        (e.target as Element).closest('input,textarea,select,dialog,[contenteditable]'))return
      e.preventDefault()
      if(e.shiftKey)editor.redo?.();else editor.undo?.()
    }}>
    <style>{designCss+workspaceCss+imageCss}</style>
    <header className="md-head">
      {head}
      {!workspace&&<>
      {active&&<button className="dw-sync" type="button" disabled={!draft.dirty||frozen||draft.conflict||draft.disabled}
        onClick={()=>void draft.save()} title="保存当前草稿" aria-label={!draft.dirty&&!draft.error&&version?'已保存 · 第 '+version+' 版':undefined} role="button">
        {draft.dirty?<CloudUpload size={16}/>:<Cloud size={16}/>}
        {draft.saving?'保存中…':draft.conflict?'待处理冲突':draft.error?'保存未完成':draft.dirty?'立即保存':version?'已保存':'新稿'}
      </button>}
      <ReviewPanel trigger={reviewButton} selectLayer={properties} active={active} dirty={draft.dirty} frozen={frozen} choose={choose}/>
      {!!active&&<button type="button" className="md-primary dw-export" title="导出交付" aria-label="导出交付" disabled={doc.access.role!=='owner'||frozen}
        onClick={()=>open('export')}><Download size={16}/><span>导出交付</span></button>}
      </>}
    </header>
    {error&&<div className="dw-warning" role="alert">{error}<button aria-label="关闭提示" onClick={()=>report('')}><X size={14}/></button></div>}
    {active&&(draft.conflict||draft.error||draft.local?.stored===false)&&<div className="dw-warning">
      <DraftNotice item={active} draft={draft} choose={choose}/>{draft.error&&<span role="alert">{draft.error}</span>}
    </div>}
    {board.used&&<Workspace key={scopeKey(doc)} active={workspace} newSheet={board.blank} bring={bring} generate={generate} navigation={navigation}
      history={doc.paid?()=>openQuote({mode:'single',ids:[],history:true}):undefined}
      changes={draft.changes} choose={choose} back={()=>setIntent(board.overview?'overview':'single')}
      begin={preset=>{setFromBoard(preset);open('add')}}/>}
    {!workspace&&<>{!active?<div className="dw-empty"><div>
      <small>物料设计台　/　{fields?.school.value||'当前项目'}</small>
      <h1>{fields?.name.value||doc.project.name}</h1>
      <p>{[fields?.activityDate.value,fields?.location.value,fields?.headcount.value&&fields.headcount.value+' 人'].filter(Boolean).join('　·　')}</p>
      {doc.access.canWrite?<><button type="button" className="md-primary" onClick={()=>open('set')}><Layers size={18}/>设计一整套<ArrowRight size={17}/></button>
        <button onClick={()=>open('add')}><Plus size={18}/>只做一件</button>
        {generate&&<button onClick={()=>generate()}><Image size={17}/>AI 生图</button>}
        <button aria-label="自由工作区" onClick={()=>enterBoard()}><PanelsTopLeft size={17}/>自由工作区</button><p>先用项目资料排版。使用 AI 生成前会单独报价。</p></>:<p>当前为只读，项目暂无稿件。</p>}
      <button onClick={showFacts}><CalendarDays size={15}/>核对项目信息</button>
      <button onClick={()=>open('visual')}><Palette size={15}/>比较风格</button>
    </div><div className="dw-cover"><Cover title={fields?.name.value||doc.project.name} date={fields?.activityDate.value}/></div></div>:
    <div className="dw-work" data-left={left} data-right={right}>
      {narrow&&drawer&&<button type="button" aria-label="返回画布" className="dw-backdrop" onClick={()=>setDrawer('')}/>}
      {left&&<aside className="dw-left" aria-label="物料清单">
        <div className="dw-listhead"><strong>物料清单</strong><b>{all.length}</b><button aria-label="收起左栏" title="收起左栏" onClick={toggleLeft}><PanelLeft size={16}/></button></div>
        {doc.access.canWrite&&<button className="dw-add" onClick={()=>open('add')}><Plus size={16}/>添加物料</button>}
        <div className="dw-rows">{all.map(item=>row(item))}</div>
        <div className="dw-project">
          <button onClick={showFacts}><CalendarDays size={17}/><span>项目信息<small>{[fields?.activityDate.value,fields?.headcount.value&&fields.headcount.value+' 人'].filter(Boolean).join('　')||'核对资料'}</small></span><ChevronRight size={15}/></button>
          <button onClick={()=>open('visual')}><Palette size={17}/><span>整套风格{draft.design?.coast!==undefined?<Swatches index={draft.design.coast}/>:<small>{direction?.name||'选择主视觉'}</small>}</span><ChevronRight size={15}/></button>
        </div>
      </aside>}
      <main className="dw-middle">
        <nav className="dw-tools" aria-label="画布工具">
          {!left&&<button aria-label="展开左栏" title="展开物料清单" onClick={toggleLeft}><PanelLeft size={17}/></button>}
          {navigation}
          {overview?<button aria-label="切换列表网格" title="切换列表网格" onClick={()=>setList(!list)}>{list?<LayoutGrid size={17}/>:<List size={17}/>}</button>:<>
            <button aria-label="撤销修改" title="撤销修改" disabled={!editor.undo} onClick={editor.undo}><Undo2 size={16}/></button>
            <button aria-label="重做修改" title="重做修改" disabled={!editor.redo} onClick={editor.redo}><Redo2 size={16}/></button>
            <em/><button className="dw-hide-small" aria-label="版本历史" title="版本与历史" disabled={!version||frozen} onClick={review}><History size={16}/></button>
            <button aria-label="安全线" aria-pressed={editor.safe} title="印刷安全线" onClick={()=>editor.setSafe(!editor.safe)}><ScanLine size={16}/></button>
            <button title="预览" aria-label="预览" onClick={()=>open('preview')}><Eye size={17}/></button>
          </>}
          {!right&&<button aria-label="展开右栏" title="打开工具栏" onClick={toggleRight}><PanelRight size={17}/></button>}
        </nav>
        {!!changes&&<button className="dw-warning" onClick={()=>open('progress')}>项目资料有变化，{changes} 件待复核 <ChevronRight size={15}/></button>}
        {running&&<button className="dw-running" onClick={()=>openQuote()}><Clock size={15}/>第 {running.version} 版 · {paidStatusLabels[running.status]}　查看进度</button>}
        {overview?<section className="dw-overview">
          <header><b>{doc.project.name}</b>
            <select aria-label="筛选物料" value={filter} onChange={e=>setFilter(e.target.value)}>
              {Object.entries({'':'全部物料',editing:'编辑中',pending:'待设计',review:'待审稿',locked:'已定稿',recheck:'终稿待复核'}).map(([k,v])=>
                <option key={k} value={k}>{v} · {filtered(doc,k).length}</option>)}
            </select></header>
          <div className="dw-grid" data-list={list} style={{'--tile':(180*zoom/100)+'px'} as React.CSSProperties}>
            {visible.map(item=>row(item,true))}{!visible.length&&<small>没有符合条件的物料</small>}
          </div>
        </section>:draft.design?<Artboard key={active.id} item={active} design={draft.design} editor={keyed} disabled={draft.disabled}/>:<p role="alert">素材不可用，请核对项目权限。</p>}
      </main>
      {right&&(overview?<aside className="dw-summary">
        <div className="dw-listhead"><strong>整套进度</strong><button aria-label="收起右栏" onClick={toggleRight}><PanelRight size={16}/></button></div>
        {progress}<button onClick={()=>openQuote()}>后台任务与费用</button><button onClick={()=>openStyleBatch()}>预览整套风格</button>
        <button onClick={showFacts}>项目简报与建议</button>{doc.access.canWrite&&<button onClick={()=>open('set')}>再设计一套</button>}
      </aside>:<DesignEditor key={active.id} item={active} draft={draft} editor={editor} remove={remove} copy={copy} busy={busy}
        collapse={toggleRight} reschedule={()=>open('date')} review={review}/>)}
    </div>}
    <footer className="dw-foot">
      <button onClick={()=>openQuote()}><Clock size={15}/>后台任务{pending.length>0&&<b>{pending.length}</b>}</button>
      {active&&<button disabled={!version||frozen} onClick={review}><Printer size={15}/>印刷检查</button>}
      {doc.paid&&<button className="dw-fees" onClick={()=>openQuote()}><Wallet size={15}/>试用可用 {Number(doc.paid.remaining.toFixed(3))} 积分</button>}
      <div className="dw-batch"><StyleBatch direction={overview?direction:undefined} dirty={draft.changes} onQuote={ids=>openQuote({mode:'batch',ids})}/></div>
      <small>{!active?'免费建稿':overview?'点选物料继续编辑':draft.disabled?'当前版本只读 · 可在审稿中另存副本':draft.design?.pictureText?.kind==='all'?'图中文字请用「修改图内文字」调整':
        draft.design?.pictureText?'双击正文、活动名或日期即可修改':'点选修改属性，双击编辑文字'}</small>
      {active&&<div className="dw-zoom"><Zoom name={overview?'总览':'画布'} zoom={overview?zoom:editor.zoom} setZoom={overview?setZoom:editor.setZoom}/>
        <button title="适合画布" aria-label="适合画布" onClick={()=>overview?setZoom(100):editor.setZoom(100)}><Scan size={16}/></button></div>}
    </footer></>}
    {intent==='brief'&&<DeskDialog title="项目信息与物料建议" close={()=>setIntent('single')} suit="dw-wide">
      <BriefSlot/><button className="md-primary" onClick={()=>{setIntent('single');open('set')}} disabled={!doc.access.canWrite}>选择要制作的物料</button>
    </DeskDialog>}
    {modal==='firstImage'&&<DeskDialog title="从 AI 海报开始" close={close} busy={busy}>
      <p>先保存一份海报草稿，再选择要画进图片的文字。出图后可在工作区对比方案、调整尺寸。只有确认报价后才会生成。</p>
      {error&&<small role="alert">{error}</small>}
      <button disabled={busy} className="md-primary" onClick={async()=>{
        wait(true);report('')
        try{
          const next=await run('createSet',{expectedActorId:doc.access.actorId,briefVersion:doc.brief?.version,theme:0,
            rows:[{materialId:'poster',purpose:'活动海报',sizeIndex:0,quantity:1}]})
          const made=items(next).at(-1)!
          select(made.id)
          openQuote({mode:'single',ids:[made.id],lettering:'all'})
        }catch(e){report(e instanceof Error?e.message:'请先核对稿件。')}
        finally{wait(false)}
      }}>建立草稿并继续 · 免费</button>
    </DeskDialog>}
    {(modal==='add'||modal==='set')&&<Starter kit={modal==='set'} close={close} choose={choose} preset={fromBoard}
      workspace={workspace?undefined:()=>enterBoard(true)}/>}
    {modal==='tasks'&&<DeskDialog suit="ink-dialog" title={preset?.lettering?'AI 生图与改图':'后台任务与费用'} close={close}>
      {doc.paid?<PaidPanel dirty={draft.changes} preset={preset} choose={choose}
        place={doc.access.canWrite?t=>{put({id:t.id});enterBoard()}:undefined}/>:<QuotePanel preset={preset} dirty={draft.changes}/>}
    </DeskDialog>}
    {modal==='date'&&<Reschedule close={close} facts={showFacts} changed={()=>open('progress')} dirty={draft.changes}/>}
    {modal==='export'&&<DeliveryDialog dirty={draft.changes} activeId={active?.id} filter={overview?filter:''} close={close}/>}
    {modal==='progress'&&<DeskDialog title="逐件复核" close={close}>{progress}</DeskDialog>}
    {modal==='visual'&&<DeskDialog title="整套风格" close={close} suit="dw-wide">
      <VisualSlot standalone preview={direction&&{direction,change}}/>
      {!!all.length&&<button className="md-primary" onClick={()=>{close();setIntent('overview');requestAnimationFrame(()=>openStyleBatch())}}>预览套用到其他物料</button>}
    </DeskDialog>}
    {modal==='preview'&&active&&<DeskDialog title={itemLabel(active)+' · 效果预览'} close={close} suit="dw-proof">
      <DesignPreview item={active} design={draft.design}/><small>{dimensions(active)}　{statusLabel(doc,active)}　预览不用于印刷</small>
    </DeskDialog>}
  </section>
}
