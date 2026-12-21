/**
 * TASK-4.4 安全评审（平台无关部分，真实测试）。
 *
 * 1) 提示词注入的爆炸半径：实例容器环境变量里只有「本人虚拟密钥 + 租户
 *    token」，没有任何真实上游密钥；即使 Agent 被诱导 dump env，也拿不到
 *    宿主/网关/其他用户的凭据。
 * 2) 越权访问矩阵：未登录 401；普通用户访问管理接口 403；A 的请求体里
 *    伪造 userId 不能操作 B 的实例；A 访问 B 的实例子域名 403。
 *
 * 真实 PostgreSQL + FakeRuntime，不启动容器、不调用任何付费接口。
 * 需要 YX_TEST_DATABASE_URL；未设置时整组跳过。
 */

import { test, describe, before, beforeEach, after } from "node:test";
import assert from "node:assert/strict";
import { request as httpRequest } from "node:http";

const { loadConfig } = await import("../src/config.ts");
const { createPool } = await import("../src/db.ts");
const { runMigrations } = await import("../src/migrate.ts");
const { createApp } = await import("../src/http/app.ts");
const { AuthService } = await import("../src/auth/service.ts");
const { InstanceManager } = await import("../src/instances/manager.ts");
const { MockVirtualKeyIssuer } = await import("../src/instances/key-issuer.ts");
const { InstanceProxy } = await import("../src/proxy/instance-proxy.ts");
const { AdminService } = await import("../src/admin/service.ts");
const { MockUsageReader } = await import("../src/admin/usage.ts");
const { createInvite } = await import("../src/auth/invites.ts");
const { FakeRuntime } = await import("./helpers/fake-runtime.mjs");

const TEST_DB = process.env.YX_TEST_DATABASE_URL;
const describeDb = TEST_DB ? describe : describe.skip;
const SESSION_SECRET = "r".repeat(48);
const TENANT_SECRET = "s".repeat(48);
const PASSWORD = ["Str0ng", "Test", "Pass", "2026"].join("");

