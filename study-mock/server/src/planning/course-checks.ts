import { venueChecks } from './venue-evidence.ts';
import { activityDate, transferChecks } from './transfer-evidence.ts';
import { HttpError } from '../errors.ts';
import { verifiedGroup, type ItineraryItem, type PlanningDoc } from './model.ts';

export interface CourseCheck {
  kind: 'block' | 'pending' | 'advice';
  ref: string;
  message: string;
  // 专家只收结构化事实，不能把人工依据、联络人或内部备注带入回执。
  expert: {
    code: string; day: number; startAt: string; endAt: string; mode?: 'walk' | 'vehicle';
    previousStartAt?: string; previousEndAt?: string; available?: number; required?: number;
  };
}

export class CourseInfeasible extends HttpError {
  readonly courseChecks: CourseCheck[];
  constructor(checks: CourseCheck[]) {
    super(409, 'course_infeasible', '整批课程未保存。' + checks.slice(0, 3).map(check => check.message).join('；'));
    this.courseChecks = checks;
  }
}

export function assertCourseFeasible(doc: PlanningDoc, today: string) {
  const blocks = courseChecks(doc, today).filter(check => check.kind === 'block');
  if (blocks.length) throw new CourseInfeasible(blocks);
}

export function courseChecks(doc: PlanningDoc, today: string): CourseCheck[] {
  return [...scheduleChecks(doc), ...transferChecks(doc, today), ...venueChecks(doc, today), ...teachingChecks(doc)];
}

function scheduleChecks(doc: PlanningDoc) {
  const checks: CourseCheck[] = [];
  const days = tripDays(doc);
  const previous = new Map<number, ItineraryItem[]>();
  for (const item of [...doc.itinerary].sort((a, b) => a.startAt.localeCompare(b.startAt))) {
    const { day, startAt, endAt, itemId: ref } = item;
    const date = activityDate(doc, day);
    const label = `第 ${day} 天${date ? '（' + date + '）' : ''}「${item.title}」（${startAt}–${endAt}）`;
    const block = (code: string, reason: string, prev?: ItineraryItem) => checks.push({
      kind: 'block', ref, message: '保存阻断 · ' + label + reason,
      expert: { code, day, startAt, endAt, ...(prev && { previousStartAt: prev.startAt, previousEndAt: prev.endAt }) },
    });
    if (days !== null && day > days) block('outside', `超出活动日期，活动只有 ${days} 天，请调整活动日`);
    if (endAt <= startAt) {
      block('invalid', '结束时间不晚于开始时间，请调整时段');
      continue;
    }
    const active = (previous.get(day) ?? []).filter(prev => prev.endAt > startAt);
    for (const prev of active) {
      if (verifiedGroup(prev) && verifiedGroup(item) && verifiedGroup(prev) !== verifiedGroup(item)) continue;
      block('overlap', `和「${prev.title}」（${prev.startAt}–${prev.endAt}）时间重叠，请错开安排`, prev);
    }
    previous.set(day, [...active, item]);
  }
  return checks;
}

export function tripDays(doc: Pick<PlanningDoc, 'requirements'>): number | null {
  const start = doc.requirements.startDate?.value;
  const end = doc.requirements.endDate?.value;
  if (typeof start !== 'string' || typeof end !== 'string') return null;
  const days = Math.round((Date.parse(`${end}T00:00:00Z`) - Date.parse(`${start}T00:00:00Z`)) / 86_400_000) + 1;
  return days >= 1 ? days : null;
}

function teachingChecks(doc: PlanningDoc) {
  const checks: CourseCheck[] = [];
  const courses = new Map(doc.itinerary.filter(i => i.kind === 'course').map(i => [i.itemId, i]));
  for (const course of courses.values()) {
    const { day, startAt, endAt, title, itemId: ref, prerequisite, objective, activity } = course;
    const label = `第 ${day} 天「${title}」（${startAt}–${endAt}）`;
    const add = (kind: CourseCheck['kind'], code: string, reason: string) =>
      checks.push({ kind, ref, message: label + reason, expert: { code, day, startAt, endAt } });
    // 只提示可直接观察到的短句，不据教学文案推断先修条件。
    if (objective && /^(?:了解|理解|感受|体验|熟悉|学习|掌握|认识)[^，。、；,;0-9一二三四五六七八九十]{0,8}。?$/.test(objective))
      add('advice', 'objective_vague', '教学建议：目标未写明可观察的成果，建议具体说明学生能展示或记录什么。');
    if (activity && /^(?:仅|只)?(?:教师|老师|导师|讲师|学生|全程)?(?:讲解|讲授|听讲|参观|授课|观看视频|听课)。?$/.test(activity))
      add('advice', 'activity_single', '教学建议：活动形式较单一，可增加分组观察或动手练习。');
    if (!prerequisite) continue;
    const { courseId, basis } = prerequisite;
    const previous = courseId && courses.get(courseId);
    const source = `依据「${basis}」，`;
    if (prerequisite.status === 'pending') {
      add('pending', 'prerequisite_pending', source + '先修要求待核实，可保存草稿，请在正式交付前核对。');
    } else if (!previous) {
      add('block', 'prerequisite_missing', source + '先修课程缺失，请补排并关联先修课程后再保存专家草稿。');
    } else if (previous.day > day || (previous.day === day && previous.endAt > startAt)) {
      add('block', 'prerequisite_order', source +
        `先修课「${previous.title}」第 ${previous.day} 天 ${previous.endAt} 结束，晚于本课第 ${day} 天 ${startAt} 开始，请调整顺序后再保存专家草稿。`);
    } else if (previous.groupId && (!verifiedGroup(previous) || (course.groupId && !verifiedGroup(course)))) {
      add('pending', 'prerequisite_pending', source + `先修课「${previous.title}」的分组覆盖情况待核实，请在正式交付前核对轮转依据。`);
    } else if (verifiedGroup(previous) && verifiedGroup(previous) !== verifiedGroup(course)) {
      add('block', 'prerequisite_group', source + `先修课「${previous.title}」仅面向分组「${previous.groupId}」，请关联覆盖本课学员的先修课。`);
    }
  }
  return checks;
}
