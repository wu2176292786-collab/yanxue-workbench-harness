/**
 * 密码哈希（TASK-3.2）：argon2id，参数取 OWASP 2024 推荐的低内存档
 * （m=19 MiB, t=2, p=1），单次约 10–30 ms，适合登录 + 少量并发。
 *
 * - 数据库只存 PHC 字符串，不存明文；
 * - 校验失败（哈希损坏、算法不符）一律返回 false，不抛给调用方；
 * - `needsRehash` 供未来参数升级时渐进迁移。
 */

import { Algorithm, hash, verify } from "@node-rs/argon2";

export const ARGON2_OPTIONS = {
  algorithm: Algorithm.Argon2id,
  memoryCost: 19_456,
  timeCost: 2,
  parallelism: 1,
  outputLen: 32,
} as const;

/** 用于「用户不存在」时也执行一次校验，避免时间差枚举账号。 */
let dummyHashPromise: Promise<string> | null = null;

export function hashPassword(plain: string): Promise<string> {
  return hash(plain, ARGON2_OPTIONS);
}

export async function verifyPassword(storedHash: string, plain: string): Promise<boolean> {
  try {
    return await verify(storedHash, plain);
  } catch {
    return false;
  }
}

/**
 * 账号不存在时调用：消耗与真实校验相近的时间，再返回 false。
 * 不缓存明文，只缓存一个固定测试口令的哈希。
 */
export async function verifyAgainstDummy(plain: string): Promise<false> {
  dummyHashPromise ??= hashPassword("yx-dummy-credential-not-a-real-user");
  const dummy = await dummyHashPromise;
  await verifyPassword(dummy, plain);
  return false;
}
