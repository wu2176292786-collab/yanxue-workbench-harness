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
const { buildSearchArgs, provinceOf, parseSearchResult, parseDetailResult, htmlToText, sanitizeNoticeHtml, JianyuProvider } = await import("../src/radar/jianyu-provider.ts");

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
    // 市名含省名前缀时弃省段，不拼出「天津天津市」
    const tj = parseSearchResult(SAMPLE.replace("山西 吕梁市 石楼县", "天津 天津市 滨海新区"), 1);
    assert.equal(tj.items[0].regionName, "天津市滨海新区");
    // 无前缀关系时保持原样拼接
    const hn = parseSearchResult(SAMPLE.replace("山西 吕梁市 石楼县", "河南省 郑州市 金水区"), 1);
    assert.equal(hn.items[0].regionName, "河南省郑州市金水区");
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


describe("detail result parsing", () => {
  const DETAIL = `========================================
       招标采购信息详情（高级字段包）
========================================

【基本信息】
  标讯ID:     abc123
  标题:       某小学租车服务项目公开遴选公告
  项目名称:   某小学租车服务项目
  发布时间:   2026-12-05 09:09:05
  信息类型:   招标（一级）/ 招标（二级）
  地区:       天津 天津市 滨海新区
  项目范围:   为师生公务出行、研学实践提供租车服务。
  剑鱼链接:   https://www.jianyu360.cn/article/content/ABC%2FD.html

【金额信息】
  预算金额:   98000.00 元
  中标金额:   - 元

【关键时间节点】
  报名截止:   2026-12-10 00:00:00
  投标截止:   -
  开标日期:   2026-12-20 09:30:00
  合同签订:   -

【采购单位】
  单位名称:   某小学
  单位类型:   学校
  联系人:     请前往剑鱼标讯官网查看具体信息
  联系电话:   请前往剑鱼标讯官网查看具体信息
  单位地址:   


【公告内容】
遴选公告<br/>   第一条 内容含授权委托等法律用语<br/>   第二条<br/># END #

========================================

---
本次消耗 100 剑鱼币，今日累计 200 剑鱼币。`;

  test("parses sections, amounts, Beijing times and content; '-' stays null", () => {
    const d = parseDetailResult(DETAIL);
    assert.equal(d.projectName, "某小学租车服务项目");
    assert.equal(d.budgetCny, 98000);
    assert.equal(d.winAmountCny, null);
    assert.equal(d.signupDeadlineAt, "2026-12-09T16:00:00.000Z");
    assert.equal(d.bidDeadlineAt, null);
    assert.equal(d.openAt, "2026-12-20T01:30:00.000Z");
    assert.equal(d.buyerType, "学校");
    assert.equal(d.buyerAddress, null, "空值地址不串行到下一节");
    assert.ok(d.sourceUrl?.startsWith("https://www.jianyu360.cn/"));
    assert.ok(d.contentText.includes("遴选公告"));
    assert.ok(!d.contentText.includes("END"), "正文去掉收尾标记");
    assert.ok(!d.contentText.includes("<br"), "HTML 已转文本");
  });

  test("legal boilerplate containing 授权 does not trip the auth detector", () => {
    assert.doesNotThrow(() => parseDetailResult(DETAIL));
  });

  test("unrecognized formats throw instead of silent empties", () => {
    assert.throws(() => parseDetailResult("随便什么返回"), (e) => e.kind === "format");
    assert.throws(() => parseDetailResult("【调用未执行】需授权后继续 _auth_token=x"), (e) => e.kind === "auth");
  });

  test("htmlToText unescapes entities and collapses whitespace", () => {
    assert.equal(htmlToText("a<br/>b&amp;c&nbsp;d"), "a\nb&c d");
  });
});

describe("notice html sanitizing", () => {
  test("keeps paragraphs, bold, lists and tables; drops scripts, attributes, links and images", () => {
    const out = sanitizeNoticeHtml('<p onclick="x()">段 <b>粗</b> &amp; <a href="javascript:1">链</a></p><script>alert(1)</script><table border=1><tr><td colspan="2" style="x">头</td></tr><tr><td>A<img src=x onerror=1></td></tr></table>1 < 2<br/>完');
    assert.equal(out, '<p>段 <b>粗</b> &amp; 链</p><table><tr><td colspan="2">头</td></tr><tr><td>A</td></tr></table>1 &lt; 2<br>完');
    assert.equal(/script|onclick|onerror|javascript|href|style|<img|<a/i.test(out), false);
  });
});

describe("provider holder forwards paid detail", () => {
  test("detail reaches the active data source; absent when none is active", async () => {
    const fixture = new RadarProviderHolder({ dir: null, fixture: true });
    assert.equal(typeof fixture.detail, "function");
    assert.match((await fixture.detail("demo-001")).contentText, /演示/);
    assert.equal(new RadarProviderHolder({ dir: null }).detail, undefined);
  });
});

test("收货地址及摘要里的同名字段不参与项目地区归因", () => {
  for (const [header, expected] of [["    地区: 辽宁 铁岭市\n", "辽宁铁岭市"], ["", null], ["    地区: -\n", null]]) {
    const text = `【1】铁岭联通采购项目\n    ID: tl01\n${header}    摘要: 收货地址为天津市和平区\n    地区：天津 天津市 和平区\n`;
    assert.equal(parseSearchResult(text, 1).items[0].regionName, expected);
  }
});

test("date-only deadlines keep precision, malformed amounts and times stay unverified", async () => {
  const detail = parseDetailResult("【基本信息】\n  预算金额: 100.01 万元\n  报名截止: 2026-12-08\n  投标截止: 2026-02-31 10:00\n  中标金额: 10-20万元\n  开标日期: 2026-12-09\n【公告内容】\n  项目编号: 正文内容");
  assert.equal(detail.budgetCny, 1000100);
  assert.equal(detail.signupDeadlineAt, null);
  assert.equal(detail.signupDeadlineDate, "2026-12-08");
  assert.equal(detail.openDate, "2026-12-09");
  assert.equal(detail.openAt, null);
  assert.equal(detail.bidDeadlineAt, null);
  assert.equal(detail.projectNo, null);
  assert.equal(detail.winAmountCny, null);
  assert.deepEqual(detail.parseWarnings, ["投标截止", "中标金额"]);
});
