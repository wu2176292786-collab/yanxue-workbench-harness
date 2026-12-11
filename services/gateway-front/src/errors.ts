/**
 * Contract §6 error envelope (D4 thin adapter).
 *
 * LiteLLM's failure hook can set status/message/headers but not the JSON
 * `error.code` enum or `details`; auth/budget/RPM rejections bypass hooks
 * entirely (measured in M2). This module owns the single wire shape.
 */

import {
  secondsUntilShanghaiMidnight,
  shanghaiResetAt,
} from "../../image-quota/src/day.ts";

export { secondsUntilShanghaiMidnight, shanghaiResetAt };

export type ErrorCode =
  | "invalid_request"
  | "invalid_api_key"
  | "model_not_allowed"
  | "budget_exhausted"
  | "credits_insufficient"
  | "global_budget_exhausted"
  | "image_quota_exhausted"
  | "rate_limited"
  | "concurrency_limited"
  | "queue_full"
  | "queue_timeout"
  | "upstream_rate_limited"
  | "upstream_error"
  | "upstream_timeout"
  | "image_too_large"
  | "unsupported_media"
  | "content_policy"
  | "internal_error";

export interface ErrorDetails {
  scope?: string;
  limit?: number;
  used?: number;
  remaining?: number;
  reset_at?: string;
  /** `null` suppresses the Retry-After header (e.g. image result unknown). */
  retry_after_seconds?: number | null;
  queue_position?: number;
  /** P1-3：用户可执行动作（retry / wait_until_reset / sign_in_again / ...）。 */
  action?: NextAction;
  /**
   * 400 的细分原因：`unsupported_image_size` = 该模型不接受请求的尺寸/比例；
   * `invalid_parameters` = 其它上游 400。两者都带 `upstream_message`。
   * （app.ts 里还有 image_download_failed / empty_image_data 等既有的 reason 值。）
   */
  reason?: "unsupported_image_size" | "invalid_parameters" | (string & {});
  /** 已脱敏、截断到 200 字的上游原文摘要，会出现在给用户看的 message 里。 */
  upstream_message?: string;
  [key: string]: unknown;
}

/**
 * P1-3：每个错误给一个用户可执行的动作，供前端按动作渲染按钮/文案。
 * 这是向后兼容的新字段——旧客户端忽略它，行为不变。
 */
export type NextAction =
  | "retry"
  | "retry_or_contact_support"
  | "wait_until_reset"
  | "sign_in_again"
  | "edit_and_retry"
  | "recharge";

export interface YxError {
  status: number;
  code: ErrorCode;
  details: ErrorDetails;
}

// P1-3（2026-12-05）：用户可读文案。说人话 + 给下一步；机器码只留在
// error.code / x-yanxue-error-code / 日志里（可观测性不牺牲）。
// 与 deploy/gateway/hooks/yanxue_guard.py 的 FRIENDLY_MESSAGE 保持一致：
// 直接打 litellm 和管理台看到的是那份，经 gateway-front 的租户流量看到这份。
const FRIENDLY: Record<ErrorCode, string> = {
  invalid_request: "请求内容不完整或格式不对，请检查后重试",
  invalid_api_key: "登录状态已失效，请重新登录后再试",
  model_not_allowed: "服务临时不可用，已自动重试，请稍后再试",
  budget_exhausted: "今日成本保护额度已用完，明日 00:00 重置（这是平台成本控制措施，与积分余额无关）",
  credits_insufficient: "积分余额不足，请充值后继续使用",
  global_budget_exhausted: "系统本月总额度已用完，暂时只能查看",
  image_quota_exhausted: "今日生图张数已用完，明日 00:00 重置",
  rate_limited: "请求太频繁，请稍后再试",
  concurrency_limited: "还有任务正在进行，请稍后再试",
  queue_full: "当前排队人数已满，请稍后再试",
  queue_timeout: "当前使用人数较多，请稍候",
  upstream_rate_limited: "模型服务繁忙，请稍后重试",
  upstream_error: "模型服务繁忙，请稍后重试",
  upstream_timeout: "模型服务响应超时，请稍后重试",
  image_too_large: "图片太大，请压缩后再试",
  unsupported_media: "不支持这种图片格式",
  content_policy: "内容没有通过安全审核，请调整后重试",
  internal_error: "服务开小差了，请稍后重试",
};

