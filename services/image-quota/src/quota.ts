/**
 * Image-count quota (contract §7.3, DECISIONS D7/D15).
 *
 * Lifecycle of one image request:
 *
 *   reserve  -> INCRBY counter by requested n (atomic Lua check + incr)
 *   success  -> settle(actual = number of images in `data[]`)
 *               (counter = counter - reserved + actual; D15 says settle by
 *               actual, and an empty data array is an upstream error)
 *   failure  -> release (counter = counter - reserved)
 *   unknown  -> keep the reservation, mark the idempotency record `unknown`
 *               and add it to the day's reconciliation set
 *
 * The natural day (Asia/Shanghai) is part of every Redis key, and keys expire
 * shortly after midnight, so no cron job is needed to zero the count. Text
 * requests never touch this module.
 *
 * Redis failures are surfaced to the caller, which fails closed. Every script
 * is idempotent with respect to repeat settle/release calls: only a record in
 * state `reserved` can be settled or released.
 */

import { createHash } from "node:crypto";

import {
  quotaTtlSeconds,
  secondsUntilShanghaiMidnight,
  shanghaiDayKey,
  shanghaiResetAt,
} from "./day.ts";
import { createSafeLogger, type LogSink } from "../../shared/log-redact.ts";
import type { RedisClient, RedisReply } from "./redis.ts";

export interface QuotaReservation {
  userKeyHash: string;
  idempotencyKey: string;
  /** Asia/Shanghai day the reservation belongs to; settle/release on it. */
  day: string;
  reserved: number;
}

export type ReserveOutcome =
  | {
      status: "reserved";
      reservation: QuotaReservation;
      used: number;
      limit: number;
      remaining: number;
    }
  | {
      status: "exhausted";
      used: number;
      limit: number;
      remaining: number;
      requested: number;
    }
  | {
      status: "duplicate";
      state: "reserved" | "committed" | "released" | "unknown";
      reserved: number;
      actual: number;
      used: number;
      limit: number;
      remaining: number;
    };

export interface SettleOutcome {
  /** False when the record was already settled/released (duplicate call). */
  applied: boolean;
  used: number;
  limit: number;
  remaining: number;
  actual: number;
}

export interface ReleaseOutcome {
  applied: boolean;
  used: number;
  limit: number;
  remaining: number;
}

export interface QuotaStore {
  reserve(input: {
    prefix: string;
    userKeyHash: string;
    day: string;
    idempotencyKey: string;
    count: number;
    limit: number;
    ttlSeconds: number;
  }): Promise<ReserveOutcome>;
  settle(input: {
    prefix: string;
    userKeyHash: string;
    day: string;
    idempotencyKey: string;
    actual: number;
    model?: string | null;
    pptReceipt?: { key: string; digest: string };
    limit: number;
  }): Promise<SettleOutcome>;
  release(input: {
    prefix: string;
    userKeyHash: string;
    day: string;
    idempotencyKey: string;
    limit: number;
  }): Promise<ReleaseOutcome>;
  markUnknown(input: {
    prefix: string;
    userKeyHash: string;
    day: string;
    idempotencyKey: string;
    reserved: number;
    detail: string;
    ttlSeconds: number;
  }): Promise<boolean>;
}

const RESERVE_SCRIPT = `
local state = redis.call('HGET', KEYS[2], 'state')
local limit = tonumber(ARGV[1])
local count = tonumber(ARGV[2])
local ttl = tonumber(ARGV[3])
local used = tonumber(redis.call('GET', KEYS[1]) or '0')
if state then
  return {2, used, limit,
          tonumber(redis.call('HGET', KEYS[2], 'reserved') or '0'),
          tonumber(redis.call('HGET', KEYS[2], 'actual') or '0'),
          state}
end
if limit > 0 and used + count > limit then
  return {0, used, limit, 0, 0, ''}
end
redis.call('INCRBY', KEYS[1], count)
redis.call('EXPIRE', KEYS[1], ttl)
redis.call('HSET', KEYS[2], 'state', 'reserved', 'reserved', count, 'actual', 0, 'limit', limit)
redis.call('EXPIRE', KEYS[2], ttl)
return {1, used + count, limit, count, 0, 'reserved'}
`.trim();