describeDb("security review (env blast radius + authorization matrix)", () => {
  let pool;
  let manager;
  let runtime;
  let keys;
  let app;
  let base;
  let config;
  let alice;
  let bob;

  before(async () => {
    config = loadConfig({
      YX_DATABASE_URL: TEST_DB,
      YX_PUBLIC_BASE_URL: "http://127.0.0.1:1",
      YX_SESSION_SECRET: SESSION_SECRET,
      YX_TENANT_TOKEN_SECRET: TENANT_SECRET,
      YX_COOKIE_SECURE: "false",
      YX_GATEWAY_MODE: "mock",
      YX_INSTANCE_ENDPOINT_MODE: "published",
      YX_INSTANCE_DOMAIN: "instances.localhost",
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
    const proxy = new InstanceProxy({ config, pool, auth, manager });
    const admin = new AdminService({ pool, manager, usage: new MockUsageReader() });
    app = createApp({
      config,
      pool,
      auth,
      instances: manager,
      proxy,
      admin,
      logger: () => undefined,
    });
    await new Promise((resolve) => app.server.listen(0, "127.0.0.1", resolve));
    base = `http://127.0.0.1:${app.server.address().port}`;

    alice = await register("security_alice");
    bob = await register("security_bob");
  });

  beforeEach(async () => {
    await pool.query("TRUNCATE audit_log, instances");
  });

  after(async () => {
    // fetch 的 keep-alive 连接会让 server.close() 一直等；先强制断开。
    const closed = new Promise((resolve) => app.server.close(resolve));
    app.server.closeAllConnections();
    await closed;
    await manager.shutdown();
    // FakeRuntime 为每个容器起了真实 HTTP 服务，测试结束要显式关闭。
    for (const container of runtime.containers.values()) {
      if (!container.server) continue;
      const done = new Promise((resolve) => container.server.close(resolve));
      container.server.closeAllConnections?.();
      await done;
    }
    await pool.end();
  });

  async function register(username) {
    const invite = await createInvite(pool, { note: `security ${username}` });
    const response = await fetch(`${base}/api/auth/register`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ inviteCode: invite.code, username, displayName: username, password: PASSWORD }),
    });
    assert.equal(response.status, 201, `register ${username}`);
    const body = await response.json();
    return {
      cookie: response.headers.getSetCookie()[0].split(";")[0],
      userId: body.user.id,
      tenantId: body.user.tenantId,
      username,
    };
  }

  async function ensure(user, extraBody = {}) {
    const response = await fetch(`${base}/api/instances/ensure`, {
      method: "POST",
      headers: { cookie: user.cookie, "content-type": "application/json" },
      body: JSON.stringify(extraBody),
    });
    assert.equal(response.status, 200, `ensure ${user.username}`);
    return response.json();
  }

  test("instance env contains only the per-user virtual key and tenant token", async () => {
    const ensured = await ensure(alice);
    const spec = runtime.creates
      .map((entry) => entry.spec)
      .find((entry) => entry.tenantId === alice.tenantId);
    assert.ok(spec, "没有找到租户容器的 create 调用");
    const env = spec.env;

    const allowedKeys = new Set([
      "DSH_HOME", "HOME", "TMPDIR", "NODE_ENV", "TZ", "LANG", "LC_ALL",
      "YX_INSTANCE_ID", "YX_INSTANCE_HOST", "YX_TENANT_ID", "YX_TENANT_TOKEN",
      "YX_GATEWAY_VIRTUAL_KEY", "MINIMAX_CN_API_KEY", "DSH_IMAGE_GEN_OPENAI_COMPAT_KEY",
      "YX_GATEWAY_BASE_URL", "YX_IMAGE_GATEWAY_BASE_URL", "YX_STUDY_API_BASE",
      "YX_STUDY_TENANT_HEADER",
      // 联网代理服务的内网地址（不是凭据）：实例里的搜索和抓取经它出网。
      "YX_WEB_PROXY_BASE",
      // PPT 工作区服务的内网地址（不是凭据）：实例里的 Agent 工具经它调用 photo-deck。
      "YX_DECK_API_BASE",
      // 手册隔离渲染签名服务地址（不是凭据）：实例插件经它制作手册。
      "YX_HANDBOOK_RENDER_BASE",
    ]);
    if (env.YX_WEB_PROXY_BASE !== undefined) {
      const proxy = new URL(env.YX_WEB_PROXY_BASE);
      assert.equal(proxy.username + proxy.password + proxy.search, "", "代理地址里不能带凭据");
    }
    for (const key of Object.keys(env)) {
      assert.ok(allowedKeys.has(key), `实例 env 出现白名单外变量：${key}`);
    }

    const virtualKey = env.YX_GATEWAY_VIRTUAL_KEY;
    assert.match(virtualKey, /^sk-yx-mock-[0-9a-f]{24}$/, "只应注入按用户签发的虚拟密钥");
    assert.equal(env.MINIMAX_CN_API_KEY, virtualKey, "provider 变量必须指向虚拟密钥");
    assert.equal(env.DSH_IMAGE_GEN_OPENAI_COMPAT_KEY, virtualKey);
    assert.notEqual(env.YX_TENANT_TOKEN, virtualKey, "租户 token 与虚拟密钥必须分离");
    assert.equal(env.YX_TENANT_ID, alice.tenantId);

    // 宿主/部署侧真实密钥不得泄漏到实例 env。
    for (const forbidden of [
      "OPENAI_API_KEY", "MINIMAX_API_KEY", "ANTHROPIC_API_KEY",
      "LITELLM_MASTER_KEY", "YX_SESSION_SECRET", "YX_TENANT_TOKEN_SECRET",
      "YX_HANDBOOK_ADMIN_TOKEN", "YX_HANDBOOK_PRIVATE_KEY_FILE",
    ]) {
      assert.equal(forbidden in env, false, `实例 env 不应包含 ${forbidden}`);
    }
    for (const value of Object.values(env)) {
      assert.equal(value.includes(TENANT_SECRET), false, "租户签名密钥泄漏");
      assert.equal(value.includes(SESSION_SECRET), false, "会话签名密钥泄漏");
    }

    // 实例视图不返回 token / endpoint。
    const me = await fetch(`${base}/api/instances/me`, { headers: { cookie: alice.cookie } });
    const meBody = await me.json();
    const serialized = JSON.stringify(meBody);
    assert.equal(serialized.includes(virtualKey), false);
    assert.equal(serialized.includes(env.YX_TENANT_TOKEN), false);
    assert.equal(meBody.instance.id, ensured.instance.id);
  });

  test("authorization matrix: unauthenticated, non-admin and cross-user", async () => {
    const aliceInstance = (await ensure(alice)).instance;
    const bobInstance = (await ensure(bob)).instance;

    // 未登录
    const anon = await fetch(`${base}/api/instances/me`);
    assert.equal(anon.status, 401);

    // 各自只看到自己的实例
    const aliceMe = await (await fetch(`${base}/api/instances/me`, { headers: { cookie: alice.cookie } })).json();
    assert.equal(aliceMe.instance.id, aliceInstance.id);
    assert.notEqual(aliceMe.instance.id, bobInstance.id);

    // 普通用户访问管理接口
    const stats = await fetch(`${base}/api/instances/stats`, { headers: { cookie: alice.cookie } });
    assert.equal(stats.status, 403);
    const adminPage = await fetch(`${base}/admin`, { headers: { cookie: alice.cookie } });
    assert.equal(adminPage.status, 403);

    // 请求体里伪造 userId 不改变「以会话为准」
    const forgedEnsure = await (await fetch(`${base}/api/instances/ensure`, {
      method: "POST",
      headers: { cookie: alice.cookie, "content-type": "application/json" },
      body: JSON.stringify({ userId: bob.userId, tenantId: bob.tenantId }),
    })).json();
    assert.equal(forgedEnsure.instance.id, aliceInstance.id, "ensure 必须忽略请求体中的 userId");

    // 访问 B 的实例子域名 → 403，且不泄露 B 的实例内容
    const denied = await rawGet(`http://127.0.0.1:${app.server.address().port}/`, {
      host: bobInstance.host,
      cookie: alice.cookie,
    });
    assert.equal(denied.status, 403, `A 访问 B 的子域名应被拒绝：${denied.body}`);
    assert.equal(denied.body.includes(bobInstance.id), false);
  });

  test("cross-user destroy: body userId cannot delete another user's instance", async () => {
    const aliceInstance = (await ensure(alice)).instance;
    const bobInstance = (await ensure(bob)).instance;

    const response = await fetch(`${base}/api/instances/destroy`, {
      method: "POST",
      headers: { cookie: alice.cookie, "content-type": "application/json" },
      body: JSON.stringify({ userId: bob.userId }),
    });
    assert.equal(response.status, 200);

    const rows = await pool.query("SELECT id, status FROM instances WHERE id = ANY($1)", [
      [aliceInstance.id, bobInstance.id],
    ]);
    const statuses = Object.fromEntries(rows.rows.map((row) => [row.id, row.status]));
    assert.equal(statuses[aliceInstance.id], "destroyed", "A 销毁的是自己的实例");
    assert.notEqual(statuses[bobInstance.id], "destroyed", "B 的实例必须保留");

    const bobMe = await (await fetch(`${base}/api/instances/me`, { headers: { cookie: bob.cookie } })).json();
    assert.equal(bobMe.instance.id, bobInstance.id);
    assert.equal(bobMe.instance.status !== "destroyed", true);
  });
});

function rawGet(url, headers) {
  return new Promise((resolve, reject) => {
    const req = httpRequest(url, { method: "GET", headers }, (res) => {
      let body = "";
      res.setEncoding("utf8");
      res.on("data", (chunk) => { body += chunk; });
      res.on("end", () => resolve({ status: res.statusCode, body }));
    });
    req.on("error", reject);
    req.end();
  });
}
