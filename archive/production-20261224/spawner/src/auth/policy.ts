/**
 * 用户名与密码策略（TASK-3.2；2026-12-04 放宽）。
 *
 * 面向研学机构运营人员：规则要能一句话解释清楚，错误提示不能是技术黑话。
 * 密码只做长度 + 常见弱口令下限，不强制大小写/符号组合（NIST SP 800-63B 取向），
 * 强度主要交给 argon2 与登录限流。
 *
 * 放宽后的规则（老板拍板）：
 * - 最短 6 位（默认值，可由 YX_PASSWORD_MIN_LENGTH 调整，最低 6）；
 * - 弱口令黑名单只保留真正高危的一小批（123456 之类），不再误伤普通密码；
 * - 密码不能包含自己的用户名；
 * - 拒绝时按具体原因给出不同错误码与提示，不再笼统说「强度不足」。
 */

import { AppError } from "../errors.ts";

const USERNAME_PATTERN = /^[a-zA-Z0-9][a-zA-Z0-9_.-]{2,31}$/;

/**
 * 只保留最容易被第一时间猜中的一小批，避免把普通但可用的密码误判为弱口令。
 * 判断用小写比较。
 */
const WEAK_PASSWORDS = new Set([
  "123456",
  "12345678",
  "123456789",
  "1234567890",
  "qwerty",
  "password",
  "111111",
  "000000",
  "abc123",
  "iloveyou",
]);

/** 返回规范化（小写）后的用户名；不合法抛 AppError。 */
export function normalizeAndValidateUsername(input: unknown): string {
  if (typeof input !== "string") throw new AppError("invalid_request");
  const trimmed = input.trim();
  if (!USERNAME_PATTERN.test(trimmed)) {
    throw new AppError("invalid_request", {
      message: "用户名需为 3–32 位，以字母或数字开头，可包含字母、数字、下划线、点和短横线。",
    });
  }
  return trimmed.toLowerCase();
}

export function validatePassword(
  input: unknown,
  options: { minLength: number; username?: string },
): string {
  if (typeof input !== "string") throw new AppError("invalid_request");
  const value = input;
  if (value.length < options.minLength) {
    throw new AppError("password_too_short", {
      message: `密码太短了，请至少输入 ${options.minLength} 位。`,
    });
  }
  if (value.length > 128) {
    throw new AppError("password_too_long", {
      message: "密码太长了，请控制在 128 位以内。",
    });
  }
  const lower = value.toLowerCase();
  if (WEAK_PASSWORDS.has(lower)) {
    throw new AppError("password_too_common", {
      message: "这个密码太常见了，换一个不容易被猜到的吧。",
    });
  }
  if (options.username && lower.includes(options.username.toLowerCase())) {
    throw new AppError("password_contains_username", {
      message: "密码里不能包含你的用户名，换一个吧。",
    });
  }
  if (/^(.)\1+$/.test(value)) {
    throw new AppError("password_repeated", {
      message: "密码不能是同一个字符重复输入。",
    });
  }
  return value;
}

/** 展示名：可空，最长 64 字符，去掉控制字符。 */
export function normalizeDisplayName(input: unknown): string | null {
  if (input === undefined || input === null || input === "") return null;
  if (typeof input !== "string") throw new AppError("invalid_request");
  const cleaned = input.replace(/[\u0000-\u001f\u007f]/g, "").trim();
  if (cleaned.length === 0) return null;
  if (cleaned.length > 64) {
    throw new AppError("invalid_request", { message: "称呼过长，请控制在 64 个字符以内。" });
  }
  return cleaned;
}
