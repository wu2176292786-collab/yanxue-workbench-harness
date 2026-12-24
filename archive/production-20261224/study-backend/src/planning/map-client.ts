/**
 * 策划工作台的地图查询客户端：后端经内网 web-proxy 访问高德 Web 服务。
 *
 * 链路：研学数据后端 → web-proxy（tenant-net）→ 高德。密钥只在 web-proxy 进程里，
 * 后端只持平台统一令牌；实例和浏览器始终看不到密钥。
 *
 * 没有配置令牌或基址时 configured=false，查询端点如实报 503「地图服务未配置」，
 * 不退回估算、不编造车程——车程只能是这一次真实查询的结果。
 */
import { HttpError } from '../errors.ts';

export interface MapClientConfig {
  /** 形如 http://172.32.40.12:8099/v1/tools；空串 = 未配置。 */
  baseUrl: string;
  /** 平台统一令牌（与实例同源）；空串 = 未配置。 */
  token: string;
  timeoutMs: number;
}

export interface MapPlaceResult {
  name: string;
  address: string;
  /** "lng,lat"（高德 GCJ-02）。 */
  location: string;
  city: string;
  district: string;
}

export interface MapLegResult {
  from: MapPlaceResult;
  to: MapPlaceResult;
  distanceMeters: number;
  durationSeconds: number;
  tollsYuan: number | null;
}

export interface MapRouteResult {
  mode: 'driving' | 'walking';
  stops: MapPlaceResult[];
  legs: MapLegResult[];
  totalDistanceMeters: number;
  totalDurationSeconds: number;
}

export interface MapClient {
  configured: boolean;
  route(input: { stops: string[]; city?: string | null; mode: 'driving' | 'walking' }): Promise<MapRouteResult>;
}

const text = (value: unknown): string =>
  typeof value === 'string' ? value : typeof value === 'number' ? String(value) : '';

function placeOf(raw: unknown): MapPlaceResult | null {
  if (typeof raw !== 'object' || raw === null) return null;
  const p = raw as Record<string, unknown>;
  const name = text(p.name);
  const location = text(p.location);
  if (!name || !/^-?\d{1,3}(\.\d+)?,-?\d{1,2}(\.\d+)?$/.test(location)) return null;
  return { name, address: text(p.address), location, city: text(p.city), district: text(p.district) };
}

/** 上游应答必须逐字属实：形状不对宁可报错，也不拿残缺数据凑数。 */
function parseRoutePayload(payload: Record<string, unknown>, mode: 'driving' | 'walking'): MapRouteResult {
  const stops = (Array.isArray(payload.stops) ? payload.stops : []).map(placeOf);
  if (stops.some((s) => s === null)) throw new HttpError(502, 'map_upstream_error', '地图服务返回的地点数据不完整');
  const legs: MapLegResult[] = [];
  for (const raw of Array.isArray(payload.legs) ? payload.legs : []) {
    if (typeof raw !== 'object' || raw === null) throw new HttpError(502, 'map_upstream_error', '地图服务返回的路段数据不完整');
    const leg = raw as Record<string, unknown>;
    const from = placeOf(leg.from);
    const to = placeOf(leg.to);
    const distance = Number(leg.distanceMeters);
    const duration = Number(leg.durationSeconds);
    if (!from || !to || !Number.isFinite(distance) || !Number.isFinite(duration) || distance < 0 || duration < 0) {
      throw new HttpError(502, 'map_upstream_error', '地图服务返回的路段数据不完整');
    }
    const tolls = Number(leg.tollsYuan);
    legs.push({ from, to, distanceMeters: distance, durationSeconds: duration, tollsYuan: mode === 'driving' && Number.isFinite(tolls) ? tolls : null });
  }
  const totalDistance = Number(payload.totalDistanceMeters);
  const totalDuration = Number(payload.totalDurationSeconds);
  if (!legs.length || !Number.isFinite(totalDistance) || !Number.isFinite(totalDuration)) {
    throw new HttpError(502, 'map_upstream_error', '地图服务返回的路线数据不完整');
  }
  return { mode, stops: stops as MapPlaceResult[], legs, totalDistanceMeters: totalDistance, totalDurationSeconds: totalDuration };
}

export function createMapClient(config: MapClientConfig, fetchImpl: typeof fetch = fetch): MapClient {
  const configured = Boolean(config.baseUrl && config.token);
  return {
    configured,
    async route(input) {
      if (!configured) {
        throw new HttpError(503, 'map_not_configured', '地图服务还没有配置（后端缺少 YX_WEB_PROXY_BASE / YX_WEB_PROXY_TOKEN）。车程请写「待核实」，并如实告诉用户。');
      }
      const url = `${config.baseUrl.replace(/\/+$/, '')}/map`;
      let response: Response;
      try {
        response = await fetchImpl(url, {
          method: 'POST',
          headers: { 'content-type': 'application/json', authorization: `Bearer ${config.token}` },
          body: JSON.stringify({ op: 'route', stops: input.stops, ...(input.city ? { city: input.city } : {}), mode: input.mode }),
          signal: AbortSignal.timeout(config.timeoutMs),
        });
      } catch (error) {
        const timedOut = error instanceof Error && (error.name === 'TimeoutError' || error.name === 'AbortError');
        throw new HttpError(timedOut ? 504 : 502, timedOut ? 'map_timeout' : 'map_unreachable',
          timedOut ? '地图服务响应超时，请稍后再试' : '连不上地图服务。这不是参数问题，不要换参数重试。');
      }
      let payload: Record<string, unknown> = {};
      try { payload = await response.json() as Record<string, unknown>; } catch { /* 下面按状态码处理 */ }
      if (response.ok && payload) return parseRoutePayload(payload, input.mode);
      const err = payload.error;
      const code = typeof err === 'object' && err !== null ? text((err as Record<string, unknown>).code) : text(err);
      const message = typeof err === 'object' && err !== null ? text((err as Record<string, unknown>).message) : text(payload.message);
      // web-proxy 已经把上游细节脱敏；这里只把语义如实传给调用方，不改写、不掩盖。
      if (response.status === 404) throw new HttpError(404, code || 'place_not_found', message || '地图上找不到这个地点，请换更完整的名称或补充城市');
      if (response.status === 429) throw new HttpError(429, 'map_quota_exceeded', '地图服务今天的调用额度用完了或请求太频繁，请稍后再试，不要反复重查');
      if (response.status === 503) throw new HttpError(503, 'map_not_configured', '地图服务还没有配置好，现在查不了。车程请写「待核实」，并如实告诉用户。');
      throw new HttpError(502, code || 'map_upstream_error', message || '地图服务返回错误');
    },
  };
}

/** 生产装配：读进程环境。缺任何一个都视为未配置（查询时如实 503），不让进程起不来。 */
export function mapClientFromEnv(env: NodeJS.ProcessEnv = process.env): MapClient {
  return createMapClient({
    baseUrl: env.YX_WEB_PROXY_BASE?.trim() ?? '',
    token: env.YX_WEB_PROXY_TOKEN?.trim() ?? '',
    timeoutMs: 10_000,
  });
}
