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
const { buildSearchArgs, provinceOf, JianyuProvider } = await import("../src/radar/jianyu-provider.ts");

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

  test("maps a single notice type and pages from the cursor", () => {
    const args = buildSearchArgs({ ...base, noticeTypes: ["采购意向"], cursor: "3" });
    assert.equal(args.info_type, "采购意向");
    assert.equal(args.page, 3);
    assert.equal(buildSearchArgs({ ...base, noticeTypes: ["采购意向", "招标公告"] }).info_type, undefined);
  });
});
