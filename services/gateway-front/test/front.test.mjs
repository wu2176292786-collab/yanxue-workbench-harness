/**
 * Gateway front tests: §6 envelope, §5 whitelist, TASK-2.3 queue.
 * A local fake LiteLLM stands in; no network, no keys, no provider.
 */
import { test, describe, before, after, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";

const { createGatewayFront } = await import("../src/app.ts");

const CONFIG = {
  port: 0,
  upstreamBase: "",
  masterKey: null,
  textModels: ["MiniMax-M3.1-Flash", "MiniMax-M3"],
  imageModels: ["gpt-image-2.6-flare", "gpt-image-2.6-sunburst"],
  usdPerCny: 0.139,
  perUserConcurrency: 1,
  globalConcurrency: 8,
  queueMaxWaitMs: 2000,
  queueCapacity: 50,
  maxBodyBytes: 1024 * 1024,
};

let upstream;
let upstreamBase;
let front;
let frontBase;
let handler;
let seen = [];
const extraFronts = [];

function makeFront(overrides) {
  const instance = createGatewayFront({ ...CONFIG, upstreamBase, ...overrides });
  extraFronts.push(instance);
  return instance;
}

function startServer(server) {
  return new Promise((resolve) => server.listen(0, "127.0.0.1", () => resolve(server.address().port)));
}

before(async () => {
  upstream = createServer((req, res) => {
    let raw = "";
    req.on("data", (c) => { raw += c; });
    req.on("end", () => {
      seen.push({ method: req.method, url: req.url, headers: req.headers, body: raw });
      handler(req, res, raw);
    });
  });
  const upstreamPort = await startServer(upstream);
  upstreamBase = `http://127.0.0.1:${upstreamPort}`;

  front = createGatewayFront({ ...CONFIG, upstreamBase });
  const frontPort = await startServer(front.server);
  frontBase = `http://127.0.0.1:${frontPort}`;
});

after(async () => {
  await Promise.all(extraFronts.map((instance) => instance.close().catch(() => undefined)));
  await front.close();
  await new Promise((resolve) => {
    upstream.close(resolve);
    upstream.closeAllConnections();
  });
});

beforeEach(() => {
  seen = [];
  handler = (_req, res) => {
    res.writeHead(200, { "content-type": "application/json", "x-litellm-model-api-base": "http://internal" });
    res.end(JSON.stringify({ ok: true }));
  };
});

function post(path, payload, headers = {}) {
  return fetch(`${frontBase}${path}`, {
    method: "POST",
    headers: { authorization: "Bearer sk-test-tenant-A", "content-type": "application/json", ...headers },
    body: JSON.stringify(payload),
  });
}

function parse(body) {
  return JSON.parse(body);
}

  test("upstream 5xx carries a human message and a retry action (P1-3)", async () => {
    handler = (_req, res) => {
      res.writeHead(500, { "content-type": "application/json" });
      res.end(JSON.stringify({ error: { message: "boom", type: "internal_server_error" } }));
    };
    const res = await post("/v1/chat/completions", { model: "MiniMax-M3.1-Flash", messages: [] });
    const body = parse(await res.text());
    assert.equal(res.status, 502);
    assert.equal(body.error.code, "upstream_error");
    assert.equal(body.error.details.action, "retry");
    assert.match(body.error.message, /\u6a21\u578b\u670d\u52a1\u7e41\u5fd9/);
    // 可观测性：机器码仍在响应头与 body 里。
    assert.equal(res.headers.get("x-yanxue-error-code"), "upstream_error");
    assert.ok(body.error.request_id);
  });

test("unmounted showcase routes fail closed without reaching upstream", async () => {
  const paths = ["/v1/showcase/edits", "/v1/showcase/receipts", "/showcase"];
  for (const path of paths) {
    assert.equal((await fetch(frontBase + path)).status, 503);
    assert.equal((await post(path, {})).status, 503);
  }
  assert.equal(seen.length, 0);
});

describe("model whitelist", () => {
  test("unknown model is rejected locally with 403 + [YX:model_not_allowed]", async () => {
    const res = await post("/v1/chat/completions", { model: "gpt-4o", messages: [] });
    const body = parse(await res.text());
    assert.equal(res.status, 403);
    assert.equal(res.headers.get("x-yanxue-error-code"), "model_not_allowed");
    assert.equal(body.error.code, "model_not_allowed");
    assert.equal(body.error.type, "yanxue_gateway_error");
    assert.match(body.error.message, /^\[YX:model_not_allowed\] /);
    assert.equal(body.error.details.scope, "model_whitelist");
    assert.equal(seen.length, 0, "rejected requests must not reach upstream");
  });

  test("a *-backup alias stays outside the tenant boundary (P0-1)", async () => {
    // P0-1 的放行只在 litellm 内部 fallback 生效；租户在 gateway-front 就被
    // 拦住，不能直接点名备用渠道。这条测试锁住这个安全语义。
    const res = await post("/v1/chat/completions", { model: "MiniMax-M3.1-Flash-backup", messages: [] });
    const body = parse(await res.text());
    assert.equal(res.status, 403);
    assert.equal(body.error.code, "model_not_allowed");
    assert.equal(body.error.details.scope, "model_whitelist");
    assert.equal(body.error.details.action, "retry");
    assert.match(body.error.message, /\u670d\u52a1\u4e34\u65f6\u4e0d\u53ef\u7528/);
    assert.equal(seen.length, 0);
  });

  test("an image model on a text route is 400 invalid_request", async () => {
    const res = await post("/v1/chat/completions", { model: "gpt-image-2.6-flare", messages: [] });
    const body = parse(await res.text());
    assert.equal(res.status, 400);
    assert.equal(body.error.code, "invalid_request");
    assert.equal(body.error.details.scope, "endpoint_model_mismatch");
  });

  test("a whitelisted model is forwarded and internals are stripped", async () => {
    handler = (_req, res) => {
      res.writeHead(200, { "content-type": "application/json", "x-litellm-model-api-base": "http://secret-host" });
      res.end(JSON.stringify({ choices: [{ message: { content: "ok" } }] }));
    };
    const res = await post("/v1/chat/completions", { model: "MiniMax-M3.1-Flash", messages: [] }, { "x-request-id": "req_ABCDEFGHIJKLMNOPQRSTUVWXYZ" });
    assert.equal(res.status, 200);
    assert.equal(res.headers.get("x-request-id"), "req_ABCDEFGHIJKLMNOPQRSTUVWXYZ");
    assert.equal(res.headers.get("x-litellm-model-api-base"), null);
    assert.equal((await res.json()).choices[0].message.content, "ok");
    assert.equal(seen[0].headers["x-request-id"], "req_ABCDEFGHIJKLMNOPQRSTUVWXYZ");
  });

  test("multipart image edits are model-checked too", async () => {
    const boundary = "----yxTest";
    const body = [
      `--${boundary}`,
      'Content-Disposition: form-data; name="model"',
      "",
      "gpt-image-2.6-sunburst",
      `--${boundary}`,
      'Content-Disposition: form-data; name="prompt"',
      "",
      "make it blue",
      `--${boundary}--`,
      "",
    ].join("\r\n");
    const ok = await fetch(`${frontBase}/v1/images/edits`, {
      method: "POST",
      headers: { authorization: "Bearer sk-test-tenant-A", "content-type": `multipart/form-data; boundary=${boundary}` },
      body,
    });
    assert.equal(ok.status, 200);

    const bad = body.replace("gpt-image-2.6-sunburst", "dall-e-3");
    const rejected = await fetch(`${frontBase}/v1/images/edits`, {
      method: "POST",
      headers: { authorization: "Bearer sk-test-tenant-A", "content-type": `multipart/form-data; boundary=${boundary}` },
      body: bad,
    });
    assert.equal(rejected.status, 403);
    assert.equal((await rejected.json()).error.code, "model_not_allowed");
  });
});

describe("error normalization", () => {
  test("native budget 422 becomes the contract envelope", async () => {
    handler = (_req, res) => {
      res.writeHead(422, { "content-type": "application/json", "retry-after": "3600" });
      res.end(JSON.stringify({
        error: {
          message: "Budget has been exceeded! Key=u1 (sk-...1234) Current cost: 5.02, Max budget: 5",
          type: "budget_exceeded", param: null, code: "422",
        },
      }));
    };
    const res = await post("/v1/chat/completions", { model: "MiniMax-M3.1-Flash", messages: [] });
    const body = parse(await res.text());
    assert.equal(res.status, 422);
    assert.equal(body.error.code, "budget_exhausted");
    assert.match(body.error.message, /^\[YX:budget_exhausted\] /);
    assert.equal(body.error.request_id, res.headers.get("x-request-id"));
    assert.equal(body.error.details.scope, "user_daily_budget");
    assert.equal(body.error.details.limit, 5);
    assert.equal(body.error.details.used, 5.02);
    assert.equal(body.error.details.remaining, 0);
    assert.ok(body.error.details.reset_at);
    assert.ok(Number(res.headers.get("retry-after")) > 0);
    assert.equal(body.error.message.includes("sk-"), false, "must not echo key material");
  });

  test("native RPM 429 becomes rate_limited with Retry-After", async () => {
    handler = (_req, res) => {
      res.writeHead(429, { "content-type": "application/json", "retry-after": "60" });
      res.end(JSON.stringify({ error: { message: "Rate limit exceeded", type: "throttling_error", code: "429" } }));
    };
    const res = await post("/v1/chat/completions", { model: "MiniMax-M3.1-Flash", messages: [] });
    const body = parse(await res.text());
    assert.equal(res.status, 429);
    assert.equal(body.error.code, "rate_limited");
    assert.equal(body.error.details.retry_after_seconds, 60);
    assert.equal(res.headers.get("retry-after"), "60");
  });

  test("native 401 becomes invalid_api_key", async () => {
    handler = (_req, res) => {
      res.writeHead(401, { "content-type": "application/json" });
      res.end(JSON.stringify({ error: { message: "Authentication Error, Invalid API key provided.", type: "token_not_found_in_db" } }));
    };
    const res = await post("/v1/chat/completions", { model: "MiniMax-M3.1-Flash", messages: [] });
    assert.equal(res.status, 401);
    assert.equal((await res.json()).error.code, "invalid_api_key");
  });

  test("the hook's [YX:] body keeps its code", async () => {
    handler = (_req, res) => {
      res.writeHead(403, { "content-type": "application/json" });
      res.end(JSON.stringify({
        error: { message: "[YX:model_not_allowed] blocked", type: "yanxue_gateway_error", param: null, code: "403" },
      }));
    };
    const res = await post("/v1/chat/completions", { model: "MiniMax-M3.1-Flash", messages: [] });
    assert.equal(res.status, 403);
    assert.equal((await res.json()).error.code, "model_not_allowed");
  });

  test("a 5xx without a known shape becomes upstream_error", async () => {
    handler = (_req, res) => {
      res.writeHead(500, { "content-type": "text/plain" });
      res.end("boom");
    };
    const res = await post("/v1/chat/completions", { model: "MiniMax-M3.1-Flash", messages: [] });
    assert.equal(res.status, 502);
    assert.equal((await res.json()).error.code, "upstream_error");
  });

  test("missing virtual key is 401 without calling upstream", async () => {
    const res = await fetch(`${frontBase}/v1/chat/completions`, {
      method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ model: "MiniMax-M3.1-Flash" }),
    });
    assert.equal(res.status, 401);
    assert.equal((await res.json()).error.code, "invalid_api_key");
    assert.equal(seen.length, 0);
  });
});

