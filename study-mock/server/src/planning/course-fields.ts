import { HttpError } from '../errors.ts';
import { COURSE_LABELS, type Actor, type CourseField, type ItineraryItem } from './model.ts';

export type CourseRestriction = { itemId: string; reason: 'locked' } | {
  itemId: string;
  field: CourseField;
  reason: 'manual' | 'unknown' | 'schedule' | 'confirm';
}

export class CourseConfirmationRequired extends HttpError {
  readonly restricted: CourseRestriction[];
  constructor(restricted: CourseRestriction[]) {
    const locked = restricted.some(r => r.reason === 'locked');
    super(409, locked ? 'course_locked' : 'course_confirmation_required', locked
      ? '整批课程尚未保存，含锁定课程。请申请解锁或由用户改选其他课程。'
      : '整批课程尚未保存，请用户核对受保护的字段后决定是否采纳。');
    this.restricted = restricted;
  }
}

// 工作台会发整行，只比较规范化后的值。请求中的来源声明不参与判断。
export function recordCourseFields(
  before: ItineraryItem | undefined, next: ItineraryItem, actor: Actor, courseDraft: boolean,
  restricted: CourseRestriction[], savedFields: Set<string>,
) {
  if (next.kind !== 'course') return;
  if (before?.fieldSources) next.fieldSources = { ...before.fieldSources };
  if (courseDraft && !before) savedFields.add('新增课程');
  for (const field of Object.keys(COURSE_LABELS) as CourseField[]) {
    if (before && before[field] === next[field]) continue;
    next.fieldSources ??= {};
    next.fieldSources[field] = !before && next[field] == null ? 'empty' : actor;
    if (!courseDraft || !before) continue;
    savedFields.add(COURSE_LABELS[field]);
    const reason = restrictionFor(before, field);
    if (reason) restricted.push({ itemId: next.itemId, field, reason });
  }
}

export function restrictionFor(before: ItineraryItem, field: CourseField): CourseRestriction['reason'] | undefined {
  const source = before.fieldSources?.[field];
  if (source === 'user') return 'manual';
  if (source !== 'agent' && !(source === 'empty' && before[field] == null)) return 'unknown';
  if (['day', 'startAt', 'endAt', 'location', 'resourceNeeds'].includes(field)) return 'schedule';
  if (!['activity', 'objective', 'assessment'].includes(field)) return 'confirm';
}
