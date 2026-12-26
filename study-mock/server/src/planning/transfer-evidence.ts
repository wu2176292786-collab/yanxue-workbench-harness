import { HttpError } from '../errors.ts';
import { isIsoDate, verifiedGroup, type Actor, type ItineraryItem, type PlanningDoc } from './model.ts';
import type { CourseCheck } from './course-checks.ts';

export interface TransferEvidence {
  fromId: string; toId: string; day: number; date: string | null; departure: string;
  origin: string; destination: string; status: 'verified' | 'estimate';
  minutes: number; validUntil: string; basis: string;
}

export function activityDate(doc: PlanningDoc, day: number) {
  const start = doc.requirements.startDate?.value;
  return isIsoDate(start) ? new Date(Date.parse(start) + (day - 1) * 86400000).toISOString().slice(0, 10) : null;
}
const minute = (time: string) => Number(time.slice(0, 2)) * 60 + Number(time.slice(3));
// 基地内的点位以「基地名·区域」登记。只在明确属于同一场地时才按场内步行处理；
// 两个没有层级关系的裸地点名不能互相推断为同一场地。
const siteSeparators = /[·•・‧∙]/;
const vehicleLocation = /(?:大巴|班车|校车|客车|中巴|商务车|高铁|动车|火车|飞机|航班|轮渡|渡轮|游船|缆车|摆渡车|接驳车|观光车|电瓶车)(?:车|列|班|船|组)?(?:上|内|里)|车上|车内|车厢/;
function locationParts(location: string) {
  return location.normalize('NFKC').split(siteSeparators).map(part => part.replace(/\s+/g, ''));
}
function siteOf(location: string) {
  return locationParts(location)[0] ?? '';
}
function sameSite(from: ItineraryItem, to: ItineraryItem) {
  const site = from.location ? siteOf(from.location) : '';
  return !!site && site === siteOf(to.location ?? '');
}
function onVehicle(location: string | null) {
  if (!location) return false;
  const parts = locationParts(location);
  // 有层级时只看点位名，避免「高铁研学基地·展厅」这类场地名被误判为在途。
  return vehicleLocation.test(parts.length > 1 ? parts.slice(1).join('·') : parts[0]!);
}
function vehicleLeg(doc: PlanningDoc, from: ItineraryItem, to: ItineraryItem, group: string | null) {
  if (onVehicle(from.location) || onVehicle(to.location)) return true;
  return doc.itinerary.some(i => i.kind === 'transfer' && i.day === from.day &&
    (!verifiedGroup(i) || verifiedGroup(i) === group) &&
    i.startAt >= from.endAt && i.endAt <= to.startAt && !/步行|徒步/.test(i.title));
}

// 两个活动之间的交通段本身就是可用车程的一部分。只在有地点的活动之间核对，不拿路线估值充当实测。
function legs(doc: PlanningDoc) {
  const result = new Map<string, { from: ItineraryItem; to: ItineraryItem; available: number; group: string | null }>();
  const stops = doc.itinerary.filter(i => i.kind !== 'transfer')
    .sort((a, b) => a.day - b.day || a.startAt.localeCompare(b.startAt));
  for (const day of new Set(stops.map(i => i.day))) {
    const items = stops.filter(i => i.day === day);
    const groups = new Set(items.map(verifiedGroup).filter(Boolean));
    if (!groups.size) groups.add(null);
    for (const group of groups) {
      let from: ItineraryItem | undefined;
      let occupied = 0;
      for (const to of items) {
        if (verifiedGroup(to) && verifiedGroup(to) !== group) continue;
        if (!to.location) {
          occupied += Math.max(0, minute(to.endAt) - minute(to.startAt));
          continue;
        }
        if (from?.location && from.location !== to.location && from.endAt <= to.startAt) {
          const key = from.itemId + ':' + to.itemId;
          // 全员活动之间，不同分组的空闲时长可能不同，按时间最紧的组检查。
          const available = Math.max(0, minute(to.startAt) - minute(from.endAt) - occupied);
          if (available < (result.get(key)?.available ?? Infinity)) result.set(key, { from, to, available, group });
        }
        from = to;
        occupied = 0;
      }
    }
  }
  return [...result.values()];
}

function context(doc: PlanningDoc, from: ItineraryItem, to: ItineraryItem) {
  return { fromId: from.itemId, toId: to.itemId, day: from.day, date: activityDate(doc, from.day),
    origin: from.location!, destination: to.location!, departure: from.endAt };
}

