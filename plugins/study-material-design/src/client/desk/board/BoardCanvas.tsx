import {useEffect,useImperativeHandle,useLayoutEffect,useRef,useState,type PointerEvent,type Ref} from 'react'
import {Check,Files,ImagePlus,Minus,Plus,Scan,ScanSearch} from 'lucide-react'
import {useDesk} from '../context.tsx'
import {clamp,fitView,toCanvas,zoomAt,type Camera,type Point} from './geometry.ts'
import {describe,moveCards,type Card,type Changes} from './model.ts'
import {SheetArt} from './Picture.tsx'

export type Controls={fit(cards?:Card[]):void}
type Gesture={pointer:number;start:Point;origin:Camera;keys?:Set<string>;resize?:Card;pinch?:{distance:number};sole?:string;moved?:boolean}
type Props={controls:Ref<Controls>;cards:Card[];changes:Changes;selection:string[];select(ids:string[]):void;
  multi:boolean;hand:boolean;readonly:boolean;update(cards:Card[]):void;open(card:Card):void;importFiles(files:File[],at?:Point):void;
  add():void;assets():void;active:boolean}
const diff=(a:Point,b:Point)=>({x:a.x-b.x,y:a.y-b.y})
const middle=(a:Point,b:Point)=>({x:(a.x+b.x)/2,y:(a.y+b.y)/2})
const distance=(a:Point,b:Point)=>Math.hypot(a.x-b.x,a.y-b.y)

