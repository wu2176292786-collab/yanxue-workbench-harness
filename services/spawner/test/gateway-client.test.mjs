/**
 * TASK-2.2 unit tests — virtual key lifecycle client.
 * The gateway is a local fake HTTP server; no network, no real provider, no key.
 * Every value below is an obvious test fixture, not a credential.
 */
import { test, describe, before, after } from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";

const { loadGatewayConfig } = await import("../src/gateway/config.ts");
const { GatewayAdminClient, redactKey } = await import("../src/gateway/client.ts");
const { GatewayConfigError, GatewayError } = await import("../src/gateway/types.ts");

const MASTER = "sk-test-master-000";
const KEY_A = "sk_test_fixture_alpha";
const HASH_A = "fixture-hash-alpha";
const KEY_B = "sk_test_fixture_bravo";
const KEY_C = "sk_test_fixture_charlie";
const KEY_D = "sk_test_fixture_delta";

const ENV = {
  LITELLM_MASTER_KEY: MASTER,
  YX_GATEWAY_BASE_URL: "http://127.0.0.1:0",
  YX_USD_PER_CNY: "0.139",
  YX_RPM_LIMIT: "20",
  YX_TPM_LIMIT: "100000",
  YX_MAX_CONCURRENT: "1",
};

let server;
let baseUrl;
let requests = [];
const routes = new Map();

function json(res, status, payload, headers = {}) {
  const body = JSON.stringify(payload);
  res.writeHead(status, { "content-type": "application/json", "content-length": Buffer.byteLength(body), ...headers });
  res.end(body);
}

