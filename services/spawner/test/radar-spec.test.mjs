/**
 * 商机雷达纯逻辑：规则校验、匹配口径（AND/OR、排除词、金额边界、地区、公告类型、
 * 未知截止日期）、北京时间调度、公告版本判定。不连数据库、不发请求。
 */

import { test, describe } from "node:test";
import assert from "node:assert/strict";

const { parseRuleInput, matchNotice, nextRunAt, remainingDays, queryFingerprint } = await import("../src/radar/spec.ts");
const { contentHash, changeKind } = await import("../src/radar/engine.ts");

const LIMITS = { minIntervalHours: 2 };
const NOW = new Date("2026-12-07T02:00:00Z"); // 北京时间 2026-12-07 10:00

function rule(filter = {}, extra = {}) {
  return parseRuleInput({
    name: "天津中小学研学项目",
    filter: { includeAny: ["研学旅行", "综合实践"], ...filter },
    schedule: { mode: "daily", time: "09:00" },
    ...extra,
  }, LIMITS);
}

function notice(over = {}) {
  return {
    sourceNoticeId: "n1",
    projectNo: "P-1",
    title: "某区中小学研学旅行服务采购项目",
    buyer: "滨海新区教育局",
    regionCode: "120116",
    regionName: "天津市滨海新区",
    noticeType: "招标公告",
    budgetCny: 800000,
    publishedAt: new Date("2026-12-06T01:00:00Z"),
    deadlineAt: null,
    deadlineDate: "2026-12-18",
    sourceUrl: "https://example.test/n1",
    summary: "研学旅行活动组织与课程服务",
    ...over,
  };
}

test("radar counts calls and estimated provider coins separately", async () => {
  const { loadConfig } = await import("../src/config.ts");
  const base = {
    YX_DATABASE_URL: "postgres://127.0.0.1/radar_test", YX_PUBLIC_BASE_URL: "http://127.0.0.1:8080",
    YX_SESSION_SECRET: "s".repeat(48), YX_TENANT_TOKEN_SECRET: "t".repeat(48),
    YX_COOKIE_SECURE: "false", YX_GATEWAY_MODE: "mock", YX_RADAR_DAILY_CALL_LIMIT: "37",
  };
  assert.equal(loadConfig(base).radar.platformDailyCoinLimit, 1000);
  for (const value of [0, 99, 1000]) {
    const { radar } = loadConfig({ ...base, YX_RADAR_DAILY_COIN_LIMIT: String(value) });
    assert.equal(radar.platformDailyCallLimit, 37);
    assert.equal(radar.platformDailyCoinLimit, value);
  }
  for (const value of ["-1", "1.5", "invalid", "1000000001"]) {
    assert.throws(() => loadConfig({ ...base, YX_RADAR_DAILY_COIN_LIMIT: value }), /YX_RADAR_DAILY_COIN_LIMIT/);
  }
});