export function recordTransfer(doc: PlanningDoc, value: unknown, actor: Actor) {
  if (actor !== 'user') throw new HttpError(403, 'user_only', '转场依据须由用户核实');
  const raw = value as Partial<TransferEvidence> | null;
  const currentLegs = legs(doc);
  const leg = currentLegs.find(({ from, to }) => from.itemId === raw?.fromId && to.itemId === raw?.toId);
  if (!leg || !raw || !isIsoDate(raw.validUntil) || typeof raw.minutes !== 'number' ||
      !Number.isInteger(raw.minutes) || raw.minutes <= 0 || raw.minutes > 1440 ||
      typeof raw.basis !== 'string' || !raw.basis.trim() || raw.basis.length > 160 ||
      (raw.status !== 'verified' && raw.status !== 'estimate'))
    throw new HttpError(400, 'invalid_planning', '请核对转场条目、分钟数、依据、核实状态和有效日期');
  const next = { ...context(doc, leg.from, leg.to), minutes: raw.minutes, basis: raw.basis.trim(),
    validUntil: raw.validUntil, status: raw.status };
  const records = doc.transferEvidence ?? [];
  const index = records.findIndex(r => r.fromId === raw.fromId && r.toId === raw.toId);
  if (index >= 0 && Object.entries(next).every(([key, v]) => records[index]![key as keyof TransferEvidence] === v)) return false;
  if (index >= 0) records[index] = next;
  else records.push(next);
  // 仅保存当前相邻的转场依据，其他记录可从原策划版本核对。
  doc.transferEvidence = records.filter(r => currentLegs.some(({ from, to }) => r.fromId === from.itemId && r.toId === to.itemId));
  return true;
}

export function transferViews(doc: PlanningDoc, today: string) {
  return legs(doc).map(({ from, to, available, group }) => {
    const current = context(doc, from, to);
    const evidence = doc.transferEvidence?.find(e => e.fromId === from.itemId && e.toId === to.itemId);
    const byVehicle = vehicleLeg(doc, from, to, group);
    const mode: 'walk' | 'vehicle' = byVehicle ? 'vehicle' : 'walk';
    // 同场地内步行和茶歇等相邻衔接已经预留了正的时间缓冲，不再索要车队或实走证明。
    // 没有预留时间（available=0）的场内衔接仍待核实；有明确乘车段的仍须车程依据。
    const localWalkBuffered = mode === 'walk' && sameSite(from, to) && available > 0;
    // 已人工登记的依据仍按原规则核对，不能让已确认的步行耗时不足被自动放行。
    const localBuffered = localWalkBuffered && !evidence;
    const reason = localBuffered ? null
      : !evidence ? (byVehicle ? '缺少车程依据' : '缺少转场依据，场内步行可用实走时间和带队人核实记录')
      : !Object.entries(current).every(([k, v]) => evidence[k as keyof TransferEvidence] === v) ? '原依据已失效'
      : evidence.validUntil < today || current.date && evidence.validUntil < current.date ? '依据已过期或未覆盖活动日'
      : evidence.status !== 'verified' ? '仅有估算' : null;
    return { ...current, available, byVehicle, mode, localBuffered, reason, ...(evidence && { evidence }),
      fromTitle: from.title, toTitle: to.title, startAt: to.startAt, endAt: to.endAt };
  });
}

export function transferChecks(doc: PlanningDoc, today: string): CourseCheck[] {
  const checks: CourseCheck[] = [];
  for (const leg of transferViews(doc, today)) {
    const { day, date, evidence, reason, available, startAt, endAt } = leg;
    if (leg.localBuffered) continue;
    if (!reason && evidence && available >= evidence.minutes) continue;
    const detail = `第 ${day} 天${date ? '（' + date + '）' : ''}「${leg.fromTitle}」（${leg.origin}）到「${leg.toTitle}」（${leg.destination}）转场 ${leg.departure}–${startAt}，可用 ${available} 分钟`;
    checks.push({ kind: reason ? 'pending' : 'block', ref: leg.toId,
      message: reason ? `${detail}，待核实（${reason}），请补充依据后再正式交付`
        : `保存阻断 · ${detail}，已核实需 ${evidence!.minutes} 分钟（${evidence!.basis}），请延后下一项`,
      expert: { code: reason ? 'transfer_pending' : 'transfer_short', day, startAt, endAt, mode: leg.mode,
        previousEndAt: leg.departure, available, ...(!reason ? { required: evidence!.minutes } : {}) } });
  }
  return checks;
}
