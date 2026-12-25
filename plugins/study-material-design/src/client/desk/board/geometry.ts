import {MATERIAL_BY_ID} from '../../studio/materials.ts'
import {formatNames,sizeOptions} from '../formats.ts'

export type Point={x:number;y:number}
export type Rect=Point & {w:number;h:number}
export type Unit='cm'|'mm'|'m'|'px'
export type Size={w:number;h:number;unit:Unit}
export type Camera=Point & {scale:number}
export type Fit='contain'|'cover'
export const clamp=(n:number,min:number,max:number)=>Math.max(min,Math.min(max,n))
export const round=(v:number)=>Number(v.toFixed(6))
const mm={m:1000,cm:10,mm:1}
export const sizeText=({w,h,unit}:Size)=>w+' × '+h+' '+unit

export function sizeError({w,h,unit}:Size) {
  if(![w,h].every(n=>Number.isFinite(n)&&n>0))return '请填写大于 0 的宽度和高度。'
  if(unit==='px'){
    if(![w,h].every(n=>Number.isInteger(n)&&n<=100000))return '像素尺寸请填写 1 到 100000 之间的整数。'
  }else if(!Object.hasOwn(mm,unit)||![w,h].every(n=>n*mm[unit]>=1&&n*mm[unit]<=100000)){
    return '请把每边设在 1 毫米到 100 米之间。'
  }
  if(Math.max(w/h,h/w)>60)return '画板长边请控制在短边的 60 倍以内。'
  return ''
}

// 物理单位切换保持实际尺寸。像素和长度之间不存在默认印刷精度。
export function switchUnit(size:Size,unit:Unit):Size {
  const from=size.unit
  if(from==='px'||unit==='px')return {...size,unit}
  return {w:round(size.w*mm[from]/mm[unit]),h:round(size.h*mm[from]/mm[unit]),unit}
}
export function sameSize(a:Size,b:Size){
  if((a.unit==='px')!==(b.unit==='px'))return false
  const s=switchUnit(a,b.unit)
  return s.w===b.w&&s.h===b.h
}
export function presets(longBanner=false) {
  return Object.entries(formatNames).flatMap(([id,name])=>sizeOptions(id,longBanner).map(({index,label})=>{
    const {w,h,unit}=MATERIAL_BY_ID.get(id)!.sizes[index]!
    return {id,name,index,label,size:{w,h,unit}}
  }))
}
export function ratioText({w,h}:Size) {
  if(![w,h].every(n=>Number.isFinite(n)&&n>0))return '—'
  let a=Math.round(w*1000000),b=Math.round(h*1000000)
  while(b)[a,b]=[b,a%b]
  const x=Math.round(w*1000000)/a,y=Math.round(h*1000000)/a
  return Math.max(x,y)<=100?x+' : '+y:w>=h?round(w/h).toFixed(2)+' : 1':'1 : '+round(h/w).toFixed(2)
}
export function bounds(rects:Rect[]):Rect {
  if(!rects.length)return {x:0,y:0,w:1,h:1}
  const x=Math.min(...rects.map(r=>r.x)),y=Math.min(...rects.map(r=>r.y))
  return {x,y,w:Math.max(...rects.map(r=>r.x+r.w))-x,h:Math.max(...rects.map(r=>r.y+r.h))-y}
}
export function displaySize(ratio:number) {
  const w=ratio>=3?900:ratio>=1?450:Math.max(138,ratio*360)
  const h=Math.min(490,w/ratio)
  return {w:h*ratio,h}
}

// 按物料自身比例排布。宽条幅独占一排，标签留在画面以外。
export function arrange<T extends Rect>(cards:T[],portrait=false):T[] {
  const out=new Map<T,Point>()
  let y=0
  const regular=cards.filter(c=>c.w/c.h<3)
  const columns=portrait?2:regular.length<=3?regular.length:Math.ceil(Math.sqrt(regular.length*1.2))
  const rows:T[][]=[]
  for(let n=0;n<regular.length;n+=columns)rows.push(regular.slice(n,n+columns))
  const bannerWidth=portrait&&regular.length?Math.max(510,...rows.map(row=>row.reduce((v,r)=>v+r.w,0)+56*(row.length-1))):Infinity
  const clean=cards.map(c=>c.w/c.h>=3&&c.w>bannerWidth?{...c,w:bannerWidth,h:bannerWidth*c.h/c.w}:c)
  for(const wide of clean.filter(c=>c.w/c.h>=3))rows.push([wide])
  for(const row of rows){
    const span=row.reduce((total,card)=>total+card.w,0)+Math.max(0,row.length-1)*56
    let x=-span/2
    for(const card of row){out.set(card,{x,y});x+=card.w+56}
    y+=Math.max(...row.map(c=>c.h))+88
  }
  return clean.map(card=>({...card,...out.get(card)!}))
}

export function fitView(cards:Rect[],w:number,h:number):Camera {
  if(!cards.length||w<=0||h<=0)return {x:w/2,y:h/2,scale:1}
  const r=bounds(cards)
  const pad=Math.min(w*.06,52),top=w<540?32:44,bottom=w<540?18:28
  const scale=clamp(Math.min((w-2*pad)/r.w,(h-top-bottom)/r.h),.005,2.5)
  return {x:w/2-(r.x+r.w/2)*scale,y:(h+top-bottom)/2-(r.y+r.h/2)*scale,scale}
}
export function toCanvas(view:Camera,p:Point) {
  return {x:(p.x-view.x)/view.scale,y:(p.y-view.y)/view.scale}
}
export function zoomAt(view:Camera,p:Point,next:number):Camera {
  const at=toCanvas(view,p)
  const scale=clamp(next,.005,8)
  return {x:p.x-at.x*scale,y:p.y-at.y*scale,scale}
}
export function position(source:Rect,target:Pick<Rect,'w'|'h'>,mode:Fit,offset:Point) {
  const sx=target.w/source.w,sy=target.h/source.h
  const scale=mode==='contain'?Math.min(sx,sy):Math.max(sx,sy)
  const dx=target.w-source.w*scale,dy=target.h-source.h*scale
  return {x:dx*offset.x-source.x*scale,y:dy*offset.y-source.y*scale,scale,dx,dy}
}
