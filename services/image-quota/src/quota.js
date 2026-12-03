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
import { quotaTtlSeconds, secondsUntilShanghaiMidnight, shanghaiDayKey, shanghaiResetAt, } from "./day.ts";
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
if used + count > limit then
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
local newUsed = used - reserved + actual
if newUsed < 0 then newUsed = 0 end
redis.call('SET', KEYS[1], newUsed)
local ttl = redis.call('TTL', KEYS[2])
if ttl > 0 then redis.call('EXPIRE', KEYS[1], ttl) end
redis.call('HSET', KEYS[2], 'state', 'committed', 'actual', actual)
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
export function quotaKeys(prefix, day, userKeyHash, idempotencyKey) {
    const safeIdem = idempotencyKey
        .slice(0, 64)
        .replace(/[^A-Za-z0-9_.:-]/g, "_");
    const digest = createHash("sha256").update(idempotencyKey).digest("hex").slice(0, 10);
    return {
        counter: `${prefix}:${day}:${userKeyHash}:count`,
        idem: `${prefix}:${day}:${userKeyHash}:idem:${safeIdem}:${digest}`,
    };
}
function intAt(reply, index) {
    const value = Array.isArray(reply) ? reply[index] : undefined;
    const parsed = Number(value);
    return Number.isFinite(parsed) ? parsed : 0;
}
function textAt(reply, index) {
    const value = Array.isArray(reply) ? reply[index] : undefined;
    return typeof value === "string" ? value : "";
}
export class RedisQuotaStore {
    #redis;
    constructor(redis) {
        this.#redis = redis;
    }
    async reserve(input) {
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
            const known = ["reserved", "committed", "released", "unknown"];
            const safeState = known.includes(state)
                ? state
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
    async settle(input) {
        const keys = quotaKeys(input.prefix, input.day, input.userKeyHash, input.idempotencyKey);
        const reply = await this.#redis.command([
            "EVAL", SETTLE_SCRIPT, "2", keys.counter, keys.idem, input.actual,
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
    async release(input) {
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
    async markUnknown(input) {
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
/**
 * Policy layer: adds the Shanghai day, the limit and the TTL to store calls.
 * The store owns atomicity; this class owns the calendar and the accounting
 * vocabulary used by gateway-front.
 */
export class ImageQuota {
    #limit;
    #store;
    #prefix;
    #now;
    constructor(options) {
        if (!Number.isInteger(options.dailyLimit) || options.dailyLimit < 1) {
            throw new Error("image daily limit must be a positive integer");
        }
        this.#limit = options.dailyLimit;
        this.#store = options.store;
        this.#prefix = options.prefix ?? "yx:imgq";
        this.#now = options.now ?? (() => new Date());
    }
    get limit() {
        return this.#limit;
    }
    day() {
        return shanghaiDayKey(this.#now());
    }
    resetAt() {
        return shanghaiResetAt(this.#now());
    }
    secondsToReset() {
        return secondsUntilShanghaiMidnight(this.#now());
    }
    async reserve(input) {
        return this.#store.reserve({
            prefix: this.#prefix,
            userKeyHash: input.userKeyHash,
            day: this.day(),
            idempotencyKey: input.idempotencyKey,
            count: input.count,
            limit: this.#limit,
            ttlSeconds: quotaTtlSeconds(this.#now()),
        });
    }
    async settle(input) {
        return this.#store.settle({
            prefix: this.#prefix,
            userKeyHash: input.reservation.userKeyHash,
            day: input.reservation.day,
            idempotencyKey: input.reservation.idempotencyKey,
            actual: input.actual,
            limit: this.#limit,
        });
    }
    async release(input) {
        return this.#store.release({
            prefix: this.#prefix,
            userKeyHash: input.reservation.userKeyHash,
            day: input.reservation.day,
            idempotencyKey: input.reservation.idempotencyKey,
            limit: this.#limit,
        });
    }
    async markUnknown(input) {
        return this.#store.markUnknown({
            prefix: this.#prefix,
            userKeyHash: input.reservation.userKeyHash,
            day: input.reservation.day,
            idempotencyKey: input.reservation.idempotencyKey,
            reserved: input.reservation.reserved,
            detail: input.detail,
            ttlSeconds: quotaTtlSeconds(this.#now()),
        });
    }
}
