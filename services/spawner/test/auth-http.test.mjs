/**
 * TASK-3.1/3.2 集成测试：真实 PostgreSQL + 真实 HTTP 服务。
 *
 * 需要 YX_TEST_DATABASE_URL（例如 compose 起的 55432 库）。未设置时整组跳过，
 * 保证没有数据库的机器上 `npm test` 仍然通过。
 *
 * 不访问任何外部服务，不产生费用。
 */
import { test, describe, before, after } from "node:test";
import assert from "node:assert/strict";

const { loadConfig } = await import("../src/config.ts");
const { createPool } = await import("../src/db.ts");
const { runMigrations } = await import("../src/migrate.ts");
const { createInvite } = await import("../src/auth/invites.ts");
const { createApp } = await import("../src/http/app.ts");
const { sha256Hex } = await import("../src/auth/tokens.ts");

const TEST_DB = process.env.YX_TEST_DATABASE_URL;
const DB_ENABLED = Boolean(TEST_DB);
const describeDb = DB_ENABLED ? describe : describe.skip;

const SECRET = "i".repeat(48); // 测试夹具
const ALICE_PASSWORD = "yanxue-trial-A9m2q7";
const BOB_PASSWORD = "yanxue-trial-B4x8k1";
const CAROL_PASSWORD = "yanxue-trial-C7p3w5";

