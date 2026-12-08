/**
 * 内网 web 代理配置（2026-12-05）。
 *
 * 实例无外网、无上游密钥。本服务部署在网关侧（tenant-net + egress-net），
 * 持有 DeepSeek Search / Fetch API 的密钥，把插件调用转发到外网。
 *
 * 环境变量：
 *   YX_WEB_PROXY_PORT             监听端口（默认 8099）
 *   YX_WEB_PROXY_TOKEN            实例侧平台统一令牌（Bearer / x-api-key）
 *   DEEPSEEK_API_KEY              上游密钥；只存在 /etc/yx/，绝不进实例
 *   YX_SEARCH_UPSTREAM_BASE       上游基址（默认 https://api.deepseek.com/v1/tools）
 *   YX_WEB_PROXY_AUDIT_PATH       审计 JSONL（默认 /var/log/yx-web-proxy/audit.jsonl）
 *   YX_MAP_AMAP_KEY               高德 Web 服务密钥；只存在 /etc/yx/，绝不进实例。空 = 地图接口返回 503
 *   YX_MAP_UPSTREAM_BASE          地图上游基址（默认 https://restapi.amap.com）
 */
export interface WebProxyConfig {
  port: number;
  /** 平台统一令牌；空串表示拒绝所有业务请求（仅 /healthz 可用）。 */
  token: string;
  upstreamBase: string;
  ragBase: string;
  /** 上游密钥；空串表示未配置，业务请求返回 503。 */
  upstreamKey: string;
  searchTimeoutMs: number;
  fetchTimeoutMs: number;
  maxCount: number;
  maxSearchQueryChars: number;
  maxFetchUrlLength: number;
  maxBodyBytes: number;
  maxUpstreamBytes: number;
  /** 每个实例 IP 每分钟最多请求数。 */
  rpmPerClient: number;
  /** 同时进行的上游请求上限。 */
  globalConcurrency: number;
  /** null = 只写 stdout。 */
  auditPath: string | null;
  /** 浏览器服务是否启用（web-proxy 调用 yx-browser）。 */
  browserEnabled: boolean;
  /** 验证墙冷却的 Redis（redis://host:6379/2）；空串=进程内存态（降级）。 */
  redisUrl: string;
  /** 浏览器服务基址（tenant-net 固定地址）。 */
  browserBase: string;
  /** 调用浏览器服务的令牌；只在本进程环境。 */
  browserToken: string;
  /** 浏览器专用 CONNECT 代理端口；0 = 不启动。 */
  browserProxyPort: number;
  /** CONNECT 代理用户名/密码（Chromium 通过 page.authenticate 发送）。 */
  browserProxyUser: string;
  browserProxyToken: string;
  /** 同时进行的浏览器请求上限。 */
  browserConcurrency: number;
  /** 单页加载上限。 */
  browserTimeoutMs: number;
  /** 轻量抓取正文低于该长度时自动改走浏览器。 */
  browserFallbackMinChars: number;
  /** 浏览器返回正文上限。 */
  browserMaxTextChars: number;
  /** CONNECT 代理允许的目标端口。 */
  browserAllowedPorts: number[];
  /** 同时打开的 CONNECT 隧道上限。 */
  browserMaxTunnels: number;
  /** 高德 Web 服务密钥；空串表示未配置，地图请求返回 503。 */
  mapAmapKey: string;
  mapUpstreamBase: string;
  mapTimeoutMs: number;
  /** 一次路线查询最多几个地点。 */
  mapMaxStops: number;
}

function num(env: Record<string, string | undefined>, name: string, fallback: number, min: number, max: number): number {
  const raw = env[name]?.trim();
  if (!raw) return fallback;
  const value = Number(raw);
  if (!Number.isFinite(value) || value < min || value > max) {
    throw new Error(`${name} 必须是 ${min}–${max} 之间的数字`);
  }
  return value;
}

function str(env: Record<string, string | undefined>, name: string, fallback: string): string {
  return env[name]?.trim() || fallback;
}