describe("rule validation", () => {
  test("normalises the documented example contract", () => {
    const r = parseRuleInput({
      name: "京津冀研学服务监测（示例）",
      filter: {
        regions: ["天津", "河北"],
        includeAny: ["研学旅行", "劳动教育", "综合实践", "研学旅行"],
        exclude: ["道路施工", "实验器材"],
        budgetMinCny: 100000,
        budgetMaxCny: null,
        includeUnknownBudget: true,
        noticeTypes: ["采购意向", "招标公告", "竞争性磋商", "更正公告"],
        minRemainingDays: 3,
        includeUnknownDeadline: true,
      },
      schedule: { mode: "daily", time: "09:00", timezone: "Asia/Shanghai" },
      notification: { mode: "digest", channels: ["in_app", "email"] },
    }, LIMITS);
    assert.deepEqual(r.filter.includeAny, ["研学旅行", "劳动教育", "综合实践"]);
    assert.equal(r.filter.excludeScope, "title");
    assert.equal(r.filter.minRemainingDays, 3);
    assert.deepEqual(r.notification, { mode: "digest", channels: ["in_app"] });
    assert.equal(r.schedule.timezone, "Asia/Shanghai");
  });

  test("rejects empty keywords, inverted budgets, unknown types and keyword/exclude overlap", () => {
    assert.throws(() => rule({ includeAny: [] }), /至少填写一个关键词/);
    assert.throws(() => rule({ budgetMinCny: 500, budgetMaxCny: 100 }), /最低预算不能高于最高预算/);
    assert.throws(() => rule({ noticeTypes: ["随便"] }), /不支持的公告类型/);
    assert.throws(() => rule({ exclude: ["研学旅行"] }), /同时出现在关键词和排除词/);
    assert.throws(() => rule({ budgetMinCny: -1 }), /0 以上的金额/);
    assert.throws(() => parseRuleInput({ filter: { includeAny: ["x"] } }, LIMITS), /起个名字/);
  });

  test("schedule respects the entitlement floor", () => {
    assert.throws(() => rule({}, { schedule: { mode: "interval", everyHours: 1 } }), /最快每 2 小时/);
    assert.equal(rule({}, { schedule: { mode: "interval", everyHours: 2 } }).schedule.everyHours, 2);
    assert.throws(() => rule({}, { schedule: { mode: "daily", time: "25:00" } }), /HH:MM/);
    assert.throws(() => rule({}, { schedule: { mode: "weekly", weekdays: [], time: "09:00" } }), /星期/);
    assert.throws(() => parseRuleInput({ name: "a", filter: { includeAny: ["x"] }, schedule: { mode: "daily", time: "09:00" } }, { minIntervalHours: 48 }), /最快每 48 小时/);
  });
});

describe("matching", () => {
  test("OR keywords hit title or summary and report which words matched", () => {
    const reason = matchNotice(rule().filter, notice(), NOW);
    assert.deepEqual(reason.keywords, ["研学旅行"]);
    assert.equal(matchNotice(rule({ includeAny: ["夏令营"] }).filter, notice(), NOW), null);
  });

  test("AND keywords must all appear", () => {
    assert.ok(matchNotice(rule({ includeAll: ["研学旅行", "课程服务"] }).filter, notice(), NOW));
    assert.equal(matchNotice(rule({ includeAll: ["研学旅行", "冬令营"] }).filter, notice(), NOW), null);
  });

  test("exclude words default to the title so a service tender with equipment clauses survives", () => {
    const n = notice({ summary: "研学旅行服务，含实验器材租赁" });
    assert.ok(matchNotice(rule({ exclude: ["实验器材"] }).filter, n, NOW));
    assert.equal(matchNotice(rule({ exclude: ["实验器材"], excludeScope: "all" }).filter, n, NOW), null);
    assert.equal(matchNotice(rule({ exclude: ["道路施工"] }).filter, notice({ title: "研学基地道路施工工程" }), NOW), null);
  });

  test("budget boundaries are inclusive and unknown budgets follow the switch", () => {
    assert.ok(matchNotice(rule({ budgetMinCny: 800000 }).filter, notice(), NOW));
    assert.ok(matchNotice(rule({ budgetMaxCny: 800000 }).filter, notice(), NOW));
    assert.equal(matchNotice(rule({ budgetMinCny: 800000.01 }).filter, notice(), NOW), null);
    const unknown = notice({ budgetCny: null });
    assert.equal(matchNotice(rule({ budgetMinCny: 100000 }).filter, unknown, NOW).budget, "unknown");
    assert.equal(matchNotice(rule({ budgetMinCny: 100000, includeUnknownBudget: false }).filter, unknown, NOW), null);
    assert.equal(matchNotice(rule().filter, unknown, NOW).budget, "not_limited");
  });

  test("regions match by name with province/city suffixes stripped", () => {
    assert.equal(matchNotice(rule({ regions: ["天津市"] }).filter, notice(), NOW).region, "天津市");
    assert.equal(matchNotice(rule({ regions: ["河北"] }).filter, notice(), NOW), null);
  });

  test("notice types filter only when set", () => {
    assert.ok(matchNotice(rule({ noticeTypes: ["招标公告"] }).filter, notice(), NOW));
    assert.equal(matchNotice(rule({ noticeTypes: ["采购意向"] }).filter, notice(), NOW), null);
    assert.equal(matchNotice(rule({ noticeTypes: ["采购意向"] }).filter, notice({ noticeType: null }), NOW), null);
  });

  test("missing deadlines are not treated as expired", () => {
    const missing = notice({ deadlineDate: null, deadlineAt: null });
    assert.equal(matchNotice(rule({ minRemainingDays: 3 }).filter, missing, NOW).deadline, "unknown");
    assert.equal(matchNotice(rule({ minRemainingDays: 3, includeUnknownDeadline: false }).filter, missing, NOW), null);
  });

  test("remaining days count Beijing calendar days, date-only deadlines stay dates", () => {
    assert.equal(remainingDays({ deadlineAt: null, deadlineDate: "2026-12-10" }, NOW), 3);
    // 2026-12-09 23:30 北京时间 = 15:30Z；仍算 12-09
    assert.equal(remainingDays({ deadlineAt: new Date("2026-12-09T15:30:00Z"), deadlineDate: null }, NOW), 2);
    assert.ok(matchNotice(rule({ minRemainingDays: 3 }).filter, notice({ deadlineDate: "2026-12-10" }), NOW));
    assert.equal(matchNotice(rule({ minRemainingDays: 4 }).filter, notice({ deadlineDate: "2026-12-10" }), NOW), null);
    assert.equal(matchNotice(rule({ minRemainingDays: 0 }).filter, notice({ deadlineDate: "2026-12-06" }), NOW), null);
  });
});

