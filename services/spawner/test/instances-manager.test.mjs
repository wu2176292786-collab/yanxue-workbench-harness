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
    const runtime = new FakeRuntime(runtimeOptions);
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

  async function restartManager(previous, runtime, keys, overrides) {
    await previous.shutdown();
    const next = new InstanceManager({
      config: makeConfig(overrides), pool, runtime, keys, autoReaper: false, logger: () => undefined,
    });
    await next.start();
    cleanups.push(() => next.shutdown());
    return next;
  }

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

  test("prewarm pool fills to 2 and is evicted to make room for a tenant", async () => {
    const { manager, runtime } = await makeManager({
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

    const outcome = await manager.ensureInstance(user);
    assert.equal(outcome.instance.status, "ready");

    const afterRows = await pool.query(
      "SELECT status, count(*)::int AS count FROM instances GROUP BY status",
    );
    const counts = Object.fromEntries(afterRows.rows.map((row) => [row.status, row.count]));
    assert.equal(counts.ready, 1);
    assert.equal(counts.prewarmed, 1);
    assert.equal(counts.destroyed, 1, "腾槽位时销毁一个预热实例");
    assert.equal(runtime.activeContainers().length, 2, "全局上限始终成立");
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
