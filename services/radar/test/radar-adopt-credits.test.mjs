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

const { loadConfig } = await import("../../spawner/src/config.ts");
const { createPool } = await import("../src/db.ts");
const { createPool: createMigratePool } = await import("../../spawner/src/db.ts");
const { runMigrations } = await import("../../spawner/src/migrate.ts");
const { RadarEngine, DEFAULT_RADAR_CONFIG } = await import("../src/engine.ts");
const { RadarService } = await import("../src/service.ts");
const { FixtureProvider } = await import("../src/provider.ts");
const { CreditsService } = await import("../../spawner/src/credits/service.ts");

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
    const migrator = createMigratePool(config);
    await runMigrations(migrator);
    await migrator.end();
    pool = createPool(config);
  });
  after(async () => { await pool?.end(); });

  beforeEach(async () => {
    await pool.query(
      `TRUNCATE radar_notice_details, radar_notifications, radar_followups, radar_matches, radar_runs, radar_rules,
                radar_notice_versions, radar_notices, radar_provider_cursors, audit_log,
                credit_reservations, credit_ledger, credit_wallets, credit_daily_grants, credit_redemptions, users RESTART IDENTITY CASCADE`,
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
    assert.equal(result.notice.adoptPrice, 80);
    assert.equal((await list(ALICE))[0].adoptPrice, 80);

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
    let lookups = 0;
    const demoService = new RadarService(pool, demoEngine, credits, { id: "official", async lookup() { lookups++; } });
    const rule = await demoService.createRule(ALICE, RULE, "127.0.0.1");
    const { done } = await demoService.runOnce(ALICE, rule.ruleId, "127.0.0.1");
    await done;
    // 无钱包、余额为 0 也能采用——演示数据源不扣费
    const result = await demoService.adoptNotice(ALICE, "fixture:a");
    assert.ok(result.detail);
    assert.equal(result.notice.adoptPrice, 0);
    assert.equal((await demoService.contactCheck(ALICE, "fixture:a", { expectedVersion: 1 })).status, "disabled");
    assert.equal(lookups, 0);
    const { rows: ledger } = await pool.query(`SELECT 1 FROM credit_ledger WHERE user_id = $1 AND kind = 'consume'`, [ALICE.userId]);
    assert.equal(ledger.length, 0, "无消费流水");
  });

  test("stub detail grants adoption without charging and releases the hold", async () => {
    // 桩详情免扣费（2026-12-16 付费实测：政采/合同类公告详情只有
    // 「所属地区+点击查看公告来源+标题」一行桩文本）。权益照常授予，
    // 积分预留释放，无任何消费流水。
    await seedWallet(pool, ALICE, 100);
    provider.detail = async () => {
      provider.detailCalls++;
      return {
        projectName: "天津市南开中学学生北京研学实践活动项目",
        projectScope: null, sourceUrl: "https://www.jianyu360.cn/article/content/xx.html",
        budgetCny: null, winAmountCny: null, signupDeadlineAt: null, bidDeadlineAt: null,
        openAt: null, contractAt: null, buyerType: "学校", buyerAddress: null,
        contentText: "所属地区：天津市 天津市\n   点击查看公告来源：  天津市南开中学学生北京研学实践活动项目竞争性磋商公告",
      };
    };
    const result = await service.adoptNotice(ALICE, "paidfix:a");
    assert.equal(result.stub, true, "返回桩标记");
    const after1 = await walletState(pool, ALICE.userId);
    assert.equal(after1.paid, 100, "分文未扣");
    const { rows: ledger } = await pool.query(`SELECT 1 FROM credit_ledger WHERE user_id = $1 AND kind = 'consume'`, [ALICE.userId]);
    assert.equal(ledger.length, 0, "无消费流水");
    await assertNoHolds();
    // 已授予权益：再看直接返回，带桩标记。
    const again = await service.getNoticeDetail(ALICE, "paidfix:a");
    assert.equal(again.stub, true);
  });

  test("non-stub detail still charges normally alongside stub logic", async () => {
    await seedWallet(pool, ALICE, 100);
    await service.adoptNotice(ALICE, "paidfix:a");
    const result = await service.getNoticeDetail(ALICE, "paidfix:a");
    assert.equal(result.stub, false, "演示全文不是桩");
    const after1 = await walletState(pool, ALICE.userId);
    assert.equal(after1.paid, 70, "非桩照常扣费");
  });

  test("detail contacts extraction surfaces plaintext phones from full text", async () => {
    await seedWallet(pool, ALICE, 100);
    provider.detail = async () => {
      provider.detailCalls++;
      return {
        projectName: "x", projectScope: null, sourceUrl: null,
        budgetCny: null, winAmountCny: null, signupDeadlineAt: null, bidDeadlineAt: null,
        openAt: null, contractAt: null, buyerType: null, buyerAddress: null,
        contentText: "9.联系方式\n9.1招标人：某单位\n联系人：李经理\n电话：15910978355\n" + "正文".repeat(500),
      };
    };
    await service.adoptNotice(ALICE, "paidfix:a");
    const result = await service.getNoticeDetail(ALICE, "paidfix:a");
    assert.ok(result.detailContacts?.phones.includes("15910978355"), "正文手机号被提取");
  });

  const id = "paidfix:a";
  async function list(user, params = "") {
    const { parseListQuery } = await import("../src/service.ts");
    return (await service.listOpportunities(user, parseListQuery(new URLSearchParams(params)))).items;
  }
  async function rerun() {
    const rule = (await service.listRules(ALICE)).rules[0];
    return (await service.runOnce(ALICE, rule.ruleId, "ip")).done;
  }
  test("owner-only current detail drives list, deadlines, counts and explicit refresh", async () => {
    await seedWallet(pool, ALICE, 100);
    const { parseDetailResult } = await import("../src/jianyu-provider.ts");
    provider.notices = [notice("a", { budgetCny: null, deadlineDate: null, sourceUrl: null })];
    await rerun();
    let amount = 1000100;
    provider.detail = async () => {
      provider.detailCalls++;
      return parseDetailResult(`【基本信息】
  预算金额: ${amount} 元
  报名截止: 2026-12-08 17:00:00
  投标截止: 2026-12-19 17:00:00
  剑鱼链接: https://example.test/data
【公告内容】
项目负责人需要提供相应证明`);
    };
    const { notice: first } = await service.adoptNotice(ALICE, id);
    assert.equal(first.budgetCny, 1000100);
    assert.equal(first.sourceUrl, "https://example.test/data");
    assert.equal(first.deadlineDate, "2026-12-19");
    assert.equal(first.signupDeadlineAt, "2026-12-08T09:00:00.000Z");
    assert.equal((await list(ALICE, "closing=1"))[0].nextDeadlineKind, "signup");
    assert.equal((await service.overview(ALICE)).counts.closingSoon, 1);
    assert.equal((await list(BOB))[0].budgetCny, null);
    assert.equal((await list(BOB, "closing=1")).length, 0);
    assert.equal((await service.overview(BOB)).counts.closingSoon, 0);
    await service.setFollowup(ALICE, { noticeId: id, followupStatus: "following" });
    provider.notices = [notice("a", { title: "项目停止", noticeType: "终止公告", budgetCny: null, deadlineDate: null })];
    amount = 1300000;
    await rerun();
    await rerun();
    const stale = await service.getNoticeDetail(ALICE, id);
    assert.equal(stale.notice.detailStale, true);
    assert.equal(stale.notice.budgetCny, null);
    assert.equal(stale.detailVersion, 2);
    assert.equal(provider.detailCalls, 1);
    const events = (await service.listNotifications(ALICE)).notifications;
    assert.equal(events.filter(n => n.noticeVersion === 3 && n.eventType === "changed").length, 1);
    const refreshed = await service.adoptNotice(ALICE, id);
    assert.equal(refreshed.notice.budgetCny, 1300000);
    assert.equal(refreshed.notice.detailStale, false);
    assert.equal(refreshed.detailVersion, 3);
    assert.equal(provider.detailCalls, 2);
    assert.equal((await pool.query("SELECT 1 FROM credit_ledger WHERE source='radar_detail'")).rowCount, 1);
  });

  test("detail needs the full 100 coins, cached results cost no more platform budget", async () => {
    for (const user of [ALICE, BOB]) await seedWallet(pool, user, 100);
    const searches = await engine.callsToday();
    const cost = searches * 20 + 100;
    engine.config.platformDailyCoinLimit = cost - 1;
    await assert.rejects(service.adoptNotice(ALICE, id), e => e.code === "quota_exceeded" && /预算/.test(e.message));
    assert.equal(provider.detailCalls, 0);
    assert.equal(await engine.callsToday(), searches);
    await assertNoHolds();
    assert.equal((await pool.query("SELECT 1 FROM credit_ledger WHERE source='radar_detail'")).rowCount, 0);
    engine.config.platformDailyCoinLimit = cost;
    await service.adoptNotice(ALICE, id);
    await service.adoptNotice(BOB, id);
    assert.equal(provider.detailCalls, 1);
    assert.equal((await pool.query("SELECT 1 FROM credit_ledger WHERE source='radar_detail'")).rowCount, 2);
    const summary = await service.adminSummary();
    assert.equal(summary.callsToday, searches + 1);
    assert.equal(summary.coinsToday, cost);
    const { renderAdminRadarPage } = await import("../../spawner/src/http/admin-pages.ts");
    const html = renderAdminRadarPage(summary);
    assert.match(html, /今日数据源调用/);
    assert.match(html, /今日预估成本/);
    assert.match(html, new RegExp(`${cost}\\s*/\\s*${cost} 剑鱼币`));
  });

  test("two different details competing for the last 100 coins permit one upstream request", async () => {
    for (const user of [ALICE, BOB]) await seedWallet(pool, user, 100);
    provider.notices = [notice("a"), notice("b")];
    await rerun();
    await (await service.runOnce(BOB, (await service.listRules(BOB)).rules[0].ruleId, "ip")).done;
    const before = await engine.callsToday();
    engine.config.platformDailyCoinLimit = before * 20 + 100;
    const results = await Promise.allSettled([service.adoptNotice(ALICE, id), service.adoptNotice(BOB, "paidfix:b")]);
    assert.equal(results.filter(r => r.status === "fulfilled").length, 1);
    assert.equal(results.find(r => r.status === "rejected").reason.code, "quota_exceeded");
    assert.equal(provider.detailCalls, 1);
    assert.equal(await engine.callsToday(), before + 1);
    assert.equal((await service.adminSummary()).coinsToday, engine.config.platformDailyCoinLimit);
    await assertNoHolds();
    assert.equal((await pool.query("SELECT 1 FROM credit_ledger WHERE source='radar_detail'")).rowCount, 1);
  });

  test("concurrent users share a cold fetch but each account unlocks once", async () => {
    for (const user of [ALICE, BOB]) await seedWallet(pool, user, 100);
    const real = provider.detail.bind(provider);
    provider.detail = async key => { await new Promise(resolve => setTimeout(resolve, 80)); return real(key); };
    const beforeCalls = await engine.callsToday();
    engine.config.platformDailyCoinLimit = beforeCalls * 20 + 100;
    await Promise.all([ALICE, ALICE, BOB].map(user => service.adoptNotice(user, id)));
    assert.equal(provider.detailCalls, 1);
    assert.equal((await pool.query("SELECT 1 FROM credit_ledger WHERE source='radar_detail'")).rowCount, 2);
    assert.equal(await engine.callsToday(), beforeCalls + 1);
    assert.equal((await service.adminSummary()).callsToday, beforeCalls + 1);
    assert.equal((await service.adminSummary()).coinsToday, beforeCalls * 20 + 100);
  });

  test("failed detail consumes only platform quota, no charge", async () => {
    await seedWallet(pool, ALICE, 100);
    const beforeCalls = await engine.callsToday();
    engine.config.platformDailyCoinLimit = beforeCalls * 20 + 100;
    provider.detail = async () => { throw new Error("down"); };
    await assert.rejects(service.adoptNotice(ALICE, id), e => e.code === "service_unavailable");
    assert.equal(await engine.callsToday(), beforeCalls + 1);
    await assert.rejects(service.adoptNotice(ALICE, id), e => e.code === "quota_exceeded");
    await assertNoHolds();
    assert.equal((await pool.query("SELECT 1 FROM credit_ledger WHERE source='radar_detail'")).rowCount, 0);
  });

  test("hidden across tabs, changes and counts until restored, first match defines today", async () => {
    await seedWallet(pool, ALICE, 100);
    await service.adoptNotice(ALICE, id);
    await service.setFollowup(ALICE, { noticeId: id, starred: true, followupStatus: "following", note: "跟进" });
    await service.dismissOpportunity(ALICE, id, "ip");
    provider.notices = [notice("a", { title: "研学旅行更正" })];
    await rerun();
    for (const tab of ["all", "starred", "following"]) assert.equal((await list(ALICE, "tab=" + tab)).length, 0);
    assert.equal((await list(ALICE, "tab=hidden")).length, 1);
    assert.equal((await service.overview(ALICE)).counts.following, 0);
    assert.equal((await list(BOB)).length, 1);
    await service.restoreOpportunity(ALICE, id, "ip");
    assert.equal((await list(ALICE, "tab=following")).length, 1);
    assert.equal((await service.getNotice(ALICE, id)).notice.note, "跟进");
    assert.equal((await list(ALICE, "today=1")).length, 1);
    await pool.query("UPDATE radar_matches SET created_at='2026-12-06T15:59:59Z' WHERE owner_id=$1 AND notice_version=1", [ALICE.userId]);
    assert.equal((await list(ALICE, "today=1")).length, 0);
    assert.equal((await service.overview(ALICE)).counts.todayNew, 0);
  });

  test("wallet lock prevents two different announcements overspending a single unlock", async () => {
    await seedWallet(pool, ALICE, 40);
    provider.notices = [notice("a"), notice("b")];
    await rerun();
    const real = provider.detail.bind(provider);
    provider.detail = async key => { await new Promise(resolve => setTimeout(resolve, 100)); return real(key); };
    const before = await engine.callsToday();
    const otherProcess = new RadarService(pool, engine, credits);
    const results = await Promise.allSettled([service.adoptNotice(ALICE,id), otherProcess.adoptNotice(ALICE,"paidfix:b")]);
    assert.equal(provider.detailCalls, 1, "只够一条的余额不能触发第二次付费抓取");
    assert.equal(await engine.callsToday(), before + 1);
    assert.equal(results.filter(r => r.status === "fulfilled").length,1);
    assert.equal(results.find(r => r.status === "rejected").reason.code,"insufficient_credits");
    assert.equal((await pool.query("SELECT 1 FROM credit_ledger WHERE source='radar_detail'")).rowCount,1);
    assert.equal((await list(ALICE)).filter(n => n.adoptedAt).length,1);
  });

  async function assertNoHolds() {
    assert.equal((await pool.query("SELECT 1 FROM credit_wallets WHERE reserved_credits<>0")).rowCount, 0);
    assert.equal((await pool.query("SELECT 1 FROM credit_reservations WHERE status='active'")).rowCount, 0);
  }

  test("only one hold for a simultaneous unlock, released on failure and retryable", async () => {
    await seedWallet(pool, ALICE, 30);
    const real = provider.detail.bind(provider);
    const held = [];
    provider.detail = async key => {
      held.push(Number((await pool.query("SELECT reserved_credits FROM credit_wallets WHERE user_id=$1", [ALICE.userId])).rows[0].reserved_credits));
      await new Promise(resolve => setTimeout(resolve, 80));
      if (held.length === 1) throw new Error("unavailable");
      return real(key);
    };
    await assert.rejects(service.adoptNotice(ALICE, id), e => e.code === "service_unavailable");
    await assertNoHolds();
    assert.deepEqual(held, [80]);
    assert.equal((await pool.query("SELECT 1 FROM credit_ledger WHERE source='radar_detail'")).rowCount, 0);
    const other = new RadarService(pool, engine, credits);
    await Promise.all([service.adoptNotice(ALICE, id), other.adoptNotice(ALICE, id)]);
    assert.deepEqual(held, [80,80]);
    assert.deepEqual(await walletState(pool, ALICE.userId), { paid: 0, free: 0 });
    assert.equal((await pool.query("SELECT 1 FROM credit_ledger WHERE source='radar_detail'")).rowCount, 1);
    await assertNoHolds();
  });

  test("an expired credit hold cannot be settled or grant access, cached retry is safe", async () => {
    await seedWallet(pool, ALICE, 30);
    const { CreditBudgetService } = await import("../../spawner/src/credits/budget.ts");
    const real = provider.detail.bind(provider);
    provider.detail = async key => {
      await pool.query("UPDATE credit_reservations SET expires_at=now()-interval '1 minute' WHERE user_id=$1",[ALICE.userId]);
      await new CreditBudgetService(pool).expire();
      return real(key);
    };
    await assert.rejects(service.adoptNotice(ALICE, id), e => e.code === "reservation_not_found");
    await assertNoHolds();
    assert.equal((await service.getNotice(ALICE, id)).notice.adoptedAt, null);
    assert.equal((await pool.query("SELECT 1 FROM credit_ledger WHERE source='radar_detail'")).rowCount, 0);
    assert.ok((await service.adoptNotice(ALICE, id)).adoptedAt);
    assert.equal(provider.detailCalls, 1);
    await assertNoHolds();
  });

  test("a version change during fetch cannot publish or bill an obsolete response", async () => {
    await seedWallet(pool, ALICE, 100);
    await assert.rejects(service.adoptNotice(ALICE, id, 999), e => e.code === "invalid_request");
    assert.equal(provider.detailCalls, 0);
    const real = provider.detail.bind(provider);
    provider.detail = async key => {
      const result = await real(key);
      provider.notices = [notice("a", { title: "研学旅行更正" })];
      await rerun();
      return result;
    };
    await assert.rejects(service.adoptNotice(ALICE, id), e => e.code === "service_unavailable");
    assert.equal((await pool.query("SELECT 1 FROM credit_ledger WHERE source='radar_detail'")).rowCount, 0);
    assert.equal((await pool.query("SELECT 1 FROM radar_notice_details")).rowCount, 0);
    assert.equal((await service.getNotice(ALICE, id)).notice.adoptedAt, null);
    await assertNoHolds();
  });

  test("entitlement failure rolls back payment; cached retry can unlock", async () => {
    await seedWallet(pool, ALICE, 40);
    const real = provider.detail.bind(provider);
    provider.detail = async key => {
      await service.dismissOpportunity(ALICE, id, "ip");
      return real(key);
    };
    await assert.rejects(service.adoptNotice(ALICE, id), e => e.code === "not_found");
    assert.equal((await pool.query("SELECT 1 FROM credit_ledger WHERE source='radar_detail'")).rowCount, 0);
    await assertNoHolds();
    await service.restoreOpportunity(ALICE, id, "ip");
    assert.ok((await service.adoptNotice(ALICE, id)).adoptedAt);
    await assertNoHolds();
    assert.equal(provider.detailCalls, 1);
  });

  test("date-only signup remains actionable until Beijing midnight, expired times excluded", async () => {
    await seedWallet(pool, ALICE, 100);
    const { parseDetailResult } = await import("../src/jianyu-provider.ts");
    provider.detail = async () => parseDetailResult("【基本信息】\n  报名截止: 2026-12-07\n  投标截止: 2026-12-07 09:00");
    const first = (await service.adoptNotice(ALICE, id)).notice;
    assert.equal(first.signupDeadlineAt, null);
    assert.equal(first.signupDeadlineDate, "2026-12-07");
    assert.equal(first.bidExpired, true);
    assert.equal((await list(ALICE,"closing=1")).length, 1);
    engine = new RadarEngine({ pool, provider, config: DEFAULT_RADAR_CONFIG, now: () => new Date("2026-12-07T16:00:00Z") });
    service = new RadarService(pool,engine,credits);
    assert.equal((await list(ALICE,"closing=1")).length, 0);
    assert.equal((await service.overview(ALICE)).counts.closingSoon, 0);
  });

  test("official checks are private, version-bound and independent of wallet and Jianyu billing", async () => {
    let calls = 0;
    const official = { id: "official", async lookup(target) {
      calls++;
      assert.equal(target.title, notice("a").title);
      assert.equal(target.note, undefined);
      return { status: "verified", sourceUrl: "https://www.ccgp.gov.cn/test",
        contacts: [{ role: "project", phone: "010-00000001", person: null, organization: null }] };
    } };
    service = new RadarService(pool, engine, credits, official);
    await pool.query("TRUNCATE radar_contact_usage");
    await seedWallet(pool, ALICE, 100);
    const params = { expectedVersion: 1 };
    await assert.rejects(service.contactCheck(ALICE,id,params), e => e.code === "forbidden");
    await service.adoptNotice(ALICE,id);
    const before = await engine.callsToday();
    const first = await service.contactCheck(ALICE,id,params);
    assert.equal(first.status, "verified");
    assert.equal(first.contacts[0].phone,"010-00000001");
    await assert.rejects(service.contactCheck(BOB,id,params), e => e.code === "forbidden");
    await assert.rejects(service.contactCheck(ALICE,id,{ expectedVersion: 2 }), e => e.code === "invalid_request");
    const second = await service.contactCheck(ALICE,id,{ ...params, refresh: true });
    assert.equal(second.checkedAt, first.checkedAt);
    assert.equal(calls, 1);
    assert.equal((await pool.query("SELECT 1 FROM credit_ledger WHERE source='radar_detail'")).rowCount, 1);
    assert.equal(await engine.callsToday(), before);
    const view = await service.getNoticeDetail(ALICE,id);
    assert.ok(!JSON.stringify(view).includes("010-00000001"));
    provider.notices = [notice("a",{ title: "更正研学旅行" })];
    await rerun();
    await assert.rejects(service.contactCheck(ALICE,id,{ expectedVersion: 2 }), e => e.code === "invalid_request");
    assert.equal(calls, 1);
  });

  test("disabled, switched and demo sources never search or return cached contacts for old unlocks", async () => {
    await pool.query("TRUNCATE radar_contact_usage");
    await seedWallet(pool, ALICE, 100);
    await service.adoptNotice(ALICE, id);
    let calls = 0;
    service = new RadarService(pool, engine, credits, { id: "official", async lookup() {
      calls++;
      return { status: "missing", sourceUrl: null, contacts: [] };
    } });
    const lookup = () => service.contactCheck(ALICE, id, { expectedVersion: 1, refresh: true });
    for (const [obj, field, value] of [
      [provider, "configured", false], [provider, "id", "another"], [provider, "demo", true],
      [engine.config, "enabled", false], [engine.config, "contactDailyLimit", 0],
    ]) {
      const old = obj[field];
      obj[field] = value;
      assert.deepEqual(await lookup(), { status: "disabled", version: 1 });
      obj[field] = old;
    }
    await service.dismissOpportunity(ALICE, id, "ip");
    await assert.rejects(lookup(), e => e.code === "not_found");
    assert.equal(calls, 0);
    assert.equal((await pool.query("SELECT 1 FROM radar_contact_usage")).rowCount, 0);
    await service.restoreOpportunity(ALICE, id, "ip");
    assert.equal((await lookup()).status, "missing");
    provider.configured = false;
    assert.deepEqual(await lookup(), { status: "disabled", version: 1 });
    assert.equal(calls, 1);
    assert.equal((await pool.query("SELECT lookups FROM radar_contact_usage")).rows[0].lookups, 1);
  });

  test("hiding between the initial detail read and claim cancels the search before any quota use", async () => {
    await pool.query("TRUNCATE radar_contact_usage");
    await seedWallet(pool, ALICE, 100);
    await service.adoptNotice(ALICE, id);
    let calls = 0;
    const otherTab = new RadarService(pool, engine, credits, { id: "official", async lookup() {
      calls++;
      return { status: "missing", sourceUrl: null, contacts: [] };
    } });
    otherTab.getNotice = async (...args) => {
      const detail = await service.getNotice(...args);
      await service.dismissOpportunity(ALICE, id, "ip");
      return detail;
    };
    await assert.rejects(otherTab.contactCheck(ALICE, id, { expectedVersion: 1 }), e => e.code === "invalid_request");
    assert.equal(calls, 0);
    assert.equal((await pool.query("SELECT 1 FROM radar_contact_usage")).rowCount, 0);
  });

  test("switching provider during lookup discards the response and releases only that lease", async () => {
    await pool.query("TRUNCATE radar_contact_usage");
    await seedWallet(pool, ALICE, 100);
    await service.adoptNotice(ALICE, id);
    service = new RadarService(pool, engine, credits, { id: "official", async lookup() {
      engine.provider = new FixtureProvider();
      return { status: "missing", sourceUrl: null, contacts: [] };
    } });
    assert.deepEqual(await service.contactCheck(ALICE, id, { expectedVersion: 1 }), { status: "disabled", version: 1 });
    assert.equal((await pool.query("SELECT 1 FROM radar_contact_checks WHERE result IS NOT NULL OR lease_id IS NOT NULL")).rowCount, 0);
    assert.equal((await pool.query("SELECT lookups FROM radar_contact_usage")).rows[0].lookups, 1);
  });

  test("contact lookup coalesces concurrent calls and discards hidden results", async () => {
    await pool.query("TRUNCATE radar_contact_usage");
    await seedWallet(pool, ALICE, 100);
    let release, entered;
    const wait = new Promise(resolve => { release = resolve; });
    const start = new Promise(resolve => { entered = resolve; });
    const official = { id: "official", async lookup() {
      entered();
      await wait;
      return { status: "missing", sourceUrl: null, contacts: [] };
    } };
    service = new RadarService(pool,engine,credits,official);
    await service.adoptNotice(ALICE,id);
    const lookup = () => service.contactCheck(ALICE,id,{ expectedVersion: 1 });
    const first = lookup();
    await start;
    assert.equal((await lookup()).status,"pending");
    await service.dismissOpportunity(ALICE,id,"ip");
    await assert.rejects(lookup(), e => e.code === "not_found");
    await service.restoreOpportunity(ALICE,id,"ip");
    release();
    await assert.rejects(first, e => e.code === "invalid_request");
    assert.equal((await pool.query("SELECT 1 FROM radar_contact_checks WHERE result IS NOT NULL OR lease_id IS NOT NULL")).rowCount,0);
    assert.equal((await pool.query("SELECT lookups FROM radar_contact_usage")).rows[0].lookups, 1);
  });

  test("provider contract accepts enterprise adapter explicitly, errors are private and quota shared", async () => {
    await pool.query("TRUNCATE radar_contact_usage");
    engine.config.contactDailyLimit = 1;
    service = new RadarService(pool,engine,credits,{ id:"jianyu-enterprise", async lookup() { throw new Error("private"); } });
    for (const user of [ALICE, BOB]) {
      await seedWallet(pool,user,100);
      await service.adoptNotice(user,id);
    }
    const view = await service.contactCheck(ALICE,id,{ expectedVersion: 1 });
    assert.equal(view.status,"unavailable");
    assert.ok(!JSON.stringify(view).includes("private"));
    assert.equal((await service.contactCheck(BOB,id,{ expectedVersion: 1 })).status,"limited");
  });

});
