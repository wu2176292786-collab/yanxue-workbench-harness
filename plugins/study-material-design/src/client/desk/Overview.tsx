import { useLayoutEffect, useRef, type RefObject } from 'react'
import { Grid2X2, PanelsTopLeft, Scan } from 'lucide-react'
import { useDesk } from './context.tsx'
import { dimensions, itemLabel, itemSize, type DeskItem } from './items.ts'
import type { Draft } from './useDraft.ts'
import { DesignPreview } from './DesignPreview.tsx'
import { VisualArt } from './VisualArt.tsx'
import type { Direction } from './visual.ts'

export type Position = {x:number;y:number}
interface Props {
  rows:DeskItem[]
  active:DeskItem
  changes:Draft['changes']
  direction?:Direction
  disabled:boolean
  select(id:string):void
  choose(item:DeskItem):void
  toggle():void
  position:RefObject<Position>
  zoom:number
  reset():void
  showVisual():void
}

export function Overview({rows,active,changes,direction,disabled,select,choose,toggle,position,zoom,reset,showVisual}:Props) {
  const {doc}=useDesk()
  const board=useRef<HTMLElement>(null)
  const primary=doc.state.layout!=='grid'
  const tall=rows.filter(i=>i.materialId!=='banner')
  const banners=rows.filter(i=>i.materialId==='banner')
  const count=tall.length+Number(!primary && !!direction)
  const columns=Math.min(primary?4:3, Math.max(1,count))
  const fit=()=>{
    reset()
    board.current?.scrollTo(0,0)
  }
  // 视图往返按实际滚动位置恢复，选中其他物料时不改变画布排布。
  useLayoutEffect(()=>{
    const node=board.current!
    node.scrollTo(position.current.x,position.current.y)
    return ()=>{position.current={x:node.scrollLeft,y:node.scrollTop}}
  },[position])
  const card=(item:DeskItem)=>{
    const {w,h}=itemSize(item)
    const label=itemLabel(item)+' · '+dimensions(item)+' · '+item.quantity+' 份'
    return <button key={item.id} disabled={disabled} type="button" data-format={item.materialId}
      title={label+' · 双击进入单件编辑'} aria-label={label} aria-pressed={item===active}
      onClick={e=>e.detail===0?choose(item):select(item.id)} onDoubleClick={()=>choose(item)}>
      <span>{itemLabel(item)}</span>
      <span className="md-figure">
        <span style={{width:'min(100%, '+100*w/h+'cqh)'}}>
          <DesignPreview item={item} design={changes[item.id]?.design}/>
        </span>
      </span>
    </button>
  }
  return <div className="md-board">
    <div className="md-board-tools">
      <small>点选物料，双击编辑</small>
      <button type="button" disabled={disabled || !doc.access.canWrite} onClick={toggle}>
        {primary?<Grid2X2 size={15}/>:<PanelsTopLeft size={15}/>}{primary?'切换网格':'切换主次'}</button>
      <button type="button" onClick={fit}><Scan size={15}/>适合画布</button>
    </div>
    <section ref={board} className="md-canvas" aria-label="设计画布">
      <div className="md-sheet" style={{width:zoom+'%',height:zoom+'%'}}>
        <div className="md-art-grid" data-primary={primary} style={{
          gridTemplateColumns:'repeat('+columns+',minmax(0,1fr))',
          gridTemplateRows:[
            primary && direction && 'min(35cqw,39cqh)',
            count && 'repeat('+Math.ceil(count/columns)+',minmax(90px,1fr))',
            banners.length && 'repeat('+banners.length+',calc(min(8.75cqw,11cqh) + 24px))'
          ].filter(Boolean).join(' ')
        }}>
          {direction && <button type="button" className="md-hero" aria-label={'项目主视觉 · '+direction.name} onClick={showVisual}>
            <span>项目主视觉　<small>{direction.name}</small></span>
            <span className="md-figure"><span style={{width:'min(100%, '+(direction.scene ? 64000/(primary?220:360) : 36000/216)+'cqh)'}}><VisualArt direction={direction} wide={primary}/></span></span>
          </button>}
          {tall.map(card)}
          {banners.map(card)}
        </div>
        {!rows.length && <p>当前筛选没有物料，请切换筛选范围</p>}
      </div>
    </section>
  </div>
}
