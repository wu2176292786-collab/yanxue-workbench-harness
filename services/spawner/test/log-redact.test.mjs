/**
 * TASK-4.3 日志脱敏验收（Spawner）。
 *
 * 不需要数据库：/healthz 只调用 pool.query("SELECT 1")，这里用替身 pool。
 * 构造带密钥 / Cookie / 手机号 / 身份证号的请求，断言访问日志里没有原文。
 * 共享模块本身的行为在 gateway-front 的 log-redact.test.mjs 里覆盖。
 */
import { test, describe, before, after } from "node:test";
import assert from "node:assert/strict";

const { loadConfig } = await import("../src/config.ts");
const { createApp } = await import("../src/http/app.ts");
const { redactText, redactUrl } = await import("../../shared/log-redact.ts");

const RAW_KEY = ["sk", "live", "A1B2C3D4E5F6G7H8"].join("-");
const RAW_SESSION = ["sess", "9f8e7d6c5b4a"].join("_");
const RAW_TOKEN = ["tok", "q1w2e3r4t5y6"].join("_");
const RAW_PHONE = "13812345678";
const RAW_ID = "110101199003071234";
const SENSITIVE = [RAW_KEY, RAW_SESSION, RAW_TOKEN, RAW_PHONE, RAW_ID];

function makeConfig() {
  return loadConfig({
    YX_DATABASE_URL: "postgres://user:pass@127.0.0.1:1/none",
    YX_PUBLIC_BASE_URL: "http://127.0.0.1:9",
    YX_SESSION_SECRET: "s".repeat(48),
    YX_TENANT_TOKEN_SECRET: "t".repeat(48),
    YX_COOKIE_SECURE: "false",
    YX_GATEWAY_MODE: "mock",
    YX_INSTANCE_ENDPOINT_MODE: "published",
    YX_PREWARM_SIZE: "0",
  });
}

const fakePool = {
  async query() {
    return { rows: [{ "?column?": 1 }] };
  },
};

describe("spawner request logging", () => {
  let app;
  let base;

  before(async () => {
    const lines = [];
    app = createApp({
      config: makeConfig(),
      pool: fakePool,
      instances: null,
      proxy: null,
      admin: null,
      logger: (line) => lines.push(line),
    });
    app.loggerLines = lines;
    await new Promise((resolve) => app.server.listen(0, "127.0.0.1", resolve));
    base = `http://127.0.0.1:${app.server.address().port}`;
  });

  after(async () => {
    await app.close();
  });

  test("sensitive query, cookie and authorization never appear in the log", async () => {
    app.loggerLines.length = 0;
    const res = await fetch(
      `${base}/healthz?token=${RAW_TOKEN}&phone=${RAW_PHONE}&id=${RAW_ID}`,
      {
        headers: {
          authorization: `Bearer ${RAW_KEY}`,
          cookie: `yx_session=${RAW_SESSION}`,
        },
      },
    );
    assert.equal(res.status, 200);

    const joined = app.loggerLines.join("\n");
    for (const raw of SENSITIVE) {
      assert.equal(joined.includes(raw), false, `日志出现原文 ${raw}\n${joined}`);
    }
    const requestLog = app.loggerLines.find((line) => line.includes('"event":"spawner_request"'));
    assert.ok(requestLog, `缺少访问日志：${joined}`);
    const parsed = JSON.parse(requestLog);
    assert.equal(parsed.method, "GET");
    assert.equal(parsed.status, 200);
    assert.equal(parsed.kind, "spawner");
    assert.equal(parsed.path.includes(RAW_PHONE), false);
    assert.match(parsed.path, /\[REDACTED\]/);
  });

  test("unhandled-error lines are redacted", async () => {
    // redactText 是 http 层错误日志的出口；这里直接验证同一出口的行为。
    const line = `[http] POST /api/x 未处理异常 kind=Error token=${RAW_TOKEN} cookie=${RAW_SESSION} phone=${RAW_PHONE}`;
    const out = redactText(line);
    for (const raw of SENSITIVE) assert.equal(out.includes(raw), false);
    assert.match(redactUrl(`/api/x?access_token=${RAW_TOKEN}`), /\[REDACTED\]/);
  });
});
