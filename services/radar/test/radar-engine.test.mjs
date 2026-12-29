/**
 * 商机雷达后台引擎（真实 PostgreSQL，数据源为内存 FixtureProvider，绝不发真实付费请求）：
 *   - 增量与去重：重复获取、跨规则命中、更正形成新版本；
 *   - 通知幂等：同一公告版本不重复推送，多规则合并为一条；
 *   - 调度可靠性：租约防重复执行、暂停后不再调度、错过执行只补一次；
 *   - 故障注入：失败不推进游标、失败页续抓、限流重试、平台调用上限；
 *   - 权限隔离：跨用户读取/编辑/执行/收藏/消息全部拒绝。
 *
 * 需要 YX_TEST_DATABASE_URL（建议独立库，测试会清空雷达表与 users）。
 */

import { test, describe, before, after, beforeEach } from "node:test";
import assert from "node:assert/strict";

const { loadConfig } = await import("../../spawner/src/config.ts");
const { createPool } = await import("../src/db.ts");
const { createPool: createMigratePool } = await import("../../spawner/src/db.ts");
const { runMigrations } = await import("../../spawner/src/migrate.ts");
const { RadarEngine, DEFAULT_RADAR_CONFIG } = await import("../src/engine.ts");
const { RadarService } = await import("../src/service.ts");
const { FixtureProvider, UnconfiguredProvider, ProviderError } = await import("../src/provider.ts");

const TEST_DB = process.env.YX_TEST_DATABASE_URL;
const describeDb = TEST_DB ? describe : describe.skip;

const ALICE = { userId: "u_alice", tenantId: "t_alice", username: "alice", displayName: null, role: "user" };
const BOB = { userId: "u_bob", tenantId: "t_bob", username: "bob", displayName: null, role: "user" };

function notice(id, over = {}) {
  return {
    sourceNoticeId: id,
    projectNo: `P-${id}`,
    title: `某区中小学研学旅行服务采购项目 ${id}`,
    buyer: "演示区教育局",
    regionCode: "120116",
    regionName: "天津市滨海新区",
    noticeType: "招标公告",
    budgetCny: 800000,
    publishedAt: new Date("2026-12-06T01:00:00Z"),
    deadlineAt: null,
    deadlineDate: "2026-12-30",
    sourceUrl: `https://example.test/${id}`,
    summary: "研学旅行活动组织",
    ...over,
  };
}

const RULE = {
  name: "天津研学",
  filter: { regions: ["天津"], includeAny: ["研学旅行"], exclude: ["道路施工"] },
  schedule: { mode: "daily", time: "09:00" },
  notification: { mode: "instant" },
};

