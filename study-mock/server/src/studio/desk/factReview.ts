import { printed } from './pictureText.ts';
import { HttpError } from '../../errors.ts';
import { appendVersion, assertEditable, current, getItem, items, readDesign, type DeskItem } from './items.ts';
import { activityLine, projectFacts, usesFact, type Facts } from './factBindings.ts';
import type { DeskCommands, DeskContext } from './types.ts';

type Source = Pick<DeskContext,'brief'|'state'>;
export function changesFor(ctx:Source,item:DeskItem) {
  const v=current(item);
  if (item.removedAt || v.blocked) return [];
  // 兼容启用字段绑定前已登记凭据的终稿。
  const old = v.facts ?? (ctx.state.schoolConfirmations as
    {itemId:string;version:number;facts:Facts}[] | undefined)?.find(c=>c.itemId===item.id && c.version===v.version)?.facts;
  if (!old) return [];
  const latest = projectFacts(ctx.brief);
  return (Object.keys(latest) as (keyof Facts)[]).flatMap(key=>{
    if (!usesFact(item,v.design,key) || old[key]===latest[key]) return [];
    const layer:'date'|'quantity'|'activity'|'title' = key==='activityDate' ? 'date' : key==='headcount' ? 'quantity' :
      key==='name' && item.nameInTitle ? 'title' : 'activity';
    const value = layer==='quantity' ? String(item.quantity) : v.design[layer]!;
    const before = layer==='activity' && !item.nameInTitle ? activityLine(old) : old[key];
    const after = layer==='activity' && !item.nameInTitle ? activityLine(latest) : latest[key];
    if (value===after) return [];
    return [{key,layer,label:ctx.brief.fields[key].label,from:old[key],to:latest[key],value,after,
      conflict:value!==before,confirmed:ctx.brief.fields[key].confirmed}];
  });
}

export function factChanges(ctx:Source) {
  return Object.fromEntries(items(ctx.state).flatMap(item=>{
    const changes=changesFor(ctx,item);
    return changes.length ? [[item.id,changes]] : [];
  }));
}

export const factCommands: DeskCommands = {
  reviewFacts(ctx,{itemId,version,briefVersion,action,replaceManual}) {
    if (!['owner','admin'].includes(ctx.access.role))
      throw new HttpError(403,'review_forbidden','请由项目负责人或管理员复核资料');
    const item=getItem(ctx,itemId,version);
    assertEditable(item);
    const changes=changesFor(ctx,item);
    if (briefVersion!==ctx.brief.version || !changes.length)
      throw new HttpError(409,'facts_changed','资料已变化，请刷新后核对');
    if (action!=='sync' && action!=='keep')
      throw new HttpError(400,'invalid_review','请选择同步或保留手改');
    if (changes.some(c=>!c.confirmed))
      throw new HttpError(409,'facts_unconfirmed','请先确认活动资料中的变更');
    const manual=changes.some(c=>c.conflict);
    if (action==='sync' && manual && replaceManual!==true)
      throw new HttpError(409,'manual_edit','当前件有手改，请逐件确认是否替换');
    if (action==='keep' && !manual) throw new HttpError(409,'no_manual_edit','当前件没有手改');
    const design={...current(item).design};
    if (changes.some(c=>!(c.conflict && action==='keep') && c.layer!=='quantity' &&
        printed(design,c.layer) && c.after!==c.value))
      throw new HttpError(409,'image_words_fixed','日期或活动名已画入图片。请先改用无字底图并保存，再同步资料。');
    for (const c of changes) {
      if (c.conflict && action==='keep') continue;
      if (c.layer==='quantity') {
        const count=Number(c.after);
        if (!Number.isSafeInteger(count) || count<1) throw new HttpError(400,'invalid_count','请确认学生人数');
        item.quantity=count;
      } else design[c.layer]=c.after;
    }
    const saved=appendVersion(ctx,item,readDesign(ctx,design));
    saved.facts=projectFacts(ctx.brief);
    const history=(ctx.state.factReviews ??= []) as unknown[];
    history.push({itemId,version,nextVersion:saved.version,authorId:ctx.access.actorId,createdAt:ctx.now,action,changes});
  },
};