export function BoardCanvas({controls,cards,changes,selection,select,multi,hand,readonly,update,open,importFiles,add,assets,active}:Props){
  const {doc}=useDesk()
  const stage=useRef<HTMLDivElement>(null)
  const gesture=useRef<Gesture|undefined>(undefined)
  const fingers=useRef(new Map<number,Point>())
  const [windowSize,resize]=useState({w:0,h:0})
  const [manual,place]=useState<Camera>()
  const [grabbed,grab]=useState(false)
  const [space,pan]=useState(false)
  const [dropping,drop]=useState(false)
  const [preview,setPreview]=useState<Card[]>()
  const visible=preview??cards
  const {w,h}=windowSize
  const view=manual??fitView(cards,w,h)
  const scale=view.scale
  const selected=cards.filter(c=>selection.includes(c.id))
  const fit=(list?:Card[])=>place(list?.length?fitView(list,w,h):undefined)
  const zoom=(factor:number)=>place(zoomAt(view,{x:w/2,y:h/2},scale*factor))
  useImperativeHandle(controls,()=>({fit}))
  useLayoutEffect(()=>{
    const root=stage.current!
    const observer=new ResizeObserver(([entry])=>{
      const {width,height}=entry.contentRect
      if(!width||!height)return
      resize({w:width,h:height})
    })
    observer.observe(root)
    return ()=>observer.disconnect()
  },[])
  useLayoutEffect(()=>{place(undefined)},[w,h])
  useEffect(()=>{
    if(!active)return
    const element=stage.current!
    function wheel(e:WheelEvent){
      e.preventDefault()
      if(gesture.current)return
      const rect=element.getBoundingClientRect()
      const p={x:e.clientX-rect.left,y:e.clientY-rect.top}
      place(v=>{
        const current=v??fitView(cards,w,h)
        if(e.shiftKey||(!e.ctrlKey&&Math.abs(e.deltaX)>1))return {...current,x:current.x-(e.deltaX||e.deltaY),y:current.y-(e.shiftKey?0:e.deltaY)}
        const step=clamp(e.deltaY*(e.deltaMode?25:1),-120,120)
        return zoomAt(current,p,current.scale*Math.exp(-step*(e.ctrlKey ? .012 : .0025)))
      })
    }
    function key(e:KeyboardEvent){
      if(e.code!=='Space'||e.defaultPrevented||!(e.target instanceof Element)||e.target.closest('input,textarea,select,dialog,button,[contenteditable]'))return
      if(element.closest('.wb-main')?.contains(e.target)){e.preventDefault();pan(true)}
    }
    const release=(e:KeyboardEvent)=>{if(e.code==='Space')pan(false)}
    const reset=()=>{pan(false);grab(false);setPreview(undefined);gesture.current=undefined;fingers.current.clear()}
    element.addEventListener('wheel',wheel,{passive:false})
    window.addEventListener('keydown',key)
    window.addEventListener('keyup',release)
    window.addEventListener('blur',reset)
    return ()=>{
      element.removeEventListener('wheel',wheel)
      window.removeEventListener('keydown',key)
      window.removeEventListener('keyup',release)
      window.removeEventListener('blur',reset)
    }
  },[active,w,h,cards])
  useEffect(()=>{if(!active){pan(false);grab(false);setPreview(undefined);gesture.current=undefined;fingers.current.clear()}},[active])

  function point(e:PointerEvent){
    const r=stage.current!.getBoundingClientRect()
    return {x:e.clientX-r.left,y:e.clientY-r.top}
  }
  function start(e:PointerEvent<HTMLDivElement>){
    if(e.button!==0&&e.button!==1)return
    const p=point(e)
    const target=(e.target as Element).closest<HTMLElement>('[data-card]')
    const card=cards.find(c=>c.id===target?.dataset.card)
    const moveView=space||hand||e.button===1
    e.preventDefault()
    const capture=target??e.currentTarget
    capture.focus({preventScroll:true})
    capture.setPointerCapture(e.pointerId)
    const points=fingers.current
    points.set(e.pointerId,p)
    if(points.size>1){
      const [a,b]=points.values()
      gesture.current={pointer:e.pointerId,origin:view,start:middle(a,b),pinch:{distance:Math.max(1,distance(a,b))}}
      setPreview(undefined);grab(true);return
    }
    const g:Gesture={pointer:e.pointerId,origin:view,start:p}
    if(card&&!moveView){
      const modify=multi||e.shiftKey||e.ctrlKey||e.metaKey
      const already=selection.includes(card.id)
      const group=modify?already?selection.filter(id=>id!==card.id):[...selection,card.id]:already?selection:[card.id]
      if(!modify&&already&&group.length>1)g.sole=card.id
      select(group)
      if(readonly||!group.includes(card.id))return
      g.keys=new Set(group)
      if((e.target as Element).closest('.wb-handle'))g.resize=card
    }else grab(true)
    gesture.current=g
  }
  function drag(e:PointerEvent<HTMLDivElement>){
    const g=gesture.current
    if(!g||!fingers.current.has(e.pointerId))return
    const p=point(e)
    fingers.current.set(e.pointerId,p)
    if(g.pinch){
      if(fingers.current.size===2){
        const [a,b]=fingers.current.values(),m=middle(a,b)
        const v=zoomAt(g.origin,g.start,g.origin.scale*distance(a,b)/g.pinch.distance)
        place({...v,x:v.x+m.x-g.start.x,y:v.y+m.y-g.start.y})
      }
      return
    }
    if(g.pointer!==e.pointerId||(!g.moved&&distance(p,g.start)<3))return
    g.moved=true
    const delta=diff(p,g.start)
    if(!g.keys){place({...g.origin,x:g.origin.x+delta.x,y:g.origin.y+delta.y});return}
    const dx=delta.x/g.origin.scale,dy=delta.y/g.origin.scale
    if(g.resize){
      const c=g.resize
      const factor=clamp(1+(dx*c.w+dy*c.h)/(c.w*c.w+c.h*c.h),60/Math.max(c.w,c.h),4000/Math.max(c.w,c.h))
      setPreview(cards.map(o=>c.id===o.id?{...o,w:o.w*factor,h:o.h*factor}:o))
    }else setPreview(moveCards(cards,g.keys,{x:dx,y:dy}))
  }
  function finish(e:PointerEvent<HTMLDivElement>,cancel=false){
    if(!fingers.current.delete(e.pointerId))return
    const g=gesture.current
    if(!g||(!g.pinch&&g.pointer!==e.pointerId))return
    if(!cancel&&!g.pinch){
      if(preview&&g.keys){place(g.origin);update(preview)}
      else if(!g.moved&&g.sole)select([g.sole])
      else if(!g.moved&&!g.keys&&!space&&!hand)select([])
    }
    gesture.current=undefined
    grab(false)
    setPreview(undefined)
  }
  return <section className="wb-viewport">
    <div className="wb-stage" data-hand={space||hand} data-grab={grabbed} data-drop={dropping} ref={stage} tabIndex={0}
      onPointerDown={start} onPointerMove={drag} onPointerUp={e=>finish(e)} onPointerCancel={e=>finish(e,true)}
      onLostPointerCapture={e=>finish(e,true)}
      onDragOver={e=>{e.preventDefault();if(!readonly&&e.dataTransfer.types.includes('Files'))drop(true)}}
      onDragLeave={e=>{if(!(e.relatedTarget instanceof Node)||!e.currentTarget.contains(e.relatedTarget))drop(false)}}
      onDrop={e=>{
        e.preventDefault();drop(false)
        if(readonly||!e.dataTransfer.files.length)return
        const r=e.currentTarget.getBoundingClientRect()
        place(view)
        importFiles([...e.dataTransfer.files],toCanvas(view,{x:e.clientX-r.left,y:e.clientY-r.top}))
      }}
      style={{backgroundPosition:view.x+'px '+view.y+'px'}} role="region" aria-label="自由画布">
      {visible.map((c,i)=>{
        const picked=selection.includes(c.id)
        const info=describe(doc,c.source)
        const cw=c.w*scale,ch=c.h*scale
        const x=view.x+c.x*scale,y=view.y+c.y*scale
        return <div key={c.id} data-card={c.id} data-type={c.source.kind} className="wb-node" role="button" tabIndex={0}
          aria-pressed={picked} aria-label={info.title+' · '+info.spec}
          style={{width:cw,height:ch,transform:'translate('+x+'px,'+y+'px)',zIndex:preview&&picked?cards.length+1:i+1}}
          onKeyDown={e=>{
            if(e.key==='Enter'){e.preventDefault();open(c)}
            if(e.key===' '){e.preventDefault();select(e.shiftKey?[...new Set([...selection,c.id])]:[c.id])}
          }}
          onDoubleClick={()=>{if(!hand&&!multi)open(c)}}>
          {cw>64&&scale>.24&&<div className="wb-tag" title={info.title+' · '+info.spec}>
            {(multi||picked)&&<i data-check={picked}>{picked&&<Check size={11}/>}</i>}
            <b>{info.title}</b>{cw>166&&<span>{info.spec}</span>}
          </div>}
          <SheetArt card={c} changes={changes}/>
          {picked&&!readonly&&!hand&&!multi&&selection.length===1&&<span className="wb-handle" title="拖动缩放预览，不改成品尺寸"/>}
        </div>
      })}
    </div>
    {dropping&&<div className="wb-drop">松开放入本机工作区</div>}
    {!cards.length&&<div className="wb-empty">
      <Files size={36}/><h2>从一张图开始</h2>
      <p>{readonly?'项目暂无物料。':'把图片拖到这里，或先建一张空白画板。'}</p>
      {!readonly&&<div><button className="md-primary" onClick={assets}><ImagePlus size={15}/>放入素材</button><button onClick={add}>自定义画板</button></div>}
    </div>}
    <div className="wb-zoom">
      <button aria-label="缩小工作区" disabled={scale<=.005} onClick={()=>zoom(1/1.25)}><Minus size={16}/></button>
      <button aria-label="工作区原始比例" title="恢复 100%" onClick={()=>zoom(1/scale)}>{Math.round(scale*100)}%</button>
      <button aria-label="放大工作区" disabled={scale>=8} onClick={()=>zoom(1.25)}><Plus size={16}/></button>
      <span/>
      <button aria-label="聚焦所选" title="聚焦所选" disabled={!selected.length} onClick={()=>fit(selected)}><ScanSearch size={16}/></button>
      <button aria-label="查看全部" title="查看全部" onClick={()=>fit()}><Scan size={16}/></button>
    </div>
  </section>
}
