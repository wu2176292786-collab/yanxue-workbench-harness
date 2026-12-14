/**
 * 薄积分层 v1：gateway-front → Redis Stream 的记账事件出口。
 *
 * 只有生图配额真正从 reserved 落到 committed 时才发一次事件；
 * 上游失败（release）与重复请求（duplicate）都不能产生记账事件，
 * 否则用户会被重复扣积分。
 */
import { test, describe, before, after, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { createServer } from "node:http";

const { createGatewayFront } = await import("../src/app.ts");

class FakeStore {
  constructor() {
    this.records = new Map();
  }

  async reserve({ userKeyHash, day, idempotencyKey, count, limit }) {
    const key = `${day}|${userKeyHash}|${idempotencyKey}`;
    const existing = this.records.get(key);
    if (existing) {
      return { status: "duplicate", state: existing.state, reserved: existing.reserved, actual: existing.actual, used: 0, limit, remaining: limit };
    }
    this.records.set(key, { state: "reserved", reserved: count, actual: 0 });
    return {
      status: "reserved",
      reservation: { userKeyHash, idempotencyKey, day, reserved: count },
      used: count,
      limit,
      remaining: Math.max(0, limit - count),
    };
  }

  async settle({ userKeyHash, day, idempotencyKey, actual, limit }) {
    const key = `${day}|${userKeyHash}|${idempotencyKey}`;
    const record = this.records.get(key);
    if (!record || record.state !== "reserved") {
      return { applied: false, used: 0, limit, remaining: limit, actual: record?.actual ?? 0 };
    }
    record.state = "committed";
    record.actual = actual;
    return { applied: true, used: actual, limit, remaining: Math.max(0, limit - actual), actual };
  }

  async release({ userKeyHash, day, idempotencyKey, limit }) {
    const key = `${day}|${userKeyHash}|${idempotencyKey}`;
    const record = this.records.get(key);
    if (!record || record.state !== "reserved") {
      return { applied: false, used: 0, limit, remaining: limit };
    }
    record.state = "released";
    return { applied: true, used: 0, limit, remaining: limit };
  }

  async markUnknown({ userKeyHash, day, idempotencyKey }) {
    const key = `${day}|${userKeyHash}|${idempotencyKey}`;
    const record = this.records.get(key);
    if (!record || record.state !== "reserved") return false;
    record.state = "unknown";
    return true;
  }
}

const API_KEY = "sk-tenant-credits-test"; // 测试夹具，不是凭据
const KEY_HASH = createHash("sha256").update(API_KEY).digest("hex");
const LIMIT = 10;

let upstream;
let upstreamBase;
let front;
let frontBase;
let store;
let sink;
let upstreamHandler;

function startServer(server) {
  return new Promise((resolve) => server.listen(0, "127.0.0.1", () => resolve(server.address().port)));
}

async function waitForCalls(expected, timeoutMs = 1000) {
  const deadline = Date.now() + timeoutMs;
  while (sink.calls.length < expected && Date.now() < deadline) {
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  return sink.calls;
}

before(async () => {
  upstream = createServer((req, res) => {
    let raw = "";
    req.on("data", (chunk) => { raw += chunk; });
    req.on("end", () => upstreamHandler(req, res, raw));
  });
  upstreamBase = `http://127.0.0.1:${await startServer(upstream)}`;

  store = new FakeStore();
  sink = {
    calls: [],
    async recordImage(input) { this.calls.push(input); },
    async close() {},
  };
  front = createGatewayFront(
    {
      port: 0,
      upstreamBase,
      masterKey: null,
      textModels: ["MiniMax-M3.1-Flash"],
      imageModels: ["gpt-image-2.6-flare", "gpt-image-2.6-sunburst"],
      usdPerCny: 0.139,
      perUserConcurrency: 1,
      globalConcurrency: 8,
      queueMaxWaitMs: 2000,
      queueCapacity: 50,
      maxBodyBytes: 1024 * 1024,
      quota: {
        dailyLimit: LIMIT,
        maxPerRequest: 10,
        maxSettleBytes: 1024 * 1024,
        redisUrl: "redis://127.0.0.1:6379/15",
        store,
      },
      creditEvents: null,
    },
    { creditSink: sink },
  );
  frontBase = `http://127.0.0.1:${await startServer(front.server)}`;
});

after(async () => {
  await front.close();
  await new Promise((resolve) => {
    upstream.close(resolve);
    upstream.closeAllConnections();
  });
});

beforeEach(() => {
  store.records.clear();
  sink.calls.length = 0;
  upstreamHandler = (_req, res, raw) => {
    let n = 1;
    try { n = Number(JSON.parse(raw).n) || 1; } catch { /* default */ }
    res.writeHead(200, { "content-type": "application/json" });
    res.end(JSON.stringify({
      created: 1,
      data: Array.from({ length: n }, (_, i) => ({ b64_json: "aGVsbG8=" })),
    }));
  };
});

function generate(payload, headers = {}) {
  return fetch(`${frontBase}/v1/images/generations`, {
    method: "POST",
    headers: {
      authorization: `Bearer ${API_KEY}`,
      "content-type": "application/json",
      ...headers,
    },
    body: JSON.stringify({ model: "gpt-image-2.6-flare", prompt: "a cube", ...payload }),
  });
}

describe("image credit events", () => {
  test("a successful generation emits one event with the settled image count", async () => {
    const res = await generate({ n: 2 }, { "idempotency-key": "idem_CREDITS001" });
    assert.equal(res.status, 200);
    await res.text();

    const calls = await waitForCalls(1);
    assert.equal(calls.length, 1);
    assert.equal(calls[0].keyHash, KEY_HASH);
    assert.equal(calls[0].count, 2);
    assert.equal(calls[0].model, "gpt-image-2.6-flare", "记账事件要带真实请求模型，管理台才能按模型归因");
    assert.equal(calls[0].idempotencyKey, "idem_CREDITS001");
    assert.match(calls[0].day, /^\d{4}-\d{2}-\d{2}$/);

    // 再等一会儿，确认没有第二条事件。
    await new Promise((resolve) => setTimeout(resolve, 50));
    assert.equal(sink.calls.length, 1);
  });

  test("an upstream failure releases the reservation and emits nothing", async () => {
    upstreamHandler = (_req, res) => {
      res.writeHead(500, { "content-type": "application/json" });
      res.end(JSON.stringify({ error: { message: "boom", type: "server_error" } }));
    };
    const res = await generate({}, { "x-request-id": "req_CREDITS002" });
    assert.equal(res.status, 502);
    await res.text();

    await new Promise((resolve) => setTimeout(resolve, 100));
    assert.deepEqual(sink.calls, []);
  });

  test("a replayed request id settles nothing new and emits nothing", async () => {
    const first = await generate({ n: 1 }, { "idempotency-key": "idem_CREDITS003" });
    assert.equal(first.status, 200);
    await first.text();
    assert.equal((await waitForCalls(1)).length, 1);

    // 同一个幂等键重试：配额层判定 duplicate，不再 settle。
    const second = await generate({ n: 1 }, { "idempotency-key": "idem_CREDITS003" });
    assert.equal(second.status, 429);
    await second.text();

    await new Promise((resolve) => setTimeout(resolve, 100));
    assert.equal(sink.calls.length, 1, "重放不能产生第二条记账事件");
  });
});

// Test the deployed config parser and the actual Redis settlement script together.
test("no daily cap still meters successful images once, including edits", {
  skip: !process.env.YX_TEST_REDIS_URL && "requires isolated YX_TEST_REDIS_URL",
}, async (t) => {
  const { loadFrontConfig } = await import("../src/config.ts");
  const { RedisClient } = await import("../../image-quota/src/index.ts");
  const stream = "test:images:" + crypto.randomUUID();
  const key = crypto.randomUUID();
  const cfg = loadFrontConfig({
    YX_REDIS_URL: process.env.YX_TEST_REDIS_URL,
    YX_CREDITS_IMAGE_STREAM: stream,
    YX_IMAGE_QUOTA_ENABLED: "0",
    YX_IMAGE_DAILY_LIMIT: "1",
    YX_IMAGE_MAX_PER_REQUEST: "3",
    YX_LITELLM_URL: upstreamBase,
  });
  const gateway = createGatewayFront(cfg);
  const redis = new RedisClient({ url: process.env.YX_TEST_REDIS_URL });
  const base = "http://127.0.0.1:" + await startServer(gateway.server);
  t.after(async () => {
    await gateway.close();
    await redis.command(["DEL", stream]);
    await redis.close();
  });
  async function request(id, n, status, route = "generations") {
    const edit = route === "edits";
    const form = new FormData();
    form.append("model", "gpt-image-2.6-flare");
    form.append("image", new Blob(["fixture"]), "a.png");
    const res = await fetch(base + "/v1/images/" + route, {
      method: "POST",
      headers: { authorization: "Bearer " + key, "idempotency-key": id, ...(!edit && { "content-type": "application/json" }) },
      body: edit ? form : JSON.stringify({model:"gpt-image-2.6-flare", n}),
    });
    await res.text();
    assert.equal(res.status, status);
    assert.equal(res.headers.get("x-yanxue-image-remaining"), null);
  }
  await request("test_meter_001", 2, 200);
  await request("test_meter_001", 2, 429);
  await request("test_meter_002", 1, 200, "edits");
  await request("test_meter_003", 4, 400);
  upstreamHandler = (_, res) => res.end('{"data":[]}');
  await request("test_meter_004", 1, 502);
  upstreamHandler = (_, res) => { res.writeHead(500); res.end("{}"); };
  await request("test_meter_005", 1, 502);
  const events = await redis.command(["XRANGE", stream, "-", "+"]);
  assert.deepEqual(events.map(([, fields]) => fields[fields.indexOf("count")+1]), ["2","1"]);
  assert.ok(events.every(([, fields]) => fields.includes("gpt-image-2.6-flare") && fields.includes(createHash("sha256").update(key).digest("hex"))));
});
