import {glyphsFor} from './glyphs.ts'
import {createHash} from 'node:crypto'
import {requireVisual,visualCommands,visuals,type VisualVersion} from './visual.ts'
import {illustrationOf} from './scenes.ts'
import {unresolvedFacts} from './factBindings.ts'
import {palettes} from './palette.ts'
import {HttpError} from '../../errors.ts'
import {current, designTextLimit, readDesign, itemCommands, items, appendVersion, type DeskItem, type Design} from './items.ts'
import {withCoast, type Coast} from './coast.ts'
import {layout,changeStyle} from './layout.ts'
import {conflict} from './store.ts'
import type {DeskContext} from './types.ts'

// 只排版当前项目已有的内容。没有核准的学生数不自动乘份数。
function initial(item:DeskItem,ctx:DeskContext,theme:Coast|'neutral'|VisualVersion,position:number) {
  const original=current(item).design
  const {name:field,school,activityDate}=ctx.brief.fields
  const name=field.confirmed ? field.value.trim() : ''
  if (!original.title) item.nameInTitle=true
  const title=original.title || name
  const activity=[school.confirmed && school.value,original.title && name].filter(Boolean).join(' · ')
  const date=activityDate.confirmed ? activityDate.value : ''
  for (const [label,text] of [['主标题',title],['活动行',activity],['日期',date]] as const) {
    if (text.length>designTextLimit) throw new HttpError(400,'text_too_long',
      '第 '+position+' 件「'+item.name+'」'+label+'超过 '+designTextLimit+' 字，请缩短活动资料中的对应文字后重新预览。')
  }
  const design={...original,title,activity,date}
  const visual=typeof theme==='object' ? theme : null
  let next:Design=typeof theme==='number' ? withCoast(design,theme) :
    {...design,template:visual?.template ?? 'ridge',palette:visual?.palette ?? palettes.ridge,logo:visual?.logo ?? null}
  if (visual) {
    const {sceneless,...rest}=next
    next={...rest,illustration:illustrationOf(visual.sceneType)}
  }
  const banner=item.materialId==='banner', poster=item.materialId==='poster', certificate=item.materialId==='certificate'
  const {width,height}=layout(item,next)
  if (visual) {
    item.visualVersion=visual.version
    if (visual.logo) next=changeStyle(next,'logo',banner
      ? {x:7,y:34,size:290,align:'left'} : {x:93,y:6,size:72,align:'right'},item)
  }
  const orbit=poster && next.template==='orbit'
  const folio=poster && next.template==='folio'
  // 分区以画幅百分比计算，标题允许折行，过长的来源原样保留并交由用户核对。
  for (const [key,y,limit,ratio] of [
    ['activity',banner?9:certificate?64:orbit?51:folio?74:6,banner?105:poster?34:31,banner?18:poster?6:7],
    ['title',banner?33:certificate?43:orbit?59:poster?13:14,banner?200:poster?137:80,banner?32:poster?18:13],
    ['date',banner?74:certificate?71:orbit?84:folio?85:poster?36:31,banner?98:poster?36:32,banner?17:poster?6:7]
  ] as const) {
    if(!next[key])continue
    if (item.fixedFonts) next=changeStyle(next,key,{font:visual?.font ?? 'sans'},item)
    const room=next.logo && !banner && key==='activity' && y===6 ? .58 : banner ? .74 : .84
    for(let size=limit;size>=12;size--) {
      next=changeStyle(next,key,{y,size},item)
      const box=layout(item,next).boxes.find(b=>b.layer===key)!
      if(!box.overflow && box.width<=width*room && box.height<=height*ratio/100)break
    }
  }
  return readDesign(ctx,next)
}

const isCard=(theme:unknown)=>theme==='ridge' || theme==='orbit' || theme==='folio'
export const batchLimit=6

function prepare(ctx:DeskContext,{rows,theme,visualVersion,directionsFingerprint,briefVersion,expectedActorId}:Record<string,unknown>,legacy=false) {
  if(!ctx.access.canWrite || expectedActorId!==ctx.access.actorId)
    throw new HttpError(403,'actor_changed','请核对登录账号和项目权限')
  if(briefVersion!==ctx.brief.version)throw new HttpError(409,'brief_changed','请刷新并核对最新项目信息')
  if(!Array.isArray(rows) || !rows.length || rows.length>batchLimit || (!isCard(theme) && theme!=='visual' && theme!=='neutral' && theme!==0 && theme!==1 && theme!==2))
    throw new HttpError(400,'invalid_set','一次可添加一至六件物料')
  // 同一次修订写入。任一行失败时，路由丢弃本次快照，不留部分稿件。
  // 尚无主视觉时可直接采用一张方向卡。确认记录写进同一份快照，随本批保存或丢弃。
  if (isCard(theme)) visualCommands.confirmVisual!(ctx,{template:theme,briefVersion,previousVersion:0,
    reference:null,logo:null,directionsFingerprint:directionsFingerprint ?? ''})
  const style=isCard(theme) ? visuals(ctx.state).at(-1)! : theme==='visual' ? requireVisual(ctx,visualVersion) : theme as Coast|'neutral'
  const created:DeskItem[]=[]
  for(const row of rows){
    if(!row || typeof row!=='object' || Array.isArray(row) || typeof row.materialId!=='string')
      throw new HttpError(400,'invalid_item','请核对物料类型')
    const source=ctx.sheetRows.find(r=>r.id===row.rowId)
    if (source?.proposed) throw new HttpError(409,'row_unconfirmed','请先在图像工作台核对助手提议')
    if (source && (source.customSize || source.sizeIndex===undefined ||
        (row.sizeIndex!==undefined && row.sizeIndex!==source.sizeIndex)))
      throw new HttpError(409,'size_changed','请核对原清单规格，自定义尺寸需另行制作')
    itemCommands.createItem!(ctx,{...row,sizeIndex:source?.sizeIndex ?? row.sizeIndex})
    const item=items(ctx.state).at(-1)!
    if (!legacy) item.fixedFonts=true
    if (!legacy && (row.quantityPending===true || (!source && row.quantity===undefined && !item.perStudent))) {
      item.quantityPending=true
      item.quantity=0
      current(item).quantity=0
    }
    appendVersion(ctx,item,initial(item,ctx,style,created.length+1))
    created.push(item)
  }
  return created
}

