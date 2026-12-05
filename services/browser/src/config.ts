/**
 * 内网浏览器服务配置（2026-12-05）。
 *
 * 实例无外网；本服务也只接 tenant-net（internal），自身没有默认路由。
 * 所有页面流量必须经 web-proxy 的 CONNECT 代理出网（YX_BROWSER_PROXY_URL），
 * 代理负责 SSRF 拦截与域名审计。浏览器进程本身不知道公网路由。
 *
 * 环境变量：
 *   YX_BROWSER_PORT            监听端口（默认 8097）
 *   YX_BROWSER_TOKEN           调用令牌（Bearer）；空串表示拒绝所有业务请求
 *   YX_CHROMIUM_PATH           Chromium 可执行文件（默认 /usr/bin/chromium）
 *   YX_BROWSER_PROXY_URL       出网代理（默认 http://172.32.40.12:8098）
 *   YX_BROWSER_PROXY_USER      CONNECT 代理用户名（默认 yx）
 *   YX_BROWSER_PROXY_PASS      CONNECT 代理密码；空串表示不认证
 *   YX_BROWSER_TIMEOUT_MS      单页加载上限（默认 30000）
 *   YX_BROWSER_CONCURRENCY     同时打开的 Chromium 实例数（默认 2）
 *   YX_BROWSER_MAX_QUEUE       排队上限（默认 4）
 *   YX_BROWSER_QUEUE_WAIT_MS   排队等待上限（默认 5000）
 *   YX_BROWSER_MAX_TEXT_CHARS  返回正文上限（默认 200000）
 *   YX_BROWSER_WAIT_MS         导航后额外等待（默认 0，最大 10000）
 *   YX_BROWSER_AUDIT_PATH      审计 JSONL（默认 /var/log/yx-browser/audit.jsonl）
 */
export interface BrowserConfig {
  port: number;
  token: string;
  chromiumPath: string;
  proxyUrl: string | null;
  proxyUser: string | null;
  proxyPass: string | null;
  timeoutMs: number;
  concurrency: number;
  maxQueue: number;
  queueWaitMs: number;
  maxTextChars: number;
  waitMs: number;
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

export function loadConfig(env: Record<string, string | undefined> = process.env): BrowserConfig {
  const proxyUrl = env.YX_BROWSER_PROXY_URL?.trim() ?? "";
  if (proxyUrl && !/^https?:\/\//.test(proxyUrl)) {
    throw new Error("YX_BROWSER_PROXY_URL 必须是 http(s):// 开头的地址");
  }
  return {
    port: num(env, "YX_BROWSER_PORT", 8097, 1, 65_535),
    token: env.YX_BROWSER_TOKEN?.trim() ?? "",
    chromiumPath: str(env, "YX_CHROMIUM_PATH", "/usr/bin/chromium"),
    proxyUrl: proxyUrl || null,
    proxyUser: env.YX_BROWSER_PROXY_USER?.trim() || null,
    proxyPass: env.YX_BROWSER_PROXY_PASS?.trim() || null,
    timeoutMs: num(env, "YX_BROWSER_TIMEOUT_MS", 30_000, 1_000, 120_000),
    concurrency: num(env, "YX_BROWSER_CONCURRENCY", 2, 1, 32),
    maxQueue: num(env, "YX_BROWSER_MAX_QUEUE", 4, 1, 256),
    queueWaitMs: num(env, "YX_BROWSER_QUEUE_WAIT_MS", 5_000, 0, 120_000),
    maxTextChars: num(env, "YX_BROWSER_MAX_TEXT_CHARS", 200_000, 1_000, 2_000_000),
    waitMs: num(env, "YX_BROWSER_WAIT_MS", 0, 0, 10_000),
    auditPath: env.YX_BROWSER_AUDIT_PATH === "" ? null : str(env, "YX_BROWSER_AUDIT_PATH", "/var/log/yx-browser/audit.jsonl"),
  };
}
