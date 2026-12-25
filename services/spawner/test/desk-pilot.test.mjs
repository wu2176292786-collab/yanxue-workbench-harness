import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { loadConfig } from "../src/config.ts";
import { candidate } from "../src/platform/desk-pilot.ts";
import { createPool } from "../src/db.ts";
import { createApp } from "../src/http/app.ts";
import { runMigrations } from "../src/migrate.ts";

const databaseUrl = process.env.YX_TEST_DATABASE_URL;

function paidSettings() {
  return {
    YX_DESK_WORKER_TOKEN: randomBytes(32).toString("hex"),
    YX_DESK_BILLING_TOKEN: randomBytes(32).toString("hex"),
    YX_DESK_REVIEW_TOKEN: randomBytes(32).toString("hex"),
    YX_DESK_REVIEW_URL: "http://study-backend:8896",
    YX_DESK_ROTATING: "on",
  };
}

for (const version of ["0.4.12", "0.4.17", "0.4.18"]) test(`desktop ${version} stays scoped to the bound instance and never changes shared downloads`, {
  skip: !databaseUrl,
}, async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "yx-desk-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const name = "dsh-study-material-design";
  mkdirSync(join(dir, "package"));
  writeFileSync(join(dir, "package/package.json"), JSON.stringify({
    name, version, dsh: { bundle: { patch: "./cordis.patch.yml" } },
  }));
  writeFileSync(join(dir, "package/cordis.patch.yml"), "- insert: []\n");
  const bytes = execFileSync("tar", ["-czf", "-", "-C", dir, "package"]);
  const sha = createHash("sha256").update(bytes).digest("hex");
  const common = randomBytes(32).toString("hex");
  const token = randomBytes(32).toString("hex");
  const user = "u_123456789012";
  const instance = "inst_0123456789abcdef";
  const tenant = "t_0123456789abcdef";
  const config = loadConfig({
    ...version !== "0.4.12" ? paidSettings() : {},
    ...version === "0.4.18" ? {
      YX_DESK_PILOT_VERSION: version,
      YX_INSTANCE_CATALOG_TOKEN: randomBytes(32).toString("hex"),
      YX_INSTANCE_WEB_PROXY_TOKEN: randomBytes(32).toString("hex"),
      YX_BROWSER_PROOF_KEY: randomBytes(32).toString("hex"),
    } : {},
    YX_DATABASE_URL: databaseUrl,
    YX_PUBLIC_BASE_URL: "http://127.0.0.1:1",
    YX_SESSION_SECRET: "s".repeat(48),
    YX_TENANT_TOKEN_SECRET: "h".repeat(48),
    YX_INSTANCE_CANARY_USER_ID: user,
    YX_INSTANCE_CANARY_IMAGE_ID: "sha256:" + "1".repeat(64),
    YX_PLATFORM_DIR: dir,
    YX_PLATFORM_CONFIG_TOKEN: common,
    YX_DESK_PILOT_TOKEN: token,
    YX_DESK_PILOT_TENANT: tenant,
    YX_DESK_PILOT_INSTANCE: instance,
    YX_DESK_PILOT_SHA256: sha,
  });
  const pool = createPool(config);
  await runMigrations(pool);
  const db = await pool.connect();
  t.after(async () => {
    await db.query("ROLLBACK");
    db.release();
    await pool.end();
  });
  await db.query("BEGIN");
  await db.query("INSERT INTO users (id,tenant_id,username,password_hash) VALUES ($1,$2,'desk-test','test')", [user,tenant]);
  await db.query("INSERT INTO instances (id,user_id,tenant_id,status) VALUES ($1,$2,$3,'stopped')", [instance,user,tenant]);
  const globalPath = "/internal/plugins/pp_0000000000000001.tgz";
  const otherPath = "/internal/plugins/pp_0000000000000002.tgz";
  const catalog = {
    revision: 5, plugins: [
      { name, version: "0.4.10", url: config.platform.internalBaseUrl + globalPath },
      { name: "other", version: "1.0.0", url: config.platform.internalBaseUrl + otherPath },
    ],
  };
  const globalCatalog = structuredClone(catalog);
  writeFileSync(join(dir, "other.tgz"), "other");
  let role = "admin";
  let published = false;
  const app = createApp({
    pool: db, config, logger() {},
    credits: { userPricing: async () => ({ imageModels: [], privateData: "hidden" }) },
    auth: { currentUser: async () => ({ role, userId: "admin-test" }) },
    platform: {
      readCatalog: () => catalog,
      async findPlugin() { return { package_name: "other", version: "1", tarball_file: "other.tgz" }; },
      pluginTarballPath: (file) => join(dir, file),
      async addPlugin() { published = true; },
    },
  });
  await new Promise(resolve => app.server.listen(0, "127.0.0.1", resolve));
  t.after(() => app.close());
  const origin = "http://127.0.0.1:" + app.server.address().port;
  const admin = "/admin/plugins/desk-pilot";
  const catalogPath = "/internal/instance-config";
  const pilotPath = "/internal/desk-pilot/" + sha + ".tgz";
  const reader = config.instances.platformConfigToken;
  const get = (path, key = token) => fetch(origin + path, { headers: { authorization: "Bearer " + key } });
  const post = (path, action, data, requestOrigin = origin) => {
    const body = new FormData();
    body.set("instance", instance);
    body.set("sha256", sha);
    body.set("action", action);
    if (data) body.set(path === admin ? "pilotPackage" : "package", new Blob([data]), "pilot.tgz");
    return fetch(origin + path, { method: "POST", body, headers: { origin: requestOrigin }, redirect: "manual" });
  };
  role = "user";
  assert.equal((await post(admin, "stage", bytes)).status, 403);
  role = "admin";
  assert.equal((await post(admin, "stage", bytes, "https://elsewhere.invalid")).status, 403);
  assert.equal((await post(admin, "stage", Buffer.from("wrong"))).status, 400);
  for (const path of ["/admin/plugins", "/admin/plugins/builtin/" + name + "/replace"]) {
    assert.match((await post(path, "stage", bytes)).headers.get("location"), /error=plugin_invalid/);
  }
  assert.equal(published, false);
  const stage = await post(admin, "stage", bytes);
  assert.equal(stage.status, 200);
  assert.equal(candidate(config, {...config.instances.deskPilot,
    version:version === "0.4.18" ? "0.4.17" : "0.4.18"},catalog),null);
  assert.deepEqual(await stage.json(), { staged: true, instance, sha256: sha, globalPublish: false });
  assert.equal((await get(pilotPath)).status, 404);
  await db.query("UPDATE instances SET status='booting' WHERE id=$1", [instance]);
  const pricePath = "/internal/instance-pricing";
  assert.deepEqual(await (await get(pricePath)).json(), { imageModels: [] });
  assert.equal((await get("/internal/plugins/pp_1111111111111111.tgz")).status, 404);
  assert.equal((await fetch(origin + catalogPath, { method: "POST", headers: { authorization: "Bearer " + token } })).status, 404);
  const scoped = await (await get(catalogPath)).json();
  assert.deepEqual(scoped.plugins[0], { name, version, url: config.platform.internalBaseUrl + pilotPath });
  assert.deepEqual(scoped.plugins[1], globalCatalog.plugins[1]);
  assert.deepEqual(await (await get(catalogPath, reader)).json(), globalCatalog);
  assert.equal((await get(pilotPath, reader)).status, 404);
  assert.equal((await get(pilotPath, common)).status, 404);
  assert.equal((await get(pilotPath, "unknown")).status, 404);
  assert.equal((await get(globalPath)).status, 404);
  assert.equal(await (await get(otherPath)).text(), "other");
  assert.deepEqual(Buffer.from(await (await get(pilotPath)).arrayBuffer()), bytes);
  await db.query("UPDATE users SET status='disabled' WHERE id=$1", [user]);
  for (const path of [catalogPath, pilotPath, otherPath, pricePath]) assert.equal((await get(path)).status, 404);
  await db.query("UPDATE users SET status='active' WHERE id=$1", [user]);
  await db.query("UPDATE instances SET tenant_id='t_ffffffffffffffff' WHERE id=$1", [instance]);
  assert.equal((await get(pilotPath)).status, 404);
  await db.query("UPDATE instances SET tenant_id=$2 WHERE id=$1", [instance, tenant]);
  assert.equal((await post(admin, "remove")).status, 200);
  assert.equal((await get(pilotPath)).status, 404);
  if (version === "0.4.18") {
    assert.equal((await get(catalogPath)).status, 503);
    assert.deepEqual(await (await get(catalogPath, reader)).json(), globalCatalog);
  } else {
    assert.deepEqual(await (await get(catalogPath)).json(), globalCatalog);
  }
  const events = await db.query("SELECT action FROM audit_log WHERE target_type='desk_pilot' AND target_id=$1 ORDER BY id", [instance]);
  assert.deepEqual(events.rows.map(row => row.action), ["plugin.uploaded", "plugin.disabled"]);
});

