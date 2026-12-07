/**
 * 剑鱼数据源：密钥存储（0600、只显示尾号、换密钥回到未启用）、启用前置条件、
 * MCP 客户端错误映射与参数构造。全部用替身 fetch，不发真实请求、不消耗剑鱼币。
 */

import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const { RadarProviderHolder } = await import("../src/radar/provider-store.ts");
const { callTool, parseRpcBody, classifyMessage, mcpCall } = await import("../src/radar/jianyu.ts");
const { buildSearchArgs, provinceOf, parseSearchResult, JianyuProvider } = await import("../src/radar/jianyu-provider.ts");

const KEY = "jy_test_key_1234567890abcd"; // 测试夹具，不是凭据

function fakeFetch(handler) {
  const calls = [];
  const fn = async (url, init) => {
    calls.push({ url, init, body: JSON.parse(init.body) });
    return handler(calls.at(-1));
  };
  fn.calls = calls;
  return fn;
}
const json = (body, status = 200, headers = {}) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json", ...headers } });

describe("provider key store", () => {
  test("saves with 0600, shows only the tail, reloads from disk", () => {
    const dir = mkdtempSync(join(tmpdir(), "radar-store-"));
    const holder = new RadarProviderHolder({ dir });
    assert.equal(holder.status().hasKey, false);
    holder.saveKey(`  ${KEY}  `, "u_admin");
    const file = join(dir, "radar-provider.json");
    assert.equal(statSync(file).mode & 0o777, 0o600);
    assert.equal(JSON.parse(readFileSync(file, "utf8")).apiKey, KEY);
    const status = holder.status();
    assert.equal(status.keyHint, "…abcd");
    assert.equal(JSON.stringify(status).includes(KEY), false, "状态里不含密钥原文");
    assert.equal(holder.configured, false, "保存密钥不等于开始收费");
    assert.equal(new RadarProviderHolder({ dir }).status().hasKey, true);
  });

  test("rejects malformed keys", () => {
    const holder = new RadarProviderHolder({ dir: mkdtempSync(join(tmpdir(), "radar-store-")) });
    assert.throws(() => holder.saveKey("short", "u"), /密钥格式不正确/);
    assert.throws(() => holder.saveKey("has space inside key", "u"), /密钥格式不正确/);
  });

  test("enable requires a key, a passing test and a ready adapter", async () => {
    const holder = new RadarProviderHolder({ dir: mkdtempSync(join(tmpdir(), "radar-store-")) });
    assert.throws(() => holder.setEnabled(true, "u"), /请先填写剑鱼密钥/);
    holder.saveKey(KEY, "u");
    assert.throws(() => holder.setEnabled(true, "u"), JianyuProvider.ready ? /测试连接/ : /尚未完成联调/);
    holder.setEnabled(false, "u");
    assert.equal(holder.configured, false);
  });

  test("no platform dir means saving fails loudly", () => {
    const holder = new RadarProviderHolder({ dir: null });
    assert.throws(() => holder.saveKey(KEY, "u"), /无法保存密钥/);
  });
});

describe("jianyu MCP client", () => {
  test("sends the key header and reads text content", async () => {
    const f = fakeFetch(() => json({ jsonrpc: "2.0", id: 1, result: { content: [{ type: "text", text: "余额 100 剑鱼币" }] } }));
    const r = await callTool(KEY, "usage_balance", {}, { fetchImpl: f });
    assert.equal(r.text, "余额 100 剑鱼币");
    assert.equal(f.calls[0].init.headers["JianYu-Api-Key"], KEY);
    assert.deepEqual(f.calls[0].body.params, { name: "usage_balance", arguments: {} });
  });

  test("maps tool errors and HTTP status to provider error kinds without leaking bodies", async () => {
    const tool = (text) => fakeFetch(() => json({ jsonrpc: "2.0", id: 1, result: { isError: true, content: [{ type: "text", text }] } }));
    await assert.rejects(callTool(KEY, "search_bidding", {}, { fetchImpl: tool("剑鱼币余额不足，请前往充值") }), (e) => e.kind === "insufficient_balance");
    await assert.rejects(callTool(KEY, "search_bidding", {}, { fetchImpl: tool("API Key 无效") }), (e) => e.kind === "auth");
    await assert.rejects(mcpCall(KEY, "x", {}, { fetchImpl: fakeFetch(() => json({}, 401)) }), (e) => e.kind === "auth");
    await assert.rejects(mcpCall(KEY, "x", {}, { fetchImpl: fakeFetch(() => json({}, 429, { "retry-after": "7" })) }), (e) => e.kind === "rate_limited" && e.retryAfterMs === 7000);
    await assert.rejects(mcpCall(KEY, "x", {}, { fetchImpl: fakeFetch(() => json({}, 502)) }), (e) => e.kind === "network");
    await assert.rejects(mcpCall(KEY, "x", {}, { fetchImpl: async () => { throw new TypeError("fetch failed"); } }), (e) => e.kind === "network" && !e.message.includes(KEY));
  });

  test("parses SSE framed responses", () => {
    assert.deepEqual(parseRpcBody('event: message\ndata: {"jsonrpc":"2.0","id":1,"result":{"ok":1}}\n\n'), { jsonrpc: "2.0", id: 1, result: { ok: 1 } });
    assert.equal(parseRpcBody("<html>"), null);
    assert.equal(classifyMessage("别的错误").kind, "format");
  });
});

