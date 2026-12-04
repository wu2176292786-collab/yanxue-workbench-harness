/**
 * Image quota tests — real Redis Lua scripts, no provider, no gateway.
 *
 * The Lua atomicity claim is only meaningful against a real server, so these
 * tests connect to YX_TEST_REDIS_URL (default redis://127.0.0.1:6379/15) and
 * skip with a clear message when no Redis is reachable. Every run uses a random
 * key prefix, so a shared Redis is not flushed or disturbed.
 */
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";

const {
  ImageQuota,
  RedisClient,
  RedisQuotaStore,
  quotaKeys,
  quotaTtlSeconds,
  secondsUntilShanghaiMidnight,
  shanghaiDayKey,
  shanghaiResetAt,
} = await import("../src/index.ts");

const REDIS_URL = process.env.YX_TEST_REDIS_URL ?? "redis://127.0.0.1:6379/15";
let redis;
let store;
let skipReason = null;
let prefix;

before(async () => {
  prefix = `yx:test:${randomUUID()}`;
  redis = new RedisClient({ url: REDIS_URL, connectTimeoutMs: 1500, commandTimeoutMs: 3000 });
  try {
    await redis.ping();
    store = new RedisQuotaStore(redis);
  } catch (error) {
    skipReason = `Redis unavailable at ${REDIS_URL}: ${error.message}`;
  }
});

after(async () => {
  if (redis && !skipReason) {
    // Best-effort cleanup of this run's keys; TTL would collect them anyway.
    try {
      const keys = await redis.command(["KEYS", `${prefix}:*`]);
      if (Array.isArray(keys) && keys.length > 0) {
        await redis.command(["DEL", ...keys]);
      }
    } catch {
      // ignore
    }
  }
  await redis?.close().catch(() => undefined);
});

function quota({ limit = 10, now = () => new Date("2026-12-03T02:00:00Z") } = {}) {
  return new ImageQuota({ dailyLimit: limit, store, prefix, now });
}

function newUser() {
  // 64 hex chars, like a sha256 of a virtual key.
  return randomUUID().replace(/-/g, "").padEnd(64, "0");
}

test("Shanghai day window: UTC boundary flips the day", () => {
  assert.equal(shanghaiDayKey(new Date("2026-12-03T15:59:59Z")), "2026-12-03");
  assert.equal(shanghaiDayKey(new Date("2026-12-03T16:00:00Z")), "2026-12-04");
  assert.equal(shanghaiDayKey(new Date("2026-12-03T00:00:00Z")), "2026-12-03");

  const justAfterMidnight = new Date("2026-12-03T16:00:01Z");
  assert.equal(secondsUntilShanghaiMidnight(justAfterMidnight), 86399);
  // 00:00:01 on 2026-12-04 (Shanghai) -> next midnight is 2026-12-05 00:00 SH.
  assert.equal(shanghaiResetAt(justAfterMidnight), "2026-12-04T16:00:00.000Z");
  assert.equal(quotaTtlSeconds(justAfterMidnight), 86399 + 3600);
});

test("key names carry the day, the key hash and a hashed idempotency key", () => {
  const USER = newUser();
  const keys = quotaKeys("yx:imgq", "2026-12-03", USER, "req_ABCDEFGHJKMNPQRSTVWXYZ0");
  assert.equal(keys.counter, `yx:imgq:2026-12-03:${USER}:count`);
  assert.match(keys.idem, new RegExp(`^yx:imgq:2026-12-03:${USER}:idem:req_ABCDEFGHJKMNPQRSTVWXYZ0:[a-f0-9]{10}$`));
});

test("reserve consumes the limit and the 11th is rejected", async (t) => {
  if (skipReason) { t.skip(skipReason); return; }
  const USER = newUser();
  const q = quota({ limit: 10 });
  for (let i = 1; i <= 10; i += 1) {
    const outcome = await q.reserve({ userKeyHash: USER, idempotencyKey: `req_r${i}`, count: 1 });
    assert.equal(outcome.status, "reserved", `request ${i}`);
    assert.equal(outcome.remaining, 10 - i);
  }
  const rejected = await q.reserve({ userKeyHash: USER, idempotencyKey: "req_r11", count: 1 });
  assert.equal(rejected.status, "exhausted");
  assert.equal(rejected.used, 10);
  assert.equal(rejected.remaining, 0);
  assert.equal(rejected.requested, 1);
});

test("n > remaining rejects the whole order (no partial generation)", async (t) => {
  if (skipReason) { t.skip(skipReason); return; }
  const USER = newUser();
  const q = quota({ limit: 3 });
  const first = await q.reserve({ userKeyHash: USER, idempotencyKey: "req_n1", count: 2 });
  assert.equal(first.status, "reserved");
  const second = await q.reserve({ userKeyHash: USER, idempotencyKey: "req_n2", count: 2 });
  assert.equal(second.status, "exhausted");
  assert.equal(second.remaining, 1);
  assert.equal(second.requested, 2);
});

