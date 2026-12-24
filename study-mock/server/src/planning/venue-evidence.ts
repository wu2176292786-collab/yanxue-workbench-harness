import { activityDate } from './transfer-evidence.ts';
import type { CourseCheck } from './course-checks.ts';
import { verifiedGroup, type PlanningDoc } from './model.ts';

export function venueViews(doc: PlanningDoc, today: string) {
  const { students, teachers } = doc.requirements;
  const total = typeof students?.value === 'number' && students.value > 0
    ? students.value + (typeof teachers?.value === 'number' ? teachers.value : 0) : null;
  const visits = doc.itinerary.flatMap(item => {
    const { itemId, day, startAt, endAt, title } = item;
    const date = activityDate(doc, day);
    // 只用明确的场馆地点或与项目资源同名的引用。标题和宣传文案不能证明预订。
    const names = new Set([item.location, item.resourceNeeds].filter((name): name is string => !!name &&
      (doc.resources.some(r => (r.category === 'base' || r.venueDate) && r.name === name) ||
       item.kind === 'course' && /(?:馆|研学基地)$/.test(name))));
    return [...names].map(name => {
      const matches = doc.resources.filter(r => (r.category === 'base' || r.venueDate) && r.name === name);
      const dated = matches.filter(r => r.venueDate === date);
      const applicable = dated.filter(r => !r.venueStart || !r.venueEnd || (r.availability === 'unavailable'
        ? startAt < r.venueEnd && endAt > r.venueStart : startAt >= r.venueStart && endAt <= r.venueEnd));
      const valid = applicable.filter(r => r.evidenceRef && r.venueValidUntil && date &&
        r.venueValidUntil >= today && r.venueValidUntil >= date);
      const reason = valid.length ? null : !matches.length ? '请在资源计调登记同名场馆'
        : !dated.length ? '依据不适用于活动日期'
        : !applicable.length ? '依据未覆盖本次时段'
        : applicable.some(r => r.evidenceRef && r.venueValidUntil) ? '依据已过期或未覆盖活动日'
        : '缺少场馆核实依据或适用日期';
      const limits = new Set(valid.flatMap(r => {
        const match = r.capacity?.match(/^([1-9]\d{0,5})\s*人?$/);
        return match ? [Number(match[1])] : [];
      }));
      const r = valid.length === 1 ? valid[0] : matches.length === 1 ? matches[0] : undefined;
      const basis = valid.map(v => v.evidenceRef).join('、');
      return { itemId, day, startAt, endAt, date, title, ...(r && { resourceId: r.resourceId }), name, reason,
        ...(basis && { basis }), size: verifiedGroup(item) ? item.groupSize ?? null : total,
        capacity: limits.size ? Math.min(...limits) : null, conflictingLimits: limits.size > 1,
        availability: valid.some(v => v.availability === 'unavailable') ? 'unavailable'
          : valid.some(v => v.availability === 'confirmed') ? 'confirmed' : 'unknown' };
    });
  });
  // 入场时刻才会增加人数。只合计此刻在场的人，避免把首尾相接的两批都计入中间的长课。
  return visits.map(visit => {
    const active = visits.filter(other => visit.name === other.name && visit.day === other.day &&
      other.startAt <= visit.startAt && other.endAt > visit.startAt);
    const minimum = active.reduce((sum, other) => sum + (other.size ?? 0), 0);
    const incomplete = active.some(other => !other.size);
    return { ...visit, attending: incomplete && (!visit.capacity || minimum <= visit.capacity) ? null : minimum, incomplete };
  });
}

export function venueChecks(doc: PlanningDoc, today: string): CourseCheck[] {
  const checks: CourseCheck[] = [];
  for (const v of venueViews(doc, today)) {
    const { day, startAt, endAt, attending, capacity, availability } = v;
    const label = `第 ${day} 天${v.date ? '（' + v.date + '）' : ''}「${v.title}」（${startAt}–${endAt}）使用「${v.name}」，${attending ? '同时入场 ' + (v.incomplete ? '至少 ' : '') + attending + ' 人' : '入场人数待核实'}`;
    function add(kind: 'block' | 'pending', code: string, detail: string) {
      checks.push({ kind, ref: v.itemId, message: (kind === 'block' ? '保存阻断 · ' : '') + label + '，' + detail +
        (v.reason ? `（${v.reason}）` : `（依据：${v.basis}）`), expert: { code, day, startAt, endAt,
          ...(capacity !== null && { available: capacity }), ...(attending !== null && { required: attending }) } });
    }
    if (!capacity || !attending) add('pending', 'capacity_pending', '容量待核实，请在资源计调核实人数及接待上限');
    else if (attending > capacity) add('block', 'capacity_short', `容量仅 ${capacity} 人，请调整场馆或核实分组轮转`);
    else if (v.conflictingLimits) add('pending', 'capacity_pending', '多份容量依据不一致，请核实接待上限');
    if (availability === 'unavailable') add('block', 'venue_unavailable', '档期不可用，请调整日期或更换场馆');
    else if (availability !== 'confirmed') add('pending', 'venue_pending', '档期待核实，请联系场馆确认');
  }
  return checks;
}
