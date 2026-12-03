/**
 * 统一日志脱敏（TASK-4.3）。
 *
 * 三个服务（spawner / gateway-front / image-quota）共用这一份实现，保证
 * 「同一条敏感信息在任何服务的日志里都以同样的方式消失」。规则分两层：
 *
 * 1. 结构层 `redactValue`：按字段名（token / cookie / password / api_key …）
 *    把值整体替换为 `[REDACTED]`，对象与数组递归处理，不打印原文。
 * 2. 文本层 `redactText`：对已经拼好的字符串再扫一遍，覆盖「值混在消息里」
 *    的情况——Bearer 头、Cookie、`sk-…` 虚拟密钥、JWT、手机号、身份证号、
 *    邮箱，以及 `key=value` / JSON 形式出现的敏感字段。
 *
 * 设计约束：
 * - 宁可多遮，不可漏遮；被遮掉的内容只影响排障细节，不影响定位问题；
 * - 不修改任何审计字段语义（TASK-3.6 依赖审计 metadata「无 PII」契约）；
 * - 纯函数、无依赖，便于三个服务直接相对路径引用。
 */

import { createHash } from "node:crypto";

export const REDACTED = "[REDACTED]";

/** 字段名精确匹配：结构层直接遮值。 */
const SENSITIVE_NAMES = new Set([
  "password",
  "passwd",
  "pwd",
  "pass",
  "secret",
  "client_secret",
  "clientsecret",
  "token",
  "access_token",
  "accesstoken",
  "refresh_token",
  "refreshtoken",
  "id_token",
  "idtoken",
  "api_key",
  "apikey",
  "api-key",
  "key",
  "x-api-key",
  "authorization",
  "auth",
  "cookie",
  "set-cookie",
  "session",
  "sessionid",
  "session_id",
  "credential",
  "credentials",
  "virtual_key",
  "virtualkey",
  "private_key",
  "privatekey",
  "signature",
  "sig",
  "tenant_token",
  "launch_token",
]);

/** 字段名后缀匹配：覆盖 MINIMAX_CN_API_KEY、YX_TENANT_TOKEN 这类前缀命名。 */
const SENSITIVE_SUFFIX = /(?:^|_)(?:password|passwd|pwd|secret|token|api_key|apikey|virtual_key|credential|private_key)$/i;

export function isSensitiveName(name: string): boolean {
  const normalized = name.replace(/[^A-Za-z0-9_-]/g, "").toLowerCase();
  if (!normalized) return false;
  if (SENSITIVE_NAMES.has(normalized)) return true;
  if (SENSITIVE_SUFFIX.test(normalized)) return true;
  // 已知会在实例 env / 部署配置里出现的具体名字。
  return (
    normalized === "minimax_cn_api_key" ||
    normalized === "dsh_image_gen_openai_compat_key" ||
    normalized === "litellm_master_key" ||
    normalized === "openai_api_key" ||
    normalized === "anthropic_api_key"
  );
}

/** 稳定指纹：需要关联同一个密钥/请求，但不允许落明文时使用。 */
export function fingerprint(value: string): string {
  return createHash("sha256").update(value).digest("hex").slice(0, 12);
}

const BEARER = /\bBearer\s+[A-Za-z0-9._~+/-]{8,}=*/gi;
const JWT = /\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\b/g;
const VIRTUAL_KEY = /\bsk-[A-Za-z0-9][A-Za-z0-9_-]{7,}\b/g;
// Cookie 头由 `name=value` 对组成（`;` 分隔）；遇到下一个 `key:` / `key=` 字段
// 就停，避免把同一行后面的日志一起吞掉。
const COOKIE_HEADER =
  /((?:^|[\s,;])(?:set-)?cookie\s*[:=]\s*)(?:[^\s;=]+=[^\s;]*(?:;\s*)?)+/gi;
