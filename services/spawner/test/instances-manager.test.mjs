/**
 * TASK-3.3 集成测试：实例生命周期（真实 PostgreSQL + 替身容器运行时）。
 *
 * 覆盖验收要求：冷启动 / 复用 / 闲置回收 / 全局上限排队 / 预热池，
 * 以及租户凭据与虚拟密钥注入、健康检查失败、销毁清理、重启对账。
 *
 * 容器与实例内 HTTP 全部是 test/helpers/fake-runtime.mjs 的替身：
 * 真实 Docker 编排见 scripts/smoke-instance.mjs（opt-in，不在此测试中跑）。
 * 需要 YX_TEST_DATABASE_URL；未设置时整组跳过，且不产生任何费用。
 */

import { test, describe, before, beforeEach, after } from "node:test";
import assert from "node:assert/strict";

const { loadConfig } = await import("../src/config.ts");
const { createPool } = await import("../src/db.ts");
const { runMigrations } = await import("../src/migrate.ts");
const { createApp } = await import("../src/http/app.ts");
const { SessionStore } = await import("../src/auth/sessions.ts");
const { InstanceManager } = await import("../src/instances/manager.ts");
const { MockVirtualKeyIssuer } = await import("../src/instances/key-issuer.ts");
const { verifyTenantToken } = await import("../src/tenant-token.ts");
const { FakeRuntime, sleep } = await import("./helpers/fake-runtime.mjs");

const TEST_DB = process.env.YX_TEST_DATABASE_URL;
const describeDb = TEST_DB ? describe : describe.skip;

const SECRET = "m".repeat(48); // 测试夹具，不是凭据
const TENANT_SECRET = "n".repeat(48); // 测试夹具，不是凭据

function makeConfig(overrides = {}) {
  return loadConfig({
    YX_DATABASE_URL: TEST_DB,
    YX_PUBLIC_BASE_URL: "http://127.0.0.1:1",
    YX_SESSION_SECRET: SECRET,
    YX_TENANT_TOKEN_SECRET: TENANT_SECRET,
    YX_COOKIE_SECURE: "false",
    YX_GATEWAY_MODE: "mock",
    YX_INSTANCE_ENDPOINT_MODE: "published",
    YX_MAX_INSTANCES: "10",
    YX_PREWARM_SIZE: "0",
    YX_INSTANCE_START_TIMEOUT_MS: "3000",
    YX_INSTANCE_HEALTH_POLL_MS: "50",
    YX_INSTANCE_QUEUE_WAIT_SECONDS: "5",
    ...overrides,
  });
}

