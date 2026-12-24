import { randomUUID } from 'node:crypto';
import { HttpError } from '../../errors.ts';
import { assertAssets, appendVersion, assertEditable, current, getItem, itemCommands, items } from './items.ts';
import type { DeskCommands, DeskContext } from './types.ts';

interface Stamp { authorId: string; createdAt: number }
interface Comment extends Stamp {
  id: string;
  level: 'blocking' | 'suggestion';
  text: string;
  resolution: (Stamp & {reason: string}) | null;
}
export interface Review extends Stamp {
  comments: Comment[];
  returned: Stamp | null;
  itemId: string;
  version: number;
}
const stamp = (ctx: DeskContext): Stamp => ({authorId:ctx.access.actorId, createdAt:ctx.now});
export const reviews = (state: DeskContext['state']) => (state.reviews ?? []) as Review[];
export const reviewFor = (state: DeskContext['state'], itemId: string, version: number) =>
  reviews(state).find(r => r.itemId === itemId && r.version === version);

export function activeReview(ctx: DeskContext, itemId: unknown, version: unknown) {
  if (ctx.access.role !== 'owner' && ctx.access.role !== 'admin') {
    throw new HttpError(403, 'review_forbidden', '请由项目负责人或管理员审稿');
  }
  const item = getItem(ctx, itemId, version);
  assertAssets(ctx, current(item).design);
  const review = reviewFor(ctx.state, item.id, current(item).version);
  if (item.status !== 'review' || !review || review.returned) {
    throw new HttpError(409, 'review_inactive', '此版本未在审稿中');
  }
  return {item, review};
}

function readText(value: unknown) {
  if (typeof value !== 'string' || !value.trim() || value.length > 500) {
    throw new HttpError(400, 'invalid_review_text', '请填写内容，限 500 字');
  }
  return value.trim();
}

export const reviewCommands: DeskCommands = {
  submitReview(ctx, {itemId, version}) {
    const item = getItem(ctx, itemId, version);
    assertEditable(item);
    const v = current(item);
    assertAssets(ctx, v.design);
    if (!v.version || reviewFor(ctx.state, item.id, v.version)) {
      throw new HttpError(409, 'review_needs_version', '请先保存新版本再送审');
    }
    ctx.state.reviews = [...reviews(ctx.state), {itemId:item.id, version:v.version, ...stamp(ctx), comments:[], returned:null}];
    item.status = 'review';
  },
  commentReview(ctx, {itemId, version, level, text}) {
    const {review} = activeReview(ctx, itemId, version);
    if (level !== 'blocking' && level !== 'suggestion') {
      throw new HttpError(400, 'invalid_review_level', '请选择阻断或建议');
    }
    review.comments.push({id:randomUUID(), ...stamp(ctx), level, text:readText(text), resolution:null});
  },
  resolveReview(ctx, {itemId, version, commentId, reason}) {
    const {review} = activeReview(ctx, itemId, version);
    const comment = review.comments.find(c => c.id === commentId);
    if (!comment || comment.resolution) {
      throw new HttpError(409, 'comment_inactive', '此版本没有这条待处理意见');
    }
    comment.resolution = {...stamp(ctx), reason:readText(reason)};
  },
  returnReview(ctx, {itemId, version}) {
    const {item, review} = activeReview(ctx, itemId, version);
    review.returned = stamp(ctx);
    item.status = 'editing';
  },
  restoreCopy(ctx, {itemId, version}) {
    const item = items(ctx.state).find(i => i.id === itemId && !i.removedAt);
    const source = item?.versions.find(v => v.version > 0 && v.version === version);
    if (!item || !source) throw new HttpError(409, 'version_unavailable', '找不到此件的已保存版本');
    assertAssets(ctx, source.design);
    // 独立编号，不继承原清单行、审批记录或定稿状态。
    itemCommands.createItem!(ctx, {materialId:item.materialId, sizeIndex:item.sizeIndex});
    const copy = items(ctx.state).at(-1)!;
    copy.quantity = item.quantity;
    copy.perStudent = item.perStudent;
    if (source.facts) copy.versions[0]!.facts=source.facts;
    appendVersion(ctx, copy, structuredClone(source.design));
  },
};
