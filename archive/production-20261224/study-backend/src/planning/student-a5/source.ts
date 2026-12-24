import { HttpError } from '../../errors.ts';
import { studentHandbookContainsPrivate } from '../handbook.ts';
import { isIsoDate, type PlanningDoc } from '../model.ts';
import { assessDraft, DraftError, parseSource, type StudentBookDraft, type StudentSource } from './content.mjs';

/** Created by a trusted user-only review path, never from an Agent payload. */
export interface StudentA5Review {
  projectId: string;
  tenantId: string | null;
  planningRevision: number;
  meetingPoint: string | null;
  checklist: string[];
  safety: string[];
  /** Display labels for grouped start times, not an alternate itinerary. */
  scheduleLabels: Record<string, string>;
  /** Exact course item identifiers chosen by the operator. */
  stationIds: string[];
}

function inspectPublic(doc: PlanningDoc, values: string[]) {
  if (values.some(value => studentHandbookContainsPrivate(doc, value)))
    throw new HttpError(422, 'student_a5_private', '学生手册含不适合公开的信息，请核对正文、日程和插画说明');
}

function contentError(error: unknown): never {
  if (error instanceof DraftError) throw new HttpError(error.status, error.code, error.message);
  throw error;
}

/** Requires a project document already scoped by the planning store. No side effects. */
export function studentA5Source(doc: PlanningDoc, review: StudentA5Review | null): StudentSource {
  if (review && (review.projectId !== doc.projectId || review.tenantId !== doc.tenantId))
    throw new HttpError(404, 'not_found', '未找到当前项目的手册校对记录');
  if (review && review.planningRevision !== doc.revision)
    throw new HttpError(409, 'student_a5_source_changed', '策划有更新，请重新核对手册日期、地点、日程和安全要求');

  const requirements = doc.requirements;
  const fact = (key: string) => {
    const field = requirements[key];
    return typeof field?.value === 'string' && field.value.trim() ? field.value.trim() : null;
  };
  const confirmed = (key: string) => requirements[key]?.status === 'confirmed' && !!fact(key);
  const start = fact('startDate'), end = fact('endDate');
  if ((start && end && start !== end) || doc.itinerary.some(item => item.day !== 1))
    throw new HttpError(422, 'student_a5_single_day', '这一版 A5 模板仅适合一日活动，多日活动请使用原手册');
  const title = fact('theme'), grade = fact('grade');
  if (!title || !grade) throw new HttpError(422, 'student_a5_required', '请先填写活动主题和适用年级');
  const venue = fact('destination');
  const starts = new Map<string, string[]>();
  for (const item of doc.itinerary) {
    const titles = starts.get(item.startAt) ?? [];
    titles.push(item.title);
    starts.set(item.startAt, titles);
  }
  const schedule = [...starts].sort(([a], [b]) => a.localeCompare(b)).map(([time, titles]) => ({
    time,
    activity: (review && Object.hasOwn(review.scheduleLabels, time) ? review.scheduleLabels[time] : undefined)
      ?? [...new Set(titles)].join('／'),
  }));
  const courseIds = new Set(doc.itinerary.filter(item => item.kind === 'course').map(item => item.itemId));
  const stationIds = review?.stationIds ?? [];
  if (stationIds.some(id => !courseIds.has(id)))
    throw new HttpError(422, 'student_a5_course_ref', '手册的站点必须来自当前策划的课程行程');
  const meetingPoint = review?.meetingPoint ?? null;
  const checklist = review?.checklist ?? [];
  const safety = review?.safety ?? [];
  const pending: string[] = [];
  if (!confirmed('startDate') || !confirmed('endDate') || !isIsoDate(start)) pending.push('活动日期待确认');
  if (!confirmed('destination')) pending.push('研学地点待确认');
  if (!confirmed('theme') || !confirmed('grade')) pending.push('活动主题或适用年级待确认');
  if (!doc.confirmations.curriculum || doc.confirmations.curriculum.stale)
    pending.push('课程行程待确认');
  if (doc.confirmations.proposal?.stale !== false) pending.push('研学方案待确认');
  if (!review) pending.push('学生手册的集合点、行前准备和安全要求待核对');
  inspectPublic(doc, [title, grade, venue ?? '', meetingPoint ?? '', ...checklist, ...safety, ...schedule.map(item => item.activity)]);
  try {
    return parseSource({
      projectId: doc.projectId, sourceRevision: doc.revision, title, grade,
      date: isIsoDate(start) ? start : null, venue, meetingPoint, checklist, safety, schedule, pending, stationIds,
      confirmed: {
        date: confirmed('startDate') && confirmed('endDate') && start === end && isIsoDate(start),
        venue: confirmed('destination'),
        meetingPoint: !!review && !!meetingPoint,
        safety: !!review && safety.length > 0,
      },
    });
  } catch (error) { return contentError(error); }
}

/** One gate for print or illustration: re-read the scoped source, then check
 * exact source facts and student-only text (including the model illustration brief). */
export function checkStudentA5Draft(doc: PlanningDoc, review: StudentA5Review | null, draft: StudentBookDraft) {
  const source = studentA5Source(doc, review);
  try {
    const assessment = assessDraft(draft, source);
    inspectPublic(doc, [
      ...draft.reflectionPrompts,
      ...draft.stations.flatMap(s => [s.title, s.goal, s.question, ...s.steps, s.evidencePrompt, ...s.recordPrompts, s.safety ?? '', s.illustrationBrief ?? '']),
    ]);
    return assessment;
  } catch (error) { return contentError(error); }
}