const SETTLE_SCRIPT = `
local state = redis.call('HGET', KEYS[2], 'state')
local used = tonumber(redis.call('GET', KEYS[1]) or '0')
if state ~= 'reserved' then
  return {0, used, tonumber(redis.call('HGET', KEYS[2], 'actual') or '0')}
end
local reserved = tonumber(redis.call('HGET', KEYS[2], 'reserved') or '0')
local actual = tonumber(ARGV[1])
if KEYS[5] then
  if actual ~= 1 or redis.call('GET', KEYS[5]) ~= 'pending' then return {0,used,0} end
  local total = redis.call('GET', KEYS[3])
  if total and (not string.match(total, '^%d+$') or tonumber(total) >= 9007199254740991) then
    return {0,used,0}
  end
end
-- State and billing event share one Redis script. A replay returns above.
-- Append before marking committed so a failed XADD cannot silently close the reservation.
if actual > 0 and KEYS[4] then
  local fields = {'hash', ARGV[2], 'count', actual, 'day', ARGV[3], 'idem', ARGV[4]}
  if ARGV[5] ~= '' then
    table.insert(fields, 'model')
    table.insert(fields, ARGV[5])
  end
  redis.call('XADD', KEYS[4], 'MAXLEN', '~', '50000', '*', unpack(fields))
end
local newUsed = used - reserved + actual
if newUsed < 0 then newUsed = 0 end
redis.call('SET', KEYS[1], newUsed)
local ttl = redis.call('TTL', KEYS[2])
if ttl > 0 then redis.call('EXPIRE', KEYS[1], ttl) end
redis.call('HSET', KEYS[2], 'state', 'committed', 'actual', actual)
-- 运营控制台 v1：永久累计键（无 TTL）。只在状态迁移成功这一刻累加一次，
-- 与幂等性一致：重复 settle 不会二次计数。管理员后台按指纹聚合这张表。
if actual > 0 then
  redis.call('INCRBY', KEYS[3], actual)
end
if KEYS[5] then redis.call('SET', KEYS[5], ARGV[6], 'XX', 'KEEPTTL') end
return {1, newUsed, actual}
`.trim();

const RELEASE_SCRIPT = `
local state = redis.call('HGET', KEYS[2], 'state')
local used = tonumber(redis.call('GET', KEYS[1]) or '0')
if state ~= 'reserved' then
  return {0, used}
end
local reserved = tonumber(redis.call('HGET', KEYS[2], 'reserved') or '0')
local newUsed = used - reserved
if newUsed < 0 then newUsed = 0 end
redis.call('SET', KEYS[1], newUsed)
local ttl = redis.call('TTL', KEYS[2])
if ttl > 0 then redis.call('EXPIRE', KEYS[1], ttl) end
redis.call('HSET', KEYS[2], 'state', 'released', 'actual', 0)
return {1, newUsed}
`.trim();

const UNKNOWN_SCRIPT = `
local state = redis.call('HGET', KEYS[2], 'state')
if state ~= 'reserved' then
  return 0
end
redis.call('HSET', KEYS[2], 'state', 'unknown')
local ttl = tonumber(ARGV[2])
redis.call('SADD', KEYS[3], ARGV[1])
redis.call('EXPIRE', KEYS[3], ttl)
return 1
`.trim();

/** Redis namespacing: one counter + one idempotency hash per (day, key, request). */
export function quotaKeys(
  prefix: string,
  day: string,
  userKeyHash: string,
  idempotencyKey: string,
): { counter: string; idem: string } {
  const safeIdem = idempotencyKey
    .slice(0, 64)
    .replace(/[^A-Za-z0-9_.:-]/g, "_");
  const digest = createHash("sha256").update(idempotencyKey).digest("hex").slice(0, 10);
  return {
    counter: `${prefix}:${day}:${userKeyHash}:count`,
    idem: `${prefix}:${day}:${userKeyHash}:idem:${safeIdem}:${digest}`,
  };
}

function intAt(reply: RedisReply, index: number): number {
  const value = Array.isArray(reply) ? reply[index] : undefined;
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : 0;
}

function textAt(reply: RedisReply, index: number): string {
  const value = Array.isArray(reply) ? reply[index] : undefined;
  return typeof value === "string" ? value : "";
}

export class RedisQuotaStore implements QuotaStore {
  readonly #redis: RedisClient;

  readonly #stream?: string;
  constructor(redis: RedisClient, stream?: string) {
    this.#stream = stream;
    this.#redis = redis;
  }