describeDb("instance lifecycle (fake runtime)", () => {
  let pool;
  const cleanups = [];

  before(async () => {
    pool = createPool(makeConfig());
    await runMigrations(pool);
    await pool.query(
      "TRUNCATE audit_log, sessions, invites, instances, users RESTART IDENTITY CASCADE",
    );
  });

  // 每个用例只看到自己的实例：否则闲置回收 / 预热池 / 上限会被前一个用例的行污染。
  beforeEach(async () => {
    await pool.query("TRUNCATE audit_log, instances");
  });

  after(async () => {
    for (const cleanup of cleanups.splice(0)) {
      await cleanup().catch(() => undefined);
    }
    await pool.end();
  });

  async function makeUser(key, role = "user") {
    const userId = `u_${key}`;
    const tenantId = `t_${key}`;
    await pool.query(
      `INSERT INTO users (id, tenant_id, username, password_hash, role)
       VALUES ($1, $2, $3, $4, $5)
       ON CONFLICT (id) DO NOTHING`,
      [userId, tenantId, `user_${key}`, "test-hash", role],
    );
    return { userId, tenantId };
  }

  async function makeManager(configOverrides = {}, runtimeOptions = {}) {
    const config = makeConfig(configOverrides);
    // 与真实接线（src/index.ts 把 config.instances.owner 传给 DockerRuntime）
    // 对齐：runtime owner 默认跟随 config owner，runtimeOptions 显式传值时优先。
    const runtime = new FakeRuntime({ owner: config.instances.owner, ...runtimeOptions });
    if (runtimeOptions.productionImage) {
      const inspect = runtime.inspect.bind(runtime);
      runtime.inspect = async id => {
        const info = await inspect(id);
        if (info && [runtimeOptions.productionImage, runtimeOptions.secondProductionImage].filter(Boolean).includes(info.imageId)) {
          info.labels["yx.study-profile"] = "study-production";
          info.labels["yx.tenant-token-file"] = "1";
          info.dataVolume = runtime.containers.get(id).spec.volumeName;
        }
        return info;
      };
    }
    const keys = new MockVirtualKeyIssuer();
    const manager = new InstanceManager({
      config,
      pool,
      runtime,
      keys,
      autoReaper: false,
      logger: () => undefined,
    });
    await manager.start();
    cleanups.push(async () => {
      await manager.shutdown();
      await runtime.shutdown();
    });
    return { manager, runtime, keys, config };
  }

  test("cold start injects tenant JWT, virtual key and mounts the tenant volume", async () => {
    const { manager, runtime, keys, config } = await makeManager();
    const user = await makeUser("cold");

    const outcome = await manager.ensureInstance(user);
    assert.equal(outcome.created, true);
    assert.equal(outcome.instance.status, "ready");
    assert.equal(outcome.instance.ready, true);
    assert.match(outcome.instance.host, /^i-[0-9a-f]{10}\.instances\.localhost$/);

    const creates = runtime.createsForTenant(user.tenantId);
    assert.equal(creates.length, 1);
    const spec = creates[0].spec;
    assert.equal(spec.volumeName, `yx-tenant-${user.tenantId}-data`);
    assert.equal(spec.publicHost, outcome.instance.host);
    assert.equal(spec.env.YX_TENANT_ID, user.tenantId);
    assert.match(spec.env.YX_GATEWAY_VIRTUAL_KEY, /^sk-yx-mock-/);
    assert.equal(spec.env.YX_GATEWAY_BASE_URL, "http://gateway:4000");
    assert.equal(spec.env.YX_STUDY_API_BASE, "http://study-backend:8896");

    const claims = verifyTenantToken(spec.env.YX_TENANT_TOKEN, config.instances);
    assert.ok(claims, "租户 JWT 必须能用共享密钥校验");
    assert.equal(claims.sub, user.tenantId);
    assert.equal(claims.inst, outcome.instance.id);
    assert.equal(claims.scope, "study:read study:write");

    const row = await pool.query("SELECT * FROM instances WHERE id = $1", [outcome.instance.id]);
    assert.equal(row.rows[0].status, "ready");
    assert.equal(row.rows[0].gateway_key_id, keys.count() > 0 ? row.rows[0].gateway_key_id : null);
    assert.ok(row.rows[0].gateway_key_id, "数据库必须记录 keyId");
    assert.equal(row.rows[0].container_id, creates[0].id);

    const session = manager.getRuntimeSession(outcome.instance.id);
    assert.ok(session?.launchToken, "launch token 只保存在内存");
    assert.ok(session?.pageCookie, "页面 Cookie 只保存在内存");
  });

  test("reuses a ready instance for the same user", async () => {
    const { manager, runtime } = await makeManager();
    const user = await makeUser("reuse");

    const first = await manager.ensureInstance(user);
    const second = await manager.ensureInstance(user);

    assert.equal(second.created, false);
    assert.equal(second.instance.id, first.instance.id);
    assert.equal(second.instance.host, first.instance.host);
    assert.equal(runtime.createsForTenant(user.tenantId).length, 1);
    assert.equal(runtime.activeContainers().length, 1);
  });

  const pin = (user, hash = "a") => ({
    YX_INSTANCE_CANARY_USER_ID: user.userId,
    YX_INSTANCE_CANARY_IMAGE_ID: "sha256:" + hash.repeat(64),
  });

  const pilotPin = (user, hash) => ({
    ...pin(user, hash), YX_INSTANCE_CANARY_STUDY_API_BASE: "http://study-pilot:8896",
    YX_INSTANCE_CANARY_TENANT_SECRET: "x".repeat(48), YX_INSTANCE_CANARY_BROWSER_PROOF_KEY: "e".repeat(64),
  });

  async function restartManager(previous, runtime, keys, overrides, database = pool) {
    await previous.shutdown();
    const next = new InstanceManager({
      config: makeConfig(overrides), pool: database, runtime, keys, autoReaper: false, logger: () => undefined,
    });
    await next.start();
    cleanups.push(() => next.shutdown());
    return next;
  }

  const productionImage = "sha256:" + "4".repeat(64);
  const productionSettings = {
    YX_INSTANCE_IMAGE: productionImage,
    YX_INSTANCE_PRODUCTION_IMAGE_ID: productionImage,
    YX_INSTANCE_PRODUCTION_PLUGINS: "[]",
    YX_INSTANCE_WEB_PROXY_TOKEN: "5".repeat(64),
    YX_INSTANCE_PRODUCTION_CATALOG_TOKEN: "6".repeat(64),
    YX_PLATFORM_CONFIG_TOKEN: "7".repeat(64),
    YX_BROWSER_PROOF_KEY: "8".repeat(64),
  };
  const productionRuntime = { expertImage: true, productionImage };

  test("production desktop separates two tenant sessions, credentials and volume mounts", async () => {
    const { manager, runtime, keys, config } = await makeManager(productionSettings, productionRuntime);
    const users = await Promise.all(["prodFirst001", "prodOther001"].map(key => makeUser(key)));
    const outcomes = await Promise.all(users.map(user => manager.ensureInstance(user)));
    const [first, second] = users.map(user => runtime.activeContainers().find(c => c.spec.tenantId === user.tenantId));
    assert.notEqual(first.spec.volumeName, second.spec.volumeName);
    assert.notEqual(first.spec.env.YX_GATEWAY_VIRTUAL_KEY, second.spec.env.YX_GATEWAY_VIRTUAL_KEY);
    for (const [index, { spec }] of [first, second].entries()) {
      const { env } = spec;
      assert.equal(env.YX_STUDY_PRODUCTION, "1");
      assert.equal(env.YX_PLATFORM_CONFIG_TOKEN, productionSettings.YX_INSTANCE_PRODUCTION_CATALOG_TOKEN);
      assert.equal(env.YX_STUDY_API_BASE, config.instances.studyApiBase);
      assert.equal(env.YX_EXPERT_PILOT_BINDINGS, undefined);
      assert.equal(env.YX_EXPERT_PILOT_TOKEN, undefined);
      const claims = verifyTenantToken(env.YX_TENANT_TOKEN, config.instances);
      assert.equal(claims.sub, users[index].tenantId);
      assert.equal(claims.inst, outcomes[index].instance.id);
    }
    await assert.rejects(manager.ensureInstance({ ...users[0], tenantId: users[1].tenantId }));
    const exp = verifyTenantToken(first.spec.env.YX_TENANT_TOKEN, config.instances).exp;
    await manager.renewTenantTokens((exp+1)*1000);
    assert.equal(verifyTenantToken(first.tenantTokens.at(-1),config.instances,exp+1).sub, users[0].tenantId);
    first.spec.volumeName = second.spec.volumeName;
    const restarted = await restartManager(manager, runtime, keys, productionSettings);
    await assert.rejects(restarted.ensureInstance(users[0]));
    assert.equal((await restarted.ensureInstance(users[1])).created, false);
    assert.equal(runtime.activeContainers().length, 2);
  });

  test("production role pin keeps both desktops on production and refuses a swapped version", async () => {
    const target = await makeUser("roleTarget01");
    const peer = await makeUser("roleOther001");
    const version = pin(target, "9");
    const secondProductionImage = version.YX_INSTANCE_CANARY_IMAGE_ID;
    const settings = { ...productionSettings, ...version,
      YX_INSTANCE_PRODUCTION_CANARY_IMAGE_ID: secondProductionImage };
    const { manager, runtime, keys } = await makeManager(settings, { ...productionRuntime, secondProductionImage });
    for (const [user, image] of [[peer, productionImage], [target, secondProductionImage]]) {
      await manager.ensureInstance(user);
      const { spec } = runtime.createsForTenant(user.tenantId)[0];
      assert.equal(spec.image, image);
      assert.equal(spec.env.YX_STUDY_PRODUCTION, "1");
      assert.equal(spec.env.YX_PLATFORM_CONFIG_TOKEN, productionSettings.YX_INSTANCE_PRODUCTION_CATALOG_TOKEN);
      assert.equal(spec.env.YX_EXPERT_PILOT_TOKEN, undefined);
      assert.equal(spec.tenantId, user.tenantId);
      assert.equal(verifyTenantToken(spec.env.YX_TENANT_TOKEN, makeConfig(settings).instances).sub, user.tenantId);
    }
    const next = await restartManager(manager, runtime, keys, settings);
    assert.equal((await next.ensureInstance(target)).created, false);
    assert.equal((await next.ensureInstance(peer)).created, false);
    const reverted = await restartManager(next, runtime, keys, productionSettings);
    await assert.rejects(reverted.ensureInstance(target));
    assert.equal((await reverted.ensureInstance(peer)).created, false);
  });

  test("production desktop canary keeps ordinary defaults and does not authorize a stale profile", async () => {
    const user = await makeUser("prodPinned01");
    const peer = await makeUser("prodNormal01");
    const canary = { ...productionSettings, ...pin(user, "4"), YX_INSTANCE_IMAGE: "ordinary:test" };
    const { manager, runtime, keys } = await makeManager(canary, productionRuntime);
    await manager.ensureInstance(user);
    await manager.ensureInstance(peer);
    const active = runtime.createsForTenant(user.tenantId)[0];
    const normal = runtime.createsForTenant(peer.tenantId)[0];
    assert.equal(active.spec.env.YX_STUDY_PRODUCTION, "1");
    assert.equal(normal.spec.env.YX_STUDY_PRODUCTION, undefined);
    assert.equal(normal.spec.env.YX_PLATFORM_CONFIG_TOKEN, productionSettings.YX_PLATFORM_CONFIG_TOKEN);
    const next = await restartManager(manager, runtime, keys, {});
    await assert.rejects(next.ensureInstance(user));
    assert.equal((await next.ensureInstance(peer)).created, false);
    await next.stopInstance(user.userId);
    await next.ensureInstance(user);
    assert.equal(runtime.createsForTenant(user.tenantId).at(-1).spec.volumeName, active.spec.volumeName);
  });

  test("production desktop refuses wrong image labels before starting and missing expert catalog before routing", async () => {
    for (const [key, runtimeOptions] of [["prodLabel001", {}], ["prodCards001", { productionImage }]]) {
      const user = await makeUser(key);
      const { manager, runtime } = await makeManager(productionSettings, runtimeOptions);
      await assert.rejects(manager.ensureInstance(user));
      const [created] = runtime.createsForTenant(user.tenantId);
      if (!runtimeOptions.productionImage) assert.equal(runtime.containers.get(created.id).running, false);
      assert.equal(manager.getRuntimeSession(created.spec.instanceId), null);
      await manager.shutdown();
    }
  });

  test("production prewarm validates a real tenant before adoption and preserves its volume across restarts", async t => {
    const { createServer } = await import("node:http");
    let auth;
    const backend = createServer((req,res) => {
      auth = req.headers.authorization;
      res.end(JSON.stringify({ active:false,jobs:[] }));
    });
    await new Promise(resolve => backend.listen(0,"127.0.0.1",resolve));
    t.after(() => backend.close());
    const settings = { ...productionSettings, YX_PREWARM_SIZE: "1", YX_MAX_INSTANCES: "1",
      YX_INSTANCE_STUDY_API_BASE: "http://127.0.0.1:" + backend.address().port };
    const { manager, runtime, config } = await makeManager(settings, productionRuntime);
    await manager.prewarmNow();
    const [warm] = runtime.activeContainers();
    assert.equal(warm.spec.env.YX_STUDY_PRODUCTION, "1");
    assert.equal(warm.spec.env.YX_TENANT_TOKEN, undefined);
    assert.equal(warm.spec.env.YX_PLATFORM_CONFIG_TOKEN, productionSettings.YX_INSTANCE_PRODUCTION_CATALOG_TOKEN);
    const user = await makeUser("prodWarm0001");
    const outcome = await manager.ensureInstance(user);
    assert.equal(outcome.instance.id, warm.spec.instanceId);
    assert.equal(auth, 'Bearer ' + warm.tenantTokens.at(-1));
    assert.equal(verifyTenantToken(warm.tenantTokens.at(-1),config.instances).sub,user.tenantId);
    await manager.stopInstance(user.userId);
    await manager.ensureInstance(user);
    const [cold] = runtime.activeContainers();
    assert.equal(cold.spec.volumeName, warm.spec.volumeName);
    assert.equal(cold.spec.env.YX_TENANT_ID, user.tenantId);
  });

  test("production never injects a warm token into a different image or tenant", async () => {
    const { manager, runtime } = await makeManager({
      ...productionSettings, YX_PREWARM_SIZE: "1", YX_MAX_INSTANCES: "1",
    }, productionRuntime);
    await manager.prewarmNow();
    const [warm] = runtime.activeContainers();
    const user = await makeUser("prodBadWarm1");
    await assert.rejects(manager.ensureInstance({ ...user, tenantId: "t_other" }), /权限|forbidden|无权/);
    assert.equal(warm.running, true);
    warm.spec.image = "sha256:" + "5".repeat(64);
    const result = await manager.ensureInstance(user);
    assert.notEqual(result.instance.id, warm.spec.instanceId);
    assert.equal(warm.tenantTokens, undefined);
    assert.equal(warm.removed, true);
  });

  test("default image never replaces a missing registered volume, including a claimed pool volume", async () => {
    for (const size of [0, 1]) {
      const { manager, runtime } = await makeManager({ YX_PREWARM_SIZE: String(size) });
      const user = await makeUser("lostVolume" + size);
      if (size) await manager.prewarmNow();
      const { instance } = await manager.ensureInstance(user);
      const volume = size ? `yx-prewarm-${instance.id}-data` : `yx-tenant-${user.tenantId}-data`;
      assert.equal(await runtime.volumeExists(volume), true);
      await manager.stopInstance(user.userId);
      await runtime.removeVolume(volume);
      await assert.rejects(manager.ensureInstance(user));
      assert.equal(await runtime.volumeExists(volume), false);
    }
  });

  test("production blocks a missing or substituted existing volume before boot", async () => {
    const { manager, runtime } = await makeManager(productionSettings, productionRuntime);
    const user = await makeUser("prodVolume01");
    const { instance } = await manager.ensureInstance(user);
    await manager.stopInstance(user.userId);
    const [original] = runtime.createsForTenant(user.tenantId);
    await runtime.removeVolume(original.spec.volumeName);
    await assert.rejects(manager.ensureInstance(user));
    assert.equal(await runtime.volumeExists(original.spec.volumeName), false);
    const other = "yx-prewarm-inst_aaaaaaaaaaaaaaaa-data";
    await runtime.ensureVolume(other);
    await pool.query("UPDATE instances SET volume_name=$1 WHERE id=$2", [other, instance.id]);
    await assert.rejects(manager.ensureInstance(user));
    assert.equal(runtime.createsForTenant(user.tenantId).length, 1);
    assert.equal(await runtime.volumeExists(other), true);
  });

  test("production pool never removes another volume if a stale container cannot be inspected", async () => {
    const user = await makeUser("prodPoolFail");
    const { manager, runtime } = await makeManager({
      ...productionSettings, ...pin(user, "4"), YX_MAX_INSTANCES: "1", YX_PREWARM_SIZE: "1",
      YX_INSTANCE_QUEUE_WAIT_SECONDS: "1",
    }, productionRuntime);
    await manager.prewarmNow();
    const [warm] = runtime.activeContainers();
    const foreignVolume = "yx-tenant-t_other-data";
    await runtime.ensureVolume(foreignVolume);
    await pool.query("UPDATE instances SET container_id=NULL, volume_name=$1 WHERE id=$2", [foreignVolume, warm.spec.instanceId]);
    await assert.rejects(manager.ensureInstance(user), /资源紧张/);
    assert.equal(await runtime.volumeExists(foreignVolume), true);
    assert.equal(warm.running, true);
  });

  test("desk token survives a pinned restart only on the matching original volume", async () => {
    const user = await makeUser("deskTest0001");
    const other = await makeUser("deskTest0002");
    const common = "b".repeat(64);
    const { manager, config, runtime } = await makeManager({ ...pin(user), YX_PLATFORM_CONFIG_TOKEN: common });
    const { instance } = await manager.ensureInstance(user);
    await manager.stopInstance(user.userId, "manual");
    const desk = { user: user.userId, tenant: user.tenantId, instance: instance.id,
      token: "c".repeat(64), sha: "d".repeat(64), version: "0.4.17",
      paid: { worker: "e".repeat(64), billing: "f".repeat(64), review: "1".repeat(64) } };
    config.instances.deskPilot = desk;
    await manager.ensureInstance(user);
    await manager.ensureInstance(other);
    const [original, restarted] = runtime.createsForTenant(user.tenantId);
    assert.equal(restarted.spec.volumeName, original.spec.volumeName);
    assert.equal(restarted.spec.env.YX_PLATFORM_CONFIG_TOKEN, desk.token);
    assert.equal(restarted.spec.env.YX_DESK_WORKER_TOKEN, desk.paid.worker);
    for (const { spec } of [original, restarted, runtime.createsForTenant(other.tenantId)[0]]) {
      const values = Object.values(spec.env);
      assert.equal(values.includes(desk.paid.worker), spec === restarted.spec);
      assert.equal(values.includes(desk.paid.billing) || values.includes(desk.paid.review), false);
    }
    assert.equal(runtime.createsForTenant(other.tenantId)[0].spec.env.YX_PLATFORM_CONFIG_TOKEN, common);
    await manager.stopInstance(user.userId, "manual");
    desk.instance = "inst_0123456789abcdef";
    await assert.rejects(manager.ensureInstance(user));
    assert.equal(runtime.createsForTenant(user.tenantId).length, 2);
  });

  test("canary uses the session owner, never user/image fields supplied by a caller", async () => {
    const target = await makeUser("canaryUser01");
    const other = await makeUser("canaryUser02");
    const { manager, runtime, config } = await makeManager(pin(target));
    const app = createApp({ config, pool, instances: manager, logger: () => undefined });
    await new Promise((resolve) => app.server.listen(0, "127.0.0.1", resolve));
    try {
      const { token } = await new SessionStore(pool, 60).create(other);
      const response = await fetch(`http://127.0.0.1:${app.server.address().port}/api/instances/ensure`, {
        method: "POST",
        headers: { cookie: `${config.cookieName}=${token}`, "content-type": "application/json" },
        body: JSON.stringify({ ...target, image: pin(target).YX_INSTANCE_CANARY_IMAGE_ID }),
      });
      assert.equal(response.status, 200);
      assert.doesNotMatch(await response.text(), /sha256:|canaryUser01/);
      assert.equal(runtime.createsForTenant(other.tenantId)[0].spec.image, config.instances.image);
      assert.equal(runtime.createsForTenant(target.tenantId).length, 0);
      await manager.ensureInstance(target);
      const spec = runtime.createsForTenant(target.tenantId)[0].spec;
      assert.equal(spec.image, pin(target).YX_INSTANCE_CANARY_IMAGE_ID);
      assert.equal(Object.keys(spec.env).some(key => key.startsWith("YX_INSTANCE_CANARY_")), false);
    } finally {
      await app.close();
    }
  });

  test("changing pilot scope does not recreate an active ordinary container during reconciliation", async () => {
    const target = await makeUser("pilotBusy001");
    const { manager, runtime, keys } = await makeManager(pin(target));
    await manager.ensureInstance(target);
    const [live] = runtime.activeContainers();
    const next = await restartManager(manager, runtime, keys, pilotPin(target, "b"));
    await assert.rejects(next.ensureInstance(target), /试点配置/);
    assert.equal(runtime.createsForTenant(target.tenantId).length, 1);
    assert.equal(runtime.activeContainers()[0].id, live.id);
  });

  test("reconnecting a pilot with cleared bindings preserves the container without granting access", async () => {
    const target = await makeUser("pilotRebind1");
    const binding = { session: "old-session", project: "old-project", role: "course-designer", expert: null,
      task: "a".repeat(64), expires: Date.now() + 60000 };
    const overrides = { ...pilotPin(target), YX_INSTANCE_CANARY_BINDINGS: JSON.stringify([binding]) };
    const { manager, runtime, keys } = await makeManager(overrides, { expertImage: true });
    const { instance } = await manager.ensureInstance(target);
    const [live] = runtime.activeContainers();
    const same = await restartManager(manager, runtime, keys, overrides);
    assert.ok(await same.refreshSession(instance.id));
    const changed = await restartManager(same, runtime, keys, { ...overrides, YX_INSTANCE_CANARY_BINDINGS: "[]" });
    assert.equal(Boolean(await changed.refreshSession(instance.id)), false);
    assert.equal(changed.getRuntimeSession(instance.id), null);
    await assert.rejects(changed.ensureInstance(target), /试点配置/);
    assert.equal(await changed.sweepIdle(Date.now() + 86400000), 0);
    assert.equal((await changed.refreshLiveInstances()).deferred, 1);
    assert.equal(runtime.activeContainers()[0].id, live.id);
    assert.equal(runtime.createsForTenant(target.tenantId).length, 1);
    assert.match(live.spec.labels["yx.study-pilot-bindings"], /^[a-f0-9]{64}$/);
    assert.ok(!JSON.stringify(live.spec.labels).includes("old-session"));
    delete live.spec.labels["yx.study-pilot-bindings"];
    const legacy = await restartManager(changed, runtime, keys, overrides);
    await assert.rejects(legacy.ensureInstance(target), /试点配置/);
    assert.equal(legacy.getRuntimeSession(instance.id), null);
    assert.equal(runtime.activeContainers()[0].id, live.id);
  });

  async function restartDuringOutage(manager, runtime, keys) {
    let unavailable = true;
    const recoveringPool = { query: async (...args) => {
      if (unavailable) throw new Error("database unavailable");
      return pool.query(...args);
    } };
    const next = await restartManager(manager, runtime, keys, {}, recoveringPool);
    unavailable = false;
    return next;
  }

  test("ordinary idle recovery can resume after a temporary startup database outage", async () => {
    const user = await makeUser("idleRecovery");
    const { manager, runtime, keys } = await makeManager();
    await manager.ensureInstance(user);
    const next = await restartDuringOutage(manager, runtime, keys);
    assert.equal(await next.sweepIdle(Date.now() + 86400000), 1);
    assert.equal((await next.getInstance(user.userId)).status, "stopped");
  });

  test("failed reconciliation cannot let an automatic sweep or refresh replace a withdrawn pilot", async () => {
    const target = await makeUser("pilotSweep01");
    const overrides = pilotPin(target);
    const { manager, runtime, keys } = await makeManager(overrides, { expertImage: true });
    await manager.ensureInstance(target);
    const [live] = runtime.activeContainers();
    const next = await restartDuringOutage(manager, runtime, keys);
    const inspect = runtime.inspect.bind(runtime);
    runtime.inspect = async () => { throw new Error("docker temporarily unavailable"); };
    await assert.rejects(next.ensureInstance(target), /实例身份/);
    runtime.inspect = async id => ({ ...await inspect(id), endpoint: null });
    assert.equal(await next.sweepIdle(Date.now() + 86400000), 0);
    assert.equal((await next.refreshLiveInstances()).deferred, 1);
    await assert.rejects(next.ensureInstance(target), /试点配置/);
    assert.equal(runtime.activeContainers()[0].id, live.id);
  });

  for (const mismatch of ["bindings", "managed", "id"]) test(`renewal mismatch (${mismatch}) pauses access until explicit stop, including after a restart`, async () => {
    const target = await makeUser("pilotRenew01");
    const overrides = pilotPin(target);
    const { manager, runtime, keys } = await makeManager(overrides, { expertImage: true });
    const { instance } = await manager.ensureInstance(target);
    const [live] = runtime.activeContainers();
    const inspect = runtime.inspect.bind(runtime);
    runtime.inspect = async id => {
      const info = await inspect(id);
      info.labels["yx.tenant-token-file"] = "1";
      if (mismatch === "bindings") delete info.labels["yx.study-pilot-bindings"];
      if (mismatch === "managed") delete info.labels["yx.spawner.managed"];
      if (mismatch === "id") info.id = "wrong-container";
      return info;
    };
    let writes = 0;
    runtime.replaceTenantToken = async () => { writes++; };
    await manager.renewTenantTokens(Date.now() + 365 * 86400000);
    assert.equal(writes, 0);
    assert.ok(!manager.getRuntimeSession(instance.id));
    runtime.inspect = inspect;
    assert.equal((await manager.getInstance(target.userId)).ready, false);
    assert.equal((await manager.getInstance(target.userId)).status, "failed");
    assert.equal((await manager.stats()).ready, 0);
    assert.equal(await manager.issueApiCookie(instance.id), null);
    const next = await restartManager(manager, runtime, keys, overrides);
    await assert.rejects(next.ensureInstance(target), /试点配置/);
    assert.equal(await next.refreshSession(instance.id), null);
    assert.equal((await next.refreshLiveInstances()).deferred, 1);
    assert.equal(runtime.activeContainers()[0].id, live.id);
    await next.stopInstance(target.userId);
    await next.ensureInstance(target);
    assert.notEqual(runtime.activeContainers()[0].id, live.id);
  });

  test("pilot protection: a conflicting container reference never removes either tenant", async () => {
    const target = await makeUser("pilotCheck01");
    const other = await makeUser("otherCheck02");
    const overrides = pilotPin(target);
    const { manager, runtime, keys } = await makeManager(overrides, { expertImage: true });
    const { instance } = await manager.ensureInstance(target);
    await manager.ensureInstance(other);
    const [original, foreign] = runtime.activeContainers();
    await pool.query("UPDATE instances SET container_id=$1 WHERE id=$2", [foreign.id, instance.id]);
    const next = await restartManager(manager, runtime, keys, overrides);
    assert.equal((await next.getInstance(target.userId)).status, "failed");
    await assert.rejects(next.stopInstance(target.userId), /归属/);
    await assert.rejects(next.destroyInstance(target.userId), /归属/);
    assert.ok((await runtime.inspect(foreign.id))?.running);
    assert.ok((await runtime.inspect(original.id))?.running);
    assert.ok((await next.ensureInstance(other)).instance.ready);
  });

  test("pilot protection: a conflicting instance label cannot orphan a referenced container", async () => {
    const target = await makeUser("pilotCheck01");
    const overrides = pilotPin(target);
    const { manager, runtime, keys } = await makeManager(overrides, { expertImage: true });
    await manager.ensureInstance(target);
    const [live] = runtime.activeContainers();
    live.spec.instanceId = "inst_0000000000000000";
    const next = await restartManager(manager, runtime, keys, overrides);
    assert.equal((await next.getInstance(target.userId)).status, "failed");
    assert.ok((await runtime.inspect(live.id))?.running);
    await assert.rejects(next.stopInstance(target.userId), /归属/);
  });

  for (const fault of ["stop", "remove"]) test(`pilot protection: failed ${fault} preserves pause and allows explicit retry`, async t => {
    const target = await makeUser("pilotCheck01");
    const overrides = pilotPin(target);
    const { manager, runtime, keys } = await makeManager(overrides, { expertImage: true });
    await manager.ensureInstance(target);
    const [live] = runtime.activeContainers();
    live.spec.labels["yx.study-pilot-bindings"] = "changed";
    const next = await restartManager(manager, runtime, keys, overrides);
    const unavailable = async () => { throw new Error("offline"); };
    if (fault === "stop") t.mock.method(runtime, "stop", unavailable);
    t.mock.method(runtime, "remove", unavailable);
    await assert.rejects(next.stopInstance(target.userId));
    assert.equal((await next.getInstance(target.userId)).status, "failed");
    assert.equal((await runtime.inspect(live.id)).running, fault === "stop");
    t.mock.restoreAll();
    const restarted = await restartManager(next, runtime, keys, overrides);
    await assert.rejects(restarted.recoverInstance(target), /试点配置/);
    await assert.rejects(restarted.ensureInstance(target), /试点配置/);
    assert.ok(await runtime.inspect(live.id));
    assert.equal((await restarted.stopInstance(target.userId)).status, "stopped");
    assert.equal(await runtime.inspect(live.id), null);
  });

  test("pilot protection: stopping is visible before shutdown and a failed removal can be retried", async t => {
    const target = await makeUser("pilotCheck01");
    const { manager, runtime } = await makeManager(pilotPin(target), { expertImage: true });
    const { instance } = await manager.ensureInstance(target);
    const stop = runtime.stop.bind(runtime);
    t.mock.method(runtime, "stop", async (...args) => {
      assert.equal((await manager.getInstance(target.userId)).status, "stopping");
      assert.equal(manager.getRuntimeSession(instance.id), null);
      assert.equal(await manager.issueApiCookie(instance.id), null);
      await stop(...args);
    });
    t.mock.method(runtime, "remove", async () => { throw new Error("remove unavailable"); });
    await assert.rejects(manager.stopInstance(target.userId), /remove unavailable/);
    const instanceRow = async () => (await pool.query(
      "SELECT container_id FROM instances WHERE id=$1", [instance.id],
    )).rows[0];
    assert.ok((await instanceRow()).container_id);
    assert.equal((await manager.getInstance(target.userId)).ready, false);
    t.mock.restoreAll();
    assert.equal((await manager.stopInstance(target.userId)).status, "stopped");
    assert.equal((await instanceRow()).container_id, null);
  });

  test("pilot protection: a failed replacement cannot revive the removed container reference", async t => {
    const target = await makeUser("pilotCheck01");
    const { manager, runtime } = await makeManager(
      { ...pilotPin(target), YX_INSTANCE_START_TIMEOUT_MS: "1000" }, { expertImage: true, healthy: false },
    );
    await assert.rejects(manager.ensureInstance(target), /启动没有完成/);
    const [previous] = runtime.activeContainers();
    runtime.healthy = true;
    const create = t.mock.method(runtime, "create", async () => { throw new Error("temporary create outage"); });
    await assert.rejects(manager.ensureInstance(target), /启动没有完成/);
    assert.equal(create.mock.callCount(), 1);
    assert.equal(await runtime.inspect(previous.id), null);
    const { rows } = await pool.query(
      "SELECT status, container_id, container_ip, host_port FROM instances WHERE user_id=$1", [target.userId],
    );
    assert.deepEqual(rows, [{ status: "failed", container_id: null, container_ip: null, host_port: null }]);
    create.mock.restore();
    assert.equal((await manager.ensureInstance(target)).instance.status, "ready");
  });

  test("pilot protection: a failed health check cannot authorize automatic replacement after withdrawal", async () => {
    const target = await makeUser("pilotCheck01");
    const overrides = { ...pilotPin(target), YX_INSTANCE_START_TIMEOUT_MS: "1000" };
    const { manager, keys, runtime } = await makeManager(overrides, { expertImage: true, healthy: false });
    await assert.rejects(manager.ensureInstance(target), /启动没有完成/);
    const [live] = runtime.activeContainers();
    assert.ok(live.running);
    runtime.healthy = true;
    const next = await restartManager(manager, runtime, keys, {});
    await assert.rejects(next.ensureInstance(target), /试点配置/);
    assert.ok((await runtime.inspect(live.id))?.running);
    const restored = await restartManager(next, runtime, keys, overrides);
    await assert.rejects(restored.ensureInstance(target), /试点配置/);
    assert.equal((await restored.stopInstance(target.userId)).status, "stopped");
    assert.equal(await runtime.inspect(live.id), null);
  });

  test("pilot protection: pool cleanup cannot remove a tenant through a stale reference", async () => {
    const target = await makeUser("pilotCheck01");
    const { manager, runtime } = await makeManager(
      { ...pilotPin(target), YX_PREWARM_SIZE: "1" }, { expertImage: true },
    );
    await manager.ensureInstance(target);
    await manager.prewarmNow();
    const [live] = runtime.createsForTenant(target.tenantId);
    const warm = runtime.activeContainers().find(c => !c.spec.tenantId);
    await pool.query("UPDATE instances SET container_id=$1 WHERE id=$2", [live.id, warm.spec.instanceId]);
    await assert.rejects(manager.destroyPrewarmInstance(warm.spec.instanceId), /归属/);
    assert.ok((await runtime.inspect(live.id))?.running);
    assert.ok((await runtime.inspect(warm.id))?.running);
  });

  test("pilot protection: full-pool eviction cannot remove a different tenant", async () => {
    const target = await makeUser("pilotCheck01");
    const other = await makeUser("otherCheck02");
    const { manager, runtime } = await makeManager({
      ...pilotPin(target), YX_MAX_INSTANCES: "2", YX_PREWARM_SIZE: "1", YX_INSTANCE_QUEUE_WAIT_SECONDS: "1",
    }, { expertImage: true });
    const { instance } = await manager.ensureInstance(other);
    await manager.prewarmNow();
    const live = runtime.activeContainers().find(c => c.spec.instanceId === instance.id);
    const warm = runtime.activeContainers().find(c => c.id !== live.id);
    await pool.query("UPDATE instances SET container_id=$1 WHERE id=$2", [live.id, warm.spec.instanceId]);
    await assert.rejects(manager.ensureInstance(target), /资源紧张/);
    assert.ok((await runtime.inspect(live.id))?.running);
    assert.ok((await runtime.inspect(warm.id))?.running);
  });

  test("pilot protection: adopted ordinary container can be explicitly stopped after pinning", async () => {
    const target = await makeUser("pilotCheck01");
    const { manager, runtime, keys } = await makeManager({ YX_PREWARM_SIZE: "1", YX_MAX_INSTANCES: "1" });
    await manager.prewarmNow();
    const [warm] = runtime.activeContainers();
    const { instance } = await manager.ensureInstance(target);
    assert.equal(instance.id, warm.spec.instanceId);
    const next = await restartManager(manager, runtime, keys, pilotPin(target));
    await assert.rejects(next.ensureInstance(target), /试点配置/);
    assert.equal((await next.stopInstance(target.userId)).status, "stopped");
    assert.equal(await runtime.inspect(warm.id), null);
  });

  test("pilot rejects an ordinary image even with a healthy login page", async () => {
    const target = await makeUser("badPilot0001");
    const overrides = { ...pilotPin(target), YX_MAX_INSTANCES: "1" };
    const { manager, keys, runtime } = await makeManager(overrides);
    await assert.rejects(manager.ensureInstance(target), /工作台启动没有完成/);
    const [created] = runtime.createsForTenant(target.tenantId);
    assert.equal((await runtime.inspect(created.id)).running, false);
    assert.equal(created.spec.env.YX_TENANT_TOKEN, undefined);
    const next = await restartManager(manager, runtime, keys, overrides);
    await assert.rejects(next.ensureInstance(target), /试点配置/);
    assert.ok(await runtime.inspect(created.id));
    assert.equal(runtime.createsForTenant(target.tenantId).length, 1);
    const waiting = await makeUser("pilotWaiting");
    const queued = next.ensureInstance(waiting);
    for (let i = 0; i < 50 && !(await next.stats()).queueDepth; i++) await sleep(10);
    assert.equal((await next.stats()).queueDepth, 1);
    await next.stopInstance(target.userId);
    assert.equal((await queued).instance.ready, true);
    assert.equal(await runtime.inspect(created.id), null);
    assert.equal((await next.getInstance(target.userId)).status, "stopped");
  });

  test("canary uses isolated project service and disjoint credentials, rollback restores the original route", async () => {
    const target = await makeUser("canaryTest01");
    const other = await makeUser("canaryTest02");
    const base = "http://study-pilot:8896";
    const secret = "x".repeat(48);
    const overrides = { ...pin(target), YX_STUDIO_BACKGROUND: "on", YX_PLATFORM_CONFIG_TOKEN: "p".repeat(48),
      YX_INSTANCE_CANARY_STUDY_API_BASE: base, YX_INSTANCE_CANARY_TENANT_SECRET: secret,
      YX_INSTANCE_CANARY_BROWSER_PROOF_KEY: "e".repeat(64) };
    const { manager, runtime, keys, config } = await makeManager(overrides, { expertImage: true });
    await manager.ensureInstance(target);
    await manager.ensureInstance(other);
    const [test] = runtime.createsForTenant(target.tenantId);
    const [normal] = runtime.createsForTenant(other.tenantId);
    const scoped = { ...config.instances, tenantTokenSecret: secret };
    assert.equal(test.spec.env.YX_STUDY_API_BASE, base);
    assert.ok(!JSON.stringify(test.spec.env).includes(overrides.YX_INSTANCE_CANARY_BROWSER_PROOF_KEY));
    assert.equal(test.spec.env.YX_STUDIO_BACKGROUND, "off");
    assert.equal(test.spec.env.YX_TENANT_TOKEN, undefined);
    assert.equal(normal.spec.env.YX_EXPERT_PILOT_TOKEN, undefined);
    assert.equal(test.spec.env.YX_GATEWAY_VIRTUAL_KEY, "");
    assert.notEqual(test.spec.env.DSH_IMAGE_GEN_OPENAI_COMPAT_KEY, test.spec.env.MINIMAX_CN_API_KEY);
    assert.equal(test.spec.env.YX_IMAGE_GATEWAY_BASE_URL, "http://127.0.0.1:1");
    assert.equal(normal.spec.env.DSH_IMAGE_GEN_OPENAI_COMPAT_KEY, normal.spec.env.MINIMAX_CN_API_KEY);
    assert.equal(normal.spec.env.YX_STUDIO_BACKGROUND, "on");
    assert.equal(normal.spec.env.YX_STUDY_API_BASE, config.instances.studyApiBase);
    assert.equal(verifyTenantToken(test.spec.env.YX_EXPERT_PILOT_TOKEN, scoped).sub, target.tenantId);
    assert.equal(verifyTenantToken(normal.spec.env.YX_TENANT_TOKEN, scoped), null);
    assert.equal(verifyTenantToken(test.spec.env.YX_EXPERT_PILOT_TOKEN, config.instances), null);
    assert.ok(!JSON.stringify(test.spec.env).includes(secret));
    const inspect = runtime.inspect.bind(runtime);
    runtime.inspect = async id => {
      const info = await inspect(id);
      if (info && id === test.id) {
        info.imageId = test.spec.image;
        Object.assign(info.labels,test.spec.labels,{"yx.tenant-token-file":"1"});
      }
      return info;
    };
    const writes = [];
    runtime.replaceTenantToken = async (id,value,scope) => writes.push({id,value,scope});
    const expiry = verifyTenantToken(test.spec.env.YX_EXPERT_PILOT_TOKEN, scoped).exp;
    await manager.renewTenantTokens(expiry * 1000);
    assert.equal(writes[0].id,test.id);
    assert.equal(writes[0].scope, "pilot");
    assert.equal(verifyTenantToken(writes[0].value, scoped,expiry).sub,target.tenantId);
    assert.equal(verifyTenantToken(writes[0].value,config.instances,expiry),null);
    await manager.stopInstance(target.userId);
    const restored = await restartManager(manager, runtime, keys, pin(target, "b"));
    await restored.ensureInstance(target);
    const last = runtime.createsForTenant(target.tenantId).at(-1);
    assert.equal(last.spec.env.YX_STUDY_API_BASE, config.instances.studyApiBase);
    assert.equal(last.spec.volumeName, test.spec.volumeName);
    assert.equal(runtime.createsForTenant(other.tenantId).length, 1);
    for (const invalid of [{YX_INSTANCE_CANARY_TENANT_SECRET: TENANT_SECRET}, {YX_INSTANCE_CANARY_USER_ID: ""},
      {YX_INSTANCE_CANARY_STUDY_API_BASE: ""}, {YX_INSTANCE_CANARY_STUDY_API_BASE: "http://study-backend:8896"}]) {
      assert.throws(() => makeConfig({...overrides, ...invalid}), /YX_INSTANCE_CANARY_/);
    }
  });

  test("a canary never claims a mismatched prewarm instance even at capacity", async () => {
    const target = await makeUser("canaryWarm01");
    const { manager, runtime, config } = await makeManager({
      ...pin(target), YX_MAX_INSTANCES: "1", YX_PREWARM_SIZE: "1",
    });
    await manager.prewarmNow();
    const [warm] = runtime.activeContainers();
    assert.equal(warm.spec.image, config.instances.image);
    assert.equal(warm.spec.tenantId, null);
    await manager.ensureInstance(target);
    const [live] = runtime.activeContainers();
    assert.notEqual(live.id, warm.id);
    assert.notEqual(live.spec.volumeName, warm.spec.volumeName);
    assert.equal(live.spec.image, pin(target).YX_INSTANCE_CANARY_IMAGE_ID);
  });

  test("enabling or clearing a canary does not restart a ready instance and preserves its volume", async () => {
    const target = await makeUser("canaryLive01");
    const { manager, runtime, keys, config } = await makeManager();
    const original = await manager.ensureInstance(target);
    const enabled = await restartManager(manager, runtime, keys, pin(target));
    assert.equal((await enabled.ensureInstance(target)).created, false);
    assert.equal(runtime.createsForTenant(target.tenantId).length, 1);
    await enabled.stopInstance(target.userId);
    assert.equal((await enabled.ensureInstance(target)).instance.id, original.instance.id);

    const cleared = await restartManager(enabled, runtime, keys, {});
    assert.equal((await cleared.ensureInstance(target)).created, false);
    await cleared.stopInstance(target.userId);
    assert.equal((await cleared.ensureInstance(target)).instance.id, original.instance.id);
    const specs = runtime.createsForTenant(target.tenantId).map(entry => entry.spec);
    assert.deepEqual(specs.map(spec => spec.image), [
      config.instances.image, pin(target).YX_INSTANCE_CANARY_IMAGE_ID, config.instances.image,
    ]);
    assert.equal(new Set(specs.map(spec => spec.volumeName)).size, 1);
    assert.equal(runtime.removedVolumes.length, 0);
  });

  test("missing canary fails closed; pinned rollback reuses the failed row's slot even at capacity", async () => {
    const target = await makeUser("canaryFail01");
    const cap = { YX_MAX_INSTANCES: "1", YX_INSTANCE_QUEUE_WAIT_SECONDS: "1" };
    const { manager, runtime, keys } = await makeManager({ ...cap, ...pin(target) });
    runtime.failNextCreate = "missing local image";
    await assert.rejects(manager.ensureInstance(target), { code: "service_unavailable" });
    const failed = await manager.getInstance(target.userId);
    assert.equal(failed.status, "failed");
    assert.equal(runtime.activeContainers().length, 0);
    const previousImage = pin(target, "b");
    const rollback = await restartManager(manager, runtime, keys, { ...cap, ...previousImage });
    const ready = await rollback.ensureInstance(target);
    assert.equal(ready.instance.id, failed.id);
    assert.equal(runtime.activeContainers()[0].spec.image, previousImage.YX_INSTANCE_CANARY_IMAGE_ID);
  });

  test("concurrent ensure calls for one user create exactly one container", async () => {
    const { manager, runtime } = await makeManager();
    const user = await makeUser("concurrent");

    const [a, b] = await Promise.all([manager.ensureInstance(user), manager.ensureInstance(user)]);
    assert.equal(a.instance.id, b.instance.id);
    assert.equal(runtime.createsForTenant(user.tenantId).length, 1);
  });

  test("idle sweep stops the container but keeps the data volume, and restart reuses it", async () => {
    const { manager, runtime } = await makeManager({ YX_IDLE_STOP_SECONDS: "60" });
    const user = await makeUser("idle");

    const first = await manager.ensureInstance(user);
    const volume = `yx-tenant-${user.tenantId}-data`;
    assert.ok(runtime.volumes.has(volume));

    const stoppedCount = await manager.sweepIdle(Date.now() + 61_000);
    assert.equal(stoppedCount, 1);

    const stopped = await manager.getInstance(user.userId);
    assert.equal(stopped.status, "stopped");
    const { rows: [stored] } = await pool.query(
      "SELECT container_id, container_ip, host_port, volume_name FROM instances WHERE id=$1", [first.instance.id],
    );
    assert.deepEqual(stored, { container_id: null, container_ip: null, host_port: null, volume_name: volume });
    assert.equal(runtime.activeContainers().length, 0);
    assert.ok(runtime.volumes.has(volume), "闲置停机不得删除用户数据卷");
    assert.equal(manager.getRuntimeSession(first.instance.id), null);

    const restarted = await manager.ensureInstance(user);
    assert.equal(restarted.created, true);
    assert.equal(restarted.instance.id, first.instance.id, "复用同一实例行");
    assert.equal(restarted.instance.host, first.instance.host, "子域名保持稳定");
    assert.equal(restarted.instance.status, "ready");
    assert.equal(runtime.createsForTenant(user.tenantId).length, 2);
    const secondSpec = runtime.createsForTenant(user.tenantId)[1].spec;
    assert.equal(secondSpec.volumeName, volume);
  });

  test("global cap queues the next user until a slot frees", async () => {
    const { manager, runtime } = await makeManager({ YX_MAX_INSTANCES: "1" });
    const alice = await makeUser("cap_alice");
    const bob = await makeUser("cap_bob");

    await manager.ensureInstance(alice);
    let bobSettled = false;
    const bobPromise = manager.ensureInstance(bob).then((value) => {
      bobSettled = true;
      return value;
    });

    await sleep(200);
    assert.equal(bobSettled, false, "上限为 1 时第二个用户必须排队");
    assert.equal(runtime.activeContainers().length, 1);

    await manager.stopInstance(alice.userId, "test_free_slot");
    const bobOutcome = await bobPromise;
    assert.equal(bobOutcome.instance.status, "ready");
    assert.equal(bobOutcome.instance.id.startsWith("inst_"), true);
    assert.equal(runtime.activeContainers().length, 1, "同一时刻不超过全局上限");
    const stats = await manager.stats();
    assert.equal(stats.maxInstances, 1);
  });

  test("queue wait timeout is reported honestly as service_unavailable", async () => {
    const { manager } = await makeManager({
      YX_MAX_INSTANCES: "1",
      YX_INSTANCE_QUEUE_WAIT_SECONDS: "1",
    });
    const alice = await makeUser("timeout_alice");
    const bob = await makeUser("timeout_bob");

    await manager.ensureInstance(alice);
    await assert.rejects(manager.ensureInstance(bob), (error) => {
      assert.equal(error.code, "service_unavailable");
      return true;
    });
  });

  // 预热测试共用数据库：其他用例的预热行会干扰「认领最旧一行」的确定性，
  // 每个预热用例开始前先排空。实例行是测试夹具，容器属于各用例自己的假运行时。
  async function drainPrewarm() {
    await pool.query("UPDATE instances SET status = 'destroyed' WHERE status = 'prewarmed'");
  }

  test("a held legacy pool cannot be claimed and does not prevent safe pool replenishment", async () => {
    const { manager, runtime, keys } = await makeManager({ YX_PREWARM_SIZE: "1" });
    await manager.prewarmNow();
    const legacy = runtime.activeContainers()[0];
    const next = await restartManager(manager, runtime, keys, {
      YX_PREWARM_SIZE: "1", YX_PREWARM_HOLD_IDS: legacy.spec.instanceId,
    });
    await next.prewarmNow();
    const fresh = runtime.activeContainers().find(c => c.id !== legacy.id);
    assert.ok(fresh);
    const { instance } = await next.ensureInstance(await makeUser("safePool"));
    assert.equal(instance.id, fresh.spec.instanceId);
    assert.ok(runtime.activeContainers().includes(legacy));
    await next.prewarmNow();
  });

  test("a held legacy pool occupies capacity without eviction, even with prewarming disabled", async () => {
    const { manager, runtime, keys } = await makeManager({ YX_PREWARM_SIZE: "1" });
    await manager.prewarmNow();
    const legacy = runtime.activeContainers()[0];
    const next = await restartManager(manager, runtime, keys, {
      YX_PREWARM_SIZE: "0", YX_PREWARM_HOLD_IDS: legacy.spec.instanceId,
      YX_MAX_INSTANCES: "1", YX_INSTANCE_QUEUE_WAIT_SECONDS: "1",
    });
    await assert.rejects(next.ensureInstance(await makeUser("atCapacity")), /资源紧张/);
    assert.deepEqual(runtime.activeContainers(), [legacy]);
  });

  test("administrator cannot reclaim a held legacy pool through the scheduler", async () => {
    const { manager, runtime, keys } = await makeManager({ YX_PREWARM_SIZE: "1" });
    await manager.prewarmNow();
    const legacy = runtime.activeContainers()[0];
    const next = await restartManager(manager, runtime, keys, { YX_PREWARM_HOLD_IDS: legacy.spec.instanceId });
    await assert.rejects(next.destroyPrewarmInstance(legacy.spec.instanceId), /隔离/);
    assert.deepEqual(runtime.activeContainers(), [legacy]);
  });

  test("prewarm pool fills to 2 and a brand-new user adopts one in place", async () => {
    await drainPrewarm();
    const { manager, runtime, config } = await makeManager({
      YX_MAX_INSTANCES: "2",
      YX_PREWARM_SIZE: "2",
    });
    const user = await makeUser("prewarm");

    const created = await manager.prewarmNow();
    assert.ok(created >= 0);
    const prewarmedRows = await pool.query(
      "SELECT * FROM instances WHERE status = 'prewarmed'",
    );
    assert.equal(prewarmedRows.rowCount, 2);
    assert.equal(runtime.activeContainers().length, 2);
    // 预热实例创建时就有实例作用域的真实密钥，env 里不是占位符。
    const warmSpec = runtime.activeContainers()[0].spec;
    assert.match(warmSpec.env.YX_GATEWAY_VIRTUAL_KEY, /^sk-yx-mock-/);
    assert.equal(warmSpec.tenantId, null);

    const outcome = await manager.ensureInstance(user);
    assert.equal(outcome.instance.status, "ready");
    // 原地认领：实例行和容器就是预热的那一个，没有新建容器。
    const warmRowIds = prewarmedRows.rows.map((row) => row.id);
    assert.ok(warmRowIds.includes(outcome.instance.id), "首次用户应原地认领预热实例");
    assert.equal(runtime.createsForTenant(user.tenantId).length, 0, "认领不重建容器");
    const row = await pool.query("SELECT * FROM instances WHERE id = $1", [outcome.instance.id]);
    assert.equal(row.rows[0].user_id, user.userId);
    assert.equal(row.rows[0].tenant_id, user.tenantId);
    assert.equal(row.rows[0].volume_name, `yx-prewarm-${outcome.instance.id}-data`, "预热卷直接成为该用户的卷");
    // 租户凭据经 docker exec 注入（不是容器 env），JWT 属于真实租户。
    const container = runtime.activeContainers().find((c) => c.spec.instanceId === outcome.instance.id);
    assert.ok(container.tenantTokens?.length >= 1, "认领时必须注入租户凭据");
    const claims = verifyTenantToken(container.tenantTokens.at(-1), config.instances);
    assert.equal(claims?.sub, user.tenantId);
    assert.equal(claims?.inst, outcome.instance.id);
    // 用量归属从 prewarm 占位主体改记到真实用户。
    const attribution = await pool.query(
      "SELECT user_id FROM user_key_hashes WHERE key_id = $1", [row.rows[0].gateway_key_id],
    );
    assert.equal(attribution.rows[0]?.user_id, user.userId);

    const afterRows = await pool.query(
      "SELECT status, count(*)::int AS count FROM instances GROUP BY status",
    );
    const counts = Object.fromEntries(afterRows.rows.map((row) => [row.status, row.count]));
    assert.equal(counts.ready, 1);
    assert.equal(counts.destroyed ?? 0, 0, "认领不销毁任何实例");
  });

  test("a second account cannot claim an occupied pool slot or replace the first credential", async () => {
    const { manager, runtime, config } = await makeManager({
      YX_PREWARM_SIZE: "1", YX_MAX_INSTANCES: "1", YX_INSTANCE_QUEUE_WAIT_SECONDS: "1",
    });
    await manager.prewarmNow();
    const first = await makeUser("firstClaim");
    const other = await makeUser("secondClaim");
    const { instance } = await manager.ensureInstance(first);
    const [warm] = runtime.activeContainers();
    const before = warm.tenantTokens.at(-1);
    await assert.rejects(manager.ensureInstance(other), { code: "service_unavailable" });
    assert.equal((await manager.getInstance(first.userId)).id, instance.id);
    assert.equal(await manager.getInstance(other.userId), null);
    assert.ok(warm.tenantTokens.at(-1) === before);
    assert.equal(verifyTenantToken(before, config.instances).sub, first.tenantId);
  });

  test("a returning user never adopts prewarm again: boot reuses their adopted row and volume", async () => {
    await drainPrewarm();
    const { manager, runtime } = await makeManager({
      YX_MAX_INSTANCES: "3",
      YX_PREWARM_SIZE: "1",
    });
    const user = await makeUser("returning");
    await manager.prewarmNow();
    const prewarmRow = await pool.query("SELECT id FROM instances WHERE status='prewarmed' ORDER BY created_at ASC LIMIT 1");
    // 首次使用：认领预热实例（本测试只有这一个候选）。
    const first = await manager.ensureInstance(user);
    assert.equal(first.instance.id, prewarmRow.rows[0].id, "首次使用应认领池中实例");
    assert.equal(runtime.createsForTenant(user.tenantId).length, 0, "认领不经过常规创建");
    await manager.stopInstance(user.userId);
    await manager.prewarmNow();

    const again = await manager.ensureInstance(user);
    assert.equal(again.instance.id, first.instance.id, "回访用户重启自己的行，不再认领");
    const spec = runtime.createsForTenant(user.tenantId).at(-1).spec;
    assert.equal(spec.volumeName, `yx-prewarm-${first.instance.id}-data`, "数据卷沿用认领时继承的预热卷");
    assert.equal(spec.tenantId, user.tenantId, "重建容器带真实租户标签，续期的 label 核对恢复严格匹配");
  });

  test("adoption failure destroys the prewarm instance and falls back to cold boot", async () => {
    await drainPrewarm();
    const { manager, runtime } = await makeManager({
      YX_MAX_INSTANCES: "2",
      YX_PREWARM_SIZE: "1",
    });
    const user = await makeUser("adoptfail");
    await manager.prewarmNow();
    const prewarmRow = await pool.query("SELECT id FROM instances WHERE status='prewarmed' ORDER BY created_at ASC LIMIT 1");
    const [warm] = runtime.activeContainers();
    assert.equal(warm.spec.instanceId, prewarmRow.rows[0].id);
    // 注入凭据失败：认领中途失败必须整体销毁（凭据可能已部分注入，不能放回池中）。
    runtime.replaceTenantToken = async () => { throw new Error("exec broken"); };

    const outcome = await manager.ensureInstance(user);
    assert.equal(outcome.instance.status, "ready");
    assert.notEqual(outcome.instance.id, prewarmRow.rows[0].id, "回落到常规冷启动");
    assert.equal(runtime.createsForTenant(user.tenantId).length, 1);
    assert.equal(runtime.mustGet(warm.id).removed, true, "认领失败的预热实例被销毁");
    const destroyed = await pool.query("SELECT status FROM instances WHERE id = $1", [prewarmRow.rows[0].id]);
    assert.equal(destroyed.rows[0]?.status, "destroyed");
  });

  test("eviction only fires when adoption is impossible: capacity pressure frees a slot", async () => {
    await drainPrewarm();
    // 上限 2、预热 2：金丝雀用户（固定镜像与预热不一致）不能认领，只能驱逐一个预热实例腾槽位。
    const target = await makeUser("evictCanary0");
    const { manager, runtime, config } = await makeManager({
      ...pin(target), YX_MAX_INSTANCES: "2", YX_PREWARM_SIZE: "2",
    });
    await manager.prewarmNow();
    assert.equal(runtime.activeContainers().length, 2);
    const before = (await pool.query("SELECT count(*)::int AS c FROM instances WHERE status='destroyed'")).rows[0].c;
    await manager.ensureInstance(target);
    const after = (await pool.query("SELECT count(*)::int AS c FROM instances WHERE status='destroyed'")).rows[0].c;
    assert.equal(after - before, 1, "不可认领时驱逐一个预热实例");
    assert.ok(runtime.activeContainers().length <= 2, "全局上限始终成立");
    void config;
  });

  test("health check failure marks the instance failed and returns 503", async () => {
    const { manager, runtime } = await makeManager(
      { YX_INSTANCE_START_TIMEOUT_MS: "1000", YX_INSTANCE_HEALTH_POLL_MS: "50" },
      { healthy: false },
    );
    const user = await makeUser("unhealthy");

    await assert.rejects(manager.ensureInstance(user), (error) => {
      assert.equal(error.code, "service_unavailable");
      return true;
    });

    const row = await pool.query(
      "SELECT status, error FROM instances WHERE user_id = $1",
      [user.userId],
    );
    assert.equal(row.rows[0].status, "failed");
    assert.match(row.rows[0].error, /exchange_failed|page_failed/);
    assert.equal(runtime.activeContainers().length, 1, "失败容器保留以便排障，但计入上限");
  });

  test("destroy removes the volume, revokes the virtual key and keeps audit history", async () => {
    const { manager, runtime, keys } = await makeManager();
    const user = await makeUser("destroy");

    const outcome = await manager.ensureInstance(user);
    const row = await pool.query("SELECT gateway_key_id FROM instances WHERE id = $1", [
      outcome.instance.id,
    ]);
    const keyId = row.rows[0].gateway_key_id;

    const destroyed = await manager.destroyInstance(user.userId);
    assert.equal(destroyed, true);
    assert.equal(runtime.activeContainers().length, 0);
    assert.ok(runtime.removedVolumes.includes(`yx-tenant-${user.tenantId}-data`));
    assert.equal(keys.isRevoked(keyId), true);

    const after = await pool.query("SELECT status FROM instances WHERE id = $1", [
      outcome.instance.id,
    ]);
    assert.equal(after.rows[0].status, "destroyed");
    const audit = await pool.query(
      "SELECT action FROM audit_log WHERE target_id = $1 ORDER BY id",
      [outcome.instance.id],
    );
    assert.deepEqual(
      audit.rows.map((entry) => entry.action),
      ["instance.started", "instance.stopped", "instance.destroyed"],
    );
  });

  test("a restarted manager reconnects running instances (reconcile)", async () => {
    const config = makeConfig();
    const runtime = new FakeRuntime();
    const keys = new MockVirtualKeyIssuer();
    const first = new InstanceManager({
      config,
      pool,
      runtime,
      keys,
      autoReaper: false,
      logger: () => undefined,
    });
    await first.start();
    const user = await makeUser("reconcile");
    const outcome = await first.ensureInstance(user);
    await first.shutdown();

    const second = new InstanceManager({
      config,
      pool,
      runtime,
      keys,
      autoReaper: false,
      logger: () => undefined,
    });
    await second.start();
    cleanups.push(async () => {
      await second.shutdown();
      await runtime.shutdown();
    });

    const view = await second.getInstance(user.userId);
    assert.equal(view.status, "ready");
    assert.ok(second.getRuntimeSession(outcome.instance.id)?.pageCookie,);
    const reused = await second.ensureInstance(user);
    assert.equal(reused.created, false);
    assert.equal(runtime.createsForTenant(user.tenantId).length, 1);
  });

  // ── 对账归属过滤（2026-12-21，PR #33 返修 P0）──────────────────────────
  // 场景：同一 Docker daemon 上跑多个 compose 项目（yx-cloud + yx-staging）。
  // 每个 Spawner 启动对账只许清理本 owner 的无主容器；无 owner 标签的容器
  // 是升级前创建的 legacy 容器，按默认 owner（yx-cloud）处理。

  test("reconcile: legacy untagged containers are adopted by default owner, foreign-owner containers never touched", async () => {
    // 用一份共享 runtime 模拟共享 daemon：容器分别扮演
    //   legacy（无 owner 标签，升级前创建）、foreign（yx-staging 的）、own（本 owner 的孤儿）。
    const runtime = new FakeRuntime();
    const user = await makeUser("legacyrow");
    const mk = async (instanceId, tenantId) => {
      const publicHost = `i-${instanceId.slice(0, 10)}.instances.localhost`;
      const created = await runtime.create({
        name: `yx-inst-${instanceId}`,
        image: "yx-harness:test",
        instanceId,
        tenantId,
        volumeName: `yx-tenant-x-${instanceId}`,
        publicHost,
        env: {},
      });
      await runtime.start(created.id);
      return { id: created.id, publicHost };
    };
    // legacy 活实例：无标签 + DB 有主（升级前登记的实例行——label/host/tenant 全对齐）。
    const legacyOwned = await mk("legacyowned0a", user.tenantId);
    const legacyOrphan = await mk("legacyorphan0a", "t_gone");  // 无标签 + DB 查不到（升级前的无主垃圾）
    const foreign = await mk("foreign0000a", "t_foreign");      // yx-staging 的实例
    const ownOrphan = await mk("ownorphan000a", "t_gone2");     // 本 owner 的无主垃圾
    runtime.markOwner(legacyOwned.id, null);
    runtime.markOwner(legacyOrphan.id, null);
    runtime.markOwner(foreign.id, "yx-staging");
    // ownOrphan 保持 runtime owner（yx-cloud）。

    // legacy 活实例进 DB：行在、容器在、状态 ready（升级前的正常实例）。
    await pool.query(
      `INSERT INTO instances (id, user_id, tenant_id, status, container_id, host)
       VALUES ($1, $2, $3, 'ready', $4, $5)`,
      ["legacyowned0a", user.userId, user.tenantId, legacyOwned.id, legacyOwned.publicHost],
    );

    // 默认 owner（yx-cloud）的 Spawner 启动——这就是生产升级后的第一次重启。
    const config = makeConfig();
    const keys = new MockVirtualKeyIssuer();
    const manager = new InstanceManager({
      config, pool, runtime, keys, autoReaper: false, logger: () => undefined,
    });
    await manager.start();
    cleanups.push(async () => { await manager.shutdown(); await runtime.shutdown(); });

    assert.ok(!runtime.mustGet(legacyOwned.id).removed, "legacy 有主容器必须存活（升级不误删）");
    assert.equal((await manager.getInstance(user.userId))?.status, "ready",
      "legacy 有主实例升级后必须能正常重连（行保持 ready）");
    assert.ok(runtime.mustGet(legacyOrphan.id).removed, "legacy 无主容器按默认 owner 正常清理");
    assert.ok(!runtime.mustGet(foreign.id).removed, "yx-staging 的容器绝不被 yx-cloud 的对账删除");
    assert.ok(runtime.mustGet(ownOrphan.id).removed, "本 owner 的无主容器正常清理");

    // 对称方向：staging owner 的 Spawner 永远不得删除无标签 legacy 容器。
    const runtime2 = new FakeRuntime();
    const created2 = await runtime2.create({
      name: "yx-inst-legacystg", image: "yx-harness:test", instanceId: "legacystg00a",
      tenantId: "t_x", volumeName: "yx-tenant-x-legacystg",
      publicHost: "i-legacystg.instances.localhost", env: {},
    });
    await runtime2.start(created2.id);
    runtime2.markOwner(created2.id, null);
    const stgManager = new InstanceManager({
      config: makeConfig({ YX_INSTANCE_OWNER: "yx-staging" }),
      pool, runtime: runtime2, keys: new MockVirtualKeyIssuer(), autoReaper: false, logger: () => undefined,
    });
    await stgManager.start();
    cleanups.push(async () => { await stgManager.shutdown(); await runtime2.shutdown(); });
    assert.ok(!runtime2.mustGet(created2.id).removed,
      "非默认 owner（staging）的对账不得删除无 owner 标签的 legacy 容器");
  });

  test("new containers carry the owner label of their spawner", async () => {
    const { manager, runtime } = await makeManager({ YX_INSTANCE_OWNER: "yx-staging" });
    const user = await makeUser("ownerlabel");
    const outcome = await manager.ensureInstance(user);
    const row = (await pool.query("SELECT container_id FROM instances WHERE id=$1", [outcome.instance.id])).rows[0];
    const info = await runtime.inspect(row.container_id);
    assert.equal(info?.labels["yx.spawner.owner"], "yx-staging", "新实例容器必须带 spawner 的 owner 标签");
  });

  // 用可控时钟跨过真实的 24h 生命周期，不缩短生产 TTL。
  async function renewalFixture(key, ttl = 86400) {
    const config = makeConfig({ YX_TENANT_TOKEN_TTL_SECONDS: String(ttl) });
    const runtime = new FakeRuntime();
    const keys = new MockVirtualKeyIssuer();
    const logs = [], writes = [];
    const inspect = runtime.inspect.bind(runtime);
    runtime.inspect = async id => {
      const info = await inspect(id);
      if (info) info.labels['yx.tenant-token-file'] = '1';
      return info;
    };
    runtime.replaceTenantToken = async (id, value) => { writes.push({ id, value }); };
    const manager = new InstanceManager({ config, pool, runtime, keys, autoReaper: false, logger: l => logs.push(l) });
    await manager.start();
    cleanups.push(async () => { await manager.shutdown(); await runtime.shutdown(); });
    const user = await makeUser(key);
    const { instance } = await manager.ensureInstance(user);
    const container = runtime.activeContainers()[0];
    const original = verifyTenantToken(container.spec.env.YX_TENANT_TOKEN, config.instances);
    assert.ok(original);
    const due = (original.exp - Math.min(3600, Math.floor(ttl / 2))) * 1000;
    return { config, keys, runtime, user, instance, container, manager, original, writes, logs, due };
  }

  test('renews before 24h while connected, survives the old expiry, keeps the instance and does not touch activity', async () => {
    const f = await renewalFixture('liveRenew');
    const state = () => pool.query('SELECT container_id,volume_name,gateway_key_id,last_active_at,status FROM instances WHERE id=$1', [f.instance.id]).then(r => r.rows[0]);
    const originalState = await state();
    f.manager.beginConnection(f.instance.id);
    await f.manager.renewTenantTokens(f.due - 1);
    assert.equal(f.writes.length, 0);
    await Promise.all([f.manager.renewTenantTokens(f.due), f.manager.renewTenantTokens(f.due)]);
    assert.equal(f.writes.length, 1);
    const afterExpiry = f.original.exp + 61;
    assert.equal(verifyTenantToken(f.container.spec.env.YX_TENANT_TOKEN, f.config.instances, afterExpiry), null);
    const renewed = verifyTenantToken(f.writes[0].value, f.config.instances, afterExpiry);
    assert.ok(renewed);
    assert.equal(renewed.sub, f.user.tenantId);
    assert.equal(renewed.inst, f.instance.id);
    assert.equal(renewed.exp - renewed.iat, 86400);
    assert.notEqual(renewed.jti, f.original.jti);
    assert.equal(f.writes[0].id, f.container.id);
    assert.deepEqual(await state(), originalState);
    assert.equal(f.runtime.creates.length, 1);
    assert.equal(f.manager.activeConnectionCount(f.instance.id), 1);
    await f.manager.renewTenantTokens((renewed.exp - 3600) * 1000);
    assert.equal(f.writes.length, 2);
    f.manager.endConnection(f.instance.id);
  });

  test('the background timer renews a connected instance before expiry without any user request', {timeout: 5000}, async t => {
    // Keep HTTP and DB timers real. Fast-forward only the manager clock and renewal interval.
    const start = Math.floor(Date.now() / 1000) * 1000;
    t.mock.timers.enable({ apis: ['Date', 'setInterval'], now: start });
    const f = await renewalFixture('timedRenew', 300);
    f.manager.beginConnection(f.instance.id);
    const written = Promise.withResolvers();
    const write = f.runtime.replaceTenantToken;
    f.runtime.replaceTenantToken = async (id, token) => { await write(id, token); written.resolve(); };
    t.mock.timers.tick(120_000);
    await f.manager.renewTenantTokens(); // Wait for the previous sweep to drain before the next tick.
    assert.equal(f.writes.length, 0);
    t.mock.timers.tick(30_000);
    await written.promise;
    assert.equal(f.writes.length, 1);
    assert.ok(verifyTenantToken(f.writes[0].value, f.config.instances, f.original.exp + 61));
    await f.manager.shutdown();
    t.mock.timers.tick(600_000);
    assert.equal(f.writes.length, 1);
  });

  test('short TTL, retry after a failed write, no credential in logs, no renewal after shutdown', async () => {
    const f = await renewalFixture('retryRenew', 300);
    const write = f.runtime.replaceTenantToken;
    f.runtime.replaceTenantToken = async (_, value) => { throw new Error('must-not-log-' + value); };
    await f.manager.renewTenantTokens(f.due - 1);
    assert.ok(!f.logs.some(l => l.includes('续期')));
    await f.manager.renewTenantTokens(f.due);
    assert.ok(f.logs.some(l => l.includes('续期')));
    assert.ok(!f.logs.some(l => l.includes('must-not-log-')));
    f.runtime.replaceTenantToken = write;
    await f.manager.renewTenantTokens(f.due + 30000);
    assert.equal(f.writes.length, 1);
    await f.manager.shutdown();
    await f.manager.renewTenantTokens(f.due + 600000);
    assert.equal(f.writes.length, 1);
  });

  test('reconcile replaces a potentially expired file, never renews prewarm, stopped or disabled users', async () => {
    const f = await renewalFixture('reconcileRenew');
    await f.manager.shutdown();
    const config = makeConfig({ YX_PREWARM_SIZE: '1' });
    const second = new InstanceManager({ config, pool, runtime: f.runtime, keys: f.keys, autoReaper: false, logger: () => {} });
    await second.start();
    cleanups.push(() => second.shutdown());
    // 首轮续期是后台任务（不再阻塞 start）；renewTenantTokens 复用同一轮，等它落定再断言。
    await second.renewTenantTokens();
    assert.equal(f.writes.length, 1);
    await second.prewarmNow();
    assert.equal(f.runtime.activeContainers().length, 2);
    await pool.query("UPDATE users SET status='disabled' WHERE id=$1", [f.user.userId]);
    await second.renewTenantTokens(f.due + 86400000);
    assert.equal(f.writes.length, 1);
    await second.stopInstance(f.user.userId);
    await second.renewTenantTokens(f.due + 172800000);
    assert.equal(f.writes.length, 1);
  });

  test('续期失败按实例指数退避，成功后清零', async () => {
    const f = await renewalFixture('backoffRenew', 300);
    const write = f.runtime.replaceTenantToken;
    f.runtime.replaceTenantToken = async () => { throw new Error('disk busy'); };
    // 第一次失败：退避一轮（30s）。立刻再触发被跳过；31 秒后允许重试，但仍在失败，退避两轮。
    await f.manager.renewTenantTokens(f.due);
    assert.equal(f.writes.length, 0);
    await f.manager.renewTenantTokens(f.due + 1000);
    assert.equal(f.writes.length, 0, '退避期内不再 exec 容器');
    await f.manager.renewTenantTokens(f.due + 31_000);
    await f.manager.renewTenantTokens(f.due + 32_000);
    assert.equal(f.writes.length, 0, '第二次失败后退避两轮（60s）');
    // 恢复写入：61 秒后重试成功；成功后退避清零，下一轮立即可以再续。
    f.runtime.replaceTenantToken = write;
    await f.manager.renewTenantTokens(f.due + 93_000);
    assert.equal(f.writes.length, 1);
  });

  test('an adopted prewarm-origin container keeps renewing despite its prewarm label', async () => {
    await drainPrewarm();
    const config = makeConfig({ YX_TENANT_TOKEN_TTL_SECONDS: '300', YX_PREWARM_SIZE: '1' });
    const runtime = new FakeRuntime();
    const keys = new MockVirtualKeyIssuer();
    const writes = [];
    const inspect = runtime.inspect.bind(runtime);
    runtime.inspect = async id => {
      const info = await inspect(id);
      if (info) info.labels['yx.tenant-token-file'] = '1';
      return info;
    };
    runtime.replaceTenantToken = async (id, value) => { writes.push({ id, value }); };
    const manager = new InstanceManager({ config, pool, runtime, keys, autoReaper: false, logger: () => {} });
    await manager.start();
    cleanups.push(async () => { await manager.shutdown(); await runtime.shutdown(); });
    const user = await makeUser('adoptRenew0');
    await manager.prewarmNow();
    const outcome = await manager.ensureInstance(user);
    const container = runtime.activeContainers().find((c) => c.spec.instanceId === outcome.instance.id);
    assert.ok(container, '认领的预热容器在运行');
    // 预热出身的容器 label 仍是 yx.prewarm=true 且没有 yx.tenant-id：续期必须按
    // yx.instance-id + 数据库归属核对放行，不能因为 label 拒绝续期。
    const adoptWrite = writes.find((w) => w.id === container.id);
    assert.ok(adoptWrite, '认领时已注入首个凭据');
    const claims = verifyTenantToken(adoptWrite.value, config.instances);
    const due = (claims.exp - 150) * 1000;
    await manager.renewTenantTokens(due);
    assert.equal(writes.filter((w) => w.id === container.id).length, 2, '预热出身实例到期前正常续期');
  });

  test('rejects stale ownership and old images, never uses an old container after stop/ensure', async () => {
    const f = await renewalFixture('guardRenew');
    const inspect = f.runtime.inspect;
    for (const key of ['yx.tenant-id','yx.instance-id','yx.spawner.managed','yx.tenant-token-file']) {
      f.runtime.inspect = async id => {const info = await inspect(id); delete info.labels[key];return info;};
      await f.manager.renewTenantTokens(f.due);
    }
    assert.equal(f.writes.length, 0);
    f.runtime.inspect = inspect;
    const results = await Promise.all([f.manager.stopInstance(f.user.userId), f.manager.renewTenantTokens(f.due)]);
    assert.equal(results[0].status,'stopped');
    assert.equal(f.writes.length, 0);
    await f.manager.ensureInstance(f.user);
    await f.manager.renewTenantTokens(f.due + 86400000);
    assert.equal(f.writes.length, 1);
    assert.notEqual(f.writes[0].id, f.container.id);
  });

  const DOCKER_TESTS = process.env.YX_SPAWNER_DOCKER_TESTS === "1";
  (DOCKER_TESTS ? test : test.skip)(
    "real Docker: M1 image reaches ready and cleans up (opt-in)",
    async () => {
      const { DockerRuntime } = await import("../src/instances/docker-runtime.ts");
      const config = makeConfig({
        YX_MAX_INSTANCES: "1",
        YX_INSTANCE_START_TIMEOUT_MS: "120000",
        YX_INSTANCE_HEALTH_POLL_MS: "500",
      });
      const runtime = new DockerRuntime({
        endpointMode: "published",
        network: "",
        publishHost: "127.0.0.1",
        memoryMb: 768,
        pidsLimit: 256,
      });
      await runtime.ping();
      const keys = new MockVirtualKeyIssuer();
      const manager = new InstanceManager({
        config,
        pool,
        runtime,
        keys,
        autoReaper: false,
        logger: () => undefined,
      });
      await manager.start();
      const user = await makeUser("docker");
      try {
        const startedAt = Date.now();
        const outcome = await manager.ensureInstance(user);
        const elapsed = Date.now() - startedAt;
        assert.equal(outcome.instance.status, "ready");
        assert.ok(elapsed > 0);
        console.log(`# real docker cold start: ${elapsed}ms`);

        const row = await pool.query("SELECT container_id FROM instances WHERE id = $1", [
          outcome.instance.id,
        ]);
        const containerId = row.rows[0].container_id;
        const info = await runtime.inspect(containerId);
        assert.equal(info?.running, true);
        assert.ok(info?.endpoint?.port > 0);

        await manager.stopInstance(user.userId, "docker_test");
        assert.equal((await manager.getInstance(user.userId)).status, "stopped");
      } finally {
        await manager.destroyInstance(user.userId).catch(() => undefined);
        await manager.shutdown();
        for (const leftover of await runtime.listManaged().catch(() => [])) {
          await runtime.remove(leftover.id).catch(() => undefined);
        }
      }
    },
  );


  test("platform refresh defers instances with active connections, sweep converges them later", async () => {
    await pool.query("UPDATE platform_meta SET value='1' WHERE key='config_revision'");
    const { manager, runtime } = await makeManager();
    const user = await makeUser("defer");
    const outcome = await manager.ensureInstance(user);
    const id = outcome.instance.id;

    // boot 就绪时应打下初始版本戳（migration 004 初始值为 1）
    let row = (await pool.query("SELECT config_revision FROM instances WHERE id=$1", [id])).rows[0];
    assert.equal(row.config_revision, 1, "bootRow 必须打下平台配置版本戳");

    // 平台发布：revision 升到 2
    await pool.query("UPDATE platform_meta SET value='2' WHERE key='config_revision'");

    // 有活跃连接：发布不得硬重启该实例
    manager.beginConnection(id);
    const res1 = await manager.refreshLiveInstances();
    assert.equal(res1.deferred, 1, "活跃实例必须计入延迟");
    assert.equal(res1.refreshed, 0);
    assert.equal(runtime.createsForTenant(user.tenantId).length, 1, "活跃实例不得重建容器");
    assert.equal((await manager.getInstance(user.userId)).status, "ready");

    // 连接仍在：sweep 也不得补刷
    await manager.sweepIdle(Date.now());
    assert.equal(runtime.createsForTenant(user.tenantId).length, 1, "活跃期间 sweep 不得补刷");

    // 连接排空：sweep 收敛——重建容器并更新版本戳
    manager.endConnection(id);
    await manager.sweepIdle(Date.now());
    assert.equal(runtime.createsForTenant(user.tenantId).length, 2, "空档后 sweep 应补刷重建");
    row = (await pool.query("SELECT config_revision, status FROM instances WHERE id=$1", [id])).rows[0];
    assert.equal(row.config_revision, 2, "补刷后版本戳必须追上当前发布");
    assert.equal(row.status, "ready");

    // 已收敛：再次 sweep 不得重复重建
    await manager.sweepIdle(Date.now());
    assert.equal(runtime.createsForTenant(user.tenantId).length, 2, "收敛后不得反复重建");
  });

  test("platform refresh rebuilds idle-connected-free instances immediately", async () => {
    await pool.query("UPDATE platform_meta SET value='1' WHERE key='config_revision'");
    const { manager, runtime } = await makeManager();
    const user = await makeUser("nconn");
    const outcome = await manager.ensureInstance(user);

    await pool.query("UPDATE platform_meta SET value='2' WHERE key='config_revision'");
    // 无活跃连接：行为与旧逻辑一致，立即滚动重建
    const res = await manager.refreshLiveInstances();
    assert.equal(res.refreshed, 1);
    assert.equal(res.deferred, 0);
    assert.equal(runtime.createsForTenant(user.tenantId).length, 2);
    const row = (await pool.query("SELECT config_revision FROM instances WHERE id=$1", [outcome.instance.id])).rows[0];
    assert.equal(row.config_revision, 2);
  });

  test("handbook render base is injected only when configured", async () => {
    const base = "http://handbook-render:8081";
    const withRender = makeConfig({ YX_HANDBOOK_RENDER_BASE: base });
    assert.equal(withRender.instances.handbookRenderBase, base);
    const withoutRender = makeConfig();
    assert.equal(withoutRender.instances.handbookRenderBase, "");

    const { manager, runtime } = await makeManager({ YX_HANDBOOK_RENDER_BASE: base });
    const user = await makeUser("hbenv");
    const outcome = await manager.ensureInstance(user);
    const spec = runtime.createsForTenant(user.tenantId).at(-1).spec;
    assert.equal(spec.env.YX_HANDBOOK_RENDER_BASE, base, "实例 env 应注入渲染服务地址");
    assert.equal(spec.env.YX_HANDBOOK_ADMIN_TOKEN, undefined, "admin 令牌绝不进实例 env");

    const { manager: manager2, runtime: runtime2 } = await makeManager();
    const user2 = await makeUser("hbenv2");
    await manager2.ensureInstance(user2);
    const spec2 = runtime2.createsForTenant(user2.tenantId).at(-1).spec;
    assert.equal("YX_HANDBOOK_RENDER_BASE" in spec2.env, false, "未配置时不应注入");
    assert.equal(outcome.instance.status, "ready");
  });

  test("destroyInstance notifies handbook-render /admin/revoke with admin token; failure does not block", async () => {
    const requests = [];
    const realFetch = globalThis.fetch;
    globalThis.fetch = async (url, init) => {
      if (String(url).endsWith("/admin/revoke")) {
        requests.push({ url: String(url), headers: init?.headers, body: JSON.parse(init?.body) });
        return new Response(JSON.stringify({ ok: true, revoked: true }), { status: 200 });
      }
      return realFetch(url, init);
    };
    try {
      const { manager } = await makeManager({
        YX_HANDBOOK_RENDER_BASE: "http://handbook-render:8081",
        YX_HANDBOOK_ADMIN_TOKEN: "admin-token-xyz",
      });
      const user = await makeUser("hbrevoke");
      const outcome = await manager.ensureInstance(user);
      await manager.destroyInstance(user.userId);
      assert.equal(requests.length, 1);
      assert.equal(requests[0].url, "http://handbook-render:8081/admin/revoke");
      assert.equal(requests[0].headers["x-yx-admin"], "admin-token-xyz");
      assert.deepEqual(requests[0].body, { tenantId: user.tenantId, instanceId: outcome.instance.id });

      // 吊销接口失败：销毁仍然成功（只记日志）
      globalThis.fetch = async (url, init) => {
        if (String(url).endsWith("/admin/revoke")) return new Response("down", { status: 503 });
        return realFetch(url, init);
      };
      const user2 = await makeUser("hbrevoke2");
      const outcome2 = await manager.ensureInstance(user2);
      assert.equal(await manager.destroyInstance(user2.userId), true);
      // getInstance 不返回 destroyed 行——直接查库确认状态
      const row2 = (await pool.query("SELECT status FROM instances WHERE id=$1", [outcome2.instance.id])).rows[0];
      assert.equal(row2.status, "destroyed");
    } finally {
      globalThis.fetch = realFetch;
    }
  });

  test("idle-due stale instances are idle-stopped rather than refreshed", async () => {
    await pool.query("UPDATE platform_meta SET value='1' WHERE key='config_revision'");
    const { manager, runtime } = await makeManager({ YX_IDLE_STOP_SECONDS: "60" });
    const user = await makeUser("idlestale");
    await manager.ensureInstance(user);

    await pool.query("UPDATE platform_meta SET value='2' WHERE key='config_revision'");
    // 实例既落后又闲置到期：回收优先，不做无谓补刷（下次 ensure 重建自然收敛）
    const stopped = await manager.sweepIdle(Date.now() + 61_000);
    assert.equal(stopped, 1);
    assert.equal((await manager.getInstance(user.userId)).status, "stopped");
    assert.equal(runtime.createsForTenant(user.tenantId).length, 1, "闲置到期不得先补刷再停");
  });

  test("instance routes require a session (no token can leak unauthenticated)", async () => {
    const app = createApp({ config: makeConfig(), pool });
    await new Promise((resolve) => app.server.listen(0, "127.0.0.1", resolve));
    const base = `http://127.0.0.1:${app.server.address().port}`;
    try {
      for (const path of ["/api/instances/me", "/api/instances/stats"]) {
        const response = await fetch(`${base}${path}`);
        assert.equal(response.status, 401);
        const body = await response.json();
        assert.equal(body.error.code, "unauthenticated");
      }
    } finally {
      await app.close();
    }
  });
});