describe("schedule (Asia/Shanghai)", () => {
  test("daily 09:00 Beijing is 01:00Z, next day when already past", () => {
    const s = { mode: "daily", time: "09:00", timezone: "Asia/Shanghai" };
    assert.equal(nextRunAt(s, new Date("2026-12-06T23:00:00Z")).toISOString(), "2026-12-07T01:00:00.000Z");
    assert.equal(nextRunAt(s, NOW).toISOString(), "2026-12-08T01:00:00.000Z");
    assert.equal(nextRunAt(s, new Date("2026-12-07T01:00:00Z")).toISOString(), "2026-12-08T01:00:00.000Z");
  });

  test("weekly picks the next listed weekday (1 = Monday)", () => {
    const s = { mode: "weekly", weekdays: [1, 5], time: "08:30", timezone: "Asia/Shanghai" };
    // 2026-12-07 is Monday; 10:00 Beijing is past 08:30 → Friday 12-11
    assert.equal(nextRunAt(s, NOW).toISOString(), "2026-12-11T00:30:00.000Z");
  });

  test("interval adds hours", () => {
    assert.equal(nextRunAt({ mode: "interval", everyHours: 2, timezone: "Asia/Shanghai" }, NOW).toISOString(), "2026-12-07T04:00:00.000Z");
  });

  test("query fingerprint ignores order and case but not keywords", () => {
    const a = rule({ includeAny: ["研学旅行", "综合实践"], regions: ["天津", "河北"] }).filter;
    const b = rule({ includeAny: ["综合实践", "研学旅行"], regions: ["河北", "天津"], budgetMinCny: 5 }).filter;
    const c = rule({ includeAny: ["研学旅行"] }).filter;
    assert.equal(queryFingerprint("p", a), queryFingerprint("p", b));
    assert.notEqual(queryFingerprint("p", a), queryFingerprint("p", c));
  });
});

describe("notice versions", () => {
  test("hash ignores fetch-only fields but tracks substantive ones", () => {
    const base = notice();
    assert.equal(contentHash(base), contentHash({ ...base, sourceUrl: "https://example.test/other", publishedAt: new Date() }));
    assert.notEqual(contentHash(base), contentHash({ ...base, deadlineDate: "2026-12-25" }));
  });

  test("change kind prefers deadline, then budget, then type", () => {
    assert.equal(changeKind(["summary", "deadlineDate"]), "deadline_changed");
    assert.equal(changeKind(["budgetCny"]), "budget_changed");
    assert.equal(changeKind(["noticeType"]), "type_changed");
    assert.equal(changeKind(["title"]), "content_changed");
  });
});