  async reserve(input: {
    prefix: string;
    userKeyHash: string;
    day: string;
    idempotencyKey: string;
    count: number;
    limit: number;
    ttlSeconds: number;
  }): Promise<ReserveOutcome> {
    const keys = quotaKeys(input.prefix, input.day, input.userKeyHash, input.idempotencyKey);
    const reply = await this.#redis.command([
      "EVAL", RESERVE_SCRIPT, "2", keys.counter, keys.idem,
      input.limit, input.count, input.ttlSeconds,
    ]);
    const flag = intAt(reply, 0);
    const used = intAt(reply, 1);
    const limit = intAt(reply, 2);
    const reserved = intAt(reply, 3);
    const actual = intAt(reply, 4);
    const state = textAt(reply, 5);
    const remaining = Math.max(0, limit - used);

    if (flag === 1) {
      return {
        status: "reserved",
        reservation: {
          userKeyHash: input.userKeyHash,
          idempotencyKey: input.idempotencyKey,
          day: input.day,
          reserved: input.count,
        },
        used,
        limit,
        remaining,
      };
    }
    if (flag === 2) {
      const known = ["reserved", "committed", "released", "unknown"] as const;
      const safeState = (known as readonly string[]).includes(state)
        ? (state as (typeof known)[number])
        : "reserved";
      return {
        status: "duplicate",
        state: safeState,
        reserved,
        actual,
        used,
        limit,
        remaining,
      };
    }
    return { status: "exhausted", used, limit, remaining, requested: input.count };
  }

  async settle(input: {
    prefix: string;
    userKeyHash: string;
    day: string;
    idempotencyKey: string;
    actual: number;
    model?: string | null;
    pptReceipt?: { key: string; digest: string };
    limit: number;
  }): Promise<SettleOutcome> {
    const keys = quotaKeys(input.prefix, input.day, input.userKeyHash, input.idempotencyKey);
    const totalKey = `${input.prefix}:total:${input.userKeyHash}`;
    const receipt = input.pptReceipt;
    if (receipt && (!this.#stream || !/^yx:(?:ppt|student-a5)-paid:receipt:[a-f0-9]{64}$/.test(receipt.key) ||
        !/^[a-f0-9]{64}$/.test(receipt.digest) || input.actual !== 1)) throw Error("Invalid paid PPT receipt");
    const reply = await this.#redis.command([
      "EVAL", SETTLE_SCRIPT, receipt ? "5" : this.#stream ? "4" : "3", keys.counter, keys.idem, totalKey,
      ...(this.#stream ? [this.#stream] : []), ...(receipt ? [receipt.key] : []),
      input.actual, input.userKeyHash, input.day,
      createHash("sha256").update(input.idempotencyKey).digest("hex").slice(0, 32),
      input.model ?? "", receipt?.digest ?? "",
    ]);
    const used = intAt(reply, 1);
    return {
      applied: intAt(reply, 0) === 1,
      used,
      limit: input.limit,
      remaining: Math.max(0, input.limit - used),
      actual: intAt(reply, 2),
    };
  }

  async release(input: {
    prefix: string;
    userKeyHash: string;
    day: string;
    idempotencyKey: string;
    limit: number;
  }): Promise<ReleaseOutcome> {
    const keys = quotaKeys(input.prefix, input.day, input.userKeyHash, input.idempotencyKey);
    const reply = await this.#redis.command([
      "EVAL", RELEASE_SCRIPT, "2", keys.counter, keys.idem,
    ]);
    const used = intAt(reply, 1);
    return {
      applied: intAt(reply, 0) === 1,
      used,
      limit: input.limit,
      remaining: Math.max(0, input.limit - used),
    };
  }

  async markUnknown(input: {
    prefix: string;
    userKeyHash: string;
    day: string;
    idempotencyKey: string;
    reserved: number;
    detail: string;
    ttlSeconds: number;
  }): Promise<boolean> {
    const keys = quotaKeys(input.prefix, input.day, input.userKeyHash, input.idempotencyKey);
    const unknownSet = `${input.prefix}:unknown:${input.day}`;
    const member = `${keys.idem}|reserved=${input.reserved}|${input.detail}`;
    const reply = await this.#redis.command([
      "EVAL", UNKNOWN_SCRIPT, "3", keys.counter, keys.idem, unknownSet,
      member, input.ttlSeconds,
    ]);
    // This script returns a scalar integer, not an array.
    return Number(Array.isArray(reply) ? reply[0] : reply) === 1;
  }
}

