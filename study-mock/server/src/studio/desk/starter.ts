import {HttpError} from '../../errors.ts'
import {current, itemCommands, items, appendVersion, type DeskItem} from './items.ts'
import {withCoast, type Coast} from './coast.ts'
import {layout,changeStyle} from './layout.ts'
import type {DeskCommands} from './types.ts'

// 只排版当前项目已有的内容。没有核准的学生数不自动乘份数。
function initial(item:DeskItem,name:string,theme:Coast) {
  const original=current(item).design
  const title=original.title || (name.length<=200 ? name : '')
  let next=withCoast({...original,title},theme)
  const banner=item.materialId==='banner', poster=item.materialId==='poster'
  const {width,height}=layout(item,next)
  // 分区以画幅百分比计算，标题允许折行，过长的来源原样保留并交由用户核对。
  for (const [key,y,limit,ratio] of [
    ['activity',banner?9:6,banner?105:poster?34:31,banner?18:poster?6:7],
    ['title',banner?33:poster?13:14,banner?200:poster?137:80,banner?32:poster?18:13],
    ['date',banner?74:poster?36:31,banner?98:poster?36:32,banner?17:poster?6:7]
  ] as const) {
    if(!next[key])continue
    for(let size=limit;size>=12;size--) {
      next=changeStyle(next,key,{y,size},item)
      const box=layout(item,next).boxes.find(b=>b.layer===key)!
      if(!box.overflow && box.width<=width*.84 && box.height<=height*ratio/100)break
    }
  }
  return next
}

export const createSet:DeskCommands[string]=(ctx,{rows,theme,briefVersion,expectedActorId})=>{
  if(!ctx.access.canWrite || expectedActorId!==ctx.access.actorId)
    throw new HttpError(403,'actor_changed','请核对登录账号和项目权限')
  if(briefVersion!==ctx.brief.version)throw new HttpError(409,'brief_changed','请刷新并核对最新项目信息')
  if(!Array.isArray(rows) || !rows.length || rows.length>4 || (theme!==0 && theme!==1 && theme!==2))
    throw new HttpError(400,'invalid_set','一次可添加一至四件物料')
  // 同一次修订写入。任一行失败时，路由丢弃本次快照，不留部分稿件。
  let first=''
  for(const row of rows){
    if(!row || typeof row!=='object' || Array.isArray(row) || typeof row.materialId!=='string')
      throw new HttpError(400,'invalid_item','请核对物料类型')
    itemCommands.createItem!(ctx,row)
    const item=items(ctx.state).at(-1)!
    first ||=item.id
    appendVersion(ctx,item,initial(item,ctx.brief.fields.name.value.trim(),theme))
  }
  ctx.state.recentId=first
}