describeDb("radar engine", () => {
  let pool;
  let provider;
  let engine;
  let service;
  let clock;
  const sleeps = [];

  function build(p = provider, overrides = {}) {
    engine = new RadarEngine({
      pool,
      provider: p,
      config: { ...DEFAULT_RADAR_CONFIG, minFetchGapMinutes: 0, ...overrides },
      logger: () => {},
      now: () => clock,
      sleep: async (ms) => { sleeps.push(ms); },
    });
    service = new RadarService(pool, engine);
  }

  async function runRule(ruleId, owner = ALICE) {
    const { done } = await service.runOnce(owner, ruleId, "127.0.0.1");
    return done;
  }

  async function notifications(user = ALICE) {
    return (await service.listNotifications(user, 100)).notifications;
  }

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

  after(async () => {
    await pool?.end();
  });

  beforeEach(async () => {
    await pool.query(
      `TRUNCATE radar_notifications, radar_followups, radar_matches, radar_runs, radar_rules,
                radar_notice_versions, radar_notices, radar_provider_cursors, audit_log, users RESTART IDENTITY CASCADE`,
    );
    for (const u of [ALICE, BOB]) {
      await pool.query(
        `INSERT INTO users (id, tenant_id, username, password_hash) VALUES ($1, $2, $3, 'test-hash')`,
        [u.userId, u.tenantId, u.username],
      );
    }
    clock = new Date("2026-12-07T02:00:00Z");
    sleeps.length = 0;
    provider = new FixtureProvider([notice("a"), notice("b", { title: "研学基地道路施工工程" }), notice("c", { regionName: "河北省石家庄市" })]);
    build();
  });

  test("first run fetches, filters, matches and notifies once per notice", async () => {
    const rule = await service.createRule(ALICE, RULE, "127.0.0.1");
    const result = await runRule(rule.ruleId);
    assert.equal(result.status, "succeeded");
    assert.equal(result.fetched, 3);
    assert.equal(result.matched, 1, "道路施工被排除、河北不在地区内");
    const list = await service.listOpportunities(ALICE, { tab: "all", type: null, q: null, region: null, closingSoon: false, sort: "published", limit: 20, offset: 0 });
    assert.deepEqual(list.items.map((i) => i.noticeId), ["fixture:a"]);
    assert.equal(list.items[0].demo, true);
    const n = await notifications();
    assert.equal(n.length, 1);
    assert.equal(n[0].eventType, "new");

    // 重复执行：同一公告同一版本不再推送
    clock = new Date(clock.getTime() + 3600_000);
    const again = await runRule(rule.ruleId);
    assert.equal(again.newMatches, 0);
    assert.equal((await notifications()).length, 1);
  });

  test("a correction creates a new version and a single 'changed' notification", async () => {
    const rule = await service.createRule(ALICE, RULE, "127.0.0.1");
    await runRule(rule.ruleId);
    provider.notices = [notice("a", { deadlineDate: "2027-01-05" })];
    clock = new Date(clock.getTime() + 3600_000);
    const result = await runRule(rule.ruleId);
    assert.equal(result.newMatches, 1);
    const detail = await service.getNotice(ALICE, "fixture:a");
    assert.equal(detail.notice.version, 2);
    assert.deepEqual(detail.versions.map((v) => v.changeKind), ["deadline_changed", "created"]);
    const events = (await notifications()).map((x) => x.eventType).sort();
    assert.deepEqual(events, ["changed", "new"]);
  });

  test("two rules matching the same notice merge into one notification", async () => {
    const r1 = await service.createRule(ALICE, RULE, "127.0.0.1");
    const r2 = await service.createRule(ALICE, { ...RULE, name: "研学全国", filter: { includeAny: ["研学"] } }, "127.0.0.1");
    await runRule(r1.ruleId);
    await runRule(r2.ruleId);
    const n = (await notifications()).filter((x) => x.noticeId === "fixture:a");
    assert.equal(n.length, 1);
    assert.deepEqual(n[0].ruleIds.sort(), [r1.ruleId, r2.ruleId].sort());
  });

  test("digest mode writes one summary instead of one message per notice", async () => {
    provider.notices = [notice("a"), notice("d"), notice("e")];
    const rule = await service.createRule(ALICE, { ...RULE, notification: { mode: "digest" } }, "127.0.0.1");
    await runRule(rule.ruleId);
    const n = await notifications();
    assert.equal(n.length, 1);
    assert.equal(n[0].eventType, "digest");
    assert.match(n[0].title, /新增 3 条/);
  });

  test("provider failure keeps the cursor, retries, notifies once per day and resumes", async () => {
    provider.pageSize = 1;
    const rule = await service.createRule(ALICE, RULE, "127.0.0.1");
    // 第一页成功，第二页鉴权失败（不可重试）
    provider.failures = [];
    const realSearch = provider.search.bind(provider);
    let call = 0;
    provider.search = async (q) => {
      call += 1;
      if (call === 2) throw new ProviderError("auth", "bad key");
      return realSearch(q);
    };
    const first = await runRule(rule.ruleId);
    assert.equal(first.status, "partial");
    assert.equal(first.errorKind, "auth");
    const cursor = (await pool.query(`SELECT watermark, cursor FROM radar_provider_cursors`)).rows[0];
    assert.equal(cursor.watermark, null, "失败时不推进水位");
    assert.equal(JSON.parse(cursor.cursor).page, "1", "停在失败页");

    provider.search = realSearch;
    clock = new Date(clock.getTime() + 3600_000);
    const second = await runRule(rule.ruleId);
    assert.equal(second.status, "succeeded");
    assert.equal(second.fetched, 2, "从失败页续抓剩余两页");
    const after = (await pool.query(`SELECT watermark, cursor FROM radar_provider_cursors`)).rows[0];
    assert.equal(after.cursor, null);
    assert.ok(after.watermark);
  });

  test("full failure records run_failed once per day; retryable errors honour Retry-After", async () => {
    const rule = await service.createRule(ALICE, RULE, "127.0.0.1");
    provider.failures = [
      new ProviderError("rate_limited", "429", 4000),
      new ProviderError("timeout", "slow"),
      new ProviderError("network", "down"),
    ];
    const r = await runRule(rule.ruleId);
    assert.equal(r.status, "failed");
    assert.equal(r.apiCalls, 3, "1 次 + 2 次重试，不无限循环");
    assert.deepEqual(sleeps, [4000, 2000]);
    provider.failures = [new ProviderError("network", "down"), new ProviderError("network", "down"), new ProviderError("network", "down")];
    clock = new Date(clock.getTime() + 3600_000);
    await runRule(rule.ruleId);
    const failed = (await notifications()).filter((x) => x.eventType === "run_failed");
    assert.equal(failed.length, 1);
  });

  test("unconfigured provider skips without calls or fake data", async () => {
    build(new UnconfiguredProvider());
    const rule = await service.createRule(ALICE, RULE, "127.0.0.1");
    const r = await runRule(rule.ruleId);
    assert.equal(r.status, "skipped");
    assert.equal(r.apiCalls, 0);
    assert.equal(r.errorKind, "not_configured");
    assert.equal((await pool.query(`SELECT count(*)::int AS n FROM radar_notices`)).rows[0].n, 0);
    assert.equal((await notifications()).length, 0);
    const overview = await service.overview(ALICE);
    assert.equal(overview.provider.configured, false);
  });

  test("platform daily call limit stops further fetching", async () => {
    build(provider, { platformDailyCallLimit: 1 });
    const r1 = await service.createRule(ALICE, RULE, "127.0.0.1");
    const r2 = await service.createRule(BOB, { ...RULE, filter: { includeAny: ["夏令营"] } }, "127.0.0.1");
    assert.equal((await runRule(r1.ruleId)).apiCalls, 1);
    const blocked = await runRule(r2.ruleId, BOB);
    assert.equal(blocked.status, "skipped");
    assert.equal(blocked.errorKind, "platform_limit");
    assert.equal(blocked.apiCalls, 0);
  });

  test("identical queries share one fetch within the gap", async () => {
    build(provider, { minFetchGapMinutes: 30 });
    const r1 = await service.createRule(ALICE, RULE, "127.0.0.1");
    const r2 = await service.createRule(BOB, RULE, "127.0.0.1");
    await runRule(r1.ruleId);
    const second = await runRule(r2.ruleId, BOB);
    assert.equal(second.apiCalls, 0);
    assert.equal(second.matched, 1, "Bob 仍从公告库得到匹配");
    assert.equal(provider.calls, 1);
  });

  test("leases prevent double scheduling; pause stops future runs; missed runs execute once", async () => {
    const rule = await service.createRule(ALICE, RULE, "127.0.0.1");
    clock = new Date("2026-12-10T05:00:00Z"); // 错过了 3 次 09:00
    const [a, b] = await Promise.all([engine.claimDue(5), engine.claimDue(5)]);
    assert.equal(a.length + b.length, 1, "两个并发认领只成功一个");
    const claimed = a[0] ?? b[0];
    await assert.rejects(service.runOnce(ALICE, rule.ruleId, "ip"), /正在执行/);
    await engine.execute(claimed, "schedule");
    const row = (await pool.query(`SELECT next_run_at, lease_until FROM radar_rules WHERE rule_id = $1`, [rule.ruleId])).rows[0];
    assert.equal(row.lease_until, null);
    assert.equal(row.next_run_at.toISOString(), "2026-12-11T01:00:00.000Z", "只补跑一次，下一次按周期");
    assert.equal((await pool.query(`SELECT count(*)::int AS n FROM radar_runs`)).rows[0].n, 1);

    await service.setEnabled(ALICE, rule.ruleId, false, "ip");
    clock = new Date("2026-12-20T05:00:00Z");
    assert.equal((await engine.claimDue(5)).length, 0);
    await service.setEnabled(ALICE, rule.ruleId, true, "ip");
    clock = new Date("2026-12-21T05:00:00Z");
    assert.equal((await engine.claimDue(5)).length, 1);
  });

  test("an expired lease (crashed worker) is taken over", async () => {
    const rule = await service.createRule(ALICE, RULE, "127.0.0.1");
    clock = new Date("2026-12-08T02:00:00Z");
    assert.equal((await engine.claimDue(5)).length, 1);
    assert.equal((await engine.claimDue(5)).length, 0);
    clock = new Date(clock.getTime() + DEFAULT_RADAR_CONFIG.leaseMs + 1000);
    const retaken = await engine.claimDue(5);
    assert.equal(retaken[0]?.rule_id, rule.ruleId);
  });

  test("tenant isolation: Bob cannot read, edit, run, star or read messages of Alice", async () => {
    const rule = await service.createRule(ALICE, RULE, "127.0.0.1");
    await runRule(rule.ruleId);
    await assert.rejects(service.getNotice(BOB, "fixture:a"), /不在你的监测范围/);
    await assert.rejects(service.updateRule(BOB, rule.ruleId, RULE, "ip"), /不存在/);
    await assert.rejects(service.setEnabled(BOB, rule.ruleId, false, "ip"), /不存在/);
    await assert.rejects(service.deleteRule(BOB, rule.ruleId, "ip"), /不存在/);
    await assert.rejects(service.runOnce(BOB, rule.ruleId, "ip"), /不存在/);
    await assert.rejects(service.setFollowup(BOB, { noticeId: "fixture:a", starred: true }), /不在你的监测范围/);
    assert.equal((await service.listRules(BOB)).rules.length, 0);
    assert.equal((await service.listOpportunities(BOB, { tab: "all", type: null, q: null, region: null, closingSoon: false, sort: "published", limit: 20, offset: 0 })).items.length, 0);
    const aliceMsg = (await notifications(ALICE))[0];
    await service.markRead(BOB, { ids: [aliceMsg.id] });
    assert.equal((await notifications(ALICE))[0].read, false);
    assert.equal((await service.listRuns(BOB, rule.ruleId)).runs.length, 0);
  });

  test("starring keeps the notice, counters and following tab work", async () => {
    const rule = await service.createRule(ALICE, RULE, "127.0.0.1");
    await runRule(rule.ruleId);
    await service.setFollowup(ALICE, { noticeId: "fixture:a", starred: true, followupStatus: "following" });
    const overview = await service.overview(ALICE);
    assert.equal(overview.counts.starred, 1);
    assert.equal(overview.counts.following, 1);
    assert.equal(overview.counts.todayNew, 1);
    const starred = await service.listOpportunities(ALICE, { tab: "starred", type: null, q: null, region: null, closingSoon: false, sort: "deadline", limit: 20, offset: 0 });
    assert.equal(starred.items.length, 1);
    await service.deleteRule(ALICE, rule.ruleId, "ip");
    const kept = await service.getNotice(ALICE, "fixture:a");
    assert.equal(kept.notice.starred, true);
  });

  test("per-user rule cap and manual run quota", async () => {
    build(provider, { maxRulesPerUser: 2, manualRunsPerDay: 1 });
    const r = await service.createRule(ALICE, RULE, "ip");
    await service.createRule(ALICE, RULE, "ip");
    await assert.rejects(service.createRule(ALICE, RULE, "ip"), /最多 2 条/);
    await runRule(r.ruleId);
    await assert.rejects(service.runOnce(ALICE, r.ruleId, "ip"), /手动执行次数已用完/);
  });

  test("list filters: type chips, search and closing soon", async () => {
    provider.notices = [
      notice("a"),
      notice("f", { noticeType: "采购意向", deadlineDate: "2026-12-09" }),
      notice("g", { title: "研学旅行%特殊_字符", deadlineDate: null, budgetCny: null }),
    ];
    const rule = await service.createRule(ALICE, RULE, "ip");
    await runRule(rule.ruleId);
    const base = { tab: "all", type: null, q: null, region: null, closingSoon: false, sort: "published", limit: 20, offset: 0 };
    const all = await service.listOpportunities(ALICE, base);
    assert.equal(all.total, 3);
    assert.deepEqual(all.typeCounts, { 招标公告: 2, 采购意向: 1 });
    assert.equal((await service.listOpportunities(ALICE, { ...base, type: "采购意向" })).items.length, 1);
    assert.equal((await service.listOpportunities(ALICE, { ...base, q: "%特殊_" })).items.length, 1);
    assert.equal((await service.listOpportunities(ALICE, { ...base, q: "%" })).items.length, 1, "通配符被转义");
    const closing = await service.listOpportunities(ALICE, { ...base, closingSoon: true });
    assert.deepEqual(closing.items.map((i) => i.noticeId), ["fixture:f"]);
    assert.equal((await service.overview(ALICE)).counts.closingSoon, 1);
    const g = all.items.find((i) => i.noticeId === "fixture:g");
    assert.equal(g.budgetCny, null);
    assert.equal(g.remainingDays, null);
  });

  test("same timestamp keyset scan finds hit after 5000, resumes after 10000 across restart", async () => {
    const rule = await service.createRule(ALICE, RULE, "ip");
    await pool.query(`INSERT INTO radar_notices(notice_id,provider,source_notice_id,title,content_hash,updated_at)
      SELECT 'fixture:p'||lpad(i::text,5,'0'),'fixture','p'||lpad(i::text,5,'0'),'无关公告','hash',$1
      FROM generate_series(1,10001) i`, [clock]);
    provider.notices = [notice("p05001x"),notice("z")];
    const first = await runRule(rule.ruleId);
    assert.equal(first.status,"partial");
    assert.equal(first.newMatches,1);
    assert.equal((await service.listRules(ALICE)).rules[0].lastSuccessAt,null);
    build();
    clock = new Date(clock.getTime()+3600_000);
    const second = await runRule(rule.ruleId);
    assert.equal(second.status,"succeeded");
    assert.equal(second.newMatches,1);
    assert.deepEqual((await notifications()).map(n => n.noticeId).sort(),["fixture:p05001x","fixture:z"]);
    assert.equal((await pool.query("SELECT match_cursor FROM radar_rules WHERE rule_id=$1",[rule.ruleId])).rows[0].match_cursor,null);
  });

  test("default 1000 coins allow ten fresh details and block the eleventh before the provider", async () => {
    provider.notices = Array.from({ length: 11 }, (_, i) => notice(`item${i}`));
    const rule = await service.createRule(ALICE, RULE, "ip");
    assert.equal((await runRule(rule.ruleId)).matched, 11);
    clock = new Date("2026-12-07T16:00:00Z"); // 零点后只读昨日已命中的公告，不占今天的检索额度。
    const fetched = [];
    const detail = provider.detail.bind(provider);
    provider.detail = async id => { fetched.push(id); return detail(id); };
    for (let i = 0; i < 10; i++) await service.adoptNotice(ALICE, `fixture:item${i}`);
    await assert.rejects(service.adoptNotice(ALICE, "fixture:item10"), e => e.code === "quota_exceeded");
    assert.equal(fetched.length, 10);
    assert.deepEqual(await engine.usageToday(), { calls: 10, coins: 1000 });
  });

  test("coin budget includes each failed attempt and retry, then resets at Beijing midnight", async () => {
    build(provider, { platformDailyCoinLimit: 59 });
    provider.failures = [new ProviderError("timeout", "slow"), new ProviderError("timeout", "slow")];
    const rule = await service.createRule(ALICE, RULE, "ip");
    const limited = await runRule(rule.ruleId);
    assert.equal(limited.errorKind, "platform_limit");
    assert.equal(limited.apiCalls, 2);
    assert.equal(provider.calls, 2, "剩余 19 剑鱼币时不发起第三次检索");
    assert.equal((await service.adminSummary()).coinsToday, 40);
    clock = new Date("2026-12-07T16:00:00Z");
    assert.equal((await service.adminSummary()).coinsToday, 0);
    assert.equal((await runRule(rule.ruleId)).status, "succeeded");
    assert.equal((await service.adminSummary()).coinsToday, 20);
  });

  test("legacy search totals and version-zero details survive restart and missing foreign keys", async () => {
    await pool.query(`INSERT INTO radar_call_attempts(started_at,notice_version,units,state) VALUES
      ($1,NULL,3,'legacy'), ($1,0,1,'legacy'), ($1,2,1,'failed'), ($1,1,1,'running')`, [clock]);
    build(provider, { platformDailyCoinLimit: 380 });
    const summary = await service.adminSummary();
    assert.equal(summary.callsToday, 6);
    assert.equal(summary.coinsToday, 360);
    const rule = await service.createRule(ALICE, RULE, "ip");
    assert.equal((await runRule(rule.ruleId)).apiCalls, 1);
    build(provider, { platformDailyCoinLimit: 380 });
    assert.equal((await runRule(rule.ruleId)).apiCalls, 0);
    assert.equal((await service.adminSummary()).coinsToday, 380);
  });

  test("zero coin budget disables new searches even when the call count is unused", async () => {
    build(provider, { platformDailyCoinLimit: 0 });
    const rule = await service.createRule(ALICE, RULE, "ip");
    const result = await runRule(rule.ruleId);
    assert.equal(result.errorKind, "platform_limit");
    assert.equal(provider.calls, 0);
    assert.equal(await engine.callsToday(), 0);
  });

  test("atomic budget covers competing searches and retries", async () => {
    build(provider, { platformDailyCallLimit: 1 });
    provider.failures = [new ProviderError("timeout", "slow")];
    const r1 = await service.createRule(ALICE, RULE, "ip");
    const r2 = await service.createRule(BOB, { ...RULE, filter: { includeAny: ["夏令营"] } }, "ip");
    const results = await Promise.all([runRule(r1.ruleId), runRule(r2.ruleId,BOB)]);
    assert.equal(results.reduce((n,r) => n+r.apiCalls,0),1);
    assert.equal(provider.calls,1);
    assert.equal(await engine.callsToday(),1);
  });
});
