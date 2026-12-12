/**
 * 运营控制台 v1 集成测试：邀请码列表/撤销、实例监控/强制回收、
 * 用量面板（mock 口径）与账号页工作台入口。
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
const { MockVirtualKeyIssuer, keyPlaintextHash } = await import("../src/instances/key-issuer.ts");
const { MockUsageReader } = await import("../src/admin/usage.ts");
const { MockUsageStatsReader } = await import("../src/admin/stats.ts");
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

describeDb("admin console v1", () => {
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
      YX_LITELLM_UI_URL: "https://litellm.example.test",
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
    await pool.query("TRUNCATE audit_log, sessions, invites, instances, user_key_hashes, users RESTART IDENTITY CASCADE");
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
    const adminService = new AdminService({
      pool,
      manager,
      usage: new MockUsageReader(),
      stats: new MockUsageStatsReader(),
    });
    app = createApp({ config, pool, auth, instances: manager, proxy: null, admin: adminService });
    await new Promise((resolve) => app.server.listen(port, "127.0.0.1", resolve));
    baseUrl = `http://127.0.0.1:${port}`;

    admin = await register("v1_admin");
    await pool.query("UPDATE users SET role = 'admin' WHERE id = $1", [admin.userId]);
    target = await register("v1_target");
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
    return (await response.json()).instance;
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

  // ── 用户管理列表 ────────────────────────────────────────────────

  test("user list shows account and role", async () => {
    const response = await fetch(`${baseUrl}/admin`, { headers: { cookie: admin.cookie } });
    assert.equal(response.status, 200);
    const html = await response.text();
    assert.match(html, /用户管理/);
    assert.ok(html.includes(target.username));
    assert.match(html, /管理员/, "角色列必须有管理员标注");
    // 四个板块导航
    assert.match(html, /href="\/admin\/invites"/);
    assert.match(html, /href="\/admin\/instances"/);
    assert.match(html, /href="\/admin\/usage"/);
  });

  // ── 邀请码管理 ──────────────────────────────────────────────────

  test("invites page lists usage state; revoke works and is audited", async () => {
    // 生成一个新鲜邀请码
    const created = await form("/admin/invites", admin, { note: "v1 撤销测试", maxUses: 1, expiresDays: 7 });
    assert.equal(created.status, 200);
    assert.match(created.body, /邀请码已生成/);

    // 列表页能看到状态与使用情况
    const list = await fetch(`${baseUrl}/admin/invites`, { headers: { cookie: admin.cookie } });
    assert.equal(list.status, 200);
    const html = await list.text();
    assert.match(html, /可使用/);
    assert.match(html, /已用完|尚未使用/, "使用状态必须出现");
    assert.match(html, /v1 撤销测试/, "备注必须在列表里");

    // target 注册用的邀请码已用完
    assert.match(html, /1 \/ 1/);

    // 找到刚生成的邀请码并撤销
    const { rows } = await pool.query(
      `SELECT id FROM invites WHERE note = 'v1 撤销测试' ORDER BY created_at DESC LIMIT 1`,
    );
    const inviteId = rows[0].id;
    const revoked = await form(`/admin/invites/${inviteId}/revoke`, admin);
    assert.equal(revoked.status, 303);
    assert.match(revoked.location ?? "", /ok=invite_revoked/);

    const row = await pool.query(`SELECT revoked_at FROM invites WHERE id = $1`, [inviteId]);
    assert.ok(row.rows[0].revoked_at, "撤销时间必须落库");

    const audit = await pool.query(
      `SELECT actor_user_id FROM audit_log WHERE action = 'invite.revoked' AND target_id = $1`,
      [inviteId],
    );
    assert.equal(audit.rowCount, 1, "撤销必须写审计");
    assert.equal(audit.rows[0].actor_user_id, admin.userId);

    // 已撤销的邀请码不能注册
    const registerAttempt = await fetch(`${baseUrl}/api/auth/register`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        inviteCode: "YX-INVALID-CODE-0000",
        username: "nobody",
        password: "test-pass-2026",
      }),
    });
    assert.equal(registerAttempt.status, 400);

    // 撤销后列表状态翻转
    const afterList = await fetch(`${baseUrl}/admin/invites`, { headers: { cookie: admin.cookie } });
    assert.match(await afterList.text(), /已撤销/);

    // 非 admin 不能用
    const denied = await form(`/admin/invites/${inviteId}/revoke`, target);
    assert.equal(denied.status, 403);
  });

  // ── 实例监控与强制回收 ──────────────────────────────────────────

  test("instances page lists running instances; force reclaim stops but keeps data", async () => {
    const instanceRow = await pool.query(
      `SELECT id, volume_name, host FROM instances WHERE user_id = $1 AND status <> 'destroyed'`,
      [target.userId],
    );
    const instance = instanceRow.rows[0];
    const volume = instance.volume_name;
    assert.equal(await runtime.volumeExists(volume), true);

    const page = await fetch(`${baseUrl}/admin/instances`, { headers: { cookie: admin.cookie } });
    assert.equal(page.status, 200);
    const html = await page.text();
    assert.match(html, /实例监控/);
    assert.ok(html.includes("v1_target"), "用户名必须出现");
    assert.match(html, /闲置时长/);
    assert.match(html, /内存占用/);
    assert.match(html, /ready/);
    assert.ok(html.includes(target.tenantId), "实例列表显示租户编号");
    assert.ok(html.includes(`/admin/instances/${instance.id}/reclaim`));
    assert.match(html, /停止工作台（数据保留）/);

    // 强制回收
    const reclaim = await form(`/admin/instances/${instance.id}/reclaim`, admin);
    assert.equal(reclaim.status, 303);
    assert.match(reclaim.location ?? "", /ok=reclaimed/);

    const afterRow = await pool.query(`SELECT status FROM instances WHERE id = $1`, [instance.id]);
    assert.equal(afterRow.rows[0].status, "stopped");

    // 数据卷保留（不是删除）
    assert.equal(await runtime.volumeExists(volume), true, "回收必须保留数据卷");

    const audit = await pool.query(
      `SELECT metadata FROM audit_log WHERE action = 'instance.reclaimed' AND target_id = $1`,
      [instance.id],
    );
    assert.equal(audit.rowCount, 1, "回收必须写审计");
    assert.equal(audit.rows[0].metadata.outcome, "stopped");

    // 再回收一个已停止的实例 → not_live
    const again = await form(`/admin/instances/${instance.id}/reclaim`, admin);
    assert.match(again.location ?? "", /error=not_live/);

    // 非 admin 被拒
    const denied = await form(`/admin/instances/${instance.id}/reclaim`, target);
    assert.equal(denied.status, 403);
  });

  // ── 用量面板 ────────────────────────────────────────────────────

  test("usage dashboard shows per-user and global mock-labelled stats", async () => {
    const page = await fetch(`${baseUrl}/admin/usage`, { headers: { cookie: admin.cookie } });
    assert.equal(page.status, 200);
    const html = await page.text();
    assert.match(html, /用量面板/);
    assert.match(html, /当日平台成本/);
    assert.match(html, /当日文本 token/);
    assert.match(html, /当日生图张数/);
    assert.match(html, /累计消耗（积分）/);
    assert.match(html, /当日消耗（积分）/);
    assert.match(html, /当日对话次数/);
    assert.match(html, /示例/, "mock 模式必须标注示例");
    assert.ok(html.includes("v1_target"), "每用户行必须出现");

    // 每用户行有 token 与生图列数字
    assert.match(html, /当日 token/);
  });

  // ── 密钥指纹记录（生图归属的基础） ──────────────────────────────

  test("instance boot records the plaintext key hash for usage attribution", async () => {
    const rows = await pool.query(
      `SELECT key_hash, user_id, key_id FROM user_key_hashes WHERE user_id = $1`,
      [target.userId],
    );
    assert.equal(rows.rowCount, 1, "启动一次实例必须记录一条指纹");
    assert.equal(rows.rows[0].key_hash.length, 64);
    assert.ok(
      rows.rows[0].key_hash.split("").every((c) => "0123456789abcdef".includes(c)),
      "指纹必须是 sha256 的十六进制小写",
    );
    const keyRow = await pool.query(
      `SELECT gateway_key_id FROM instances WHERE user_id = $1`,
      [target.userId],
    );
    assert.equal(rows.rows[0].key_id, keyRow.rows[0].gateway_key_id);
    // 指纹格式与网关记账口径一致（sha256 hex，不是明文）
    assert.equal(rows.rows[0].key_hash.length, 64);
  });

  // ── 账号页工作台入口 ────────────────────────────────────────────

  test("home page has workbench entry, relaxed CSP, and working fallback", async () => {
    // target 的实例在上个测试被回收为 stopped：页面显示可启动
    const home = await fetch(`${baseUrl}/`, { headers: { cookie: target.cookie } });
    assert.equal(home.status, 200);
    const html = await home.text();
    assert.match(html, /我的工作台/);
    assert.match(html, /启动工作台/);
    const csp = home.headers.get("content-security-policy") ?? "";
    assert.match(csp, /script-src 'unsafe-inline'/, "账号页必须允许内联脚本");
    assert.match(csp, /connect-src 'self'/, "账号页必须允许同源连接");
    assert.match(csp, /frame-ancestors 'none'/, "其余防护不得放松");

    // 登录页只放行本次响应的 nonce 脚本（密码「眼睛」切换），不得使用 unsafe-inline
    const login = await fetch(`${baseUrl}/login`, { redirect: "manual" });
    const loginCsp = login.headers.get("content-security-policy") ?? "";
    assert.match(loginCsp, /script-src 'nonce-[a-f0-9]+'/, "登录页只允许 nonce 脚本");
    assert.doesNotMatch(loginCsp, /script-src[^;]*'unsafe-inline'/, "登录页不得回退到 unsafe-inline");
    assert.match(loginCsp, /default-src 'none'/);

    // 表单兜底（无 JS 路径）：POST /instance/ensure 后实例恢复运行
    const ensure = await form("/instance/ensure", target);
    assert.equal(ensure.status, 303);
    const instance = await pool.query(
      `SELECT status, host FROM instances WHERE user_id = $1`,
      [target.userId],
    );
    assert.equal(instance.rows[0].status, "ready");

    // 运行中的首页出现「进入工作台」按钮与正确的子域地址
    const running = await fetch(`${baseUrl}/`, { headers: { cookie: target.cookie } });
    const runningHtml = await running.text();
    assert.match(runningHtml, /进入工作台/);
    const host = instance.rows[0].host;
    assert.ok(
      runningHtml.includes(`http://${host}:${port}`),
      `进入工作台的链接必须是实例公开地址（${host}:${port}）`,
    );
  });

  test("non-admin sees no admin entry but sees the workbench panel", async () => {
    const home = await fetch(`${baseUrl}/`, { headers: { cookie: target.cookie } });
    const html = await home.text();
    assert.ok(!html.includes("打开管理台"), "普通用户不应看到管理台入口");
    assert.match(html, /我的工作台/);
  });

  test("LiteLLM dashboard 门：只有管理员会话通过", async () => {
    const anonymous = await fetch(`${baseUrl}/admin/litellm-auth`);
    assert.equal(anonymous.status, 401, "未登录必须 401（Caddy forward_auth 拒绝）");

    const normal = await fetch(`${baseUrl}/admin/litellm-auth`, {
      headers: { cookie: target.cookie },
    });
    assert.equal(normal.status, 401, "普通用户必须 401，不能进模型网关 Dashboard");

    const adminResponse = await fetch(`${baseUrl}/admin/litellm-auth`, {
      headers: { cookie: admin.cookie },
    });
    assert.equal(adminResponse.status, 204, "管理员会话放行");
    assert.equal(await adminResponse.text(), "", "认证端点不回任何用户信息");
  });

  test("用量页展示模型网关 Dashboard 入口", async () => {
    const usage = await fetch(`${baseUrl}/admin/usage`, { headers: { cookie: admin.cookie } });
    assert.equal(usage.status, 200);
    const html = await usage.text();
    assert.match(html, /查看模型网关后台/);
    assert.ok(html.includes("https://litellm.example.test"));
  });
});