const NEXT_ACTION: Record<ErrorCode, NextAction> = {
  invalid_request: "edit_and_retry",
  invalid_api_key: "sign_in_again",
  model_not_allowed: "retry",
  budget_exhausted: "wait_until_reset",
  credits_insufficient: "recharge",
  global_budget_exhausted: "wait_until_reset",
  image_quota_exhausted: "wait_until_reset",
  rate_limited: "retry",
  concurrency_limited: "retry",
  queue_full: "retry",
  queue_timeout: "retry",
  upstream_rate_limited: "retry",
  upstream_error: "retry",
  upstream_timeout: "retry",
  image_too_large: "edit_and_retry",
  unsupported_media: "edit_and_retry",
  content_policy: "edit_and_retry",
  internal_error: "retry_or_contact_support",
};

export const RETRYABLE: Partial<Record<ErrorCode, number>> = {
  rate_limited: 1,
  concurrency_limited: 2,
  queue_full: 10,
  queue_timeout: 5,
  upstream_rate_limited: 5,
  upstream_error: 5,
  upstream_timeout: 5,
  internal_error: 5,
  // P0-1 之后这意味着「主模型抖动、已重试并切过备用渠道仍失败」，值得按
  // Retry-After 再试一次；真正的租户模型配置错误很少见，文案同样可行动。
  model_not_allowed: 5,
};

const NATIVE_TYPES: Record<string, ErrorCode> = {
  budget_exceeded: "budget_exhausted",
  throttling_error: "rate_limited",
  rate_limit_error: "rate_limited",
  token_not_found_in_db: "invalid_api_key",
  authentication_error: "invalid_api_key",
  invalid_api_key: "invalid_api_key",
  model_not_found: "model_not_allowed",
  content_policy_violation: "content_policy",
  context_window_exceeded: "invalid_request",
  // 上游「请求本身不合法」的两种类型名（OpenAI 兼容接口与 LiteLLM 都用它们，
  // 生图尺寸被拒时上游返回的正是 bad_request_error）。原来没有映射，400 落到
  // statusFallback 才变成 invalid_request，上游原文在 errorResponse 里被丢掉。
  bad_request_error: "invalid_request",
  invalid_request_error: "invalid_request",
  timeout: "upstream_timeout",
  timeout_error: "upstream_timeout",
  api_connection_error: "upstream_error",
  service_unavailable_error: "upstream_error",
  internal_server_error: "upstream_error",
  api_error: "upstream_error",
};

const ENUM = new Set<string>([
  "invalid_request", "invalid_api_key", "model_not_allowed", "budget_exhausted",
  "credits_insufficient", "global_budget_exhausted", "image_quota_exhausted", "rate_limited",
  "concurrency_limited", "queue_full", "queue_timeout", "upstream_rate_limited",
  "upstream_error", "upstream_timeout", "image_too_large", "unsupported_media",
  "content_policy", "internal_error",
]);

export function isErrorCode(value: string): value is ErrorCode {
  return ENUM.has(value);
}

function nativeMessage(body: unknown): string {
  if (body && typeof body === "object") {
    const error = (body as { error?: unknown }).error;
    if (error && typeof error === "object") {
      const message = (error as { message?: unknown }).message;
      if (typeof message === "string") return message;
    }
    const detail = (body as { detail?: unknown }).detail;
    if (typeof detail === "string") return detail;
  }
  return "";
}

function nativeType(body: unknown): string {
  if (body && typeof body === "object") {
    const error = (body as { error?: unknown }).error;
    if (error && typeof error === "object") {
      const type = (error as { type?: unknown }).type;
      if (typeof type === "string") return type;
    }
  }
  return "";
}

function statusFallback(status: number): ErrorCode {
  if (status === 401) return "invalid_api_key";
  if (status === 403) return "model_not_allowed";
  if (status === 413) return "image_too_large";
  if (status === 415) return "unsupported_media";
  if (status === 429) return "rate_limited";
  if (status === 504) return "upstream_timeout";
  if (status >= 500) return "upstream_error";
  return "invalid_request";
}