test("concurrent reservations cannot pierce the limit (Lua atomicity)", async (t) => {
  if (skipReason) { t.skip(skipReason); return; }
  const USER = newUser();
  const q = quota({ limit: 10 });
  const attempts = Array.from({ length: 20 }, (_, i) =>
    q.reserve({ userKeyHash: USER, idempotencyKey: `req_c${i}`, count: 1 }));
  const results = await Promise.all(attempts);
  const reserved = results.filter((r) => r.status === "reserved");
  const exhausted = results.filter((r) => r.status === "exhausted");
  assert.equal(reserved.length, 10);
  assert.equal(exhausted.length, 10);
});

test("success settles by the actual returned count", async (t) => {
  if (skipReason) { t.skip(skipReason); return; }
  const USER = newUser();
  const q = quota({ limit: 10 });
  const a = await q.reserve({ userKeyHash: USER, idempotencyKey: "req_s1", count: 2 });
  assert.equal(a.status, "reserved");
  const settled = await q.settle({ reservation: a.reservation, actual: 2 });
  assert.equal(settled.applied, true);
  assert.equal(settled.used, 2);
  assert.equal(settled.remaining, 8);

  // A duplicate settle (client retry) must not charge again.
  const again = await q.settle({ reservation: a.reservation, actual: 2 });
  assert.equal(again.applied, false);
  assert.equal(again.used, 2);
});

test("actual > reserved deducts the difference (upstream returned more)", async (t) => {
  if (skipReason) { t.skip(skipReason); return; }
  const USER = newUser();
  const q = quota({ limit: 10 });
  const a = await q.reserve({ userKeyHash: USER, idempotencyKey: "req_s2", count: 1 });
  const settled = await q.settle({ reservation: a.reservation, actual: 3 });
  assert.equal(settled.used, 3);
  assert.equal(settled.remaining, 7);
});

test("failure releases the reservation and allows a retry", async (t) => {
  if (skipReason) { t.skip(skipReason); return; }
  const USER = newUser();
  const q = quota({ limit: 2 });
  const a = await q.reserve({ userKeyHash: USER, idempotencyKey: "req_f1", count: 1 });
  const b = await q.reserve({ userKeyHash: USER, idempotencyKey: "req_f2", count: 1 });
  assert.equal(b.status, "reserved");
  const blocked = await q.reserve({ userKeyHash: USER, idempotencyKey: "req_f3", count: 1 });
  assert.equal(blocked.status, "exhausted");

  const released = await q.release({ reservation: a.reservation });
  assert.equal(released.applied, true);
  assert.equal(released.used, 1);

  const retry = await q.reserve({ userKeyHash: USER, idempotencyKey: "req_f4", count: 1 });
  assert.equal(retry.status, "reserved");
  assert.equal(retry.used, 2);
});

test("release after settle is a no-op", async (t) => {
  if (skipReason) { t.skip(skipReason); return; }
  const USER = newUser();
  const q = quota({ limit: 5 });
  const a = await q.reserve({ userKeyHash: USER, idempotencyKey: "req_o1", count: 1 });
  await q.settle({ reservation: a.reservation, actual: 1 });
  const released = await q.release({ reservation: a.reservation });
  assert.equal(released.applied, false);
  assert.equal(released.used, 1);
});

test("duplicate idempotency key reports the in-flight reservation", async (t) => {
  if (skipReason) { t.skip(skipReason); return; }
  const USER = newUser();
  const q = quota({ limit: 5 });
  const first = await q.reserve({ userKeyHash: USER, idempotencyKey: "req_dup", count: 1 });
  assert.equal(first.status, "reserved");
  const duplicate = await q.reserve({ userKeyHash: USER, idempotencyKey: "req_dup", count: 1 });
  assert.equal(duplicate.status, "duplicate");
  assert.equal(duplicate.state, "reserved");
  assert.equal(duplicate.reserved, 1);
  assert.equal(duplicate.used, 1);
});

test("unknown result keeps the reservation and lands in the reconciliation set", async (t) => {
  if (skipReason) { t.skip(skipReason); return; }
  const USER = newUser();
  const q = quota({ limit: 2 });
  const a = await q.reserve({ userKeyHash: USER, idempotencyKey: "req_u1", count: 1 });
  const marked = await q.markUnknown({ reservation: a.reservation, detail: "reason=upstream_timeout" });
  assert.equal(marked, true);
  assert.equal(a.status, "reserved");

  // Still counted: a second reserve fits, a third does not.
  const b = await q.reserve({ userKeyHash: USER, idempotencyKey: "req_u2", count: 1 });
  assert.equal(b.status, "reserved");
  const c = await q.reserve({ userKeyHash: USER, idempotencyKey: "req_u3", count: 1 });
  assert.equal(c.status, "exhausted");

  // Settling an unknown record must not silently release or double-charge.
  const settled = await q.settle({ reservation: a.reservation, actual: 1 });
  assert.equal(settled.applied, false);
  assert.equal(settled.used, 2);

  const day = q.day();
  const members = await redis.command(["SMEMBERS", `${prefix}:unknown:${day}`]);
  assert.equal(Array.isArray(members) ? members.length : 0, 1);
});

