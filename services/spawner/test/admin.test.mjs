/**
 * TASK-3.5/3.6 集成测试：管理台权限、邀请码、停用、数据删除与脱敏审计。
 *
 * 真实 PostgreSQL + 真实 Spawner HTTP 服务；实例运行时是 FakeRuntime，
 * 虚拟密钥是 MockVirtualKeyIssuer（不发网关请求、不产生费用）。
 */

import { test, describe, before, after } from "node:test";
import assert from "node:assert/strict";
import { createServer as createNetServer } from "node:net";

const { loadConfig } = await import("../src/config.ts");
const { createPool } = await import("../src/db.ts");
const { runMigrations } = await import("../src/migrate.ts");
const { createApp } = await import("../src/http/app.ts");
const { AuthService } = await import("../src/auth/service.ts");
const { InstanceManager } = await import("../src/instances/manager.ts");
const { MockVirtualKeyIssuer } = await import("../src/instances/key-issuer.ts");
const { MockUsageReader } = await import("../src/admin/usage.ts");
const { AdminService } = await import("../src/admin/service.ts");
const { createInvite } = await import("../src/auth/invites.ts");
const { FakeRuntime } = await import("./helpers/fake-runtime.mjs");

const TEST_DB = process.env.YX_TEST_DATABASE_URL;
const describeDb = TEST_DB ? describe : describe.skip;
const SECRET = "p".repeat(48);
const TENANT_SECRET = "q".repeat(48);

function freePort() {
  return new Promise((resolve, reject) => {
    const server = createNetServer();
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      server.close(() => resolve(address.port));
    });
  });
}