before(async () => {
  server = createServer((req, res) => {
    let raw = "";
    req.on("data", (chunk) => { raw += chunk; });
    req.on("end", () => {
      const url = new URL(req.url, "http://x");
      let body = null;
      if (raw) {
        try { body = JSON.parse(raw); } catch { body = raw; }
      }
      const record = {
        method: req.method,
        path: url.pathname,
        query: Object.fromEntries(url.searchParams),
        auth: req.headers.authorization,
        body,
      };
      requests.push(record);
      const handler = routes.get(`${req.method} ${url.pathname}`);
      if (!handler) return json(res, 404, { error: { message: "no route", type: "not_found" } });
      handler(req, res, record);
    });
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  baseUrl = `http://127.0.0.1:${server.address().port}`;
});

after(async () => {
  await new Promise((resolve) => server.close(resolve));
});

function client() {
  return new GatewayAdminClient(loadGatewayConfig({ ...ENV, YX_GATEWAY_BASE_URL: baseUrl }));
}

describe("loadGatewayConfig", () => {
  test("retains pricing conversion without minting daily caps", () => {
    const config = loadGatewayConfig({ ...ENV, YX_GATEWAY_BASE_URL: "http://gw" });
    assert.throws(() => loadGatewayConfig({ ...ENV, YX_DAILY_BUDGET_CNY: "5" }), /已退役/);
    assert.equal(config.usdPerCny, 0.139);
    assert.deepEqual(config.textModels, [
      "MiniMax-M3.1-Flash", "MiniMax-M3", "MiniMax-M2.7", "MiniMax-M2.7-highspeed",
    ]);
    assert.deepEqual(config.imageModels, ["gpt-image-2.6-flare", "gpt-image-2.6-sunburst"]);
  });

  test("fails loudly on a missing master key", () => {
    assert.throws(() => loadGatewayConfig({ ...ENV, LITELLM_MASTER_KEY: "" }), GatewayConfigError);
    assert.throws(() => loadGatewayConfig({ ...ENV, LITELLM_MASTER_KEY: "replace-me" }), GatewayConfigError);
  });

  test("rejects an inverted exchange rate instead of silently under-budgeting", () => {
    assert.throws(() => loadGatewayConfig({ ...ENV, YX_USD_PER_CNY: "7.19" }), GatewayConfigError);
    assert.throws(() => loadGatewayConfig({ ...ENV, YX_USD_PER_CNY: "0" }), GatewayConfigError);
  });
});

describe("createUserKey", () => {
  test("sends contract defaults and returns the plaintext key once", async () => {
    requests = [];
    routes.set("POST /key/generate", (_req, res) =>
      json(res, 200, { key: KEY_A, token: HASH_A, key_alias: "yx-user-u1" }));

    const issued = await client().createUserKey({ userId: "u1" });
    assert.equal(issued.key, KEY_A);
    assert.equal(issued.keyId, HASH_A);
    assert.ok(!("dailyBudgetCny" in issued));

    const sent = requests[0];
    assert.equal(sent.path, "/key/generate");
    assert.equal(sent.auth, `Bearer ${MASTER}`);
    assert.ok(!("max_budget" in sent.body));
    assert.ok(!("budget_duration" in sent.body));
    assert.equal(sent.body.rpm_limit, 20);
    assert.equal(sent.body.tpm_limit, 100000);
    assert.equal(sent.body.max_parallel_requests, 1);
    assert.deepEqual(sent.body.models, [
      "MiniMax-M3.1-Flash", "MiniMax-M3", "MiniMax-M2.7", "MiniMax-M2.7-highspeed",
      "gpt-image-2.6-flare", "gpt-image-2.6-sunburst",
    ]);
    assert.ok(!("daily_budget_cny" in sent.body.metadata));
    assert.equal(sent.body.metadata.usd_per_cny, 0.139);
  });

  test("per-user overrides are honoured", async () => {
    requests = [];
    routes.set("POST /key/generate", (_req, res) => json(res, 200, { key: KEY_B, token: "hash_test_fixture" }));
    await client().createUserKey({ userId: "u2", rpmLimit: 5, maxConcurrent: 2 });
    assert.ok(!("max_budget" in requests[0].body));
    assert.equal(requests[0].body.rpm_limit, 5);
    assert.equal(requests[0].body.max_parallel_requests, 2);
  });

  test("rejects a missing key in the response rather than pretending success", async () => {
    routes.set("POST /key/generate", (_req, res) => json(res, 200, { token: "hash_test_fixture" }));
    await assert.rejects(() => client().createUserKey({ userId: "u3" }), (error) => {
      assert.ok(error instanceof GatewayError);
      assert.equal(error.code, "upstream_error");
      return true;
    });
  });
});

describe("revokeUserKey / rotateUserKey", () => {
  test("revokes by alias without needing the plaintext", async () => {
    requests = [];
    routes.set("POST /key/delete", (_req, res) => json(res, 200, { deleted_keys: ["yx-user-u1"] }));
    await client().revokeUserKey({ alias: "yx-user-u1" });
    assert.deepEqual(requests[0].body, { key_aliases: ["yx-user-u1"] });
  });

  test("revokes by plaintext when available", async () => {
    requests = [];
    routes.set("POST /key/delete", (_req, res) => json(res, 200, { deleted_keys: [KEY_A] }));
    await client().revokeUserKey({ key: KEY_A });
    assert.deepEqual(requests[0].body, { keys: [KEY_A] });
  });

  test("rotation revokes the old alias first, then creates the new key", async () => {
    requests = [];
    routes.set("POST /key/generate", (_req, res) => json(res, 200, { key: KEY_C, token: "hash_test_fixture" }));
    routes.set("POST /key/delete", (_req, res) => json(res, 200, { deleted_keys: ["yx-user-u1"] }));

    const result = await client().rotateUserKey({ userId: "u1" }, { alias: "yx-user-u1" });
    assert.equal(result.revokedOldKey, true);
    assert.equal(result.issued.key, KEY_C);
    // LiteLLM 的 alias 全局唯一：必须先删旧钥，否则 /key/generate 400。
    assert.deepEqual(requests.map((r) => r.path), ["/key/delete", "/key/generate"]);
  });

  test("a failed old-key revocation aborts rotation instead of creating a duplicate", async () => {
    requests = [];
    routes.set("POST /key/generate", (_req, res) => json(res, 200, { key: KEY_D, token: "hash_test_fixture" }));
    routes.set("POST /key/delete", (_req, res) =>
      json(res, 500, { error: { message: "db down", type: "internal_server_error", code: "500" } }));

    await assert.rejects(
      () => client().rotateUserKey({ userId: "u1" }, { alias: "yx-user-u1" }),
      (error) => error instanceof GatewayError && /\[YX:/.test(error.message),
    );
    assert.deepEqual(requests.map((r) => r.path), ["/key/delete"]);
  });
});

describe("getKeyInfo", () => {
  test("looks up by the stored hash, keeping the plaintext out of the URL", async () => {
    requests = [];
    routes.set("GET /key/info", (_req, res) => json(res, 200, {
      key: HASH_A,
      info: {
        token: HASH_A, key_alias: "yx-user-u1", user_id: "u1", spend: 0.12,
        max_budget: 0.695, rpm_limit: 20, tpm_limit: 100000,
        models: ["MiniMax-M3.1-Flash"], blocked: false,
      },
    }));
    const info = await client().getKeyInfo({ keyId: HASH_A });
    assert.equal(requests[0].query.key, HASH_A);
    assert.equal(info.spendUsd, 0.12);
    assert.equal(info.maxBudgetUsd, 0.695);
    assert.equal(info.blocked, false);
  });
});

describe("verifyModelPricing", () => {
  test("flags whitelisted models that have no usable price (contract 9.17)", async () => {
    routes.set("GET /model/info", (_req, res) => json(res, 200, {
      data: [
        { model_name: "MiniMax-M3.1-Flash", model_info: { input_cost_per_token: 2e-7, output_cost_per_token: 8e-7 } },
        { model_name: "MiniMax-M3", model_info: { input_cost_per_token: 2e-7 } },
        { model_name: "gpt-image-2.6-flare", model_info: { output_cost_per_image: 0.02 } },
      ],
    }));
    const missing = await client().verifyModelPricing();
    assert.deepEqual(missing, [
      "MiniMax-M3", "MiniMax-M2.7", "MiniMax-M2.7-highspeed", "gpt-image-2.6-sunburst",
    ]);
  });
});

describe("error normalization", () => {
  test("native budget 422 maps to budget_exhausted with reset_at", async () => {
    routes.set("POST /key/generate", (_req, res) => json(res, 422, {
      error: {
        message: "Budget has been exceeded! Key=u1 (sk-...1234) Current cost: 0.7, Max budget: 0.695",
        type: "budget_exceeded", param: null, code: "422",
      },
    }));
    await assert.rejects(() => client().createUserKey({ userId: "u1" }), (error) => {
      assert.ok(error instanceof GatewayError);
      assert.equal(error.status, 422);
      assert.equal(error.code, "budget_exhausted");
      assert.equal(error.message.startsWith("[YX:budget_exhausted]"), true);
      assert.equal(error.details.scope, "user_daily_budget");
      assert.ok(error.details.reset_at);
      assert.equal(error.message.includes("sk-"), false, "must not leak key material");
      return true;
    });
  });

  test("contract envelope is preserved, including details", async () => {
    routes.set("POST /key/generate", (_req, res) => json(res, 422, {
      error: {
        message: "[YX:budget_exhausted] 今日额度已用完，明日 00:00 重置",
        type: "yanxue_gateway_error", code: "budget_exhausted", param: null,
        request_id: "req_ABCDEF",
        details: { scope: "user_daily_budget", limit: 5, used: 5.02, remaining: 0 },
      },
    }, { "x-request-id": "req_ABCDEF", "retry-after": "3600" }));
    await assert.rejects(() => client().createUserKey({ userId: "u1" }), (error) => {
      assert.equal(error.code, "budget_exhausted");
      assert.equal(error.requestId, "req_ABCDEF");
      assert.equal(error.details.limit, 5);
      assert.equal(error.details.used, 5.02);
      assert.equal(error.retryAfterSeconds, 3600);
      return true;
    });
  });

  test("native RPM 429 maps to rate_limited and keeps Retry-After", async () => {
    routes.set("POST /key/generate", (_req, res) =>
      json(res, 429, { error: { message: "Rate limit exceeded", type: "throttling_error", code: "429" } }, { "retry-after": "60" }));
    await assert.rejects(() => client().createUserKey({ userId: "u1" }), (error) => {
      assert.equal(error.code, "rate_limited");
      assert.equal(error.status, 429);
      assert.equal(error.retryAfterSeconds, 60);
      return true;
    });
  });

  test("an unknown invalid key stays invalid_api_key", async () => {
    routes.set("POST /key/generate", (_req, res) =>
      json(res, 401, { error: { message: "Invalid API key provided", type: "token_not_found_in_db", code: "401" } }));
    await assert.rejects(() => client().createUserKey({ userId: "u1" }), (error) => {
      assert.equal(error.code, "invalid_api_key");
      return true;
    });
  });
});

describe("redactKey", () => {
  test("never returns a usable key", () => {
    const sample = "sk_test_abcdefghijklmnop0123456789";
    const shown = redactKey(sample);
    assert.equal(shown.includes(sample), false);
    assert.equal(shown.includes("0123456789"), false);
    assert.ok(shown.includes("\u2026"));
    assert.equal(redactKey("short"), "sk-***");
  });
});

test("pilot keys stay text-only through issue, rotation, catalog sync and failed verification", async () => {
  const { GatewayVirtualKeyIssuer } = await import("../src/instances/key-issuer.ts");
  const gateway = client();
  const issuer = new GatewayVirtualKeyIssuer(gateway, () => ["catalog-image"]);
  const allowed = gateway.config.textModels;
  let reported = allowed;
  requests = [];
  routes.set("POST /key/generate", (_, res) => json(res, 200, { key: KEY_A, token: HASH_A }));
  routes.set("GET /key/info", (_, res) => json(res, 200, { info: {
    token: HASH_A, user_id: "pilot", key_alias: "yx-user-pilot", models: reported, metadata: { yx_exp09_text_only: true },
  } }));
  routes.set("POST /key/delete", (_, res) => json(res, 200, {}));
  await issuer.issue("pilot", "pilot-text");
  await issuer.rotate("pilot", HASH_A, "pilot-text");
  const deleted = () => requests.filter(r => r.path === "/key/delete").length;
  const before = deleted();
  // A JS caller without a previous ID must still rotate by alias.
  await issuer.rotate("pilot", undefined, "pilot-text");
  assert.equal(deleted(), before + 1);
  const created = requests.filter(r => r.path === "/key/generate");
  assert.equal(created.length, 3);
  for (const { body } of created) {
    assert.deepEqual(body.models, allowed);
    assert.equal(body.metadata.yx_exp09_text_only, true);
  }
  await issuer.issue("regular");
  const ordinary = requests.at(-1).body.metadata;
  assert.equal(ordinary.yx_exp09_text_only, false);
  const metadata = created[0].body.metadata;
  routes.set("GET /key/list", (_, res) => json(res, 200, { keys: [
    { token: HASH_A, models: allowed, metadata },
    { token: "other-pilot", models: allowed, metadata: JSON.stringify(metadata) },
    { token: HASH_A, models: allowed },
    { token: "ordinary", models: allowed, metadata: ordinary },
  ] }));
  routes.set("POST /key/update", (_, res) => json(res, 200, {}));
  assert.equal(await gateway.syncKeyModels([...allowed, "catalog-image"]), 1);
  assert.deepEqual(requests.filter(r => r.path === "/key/update").map(r => r.body.key), ["ordinary"]);
  reported = [...allowed, "catalog-image"];
  await assert.rejects(issuer.issue("pilot", "pilot-text"), /文字/);
  assert.equal(requests.at(-1).path, "/key/delete");
});

test("model changes never widen pilot keys or keys with unresolved scope", async () => {
  requests = [];
  const rows = ["pilot", "unavailable", "unknown", "wrong-id", "empty", "legacy", "ordinary"];
  routes.set("GET /key/list", (_, res) => json(res, 200, {
    keys: rows.map(token => ({ token, models: ["retired-text"],
      metadata: token === "pilot" ? {} : token === "empty" ? "{}" : token === "legacy" ? { other: true } : undefined })),
  }));
  routes.set("GET /key/info", (_, res, { query: { key } }) => {
    if (key === "unavailable") return json(res, 503, {});
    return json(res, 200, { info: {
      token: key === "wrong-id" ? "other" : key,
      metadata: key === "pilot" ? { yx_exp09_text_only: true } : key === "unknown" ? null :
        key === "legacy" || key === "empty" ? {} : { yx_exp09_text_only: false },
    } });
  });
  routes.set("POST /key/update", (_, res) => json(res, 200, {}));
  assert.equal(await client().syncKeyModels(["new-text", "catalog-image"]), 1);
  assert.deepEqual(requests.filter(r => r.path === "/key/info").map(r => r.query.key), rows);
  assert.deepEqual(requests.filter(r => r.path === "/key/update").map(r => r.body.key), ["ordinary"]);
});

test("pilot keys reject duplicate configuration before issue and duplicate results after issue", async () => {
  const { GatewayVirtualKeyIssuer } = await import("../src/instances/key-issuer.ts");
  const issuer = ids => new GatewayVirtualKeyIssuer(new GatewayAdminClient(loadGatewayConfig({
    ...ENV, YX_GATEWAY_BASE_URL: baseUrl, YX_TEXT_MODEL_IDS: ids, YX_IMAGE_MODEL_IDS: "image",
  })));
  requests = [];
  let reported = ["text", "image"];
  routes.set("POST /key/generate", (_, res) => json(res, 200, { key: KEY_A, token: HASH_A }));
  routes.set("POST /key/delete", (_, res) => json(res, 200, {}));
  routes.set("GET /key/info", (_, res) => json(res, 200, { info: {
    token: HASH_A, user_id: "pilot", key_alias: "yx-user-pilot", models: reported, metadata: { yx_exp09_text_only: true },
  } }));
  await assert.rejects(issuer("text,text").rotate("pilot", HASH_A, "pilot-text"), /文字/);
  assert.equal(requests.length, 0);
  const valid = issuer("text,second");
  reported = ["text", "text"];
  await assert.rejects(valid.issue("pilot", "pilot-text"), /文字/);
  assert.equal(requests.at(-1).path, "/key/delete");
  reported = ["second", "text"];
  await valid.issue("pilot", "pilot-text");
});