type Receipt = {requestId:string, actorId:string, itemIds:string[], createdAt:number, fingerprint:string}
const receipts = (state:DeskContext['state']) => (state.setReceipts ?? []) as Receipt[]

// 只在发送响应时筛选。不能因某成员读取或修改了项目而丢掉其他人的回执。
export function redactReceipts(state:DeskContext['state'],actorId:string) {
  if (state.setReceipts) state.setReceipts=receipts(state).filter(r=>r.actorId===actorId)
    .map(({requestId,actorId,itemIds,createdAt})=>({requestId,actorId,itemIds,createdAt}))
}

const digest = (value:unknown) => createHash('sha256').update(JSON.stringify(value)).digest('hex')
// 只取业务字段，客户端对象键的顺序不影响原批次比对。
function selection(input:Record<string,unknown>) {
  const {projectId,expectedActorId,briefVersion,theme,visualVersion,directionsFingerprint,rows}=input
  return [projectId,expectedActorId,briefVersion,theme,visualVersion,Array.isArray(rows) && rows.map(r=>
    [r?.rowId,r?.materialId,r?.sizeIndex,r?.purpose,r?.quantity,r?.quantityPending]),...(isCard(theme) ? [directionsFingerprint] : [])]
}

function draftSet(ctx:DeskContext,input:Record<string,unknown>,revision:number) {
  if (input.projectId!==ctx.project.projectId) throw new HttpError(409,'project_changed','请核对当前项目')
  // 新建件只会追加，不修改原件。试排与保存都在独立列表里完成全批校验。
  const state:DeskContext['state']={...ctx.state,items:[...items(ctx.state)],visuals:[...visuals(ctx.state)]}
  const created=prepare({...ctx,state},input)
  const glyphs=glyphsFor(created.map(item=>({item,design:current(item).design})))
  const previewId=digest([revision,selection(input),glyphs,created.map(i=>[
    i.quantity,i.sizeIndex,current(i).design,ctx.sheetRows.find(r=>r.id===i.rowId)?.rev,
  ])])
  return {items:created,previewId,visuals:state.visuals}
}

export function previewSet(ctx:DeskContext,input:Record<string,unknown>,revision:number) {
  const {items,previewId}=draftSet(ctx,input,revision)
  return {items,previewId}
}

// 路由在同一事务内读当前快照、查原回执并写入。返回 false 表示已保存，不推进修订号。
export function createSet(ctx:DeskContext,input:Record<string,unknown>,revision:number,expected:unknown) {
  const {requestId,previewId,projectId,expectedActorId}=input
  const {actorId,canWrite}=ctx.access
  if (!canWrite || expectedActorId!==actorId) throw new HttpError(403,'actor_changed','请核对登录账号和项目权限')
  if (typeof input.theme==='number' && requestId===undefined && previewId===undefined && projectId===undefined) {
    if (expected!==revision) conflict()
    ctx.state.recentId=prepare(ctx,input,true)[0]!.id
    return true
  }
  if (typeof requestId!=='string' || !/^[a-zA-Z0-9_-]{1,128}$/.test(requestId) || typeof previewId!=='string')
    throw new HttpError(400,'invalid_set','请重新预览并核对本次新增范围')
  const fingerprint=digest([expected,selection(input),previewId])
  const previous=receipts(ctx.state).find(r=>r.requestId===requestId && r.actorId===actorId)
  if (previous) {
    if (previous.fingerprint!==fingerprint) throw new HttpError(409,'set_conflict','保存批次与原请求不一致，请核对原回执')
    return false
  }
  if (expected!==revision) conflict()
  const result=draftSet(ctx,input,revision)
  if (result.previewId!==previewId) throw new HttpError(409,'preview_changed','清单或排版已变化，请重新预览')
  if (result.items.some(i=>i.quantityPending || unresolvedFacts(ctx.brief,i).length))
    throw new HttpError(409,'facts_unconfirmed','请确认活动资料中的待核对资料并补齐印量，再重新预览')
  const itemIds=result.items.map(i=>i.id)
  ctx.state.items=[...items(ctx.state),...result.items]
  if (isCard(input.theme)) ctx.state.visuals=result.visuals
  ctx.state.recentId=itemIds[0]
  ctx.state.setReceipts=[...receipts(ctx.state),{requestId,actorId,itemIds,createdAt:ctx.now,fingerprint}]
  return true
}
