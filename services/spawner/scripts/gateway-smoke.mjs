/**
 * TASK-2.2 live smoke against the mock gateway stack.
 *
 * Proves: mint -> call -> inspect spend -> over-budget 422 shape -> revoke.
 * No real provider and no paid API: the gateway points at
 * docs/deploy/mock-openai-upstream.py.
 *
 * Run by deploy/gateway/verify-m2.sh, or manually:
 *   YX_GATEWAY_BASE_URL=http://127.0.0.1:4010 LITELLM_MASTER_KEY=spike-master-key \
 *   YX_USD_PER_CNY=0.139 node scripts/gateway-smoke.mjs
 */
import assert from "node:assert/strict";

import {
  GatewayAdminClient,
  GatewayError,
  loadGatewayConfig,
} from "../src/gateway/index.ts";

const config = loadGatewayConfig(process.env);
const client = new GatewayAdminClient(config);
const run = Date.now();
const model = config.textModels[0];
let passed = 0;
const failures = [];

async function check(name, fn) {
  try {
    await fn();
    passed += 1;
    console.log(`[ok] ${name}`);
  } catch (error) {
    failures.push(`${name}: ${error.message}`);
    console.log(`[fail] ${name} — ${error.message}`);
  }
}

function chat(key, content = "ping") {
  return fetch(`${config.baseUrl}/v1/chat/completions`, {
    method: "POST",
    headers: { authorization: `Bearer ${key}`, "content-type": "application/json" },
    body: JSON.stringify({ model, messages: [{ role: "user", content }], max_tokens: 8 }),
  });
}

const missing = await client.verifyModelPricing();
await check("every whitelisted model has pricing (§9.17)", () => {
  assert.deepEqual(missing, []);
});

const issued = await client.createUserKey({ userId: `smoke-${run}` });
await check("createUserKey returns a usable plaintext key once", () => {
  assert.ok(issued.key.startsWith("sk-"));
  assert.ok(issued.keyId.length > 0);
  assert.equal(issued.maxBudgetUsd, config.dailyBudgetUsd);
  assert.equal(issued.dailyBudgetCny, config.dailyBudgetCny);
});

try {
  const res = await chat(issued.key);
  const body = await res.json();
  await check("virtual key calls the gateway successfully", () => {
    assert.equal(res.status, 200);
    assert.equal(body.choices[0].message.content, "mock-ok");
    assert.match(res.headers.get("x-request-id") ?? "", /^req_/);
    assert.ok((res.headers.get("x-yanxue-budget-remaining-cny") ?? "").length > 0);
  });

  // LiteLLM flushes spend from its update queue to the database on a timer
  // (measured ~20-25s on 1.112.1), so /key/info reports 0 right after a call.
  // Budget *enforcement* is synchronous; only the ledger read lags. Poll up to
  // 45s and never fake a positive value.
  let info = await client.getKeyInfo({ keyId: issued.keyId });
  for (let attempt = 0; attempt < 45 && !((info.spendUsd ?? 0) > 0); attempt += 1) {
    await new Promise((resolve) => setTimeout(resolve, 1000));
    info = await client.getKeyInfo({ keyId: issued.keyId });
  }
  await check("key info exposes spend and budget", () => {
    assert.ok((info.spendUsd ?? 0) > 0, "spend was still 0 after 45s");
    assert.equal(info.maxBudgetUsd, config.dailyBudgetUsd);
  });

  // A budget smaller than one call's cost: the second call must be rejected.
  const tiny = await client.createUserKey({
    userId: `smoke-tight-${run}`,
    dailyBudgetCny: 0.000005,
  });
  try {
    const first = await chat(tiny.key);
    const firstBody = await first.json();
    assert.equal(first.status, 200, `first tiny-budget call: ${JSON.stringify(firstBody).slice(0, 200)}`);

    // fetch resolves on 4xx; the assertion reads the envelope explicitly.
    const second = await chat(tiny.key);
    const secondBody = await second.json();
    await check("over-budget returns 422 budget_exhausted (contract §6.1)", () => {
      assert.equal(second.status, 422);
      assert.equal(secondBody.error.code, "budget_exhausted");
      assert.match(secondBody.error.message, /^\[YX:budget_exhausted\]/);
      assert.equal(secondBody.error.type, "yanxue_gateway_error");
      assert.ok(secondBody.error.request_id);
      assert.ok(secondBody.error.details.reset_at);
      assert.equal(second.headers.get("x-yanxue-error-code"), "budget_exhausted");
    });
  } finally {
    await client.revokeUserKey({ alias: tiny.alias });
  }
} finally {
  await client.revokeUserKey({ alias: issued.alias });
}

const revoked = await chat(issued.key);
await check("a revoked key is rejected with 401 invalid_api_key", async () => {
  assert.equal(revoked.status, 401);
  const body = await revoked.json();
  assert.equal(body.error.code, "invalid_api_key");
});

if (failures.length > 0) {
  console.error(`\nSMOKE FAILED: ${failures.length}`);
  for (const failure of failures) console.error(`  - ${failure}`);
  process.exit(1);
}

console.log(`\nSMOKE OK: ${passed} checks passed`);
