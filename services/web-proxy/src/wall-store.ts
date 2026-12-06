/**
 * 验证墙冷却的持久化存储（P-C，2026-12-06）。
 *
 * 改造前是纯内存 Map——web-proxy 重启即冷却全解冻，Agent 重新撞墙。
 * 现以 Redis（db 2）为权威存储，key TTL 即冷却期，到期自动消失：
 *   walled:<sha1(urlKey)>        SET EX 600     —— 单 URL 冷却
 *   wallstrikes:<client>         INCR + EXPIRE  —— 客户端撞墙计数（窗口制）
 *
 * 降级语义：Redis 不可用时退化到进程内存（改造前行为），不阻断抓取业务。
 * web-proxy 重启不再破防；Redis 本身重启（罕见，且不持久化）才会清零——
 * fail-open 可接受，已在方案文档中声明。
 */

import { createHash } from "node:crypto";
import { RedisClient } from "./redis.ts";

export interface WallStore {
  /** keys 中任一处于冷却期即 true。 */
  isWalled(keys: string[]): Promise<boolean>;
  /** 把 keys 置入冷却期（TTL=窗口）。 */
  noteWalled(keys: string[], ttlMs: number): Promise<void>;
  /** 客户端撞墙计数+1（窗口内），返回当前计数。 */
  strike(client: string, windowMs: number): Promise<number>;
  close(): Promise<void>;
}

function hashKey(key: string): string {
  return createHash("sha1").update(key).digest("hex").slice(0, 16);
}

/** Redis 权威实现。单条命令失败只影响本次调用，由调用方降级。 */
export class RedisWallStore implements WallStore {
  readonly #redis: RedisClient;
  constructor(redis: RedisClient) {
    this.#redis = redis;
  }
  async isWalled(keys: string[]): Promise<boolean> {
    for (const key of keys) {
      const hit = await this.#redis.command(["EXISTS", `walled:${hashKey(key)}`]);
      if (Number(hit) === 1) return true;
    }
    return false;
  }
  async noteWalled(keys: string[], ttlMs: number): Promise<void> {
    const seconds = Math.max(1, Math.ceil(ttlMs / 1000));
    for (const key of keys) {
      await this.#redis.command(["SET", `walled:${hashKey(key)}`, "1", "EX", String(seconds)]);
    }
  }
  async strike(client: string, windowMs: number): Promise<number> {
    const redisKey = `wallstrikes:${hashKey(client)}`;
    const count = Number(await this.#redis.command(["INCR", redisKey]));
    if (count === 1) {
      await this.#redis.command(["PEXPIRE", redisKey, String(windowMs)]);
    }
    return count;
  }
  async close(): Promise<void> {
    await this.#redis.close();
  }
}

/** 内存降级实现（改造前语义）。 */
export class MemoryWallStore implements WallStore {
  readonly #walled = new Map<string, number>();
  readonly #strikes = new Map<string, { count: number; resetAt: number }>();
  async isWalled(keys: string[]): Promise<boolean> {
    const current = Date.now();
    return keys.some((key) => (this.#walled.get(key) ?? 0) > current);
  }
  async noteWalled(keys: string[], ttlMs: number): Promise<void> {
    const expiry = Date.now() + ttlMs;
    for (const key of keys) this.#walled.set(key, expiry);
  }
  async strike(client: string, windowMs: number): Promise<number> {
    const current = Date.now();
    const entry = this.#strikes.get(client);
    if (!entry || entry.resetAt <= current) {
      this.#strikes.set(client, { count: 1, resetAt: current + windowMs });
      return 1;
    }
    entry.count += 1;
    return entry.count;
  }
  async close(): Promise<void> {}
}

/**
 * 双写双读包装：Redis 为主、内存为兜底。
 * 读：Redis 报错/不可达时查内存；写：两路都写（内存写永远成功）。
 * Redis 恢复后新写入自然以 Redis 为准；内存兜底保住降级期的一致性。
 */
export class ResilientWallStore implements WallStore {
  readonly #primary: RedisWallStore;
  readonly #fallback: MemoryWallStore;
  #redisDown = false;
  constructor(redis: RedisClient) {
    this.#primary = new RedisWallStore(redis);
    this.#fallback = new MemoryWallStore();
  }
  async isWalled(keys: string[]): Promise<boolean> {
    if (!this.#redisDown) {
      try {
        return await this.#primary.isWalled(keys);
      } catch {
        this.#redisDown = true;
      }
    }
    return this.#fallback.isWalled(keys);
  }
  async noteWalled(keys: string[], ttlMs: number): Promise<void> {
    await this.#fallback.noteWalled(keys, ttlMs);
    if (!this.#redisDown) {
      try {
        await this.#primary.noteWalled(keys, ttlMs);
      } catch {
        this.#redisDown = true;
      }
    }
  }
  async strike(client: string, windowMs: number): Promise<number> {
    if (!this.#redisDown) {
      try {
        return await this.#primary.strike(client, windowMs);
      } catch {
        this.#redisDown = true;
      }
    }
    return this.#fallback.strike(client, windowMs);
  }
  async close(): Promise<void> {
    await this.#primary.close();
  }
}
