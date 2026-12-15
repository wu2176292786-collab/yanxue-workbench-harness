/**
 * 商机雷达桥 `/__yx/radar/*` 的 HTTP 边界（不连数据库，服务用替身）：
 * 身份只来自平台会话；写操作必须 JSON + 同源 Origin；跨源读取 403；
 * 雷达未启用时诚实返回 503。
 */

import { test, describe, before, after } from "node:test";
import assert from "node:assert/strict";
import { createServer, request as httpRequest } from "node:http";

const { InstanceProxy } = await import("../src/proxy/instance-proxy.ts");
const { AppError } = await import("../src/errors.ts");

const AUTHORITY = "i-abc.i.example.test";
const SESSION = "session-token-test";
const user = { userId: "u1", tenantId: "t1", username: "alice", displayName: null, role: "user" };

function makeProxy(radar) {
  return new InstanceProxy({
    config: { cookieName: "yx_session", publicBaseUrl: "https://app.example.test", instances: { hostDomain: "i.example.test" } },
    pool: {},
    auth: { async currentUser(token) { return token === SESSION ? user : null; } },
    manager: {},
    repo: {},
    radar,
    logger: () => {},
  });
}

describe("radar bridge", () => {
  const calls = [];
  let server;
  let port;
  let radar = null;

  const fake = {
    async overview(u) { calls.push(["overview", u.userId]); return { ok: true }; },
    async createRule(u, body) { calls.push(["createRule", u.userId, body.tenantId]); return { ruleId: "r1" }; },
    async getNotice(u, id) { calls.push(["getNotice", u.userId, id]); if (id === "missing") throw new AppError("not_found", { message: "这条商机不存在" }); return { notice: { noticeId: id } }; },
    async listOpportunities(u, q) { calls.push(["list", u.userId, q.limit, q.tab]); return { items: [] }; },
    async runOnce(u, id) { calls.push(["run", u.userId, id]); return { runId: "run_1", done: Promise.resolve() }; },
    async contactCheck(u, id, body) { calls.push(["contacts", u.userId, id, body.expectedVersion]); return { status: "missing" }; },
    async adoptNotice(u, id) { calls.push(["adopt", u.userId, id]); return { ok: true }; },
    async getNoticeDetail(u, id) { calls.push(["detail", u.userId, id]); return { ok: true }; },
  };

  function call(path, { method = "GET", headers = {}, body } = {}) {
    return new Promise((resolve, reject) => {
      const req = httpRequest({ host: "127.0.0.1", port, path, method, headers: { host: AUTHORITY, ...headers } }, (res) => {
        const chunks = [];
        res.on("data", (c) => chunks.push(c));
        res.on("end", () => {
          const text = Buffer.concat(chunks).toString("utf8");
          let json = null;
          try { json = JSON.parse(text); } catch { /* html */ }
          resolve({ status: res.statusCode, json });
        });
      });
      req.on("error", reject);
      if (body !== undefined) req.write(body);
      req.end();
    });
  }

  const cookie = { cookie: `yx_session=${SESSION}` };
  const sameOrigin = { ...cookie, origin: `https://${AUTHORITY}`, "content-type": "application/json" };

  before(async () => {
    server = createServer((req, res) => { void makeProxy(radar).handleHttp(req, res); });
    await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
    port = server.address().port;
  });
  after(async () => { await new Promise((resolve) => server.close(resolve)); });

  test("returns 503 when radar is not wired", async () => {
    radar = null;
    const res = await call("/__yx/radar/overview", { headers: cookie });
    assert.equal(res.status, 503);
    radar = fake;
  });

  test("reads use the session user and ignore query identity", async () => {
    radar = fake;
    calls.length = 0;
    const res = await call("/__yx/radar/overview?userId=u2", { headers: cookie });
    assert.equal(res.status, 200);
    assert.deepEqual(calls, [["overview", "u1"]]);
    await call("/__yx/radar/opportunities?limit=9999&tab=starred", { headers: cookie });
    assert.deepEqual(calls.at(-1), ["list", "u1", 50, "starred"]);
  });

  test("cross-origin reads are rejected", async () => {
    calls.length = 0;
    const res = await call("/__yx/radar/overview", { headers: { ...cookie, origin: "https://evil.example.test" } });
    assert.equal(res.status, 403);
    assert.deepEqual(calls, []);
  });

  test("writes require Origin and JSON", async () => {
    calls.length = 0;
    const body = JSON.stringify({ name: "x", tenantId: "t_other" });
    assert.equal((await call("/__yx/radar/rules", { method: "POST", headers: { ...cookie, "content-type": "application/json" }, body })).status, 403);
    assert.equal((await call("/__yx/radar/rules", { method: "POST", headers: { ...sameOrigin, "content-type": "text/plain" }, body })).status, 415);
    const ok = await call("/__yx/radar/rules", { method: "POST", headers: sameOrigin, body });
    assert.equal(ok.status, 200);
    assert.deepEqual(calls, [["createRule", "u1", "t_other"]], "服务层拿到的是会话用户；body 里的 tenantId 由服务忽略");
  });

  test("run returns 202 immediately; errors keep their status and message", async () => {
    const run = await call("/__yx/radar/rules/r1/run", { method: "POST", headers: sameOrigin, body: "{}" });
    assert.equal(run.status, 202);
    assert.equal(run.json.runId, "run_1");
    calls.length = 0;
    const encoded = await call(`/__yx/radar/notices/${encodeURIComponent("fixture:demo-002")}`, { headers: cookie });
    assert.equal(encoded.status, 200);
    assert.deepEqual(calls, [["getNotice", "u1", "fixture:demo-002"]], "公告编号里的冒号经 URL 编码后能解码");
    assert.equal((await call("/__yx/radar/notices/%E0%A4%A", { headers: cookie })).status, 404);
    assert.equal((await call(`/__yx/radar/notices/${encodeURIComponent("a/../b")}`, { headers: cookie })).status, 404);
    const missing = await call("/__yx/radar/notices/missing", { headers: cookie });
    assert.equal(missing.status, 404);
    assert.match(missing.json.message, /不存在/);
  });

  test("unauthenticated requests go to login and never reach the service", async () => {
    calls.length = 0;
    const res = await call("/__yx/radar/overview");
    assert.equal(res.status, 303);
    assert.deepEqual(calls, []);
  });

  test("only same-origin contact checks reach the service, using the session identity", async () => {
    radar = fake;
    calls.length = 0;
    const path = "/__yx/radar/notices/jianyu%3Ajy-001/contacts";
    const body = JSON.stringify({ ownerId: "other", expectedVersion: 2 });
    assert.equal((await call(path, { method: "POST", headers: cookie, body })).status, 403);
    assert.equal((await call(path, { method: "POST", headers: sameOrigin, body })).status, 200);
    assert.deepEqual(calls, [["contacts", "u1", "jianyu:jy-001", 2]]);
  });

  test("notice ids arrive percent-encoded; adopt and detail routes still match", async () => {
    radar = fake;
    calls.length = 0;
    const id = "jianyu:jy-045203075c0c505f";
    const adopt = await call(`/__yx/radar/notices/${encodeURIComponent(id)}/adopt`, { method: "POST", headers: sameOrigin, body: "{}" });
    assert.equal(adopt.status, 200);
    const detail = await call(`/__yx/radar/notices/${encodeURIComponent(id)}/detail`, { headers: cookie });
    assert.equal(detail.status, 200);
    assert.deepEqual(calls, [["adopt", "u1", id], ["detail", "u1", id]]);
    const unknown = await call("/__yx/radar/notices/x/nope", { method: "POST", headers: sameOrigin, body: "{}" });
    assert.equal(unknown.status, 404);
    assert.ok(unknown.json.message, "404 也带可读的说明");
  });
});