export function contractStatus(code: ErrorCode): number {
  switch (code) {
    case "invalid_request": return 400;
    case "invalid_api_key": return 401;
    case "model_not_allowed": return 403;
    case "budget_exhausted": return 422;
    case "credits_insufficient": return 402;
    case "global_budget_exhausted": return 422;
    // D5: budget-class refusals share 422 (image count included). Clients must
    // read error.code: 422 is also content_policy.
    case "image_quota_exhausted": return 422;
    case "rate_limited": return 429;
    case "concurrency_limited": return 429;
    case "queue_full": return 429;
    case "queue_timeout": return 503;
    case "upstream_rate_limited": return 429;
    case "upstream_error": return 502;
    case "upstream_timeout": return 504;
    case "image_too_large": return 413;
    case "unsupported_media": return 415;
    case "content_policy": return 422;
    case "internal_error": return 500;
  }
}

export function requestId(incoming?: string | null): string {
  if (incoming && /^req_[A-Za-z0-9]{26}$/.test(incoming)) return incoming;
  const alphabet = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
  let out = "";
  for (let i = 0; i < 26; i += 1) {
    out += alphabet[Math.floor(Math.random() * alphabet.length)];
  }
  return `req_${out}`;
}

function parseBudgetDetails(message: string): ErrorDetails {
  const details: ErrorDetails = { scope: "user_daily_budget" };
  const used = /Current cost:\s*([0-9.eE+-]+)/.exec(message);
  const limit = /Max budget:\s*([0-9.eE+-]+)/.exec(message);
  if (used) details.used = Number(used[1]);
  if (limit) details.limit = Number(limit[1]);
  if (typeof details.used === "number" && typeof details.limit === "number") {
    details.remaining = Math.max(0, Number((details.limit - details.used).toFixed(8)));
  } else {
    details.remaining = 0;
  }
  return details;
}

/** 上游原文里可能夹着密钥、虚拟钥、内部路径或链接：宁多遮不漏遮。 */
export const UPSTREAM_MESSAGE_MAX = 200;

/**
 * 把上游 400 的原文压成可以给用户看的一句摘要。
 *
 * 与 deploy/gateway/hooks/yanxue_guard.py 的 `_safe_upstream_detail` 是同一套
 * 规则（直接打 litellm 时走那份），两处必须一起改。
 */
export function sanitizeUpstreamMessage(raw: string): string {
  let text = raw.replace(/[\r\n\t]+/g, " ").trim();
  text = text.replace(/https?:\/\/\S+/gi, "[链接]");
  text = text.replace(/\bBearer\s+\S+/gi, "Bearer [已隐去]");
  text = text.replace(/\bsk-[A-Za-z0-9_-]{6,}/g, "[已隐去]");
  text = text.replace(
    /((?:api[_-]?key|token|secret|password|authorization)\s*[:=]\s*)("?)[^\s",;)]+\2/gi,
    "$1[已隐去]",
  );
  // 32 位以上的裸串（虚拟钥、哈希、JWT 段）一律遮掉。
  text = text.replace(/\b[A-Za-z0-9_-]{32,}\b/g, "[已隐去]");
  // 绝对路径（/a/b、/a/b/c/）与 Windows 路径。
  text = text.replace(/(?:\/[A-Za-z0-9._-]+){2,}\/?/g, "[路径]");
  text = text.replace(/\b[A-Za-z]:\\[^\s]+/g, "[路径]");
  text = text.replace(/\s{2,}/g, " ").trim();
  return text.length > UPSTREAM_MESSAGE_MAX ? `${text.slice(0, UPSTREAM_MESSAGE_MAX)}…` : text;
}

/**
 * 上游 400 是「这个尺寸/比例不行」还是别的参数问题。
 * 命中的是 MiniMax 生图实测的两种原文：aspect ratio must be within 1:3 and 3:1、
 * area must be between …；也覆盖其它供应商常见的尺寸措辞。
 */
