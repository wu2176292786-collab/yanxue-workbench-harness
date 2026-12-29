/**
 * 对外错误信封（TASK-3.1/3.2）。
 *
 * 形状固定为 `{ error: { code, message } }`；`message` 是给研学机构运营人员看的
 * 中文提示，不包含堆栈、SQL、密钥或内部标识。`code` 供前端/代理判分支。
 */

export type ErrorCode =
  | "invalid_request"
  | "revision_conflict"
  | "invalid_credentials"
  | "unauthenticated"
  | "forbidden"
  | "not_found"
  | "rate_limited"
  | "account_disabled"
  | "invite_invalid"
  | "invite_expired"
  | "invite_exhausted"
  | "username_taken"
  | "password_weak"
  | "password_too_short"
  | "password_too_long"
  | "password_too_common"
  | "password_contains_username"
  | "password_repeated"
  | "payload_too_large"
  | "unsupported_media_type"
  | "service_unavailable"
  | "quota_exceeded"
  | "insufficient_credits"
  | "internal_error"
  | "budget_insufficient"
  | "reservation_not_found";

const STATUS_BY_CODE: Record<ErrorCode, number> = {
  invalid_request: 400,
  revision_conflict: 409,
  invalid_credentials: 401,
  unauthenticated: 401,
  forbidden: 403,
  not_found: 404,
  rate_limited: 429,
  account_disabled: 403,
  invite_invalid: 400,
  invite_expired: 400,
  invite_exhausted: 400,
  username_taken: 409,
  password_weak: 400,
  password_too_short: 400,
  password_too_long: 400,
  password_too_common: 400,
  password_contains_username: 400,
  password_repeated: 400,
  payload_too_large: 413,
  unsupported_media_type: 415,
  service_unavailable: 503,
  quota_exceeded: 429,
  insufficient_credits: 402,
  internal_error: 500,
  budget_insufficient: 409,
  reservation_not_found: 404,
};

const DEFAULT_MESSAGES: Record<ErrorCode, string> = {
  invalid_request: "请求内容不完整或格式不正确，请检查后重试。",
  revision_conflict: "版本或请求编号冲突，请先核对当前状态和原请求回执。",
  invalid_credentials: "账号或密码不正确。",
  unauthenticated: "登录状态已失效，请重新登录。",
  forbidden: "没有权限执行该操作。",
  not_found: "没有找到对应的内容。",
  rate_limited: "尝试次数过多，请稍后再试。",
  account_disabled: "该账号已被停用，请联系管理员。",
  invite_invalid: "邀请码无效，请确认后重试。",
  invite_expired: "邀请码已过期，请联系管理员重新获取。",
  invite_exhausted: "邀请码已被使用，请联系管理员重新获取。",
  username_taken: "该用户名已被使用，请换一个。",
  password_weak: "密码强度不足，请换一个更长的密码。",
  password_too_short: "密码太短了，请至少输入 6 位。",
  password_too_long: "密码太长了，请控制在 128 位以内。",
  password_too_common: "这个密码太常见了，换一个不容易被猜到的吧。",
  password_contains_username: "密码里不能包含你的用户名，换一个吧。",
  password_repeated: "密码不能是同一个字符重复输入。",
  payload_too_large: "提交的内容过大。",
  unsupported_media_type: "提交的数据格式不受支持。",
  service_unavailable: "服务暂时不可用，请稍后再试。",
  quota_exceeded: "已超出当日额度，请明天再试。",
  insufficient_credits: "积分不足，请先充值。",
  internal_error: "服务出现异常，请稍后再试。",
  budget_insufficient: "积分余额不足，请减少本次任务规模后重试。",
  reservation_not_found: "预算预留已失效，请重新发起任务。",
};

export class AppError extends Error {
  readonly code: ErrorCode;
  readonly status: number;
  /** 可选的对外字段（不回显用户输入，只放安全枚举/时间）。 */
  readonly details: Record<string, unknown>;

  constructor(code: ErrorCode, options?: { message?: string; details?: Record<string, unknown> }) {
    super(options?.message ?? DEFAULT_MESSAGES[code]);
    this.name = "AppError";
    this.code = code;
    this.status = STATUS_BY_CODE[code];
    this.details = options?.details ?? {};
  }
}

export function isAppError(value: unknown): value is AppError {
  if (value instanceof AppError) return true;
  if (!value || typeof value !== "object") return false;
  const candidate = value as { name?: unknown; code?: unknown; status?: unknown };
  return candidate.name === "AppError" && typeof candidate.code === "string" && typeof candidate.status === "number";
}

export function errorBody(error: AppError): {
  error: { code: ErrorCode; message: string; details?: Record<string, unknown> };
} {
  const base: { code: ErrorCode; message: string; details?: Record<string, unknown> } = {
    code: error.code,
    message: error.message,
  };
  if (Object.keys(error.details).length > 0) base.details = error.details;
  return { error: base };
}
