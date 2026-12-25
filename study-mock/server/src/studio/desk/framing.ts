import { itemSize, type Design, type DeskItem } from './items.ts'

export type Frame = {width:number;height:number;x:number;y:number;w:number;h:number}
export type Fit = 'safe'|'cover'|'inset'
export function supportsFit(id:string){return ['handbook','banner','badge'].includes(id)}

export function frameFor(item:DeskItem,design:Design) {
  if(!design.fit || design.fit==='cover') return
  return originalFrame(item,design)
}

export function originalFrame(item:DeskItem,design:Design) {
  const ref=design.background
  if(!ref) return
  return item.versions.find(v=>v.frame && v.design.background?.id===ref.id &&
    v.design.background.ownerId===ref.ownerId && v.design.background.version===ref.version)?.frame
}

// 单位为成品毫米。两侧插画各取原图的一半，按比例放入各自的位置，中间留给标题。
export function placement(item:DeskItem,fit:Design['fit'],f:Frame) {
  const size=itemSize(item)
  const mm=size.unit==='cm'?10:1
  const width=size.w*mm,height=size.h*mm
  const split=item.materialId==='banner' && (fit==='inset' || (fit==='safe' && f.w/f.h<width/height*.96))
  const inset=fit==='inset'
  const scale=split
    ? Math.min(width*(inset ? .14 : .48)/f.w,height*(inset ? .28 : .88)/f.h)
    : Math.max(width/f.w,height/f.h)
  return {split, w:f.w*scale/width, h:f.h*scale/height, ppi:25.4/scale}
}
