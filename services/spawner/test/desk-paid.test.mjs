import assert from "node:assert/strict";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { createServer } from "node:http";
import { test } from "node:test";
import { loadConfig } from "../src/config.ts";
import { CreditIngest } from "../src/credits/ingest.ts";
import { CreditsService } from "../src/credits/service.ts";
import { createPool } from "../src/db.ts";
import { createApp } from "../src/http/app.ts";
import { runMigrations } from "../src/migrate.ts";
import { verifyTenantToken } from "../src/tenant-token.ts";

const databaseUrl = process.env.YX_TEST_DATABASE_URL;
const key = () => randomBytes(32).toString("hex");
const user = "u_123456789012", instance = "inst_0123456789abcdef", tenant = "t_0123456789abcdef";
const listen = async (server) => {
  await new Promise(resolve => server.listen(0, "127.0.0.1", resolve));
  return "http://127.0.0.1:" + server.address().port;
};

async function fixture(t, backend = "http://127.0.0.1:1") {
  const config = loadConfig({
    YX_DATABASE_URL: databaseUrl, YX_PUBLIC_BASE_URL: "http://127.0.0.1:1",
    YX_SESSION_SECRET: key(), YX_TENANT_TOKEN_SECRET: key(), YX_PLATFORM_CONFIG_TOKEN: key(),
    YX_INSTANCE_CANARY_USER_ID: user, YX_INSTANCE_CANARY_IMAGE_ID: "sha256:" + key(),
    YX_DESK_PILOT_TOKEN: key(), YX_DESK_PILOT_TENANT: tenant,
    YX_DESK_PILOT_INSTANCE: instance, YX_DESK_PILOT_SHA256: key(),
    YX_DESK_WORKER_TOKEN: key(), YX_DESK_BILLING_TOKEN: key(), YX_DESK_REVIEW_TOKEN: key(),
    YX_DESK_REVIEW_URL: backend, YX_INSTANCE_STUDY_API_BASE: backend, YX_DESK_ROTATING: "on",
    YX_LITELLM_DATABASE_URL: databaseUrl, YX_REDIS_URL: "redis://127.0.0.1:1",
  });
  const pool = createPool(config);
  const schema = "desk_" + randomBytes(8).toString("hex");
  await pool.query("CREATE SCHEMA " + schema);
  const url = new URL(databaseUrl);
  url.searchParams.set("options", "-c search_path=" + schema);
  const db = createPool({ databaseUrl: url.href });
  t.after(async () => {
    await db.end();
    await pool.query("DROP SCHEMA " + schema + " CASCADE");
    await pool.end();
  });
  await runMigrations(db);
  await db.query("INSERT INTO users(id,tenant_id,username,password_hash) VALUES ($1,$2,'desk-paid','test')", [user,tenant]);
  await db.query("INSERT INTO instances(id,user_id,tenant_id,status,gateway_key_id) VALUES ($1,$2,$3,'ready','test-key')", [instance,user,tenant]);
  const actor = { role: "user", userId: "u_admin" };
  const app = createApp({ pool: db, config, logger() {}, auth: { currentUser: async () => actor } });
  const origin = await listen(app.server);
  t.after(() => app.close());
  return { db, origin, actor, config, pilot: config.instances.deskPilot };
}

test("review requires same-origin admin, forwards the session actor and a bound tenant proof", {
  skip: !databaseUrl,
}, async t => {
  const calls = [];
  const backend = createServer(async (req, res) => {
    let data = "";
    for await (const chunk of req) data += chunk;
    const body = JSON.parse(data);
    calls.push({ headers: req.headers, url: req.url, body });
    res.end(JSON.stringify({ id: body.id, canClose: false, privateData: "hidden" }));
  });
  t.after(() => backend.close());
  const { db, origin, actor, config, pilot } = await fixture(t, await listen(backend));
  const id = randomUUID(), url = origin + "/admin/plugins/desk-review";
  const inspect = headers => fetch(url, {
    method: "POST", headers: { "content-type": "application/json", ...headers },
    body: JSON.stringify({ action: "inspect", id, actor: "forged" }),
  });
  assert.equal((await inspect({ origin })).status, 403);
  actor.role = "admin";
  assert.equal((await inspect({})).status, 403);
  assert.equal((await inspect({ origin: "https://other.invalid" })).status, 403);
  assert.match(await (await fetch(url)).text(), /异常账单核对/);
  const response = await inspect({ origin });
  assert.deepEqual(await response.json(), { id, canClose: false });
  assert.match(response.headers.get("cache-control"), /no-store/);
  assert.equal(calls.length, 1);
  const call = calls[0];
  assert.equal(call.url, "/api/studio/desk-worker/review");
  assert.deepEqual(call.body, { id, actor: actor.userId, action: "inspect" });
  assert.equal(call.headers["x-desk-review"], pilot.paid.review);
  const claims = verifyTenantToken(call.headers.authorization.slice(7), config.instances);
  assert.deepEqual([claims.sub, claims.inst], [tenant, instance]);
  await db.query("UPDATE users SET status='disabled' WHERE id=$1", [user]);
  assert.equal((await inspect({ origin })).status, 403);
  assert.equal(calls.length, 1);
});

const billing = ({ origin, pilot }) => (body, token = pilot.paid.billing) => fetch(origin + "/internal/desk-paid", {
  method: "POST", headers: { authorization: "Bearer " + token, "content-type": "application/json" },
  body: JSON.stringify(body),
});