describe("budget header", () => {
  test("adds remaining CNY from the key ledger", async () => {
    const withMaster = makeFront({ masterKey: "sk-test-master-front" });
    const port = await startServer(withMaster.server);
    const base = `http://127.0.0.1:${port}`;

    handler = (req, res, raw) => {
      if (req.url.startsWith("/key/info")) {
        res.writeHead(200, { "content-type": "application/json" });
        res.end(JSON.stringify({ info: { max_budget: 0.695, spend: 0.1 } }));
        return;
      }
      res.writeHead(200, { "content-type": "application/json", "x-litellm-key-spend": "0.1" });
      res.end(JSON.stringify({ ok: true }));
    };

    const res = await fetch(`${base}/v1/chat/completions`, {
      method: "POST",
      headers: { authorization: "Bearer sk-test-tenant-A", "content-type": "application/json" },
      body: JSON.stringify({ model: "MiniMax-M3.1-Flash", messages: [] }),
    });
    assert.equal(res.status, 200);
    assert.equal(res.headers.get("x-yanxue-budget-remaining-cny"), "4.28");
  });
});

describe("concurrency gate (TASK-2.3)", () => {
  test("second request from the same user waits, then succeeds", async () => {
    const pending = [];
    handler = (_req, res) => {
      pending.push(res);
    };
    const first = post("/v1/chat/completions", { model: "MiniMax-M3.1-Flash", messages: [] }, { authorization: "Bearer sk-user-A" });
    while (pending.length < 1) await new Promise((r) => setTimeout(r, 5));
    const second = post("/v1/chat/completions", { model: "MiniMax-M3.1-Flash", messages: [] }, { authorization: "Bearer sk-user-A" });

    await new Promise((r) => setTimeout(r, 30));
    assert.equal(pending.length, 1, "second request must not reach upstream yet");
    assert.equal(front.queue.metrics.waiting, 1);

    pending[0].writeHead(200, { "content-type": "application/json" });
    pending[0].end(JSON.stringify({ n: 1 }));
    const firstRes = await first;
    assert.equal(firstRes.status, 200);

    while (pending.length < 2) await new Promise((r) => setTimeout(r, 5));
    pending[1].writeHead(200, { "content-type": "application/json" });
    pending[1].end(JSON.stringify({ n: 2 }));
    const secondRes = await second;
    assert.equal(secondRes.status, 200);
    assert.ok(Number(secondRes.headers.get("x-yanxue-queue-wait-ms")) >= 0);
  });

  test("a queued request times out with 503 queue_timeout and its position", async () => {
    const withTimeout = makeFront({ queueMaxWaitMs: 120 });
    const port = await startServer(withTimeout.server);
    const base = `http://127.0.0.1:${port}`;
    const pending = [];
    handler = (_req, res) => { pending.push(res); };

    const first = fetch(`${base}/v1/chat/completions`, {
      method: "POST",
      headers: { authorization: "Bearer sk-user-B", "content-type": "application/json" },
      body: JSON.stringify({ model: "MiniMax-M3.1-Flash", messages: [] }),
    });
    while (pending.length < 1) await new Promise((r) => setTimeout(r, 5));

    const second = await fetch(`${base}/v1/chat/completions`, {
      method: "POST",
      headers: { authorization: "Bearer sk-user-B", "content-type": "application/json" },
      body: JSON.stringify({ model: "MiniMax-M3.1-Flash", messages: [] }),
    });
    assert.equal(second.status, 503);
    const body = await second.json();
    assert.equal(body.error.code, "queue_timeout");
    assert.equal(body.error.details.queue_position, 1);

    pending[0].writeHead(200, { "content-type": "application/json" });
    pending[0].end("{}");
    await first;
  });

  test("20 users with 2 requests each all finish (no starvation)", async () => {
    const busy = makeFront({ globalConcurrency: 4, perUserConcurrency: 1 });
    const port = await startServer(busy.server);
    const base = `http://127.0.0.1:${port}`;

    handler = (_req, res) => {
      setTimeout(() => {
        res.writeHead(200, { "content-type": "application/json" });
        res.end("{}");
      }, 20);
    };

    const jobs = [];
    for (let user = 0; user < 20; user += 1) {
      for (let n = 0; n < 2; n += 1) {
        jobs.push(fetch(`${base}/v1/chat/completions`, {
          method: "POST",
          headers: { authorization: `Bearer sk-user-${user}`, "content-type": "application/json" },
          body: JSON.stringify({ model: "MiniMax-M3.1-Flash", messages: [] }),
        }).then((r) => r.status));
      }
    }
    const statuses = await Promise.all(jobs);
    assert.equal(statuses.length, 40);
    assert.deepEqual([...new Set(statuses)], [200]);
  });
});

describe("request limits", () => {
  test("an oversized body is 413 image_too_large", async () => {
    const small = makeFront({ maxBodyBytes: 100 });
    const port = await startServer(small.server);
    const base = `http://127.0.0.1:${port}`;
    const res = await fetch(`${base}/v1/chat/completions`, {
      method: "POST",
      headers: { authorization: "Bearer sk-user-C", "content-type": "application/json" },
      body: JSON.stringify({ model: "MiniMax-M3.1-Flash", messages: [{ role: "user", content: "x".repeat(500) }] }),
    });
    assert.equal(res.status, 413);
    assert.equal((await res.json()).error.code, "image_too_large");
  });
});