export interface ImageQuotaOptions {
  dailyLimit: number;
  store: QuotaStore;
  prefix?: string;
  /** Test seam: deterministic clock for the natural-day window. */
  now?: () => Date;
  /**
   * 配额生命周期日志（TASK-4.3）。日志只含日、张数与结果，不含用户密钥、
   * 幂等键原文；写入前仍统一走 shared/log-redact。
   */
  logger?: LogSink;
}

/**
 * Policy layer: adds the Shanghai day, the limit and the TTL to store calls.
 * The store owns atomicity; this class owns the calendar and the accounting
 * vocabulary used by gateway-front.
 */
export class ImageQuota {
  readonly #limit: number;
  readonly #store: QuotaStore;
  readonly #prefix: string;
  readonly #now: () => Date;
  readonly #logger: ReturnType<typeof createSafeLogger>;

  constructor(options: ImageQuotaOptions) {
    if (!Number.isInteger(options.dailyLimit) || options.dailyLimit < 0) {
      throw new Error("image daily limit must be a non-negative integer");
    }
    this.#limit = options.dailyLimit;
    this.#store = options.store;
    this.#prefix = options.prefix ?? "yx:imgq";
    this.#now = options.now ?? (() => new Date());
    this.#logger = createSafeLogger(options.logger ?? (() => undefined));
  }

  get limit(): number {
    return this.#limit;
  }

  day(): string {
    return shanghaiDayKey(this.#now());
  }

  resetAt(): string {
    return shanghaiResetAt(this.#now());
  }

  secondsToReset(): number {
    return secondsUntilShanghaiMidnight(this.#now());
  }

  async reserve(input: {
    userKeyHash: string;
    idempotencyKey: string;
    count: number;
  }): Promise<ReserveOutcome> {
    const day = this.day();
    const outcome = await this.#store.reserve({
      prefix: this.#prefix,
      userKeyHash: input.userKeyHash,
      day,
      idempotencyKey: input.idempotencyKey,
      count: input.count,
      limit: this.#limit,
      ttlSeconds: quotaTtlSeconds(this.#now()),
    });
    // 只记结果和张数；userKeyHash 已是哈希，幂等键原文不进日志。
    this.#logger.event({
      event: "image_quota_reserve",
      day,
      outcome: outcome.status,
      requested: input.count,
      used: outcome.used,
      limit: outcome.limit,
    });
    return outcome;
  }

  async settle(input: {
    reservation: QuotaReservation;
    actual: number;
    model?: string | null;
    pptReceipt?: { key: string; digest: string };
  }): Promise<SettleOutcome> {
    const outcome = await this.#store.settle({
      prefix: this.#prefix,
      userKeyHash: input.reservation.userKeyHash,
      day: input.reservation.day,
      idempotencyKey: input.reservation.idempotencyKey,
      actual: input.actual,
      model: input.model,
      pptReceipt: input.pptReceipt,
      limit: this.#limit,
    });
    this.#logger.event({
      event: "image_quota_settle",
      day: input.reservation.day,
      applied: outcome.applied,
      actual: outcome.actual,
      used: outcome.used,
      limit: outcome.limit,
    });
    return outcome;
  }

  async release(input: { reservation: QuotaReservation }): Promise<ReleaseOutcome> {
    const outcome = await this.#store.release({
      prefix: this.#prefix,
      userKeyHash: input.reservation.userKeyHash,
      day: input.reservation.day,
      idempotencyKey: input.reservation.idempotencyKey,
      limit: this.#limit,
    });
    this.#logger.event({
      event: "image_quota_release",
      day: input.reservation.day,
      applied: outcome.applied,
      used: outcome.used,
      limit: outcome.limit,
    });
    return outcome;
  }

  async markUnknown(input: {
    reservation: QuotaReservation;
    detail: string;
  }): Promise<boolean> {
    const applied = await this.#store.markUnknown({
      prefix: this.#prefix,
      userKeyHash: input.reservation.userKeyHash,
      day: input.reservation.day,
      idempotencyKey: input.reservation.idempotencyKey,
      reserved: input.reservation.reserved,
      detail: input.detail,
      ttlSeconds: quotaTtlSeconds(this.#now()),
    });
    this.#logger.event({
      event: "image_quota_mark_unknown",
      day: input.reservation.day,
      applied,
      reserved: input.reservation.reserved,
      detail: input.detail,
    });
    return applied;
  }
}