describeDb("auth HTTP integration", () => {
  let pool;
  let app;
  let baseUrl;
  let config;
  let inviteA;
  let inviteB;
  let inviteC;
  let inviteD;
  let secondMigration;

  before(async () => {
    config = loadConfig({
      YX_DATABASE_URL: TEST_DB,
      YX_PUBLIC_BASE_URL: "http://127.0.0.1:1",
      YX_SESSION_SECRET: SECRET,
      YX_TENANT_TOKEN_SECRET: "h".repeat(48), // 测试夹具，不是凭据
      YX_COOKIE_SECURE: "false",
      YX_LOGIN_ACCOUNT_MAX_FAILURES: "5",
      YX_LOGIN_IP_MAX_FAILURES: "30",
      YX_SPAWNER_PORT: "8081",
    });
    pool = createPool(config);
    await runMigrations(pool);
    secondMigration = await runMigrations(pool);
    await pool.query("TRUNCATE audit_log, sessions, invites, instances, users RESTART IDENTITY CASCADE");
    inviteA = await createInvite(pool, { note: "alice" });
    inviteB = await createInvite(pool, { note: "bob" });
    inviteC = await createInvite(pool, { note: "carol" });
    inviteD = await createInvite(pool, { note: "duplicate alice" });

    app = createApp({ config, pool });
    await new Promise((resolve) => app.server.listen(0, "127.0.0.1", resolve));
    baseUrl = `http://127.0.0.1:${app.server.address().port}`;
  });

  after(async () => {
    if (app) await app.close();
    if (pool) await pool.end();
  });

  async function call(path, options = {}) {
    const headers = { ...(options.headers ?? {}) };
    let body;
    if (options.json !== undefined) {
      headers["content-type"] = "application/json";
      body = JSON.stringify(options.json);
    } else if (options.form !== undefined) {
      headers["content-type"] = "application/x-www-form-urlencoded";
      body = options.form.toString();
    }
    if (options.cookie) headers.cookie = options.cookie;
    if (options.origin) headers.origin = options.origin;
    const response = await fetch(`${baseUrl}${path}`, {
      method: options.method ?? "GET",
      headers,
      body,
      redirect: "manual",
    });
    const text = await response.text();
    let json = null;
    try {
      json = text ? JSON.parse(text) : null;
    } catch {
      json = null;
    }
    return {
      status: response.status,
      headers: response.headers,
      setCookies: response.headers.getSetCookie(),
      text,
      json,
    };
  }

  function cookieFrom(response) {
    const raw = response.setCookies[0] ?? "";
    return raw.split(";")[0];
  }

  test("migrations are recorded and idempotent", () => {
    assert.equal(secondMigration.applied.length, 0);
    assert.ok(secondMigration.skipped.includes("001_init.sql"));
  });

  test("health check reports the database as up", async () => {
    const res = await call("/healthz");
    assert.equal(res.status, 200);
    assert.deepEqual(res.json, { status: "ok", database: "up" });
  });

  test("auth pages keep a strict CSP and expose a nonce-scoped password eye toggle", async () => {
    for (const path of ["/login", "/register", "/privacy"]) {
      const res = await call(path);
      assert.equal(res.status, 200);
      assert.match(res.headers.get("content-type"), /text\/html/);
      assert.match(res.text, /请勿上传真实学生信息/);
      const csp = res.headers.get("content-security-policy") ?? "";
      assert.match(csp, /default-src 'none'/);
      const nonce = /script-src 'nonce-([a-f0-9]+)'/.exec(csp)?.[1] ?? null;
      if (path === "/privacy") {
        assert.equal(nonce, null);
        assert.doesNotMatch(res.text, /<script/i);
        continue;
      }
      assert.ok(nonce, "登录/注册页应使用 nonce 放行内联脚本");
      assert.doesNotMatch(csp, /script-src[^;]*'unsafe-inline'/, "脚本不得回退到 unsafe-inline");
      assert.match(res.text, new RegExp(`<script nonce="${nonce}">`));
      assert.doesNotMatch(res.text, /eval\(/);
      const eyes = res.text.match(/class="pw-eye"/g) ?? [];
      assert.equal(eyes.length, path === "/register" ? 2 : 1);
      assert.match(res.text, /aria-pressed="false"/);
    }
  });

  test("registers with a valid invite and sets a hardened cookie", async () => {
    const res = await call("/api/auth/register", {
      method: "POST",
      json: {
        inviteCode: inviteA.code,
        username: "alice",
        password: ALICE_PASSWORD,
        displayName: "张老师",
      },
    });
    assert.equal(res.status, 201);
    assert.equal(res.json.user.username, "alice");
    assert.match(res.json.user.tenantId, /^t_[0-9a-f]{16}$/);
    assert.equal(res.json.user.role, "user");

    const cookie = res.setCookies[0];
    assert.match(cookie, /HttpOnly/);
    assert.match(cookie, /SameSite=Lax/);
    assert.match(cookie, /Path=\//);
    assert.doesNotMatch(cookie, /Secure/); // 开发配置显式关闭

    const token = cookieFrom(res).split("=").slice(1).join("=");
    const { rows } = await pool.query("SELECT password_hash FROM users WHERE username = 'alice'");
    assert.match(rows[0].password_hash, /^\$argon2id\$/);
    assert.ok(!rows[0].password_hash.includes(ALICE_PASSWORD));

    const session = await pool.query("SELECT token_hash FROM sessions");
    assert.equal(session.rows.length, 1);
    assert.equal(session.rows[0].token_hash, sha256Hex(decodeURIComponent(token)));
    assert.notEqual(session.rows[0].token_hash, token);

    const invite = await pool.query("SELECT used_count FROM invites WHERE id = $1", [inviteA.id]);
    assert.equal(invite.rows[0].used_count, 1);

    const audit = await pool.query("SELECT action FROM audit_log WHERE action = 'auth.register'");
    assert.equal(audit.rows.length, 1);
  });

  test("rejects replaying a used invite", async () => {
    const res = await call("/api/auth/register", {
      method: "POST",
      json: { inviteCode: inviteA.code, username: "alice2", password: "{{SECRET_2f5c7vqm}}" },
    });
    assert.equal(res.status, 400);
    assert.equal(res.json.error.code, "invite_exhausted");
  });

  test("rejects a duplicate username", async () => {
    const res = await call("/api/auth/register", {
      method: "POST",
      json: { inviteCode: inviteD.code, username: "ALICE", password: "another-strong-credential" },
    });
    assert.equal(res.status, 409);
    assert.equal(res.json.error.code, "username_taken");
  });

  test("accepts a 6-character simple password that is not on the blacklist", async () => {
    const invite = await createInvite(pool, { note: "six-char" });
    const res = await call("/api/auth/register", {
      method: "POST",
      json: { inviteCode: invite.code, username: "sixchar", password: "yx2026" },
    });
    assert.equal(res.status, 201);
    assert.equal(res.json.user.username, "sixchar");
  });

  test("rejects a too-short password with the specific reason", async () => {
    const invite = await createInvite(pool, { note: "short" });
    const res = await call("/api/auth/register", {
      method: "POST",
      json: { inviteCode: invite.code, username: "shortpw", password: "abc12" },
    });
    assert.equal(res.status, 400);
    assert.equal(res.json.error.code, "password_too_short");
    assert.match(res.json.error.message, /至少输入 6 位/);
    const row = await pool.query("SELECT used_count FROM invites WHERE id = $1", [invite.id]);
    assert.equal(row.rows[0].used_count, 0);
  });

  test("rejects a common password with the specific reason", async () => {
    const invite = await createInvite(pool, { note: "common" });
    const res = await call("/api/auth/register", {
      method: "POST",
      json: { inviteCode: invite.code, username: "weakuser", password: "123456" },
    });
    assert.equal(res.status, 400);
    assert.equal(res.json.error.code, "password_too_common");
    assert.match(res.json.error.message, /太常见/);
    const row = await pool.query("SELECT used_count FROM invites WHERE id = $1", [invite.id]);
    assert.equal(row.rows[0].used_count, 0);
  });

  test("rejects a password containing the username with the specific reason", async () => {
    const invite = await createInvite(pool, { note: "username-in-password" });
    const res = await call("/api/auth/register", {
      method: "POST",
      json: { inviteCode: invite.code, username: "bobpw", password: "bobpw2026" },
    });
    assert.equal(res.status, 400);
    assert.equal(res.json.error.code, "password_contains_username");
    assert.match(res.json.error.message, /用户名/);
  });

  test("logs in with the right password, serves /me and revokes on logout", async () => {
    const login = await call("/api/auth/login", {
      method: "POST",
      json: { username: "alice", password: ALICE_PASSWORD },
    });
    assert.equal(login.status, 200);
    assert.equal(login.json.user.username, "alice");
    const cookie = cookieFrom(login);

    const me = await call("/api/auth/me", { cookie });
    assert.equal(me.status, 200);
    assert.equal(me.json.user.username, "alice");

    const home = await call("/", { cookie });
    assert.equal(home.status, 200);
    assert.match(home.text, /你好/);

    const logout = await call("/api/auth/logout", { method: "POST", cookie });
    assert.equal(logout.status, 200);
    assert.match(logout.setCookies[0], /Max-Age=0/);

    const afterLogout = await call("/api/auth/me", { cookie });
    assert.equal(afterLogout.status, 401);
    assert.equal(afterLogout.json.error.code, "unauthenticated");
  });

  test("supports the no-JavaScript form login flow", async () => {
    const res = await call("/login", {
      method: "POST",
      form: new URLSearchParams({ username: "alice", password: ALICE_PASSWORD }),
    });
    assert.equal(res.status, 303);
    assert.equal(res.headers.get("location"), "/");
    assert.match(res.setCookies[0], /HttpOnly/);
  });

  test("blocks brute force after 5 failures and writes an audit row", async () => {
    const reg = await call("/api/auth/register", {
      method: "POST",
      json: { inviteCode: inviteB.code, username: "bob", password: BOB_PASSWORD },
    });
    assert.equal(reg.status, 201);

    for (let i = 1; i <= 5; i += 1) {
      const res = await call("/api/auth/login", {
        method: "POST",
        json: { username: "bob", password: `wrong-credential-${i}` },
      });
      assert.equal(res.status, 401, `attempt ${i} should be 401`);
      assert.equal(res.json.error.code, "invalid_credentials");
    }

    const blocked = await call("/api/auth/login", {
      method: "POST",
      json: { username: "bob", password: `wrong-credential-6` },
    });
    assert.equal(blocked.status, 429);
    assert.equal(blocked.json.error.code, "rate_limited");
    assert.ok(Number(blocked.headers.get("retry-after")) > 0);

    // 锁定期内即使密码正确也被拦，避免暴力破解靠「偶尔猜中」绕过。
    const correctWhileLocked = await call("/api/auth/login", {
      method: "POST",
      json: { username: "bob", password: BOB_PASSWORD },
    });
    assert.equal(correctWhileLocked.status, 429);

    const audit = await pool.query("SELECT count(*)::int AS n FROM audit_log WHERE action = 'auth.login_blocked'");
    assert.ok(audit.rows[0].n >= 1);
  });

  test("rejects cross-origin POSTs (CSRF defence in depth)", async () => {
    const res = await call("/api/auth/login", {
      method: "POST",
      origin: "https://evil.example",
      json: { username: "alice", password: ALICE_PASSWORD },
    });
    assert.equal(res.status, 403);
    assert.equal(res.json.error.code, "forbidden");
  });

  test("does not reveal account state without a valid password", async () => {
    const reg = await call("/api/auth/register", {
      method: "POST",
      json: { inviteCode: inviteC.code, username: "carol", password: CAROL_PASSWORD },
    });
    assert.equal(reg.status, 201);
    await pool.query("UPDATE users SET status = 'disabled' WHERE username = 'carol'");

    const wrong = await call("/api/auth/login", {
      method: "POST",
      json: { username: "carol", password: "not-carol-credential" },
    });
    assert.equal(wrong.status, 401);

    const right = await call("/api/auth/login", {
      method: "POST",
      json: { username: "carol", password: CAROL_PASSWORD },
    });
    assert.equal(right.status, 403);
    assert.equal(right.json.error.code, "account_disabled");
  });

  test("sets the Secure flag when the deployment enables it", async () => {
    const secureConfig = loadConfig({
      YX_DATABASE_URL: TEST_DB,
      YX_PUBLIC_BASE_URL: "https://spawner.example.com",
      YX_SESSION_SECRET: SECRET,
      YX_TENANT_TOKEN_SECRET: "h".repeat(48), // 测试夹具，不是凭据
      YX_COOKIE_SECURE: "true",
      NODE_ENV: "production",
      YX_GATEWAY_MODE: "real",
      YX_INSTANCE_NETWORK: "tenant-net",
      YX_REDIS_URL: "redis://redis:6379/0",
      YX_LITELLM_DATABASE_URL: "postgres://litellm@litellm-pg:5432/litellm",
      LITELLM_MASTER_KEY: `sk-${"t".repeat(40)}`, // 测试夹具，不是凭据
      YX_PLATFORM_CONFIG_TOKEN: "p".repeat(64), // 测试夹具
      // 工作包 2-2：生产形态必须有 docker-api-proxy 通道配置。
      YX_DOCKER_PROXY_URL: "http://docker-api-proxy:2375",
    });
    const secureApp = createApp({ config: secureConfig, pool });
    await new Promise((resolve) => secureApp.server.listen(0, "127.0.0.1", resolve));
    const secureBase = `http://127.0.0.1:${secureApp.server.address().port}`;
    try {
      const invite = await createInvite(pool, { note: "secure cookie" });
      const response = await fetch(`${secureBase}/api/auth/register`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          inviteCode: invite.code,
          username: "secureuser",
          password: "longrandomphrase123456",
        }),
      });
      assert.equal(response.status, 201);
      const cookie = response.headers.getSetCookie()[0];
      assert.match(cookie, /Secure/);
      assert.match(cookie, /HttpOnly/);
      assert.match(cookie, /SameSite=Lax/);
      assert.match(response.headers.get("strict-transport-security"), /max-age=31536000/);
    } finally {
      await secureApp.close();
    }
  });

  test("rate-limits registration attempts per IP (invite guessing)", async () => {
    const rlConfig = loadConfig({
      YX_DATABASE_URL: TEST_DB,
      YX_PUBLIC_BASE_URL: "http://127.0.0.1:1",
      YX_SESSION_SECRET: SECRET,
      YX_TENANT_TOKEN_SECRET: "h".repeat(48), // 测试夹具，不是凭据
      YX_COOKIE_SECURE: "false",
      YX_REGISTER_IP_MAX_FAILURES: "3",
      YX_REGISTER_IP_WINDOW_SECONDS: "900",
    });
    const rlApp = createApp({ config: rlConfig, pool });
    await new Promise((resolve) => rlApp.server.listen(0, "127.0.0.1", resolve));
    const rlBase = `http://127.0.0.1:${rlApp.server.address().port}`;
    const attempt = (index) =>
      fetch(`${rlBase}/api/auth/register`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          inviteCode: "YX-AAAA-AAAA-AAAA",
          username: `rluser${index}`,
          password: "longrandomphrase123456",
        }),
      });
    try {
      for (let i = 0; i < 3; i += 1) {
        const response = await attempt(i);
        assert.equal(response.status, 400);
        assert.equal((await response.json()).error.code, "invite_invalid");
      }
      const blocked = await attempt(9);
      assert.equal(blocked.status, 429);
      assert.equal((await blocked.json()).error.code, "rate_limited");
      assert.ok(Number(blocked.headers.get("retry-after")) > 0);
    } finally {
      await rlApp.close();
    }
  });

  test("does not echo SQL-ish usernames and rejects them as invalid", async () => {
    const res = await call("/api/auth/register", {
      method: "POST",
      json: { inviteCode: "YX-AAAA-AAAA-AAAA", username: "admin'--", password: "whatever-strong-cred" },
    });
    assert.equal(res.status, 400);
    assert.equal(res.json.error.code, "invalid_request");
    assert.ok(!res.text.includes("SQL"));
  });
});
