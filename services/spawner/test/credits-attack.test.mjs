/**
 * 薄积分层 v1 攻击面实测（真实 PostgreSQL）：
 *   1. 并发超花——20 个并发扣费不能把余额扣成负数；
 *   2. 重放——同一幂等键并发到达只扣一次；同一兑换码并发只兑一次；
 *   3. 负数积分——管理员扣减到负数被拒；余额不足的消费只记欠费；
 *   4. 账本不可变——UPDATE/DELETE 历史流水直接报错。
 *
 * 需要 YX_TEST_DATABASE_URL（建议独立库，测试会清空业务表）。
 */

import { test, describe, before, after, beforeEach } from "node:test";
import assert from "node:assert/strict";

const { loadConfig } = await import("../src/config.ts");
const { createPool } = await import("../src/db.ts");
const { runMigrations } = await import("../src/migrate.ts");
const { CreditsService } = await import("../src/credits/service.ts");

const TEST_DB = process.env.YX_TEST_DATABASE_URL;
const describeDb = TEST_DB ? describe : describe.skip;

const ADMIN = {
  userId: "u_admin",
  tenantId: "t_admin",
  username: "admin",
  displayName: null,
  role: "admin",
};
const USER = (n) => ({
  userId: `u_${n}`,
  tenantId: `t_${n}`,
  username: `user_${n}`,
  displayName: null,
  role: "user",
});

