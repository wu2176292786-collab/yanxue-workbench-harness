import {useLayoutEffect,useRef,useState, type PointerEvent} from 'react'
import {Minus,Plus,Undo2,Redo2,PanelLeft,PanelRight,Scan} from 'lucide-react'
import {DesignPreview} from './DesignPreview.tsx'
import {dimensions,itemLabel,type DeskItem,type Design,type ElementLayer} from './items.ts'
import {changeStyle,layerNames,layout,styleOf} from './layout.ts'
import type {Editor} from './useDesignEditor.ts'

export function Zoom({name,zoom,setZoom}:{name:string;zoom:number;setZoom(n:number):void}) {
  return <div className="md-line">
    <button type="button" aria-label={'缩小'+name} disabled={zoom<=40} onClick={()=>setZoom(zoom-20)}><Minus size={14}/></button>
    {name==='总览' && <input type="range" aria-label="总览缩放" min={40} max={220} step={20}
      value={zoom} onChange={e=>setZoom(e.target.valueAsNumber)}/>}
    <button type="button" aria-label={'重置'+name+'缩放'} onClick={()=>setZoom(100)}>{zoom}%</button>
    <button type="button" aria-label={'放大'+name} disabled={zoom>=220} onClick={()=>setZoom(zoom+20)}><Plus size={14}/></button>
  </div>
}

type Drag = {layer:ElementLayer; from:Design; startX:number; startY:number; rect:DOMRect; preview:Design}
const clamp = (n:number)=>Math.max(0,Math.min(100,Math.round(n*10)/10))
function move(item:DeskItem,design:Design,layer:ElementLayer,dx:number,dy:number){
  const style = styleOf(design,layer,item)
  return changeStyle(design,layer,{x:clamp(style.x+dx),y:clamp(style.y+dy)},item)
}

export function Artboard({item,design,editor,disabled}:{item:DeskItem;design:Design;editor:Editor;disabled:boolean}) {
  const stage=useRef<HTMLDivElement>(null)
  const {positions}=editor
  useLayoutEffect(()=>{
    const node=stage.current!
    const previous=positions.current.get(item.id)
    if (previous) node.scrollTo(previous.x,previous.y)
    return ()=>{positions.current.set(item.id,{x:node.scrollLeft,y:node.scrollTop})}
  },[positions,item.id])
  const [drag,setDrag] = useState<Drag>()
  const shown = drag?.from===design ? drag.preview : design
  const {width,height,margin,boxes} = layout(item,shown)
  const {left,setLeft,right,setRight,safe,setSafe,zoom,setZoom,undo,redo,update,select} = editor
  const outside = boxes.filter(b=>b.overflow)
  function start(e:PointerEvent<SVGRectElement>,layer:ElementLayer) {
    select(layer)
    if (disabled || e.button!==0) return
    e.preventDefault()
    const rect=e.currentTarget.ownerSVGElement!.getBoundingClientRect()
    e.currentTarget.setPointerCapture(e.pointerId)
    setDrag({layer,from:design,startX:e.clientX,startY:e.clientY,rect,preview:design})
  }
  return <div className="md-artboard">
    <div className="md-art-tools">
      <button type="button" aria-label={left?'收起左栏':'展开左栏'} title="物料与模板" onClick={()=>setLeft(!left)}><PanelLeft size={16}/></button>
      <button type="button" disabled={!undo} onClick={undo} title="撤销修改" aria-label="撤销修改"><Undo2 size={16}/></button>
      <button type="button" disabled={!redo} onClick={redo} title="重做修改" aria-label="重做修改"><Redo2 size={16}/></button>
      <button type="button" onClick={()=>setSafe(!safe)} aria-pressed={safe}><Scan size={15}/>安全线</button>
      <Zoom name="画布" zoom={zoom} setZoom={setZoom}/>
      <button type="button" aria-label={right?'收起右栏':'展开右栏'} title="属性" onClick={()=>setRight(!right)}><PanelRight size={16}/></button>
    </div>
    <small>{itemLabel(item)}　{dimensions(item)}</small>
    <div ref={stage} role="region" aria-label="单件画布" className="md-stage">
      <div style={{width:'calc(min(100%, '+(100*width/height)+'cqh) * '+zoom/100+')',flex:'none',margin:'auto'}}>
        <DesignPreview item={item} design={shown}>
          <rect width={width} height={height} fill="transparent" onClick={()=>select('background')}/>
          {(safe || drag) && <g fill="none" pointerEvents="none" stroke="#236bff" strokeWidth={1.25} strokeDasharray="5 4">
            <rect aria-label="安全线" x={margin} y={margin} width={width-2*margin} height={height-2*margin}
              stroke="#ff5278" vectorEffect="non-scaling-stroke"/>
            <line aria-label="水平中线" y1={height/2} y2={height/2} x2={width} vectorEffect="non-scaling-stroke"/>
            <line aria-label="垂直中线" x1={width/2} x2={width/2} y2={height} vectorEffect="non-scaling-stroke"/>
          </g>}
          {boxes.map(({layer,left,top,width,height})=>
            <rect key={layer} data-layer={layer} x={left-6} y={top-6} width={width+12} height={height+12}
              stroke={editor.layer===layer?'#236bff':'none'} fill="transparent" strokeWidth="4"
              style={{cursor:disabled?'pointer':'move',touchAction:'none'}}
              onPointerDown={e=>start(e,layer)}
              onDoubleClick={()=>document.getElementById('md-input-'+layer)?.focus()}
              onPointerMove={e=>{
                if (!drag || drag.layer!==layer || drag.from!==design) return
                const preview=move(item,design,layer,(e.clientX-drag.startX)*100/drag.rect.width,(e.clientY-drag.startY)*100/drag.rect.height)
                setDrag({...drag,preview})
              }}
              onPointerCancel={()=>setDrag(undefined)}
              onPointerUp={()=>{
                if (drag?.from===design) update(drag.preview)
                setDrag(undefined)
              }}/>)}
        </DesignPreview>
      </div>
    </div>
    {outside.length>0 && <span role="alert">{outside.map(b=>layerNames[b.layer]).join('、')}超出安全线，请移动或缩小。</span>}
    <small>拖动元素可移动，双击修改文字 · 本地排版免费</small>
  </div>
}