export function classifyInvalidRequest(message: string): "unsupported_image_size" | "invalid_parameters" {
  const sizeRelated =
    /aspect\s*ratio|area\s+must\s+be|\bsize\b[^。]{0,60}(must|invalid|unsupported|not\s+supported|between|range|exceed)|(invalid|unsupported|not\s+supported)[^。]{0,60}\b(size|resolution|dimensions?)\b|\b(size|resolution|dimensions?)\b[^。]{0,40}\d+\s*[x×]\s*\d+|宽高比|尺寸|分辨率/i;
  return sizeRelated.test(message) ? "unsupported_image_size" : "invalid_parameters";
}

/** 给用户看的整句：能说清是尺寸/比例被拒时直说，否则在通用文案后面附上游原因。 */
function friendlyMessage(err: YxError): string {
  const base = FRIENDLY[err.code];
  const upstream = typeof err.details.upstream_message === "string" ? err.details.upstream_message : "";
  if (!upstream) return base;
  if (err.code === "invalid_request" && err.details.reason === "unsupported_image_size") {
    return `该模型不支持这个尺寸/比例：${upstream}`;
  }
  return `${base}（上游原因：${upstream}）`;
}

/** Maps any upstream non-2xx to the contract error. */
export function normalizeUpstreamError(
  status: number,
  body: unknown,
  retryAfterHeader?: string | null,
): YxError {
  const message = nativeMessage(body);
  const type = nativeType(body);
  let code: ErrorCode | null = null;

  const tagged = /\[YX:([a-z_]+)\]/.exec(message);
  if (tagged && isErrorCode(tagged[1]!)) code = tagged[1]!;
  if (!code && NATIVE_TYPES[type]) code = NATIVE_TYPES[type]!;
  if (!code && /budget has been exceeded/i.test(message)) code = "budget_exhausted";
  if (!code && /rate limit/i.test(message)) code = "rate_limited";
  if (!code) code = statusFallback(status);

  const details: ErrorDetails = {};
  if (code === "budget_exhausted") {
    Object.assign(details, parseBudgetDetails(message));
    details.retry_after_seconds = secondsUntilShanghaiMidnight();
    details.reset_at = shanghaiResetAt();
  }
  if (code === "rate_limited" || code === "upstream_rate_limited") {
    const retry = Number(retryAfterHeader ?? "");
    details.scope = "rpm";
    details.retry_after_seconds = Number.isFinite(retry) && retry > 0 ? retry : (RETRYABLE[code] ?? 5);
  }
  if (code === "model_not_allowed") {
    details.scope = "model_whitelist";
    const model = /model=([^\s,)]+)/.exec(message);
    if (model) details.model = model[1];
  }
  // 上游 400：把被吞掉的原因带出来。带 [YX:…] 标记的是我们自己（litellm 钩子）
  // 生成的文案，已经说过人话了，不再包一层。
  if (code === "invalid_request" && status === 400 && !tagged) {
    const upstream = sanitizeUpstreamMessage(message);
    if (upstream) {
      details.reason = classifyInvalidRequest(message);
      details.upstream_message = upstream;
    }
  }
  // P1-3：所有错误都带一个用户可执行的动作；技术细节（code/scope/model/
  // request_id）仍完整保留在 details 与响应头里，供日志与客服定位。
  details.action = NEXT_ACTION[code];

  return { status: contractStatus(code), code, details };
}

export function errorResponse(
  err: YxError,
  id: string,
): { status: number; headers: Record<string, string>; body: string } {
  const explicitRetry = err.details.retry_after_seconds;
  const retry = explicitRetry === null
    ? undefined
    : (explicitRetry ?? RETRYABLE[err.code]);
  const headers: Record<string, string> = {
    "content-type": "application/json; charset=utf-8",
    "x-yanxue-error-code": err.code,
    "x-request-id": id,
  };
  if (retry !== undefined) headers["retry-after"] = String(retry);
  // 每条错误都带 action（直接构造的错误也补上），旧客户端忽略该字段。
  const details: ErrorDetails = { ...err.details, action: err.details.action ?? NEXT_ACTION[err.code] };
  const body = JSON.stringify({
    error: {
      message: `[YX:${err.code}] ${friendlyMessage(err)}`,
      type: "yanxue_gateway_error",
      code: err.code,
      param: null,
      request_id: id,
      details,
    },
  });
  return { status: err.status, headers, body };
}
