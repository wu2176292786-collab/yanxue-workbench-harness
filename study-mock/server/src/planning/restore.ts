import { isDeepStrictEqual } from 'node:util';
import { checkCourseLock } from './course-lock.ts';
import { DEP_KEYS, appendEvent, type PlanningDoc } from './model.ts';

export function restore(current: PlanningDoc, snapshot: PlanningDoc, now: number) {
  const doc = structuredClone(snapshot);
  // 恢复业务内容不能回滚锁定授权、处理结果或操作记录。
  for (const item of current.itinerary) {
    if (!isDeepStrictEqual(item, snapshot.itinerary.find(old => old.itemId === item.itemId))) {
      checkCourseLock(current, item.itemId);
    }
  }
  doc.safetyHold = structuredClone(current.safetyHold);
  doc.courseLocks = structuredClone(current.courseLocks);
  doc.revision = current.revision + 1;
  doc.updatedAt = now;
  doc.updatedBy = 'user';
  doc.events = [...current.events];
  doc.eventSeq = current.eventSeq;
  doc.idempotency = [...current.idempotency];
  doc.confirmations = {};
  // 恢复后用户要重新逐个阶段核对：之前「允许助手连续往下做」的开关一并收回。
  doc.ahead = null;
  if (doc.review) doc.review.stale = true;
  for (const key of DEP_KEYS) doc.depRevisions[key] = doc.revision;
  for (const file of doc.artifacts) {
    file.stale = true;
    file.staleReason = '恢复了历史版本，请重新核对成果';
    file.reviewStatus = 'draft';
  }
  for (const audience of ['student', 'teacher'] as const) {
    const book = doc.handbooks?.[audience];
    if (book) {
      book.revision = doc.revision;
      book.version = Math.max(book.version, current.handbooks?.[audience]?.version ?? 0) + 1;
    }
  }
  // A5 keeps its old source revision and must be reviewed before rendering.
  appendEvent(doc, 'restored', 'user', '恢复第 ' + snapshot.revision + ' 版，阶段和交付须重新核对', now);
  return doc;
}
