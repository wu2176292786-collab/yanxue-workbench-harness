/**
 * 「采用」积分扣费（真实 PostgreSQL + 非演示 FixtureProvider）：
 *   - 余额充足：采用成功扣 80 积分，流水 source=radar_detail，幂等键防重复扣；
 *   - 每人每条首次都扣：第二条用户采用同一公告（缓存命中）照样扣 80；
 *   - 余额不足：402 硬拦截，不抓取、不扣费、不标记采用；
 *   - 抓取失败不扣费；重复采用/再看不再扣；演示数据源豁免。
 *
 * 需要 YX_TEST_DATABASE_URL。
 */

import { test, describe, before, after, beforeEach } from "node:test";
import assert from "node:assert/strict";

const { loadConfig } = await import("../src/config.ts");
const { createPool } = await import("../src/db.ts");
const { runMigrations } = await import("../src/migrate.ts");
const { RadarEngine, DEFAULT_RADAR_CONFIG } = await import("../src/radar/engine.ts");
const { RadarService } = await import("../src/radar/service.ts");
const { FixtureProvider } = await import("../src/radar/provider.ts");
const { CreditsService } = await import("../src/credits/service.ts");

const TEST_DB = process.env.YX_TEST_DATABASE_URL;
const describeDb = TEST_DB ? describe : describe.skip;

const ALICE = { userId: "u_alice", tenantId: "t_alice", username: "alice", displayName: null, role: "user" };
const BOB = { userId: "u_bob", tenantId: "t_bob", username: "bob", displayName: null, role: "user" };

function notice(id, over = {}) {
  return {
    sourceNoticeId: id, projectNo: `P-${id}`, title: `某区中小学研学旅行服务采购项目 ${id}`,
    buyer: "演示区教育局", regionCode: "120116", regionName: "天津市滨海新区", noticeType: "招标公告",
    budgetCny: 800000, publishedAt: new Date("2026-12-06T01:00:00Z"), deadlineAt: null, deadlineDate: "2026-12-30",
    sourceUrl: `https://example.test/${id}`, summary: "研学旅行活动组织", ...over,
  };
}

const RULE = {
  name: "天津研学",
  filter: { regions: ["天津"], includeAny: ["研学旅行"], exclude: [] },
  schedule: { mode: "daily", time: "09:00" },
  notification: { mode: "instant" },
};

/** 非演示数据源：走和真实剑鱼一致的扣费路径。 */
class PaidFixture extends FixtureProvider {
  constructor(...args) { super(...args); this.id = "paidfix"; this.demo = false; }
  detailCalls = 0;
  async detail(id) { this.detailCalls += 1; return super.detail(id); }
}

class FailingFixture extends PaidFixture {
  async detail() { this.detailCalls += 1; throw new Error("upstream-broken"); }
}

async function seedWallet(pool, user, paidCredits) {
  await pool.query(
    `INSERT INTO credit_wallets (user_id, tenant_id, balance_credits, free_remaining, free_day)
     VALUES ($1, $2, $3, 0, '2000-01-01')
     ON CONFLICT (user_id) DO UPDATE SET balance_credits = $3`,
    [user.userId, user.tenantId, paidCredits],
  );
}

async function walletState(pool, userId) {
  const { rows } = await pool.query(`SELECT balance_credits::float AS paid, free_remaining::float AS free FROM credit_wallets WHERE user_id = $1`, [userId]);
  return rows[0] ?? { paid: 0, free: 0 };
}