test("paid desk refuses partial binding, shared credentials and off-origin review", () => {
  const env = {
    YX_DATABASE_URL: "postgres://127.0.0.1/test",
    YX_PUBLIC_BASE_URL: "http://127.0.0.1:1",
    YX_SESSION_SECRET: "s".repeat(48),
    YX_TENANT_TOKEN_SECRET: "h".repeat(48),
    YX_INSTANCE_CANARY_USER_ID: "u_123456789012",
    YX_INSTANCE_CANARY_IMAGE_ID: "sha256:" + "1".repeat(64),
    YX_PLATFORM_CONFIG_TOKEN: randomBytes(32).toString("hex"),
    YX_DESK_PILOT_TOKEN: randomBytes(32).toString("hex"),
    YX_DESK_PILOT_TENANT: "t_0123456789abcdef",
    YX_DESK_PILOT_INSTANCE: "inst_0123456789abcdef",
    YX_DESK_PILOT_SHA256: "2".repeat(64),
    ...paidSettings(),
  };
  assert.equal(loadConfig(env).instances.deskPilot.version, "0.4.17");
  for (const bad of [
    ...Object.keys(paidSettings()).map(k => ({ [k]: undefined })),
    { YX_DESK_BILLING_TOKEN: env.YX_DESK_PILOT_TOKEN },
    { YX_DESK_WORKER_TOKEN: env.YX_DESK_BILLING_TOKEN },
    { YX_DESK_WORKER_TOKEN: env.YX_PLATFORM_CONFIG_TOKEN },
    { YX_DESK_REVIEW_TOKEN: env.YX_DESK_WORKER_TOKEN },
    { YX_DESK_REVIEW_TOKEN: "invalid" },
    { YX_DESK_REVIEW_URL: "https://external.invalid" },
  ]) assert.throws(() => loadConfig({ ...env, ...bad }), /YX_DESK_PILOT/);
});
