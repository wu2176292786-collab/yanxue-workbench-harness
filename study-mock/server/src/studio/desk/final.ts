import { changesFor } from './factReview.ts';
import { projectFacts } from './factBindings.ts';
import { HttpError } from '../../errors.ts';
import { appendVersion, current, getItem, items, type DeskItem } from './items.ts';
import { assertProof, proof } from './proof.ts';
import { activeReview } from './review.ts';
import type { DeskCommands, DeskContext } from './types.ts';

type Source = Pick<DeskContext,'state'|'brief'|'assets'>;
interface Stamp {itemId:string; version:number; authorId:string; createdAt:number}
type Confirmation = Stamp & {facts:ReturnType<typeof facts>} &
  ({confirmer:string; confirmedAt:number; evidence:string} | {reason:string});
const confirmations = (ctx:Source) => (ctx.state.schoolConfirmations ?? []) as Confirmation[];
const locks = (ctx:Source) => (ctx.state.finalLocks ?? []) as Stamp[];
const matches = (item:DeskItem) => (r:Stamp) => r.itemId===item.id && r.version===current(item).version;
const stamp = (ctx:DeskContext,item:DeskItem):Stamp => ({
  itemId:item.id, version:current(item).version, authorId:ctx.access.actorId, createdAt:ctx.now,
});

function facts(ctx:Source) {
  return projectFacts(ctx.brief);
}

function required(value:unknown,max=500) {
  if (typeof value!=='string' || !value.trim() || value.length>max)
    throw new HttpError(400,'invalid_final_record','请完整填写确认信息或理由，注意字数限制');
  return value.trim();
}

// 只判断内容是否有效。下载时仍须按请求单独检查交付权限。
export function isEffectiveFinal(ctx:Source,item:DeskItem) {
  const v = current(item);
  return !item.removedAt && item.status==='locked' && !v.blocked && !changesFor(ctx,item).length && locks(ctx).some(matches(item)) &&
    confirmations(ctx).some(matches(item)) && !proof(ctx,item).blocked &&
    [v.design.logo,v.design.background].every(ref=>!ref || ctx.assets.some(a=>
      a.id===ref.id && a.version===ref.version && a.ownerId===ref.ownerId));
}

export function effectiveFinalIds(ctx:Source) {
  return items(ctx.state).filter(item=>isEffectiveFinal(ctx,item)).map(item=>item.id);
}

function forConfirmation(ctx:DeskContext,itemId:unknown,version:unknown) {
  const {item}=activeReview(ctx,itemId,version);
  assertProof(ctx,item);
  if (changesFor(ctx,item).length) throw new HttpError(409,'facts_changed','资料已变更，请退回修改并复核');
  if (confirmations(ctx).some(matches(item))) throw new HttpError(409,'already_confirmed','本版已有确认记录');
  return item;
}

export const finalCommands: DeskCommands = {
  reopenFinal(ctx,{itemId,version,reason}) {
    if (!['owner','admin'].includes(ctx.access.role))
      throw new HttpError(403,'reopen_forbidden','请由负责人或管理员重新开启修改');
    const item=getItem(ctx,itemId,version);
    if (item.status!=='locked' || !locks(ctx).some(matches(item)))
      throw new HttpError(409,'not_locked','请核对此件当前终稿');
    const record={...stamp(ctx,item),reason:required(reason)};
    // 当前状态随新版本变化，原终稿、凭据和锁定操作均留在旧版。
    item.status='editing';
    const next=appendVersion(ctx,item,structuredClone(current(item).design));
    ctx.state.finalReopens=[...(ctx.state.finalReopens ?? []) as Stamp[],{...record,nextVersion:next.version}];
  },
  waiveSchool(ctx,{itemId,version,reason}) {
    if (ctx.access.role!=='owner') throw new HttpError(403,'owner_only','仅项目负责人可登记内部免确认理由');
    const item=forConfirmation(ctx,itemId,version);
    ctx.state.schoolConfirmations=[...confirmations(ctx),{...stamp(ctx,item),facts:facts(ctx),reason:required(reason)}];
  },
  confirmSchool(ctx,{itemId,version,confirmer,confirmedAt,evidence}) {
    const item=forConfirmation(ctx,itemId,version);
    // 线下登记精确到分钟，不能早于版本生成的分钟。
    if (typeof confirmedAt!=='number' || !Number.isSafeInteger(confirmedAt) || confirmedAt>ctx.now ||
        confirmedAt<Math.floor(current(item).createdAt/60000)*60000)
      throw new HttpError(400,'invalid_confirmation_time','确认时间应在本版保存后至当前时间之间');
    ctx.state.schoolConfirmations=[...confirmations(ctx),{...stamp(ctx,item),facts:facts(ctx),
      confirmer:required(confirmer,80),confirmedAt,evidence:required(evidence)}];
  },
  lockFinal(ctx,{itemId,version}) {
    const {item,review}=activeReview(ctx,itemId,version);
    assertProof(ctx,item);
    if (changesFor(ctx,item).length) throw new HttpError(409,'facts_changed','资料已变更，请退回修改并复核');
    if (review.comments.some(c=>c.level==='blocking' && !c.resolution))
      throw new HttpError(409,'blocking_review','请先处理本版阻断意见');
    const confirmation=confirmations(ctx).find(matches(item));
    if (!confirmation || JSON.stringify(confirmation.facts)!==JSON.stringify(facts(ctx)))
      throw new HttpError(409,'confirmation_required','本版尚未确认或资料已变化，请核对后重新送审');
    ctx.state.finalLocks=[...locks(ctx),stamp(ctx,item)];
    item.status='locked';
  },
};
