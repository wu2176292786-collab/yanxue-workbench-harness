/**
 * HTTP-level image quota behaviour (TASK-2.5).
 *
 * A fake QuotaStore stands in for Redis so this stays fast and dependency-free;
 * the Lua atomicity itself is covered against a real server in
 * services/image-quota/test/quota.test.mjs. Here we verify the wiring:
 * reserve before the queue, settle from data[], release on failure, 422 +
 * [YX:image_quota_exhausted] envelope (D5), and the advisory headers.
 */
import { test, describe, before, after, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";

const { createGatewayFront } = await import("../src/app.ts");

class FakeStore {
  constructor() {
    this.used = new Map();
    this.idem = new Map();
  }

  #key(userKeyHash, day) {
    return `${day}|${userKeyHash}`;
  }

  async reserve({ userKeyHash, day, idempotencyKey, count, limit }) {
    const counterKey = this.#key(userKeyHash, day);
    const idemKey = `${counterKey}|${idempotencyKey}`;
    const used = this.used.get(counterKey) ?? 0;
    const existing = this.idem.get(idemKey);
    if (existing) {
      return {
        status: "duplicate",
        state: existing.state,
        reserved: existing.reserved,
        actual: existing.actual ?? 0,
        used,
        limit,
        remaining: Math.max(0, limit - used),
      };
    }
    if (used + count > limit) {
      return { status: "exhausted", used, limit, remaining: Math.max(0, limit - used), requested: count };
    }
    this.used.set(counterKey, used + count);
    this.idem.set(idemKey, { state: "reserved", reserved: count, actual: 0 });
    return {
      status: "reserved",
      reservation: { userKeyHash, idempotencyKey, day, reserved: count },
      used: used + count,
      limit,
      remaining: Math.max(0, limit - used - count),
    };
  }

  async settle({ userKeyHash, day, idempotencyKey, actual, limit }) {
    const counterKey = this.#key(userKeyHash, day);
    const record = this.idem.get(`${counterKey}|${idempotencyKey}`);
    const used = this.used.get(counterKey) ?? 0;
    if (!record || record.state !== "reserved") {
      return { applied: false, used, limit, remaining: Math.max(0, limit - used), actual: record?.actual ?? 0 };
    }
    const next = Math.max(0, used - record.reserved + actual);
    this.used.set(counterKey, next);
    record.state = "committed";
    record.actual = actual;
    return { applied: true, used: next, limit, remaining: Math.max(0, limit - next), actual };
  }

  async release({ userKeyHash, day, idempotencyKey, limit }) {
    const counterKey = this.#key(userKeyHash, day);
    const record = this.idem.get(`${counterKey}|${idempotencyKey}`);
    const used = this.used.get(counterKey) ?? 0;
    if (!record || record.state !== "reserved") {
      return { applied: false, used, limit, remaining: Math.max(0, limit - used) };
    }
    const next = Math.max(0, used - record.reserved);
    this.used.set(counterKey, next);
    record.state = "released";
    return { applied: true, used: next, limit, remaining: Math.max(0, limit - next) };
  }

  async markUnknown({ userKeyHash, day, idempotencyKey }) {
    const record = this.idem.get(`${this.#key(userKeyHash, day)}|${idempotencyKey}`);
    if (!record || record.state !== "reserved") return false;
    record.state = "unknown";
    return true;
  }
}

const LIMIT = 10;
let upstream;
let upstreamBase;
let front;
let frontBase;
let store;
let upstreamHandler;

function startServer(server) {
  return new Promise((resolve) => server.listen(0, "127.0.0.1", () => resolve(server.address().port)));
}

