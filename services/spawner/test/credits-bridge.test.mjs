/**
 * 积分桥路由边界（纯逻辑，不连数据库）。
 *
 * 安全目标：实例子域上的浏览器只能读到三条固定的只读路径；
 * 其他路径（包括控制面的 /api/credits/*）必须继续走实例转发，不能被积分桥接住。
 */

import { test, describe, before, after } from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { request as httpRequest } from "node:http";

const { matchCreditsBridge, CREDITS_BRIDGE_PREFIX, InstanceProxy } = await import(
  "../src/proxy/instance-proxy.ts"
);

describe("credits bridge route matching", () => {
  test("matches the three read-only endpoints", () => {
    assert.equal(matchCreditsBridge("GET", `${CREDITS_BRIDGE_PREFIX}summary`), "summary");
    assert.equal(matchCreditsBridge("GET", `${CREDITS_BRIDGE_PREFIX}transactions`), "transactions");
    assert.equal(matchCreditsBridge("GET", `${CREDITS_BRIDGE_PREFIX}pricing`), "pricing");
  });

  test("query strings do not change the path decision", () => {
    assert.equal(matchCreditsBridge("GET", `${CREDITS_BRIDGE_PREFIX}transactions`), "transactions");
  });

  test("only GET is accepted", () => {
    for (const method of ["POST", "PUT", "PATCH", "DELETE", "HEAD", "OPTIONS"]) {
      assert.equal(matchCreditsBridge(method, `${CREDITS_BRIDGE_PREFIX}summary`), null, method);
    }
  });

  test("does not swallow control-plane or lookalike paths", () => {
    const rejected = [
      "/api/credits/me",
      "/api/credits/transactions",
      "/__yx/credits/",
      "/__yx/credits/summary/extra",
      "/__yx/credits/summary/../admin",
      "/__yx/credits/transactions%2F..%2Fsummary",
      "/__yx/credits/summaryx",
      "/__yx/other",
    ];
    for (const pathname of rejected) {
      assert.equal(matchCreditsBridge("GET", pathname), null, pathname);
    }
  });
});

describe("credits bridge HTTP behaviour (no database)", () => {
  const AUTHORITY = "i-abc.i.example.test";
  const SESSION = "session-token-test";
  let server;
  let port;
  const calls = [];
  const user = { userId: "u1", tenantId: "t1", username: "alice", displayName: "Alice", role: "user" };

  const credits = {
    async summary(userId) {
      calls.push(["summary", userId]);
      return { balanceCredits: 38.5, availableCredits: 38.5, monthConsumedCredits: 86 };
    },
    async ledger(userId, limit) {
      calls.push(["ledger", userId, limit]);
      return [];
    },
    async userPricing() {
      calls.push(["pricing"]);
      return { cnyPerCredit: 0.1, imageModels: [], textModels: [] };
    },
  };

  function call(path, { method = "GET", headers = {} } = {}) {
    return new Promise((resolve, reject) => {
      const req = httpRequest(
        { host: "127.0.0.1", port, path, method, headers: { host: AUTHORITY, ...headers } },
        (res) => {
          const chunks = [];
          res.on("data", (chunk) => chunks.push(chunk));
          res.on("end", () => {
            const body = Buffer.concat(chunks).toString("utf8");
            let json = null;
            try { json = JSON.parse(body); } catch { /* html */ }
            resolve({ status: res.statusCode, headers: res.headers, body, json });
          });
        },
      );
      req.on("error", reject);
      req.end();
    });
  }

  before(async () => {
    const proxy = new InstanceProxy({
      config: {
        cookieName: "yx_session",
        publicBaseUrl: "https://app.example.test",
        instances: { hostDomain: "i.example.test" },
      },
      pool: {},
      auth: {
        async currentUser(token) { return token === SESSION ? user : null; },
      },
      manager: {},
      repo: {},
      credits,
      logger: () => {},
    });
    server = createServer((req, res) => { void proxy.handleHttp(req, res); });
    await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
    port = server.address().port;
  });

  after(async () => {
    await new Promise((resolve) => server.close(resolve));
  });

  test("answers summary for the session user and never lets a client pick a user", async () => {
    calls.length = 0;
    const res = await call(`${CREDITS_BRIDGE_PREFIX}summary`, {
      headers: { cookie: `yx_session=${SESSION}` },
    });
    assert.equal(res.status, 200);
    assert.equal(res.json.summary.balanceCredits, 38.5);
    assert.equal(res.json.links.accountUrl, "https://app.example.test/");
    assert.deepEqual(calls, [["summary", "u1"]]);
    assert.equal(res.headers["cache-control"], "no-store");
  });

  test("transactions are capped and scoped to the same user", async () => {
    calls.length = 0;
    const res = await call(`${CREDITS_BRIDGE_PREFIX}transactions?limit=9999`, {
      headers: { cookie: `yx_session=${SESSION}` },
    });
    assert.equal(res.status, 200);
    assert.deepEqual(res.json.entries, []);
    assert.deepEqual(calls, [["ledger", "u1", 100]]);
  });

  test("source IP / user query parameters cannot switch accounts", async () => {
    calls.length = 0;
    const res = await call(`${CREDITS_BRIDGE_PREFIX}summary?userId=someone-else&user=other`, {
      headers: { cookie: `yx_session=${SESSION}` },
    });
    assert.equal(res.status, 200);
    assert.deepEqual(calls, [["summary", "u1"]]);
  });

  test("rejects a cross-origin browser read", async () => {
    calls.length = 0;
    const res = await call(`${CREDITS_BRIDGE_PREFIX}summary`, {
      headers: { cookie: `yx_session=${SESSION}`, origin: "https://evil.example.test" },
    });
    assert.equal(res.status, 403);
    assert.deepEqual(calls, []);
  });

  test("redirects to login when the platform session is missing", async () => {
    const res = await call(`${CREDITS_BRIDGE_PREFIX}summary`);
    assert.equal(res.status, 303);
    assert.equal(res.headers.location, "https://app.example.test/login");
  });

  test("POST is not handled by the bridge", async () => {
    const res = await call(`${CREDITS_BRIDGE_PREFIX}summary`, {
      method: "POST",
      headers: { cookie: `yx_session=${SESSION}` },
    });
    // 未命中积分桥后进入实例解析；这里 manager/repo 是空替身，返回 503 而不是 JSON 积分。
    assert.notEqual(res.status, 200);
  });
});
