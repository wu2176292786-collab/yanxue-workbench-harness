/**
 * 「采用」与付费详情（真实 PostgreSQL + FixtureProvider，不发真实付费请求）：
 *   - 首次采用触发一次详情抓取并落平台缓存；重复采用、其他用户采用都不再抓取；
 *   - 未采用的用户看完整内容一律 403；超平台日限时拒绝且不计费；
 *   - 解锁不自动转入跟进，已有跟进状态不覆盖；跨租户不可见。
 *
 * 需要 YX_TEST_DATABASE_URL。
 */

import { test, describe, before, after, beforeEach } from "node:test";
import assert from "node:assert/strict";

const { loadConfig } = await import("../../spawner/src/config.ts");
const { createPool } = await import("../src/db.ts");
const { createPool: createMigratePool } = await import("../../spawner/src/db.ts");
const { runMigrations } = await import("../../spawner/src/migrate.ts");
const { RadarEngine, DEFAULT_RADAR_CONFIG } = await import("../src/engine.ts");
const { RadarService } = await import("../src/service.ts");
const { FixtureProvider } = await import("../src/provider.ts");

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

class CountingFixture extends FixtureProvider {
  detailCalls = 0;
  async detail(id) { this.detailCalls += 1; return super.detail(id); }
}

describeDb("radar adopt", () => {
  let pool;
  let provider;
  let engine;
  let service;

  before(async () => {
    const config = loadConfig({
      YX_DATABASE_URL: TEST_DB,
      YX_PUBLIC_BASE_URL: "http://127.0.0.1:8080",
      YX_SESSION_SECRET: "s".repeat(48),
      YX_TENANT_TOKEN_SECRET: "t".repeat(48),
      YX_COOKIE_SECURE: "false",
      YX_GATEWAY_MODE: "mock",
    });
    const migrator = createMigratePool(config);
    await runMigrations(migrator);
    await migrator.end();
    pool = createPool(config);
  });
  after(async () => { await pool?.end(); });

  beforeEach(async () => {
    await pool.query(
      `TRUNCATE radar_notice_details, radar_notifications, radar_followups, radar_matches, radar_runs, radar_rules,
                radar_notice_versions, radar_notices, radar_provider_cursors, audit_log, users RESTART IDENTITY CASCADE`,
    );
    for (const u of [ALICE, BOB]) {
      await pool.query(`INSERT INTO users (id, tenant_id, username, password_hash) VALUES ($1, $2, $3, 'test-hash')`, [u.userId, u.tenantId, u.username]);
    }
    provider = new CountingFixture([notice("a")]);
    engine = new RadarEngine({ pool, provider, config: { ...DEFAULT_RADAR_CONFIG, minFetchGapMinutes: 0 }, logger: () => {}, now: () => new Date("2026-12-07T02:00:00Z"), sleep: async () => {} });
    service = new RadarService(pool, engine);

    // Alice 的规则跑出 notice a 的匹配；Bob 的规则也命中同一公告
    for (const u of [ALICE, BOB]) {
      const rule = await service.createRule(u, RULE, "127.0.0.1");
      const { done } = await service.runOnce(u, rule.ruleId, "127.0.0.1");
      await done;
    }
  });

  test("first adopt fetches detail once; repeat and other-user adopts hit the cache", async () => {
    const first = await service.adoptNotice(ALICE, "fixture:a");
    assert.equal(provider.detailCalls, 1);
    assert.equal(first.detail.projectScope, "演示项目范围（演示数据）");
    assert.ok(first.adoptedAt);

    await service.adoptNotice(ALICE, "fixture:a");
    assert.equal(provider.detailCalls, 1, "重复采用不重复扣费");

    // Bob 也必须点采用才能看，但缓存命中、不再付费
    await assert.rejects(service.getNoticeDetail(BOB, "fixture:a"), (e) => e.code === "forbidden");
    await service.adoptNotice(BOB, "fixture:a");
    assert.equal(provider.detailCalls, 1, "平台级缓存共享");
    const bobView = await service.getNoticeDetail(BOB, "fixture:a");
    assert.ok(bobView.detail.contentText.includes("演示"));
  });

  test("unlocking leaves follow-up opt-in without overriding richer states", async () => {
    await service.adoptNotice(ALICE, "fixture:a");
    let view = await service.getNotice(ALICE, "fixture:a");
    assert.equal(view.notice.followupStatus, "none");
    assert.ok(view.notice.adoptedAt);

    await service.setFollowup(ALICE, { noticeId: "fixture:a", followupStatus: "bidding" });
    const again = await service.adoptNotice(ALICE, "fixture:a");
    assert.equal(again.notice.followupStatus, "bidding", "不覆盖已有的投标中");
  });

  test("unadopted users and out-of-scope notices are rejected", async () => {
    await assert.rejects(service.getNoticeDetail(ALICE, "fixture:a"), (e) => e.code === "forbidden");
    await assert.rejects(service.adoptNotice(ALICE, "fixture:zzz"), (e) => e.code === "not_found");
  });

  test("platform daily cap blocks the paid fetch before it happens", async () => {
    engine.config.platformDailyCallLimit = 1; // 每次 rule run 已计 1 次搜索调用
    await assert.rejects(service.adoptNotice(ALICE, "fixture:a"), (e) => e.code === "quota_exceeded");
    assert.equal(provider.detailCalls, 0, "没产生付费调用");
    await assert.rejects(service.getNoticeDetail(ALICE, "fixture:a"), (e) => e.code === "forbidden", "失败不标记采用");
  });

  test("details count toward the same daily budget as searches", async () => {
    const before2 = await engine.callsToday();
    await service.adoptNotice(ALICE, "fixture:a");
    assert.equal(await engine.callsToday(), before2 + 1);
  });
});
