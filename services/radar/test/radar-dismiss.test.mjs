// 商机删除（软隐藏）——业主维度隐藏匹配行：
// ① 列表消失 ② 详情 404 ③ 重复删除 404 ④ 再次扫描不复活（行仍在、幂等冲突挡住）
// ⑤ 其他用户的同公告匹配不受影响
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

describeDb("radar dismiss", () => {
  let pool, engine, service;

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
    const provider = new FixtureProvider([notice("a")]);
    engine = new RadarEngine({ pool, provider, config: { ...DEFAULT_RADAR_CONFIG, minFetchGapMinutes: 0 }, logger: () => {}, now: () => new Date("2026-12-07T02:00:00Z"), sleep: async () => {} });
    service = new RadarService(pool, engine);
    for (const u of [ALICE, BOB]) {
      const rule = await service.createRule(u, RULE, "127.0.0.1");
      const { done } = await service.runOnce(u, rule.ruleId, "127.0.0.1");
      await done;
    }
  });

  test("dismiss hides from list and detail, never resurrects, other user unaffected", async () => {
    const before1 = await service.listOpportunities(ALICE, {});
    assert.equal(before1.total, 1);

    const res = await service.dismissOpportunity(ALICE, "fixture:a", "127.0.0.1");
    assert.equal(res.hidden, 1);

    const afterList = await service.listOpportunities(ALICE, {});
    assert.equal(afterList.total, 0, "① 列表消失");
    await assert.rejects(service.getNotice(ALICE, "fixture:a"), (e) => e.code === "not_found");
    await assert.rejects(service.dismissOpportunity(ALICE, "fixture:a", "127.0.0.1"), (e) => e.code === "not_found");

    // ④ 再次扫描同一公告：行仍占位，幂等冲突挡不住复活——match 行数不变、依旧隐藏
    const _aliceRule = (await service.listRules(ALICE))[0] ?? (await service.listRules(ALICE)).rules?.[0];
    const rules = await service.listRules(ALICE);
    const ruleId = (rules.rules ?? rules)[0].ruleId;
    const { done } = await service.runOnce(ALICE, ruleId, "127.0.0.1");
    await done;
    const afterRescan = await service.listOpportunities(ALICE, {});
    assert.equal(afterRescan.total, 0, "④ 重扫不复活");

    // ⑤ Bob 的同公告匹配不受影响
    const bobList = await service.listOpportunities(BOB, {});
    assert.equal(bobList.total, 1, "⑤ 其他用户不受影响");
  });
});
