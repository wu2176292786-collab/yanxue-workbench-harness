/**
 * TASK-4.3 日志脱敏验收：构造含敏感字段的请求，日志中不得出现原文。
 *
 * 覆盖两层：
 *   - shared/log-redact 纯函数（三服务共用）；
 *   - gateway-front 请求日志 + 配额错误日志（真实 HTTP 服务，假上游，不发费用）。
 */
import { test, describe, before, after } from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";

const {
  redactText,
  redactValue,
  redactEvent,
  redactUrl,
  fingerprint,
} = await import("../../shared/log-redact.ts");
const { createGatewayFront } = await import("../src/app.ts");

const CONFIG = {
  port: 0,
  upstreamBase: "",
  masterKey: null,
  textModels: ["MiniMax-M3.1-Flash"],
  imageModels: ["gpt-image-2.6-flare"],
  usdPerCny: 0.139,
  perUserConcurrency: 1,
  globalConcurrency: 8,
  queueMaxWaitMs: 1000,
  queueCapacity: 20,
  maxBodyBytes: 1024 * 1024,
};

// 运行时拼接，避免测试文件里出现可直接使用的「像密钥」的字面量。
const RAW_KEY = ["sk", "live", "A1B2C3D4E5F6G7H8"].join("-");
const RAW_SESSION = ["sess", "9f8e7d6c5b4a"].join("_");
const RAW_TOKEN = ["tok", "q1w2e3r4t5y6"].join("_");
const RAW_PHONE = "13812345678";
const RAW_ID = "110101199003071234";

const SENSITIVE = [RAW_KEY, RAW_SESSION, RAW_TOKEN, RAW_PHONE, RAW_ID];

function assertNoRaw(lines, label) {
  const joined = lines.join("\n");
  for (const raw of SENSITIVE) {
    assert.equal(joined.includes(raw), false, `${label}: 日志出现原文 ${raw}\n${joined}`);
  }
}

describe("shared log redaction", () => {
  test("redacts bearer keys, cookies, phone and ID in free text", () => {
    const line = [
      `Authorization: Bearer ${RAW_KEY}`,
      `Cookie: yx_session=${RAW_SESSION}`,
      `?token=${RAW_TOKEN}`,
      `phone=${RAW_PHONE}`,
      `id=${RAW_ID}`,
    ].join(" ");
    const out = redactText(line);
    assertNoRaw([out], "redactText");
    assert.match(out, /\[REDACTED_ID\]/);
    assert.match(out, /138\*\*\*\*5678/);
  });

  test("redacts sensitive object fields structurally and keeps safe fields", () => {
    const event = {
      event: "login",
      password: "hunter2",
      nested: { Authorization: `Bearer ${RAW_KEY}`, note: `call ${RAW_PHONE}` },
      model: "MiniMax-M3.1-Flash",
      status: 200,
    };
    const json = redactEvent(event);
    assert.equal(json.includes("hunter2"), false);
    assertNoRaw([json], "redactEvent");
    assert.match(json, /"model":"MiniMax-M3.1-Flash"/);
    assert.match(json, /"status":200/);
  });

  test("redactUrl keeps the route and masks sensitive query values", () => {
    const out = redactUrl(`/v1/images?key=${RAW_KEY}&n=2&phone=${RAW_PHONE}`);
    assertNoRaw([out], "redactUrl");
    assert.match(out, /^\/v1\/images\?/);
    assert.match(out, /n=2/);
  });

  test("fingerprint is stable and does not contain the key", () => {
    const fp = fingerprint(RAW_KEY);
    assert.match(fp, /^[0-9a-f]{12}$/);
    assert.equal(fp, fingerprint(RAW_KEY));
    assert.equal(fp.includes(RAW_KEY), false);
  });

  test("redactValue handles cycles and errors", () => {
    const value = { error: new Error(`upstream said Bearer ${RAW_KEY}`) };
    value.self = value;
    const out = redactValue(value);
    assertNoRaw([JSON.stringify(out)], "redactValue");
    assert.match(JSON.stringify(out), /CIRCULAR/);
  });
});

