import {useEffect,useRef,useState,type ReactNode} from 'react'
import {History,Image,Layers,ArrowLeft,CheckSquare2,Columns2,Copy,Frame,Hand,HardDrive,ImagePlus,LayoutGrid,MousePointer2,PanelLeft,Plus,Redo2,SquarePen,Trash2,Type,Undo2,X} from 'lucide-react'
import {useDesk} from '../context.tsx'
import {items,type DeskItem} from '../items.ts'
import {ProjectCopy} from './ProjectCopy.tsx'
import {BoardCanvas,type Controls} from './BoardCanvas.tsx'
import {useBoard} from './useBoard.ts'
import {SizeDialog} from './SizeDialog.tsx'
import {Compare,LayerDialog,Library,localPhoto,NoteDialog} from './Tools.tsx'
import {SheetArt} from './Picture.tsx'
import {addCards,available,boardError,candidateCards,describe,material,moveCards,moveToLayer,removeCards,unique,type Card,type Changes} from './model.ts'
import {arrange,bounds,displaySize,presets,sameSize,type Point} from './geometry.ts'
import {boardCss} from './style.ts'

type Props={active:boolean;history?():void;bring?:{id:string};generate?(item?:DeskItem,task?:string):void;
  newSheet:number;changes:Changes;navigation:ReactNode;choose(item:DeskItem):void;
  begin(preset:{id:string;index:number}):void;back():void}
