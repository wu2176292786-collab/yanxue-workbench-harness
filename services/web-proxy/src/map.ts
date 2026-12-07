/**
 * 地图查询（2026-12-06）：实例内的研学插件经本代理访问高德 Web 服务。
 *
 * 实例无外网、无地图密钥。密钥只在本进程环境（YX_MAP_AMAP_KEY），
 * 请求和响应都不带密钥；响应只回传排线需要的字段。
 *
 *   POST /v1/tools/map  {op:"place",  query, city?}
 *   POST /v1/tools/map  {op:"route",  stops:[…2–10 个地点名或 "lng,lat"], city?, mode?: "driving"|"walking"}
 *   POST /v1/tools/map  {op:"nearby", center, city?, kind: "hospital"|"parking"|"restaurant"|"toilet", radius?}
 *
 * 驾车结果是小客车口径：不含大巴限行限高，也不含上下车集合时间，调用方必须如实告知用户。
 */

export interface MapConfig {
  /** 高德 Web 服务密钥；空串 = 未配置，请求返回 503。 */
  amapKey: string;
  upstreamBase: string;
  timeoutMs: number;
  maxStops: number;
}

export class MapError extends Error {
  readonly status: number;
  readonly code: string;
  readonly upstreamStatus?: number;

  constructor(status: number, code: string, message: string, upstreamStatus?: number) {
    super(message);
    this.name = "MapError";
    this.status = status;
    this.code = code;
    this.upstreamStatus = upstreamStatus;
  }
}

export interface MapPlace {
  name: string;
  address: string;
  /** "lng,lat"（高德 GCJ-02）。 */
  location: string;
  city: string;
  district: string;
  type: string;
  tel: string;
  /** 高德登记的营业时间，可能过时或缺失，只作参考。 */
  openHours: string;
  /** nearby 时为到中心点的直线距离（米）。 */
  distanceMeters?: number;
}

export interface MapLeg {
  from: MapPlace;
  to: MapPlace;
  distanceMeters: number;
  durationSeconds: number;
  /** 驾车时的过路费（元）；步行没有。 */
  tollsYuan?: number;
}

const NEARBY_KINDS: Record<string, { keywords: string; types: string }> = {
  hospital: { keywords: "医院", types: "090100" },
  parking: { keywords: "停车场", types: "150900" },
  restaurant: { keywords: "餐厅", types: "050000" },
  toilet: { keywords: "公共厕所", types: "200300" },
};

const LNGLAT = /^-?\d{1,3}(\.\d+)?,-?\d{1,2}(\.\d+)?$/;

/** 高德把空值写成 [] 或 {}，统一成字符串。 */
function text(value: unknown): string {
  return typeof value === "string" ? value : typeof value === "number" ? String(value) : "";
}

function requireText(value: unknown, name: string, max: number): string {
  const result = typeof value === "string" ? value.trim() : "";
  if (!result) throw new MapError(400, "invalid_request", `缺少 ${name}`);
  if (result.length > max) throw new MapError(400, "invalid_request", `${name} 太长（最多 ${max} 字）`);
  return result;
}

function optionalText(value: unknown, name: string, max: number): string {
  if (value === undefined || value === null || value === "") return "";
  return requireText(value, name, max);
}

function toPlace(poi: Record<string, unknown>): MapPlace {
  const bizExt = poi.biz_ext && typeof poi.biz_ext === "object" ? poi.biz_ext as Record<string, unknown> : {};
  const distance = Number(text(poi.distance));
  return {
    name: text(poi.name),
    address: text(poi.address),
    location: text(poi.location),
    city: text(poi.cityname),
    district: text(poi.adname),
    type: text(poi.type),
    tel: text(poi.tel),
    openHours: text(bizExt.opentime2) || text(bizExt.open_time),
    ...(Number.isFinite(distance) && text(poi.distance) !== "" ? { distanceMeters: distance } : {}),
  };
}