describe("gateway-front request logging", () => {
  let upstream;
  let front;
  let frontBase;
  let lines;
  let handler;

  before(async () => {
    upstream = createServer((req, res) => {
      let raw = "";
      req.on("data", (chunk) => { raw += chunk; });
      req.on("end", () => handler(req, res, raw));
    });
    await new Promise((resolve) => upstream.listen(0, "127.0.0.1", resolve));
    const upstreamBase = `http://127.0.0.1:${upstream.address().port}`;

    lines = [];
    front = createGatewayFront(
      { ...CONFIG, upstreamBase, quota: null },
      { logger: (line) => lines.push(line) },
    );
    await new Promise((resolve) => front.server.listen(0, "127.0.0.1", resolve));
    frontBase = `http://127.0.0.1:${front.server.address().port}`;
    handler = (_req, res) => {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ choices: [{ message: { content: "ok" } }] }));
    };
  });

  after(async () => {
    await front.close();
    await new Promise((resolve) => {
      upstream.close(resolve);
      upstream.closeAllConnections();
    });
  });

  test("a request carrying secrets does not put them in the log", async () => {
    lines.length = 0;
    const res = await fetch(
      `${frontBase}/v1/chat/completions?access_token=${RAW_TOKEN}&phone=${RAW_PHONE}&id=${RAW_ID}`,
      {
        method: "POST",
        headers: {
          authorization: `Bearer ${RAW_KEY}`,
          cookie: `yx_session=${RAW_SESSION}`,
          "content-type": "application/json",
        },
        body: JSON.stringify({
          model: "MiniMax-M3.1-Flash",
          messages: [{ role: "user", content: `身份证 ${RAW_ID} 手机 ${RAW_PHONE}` }],
        }),
      },
    );
    assert.equal(res.status, 200);
    await res.text();

    assertNoRaw(lines, "gateway request log");
    const requestLog = lines.find((line) => line.includes('"event":"gateway_request"'));
    assert.ok(requestLog, `缺少请求日志：${lines.join("\n")}`);
    const parsed = JSON.parse(requestLog);
    assert.equal(parsed.route, "text");
    assert.equal(parsed.status, 200);
    assert.equal(parsed.key_fingerprint, fingerprint(RAW_KEY));
    assert.equal(parsed.path.includes(RAW_PHONE), false);
    assert.match(parsed.path, /\[REDACTED\]/);
  });

  test("quota error messages are redacted end to end", async () => {
    const failingStore = {
      async reserve() {
        throw new Error(`redis AUTH failed key=${RAW_KEY} phone=${RAW_PHONE} cookie=${RAW_SESSION}`);
      },
      async settle() { throw new Error("unused"); },
      async release() { throw new Error("unused"); },
      async markUnknown() { throw new Error("unused"); },
    };
    const captured = [];
    const quotaFront = createGatewayFront(
      {
        ...CONFIG,
        upstreamBase: `http://127.0.0.1:${upstream.address().port}`,
        quota: {
          dailyLimit: 10,
          maxPerRequest: 10,
          maxSettleBytes: 1024,
          redisUrl: "redis://127.0.0.1:1/0",
          store: failingStore,
        },
      },
      { logger: (line) => captured.push(line) },
    );
    await new Promise((resolve) => quotaFront.server.listen(0, "127.0.0.1", resolve));
    const base = `http://127.0.0.1:${quotaFront.server.address().port}`;

    try {
      const res = await fetch(`${base}/v1/images/generations?phone=${RAW_PHONE}`, {
        method: "POST",
        headers: {
          authorization: `Bearer ${RAW_KEY}`,
          cookie: `yx_session=${RAW_SESSION}`,
          "content-type": "application/json",
          "idempotency-key": `idem-${RAW_ID}`,
        },
        body: JSON.stringify({ model: "gpt-image-2.6-flare", n: 1, prompt: "hi" }),
      });
      assert.equal(res.status, 500);
      await res.text();
    } finally {
      await quotaFront.close();
    }

    assertNoRaw(captured, "quota error log");
    const eventLine = captured.find((line) => line.includes('"event":"image_quota_unavailable"'));
    assert.ok(eventLine, `缺少配额错误日志：${captured.join("\n")}`);
    assert.match(eventLine, /\[REDACTED\]/);
    assert.equal(eventLine.includes(RAW_KEY), false);
  });
});