type Tool='layer'|'copy'|'library'|'compare'|'size'|'blank'|'note'|'edit'|''
export function Workspace({active,history,bring,generate,newSheet,changes,navigation,choose,begin,back}:Props){
  const {doc}=useDesk()
  const [portrait,setPortrait]=useState(false)
  const store=useBoard(portrait)
  const {now,commit,readonly,show,undo,redo}=store
  const [tool,open]=useState<Tool>('')
  const [requested,accept]=useState(0)
  const [selected,select]=useState<string[]>([])
  const [hand,setHand]=useState(false)
  const [multi,toggleMulti]=useState(false)
  const [panel,togglePanel]=useState(true)
  const [reading,setReading]=useState(false)
  const [narrow,compact]=useState(false)
  const root=useRef<HTMLDivElement>(null)
  const controls=useRef<Controls>(null)
  const cards=now?.cards??[]
  const selection=cards.filter(c=>selected.includes(c.id))
  const chosen=selection.length===1?selection[0]:undefined
  const info=chosen?describe(doc,chosen.source):undefined
  const spec=chosen?.source.kind==='frame'?chosen.source.size:undefined
  const supported=spec&&presets(doc.longBanner).find(p=>sameSize(p.size,spec))
  const currentItem=chosen?.source.kind==='item'&&chosen.source.version===undefined?material(doc,chosen.source)?.item:undefined
  const alternatives=currentItem&&!readonly&&selection.length===1?currentItem.versions.slice(0,-1).reverse().flatMap(v=>{
    const source={kind:'item' as const,id:currentItem.id,version:v.version}
    return v.version&&!v.blocked&&available(doc,source)?[{...chosen!,id:currentItem.id+'-v'+v.version,source}]:[]
  }):[]
  const compare=selection.length>=2?selection:alternatives.length?[chosen!,...alternatives]:cards
  const layer=chosen?.source.kind==='frame'&&chosen.source.layers.length===1?chosen.source.layers[0].source:undefined
  const canCopy=supported&&layer?.kind==='item'&&layer.version!==undefined&&material(doc,layer)?.item.materialId===supported.id
  const [picked,pick]=useState<Card>()
  const waiting=reading||!now
  const canSet=!readonly&&selection.every(c=>available(doc,c.source))
  const close=()=>{pick(undefined);open('')}
  const fit=(list?:Card[])=>controls.current?.fit(list)
  const focus=(list:Card[])=>{select(list.map(c=>c.id));fit(list)}
  const highlight=(list:Card[])=>{setHand(false);toggleMulti(false);focus(list)}
  const reset=()=>{select([]);fit()}
  const change=(entries:Card[])=>!!now&&!reading&&commit({...now,cards:entries})
  const move=(delta:{x:number;y:number})=>change(moveCards(cards,new Set(selected),delta))
  const remove=()=>{
    if(!selection.length||!now||readonly||reading)return
    if(commit(removeCards(now,new Set(selected))))reset()
  }
  const duplicate=()=>{
    if(!now||readonly||reading||!selection.length)return
    const next=selection.map(c=>({...c,id:unique()}))
    const result=addCards(now,next,selection)
    if(commit(result)){
      const copies=result.cards.slice(-next.length)
      highlight(copies)
      fit([...selection,...copies])
    }
  }
  function unpack(){
    if(!now||!chosen||chosen.source.kind!=='frame'||!chosen.source.layers.length)return
    const {layers}=chosen.source
    const all=bounds(cards),group=bounds(layers)
    const copies=layers.map(c=>({...c,id:unique(),x:c.x-group.x+all.x+all.w+56,y:c.y-group.y+chosen.y}))
    if(change([...cards,...copies]))highlight(copies)
    close()
  }
  function add(entries:Card[],at?:Point){
    if(!now||readonly||!entries.length)return
    const next=entries.map(c=>c.id.startsWith('project-')?c:{...c,id:unique()})
    const restored=new Set(next.map(c=>c.id))
    const result=addCards({...now,hidden:now.hidden.filter(id=>!restored.has(id))},next)
    if(at){
      const group=bounds(result.cards.slice(-entries.length))
      result.cards=moveCards(result.cards,restored,{x:at.x-group.x-group.w/2,y:at.y-group.y-group.h/2})
    }
    if(commit(result)){
      const made=result.cards.slice(-entries.length)
      if(at){select(made.map(c=>c.id));toggleMulti(false);setHand(false);return}
      highlight(made)
      if(cards.length<=4)fit(result.cards)
      else if(selection.length)fit([...selection,...made])
    }
  }
  async function files(list:File[],at?:Point){
    if(readonly||reading||!list.length||!now)return
    if(list.length>20||list.reduce((n,f)=>n+f.size,0)>64*1024*1024){show('一次最多放入 20 张图片，合计不超过 64 MB。');return}
    setReading(true)
    try{
      const photos:Card[]=[]
      for(const file of list)photos.push(await localPhoto(file))
      add(photos,at)
    }catch(e){show(e instanceof Error?e.message:'图片无法读取。')}
    finally{setReading(false)}
  }
  function save(card:Card,replace?:string){
    if(!now||readonly||reading)return '暂时无法保存，请稍后再试。'
    const result=replace?
      {...now,cards:cards.map(c=>c.id!==replace?c:{...card,id:c.id,x:c.x,y:c.y})}:addCards(now,[card])
    const error=boardError(result)
    if(error)return error
    if(!commit(result))return '未保存，请重试。'
    const made=result.cards.find(c=>c.id===(replace??card.id))!
    highlight([made])
    return ''
  }
  const lastBring=useRef<Props['bring']>(undefined)
  useEffect(()=>{
    if(!active||!bring||lastBring.current===bring||!now||waiting)return
    lastBring.current=bring
    const c=cards.find(c=>c.source.kind==='candidate'&&c.source.task===bring.id)
    if(c){highlight([c]);fit(cards);return}
    const entry=candidateCards(doc).find(c=>c.source.kind==='candidate'&&c.source.task===bring.id)
    if(entry&&!readonly)add([entry])
    else show('无法放入候选图，请核对账号、素材和原版本。')
  })
  function inspect(card:Card){
    select([card.id])
    if(card.source.kind==='candidate'&&generate){generate(undefined,card.source.task);return}
    if(card.source.kind==='item'&&card.source.version===undefined){
      const ref=material(doc,card.source)
      if(ref)choose(ref.item)
      return
    }
    if(readonly){fit([card]);return}
    open(card.source.kind==='text'?'edit':'size')
  }
  useEffect(()=>{
    if(!active||newSheet===requested||!now)return
    accept(newSheet)
    if(!readonly)open('blank')
  },[active,newSheet,requested,now,readonly])
  useEffect(()=>{
    const el=root.current!
    const observer=new ResizeObserver(([r])=>{
      if(r.contentRect.width){
        compact(r.contentRect.width<850)
        setPortrait(r.contentRect.width<540&&r.contentRect.height>r.contentRect.width)
      }
    })
    observer.observe(el)
    return ()=>observer.disconnect()
  },[])
  useEffect(()=>{
    if(!active||tool||readonly||!now)return
    const paste=(e:ClipboardEvent)=>{
      if((e.target as Element)?.closest?.('input,textarea,dialog,[contenteditable]')||document.querySelector('dialog[open]'))return
      const images=[...(e.clipboardData?.files??[])].filter(f=>f.type.startsWith('image/'))
      if(images.length&&root.current?.closest('.md-entry')?.contains(document.activeElement)){
        e.preventDefault()
        void files(images)
      }
    }
    window.addEventListener('paste',paste)
    return ()=>window.removeEventListener('paste',paste)
  })
  const [drawer,setDrawer]=useState(false)
  const left=narrow?drawer:panel
  const toggle=()=>narrow?setDrawer(!drawer):togglePanel(!panel)
  const entries=(list:Card[],label:string)=>list.length?<section>
    <div className="wb-section"><b>{label}</b><span>{list.length}</span></div>
    {list.map(card=>{
      const {title,spec,version}=describe(doc,card.source)
      return <button type="button" className="wb-entry" key={card.id} aria-label={'定位 '+title}
        aria-pressed={selected.includes(card.id)} onClick={()=>{
          if(multi)select(selected.includes(card.id)?selected.filter(id=>id!==card.id):[...selected,card.id])
          else{focus([card]);setDrawer(false)}
        }}>
        <span><SheetArt changes={changes} card={card}/></span>
        <span><b title={title}>{title}</b><small>{spec}{version!==undefined?' · 第 '+version+' 版':''}</small></span>
      </button>
    })}
  </section>:null
  const single=chosen?.source.kind
  const newBoard=()=>open('blank')
  return <div className="wb-main" hidden={!active} ref={root} onKeyDown={e=>{
    if(!active||tool||e.defaultPrevented||(e.target as Element).closest('input,textarea,select,dialog,[contenteditable]'))return
    const cmd=e.metaKey||e.ctrlKey
    const key=e.key.toLowerCase()
    if(key==='escape'){if(!selection.length&&!drawer&&!multi&&!hand)return;setDrawer(false);select([]);toggleMulti(false);setHand(false)}
    else if(cmd&&key==='z'&&!reading){if(e.shiftKey)redo?.();else undo?.();reset()}
    else if(cmd&&key==='a')select(cards.map(c=>c.id))
    else if(cmd&&key==='d')duplicate()
    else if(key==='delete'||key==='backspace')remove()
    else if(key==='0'&&!cmd)fit()
    else if(!readonly&&selection.length&&['arrowleft','arrowright','arrowup','arrowdown'].includes(key)){
      const step=e.shiftKey?10:1
      move({x:key==='arrowleft'?-step:key==='arrowright'?step:0,y:key==='arrowup'?-step:key==='arrowdown'?step:0})
    }else return
    e.preventDefault()
  }}>
    <style>{boardCss}</style>
    <nav className="wb-bar" aria-label="工作区工具">
      <button className="wb-flat" onClick={toggle} title="稿件与素材" aria-label={left?'收起工作区清单':'展开工作区清单'}><PanelLeft size={17}/></button>
      {items(doc).length?navigation:
        <button onClick={back} className="wb-flat"><ArrowLeft size={16}/>返回建稿</button>}
      <div className="wb-history">
        <button type="button" aria-label="撤销工作区操作" title="撤销工作区操作" disabled={!undo||waiting} onClick={()=>{undo?.();reset()}}><Undo2 size={16}/></button>
        <button type="button" aria-label="重做工作区操作" title="重做工作区操作" disabled={!redo||waiting} onClick={()=>{redo?.();reset()}}><Redo2 size={16}/></button>
      </div>
      <div className="wb-create">
        {history&&<button type="button" onClick={history} title="后台任务与费用" aria-label="后台任务与费用"><History size={16}/><span>后台任务</span></button>}
        {!readonly&&<>
          {generate&&<button type="button" className="wb-ai" onClick={()=>generate(currentItem)}
            aria-label="AI 生图" title="AI 生图或修改原图"><Image size={16}/><span>AI 生图</span></button>}
          <button type="button" disabled={waiting} onClick={()=>open('library')} title="放入素材" aria-label="放入素材"><ImagePlus size={16}/><span>放入素材</span></button>
          <button type="button" disabled={waiting} onClick={()=>open('note')} title="添加文字" aria-label="添加文字"><Type size={16}/><span>文字</span></button>
        </>}
        <button type="button" disabled={compare.length<2||waiting} onClick={()=>open('compare')} title="并排对比" aria-label="并排对比"><Columns2 size={16}/><span>并排对比</span></button>
        {!readonly&&<button className="md-primary" type="button" onClick={()=>open(selection.length?'size':'blank')} disabled={!canSet||waiting} aria-label={selection.length?'设定成品尺寸':'新建自定义画板'}>
          {selection.length?<Frame size={15}/>:<Plus size={16}/>}<span>{selection.length?'设定成品尺寸':'自定义画板'}</span><b>{selection.length?'设尺寸':'新画板'}</b></button>}
      </div>
    </nav>
    {(store.notice||store.message)&&<div className="dw-warning" role="alert">
      {store.message||store.notice}
      {store.retry&&<button onClick={store.retry}>重试保存</button>}
      {store.notice&&<button aria-label="关闭提示" onClick={()=>show('')}><X size={13}/></button>}
    </div>}
    <div className="wb-body">
      {narrow&&left&&<button className="wb-shade" aria-label="关闭工作区清单" onClick={()=>setDrawer(false)}/>}
      {left&&<aside className="wb-panel" aria-label="工作区清单">
        <header><strong>自由工作区</strong><small>Workspace</small>{narrow&&<button className="wb-flat" aria-label="收起清单" onClick={toggle}><X size={16}/></button>}</header>
        <div className="wb-scroll">
          {entries(cards.filter(c=>c.source.kind==='frame'),'我的画板')}
          {entries(cards.filter(c=>c.source.kind==='item'),'项目稿件')}
          {entries(cards.filter(c=>c.source.kind==='candidate'),'AI 候选图')}
          {entries(cards.filter(c=>!['frame','item','candidate'].includes(c.source.kind)),'素材与文字')}
          {now&&!cards.length&&<small>还没有放入内容</small>}
          {!readonly&&!!now?.hidden.length&&<button className="wb-restore" onClick={()=>open('library')}>找回移出的稿件 · {now.hidden.length}</button>}
        </div>
        {!readonly&&<button className="wb-new" onClick={newBoard} disabled={waiting}><Plus size={15}/>空白画板</button>}
      </aside>}
      {!now?<p role="status">正在读取本机工作区…</p>:<div className="wb-center">
        <div className="wb-strip">
          <button aria-label="选择和移动" title="选择和移动" aria-pressed={!hand&&!multi} onClick={()=>{toggleMulti(false);setHand(false)}}><MousePointer2 size={16}/></button>
          <button aria-label="平移画布" title="平移画布" aria-pressed={hand} onClick={()=>{toggleMulti(false);setHand(!hand)}}><Hand size={16}/></button>
          <button aria-label="多选" title="多选" aria-pressed={multi} onClick={()=>{setHand(false);toggleMulti(!multi)}}><CheckSquare2 size={15}/><span>多选</span></button>
          <button aria-label="自动排列" title="自动排列" disabled={waiting||readonly||cards.length<2} onClick={()=>{
            if(change(arrange(cards.map(c=>({...c,...displaySize(c.w/c.h)})),portrait)))reset()
          }}><LayoutGrid size={15}/><span>整理</span></button>
          {!selection.length?<small>{hand?'拖动画布浏览全部稿件':multi?'依次点选要组合或比较的稿件':'拖动摆放，按住 Shift 多选，双击稿件编辑'}</small>:
            <div className="wb-selection"><small>{info?info.title+'　·　'+info.spec:'已选 '+selection.length+' 项'}</small>
              {chosen?.source.kind==='candidate'&&generate&&<button aria-label="查看生成结果" title="查看生成结果" onClick={()=>inspect(chosen)}><Image size={15}/><span>查看结果</span></button>}
              {currentItem&&<button title="编辑原稿" aria-label="编辑原稿" onClick={()=>choose(currentItem)}><SquarePen size={15}/><span>编辑原稿</span></button>}
              {single==='text'&&!readonly&&<button title="编辑文字" aria-label="编辑文字" onClick={()=>open('edit')}><SquarePen size={15}/><span>编辑文字</span></button>}
              {supported&&!readonly&&<button disabled={!canSet} title={canCopy?'保留原稿内容，按新规格另建可编辑副本':'仅沿用尺寸，使用项目资料另建草稿'} aria-label="按此规格建稿" onClick={()=>canCopy?open('copy'):begin(supported)}><Plus size={15}/><span>按此规格建稿</span></button>}
              {!readonly&&<>
                <button title="调整叠放" aria-label="调整叠放" disabled={waiting} onClick={()=>open('layer')}><Layers size={15}/><span>叠放</span></button>
                <button title="复制到工作区" aria-label="复制到工作区" disabled={waiting} onClick={duplicate}><Copy size={15}/><span>复制</span></button>
                <button title="仅从工作区移出，不删除项目原稿" aria-label="从工作区移出" disabled={waiting} onClick={remove}><Trash2 size={15}/><span>移出</span></button>
              </>}
              <button aria-label="取消选择" title="取消选择" onClick={()=>{select([]);toggleMulti(false)}}><X size={15}/></button>
            </div>}
        </div>
        <BoardCanvas controls={controls} cards={cards} changes={changes} active={active} selection={selected} select={select}
          multi={multi} hand={hand} readonly={readonly||reading} update={change} open={inspect} importFiles={files} add={newBoard} assets={()=>open('library')}/>
      </div>}
    </div>
    <footer className="wb-foot" role="status"><HardDrive size={15}/>
      {readonly?'工作区只读':reading?'正在读取图片…':store.status==='saving'?'保存中…':store.status==='failed'?'尚未保存':store.status==='saved'?'已保存在本机':'仅保存在本机'}
      <span>{cards.length} 项</span><small>{single==='frame'?'本机试排，不能直接送印。':selection.length?'移动和缩放只影响工作区排布。':'可直接拖入图片或粘贴截图。'}</small>
      <button aria-label="返回原视图" onClick={back}><ArrowLeft size={14}/>返回</button>
    </footer>
    {active&&tool==='library'&&<Library changes={changes} close={close} hidden={now?.hidden??[]} importFiles={files} add={add}/>}
    {active&&(tool==='size'||tool==='blank')&&<SizeDialog selection={tool==='blank'?[]:picked?[picked]:selection} serial={cards.filter(c=>c.source.kind==='frame').length+1} changes={changes} close={close} save={save}/>}
    {active&&(tool==='note'||tool==='edit')&&<NoteDialog close={close} save={save} edit={tool==='edit'?chosen:undefined}/>}
    {active&&tool==='layer'&&<LayerDialog close={close} toFront={front=>{change(moveToLayer(cards,new Set(selected),front));close()}}
      unpack={chosen?.source.kind==='frame'&&chosen.source.layers.length?unpack:undefined}/>}
    {active&&tool==='copy'&&chosen?.source.kind==='frame'&&<ProjectCopy frame={chosen.source} choose={choose} close={close}/>}
    {active&&tool==='compare'&&<Compare cards={compare} changes={changes} close={close} choose={card=>{
      if(cards.includes(card))highlight([card])
      else pick(card)
      open(readonly?'':'size')
    }}/>}
  </div>
}