// JSON / key=value 中的敏感字段。前缀允许引号与分隔符，值到空白或常见分隔符为止。
const KEY_VALUE =
  /(^|[\s,{;(\[?&])"?([A-Za-z_][A-Za-z0-9_.-]{0,64})"?(\s*[:=]\s*)"?([^\s"'&,;}\[\])]+)/g;
// 18 位居民身份证号（含出生日期结构），前后不能是字母数字。
const CN_ID = /(?<![0-9A-Za-z])[1-9]\d{5}(?:19|20)\d{2}(?:0[1-9]|1[0-2])(?:0[1-9]|[12]\d|3[01])\d{3}[\dXx](?![0-9A-Za-z])/g;
// 中国大陆手机号。
const CN_MOBILE = /(?<!\d)1[3-9]\d{9}(?!\d)/g;
const EMAIL = /\b([A-Za-z0-9._%+-])[A-Za-z0-9._%+-]*(@[A-Za-z0-9.-]+\.[A-Za-z]{2,})\b/g;

function maskMobile(mobile: string): string {
  return `${mobile.slice(0, 3)}****${mobile.slice(7)}`;
}

function maskEmail(_match: string, first: string, domain: string): string {
  return `${first}***${domain}`;
}

/** 对任意字符串做脱敏；幂等（已遮过的内容不会再次变化）。 */
export function redactText(input: string): string {
  if (!input) return input;
  let text = input;
  text = text.replace(BEARER, `Bearer ${REDACTED}`);
  text = text.replace(JWT, REDACTED);
  text = text.replace(VIRTUAL_KEY, `${REDACTED}_KEY`);
  text = text.replace(COOKIE_HEADER, `$1${REDACTED}`);
  text = text.replace(KEY_VALUE, (match, _prefix, name, _separator, value) => {
    // 已经遮过的值（含占位符被截断的情形）不再处理，保持幂等。
    if (!isSensitiveName(name) || value === REDACTED || value.startsWith("[REDACTED")) {
      return match;
    }
    // 保留原 match 的引号/分隔符，只把值换成占位符。
    return `${match.slice(0, match.length - value.length)}${REDACTED}`;
  });
  text = text.replace(CN_ID, "[REDACTED_ID]");
  text = text.replace(CN_MOBILE, (mobile) => maskMobile(mobile));
  text = text.replace(EMAIL, maskEmail);
  return text;
}

/**
 * 结构层脱敏：对象按字段名遮值，数组逐项递归，字符串走 `redactText`。
 * 循环引用与过深结构会被截断，避免日志本身把进程拖垮。
 */
export function redactValue(value: unknown, depth = 0, seen?: WeakSet<object>): unknown {
  if (value === null || value === undefined) return value;
  if (typeof value === "string") return redactText(value);
  if (typeof value === "number" || typeof value === "boolean" || typeof value === "bigint") {
    return value;
  }
  if (typeof value === "function" || typeof value === "symbol") return "[VALUE]";
  if (value instanceof Error) {
    return { name: value.name, message: redactText(value.message) };
  }
  if (depth >= 6) return "[DEPTH_LIMIT]";

  const seenSet = seen ?? new WeakSet<object>();
  if (typeof value === "object") {
    if (seenSet.has(value)) return "[CIRCULAR]";
    seenSet.add(value);
  }

  if (Array.isArray(value)) {
    return value.slice(0, 100).map((item) => redactValue(item, depth + 1, seenSet));
  }

  const output: Record<string, unknown> = {};
  for (const [key, item] of Object.entries(value as Record<string, unknown>)) {
    if (isSensitiveName(key)) {
      output[key] = REDACTED;
      continue;
    }
    output[key] = redactValue(item, depth + 1, seenSet);
  }
  return output;
}

/** 结构化事件 → 单行 JSON（已脱敏）。 */
export function redactEvent(event: Record<string, unknown>): string {
  return JSON.stringify(redactValue(event));
}

/**
 * URL 只保留路径与「脱敏后的」查询串：路径本身不打印 query 原文，
 * 避免 `?token=…` / `?phone=…` 这类常见写法落盘。
 */
export function redactUrl(rawUrl: string | undefined, base = "http://log.local"): string {
  if (!rawUrl) return "/";
  let parsed: URL;
  try {
    parsed = new URL(rawUrl, base);
  } catch {
    return redactText(rawUrl.split("?")[0] ?? "/");
  }
  const pairs: string[] = [];
  for (const [name, value] of parsed.searchParams) {
    // 敏感参数直接写占位符，不做百分号编码，便于在日志里一眼认出。
    pairs.push(isSensitiveName(name)
      ? `${encodeURIComponent(name)}=${REDACTED}`
      : `${encodeURIComponent(name)}=${encodeURIComponent(redactText(value))}`);
  }
  return pairs.length > 0 ? `${parsed.pathname}?${pairs.join("&")}` : parsed.pathname;
}

export type LogSink = (line: string) => void;

/**
 * 包装任意日志 sink：写入前统一过一遍 `redactText`。
 * 默认输出到 stdout（错误行仍由调用方决定走 stderr）。
 */
export function createRedactingLogger(sink: LogSink = (line) => console.log(line)): LogSink {
  return (line: string) => sink(redactText(line));
}

/** 供测试与三个服务共用的最小日志接口。 */
export interface SafeLogger {
  (line: string): void;
  event(event: Record<string, unknown>): void;
}

export function createSafeLogger(sink: LogSink = (line) => console.log(line)): SafeLogger {
  const write: SafeLogger = ((line: string) => sink(redactText(line))) as SafeLogger;
  write.event = (event: Record<string, unknown>) => sink(redactEvent(event));
  return write;
}
