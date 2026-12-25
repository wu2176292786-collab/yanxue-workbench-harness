import type {DeskDoc} from '../api.ts'
import {current,designAvailable,findAsset,items,itemSize,type AssetRef,type Design} from '../items.ts'
import {arrange,bounds,displaySize,sizeError,sizeText,type Fit,type Point,type Rect,type Size} from './geometry.ts'

// 只引用已获授权的素材和稿件。不复制服务器地址、稿件内容、审稿或印刷状态。
export type Source=
  | {kind:'item';id:string;version?:number}
  | {kind:'asset';ref:AssetRef}
  | {kind:'candidate';task:string}
  | {kind:'photo';file:File;width:number;height:number}
  | {kind:'text';value:string;color:string}
  | Frame
export type Frame={kind:'frame';name:string;size:Size;paper:string;fit:Fit;offset:Point;layers:Card[]}
export type Card=Rect & {id:string;source:Source}
export type Board={cards:Card[];hidden:string[]}
export type Changes=Record<string,{design:Design}>
export const elementId=(id:string)=>'project-'+id
export const unique=()=>crypto.randomUUID()
export function makeCard(source:Source,ratio:number):Card {
  return {id:unique(),x:0,y:0,...displaySize(ratio),source}
}

export function projectCards(doc:DeskDoc) {
  return items(doc).map(item=>{
    const s=itemSize(item)
    const source:Source={kind:'item',id:item.id}
    return {id:elementId(item.id),x:0,y:0,...displaySize(s.w/s.h),source}
  })
}
export function material(doc:DeskDoc,s:Extract<Source,{kind:'item'}>,changes:Changes={}) {
  const item=items(doc).find(i=>i.id===s.id)
  if(!item||current(item).blocked)return
  const v=s.version===undefined?current(item):item.versions.find(v=>v.version===s.version)
  if(!v||v.blocked)return
  const design=(s.version===undefined?changes[item.id]?.design:undefined)??v.design
  if(designAvailable(doc,design))return {item,design,version:v.version}
}
// 画布只存任务引用。每次显示从当前项目的已核账结果中解析，换项目或失去授权即不可见。
export function candidate(doc:DeskDoc,id:string){
  const task=doc.paid?.history.find(t=>t.id===id&&t.mode!=='text'&&t.status==='ready'&&t.result)
  if(!task||!items(doc).some(i=>i.id===task.item&&i.versions.some(v=>v.version===task.version&&!v.blocked)))return
  const [w,h]=task.size.split('x').map(Number)
  if(!w||!h||w<0||h<0||!Number.isFinite(w/h))return
  const size:Size={w,h,unit:'px'}
  return {task,size,url:'/study/api/projects/'+encodeURIComponent(doc.projectId)+'/studio/desk/results/'+encodeURIComponent(task.result!)}
}
export function candidateCards(doc:DeskDoc){
  return (doc.paid?.history??[]).flatMap(t=>{
    const data=candidate(doc,t.id)
    return data?[{...makeCard({kind:'candidate',task:t.id},data.size.w/data.size.h),id:'result-'+t.id}]:[]
  })
}
export function describe(doc:DeskDoc,source:Source){
  switch(source.kind){
    case 'item':{
      const data=material(doc,source)
      if(!data)return {title:'原稿不可用',spec:'请核对权限和素材'}
      const size=itemSize(data.item)
      const pic=data.design.pictureText
      const label=pic?.kind==='all'?'整张含字 · ':pic?.kind==='heading'?'正文可改 · ':''
      return {title:pic?.words.title||data.item.name,spec:label+sizeText(size),size,version:data.version}
    }
    case 'candidate':{
      const data=candidate(doc,source.task)
      if(!data)return {title:'候选图不可用',spec:'请核对任务和原稿'}
      const {task,size}=data
      return {title:task.pictureText?.words.title??(task.mode==='edit'?'改图':'生成底图'),
        spec:(task.mode==='edit'?'改图':'生图')+' · '+sizeText(size),size}
    }
    case 'asset':{
      const asset=findAsset(doc,source.ref)
      if(!asset)return {title:'项目素材不可用',spec:'请重新选图'}
      const size:Size={w:asset.width,h:asset.height,unit:'px'}
      return {title:asset.filename,spec:sizeText(size),size}
    }
    case 'photo':{
      const size:Size={w:source.width,h:source.height,unit:'px'}
      return {title:source.file.name,spec:sizeText(size),size}
    }
    case 'text':return {title:source.value,spec:'文字'}
    case 'frame':return {title:source.name,spec:sizeText(source.size),size:source.size}
  }
}
export function available(doc:DeskDoc,source:Source):boolean {
  switch(source.kind){
    case 'item':return !!material(doc,source)
    case 'candidate':return !!candidate(doc,source.task)
    case 'asset':return !!findAsset(doc,source.ref)
    case 'frame':return source.layers.every(c=>available(doc,c.source))
    default:return true
  }
}
export function addCards(board:Board,add:Card[],near=board.cards):Board {
  if(!add.length)return board
  const b=bounds(near)
  const shift=arrange(add)
  const group=bounds(shift)
  let x=near.length?b.x+b.w+56:0
  const y=near.length?b.y:0
  if(near!==board.cards&&board.cards.some(c=>c.x<x+group.w&&c.x+c.w>x&&c.y<y+group.h&&c.y+c.h>y)){
    const all=bounds(board.cards)
    x=all.x+all.w+56
  }
  const cards=shift.map(c=>({...c,x:c.x+x-group.x,y:c.y+y-group.y}))
  return {...board,cards:[...board.cards,...cards]}
}
export function removeCards(board:Board,keys:Set<string>) {
  const hidden=board.cards.filter(c=>keys.has(c.id)&&c.id.startsWith('project-')).map(c=>c.id)
  return {cards:board.cards.filter(c=>!keys.has(c.id)),hidden:[...board.hidden,...hidden]}
}
// 重入时只补新物料。撤销和恢复旧排布也必须尊重本次权限。
export function reconcile(doc:DeskDoc,board?:Board):Board {
  const all=projectCards(doc)
  if(!board)return {cards:arrange(all),hidden:[]}
  const ids=new Set(all.map(c=>c.id))
  const hidden=board.hidden.filter(id=>ids.has(id))
  const cards=board.cards.filter(c=>!c.id.startsWith('project-')||ids.has(c.id))
  const known=new Set([...hidden,...cards.map(c=>c.id)])
  const fresh=all.filter(c=>!known.has(c.id))
  return hidden.length===board.hidden.length&&cards.length===board.cards.length&&!fresh.length?
    board:addCards({cards,hidden},fresh)
}
export function moveCards(cards:Card[],keys:Set<string>,delta:Point) {
  return cards.map(c=>keys.has(c.id)?{...c,x:c.x+delta.x,y:c.y+delta.y}:c)
}
export function moveToLayer(cards:Card[],keys:Set<string>,front:boolean){
  const group=cards.filter(c=>keys.has(c.id))
  const rest=cards.filter(c=>!keys.has(c.id))
  return front?[...rest,...group]:[...group,...rest]
}
export function frameLayers(doc:DeskDoc,cards:Card[],changes:Changes):Card[]{
  return cards.map(c=>{
    const s=c.source
    if(s.kind!=='item'||s.version!==undefined||changes[s.id])return c
    const version=material(doc,s)?.version
    return {...c,source:{...s,version}}
  })
}