describeDb("admin console and user data deletion", () => {
  let pool;
  let runtime;
  let keys;
  let manager;
  let app;
  let port;
  let baseUrl;
  let admin;
  let target;

  before(async () => {
    port = await freePort();
    const config = loadConfig({
      YX_DATABASE_URL: TEST_DB,
      YX_PUBLIC_BASE_URL: `http://127.0.0.1:${port}`,
      YX_SESSION_SECRET: SECRET,
      YX_TENANT_TOKEN_SECRET: TENANT_SECRET,
      YX_COOKIE_SECURE: "false",
      YX_GATEWAY_MODE: "mock",
      YX_INSTANCE_ENDPOINT_MODE: "published",
      YX_INSTANCE_DOMAIN: "instances.localhost",
      YX_INSTANCE_PUBLIC_PORT: String(port),
      YX_MAX_INSTANCES: "10",
      YX_PREWARM_SIZE: "0",
      YX_INSTANCE_START_TIMEOUT_MS: "4000",
      YX_INSTANCE_HEALTH_POLL_MS: "50",
      YX_INSTANCE_QUEUE_WAIT_SECONDS: "5",
    });
    pool = createPool(config);
    await runMigrations(pool);
    await pool.query("TRUNCATE audit_log, sessions, invites, instances, users RESTART IDENTITY CASCADE");
    runtime = new FakeRuntime();
    keys = new MockVirtualKeyIssuer();
    manager = new InstanceManager({
      config,
      pool,
      runtime,
      keys,
      autoReaper: false,
      logger: () => undefined,
    });
    await manager.start();
    const auth = new AuthService(pool, config);
    const adminService = new AdminService({ pool, manager, usage: new MockUsageReader() });
    app = createApp({ config, pool, auth, instances: manager, proxy: null, admin: adminService });
    await new Promise((resolve) => app.server.listen(port, "127.0.0.1", resolve));
    baseUrl = `http://127.0.0.1:${port}`;

    admin = await register("admin_user");
    await pool.query("UPDATE users SET role = 'admin' WHERE id = $1", [admin.userId]);
    target = await register("target_user");
    await ensureInstance(target);
  });

  after(async () => {
    await app?.close().catch(() => undefined);
    await manager?.shutdown().catch(() => undefined);
    await runtime?.shutdown().catch(() => undefined);
    await pool?.end().catch(() => undefined);
  });

  async function register(name, displayName) {
    const invite = await createInvite(pool, { note: `test ${name}` });
    const response = await fetch(`${baseUrl}/api/auth/register`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ inviteCode: invite.code, username: name, displayName, password: "test-pass-2026" }),
    });
    assert.equal(response.status, 201);
    const body = await response.json();
    return {
      cookie: response.headers.getSetCookie()[0].split(";")[0],
      userId: body.user.id,
      tenantId: body.user.tenantId,
      username: name,
    };
  }

  async function ensureInstance(user) {
    const response = await fetch(`${baseUrl}/api/instances/ensure`, {
      method: "POST",
      headers: { cookie: user.cookie, "content-type": "application/json" },
      body: "{}",
    });
    assert.equal(response.status, 200);
    const body = await response.json();
    const row = await pool.query("SELECT volume_name, gateway_key_id FROM instances WHERE id = $1", [
      body.instance.id,
    ]);
    return {
      instanceId: body.instance.id,
      volume: row.rows[0].volume_name,
      keyId: row.rows[0].gateway_key_id,
    };
  }

  async function form(path, user, fields = {}) {
    const body = new URLSearchParams();
    for (const [key, value] of Object.entries(fields)) body.set(key, String(value));
    const response = await fetch(`${baseUrl}${path}`, {
      method: "POST",
      redirect: "manual",
      headers: { cookie: user.cookie, "content-type": "application/x-www-form-urlencoded" },
      body,
    });
    return {
      status: response.status,
      location: response.headers.get("location"),
      body: await response.text(),
    };
  }

  test("non-admin cannot open or use the admin console (server-enforced 403)", async () => {
    const page = await fetch(`${baseUrl}/admin`, { headers: { cookie: target.cookie } });
    assert.equal(page.status, 403);
    assert.match(await page.text(), /只有管理员/);

    const before = await pool.query("SELECT count(*)::int AS count FROM invites");
    const denied = await form("/admin/invites", target, { note: "sneaky" });
    assert.equal(denied.status, 403);
    const after = await pool.query("SELECT count(*)::int AS count FROM invites");
    assert.equal(after.rows[0].count, before.rows[0].count, "被拒绝的请求不能创建邀请码");

    const anonymous = await fetch(`${baseUrl}/admin`, { redirect: "manual" });
    assert.equal(anonymous.status, 303);
    assert.match(anonymous.headers.get("location") ?? "", /\/login$/);
  });

  test("admin sees users, instance status and clearly-labelled mock usage", async () => {
    const response = await fetch(`${baseUrl}/admin`, { headers: { cookie: admin.cookie } });
    assert.equal(response.status, 200);
    const html = await response.text();
    assert.match(html, /管理台/);
    assert.ok(html.includes("target_user"));
    assert.ok(html.includes("admin_user"));
    assert.match(html, /实例/);
    assert.match(html, /示例/);
    assert.match(html, /¥\d+\.\d{2}/);
    assert.match(html, /ready/);
  });

  test("admin generates an invite once and the code is not written to audit", async () => {
    const note = "张三的邀请";
    const response = await form("/admin/invites", admin, { note, maxUses: 2, expiresDays: 3 });
    assert.equal(response.status, 200);
    assert.match(response.body, /邀请码已生成/);
    const code = /class="invite-code" id="invite-code">([^<]+)</.exec(response.body)?.[1];
    assert.ok(code && code.startsWith("YX-"), "页面必须展示一次邀请码");

    const invite = await pool.query(
      "SELECT id, max_uses, note FROM invites ORDER BY created_at DESC LIMIT 1",
    );
    assert.equal(invite.rows[0].note, note);
    assert.equal(invite.rows[0].max_uses, 2);

    const audit = await pool.query(
      "SELECT metadata FROM audit_log WHERE action = 'invite.created' ORDER BY id DESC LIMIT 1",
    );
    const text = JSON.stringify(audit.rows[0].metadata);
    assert.ok(!text.includes(note), "备注可能含姓名，不能进审计");
    assert.ok(!text.includes(code), "邀请码明文不能进审计");
    assert.equal(audit.rows[0].metadata.maxUses, 2);
  });

  test("disabling a user revokes sessions immediately and is audited; enable restores", async () => {
    const disabled = await form(`/admin/users/${target.userId}/disable`, admin);
    assert.equal(disabled.status, 303);
    assert.match(disabled.location ?? "", /ok=disabled/);

    const row = await pool.query("SELECT status FROM users WHERE id = $1", [target.userId]);
    assert.equal(row.rows[0].status, "disabled");
    const sessions = await pool.query(
      "SELECT count(*)::int AS count FROM sessions WHERE user_id = $1 AND revoked_at IS NULL",
      [target.userId],
    );
    assert.equal(sessions.rows[0].count, 0);
    const denied = await fetch(`${baseUrl}/admin`, { headers: { cookie: target.cookie }, redirect: "manual" });
    assert.equal(denied.status, 303, "停用后旧会话必须失效");

    const audit = await pool.query(
      "SELECT actor_user_id, target_id FROM audit_log WHERE action = 'user.disabled' ORDER BY id DESC LIMIT 1",
    );
    assert.equal(audit.rows[0].actor_user_id, admin.userId);
    assert.equal(audit.rows[0].target_id, target.userId);

    const enabled = await form(`/admin/users/${target.userId}/enable`, admin);
    assert.equal(enabled.location?.includes("ok=enabled"), true);
    const restored = await pool.query("SELECT status FROM users WHERE id = $1", [target.userId]);
    assert.equal(restored.rows[0].status, "active");
  });

  test("self-service deletion removes volume and key, keeps PII-free audit", async () => {
    const doomed = await register("delete_me", "李四");
    const instance = await ensureInstance(doomed);
    assert.equal(await runtime.volumeExists(instance.volume), true);
    const displayName = "李四";
    const tenantId = doomed.tenantId;

    const confirm = await fetch(`${baseUrl}/account/delete`, { headers: { cookie: doomed.cookie } });
    assert.equal(confirm.status, 200);
    assert.match(await confirm.text(), /删除后，工作台、文件、账号都会消失，不能恢复/);

    const response = await form("/account/delete", doomed);
    assert.equal(response.status, 200);
    assert.match(response.body, /账号与数据已删除/);

    const user = await pool.query("SELECT id FROM users WHERE id = $1", [doomed.userId]);
    assert.equal(user.rowCount, 0);
    const instanceRows = await pool.query("SELECT id FROM instances WHERE user_id = $1", [doomed.userId]);
    assert.equal(instanceRows.rowCount, 0, "实例行随用户删除级联清理");
    assert.equal(await runtime.volumeExists(instance.volume), false, "数据卷必须不存在");
    assert.equal(keys.isRevoked(instance.keyId), true, "虚拟密钥必须已吊销");

    const audit = await pool.query(
      "SELECT actor_user_id, target_id, metadata, actor_ip FROM audit_log WHERE action = 'user.deleted' ORDER BY id DESC LIMIT 1",
    );
    assert.equal(audit.rowCount, 1, "删除审计必须保留");
    assert.equal(audit.rows[0].target_id, doomed.userId);
    const text = JSON.stringify(audit.rows[0]);
    assert.ok(!text.includes("delete_me"), "审计不能含用户名");
    assert.ok(!text.includes(displayName), "审计不能含昵称");
    assert.ok(!text.includes(tenantId), "审计不能含租户编号");
    assert.equal(audit.rows[0].actor_ip, null, "删除审计不保存 IP");
    assert.equal(audit.rows[0].metadata.requestedBy, "self");
    assert.equal(audit.rows[0].metadata.volumeRemoved, true);
    assert.equal(audit.rows[0].metadata.keyRevoked, true);
  });

  test("admin deletion has the same teardown guarantees", async () => {
    const doomed = await register("admin_deletes_me", "王五");
    const instance = await ensureInstance(doomed);
    const response = await form(`/admin/users/${doomed.userId}/delete`, admin);
    assert.equal(response.status, 303);
    assert.match(response.location ?? "", /ok=deleted/);

    assert.equal((await pool.query("SELECT id FROM users WHERE id = $1", [doomed.userId])).rowCount, 0);
    assert.equal(await runtime.volumeExists(instance.volume), false);
    assert.equal(keys.isRevoked(instance.keyId), true);
    const audit = await pool.query(
      "SELECT metadata, actor_user_id FROM audit_log WHERE action = 'user.deleted' ORDER BY id DESC LIMIT 1",
    );
    assert.equal(audit.rows[0].metadata.requestedBy, "admin");
    assert.equal(audit.rows[0].actor_user_id, admin.userId);
  });

  test(
    "real Docker: deletion removes the real container and volume (opt-in)",
    { skip: process.env.YX_SPAWNER_DOCKER_TESTS !== "1" },
    async () => {
      const { DockerRuntime } = await import("../src/instances/docker-runtime.ts");
      const suffix = Math.random().toString(16).slice(2, 10);
      const runtimeReal = new DockerRuntime({
        endpointMode: "published",
        network: "",
        publishHost: "127.0.0.1",
        memoryMb: 768,
        pidsLimit: 256,
      });
      await runtimeReal.ping();
      const config = loadConfig({
        YX_DATABASE_URL: TEST_DB,
        YX_PUBLIC_BASE_URL: `http://127.0.0.1:${port}`,
        YX_SESSION_SECRET: SECRET,
        YX_TENANT_TOKEN_SECRET: TENANT_SECRET,
        YX_COOKIE_SECURE: "false",
        YX_GATEWAY_MODE: "mock",
        YX_INSTANCE_ENDPOINT_MODE: "published",
        YX_INSTANCE_DOMAIN: "instances.localhost",
        YX_INSTANCE_PUBLIC_PORT: String(port),
        YX_MAX_INSTANCES: "2",
        YX_PREWARM_SIZE: "0",
        YX_INSTANCE_START_TIMEOUT_MS: "120000",
        YX_INSTANCE_HEALTH_POLL_MS: "500",
      });
      const realKeys = new MockVirtualKeyIssuer();
      const realManager = new InstanceManager({
        config,
        pool,
        runtime: runtimeReal,
        keys: realKeys,
        autoReaper: false,
        logger: () => undefined,
      });
      await realManager.start();
      const userId = `u_docker_${suffix}`;
      const tenantId = `t_${suffix}`;
      await pool.query(
        `INSERT INTO users (id, tenant_id, username, password_hash, role, status)
         VALUES ($1, $2, $3, 'x', 'user', 'active')`,
        [userId, tenantId, `docker_${suffix}`],
      );
      let volume = null;
      try {
        const outcome = await realManager.ensureInstance({ userId, tenantId });
        const row = await pool.query("SELECT volume_name, gateway_key_id FROM instances WHERE id = $1", [outcome.instance.id]);
        volume = row.rows[0].volume_name;
        assert.equal(await runtimeReal.volumeExists(volume), true, "真实数据卷应存在");

        const realAdmin = new AdminService({ pool, manager: realManager, usage: new MockUsageReader() });
        const actor = { userId, tenantId, username: `docker_${suffix}`, displayName: null, role: "user" };
        const result = await realAdmin.deleteUser(actor, userId, "self", "127.0.0.1");
        assert.equal(result.volumeRemoved, true);
        assert.equal(await runtimeReal.volumeExists(volume), false, "真实 Docker 数据卷必须不存在");
        assert.equal((await pool.query("SELECT id FROM users WHERE id = $1", [userId])).rowCount, 0);
        const leftovers = (await runtimeReal.listManaged()).filter(
          (item) => item.labels["yx.instance-id"] === outcome.instance.id,
        );
        assert.equal(leftovers.length, 0, "真实容器必须已移除");
      } finally {
        if (volume) await runtimeReal.removeVolume(volume).catch(() => undefined);
        await realManager.destroyInstance(userId).catch(() => undefined);
        await realManager.shutdown().catch(() => undefined);
        for (const leftover of await runtimeReal.listManaged().catch(() => [])) {
          await runtimeReal.remove(leftover.id).catch(() => undefined);
        }
        await pool.query("DELETE FROM users WHERE id = $1", [userId]).catch(() => undefined);
      }
    },
  );

  test("admin cannot disable or delete an administrator account", async () => {
    const disable = await form(`/admin/users/${admin.userId}/disable`, admin);
    assert.match(disable.location ?? "", /error=invalid_request/);
    const remove = await form(`/admin/users/${admin.userId}/delete`, admin);
    assert.match(remove.location ?? "", /error=forbidden/);
    const row = await pool.query("SELECT status FROM users WHERE id = $1", [admin.userId]);
    assert.equal(row.rows[0].status, "active");
  });
});