describeDb("credits attack surface", () => {
  let pool;
  let credits;
  let _day;

  before(async () => {
    const config = loadConfig({
      YX_DATABASE_URL: TEST_DB,
      YX_PUBLIC_BASE_URL: "http://127.0.0.1:8080",
      YX_SESSION_SECRET: "s".repeat(48),
      YX_TENANT_TOKEN_SECRET: "t".repeat(48),
      YX_COOKIE_SECURE: "false",
      YX_GATEWAY_MODE: "mock",
      YX_CREDITS_ENABLED: "true",
      YX_CREDITS_SYNC_INTERVAL_MS: "60000",
      // 本测试只测账本，不连 Redis / LiteLLM；配置校验要求这几项存在。
      YX_REDIS_URL: "redis://127.0.0.1:6379/15",
      YX_LITELLM_DATABASE_URL: TEST_DB,
      LITELLM_MASTER_KEY: `sk-${"t".repeat(40)}`, // 测试夹具，不是凭据
    });
    pool = createPool(config);
    await runMigrations(pool);
    credits = new CreditsService({ pool, config: config.credits, logger: () => undefined });
    _day = credits.day();
  });

  after(async () => {
    await pool?.end();
  });

  beforeEach(async () => {
    // credit_ledger 是 append-only，但 TRUNCATE 不触发行级触发器。
    await pool.query(
      `TRUNCATE credit_ledger, credit_wallets, credit_daily_grants, credit_redemptions,
                credit_ingest_state, audit_log, user_key_hashes, sessions, instances, invites, users
       RESTART IDENTITY CASCADE`,
    );
    await pool.query(
      `UPDATE credit_settings SET daily_free_credits = 0, cny_per_credit = 0.1,
              text_markup = 1.2, usd_per_cny = 0.139, litellm_sync_status = 'not_configured'`,
    );
    await createUser(ADMIN.userId, ADMIN.username, "admin");
  });

  async function createUser(id, username, role = "user") {
    await pool.query(
      `INSERT INTO users (id, tenant_id, username, password_hash, role, status)
       VALUES ($1, $2, $3, 'test-hash', $4, 'active')`,
      [id, `t_${id}`, username, role],
    );
  }

  async function fund(user, amount) {
    await credits.adjust(ADMIN, {
      userId: user.userId,
      deltaCredits: amount,
      reason: "测试充值",
    }, "127.0.0.1");
  }

  async function wallet(userId) {
    const { rows } = await pool.query(
      `SELECT balance_credits, free_remaining, free_day, arrears_credits
         FROM credit_wallets WHERE user_id = $1`,
      [userId],
    );
    return rows[0];
  }

  function charge(user, price, key, extra = {}) {
    return credits.charge({
      userId: user.userId,
      kind: "consume",
      source: "text_token",
      priceCredits: price,
      costCny: price / 12,
      model: "MiniMax-M3.1-Flash",
      idempotencyKey: key,
      ...extra,
    });
  }

  for (const capped of [false, true]) {
    test(`image HTTP → Redis → ledger and replay, daily cap=${capped}`, {
      skip: !process.env.YX_TEST_REDIS_URL && "requires isolated Redis",
    }, async (t) => {
      const { createServer } = await import("node:http");
      const { createHash, randomUUID } = await import("node:crypto");
      const { createGatewayFront } = await import("../../gateway-front/src/app.ts");
      const { loadFrontConfig } = await import("../../gateway-front/src/config.ts");
      const { RedisClient } = await import("../../image-quota/src/index.ts");
      const { CreditIngest } = await import("../src/credits/ingest.ts");
      const listen = async (server) => {
        await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
        return "http://127.0.0.1:" + server.address().port;
      };
      const key = randomUUID();
      const model = "gpt-image-2.6-flare";
      const stream = "test:images:" + randomUUID();
      const user = USER("images");
      await createUser(user.userId, user.username);
      await fund(user, 100);
      await pool.query("INSERT INTO user_key_hashes (key_hash, user_id, key_id) VALUES ($1,$2,$3)",
        [createHash("sha256").update(key).digest("hex"), user.userId, randomUUID()]);
      const redis = new RedisClient({ url: process.env.YX_TEST_REDIS_URL });
      t.after(async () => {
        await redis.command(["DEL", stream]);
        await redis.close();
      });
      let calls = 0;
      const upstream = createServer((req, res) => {
        calls++;
        req.resume();
        res.setHeader("content-type", "application/json");
        res.end('{"data":[{"url":"mock"}]}');
      });
      t.after(() => upstream.close());
      const gateway = createGatewayFront(loadFrontConfig({
        YX_REDIS_URL: process.env.YX_TEST_REDIS_URL,
        YX_CREDITS_IMAGE_STREAM: stream,
        YX_IMAGE_QUOTA_ENABLED: capped ? "1" : "0",
        YX_IMAGE_DAILY_LIMIT: "1",
        YX_LITELLM_URL: await listen(upstream),
      }));
      t.after(() => gateway.close());
      const base = await listen(gateway.server);
      for (const [id, status] of [["request01", 200], ["request01", 429], ["request02", capped ? 422 : 200]]) {
        const res = await fetch(base + "/v1/images/generations", {
          method: "POST",
          headers: { authorization: "Bearer " + key, "idempotency-key": id, "content-type": "application/json" },
          body: JSON.stringify({ model, n: 1 }),
        });
        assert.equal(res.status, status, await res.text());
      }
      const count = capped ? 1 : 2;
      assert.equal(calls, count);
      const ingest = new CreditIngest({
        pool, redis, credits, litellmPool: pool,
        config: { enabled: true, imageStreamKey: stream, imageModels: [model] },
      });
      assert.equal((await ingest.ingestImages()).images, count);
      await pool.query("DELETE FROM credit_ingest_state WHERE source='image_stream'");
      assert.equal((await ingest.ingestImages()).events, 0, "cursor replay cannot double charge");
      const ledger = await pool.query("SELECT model, image_count FROM credit_ledger WHERE user_id=$1 AND source='image_count'", [user.userId]);
      assert.deepEqual(ledger.rows, Array(count).fill({ model, image_count: 1 }));
      const unit = (await credits.pricingMap()).get(model).imageCredits;
      assert.ok(unit > 0);
      assert.equal(Number((await wallet(user.userId)).balance_credits), 100 - unit * count);
    });
  }

  test("daily grant refills once per day and free credits are spent first", async () => {
    const user = USER("daily");
    await createUser(user.userId, user.username);
    await pool.query(`UPDATE credit_settings SET daily_free_credits = 50`);

    assert.equal(await credits.grantDaily(user.userId), true);
    assert.equal(await credits.grantDaily(user.userId), false, "同一天不能重复发放");

    const afterGrant = await wallet(user.userId);
    assert.equal(Number(afterGrant.free_remaining), 50);
    assert.equal(Number(afterGrant.balance_credits), 0);

    // 余额 0：50 免费额度先扛住 30 积分消费。
    const outcome = await charge(user, 30, "litellm:daily-1");
    assert.deepEqual(
      { applied: outcome.applied, free: outcome.freeUsed, paid: outcome.paidUsed, uncovered: outcome.uncovered },
      { applied: true, free: 30, paid: 0, uncovered: 0 },
    );

    const summary = await credits.summary(user.userId);
    assert.equal(summary.freeRemaining, 20);
    assert.equal(summary.balanceCredits, 0);
    assert.equal(summary.todayConsumedCredits, 30);
    assert.equal(summary.todayFreeUsedCredits, 30);

    const grants = await pool.query(
      `SELECT count(*)::int AS n FROM credit_ledger WHERE user_id = $1 AND kind = 'grant_free'`,
      [user.userId],
    );
    assert.equal(grants.rows[0].n, 1);
  });

  test("20 concurrent charges can never overdraw the paid balance", async () => {
    const user = USER("burst");
    await createUser(user.userId, user.username);
    await fund(user, 100);

    const results = await Promise.all(
      Array.from({ length: 20 }, (_, index) => charge(user, 10, `litellm:burst-${index}`)),
    );

    const paid = results.reduce((sum, row) => sum + row.paidUsed, 0);
    const uncovered = results.reduce((sum, row) => sum + row.uncovered, 0);
    assert.equal(paid, 100, "最多只能花掉钱包里的 100 积分");
    assert.equal(uncovered, 100, "超出部分只记欠费，不变成负余额");

    const after = await wallet(user.userId);
    assert.equal(Number(after.balance_credits), 0);
    assert.equal(Number(after.arrears_credits), 100);

    const ledger = await pool.query(
      `SELECT coalesce(sum(paid_credits),0) AS paid, coalesce(sum(price_credits),0) AS price,
              coalesce(sum(uncovered_credits),0) AS uncovered, count(*)::int AS n
         FROM credit_ledger WHERE user_id = $1 AND kind = 'consume'`,
      [user.userId],
    );
    assert.equal(Number(ledger.rows[0].paid), 100);
    assert.equal(Number(ledger.rows[0].price), 200);
    assert.equal(Number(ledger.rows[0].uncovered), 100);
    assert.equal(ledger.rows[0].n, 20);
  });

  test("replaying one idempotency key concurrently charges exactly once", async () => {
    const user = USER("replay");
    await createUser(user.userId, user.username);
    await fund(user, 100);

    const results = await Promise.all(
      Array.from({ length: 10 }, () => charge(user, 10, "litellm:replay-same-request")),
    );
    assert.equal(results.filter((row) => row.applied).length, 1);
    assert.equal(results.filter((row) => row.duplicate).length, 9);

    const after = await wallet(user.userId);
    assert.equal(Number(after.balance_credits), 90);

    const ledger = await pool.query(
      `SELECT count(*)::int AS n FROM credit_ledger
        WHERE user_id = $1 AND idempotency_key = 'litellm:replay-same-request'`,
      [user.userId],
    );
    assert.equal(ledger.rows[0].n, 1);
  });

  test("one redemption code can only be claimed once under concurrency", async () => {
    const admin = ADMIN;
    const batch = await credits.createRedemptionCodes(
      admin,
      { credits: 100, count: 1, note: "并发测试" },
      "127.0.0.1",
    );
    const code = batch.codes[0];
    assert.match(code, /^YXP-[A-Z2-9]{4}-[A-Z2-9]{4}-[A-Z2-9]{4}-[A-Z2-9]{4}$/);

    const users = Array.from({ length: 10 }, (_, index) => USER(`redeem${index}`));
    for (const user of users) await createUser(user.userId, user.username);

    const attempts = await Promise.allSettled(
      users.map((user) => credits.redeem(user, code.toLowerCase(), "127.0.0.1")),
    );
    const ok = attempts.filter((row) => row.status === "fulfilled");
    const failed = attempts.filter((row) => row.status === "rejected");
    assert.equal(ok.length, 1, "并发只允许一个请求兑换成功");
    assert.equal(failed.length, 9);
    assert.equal(ok[0].value.credits, 100);

    const winner = users[attempts.findIndex((row) => row.status === "fulfilled")];
    const winnerWallet = await wallet(winner.userId);
    assert.equal(Number(winnerWallet.balance_credits), 100);

    // 重放同一码（同一用户或别的用户）都失败。
    await assert.rejects(() => credits.redeem(winner, code, "127.0.0.1"), /兑换码无效/);
    await assert.rejects(() => credits.redeem(users[0], code, "127.0.0.1"), /兑换码无效/);

    const ledger = await pool.query(
      `SELECT count(*)::int AS n, coalesce(sum(amount_credits),0) AS sum
         FROM credit_ledger WHERE kind = 'grant_paid'`,
    );
    assert.equal(ledger.rows[0].n, 1);
    assert.equal(Number(ledger.rows[0].sum), 100);

    // 兑换行有独立 rowId（批次 id 只用于审计），按规范化后的 code_hash 定位
    // 才是业务上唯一确定的查找方式——历史上按 batch.id 查永远落空。
    const { sha256Hex, normalizeRedemptionCode } = await import("../src/credits/service.ts");
    const redemption = await pool.query(
      `SELECT redeemed_at, redeemed_by_user_id FROM credit_redemptions WHERE code_hash = $1`,
      [sha256Hex(normalizeRedemptionCode(code))],
    );
    assert.equal(redemption.rows.length, 1);
    assert.ok(redemption.rows[0].redeemed_at);
    assert.equal(redemption.rows[0].redeemed_by_user_id, winner.userId);
  });

  test("expired redemption codes are rejected", async () => {
    const { sha256Hex, normalizeRedemptionCode } = await import("../src/credits/service.ts");
    const code = "YXP-EXPIRED-CODE-0001";
    await pool.query(
      `INSERT INTO credit_redemptions (id, code_hash, code_hint, credits, expires_at)
       VALUES ('red_expired', $1, '0001', 50, now() - interval '1 minute')`,
      [sha256Hex(normalizeRedemptionCode(code))],
    );
    const user = USER("expired");
    await createUser(user.userId, user.username);
    await assert.rejects(() => credits.redeem(user, code, "127.0.0.1"), /兑换码无效/);
  });

  test("admin cannot drive a balance negative", async () => {
    const user = USER("negative");
    await createUser(user.userId, user.username);
    await fund(user, 5);

    await assert.rejects(
      () => credits.adjust(ADMIN, { userId: user.userId, deltaCredits: -6, reason: "测试扣减" }, "127.0.0.1"),
      /负数/,
    );
    const after = await wallet(user.userId);
    assert.equal(Number(after.balance_credits), 5);

    // 扣到 0 是允许的，但不能更低。
    await credits.adjust(ADMIN, { userId: user.userId, deltaCredits: -5, reason: "扣到零" }, "127.0.0.1");
    assert.equal(Number((await wallet(user.userId)).balance_credits), 0);
    await assert.rejects(
      () => credits.adjust(ADMIN, { userId: user.userId, deltaCredits: -0.000001, reason: "再扣" }, "127.0.0.1"),
      /负数/,
    );
  });

  test("a charge with no balance records arrears but never a negative wallet", async () => {
    const user = USER("arrears");
    await createUser(user.userId, user.username);

    const outcome = await charge(user, 25, "litellm:no-balance");
    assert.equal(outcome.applied, true);
    assert.equal(outcome.freeUsed, 0);
    assert.equal(outcome.paidUsed, 0);
    assert.equal(outcome.uncovered, 25);

    const after = await wallet(user.userId);
    assert.equal(Number(after.balance_credits), 0);
    assert.equal(Number(after.arrears_credits), 25);
    assert.ok(Number(after.balance_credits) >= 0);

    const row = await pool.query(
      `SELECT amount_credits, price_credits, uncovered_credits FROM credit_ledger
        WHERE user_id = $1 AND idempotency_key = 'litellm:no-balance'`,
      [user.userId],
    );
    assert.equal(Number(row.rows[0].amount_credits), 0);
    assert.equal(Number(row.rows[0].price_credits), 25);
    assert.equal(Number(row.rows[0].uncovered_credits), 25);
  });

  test("the ledger is append-only at the database level", async () => {
    const user = USER("immutable");
    await createUser(user.userId, user.username);
    await fund(user, 10);

    await assert.rejects(
      () => pool.query(`UPDATE credit_ledger SET price_credits = 0 WHERE user_id = $1`, [user.userId]),
      /append-only/,
    );
    await assert.rejects(
      () => pool.query(`DELETE FROM credit_ledger WHERE user_id = $1`, [user.userId]),
      /append-only/,
    );

    const row = await pool.query(
      `SELECT coalesce(sum(amount_credits),0) AS sum FROM credit_ledger WHERE user_id = $1`,
      [user.userId],
    );
    assert.equal(Number(row.rows[0].sum), 10);
  });

  test("reconcile finds no mismatch after these operations", async () => {
    const mismatches = await credits.reconcile();
    assert.deepEqual(mismatches, []);
  });
});
