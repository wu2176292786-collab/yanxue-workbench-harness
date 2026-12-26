/**
 * 资源计调里的路线查询：输入校验 → 调地图服务 → 结果落进策划文档。
 *
 * 设计决定（写代码前想过的问题， reviewer 别再翻案）：
 * - 车程数字的唯一来源是这一次真实查询。没有任何接口接受手工填写里程/时长——
 *   Agent 或用户要记录车程，只能触发一次查询，结果是什么就存什么。
 * - 大巴是向交通公司包的：查出来的小客车时间只是参考，大巴按系数估算并如实标注口径；
 *   包车价格仍由供应商报价人工录入成本项，路线数据只作谈价和排期的依据，绝不自动算钱。
 * - 查询本身不动 depRevisions、不传播过期：路线是证据不是决策，v1 里没有成果内容嵌入它；
 *   但每条路线记下查询时的 routeDepRevision，出发地/目的地之后再变，界面如实提示「可能已不对应」。
 */
import { HttpError } from '../errors.ts';
import type { MapClient } from './map-client.ts';
import { appendEvent, LIMITS, newId, type Actor, type PlanningDoc, type TransportRoute } from './model.ts';

const bad = (message: string): never => { throw new HttpError(400, 'invalid_planning', message); };

/** 大巴时间系数：和团单工作流 study-trip-workflow 同一口径（小客车 × 1.2）。 */
export const BUS_TIME_FACTOR = 1.2;

const busMinutesOf = (durationSeconds: number): number => Math.ceil((durationSeconds / 60) * BUS_TIME_FACTOR);

function normalizeStops(raw: unknown): string[] {
  if (!Array.isArray(raw)) return bad('stops 需要是地点数组');
  if (raw.length < 2) return bad('stops 至少要有 2 个地点（出发地和目的地）');
  if (raw.length > LIMITS.transportStops) return bad(`stops 最多 ${LIMITS.transportStops} 个地点`);
  return raw.map((item, index) => {
    if (typeof item !== 'string' || !item.trim()) return bad(`第 ${index + 1} 个地点不能为空`);
    const text = item.trim();
    if (text.length > 80) return bad(`第 ${index + 1} 个地点太长（最多 80 字）`);
    return text;
  });
}

function clipNote(value: unknown): string | null {
  if (value === null || value === undefined) return null;
  if (typeof value !== 'string') return bad('note 需要是文字');
  const text = value.trim();
  if (!text) return null;
  if (text.length > 200) return bad('note 不能超过 200 个字');
  return text;
}

function clipLabel(value: unknown): string | null {
  if (value === null || value === undefined) return null;
  if (typeof value !== 'string') return bad('label 需要是文字');
  const text = value.trim();
  if (!text) return null;
  if (text.length > 20) return bad('label 不能超过 20 个字');
  return text;
}

export class UnverifiedRoute extends HttpError {
  readonly candidate: { position: number; name: string; city: string };
  constructor(position: number, input: string, name: string, city: string) {
    super(400, 'route_unverified',
      `第 ${position} 站「${input}」与地图候选「${name}」（${city || '城市未知'}）不符，未保存。请核对城市和完整地点后重新查询。`);
    this.candidate = { position, name, city };
  }
}

/**
 * 查一条路线并存进策划文档。每次调用都是一次真实查询：
 * 同一个停靠点组合查两次就存两条（时间不同、路况不同），不去重、不覆盖。
 * 返回 null 不可能——查询成功就一定有变化；查询失败在更外层抛错。
 */