describeDb("radar adopt credits", () => {
  let pool;
  let provider;
  let engine;
  let service;
  let credits;

  before(async () => {
    const config = loadConfig({
      YX_DATABASE_URL: TEST_DB,
      YX_PUBLIC_BASE_URL: "http://127.0.0.1:8080",
      YX_SESSION_SECRET: "s".repeat(48),
      YX_TENANT_TOKEN_SECRET: "t".repeat(48),
      YX_COOKIE_SECURE: "false",
      YX_GATEWAY_MODE: "mock",
    });
    pool = createPool(config);
    await runMigrations(pool);
  });
  after(async () => { await pool?.end(); });

  beforeEach(async () => {
    await pool.query(
      `TRUNCATE radar_notice_details, radar_notifications, radar_followups, radar_matches, radar_runs, radar_rules,
                radar_notice_versions, radar_notices, radar_provider_cursors, audit_log,
                credit_ledger, credit_wallets, credit_daily_grants, credit_redemptions, users RESTART IDENTITY CASCADE`,
    );
    // 这组用例按「每天 50 免费积分」算账。积分参数存在库里、跨测试文件共用（credits-attack 会把它改成 0），
    // 所以这里明确设回去，不依赖别的文件留下的状态。
    await pool.query(`UPDATE credit_settings SET daily_free_credits = 50 WHERE id = true`);
    for (const u of [ALICE, BOB]) {
      await pool.query(`INSERT INTO users (id, tenant_id, username, password_hash) VALUES ($1, $2, $3, 'test-hash')`, [u.userId, u.tenantId, u.username]);
    }
    const config = loadConfig({
      YX_DATABASE_URL: TEST_DB,
      YX_PUBLIC_BASE_URL: "http://127.0.0.1:8080",
      YX_SESSION_SECRET: "s".repeat(48),
      YX_TENANT_TOKEN_SECRET: "t".repeat(48),
      YX_COOKIE_SECURE: "false",
      YX_GATEWAY_MODE: "mock",
    });
    credits = new CreditsService({ pool, config: config.credits, logger: () => {}, now: () => new Date("2026-12-07T02:00:00Z") });
    provider = new PaidFixture([notice("a")]);
    engine = new RadarEngine({ pool, provider, config: { ...DEFAULT_RADAR_CONFIG, minFetchGapMinutes: 0 }, logger: () => {}, now: () => new Date("2026-12-07T02:00:00Z"), sleep: async () => {} });
    service = new RadarService(pool, engine, credits);

    for (const u of [ALICE, BOB]) {
      const rule = await service.createRule(u, RULE, "127.0.0.1");
      const { done } = await service.runOnce(u, rule.ruleId, "127.0.0.1");
      await done;
    }
  });

  test("sufficient balance: adopt charges exactly 80 once, ledger rows are correct", async () => {
    await seedWallet(pool, ALICE, 100);
    const result = await service.adoptNotice(ALICE, "paidfix:a");
    assert.ok(result.detail, "详情已返回");

    const after1 = await walletState(pool, ALICE.userId);
    assert.equal(after1.free, 0, "免费额度优先消耗 50");
    assert.equal(after1.paid, 70, "100 - 30 = 70（免费先担 50）");

    const { rows: ledger } = await pool.query(
      `SELECT source, price_credits::float AS price, idempotency_key FROM credit_ledger WHERE user_id = $1 AND kind = 'consume'`,
      [ALICE.userId],
    );
    assert.equal(ledger.length, 1);
    assert.equal(ledger[0].source, "radar_detail");
    assert.equal(ledger[0].price, 80);
    assert.equal(ledger[0].idempotency_key, `radar_detail:${ALICE.userId}:paidfix:a`);

    // 重复采用/再看：不再扣
    await service.adoptNotice(ALICE, "paidfix:a");
    await service.getNoticeDetail(ALICE, "paidfix:a");
    const after2 = await walletState(pool, ALICE.userId);
    assert.equal(after2.paid, 70, "重复看不重复扣");
  });

  test("every user's first view pays 80 even when platform cache hits", async () => {
    await seedWallet(pool, ALICE, 100);
    await seedWallet(pool, BOB, 100);
    await service.adoptNotice(ALICE, "paidfix:a");
    assert.equal(provider.detailCalls, 1);

    await service.adoptNotice(BOB, "paidfix:a");
    assert.equal(provider.detailCalls, 1, "缓存命中不再抓取");
    const bob = await walletState(pool, BOB.userId);
    assert.equal(bob.paid, 70, "Bob 缓存命中也扣 80（免费担50付费担30）——产品决策：每人首次都扣");
  });

  test("insufficient balance: hard 402 block, no fetch, no charge, no adoption", async () => {
    await seedWallet(pool, ALICE, 29); // 29 + 免费50 = 79 < 80
    await assert.rejects(service.adoptNotice(ALICE, "paidfix:a"), (e) => {
      assert.equal(e.code, "insufficient_credits");
      assert.match(e.message, /80 积分/);
      assert.match(e.message, /充值/);
      return true;
    });
    assert.equal(provider.detailCalls, 0, "没产生付费抓取");
    const after1 = await walletState(pool, ALICE.userId);
    assert.equal(after1.paid, 29, "分文未动");
    await assert.rejects(service.getNoticeDetail(ALICE, "paidfix:a"), (e) => e.code === "forbidden", "未标记采用");
  });

  test("free daily quota counts toward the 80", async () => {
    // 当日免费 50 + 付费 40 = 90 ≥ 80：免费优先扣，付费补差额
    await seedWallet(pool, ALICE, 40);
    await credits.grantDaily(ALICE.userId, ALICE.tenantId);
    await service.adoptNotice(ALICE, "paidfix:a");
    const after1 = await walletState(pool, ALICE.userId);
    assert.equal(after1.free, 0, "免费额度先用完 50");
    assert.equal(after1.paid, 10, "付费补差额 30");
  });

  test("failed fetch never charges", async () => {
    await seedWallet(pool, ALICE, 100);
    provider = new FailingFixture([notice("a")]);
    engine = new RadarEngine({ pool, provider, config: { ...DEFAULT_RADAR_CONFIG, minFetchGapMinutes: 0 }, logger: () => {}, now: () => new Date("2026-12-07T02:00:00Z"), sleep: async () => {} });
    service = new RadarService(pool, engine, credits);
    // 重新命中匹配（fixture 公告在同一库内已存在，直接复用雷达行）
    await assert.rejects(service.adoptNotice(ALICE, "paidfix:a"), (e) => e.code === "service_unavailable");
    const after1 = await walletState(pool, ALICE.userId);
    assert.equal(after1.paid, 100, "抓取失败不扣费");
  });

  test("demo provider exempts charging entirely", async () => {
    const demoProvider = new FixtureProvider([notice("a")]);
    const demoEngine = new RadarEngine({ pool, provider: demoProvider, config: { ...DEFAULT_RADAR_CONFIG, minFetchGapMinutes: 0 }, logger: () => {}, now: () => new Date("2026-12-07T02:00:00Z"), sleep: async () => {} });
    const demoService = new RadarService(pool, demoEngine, credits);
    const rule = await demoService.createRule(ALICE, RULE, "127.0.0.1");
    const { done } = await demoService.runOnce(ALICE, rule.ruleId, "127.0.0.1");
    await done;
    // 无钱包、余额为 0 也能采用——演示数据源不扣费
    const result = await demoService.adoptNotice(ALICE, "fixture:a");
    assert.ok(result.detail);
    const { rows: ledger } = await pool.query(`SELECT 1 FROM credit_ledger WHERE user_id = $1 AND kind = 'consume'`, [ALICE.userId]);
    assert.equal(ledger.length, 0, "无消费流水");
  });
});
