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
 */
export interface WebProxyConfig {
  port: number;
  /** 平台统一令牌；空串表示拒绝所有业务请求（仅 /healthz 可用）。 */
  token: string;
  upstreamBase: string;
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
  return {
    port: num(env, "YX_WEB_PROXY_PORT", 8099, 1, 65_535),
    token,
    upstreamBase,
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
  };
}