test("natural day rollover resets the count without a cron job", async (t) => {
  if (skipReason) { t.skip(skipReason); return; }
  const USER = newUser();
  const dayOne = quota({ limit: 2, now: () => new Date("2026-12-03T02:00:00Z") });
  const first = await dayOne.reserve({ userKeyHash: USER, idempotencyKey: "req_d1", count: 1 });
  const second = await dayOne.reserve({ userKeyHash: USER, idempotencyKey: "req_d2", count: 1 });
  assert.equal(first.status, "reserved");
  assert.equal(second.status, "reserved");
  const blocked = await dayOne.reserve({ userKeyHash: USER, idempotencyKey: "req_d3", count: 1 });
  assert.equal(blocked.status, "exhausted");

  // 2026-12-03T16:00:00Z is 2026-12-04 00:00 Asia/Shanghai.
  const nextDay = quota({ limit: 2, now: () => new Date("2026-12-03T16:00:01Z") });
  assert.notEqual(nextDay.day(), dayOne.day());
  const fresh = await nextDay.reserve({ userKeyHash: USER, idempotencyKey: "req_d3", count: 1 });
  assert.equal(fresh.status, "reserved");
  assert.equal(fresh.used, 1);
  assert.equal(fresh.remaining, 1);
});

test("quota lifecycle logs are redacted (TASK-4.3)", async () => {
  const lines = [];
  const rawIdem = `idem-${"110101199003071234"}-${"13812345678"}`;
  const fakeStore = {
    async reserve(input) {
      return {
        status: "reserved",
        reservation: {
          userKeyHash: input.userKeyHash,
          idempotencyKey: input.idempotencyKey,
          day: input.day,
          reserved: input.count,
        },
        used: 1,
        limit: 5,
        remaining: 4,
      };
    },
    async settle(input) {
      return { applied: true, used: 1, limit: 5, remaining: 4, actual: input.actual };
    },
    async release() {
      return { applied: true, used: 0, limit: 5, remaining: 5 };
    },
    async markUnknown() {
      return true;
    },
  };
  const q = new ImageQuota({
    dailyLimit: 5,
    store: fakeStore,
    logger: (line) => lines.push(line),
  });
  const reserved = await q.reserve({
    userKeyHash: "a".repeat(64),
    idempotencyKey: rawIdem,
    count: 1,
  });
  await q.settle({ reservation: reserved.reservation, actual: 1 });
  await q.markUnknown({
    reservation: reserved.reservation,
    detail: `upstream echoed cookie=yx_session=abc123 phone=13812345678`,
  });

  const joined = lines.join("\n");
  assert.match(joined, /"event":"image_quota_reserve"/);
  assert.match(joined, /"event":"image_quota_settle"/);
  assert.match(joined, /"event":"image_quota_mark_unknown"/);
  assert.equal(joined.includes(rawIdem), false, "幂等键原文不得进日志");
  assert.equal(joined.includes("13812345678"), false, "手机号原文不得进日志");
  assert.equal(joined.includes("110101199003071234"), false, "身份证号原文不得进日志");
});

test("admin console ledger: settle increments the persistent total key exactly once", async (t) => {
  if (skipReason) { t.skip(skipReason); return; }
  const userKeyHash = newUser();
  const q = quota({ limit: 10 });
  const totalKey = `${prefix}:total:${userKeyHash}`;
  const readTotal = async () => Number((await redis.command(["GET", totalKey])) ?? 0);

  assert.equal(await readTotal(), 0);
  const first = await q.reserve({ userKeyHash, idempotencyKey: randomUUID(), count: 2 });
  assert.equal(first.status, "reserved");
  const settled = await q.settle({ reservation: first.reservation, actual: 2 });
  assert.equal(settled.applied, true);
  assert.equal(await readTotal(), 2, "settle 应按实际张数累计");

  const again = await q.settle({ reservation: first.reservation, actual: 2 });
  assert.equal(again.applied, false);
  assert.equal(await readTotal(), 2, "重复 settle 不能二次计数");

  const second = await q.reserve({ userKeyHash, idempotencyKey: randomUUID(), count: 1 });
  assert.equal(second.status, "reserved");
  await q.settle({ reservation: second.reservation, actual: 1 });
  assert.equal(await readTotal(), 3);

  // 失败的请求 release 后不计入累计。
  const third = await q.reserve({ userKeyHash, idempotencyKey: randomUUID(), count: 1 });
  assert.equal(third.status, "reserved");
  await q.release({ reservation: third.reservation });
  assert.equal(await readTotal(), 3, "release 不影响累计");

  // 永久键不能有 TTL（自然日键有过期时间，累计键必须活下来）。
  const ttl = await redis.command(["TTL", totalKey]);
  assert.equal(Number(ttl), -1, "累计键必须无 TTL");
});