export async function queryRoute(
  current: PlanningDoc,
  body: Record<string, unknown>,
  actor: Actor,
  now: number,
  map: MapClient,
): Promise<{ doc: PlanningDoc; route: TransportRoute }> {
  const stops = normalizeStops(body.stops);
  const mode = body.mode === undefined || body.mode === null ? 'driving' : body.mode;
  if (mode !== 'driving' && mode !== 'walking') return bad('mode 只能是 driving（驾车）或 walking（步行）');
  const city = clipNote(body.city);
  const label = clipLabel(body.label);
  const note = clipNote(body.note);
  if ((current.transport ?? []).length >= LIMITS.transportRoutes) {
    throw new HttpError(409, 'transport_limit', `一个项目最多保存 ${LIMITS.transportRoutes} 条路线，请先删除不再需要的`);
  }

  const result = await map.route({ stops, city, mode });

  // 查询结果与输入一一对应核验：web-proxy 按顺序解析停靠点，段数必须是点数减一。
  if (result.stops.length !== stops.length || result.legs.length !== stops.length - 1) {
    throw new HttpError(502, 'map_upstream_error', '地图服务返回的停靠点或路段数量和请求对不上');
  }
  const mismatch = result.stops.findIndex((place, index) =>
    !matchesPlace(stops[index]!, place, city));
  if (mismatch >= 0) {
    const place = result.stops[mismatch]!;
    throw new UnverifiedRoute(mismatch + 1, stops[mismatch]!, place.name, place.city);
  }
  const route: TransportRoute = {
    routeId: newId('tr'),
    label,
    mode,
    stops: result.stops.map((place, index) => ({ input: stops[index]!, name: place.name, address: place.address, location: place.location })),
    legs: result.legs.map((leg) => ({
      from: leg.from.name, to: leg.to.name,
      distanceMeters: leg.distanceMeters, durationSeconds: leg.durationSeconds, tollsYuan: leg.tollsYuan,
    })),
    totalDistanceMeters: result.totalDistanceMeters,
    totalDurationSeconds: result.totalDurationSeconds,
    totalBusMinutes: mode === 'driving' ? result.legs.reduce((sum, leg) => sum + busMinutesOf(leg.durationSeconds), 0) : null,
    tollsYuan: mode === 'driving' && result.legs.some((leg) => leg.tollsYuan !== null)
      ? result.legs.reduce((sum, leg) => sum + (leg.tollsYuan ?? 0), 0)
      : null,
    busTimeFactor: BUS_TIME_FACTOR,
    queriedAt: now,
    queriedBy: actor,
    routeDepRevision: current.depRevisions.route ?? 0,
    note,
  };

  const doc = structuredClone(current);
  doc.transport = [...(doc.transport ?? []), route];
  doc.revision = current.revision + 1;
  doc.updatedAt = now;
  doc.updatedBy = actor;
  const km = (route.totalDistanceMeters / 1000).toFixed(route.totalDistanceMeters < 10_000 ? 1 : 0);
  appendEvent(doc, 'transport', actor,
    `查询了路线${label ? `「${label}」` : ''}：${route.stops[0]!.name} → ${route.stops[route.stops.length - 1]!.name}，全程 ${km} 公里`, now);
  return { doc, route };
}

/** 删除一条路线记录（只能用户操作，路由层强制）；找不到直接 404，不会静默成功。 */
export function removeRoute(current: PlanningDoc, routeId: unknown, actor: Actor, now: number): PlanningDoc {
  if (typeof routeId !== 'string' || !routeId) throw new HttpError(404, 'route_not_found', '找不到这条路线');
  const existing = (current.transport ?? []).find((r) => r.routeId === routeId);
  if (!existing) throw new HttpError(404, 'route_not_found', '找不到这条路线');
  const doc = structuredClone(current);
  doc.transport = (doc.transport ?? []).filter((r) => r.routeId !== routeId);
  doc.revision = current.revision + 1;
  doc.updatedAt = now;
  doc.updatedBy = actor;
  appendEvent(doc, 'transport', actor, `删除了路线记录：${existing.stops[0]?.name ?? ''} → ${existing.stops[existing.stops.length - 1]?.name ?? ''}`, now);
  return doc;
}

function matchesPlace(input: string, place: { name: string; location: string; city?: string }, city?: string | null) {
  if (!input || !place.name) return false;
  // 精确坐标由地图代理原样透传，没有城市字段。
  if (/^-?\d{1,3}(\.\d+)?,-?\d{1,2}(\.\d+)?$/.test(input)) return input === place.location;
  if (city && city.replace(/市$/, '') !== place.city?.replace(/市$/, '')) return false;
  const normalize = (v: string) => v.normalize('NFKC').replace(/\s+/g, '');
  return normalize(input) === normalize(place.name) &&
    !/虚构|模拟|待定|待确认|占位/.test(normalize(input));
}
export interface TransportRouteView extends TransportRoute {
  unverified?: boolean;
  /** 查询之后「出发地与目的地」又有修改：这条路线很可能不再是这趟行程，界面如实提示，不自动作废。 */
  outdated: boolean;
}

/** 快照里的路线视图：叠加「依据是否过期」的派生状态，存储层不动。 */
export function transportViews(doc: PlanningDoc): TransportRouteView[] {
  const routeRevision = doc.depRevisions.route ?? 0;
  return (doc.transport ?? []).map((route) => ({ ...route, outdated: routeRevision > route.routeDepRevision,
    ...(route.stops.some(s => !matchesPlace(s.input, s)) && { unverified: true }) }));
}