test("only billing may read available credits, requiring one active, pinned gateway key", {
  skip: !databaseUrl,
}, async t => {
  const ctx = await fixture(t);
  const { db, config, pilot } = ctx;
  const post = billing(ctx);
  for (const secret of [config.platform.token, pilot.token, pilot.paid.worker, pilot.paid.review, "wrong"]) {
    assert.equal((await post({}, secret)).status, 404);
  }
  assert.equal((await post({})).status, 503);
  await db.query("INSERT INTO user_key_hashes(key_hash,user_id,key_id) VALUES($1,$2,'test-key')", [key(),user]);
  await db.query("INSERT INTO credit_wallets(user_id,tenant_id,balance_credits,reserved_credits) VALUES($1,$2,100,3)", [user,tenant]);
  const result = await post({});
  assert.equal(result.status, 200);
  assert.match(result.headers.get("cache-control"), /no-store/);
  const data = await result.json();
  assert.deepEqual(Object.keys(data).sort(), ["available", "rates"]);
  assert.equal(data.available, 97);
  await db.query("UPDATE instances SET tenant_id='t_aaaaaaaaaaaaaaaa' WHERE id=$1", [instance]);
  assert.equal((await post({})).status, 503);
});

test("image billing resolves only one matching event, even after replay and a duplicate charge", {
  skip: !databaseUrl,
}, async t => {
  const ctx = await fixture(t);
  const { db: pool, config, pilot } = ctx;
  const post = billing(ctx);
  const hash = key(), id = randomUUID(), model = "gpt-image-2.6-flare";
  const task = { id, model, sent: Date.now() };
  await pool.query("INSERT INTO user_key_hashes(key_hash,user_id,key_id) VALUES($1,$2,'test-key')", [hash,user]);
  await pool.query("INSERT INTO credit_wallets(user_id,tenant_id,balance_credits) VALUES($1,$2,100)", [user,tenant]);
  await pool.query("UPDATE credit_pricing SET image_credits=10 WHERE model=$1", [model]);
  const idem = createHash("sha256").update(id).digest("hex").slice(0, 32);
  const stream = [["1-0", ["hash", hash, "model", model, "count", "1", "idem", idem]]];
  const credits = new CreditsService({ pool, config: config.credits, logger() {} });
  const ingest = new CreditIngest({
    pool, credits, config: config.credits, deskPilot: { user: pilot.user, gatewayHash: pilot.paid.gatewayHash },
    redis: { command: async () => stream }, litellmPool: pool,
  });
  assert.equal((await ingest.ingestImages()).events, 1);
  assert.equal((await ingest.ingestImages()).events, 0);
  const receipt = await (await post(task)).json();
  assert.equal(receipt.charge, 10);
  assert.equal(receipt.uncovered, 0);
  assert.deepEqual(await (await post({ ...task, id: randomUUID() })).json(), {});
  assert.deepEqual(await (await post({ ...task, model: "gpt-image-2.6-sunburst" })).json(), {});
  stream[0][0] = "2-0";
  assert.equal((await ingest.ingestImages()).events, 1);
  assert.deepEqual(await (await post(task)).json(), {});
});

test("text billing requires an independent gateway record, refuses ambiguous receipts and key replacement", {
  skip: !databaseUrl || !process.env.YX_TEST_REDIS_URL,
}, async t => {
  const { RedisClient } = await import("../../image-quota/src/redis.ts");
  const ctx = await fixture(t);
  const { db, config } = ctx;
  const post = billing(ctx);
  config.usage.redisUrl = process.env.YX_TEST_REDIS_URL;
  const redis = new RedisClient({ url: config.usage.redisUrl });
  const hash = key(), id = randomUUID(), model = "MiniMax-M3.1-Flash";
  const task = { id, model, sent: Date.now() };
  const permit = "yx:desk:permit:" + instance + ":" + id;
  const record = "yx:desk:v1:" + id;
  t.after(async () => {
    await redis.command(["DEL", permit, record]);
    await redis.close();
  });
  await db.query("INSERT INTO user_key_hashes(key_hash,user_id,key_id) VALUES($1,$2,'test-key')", [hash,user]);
  assert.equal((await post({ prepare: id })).status, 200);
  assert.equal(await redis.command(["GET", permit]), hash);
  const ttl = await redis.command(["TTL", permit]);
  assert.ok(ttl > 0 && ttl <= 120);
  await db.query("UPDATE user_key_hashes SET key_id='old' WHERE key_hash=$1", [hash]);
  await db.query("INSERT INTO user_key_hashes(key_hash,user_id,key_id) VALUES($1,$2,'test-key')", [key(),user]);
  assert.equal((await post({ prepare: id })).status, 503);
  const refs = [randomUUID(), "chatcmpl-" + randomUUID()];
  const add = ref => db.query(`INSERT INTO credit_ledger
    (user_id,tenant_id,kind,source,price_credits,model,day,idempotency_key,ref_id,input_tokens,output_tokens)
    VALUES ($1,$2,'consume','text_token',0.0144,$3,current_date,'litellm:'||$4,$4,1000,50)`, [user,tenant,model,ref]);
  await add(refs[0]);
  assert.deepEqual(await (await post({ ...task, ref: refs[0] })).json(), {});
  await redis.command(["SET", record, JSON.stringify({ hash, refs, model }), "EX", 60]);
  const bill = await (await post(task)).json();
  assert.deepEqual([bill.charge, bill.input, bill.output, bill.uncovered], [0.0144, 1000, 50, 0]);
  await add(refs[1]);
  assert.deepEqual(await (await post(task)).json(), {});
});