export function createMapService(config: MapConfig, fetchImpl: typeof fetch = fetch) {
  async function call(path: string, params: Record<string, string>): Promise<Record<string, unknown>> {
    if (!config.amapKey) throw new MapError(503, "map_not_configured", "地图服务还没有配置密钥");
    const url = new URL(`${config.upstreamBase}${path}`);
    for (const [key, value] of Object.entries(params)) if (value) url.searchParams.set(key, value);
    url.searchParams.set("key", config.amapKey);
    let response: Response;
    try {
      response = await fetchImpl(url, { signal: AbortSignal.timeout(config.timeoutMs) });
    } catch (error) {
      const timedOut = error instanceof Error && (error.name === "TimeoutError" || error.name === "AbortError");
      throw new MapError(timedOut ? 504 : 502, timedOut ? "map_timeout" : "map_unreachable", timedOut ? "地图服务响应超时" : "连不上地图服务");
    }
    if (!response.ok) throw new MapError(502, "map_upstream_error", "地图服务返回错误", response.status);
    let body: Record<string, unknown>;
    try {
      body = await response.json() as Record<string, unknown>;
    } catch {
      throw new MapError(502, "map_upstream_error", "地图服务返回了无法解析的内容", response.status);
    }
    if (text(body.status) !== "1") {
      const infocode = text(body.infocode);
      // 10001/10009 等是密钥问题，10003/10004 等是配额问题；不把上游原文（可能含密钥线索）回给实例。
      const quota = ["10003", "10004", "10019", "10020", "10021", "10044", "10045"].includes(infocode);
      throw new MapError(quota ? 429 : 502, quota ? "map_quota_exceeded" : "map_upstream_rejected",
        quota ? "地图服务今天的调用额度用完了或请求太频繁" : `地图服务拒绝了请求（代码 ${infocode || "未知"}）`, response.status);
    }
    return body;
  }

  async function searchPlaces(query: string, city: string, limit: number): Promise<MapPlace[]> {
    const body = await call("/v3/place/text", {
      keywords: query, city, citylimit: city ? "true" : "", offset: String(limit), page: "1", extensions: "all",
    });
    const pois = Array.isArray(body.pois) ? body.pois as Record<string, unknown>[] : [];
    return pois.map(toPlace).filter((place) => place.name && LNGLAT.test(place.location));
  }

  /** 把地点名解析成坐标；已经是 "lng,lat" 的原样使用。找不到就报错，不猜。 */
  async function resolve(input: string, city: string): Promise<MapPlace> {
    if (LNGLAT.test(input)) {
      return { name: input, address: "", location: input, city: "", district: "", type: "", tel: "", openHours: "" };
    }
    const [first] = await searchPlaces(input, city, 1);
    if (!first) throw new MapError(404, "place_not_found", `地图上找不到「${input}」${city ? `（${city}）` : ""}。请换一个更完整的名称，或补充所在城市。`);
    return first;
  }

  async function place(input: Record<string, unknown>) {
    const query = requireText(input.query, "query", 80);
    const city = optionalText(input.city, "city", 30);
    const places = await searchPlaces(query, city, 5);
    return { op: "place" as const, query, city, places, audit: `${query}@${city}` };
  }

  async function route(input: Record<string, unknown>) {
    const mode = input.mode === undefined ? "driving" : input.mode;
    if (mode !== "driving" && mode !== "walking") throw new MapError(400, "invalid_request", "mode 只能是 driving 或 walking");
    const city = optionalText(input.city, "city", 30);
    if (!Array.isArray(input.stops) || input.stops.length < 2) throw new MapError(400, "invalid_request", "stops 至少要有 2 个地点");
    if (input.stops.length > config.maxStops) throw new MapError(400, "invalid_request", `stops 最多 ${config.maxStops} 个地点`);
    const names = input.stops.map((stop, index) => requireText(stop, `stops[${index}]`, 80));
    const stops: MapPlace[] = [];
    for (const name of names) stops.push(await resolve(name, city));
    const legs: MapLeg[] = [];
    for (let index = 0; index < stops.length - 1; index += 1) {
      const from = stops[index]!;
      const to = stops[index + 1]!;
      const body = await call(mode === "driving" ? "/v3/direction/driving" : "/v3/direction/walking", {
        origin: from.location, destination: to.location, ...(mode === "driving" ? { strategy: "10", extensions: "base" } : {}),
      });
      const routeNode = body.route && typeof body.route === "object" ? body.route as Record<string, unknown> : {};
      const [path] = Array.isArray(routeNode.paths) ? routeNode.paths as Record<string, unknown>[] : [];
      const distance = Number(text(path?.distance));
      const duration = Number(text(path?.duration));
      if (!path || !Number.isFinite(distance) || !Number.isFinite(duration)) {
        throw new MapError(404, "route_not_found", `算不出从「${from.name}」到「${to.name}」的${mode === "driving" ? "驾车" : "步行"}路线。`);
      }
      const tolls = Number(text(path.tolls));
      legs.push({ from, to, distanceMeters: distance, durationSeconds: duration, ...(mode === "driving" && Number.isFinite(tolls) ? { tollsYuan: tolls } : {}) });
    }
    return {
      op: "route" as const, mode, city, stops, legs,
      totalDistanceMeters: legs.reduce((sum, leg) => sum + leg.distanceMeters, 0),
      totalDurationSeconds: legs.reduce((sum, leg) => sum + leg.durationSeconds, 0),
      basis: mode === "driving" ? "passenger_car" as const : "walking_adult" as const,
      audit: `${mode}:${names.join(">")}@${city}`,
    };
  }

  async function nearby(input: Record<string, unknown>) {
    const kind = typeof input.kind === "string" ? input.kind : "";
    const spec = NEARBY_KINDS[kind];
    if (!spec) throw new MapError(400, "invalid_request", `kind 只能是：${Object.keys(NEARBY_KINDS).join("、")}`);
    const city = optionalText(input.city, "city", 30);
    const radius = input.radius === undefined ? 3000 : Number(input.radius);
    if (!Number.isInteger(radius) || radius < 100 || radius > 20_000) throw new MapError(400, "invalid_request", "radius 要在 100 到 20000 米之间");
    const center = await resolve(requireText(input.center, "center", 80), city);
    const body = await call("/v3/place/around", {
      location: center.location, keywords: spec.keywords, types: spec.types, radius: String(radius), sortrule: "distance", offset: "8", page: "1", extensions: "all",
    });
    const pois = Array.isArray(body.pois) ? body.pois as Record<string, unknown>[] : [];
    return { op: "nearby" as const, kind, radius, center, places: pois.map(toPlace).filter((item) => item.name), audit: `${kind}:${center.name}@${city}` };
  }

  return {
    configured: Boolean(config.amapKey),
    async handle(input: unknown) {
      if (!input || typeof input !== "object" || Array.isArray(input)) throw new MapError(400, "invalid_request", "请求体必须是 JSON 对象");
      const body = input as Record<string, unknown>;
      if (body.op === "place") return place(body);
      if (body.op === "route") return route(body);
      if (body.op === "nearby") return nearby(body);
      throw new MapError(400, "invalid_request", "op 只能是 place、route 或 nearby");
    },
  };
}