export function loadConfig(env: Record<string, string | undefined> = process.env): WebProxyConfig {
  const token = env.YX_WEB_PROXY_TOKEN?.trim() ?? "";
  const upstreamBase = str(env, "YX_SEARCH_UPSTREAM_BASE", "https://api.deepseek.com/v1/tools").replace(/\/+$/, "");
  if (!/^https?:\/\//.test(upstreamBase)) {
    throw new Error("YX_SEARCH_UPSTREAM_BASE 必须是 http(s):// 开头的地址");
  }
  const mapUpstreamBase = str(env, "YX_MAP_UPSTREAM_BASE", "https://restapi.amap.com").replace(/\/+$/, "");
  if (!/^https?:\/\//.test(mapUpstreamBase)) {
    throw new Error("YX_MAP_UPSTREAM_BASE 必须是 http(s):// 开头的地址");
  }
  return {
    port: num(env, "YX_WEB_PROXY_PORT", 8099, 1, 65_535),
    token,
    upstreamBase,
  ragBase: str(env, "YX_RAG_UPSTREAM_BASE", "https://rag.dntai.online").replace(/\/+$/, ""),
    upstreamKey: env.DEEPSEEK_API_KEY?.trim() ?? "",
    searchTimeoutMs: num(env, "YX_WEB_PROXY_SEARCH_TIMEOUT_MS", 15_000, 1_000, 120_000),
    fetchTimeoutMs: num(env, "YX_WEB_PROXY_FETCH_TIMEOUT_MS", 30_000, 1_000, 120_000),
    maxCount: num(env, "YX_WEB_PROXY_MAX_COUNT", 20, 1, 50),
    maxSearchQueryChars: num(env, "YX_WEB_PROXY_MAX_QUERY_CHARS", 512, 1, 4_096),
    maxFetchUrlLength: num(env, "YX_WEB_PROXY_MAX_URL_LENGTH", 2_048, 32, 8_192),
    maxBodyBytes: num(env, "YX_WEB_PROXY_MAX_BODY_BYTES", 32 * 1_024, 1_024, 1_048_576),
    maxUpstreamBytes: num(env, "YX_WEB_PROXY_MAX_UPSTREAM_BYTES", 5 * 1_024 * 1_024, 65_536, 32 * 1_024 * 1_024),
    rpmPerClient: num(env, "YX_WEB_PROXY_RPM", 120, 1, 100_000),
    globalConcurrency: num(env, "YX_WEB_PROXY_CONCURRENCY", 16, 1, 1_000),
    auditPath: env.YX_WEB_PROXY_AUDIT_PATH === "" ? null : str(env, "YX_WEB_PROXY_AUDIT_PATH", "/var/log/yx-web-proxy/audit.jsonl"),
    browserEnabled: env.YX_BROWSER_ENABLED === "1" || env.YX_BROWSER_ENABLED === "true",
    redisUrl: env.YX_REDIS_URL?.trim() ?? "",
    browserBase: str(env, "YX_BROWSER_BASE", "http://172.32.40.13:8097").replace(/\/+$/, ""),
    browserToken: env.YX_BROWSER_TOKEN?.trim() ?? "",
    browserProxyPort: num(env, "YX_BROWSER_PROXY_PORT", 8098, 0, 65_535),
    browserProxyUser: str(env, "YX_BROWSER_PROXY_USER", "yx"),
    browserProxyToken: env.YX_BROWSER_PROXY_TOKEN?.trim() ?? "",
    browserConcurrency: num(env, "YX_BROWSER_CONCURRENCY", 2, 1, 32),
    browserTimeoutMs: num(env, "YX_BROWSER_TIMEOUT_MS", 30_000, 1_000, 120_000),
    browserFallbackMinChars: num(env, "YX_BROWSER_FALLBACK_MIN_CHARS", 300, 0, 100_000),
    browserMaxTextChars: num(env, "YX_BROWSER_MAX_TEXT_CHARS", 200_000, 1_000, 2_000_000),
    browserAllowedPorts: (env.YX_BROWSER_ALLOWED_PORTS ?? "80,443,8080,8443")
      .split(",")
      .map((item) => Number(item.trim()))
      .filter((item) => Number.isInteger(item) && item > 0 && item <= 65_535),
    browserMaxTunnels: num(env, "YX_BROWSER_MAX_TUNNELS", 64, 1, 1_024),
    mapAmapKey: env.YX_MAP_AMAP_KEY?.trim() ?? "",
    mapUpstreamBase,
    mapTimeoutMs: num(env, "YX_MAP_TIMEOUT_MS", 8_000, 1_000, 60_000),
    mapMaxStops: num(env, "YX_MAP_MAX_STOPS", 10, 2, 20),
  };
}