before(async () => {
  upstream = createServer((req, res) => {
    let raw = "";
    req.on("data", (chunk) => { raw += chunk; });
    req.on("end", () => upstreamHandler(req, res, raw));
  });
  upstreamBase = `http://127.0.0.1:${await startServer(upstream)}`;

  store = new FakeStore();
  front = createGatewayFront({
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
  });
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
  store.used.clear();
  store.idem.clear();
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

async function generate(payload, headers = {}) {
  return fetch(`${frontBase}/v1/images/generations`, {
    method: "POST",
    headers: { authorization: "Bearer sk-tenant-quota", "content-type": "application/json", ...headers },
    body: JSON.stringify({ model: "gpt-image-2.6-flare", prompt: "a cube", ...payload }),
  });
}

describe("image count quota", () => {
  test("the 11th image is refused with 422 image_quota_exhausted (D5)", async () => {
    for (let i = 1; i <= LIMIT; i += 1) {
      const res = await generate({ prompt: `image ${i}` }, { "x-request-id": `req_QUOTA${String(i).padStart(3, "0")}` });
      assert.equal(res.status, 200, `request ${i}`);
      assert.equal(res.headers.get("x-yanxue-image-remaining"), String(LIMIT - i));
      await res.text();
    }

    const eleventh = await generate({ prompt: "one too many" }, { "x-request-id": "req_QUOTA011" });
    const body = await eleventh.json();
    assert.equal(eleventh.status, 422);
    assert.equal(eleventh.headers.get("x-yanxue-error-code"), "image_quota_exhausted");
    assert.equal(body.error.code, "image_quota_exhausted");
    assert.equal(body.error.type, "yanxue_gateway_error");
    assert.match(body.error.message, /^\[YX:image_quota_exhausted\] /);
    assert.equal(body.error.details.scope, "user_daily_image_quota");
    assert.equal(body.error.details.limit, LIMIT);
    assert.equal(body.error.details.remaining, 0);
    assert.equal(typeof body.error.details.reset_at, "string");
    assert.ok(body.error.details.retry_after_seconds > 0);
    assert.match(body.error.request_id, /^req_/);
  });

  test("n is reserved up front and a whole order is refused when it exceeds the remainder", async () => {
    const first = await generate({ n: 2, prompt: "two" }, { "x-request-id": "req_N0001" });
    assert.equal(first.status, 200);
    assert.equal(first.headers.get("x-yanxue-image-remaining"), "8");
    await first.text();

    const tooMany = await generate({ n: 11, prompt: "big" }, { "x-request-id": "req_N0002" });
    const body = await tooMany.json();
    assert.equal(tooMany.status, 400);
    assert.equal(body.error.code, "invalid_request");
    assert.equal(body.error.details.scope, "image_count");
  });

  test("invalid n is rejected before reaching upstream", async () => {
    let hit = false;
    upstreamHandler = (_req, res) => {
      hit = true;
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ data: [{}] }));
    };
    const res = await generate({ n: 0, prompt: "zero" });
    assert.equal(res.status, 400);
    assert.equal((await res.json()).error.code, "invalid_request");
    assert.equal(hit, false);
  });

  test("an explicit upstream error releases the reservation", async () => {
    upstreamHandler = (_req, res) => {
      res.writeHead(500, { "content-type": "application/json" });
      res.end(JSON.stringify({ error: { message: "boom", type: "server_error" } }));
    };
    const failed = await generate({ prompt: "fail" }, { "x-request-id": "req_F0001" });
    assert.equal(failed.status, 502);
    assert.equal((await failed.json()).error.code, "upstream_error");

    upstreamHandler = (_req, res) => {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ data: [{ b64_json: "aGVsbG8=" }] }));
    };
    const ok = await generate({ prompt: "works" }, { "x-request-id": "req_F0002" });
    assert.equal(ok.status, 200);
    assert.equal(ok.headers.get("x-yanxue-image-remaining"), "9");
    await ok.text();
  });

  test("empty data is an upstream error and is not charged (D15)", async () => {
    upstreamHandler = (_req, res) => {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ created: 1, data: [] }));
    };
    const empty = await generate({ prompt: "empty" }, { "x-request-id": "req_E0001" });
    const body = await empty.json();
    assert.equal(empty.status, 502);
    assert.equal(body.error.code, "upstream_error");
    assert.equal(body.error.details.reason, "empty_image_data");

    upstreamHandler = (_req, res) => {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ data: [{ b64_json: "aGVsbG8=" }] }));
    };
    const ok = await generate({ prompt: "after empty" }, { "x-request-id": "req_E0002" });
    assert.equal(ok.status, 200);
    assert.equal(ok.headers.get("x-yanxue-image-remaining"), "9");
    await ok.text();
  });

  test("edits reserve one and settle on the returned count", async () => {
    upstreamHandler = (_req, res) => {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ data: [{ b64_json: "aGVsbG8=" }] }));
    };
    const form = new FormData();
    form.append("model", "gpt-image-2.6-sunburst");
    form.append("prompt", "make it blue");
    form.append("image", new Blob([new Uint8Array([1, 2, 3])], { type: "image/png" }), "a.png");
    const res = await fetch(`${frontBase}/v1/images/edits`, {
      method: "POST",
      headers: { authorization: "Bearer sk-tenant-quota" },
      body: form,
    });
    assert.equal(res.status, 200);
    assert.equal(res.headers.get("x-yanxue-image-remaining"), "9");
    await res.text();
  });

  test("a slow or failing image download is retried; if it still fails the user gets a clear error and the image is not counted", async () => {
    const png = Buffer.from("89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000d49444154789c6360000000020001e221bc330000000049454e44ae426082", "hex");
    process.env.YX_IMAGE_INLINE_ALLOW_PRIVATE = "1";
    process.env.YX_IMAGE_INLINE_TIMEOUT_MS = "300";
    try {
      // 第一次下载失败，第二次成功 → 用户照常拿到图
      let hits = 0;
      upstreamHandler = (req, res) => {
        if (req.url === "/flaky.png") {
          hits += 1;
          if (hits === 1) { res.writeHead(503); res.end(); return; }
          res.writeHead(200, { "content-type": "image/png" });
          res.end(png);
          return;
        }
        res.writeHead(200, { "content-type": "application/json" });
        res.end(JSON.stringify({ created: 1, data: [{ url: `${upstreamBase}/flaky.png` }] }));
      };
      const ok = await generate({ model: "gpt-image-2.6-sunburst" });
      assert.equal(ok.status, 200);
      assert.equal(hits, 2);
      const remainingAfterOk = Number(ok.headers.get("x-yanxue-image-remaining"));
      assert.equal(Buffer.from((await ok.json()).data[0].b64_json, "base64").equals(png), true);

      // 一直超时 → 重试 3 次后报错；不把 URL 交给实例，也不计入张数
      let slowHits = 0;
      upstreamHandler = (req, res) => {
        if (req.url === "/slow.png") { slowHits += 1; return; } // 不回应，等超时
        res.writeHead(200, { "content-type": "application/json" });
        res.end(JSON.stringify({ created: 1, data: [{ url: `${upstreamBase}/slow.png` }] }));
      };
      const failed = await generate({ model: "gpt-image-2.6-sunburst" });
      assert.equal(failed.status, 502);
      assert.equal(slowHits, 3);
      const body = await failed.json();
      assert.equal(body.error.code, "upstream_error");
      assert.equal(body.error.details.reason, "image_download_failed");
      assert.equal(JSON.stringify(body).includes("slow.png"), false, "下载链接不外泄给实例");

      // 额度：失败的那次已退还
      upstreamHandler = (req, res) => {
        if (req.url === "/flaky.png") { res.writeHead(200, { "content-type": "image/png" }); res.end(png); return; }
        res.writeHead(200, { "content-type": "application/json" });
        res.end(JSON.stringify({ created: 1, data: [{ url: `${upstreamBase}/flaky.png` }] }));
      };
      const next = await generate({ model: "gpt-image-2.6-sunburst" });
      assert.equal(next.status, 200);
      assert.equal(Number(next.headers.get("x-yanxue-image-remaining")), remainingAfterOk - 1);
    } finally {
      delete process.env.YX_IMAGE_INLINE_ALLOW_PRIVATE;
      delete process.env.YX_IMAGE_INLINE_TIMEOUT_MS;
    }
  });

  test("an upstream image URL is downloaded and inlined as b64_json for the instance", async () => {
    // 1×1 PNG（固定字节，只验证内联路径，不做图像解码）。
    const png = Buffer.from(
      "89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c489" +
        "0000000d49444154789c6360000000020001e221bc330000000049454e44ae426082",
      "hex",
    );
    process.env.YX_IMAGE_INLINE_ALLOW_PRIVATE = "1";
    try {
      upstreamHandler = (req, res) => {
        if (req.url === "/test-image.png") {
          res.writeHead(200, { "content-type": "image/png", "content-length": String(png.length) });
          res.end(png);
          return;
        }
        res.writeHead(200, { "content-type": "application/json" });
        res.end(JSON.stringify({ created: 1, data: [{ url: `${upstreamBase}/test-image.png` }] }));
      };
      const res = await generate({ model: "gpt-image-2.6-sunburst" });
      assert.equal(res.status, 200);
      assert.equal(res.headers.get("content-length"), null, "重写响应不能沿用上游 content-length");
      const body = await res.json();
      assert.equal(body.data[0].url, undefined);
      assert.equal(body.data[0].mime_type, "image/png");
      assert.equal(Buffer.from(body.data[0].b64_json, "base64").equals(png), true);
    } finally {
      delete process.env.YX_IMAGE_INLINE_ALLOW_PRIVATE;
    }
  });

  test("text requests never consume image quota", async () => {
    upstreamHandler = (_req, res) => {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ choices: [{ message: { content: "ok" } }] }));
    };
    const res = await fetch(`${frontBase}/v1/chat/completions`, {
      method: "POST",
      headers: { authorization: "Bearer sk-tenant-quota", "content-type": "application/json" },
      body: JSON.stringify({ model: "MiniMax-M3.1-Flash", messages: [] }),
    });
    assert.equal(res.status, 200);
    assert.equal(res.headers.get("x-yanxue-image-remaining"), null);
    await res.text();
  });
});