describe("search args", () => {
  const base = { regions: [], keywords: ["研学旅行", "综合实践"], requiredKeywords: [], noticeTypes: [], updatedSince: new Date("2026-12-01T00:00:00Z"), cursor: null };

  test("merges keywords into one fuzzy call over the Beijing date window", () => {
    const args = buildSearchArgs(base, new Date("2026-12-07T20:00:00Z"));
    assert.deepEqual(args, { keyword: "研学旅行 综合实践", search_mode: 1, start_date: "2026-12-01", end_date: "2026-12-08" });
  });

  test("passes a province only when all regions are in one province", () => {
    assert.equal(provinceOf(["天津", "天津市滨海新区"]), "天津");
    assert.equal(provinceOf(["天津", "河北"]), null);
    assert.equal(provinceOf(["某个不认识的地方"]), null);
    assert.equal(buildSearchArgs({ ...base, regions: ["河北石家庄"] }).area, "河北");
  });

  test("passes info_type only when every selected type maps to one value", () => {
    assert.equal(buildSearchArgs({ ...base, noticeTypes: ["采购意向"] }).info_type, "采购意向");
    assert.equal(buildSearchArgs({ ...base, noticeTypes: ["竞争性磋商", "竞争性谈判"], cursor: "3" }).info_type, "竞谈");
    assert.equal(buildSearchArgs({ ...base, noticeTypes: ["竞争性磋商", "竞争性谈判"], cursor: "3" }).page, 3);
    // 招标公告对应的剑鱼二级名与一级重名、语义不明，不传
    assert.equal(buildSearchArgs({ ...base, noticeTypes: ["招标公告"] }).info_type, undefined);
    assert.equal(buildSearchArgs({ ...base, noticeTypes: ["采购意向", "招标公告"] }).info_type, undefined);
    // 金额不传给剑鱼（列表无预算字段，服务端过滤会误杀「未公布预算」）
    assert.equal(buildSearchArgs(base).min_amount, undefined);
  });
});

describe("search result parsing", () => {
  const SAMPLE = `========================================
       招标采购信息搜索结果
========================================
关键词: 研学
时间范围: 2026-12-05至2026-12-07
共找到 2 页，当前第 1 页

【1】某县红军东征研学项目监理成交候选人公示
    ID: aa11bb22cc33
    发布时间: 2026-12-07 17:55:33
    地区: 山西 吕梁市 石楼县
    类型: 结果 / 中标
    采购单位: 某县委员会宣传部
    摘要: 委托，于2026年12月7日进行询比采购，现将成交候选人公示如下...

【2】某小学研学活动采购项目公告
    ID: dd44ee55ff66
    发布时间: 2026-12-07 09:01:02
    地区: 新疆 乌鲁木齐市
    类型: 招标 / 竞谈
    采购单位: 某小学
    摘要: 预算金额：150...

========================================
提示：使用 get_bidding_detail 工具，传入标讯ID查看完整详情

---
本次消耗 20 剑鱼币，今日累计 40 剑鱼币。`;

  test("parses items, Beijing time, region join and pagination", () => {
    const page = parseSearchResult(SAMPLE, 1);
    assert.equal(page.items.length, 2);
    assert.equal(page.nextCursor, "2");
    assert.equal(parseSearchResult(SAMPLE, 2).nextCursor, null);
    const [a, b] = page.items;
    assert.equal(a.sourceNoticeId, "jy-aa11bb22cc33");
    assert.equal(a.noticeType, "中标成交");
    assert.equal(a.regionName, "山西吕梁市石楼县");
    assert.equal(a.publishedAt.toISOString(), "2026-12-07T09:55:33.000Z");
    assert.equal(a.budgetCny, null);
    assert.equal(a.deadlineDate, null);
    assert.equal(a.sourceUrl, null);
    assert.equal(b.noticeType, "竞争性磋商");
    assert.equal(b.regionName, "新疆乌鲁木齐市");
  });

  test("unmapped types stay null rather than guessing", () => {
    const text = SAMPLE.replace("结果 / 中标", "招标信用信息 / 合同");
    assert.equal(parseSearchResult(text, 1).items[0].noticeType, null);
  });

  test("auth-confirmation prompts and unrecognized formats throw, never silently yield zero", () => {
    assert.throws(() => parseSearchResult("【调用未执行】需授权后继续 _auth_token=xyz", 1), (e) => e.kind === "auth");
    assert.throws(() => parseSearchResult(" completely unexpected output ", 1), (e) => e.kind === "format");
  });
});
