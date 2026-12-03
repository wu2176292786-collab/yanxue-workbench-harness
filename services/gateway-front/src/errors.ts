/**
 * Contract §6 error envelope (D4 thin adapter).
 *
 * LiteLLM's failure hook can set status/message/headers but not the JSON
 * `error.code` enum or `details`; auth/budget/RPM rejections bypass hooks
 * entirely (measured in M2). This module owns the single wire shape.
 */

export type ErrorCode =
  | "invalid_request"
  | "invalid_api_key"
  | "model_not_allowed"
  | "budget_exhausted"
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
  retry_after_seconds?: number;
  queue_position?: number;
  [key: string]: unknown;
}

export interface YxError {
  status: number;
  code: ErrorCode;
  details: ErrorDetails;
}

const FRIENDLY: Record<ErrorCode, string> = {
  invalid_request: "请求内容不完整或格式不对，请检查后重试",
  invalid_api_key: "登录凭据已失效，请重新登录",
  model_not_allowed: "当前账号没有使用该模型的权限",
  budget_exhausted: "今日额度已用完，明日 00:00 重置",
  global_budget_exhausted: "系统本月总额度已用完，暂时只能查看",
  image_quota_exhausted: "今日生图张数已用完，明日 00:00 重置",
  rate_limited: "请求太频繁，请稍后再试",
  concurrency_limited: "还有任务正在进行，请稍后再试",
  queue_full: "当前排队人数已满，请稍后再试",
  queue_timeout: "排队时间过长，请稍后再试",
  upstream_rate_limited: "模型服务繁忙，请稍后再试",
  upstream_error: "模型服务暂时不可用，请稍后再试",
  upstream_timeout: "模型服务响应超时，请稍后再试",
  image_too_large: "图片太大，请压缩后再试",
  unsupported_media: "不支持这种图片格式",
  content_policy: "内容不符合模型服务的使用规范",
  internal_error: "服务出现异常，请稍后再试",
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
  timeout: "upstream_timeout",
  timeout_error: "upstream_timeout",
  api_connection_error: "upstream_error",
  service_unavailable_error: "upstream_error",
  internal_server_error: "upstream_error",
  api_error: "upstream_error",
};

const ENUM = new Set<string>([
  "invalid_request", "invalid_api_key", "model_not_allowed", "budget_exhausted",
  "global_budget_exhausted", "image_quota_exhausted", "rate_limited",
  "concurrency_limited", "queue_full", "queue_timeout", "upstream_rate_limited",
  "upstream_error", "upstream_timeout", "image_too_large", "unsupported_media",
  "content_policy", "internal_error",
]);

export function isErrorCode(value: string): value is ErrorCode {
  return ENUM.has(value);
}

export function secondsUntilShanghaiMidnight(now = new Date()): number {
  const shanghaiMs = now.getTime() + 8 * 3600_000;
  const shanghai = new Date(shanghaiMs);
  const nextMidnightUtc = Date.UTC(
    shanghai.getUTCFullYear(),
    shanghai.getUTCMonth(),
    shanghai.getUTCDate() + 1,
  );
  const nextMidnight = new Date(nextMidnightUtc - 8 * 3600_000);
  return Math.max(1, Math.ceil((nextMidnight.getTime() - now.getTime()) / 1000));
}

export function shanghaiResetAt(now = new Date()): string {
  const seconds = secondsUntilShanghaiMidnight(now);
  return new Date(now.getTime() + seconds * 1000).toISOString();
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
  if (status === 402) return "image_quota_exhausted";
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
    case "global_budget_exhausted": return 422;
    case "image_quota_exhausted": return 402;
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

  return { status: contractStatus(code), code, details };
}

export function errorResponse(
  err: YxError,
  id: string,
): { status: number; headers: Record<string, string>; body: string } {
  const retry = err.details.retry_after_seconds ?? RETRYABLE[err.code];
  const headers: Record<string, string> = {
    "content-type": "application/json; charset=utf-8",
    "x-yanxue-error-code": err.code,
    "x-request-id": id,
  };
  if (retry !== undefined) headers["retry-after"] = String(retry);
  const body = JSON.stringify({
    error: {
      message: `[YX:${err.code}] ${FRIENDLY[err.code]}`,
      type: "yanxue_gateway_error",
      code: err.code,
      param: null,
      request_id: id,
      details: err.details,
    },
  });
  return { status: err.status, headers, body };
}
