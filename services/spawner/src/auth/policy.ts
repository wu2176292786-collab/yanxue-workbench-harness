/**
 * 用户名与密码策略（TASK-3.2）。
 *
 * 面向研学机构运营人员：规则要能一句话解释清楚，错误提示不能是技术黑话。
 * 密码只做长度 + 常见弱口令下限，不强制大小写/符号组合（NIST SP 800-63B 取向），
 * 强度主要交给 argon2id 与登录限流。
 */

import { AppError } from "../errors.ts";

const USERNAME_PATTERN = /^[a-zA-Z0-9][a-zA-Z0-9_.-]{2,31}$/;

const WEAK_PASSWORDS = new Set([
  "password",
  "password1",
  "password12",
  "1234567890",
  "12345678901",
  "123456789012",
  "qwertyuiop",
  "qwerty123456",
  "abc123456789",
  "iloveyou123",
  "admin123456",
  "yx123456789",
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
    throw new AppError("password_weak", {
      message: `密码至少需要 ${options.minLength} 位。`,
    });
  }
  if (value.length > 128) {
    throw new AppError("password_weak", {
      message: "密码过长，请控制在 128 位以内。",
    });
  }
  const lower = value.toLowerCase();
  if (WEAK_PASSWORDS.has(lower)) {
    throw new AppError("password_weak", {
      message: "这个密码太常见，请换一个不容易被猜到的密码。",
    });
  }
  if (options.username && lower.includes(options.username.toLowerCase())) {
    throw new AppError("password_weak", {
      message: "密码不能包含用户名本身。",
    });
  }
  if (/^(.)\1+$/.test(value)) {
    throw new AppError("password_weak", {
      message: "密码不能是重复的同一个字符。",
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
