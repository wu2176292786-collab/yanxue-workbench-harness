/**
 * 不透明凭据生成与摘要（TASK-3.2）。
 *
 * 会话 token、邀请码都是高熵随机值，数据库只存它们的 SHA-256 摘要：
 * 数据库泄露时无法直接拿来登录或用邀请码注册。
 */

import { createHash, randomBytes, timingSafeEqual } from "node:crypto";

/** URL 安全、无填充的随机串。默认 32 字节（256 bit）。 */
export function randomToken(bytes = 32): string {
  return randomBytes(bytes).toString("base64url");
}

export function sha256Hex(value: string): string {
  return createHash("sha256").update(value, "utf8").digest("hex");
}

/** 恒定时间比较两个十六进制摘要。非十六进制、奇数长度或长度不同都返回 false。 */
export function safeEqualHex(a: string, b: string): boolean {
  if (a.length !== b.length || a.length % 2 !== 0) return false;
  if (!/^[0-9a-f]+$/i.test(a) || !/^[0-9a-f]+$/i.test(b)) return false;
  try {
    return timingSafeEqual(Buffer.from(a, "hex"), Buffer.from(b, "hex"));
  } catch {
    return false;
  }
}

const CROCKFORD = "0123456789ABCDEFGHJKMNPQRSTVWXYZ";

function crockford(bytes: number): string {
  const buf = randomBytes(bytes);
  let out = "";
  for (const byte of buf) {
    // 每个字节取低 5 位，信息有损；用足够字节数补偿，邀请码不是密码学密钥。
    out += CROCKFORD[byte & 31];
  }
  return out;
}

/**
 * 生成便于口述/抄写的邀请码：YX-XXXX-XXXX-XXXX。
 * 12 个 Crockford 字符 ≈ 60 bit 熵，配合一次性使用足够。
 */
export function generateInviteCode(): string {
  const raw = crockford(12);
  return `YX-${raw.slice(0, 4)}-${raw.slice(4, 8)}-${raw.slice(8, 12)}`;
}

/** 统一邀请码大小写与分隔符，便于用户输入。 */
export function normalizeInviteCode(input: string): string {
  return input.trim().toUpperCase().replace(/[\s_]+/g, "-");
}