const color=/^#[a-f0-9]{6}$/i
export const fileTypes=['image/jpeg','image/png','image/webp']
const maxFile=16*1024*1024
export function checkFile(file:File){
  if(!fileTypes.includes(file.type))return '请选择 PNG、JPEG 或 WebP 图片。'
  if(!file.size||file.size>maxFile)return '每张图片应小于或等于 16 MB，且不能为空。'
  return ''
}
// 工作区与物料清单的容量和单位独立。校验从浏览器恢复的内容，避免损坏数据导致白屏。
export function boardError(board:Board) {
  let total=0
  const images=new Set<File>()
  function check(card:Card,depth:number):string {
    if(++total>480||depth>6)return '组合层级或素材过多，请减少选择的内容。'
    if(typeof card.id!=='string'||![card.x,card.y,card.w,card.h].every(v=>Number.isFinite(v)&&Math.abs(v)<1e8)
      ||card.w<=0||card.h<=0)return '画板位置无效，请重新排列。'
    const s=card.source
    switch(s.kind){
      case 'item':if(typeof s.id==='string'&&(s.version===undefined||Number.isInteger(s.version)))return '';break
      case 'candidate':if(typeof s.task==='string'&&/^[a-f0-9-]{36}$/.test(s.task))return '';break
      case 'asset':if([s.ref.id,s.ref.ownerId,s.ref.version].every(v=>typeof v==='string'))return '';break
      case 'photo':if(s.file instanceof File&&[s.width,s.height].every(v=>Number.isInteger(v)&&v>0)){images.add(s.file);return checkFile(s.file)}break
      case 'text':if(typeof s.value==='string'&&s.value.length<=180&&color.test(s.color))return '';break
      case 'frame':{
        if(typeof s.name!=='string'||s.name.length>80||sizeError(s.size)||!color.test(s.paper)||!['contain','cover'].includes(s.fit)||
          ![s.offset.x,s.offset.y].every(v=>Number.isFinite(v)&&v>=0&&v<=1)||!Array.isArray(s.layers))break
        for(const layer of s.layers){
          const error=check(layer,depth+1)
          if(error)return error
        }
        return ''
      }
    }
    return '工作区里有无法读取的内容。'
  }
  if(!Array.isArray(board.cards)||!Array.isArray(board.hidden)||!board.hidden.every(id=>typeof id==='string')
    ||new Set(board.cards.map(c=>c.id)).size!==board.cards.length)return '工作区记录有误。'
  for(const card of board.cards){
    const error=check(card,0)
    if(error)return error
  }
  if([...images].reduce((sum,file)=>sum+file.size,0)>64*1024*1024)return '本机工作区图片合计最多 64 MB，请先移出部分图片。'
  return ''
}
