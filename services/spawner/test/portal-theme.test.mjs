/**
 * 门户水墨主题：默认玻璃蓝保持原样；?theme=ink 与 X-Portal-Theme: ink
 * 切换登录 / 账户入口页。单元测试不连库；HTTP 用例需要 YX_TEST_DATABASE_URL。
 */
import { test, describe, before, after } from "node:test";
import assert from "node:assert/strict";

const {
  PortalTheme,
  renderHomePage,
  renderLoginPage,
  renderPrivacyPage,
  renderRegisterPage,
} = await import("../src/http/pages.ts");

const USER = {
  userId: "u_theme",
  username: "inkuser",
  displayName: "墨客",
  role: "user",
  tenantId: "t_theme",
};

const INSTANCE = { status: "none", ready: false, url: null, host: null };
const RUNNING = {
  status: "ready",
  ready: true,
  url: "http://inkuser.instances.localhost:18080",
  host: "inkuser.instances.localhost",
};

describe("PortalTheme", () => {
  test("defaults when neither query nor header asks for ink", () => {
    const url = new URL("http://local/login");
    assert.equal(PortalTheme.fromRequest({ headers: {}, url: "/login" }, url), "default");
    assert.equal(PortalTheme.fromRequest({ headers: { "x-portal-theme": "glass" } }, url), "default");
    assert.equal(PortalTheme.href("/login", "default"), "/login");
    assert.equal(PortalTheme.href("/privacy", "default"), "/privacy");
    assert.equal(PortalTheme.fromForm(new URLSearchParams("theme=ink")), "ink");
    assert.equal(PortalTheme.enterWorkbenchHref(RUNNING.url, "default"), RUNNING.url);
  });

  test("reads theme=ink from the query string", () => {
    const url = new URL("http://local/login?theme=ink");
    assert.equal(PortalTheme.fromRequest({ headers: {} }, url), "ink");
    assert.equal(PortalTheme.href("/register", "ink"), "/register?theme=ink");
    assert.equal(PortalTheme.href("/login?error=invalid_credentials", "ink"), "/login?error=invalid_credentials&theme=ink");
    assert.equal(PortalTheme.enterWorkbenchHref(RUNNING.url, "ink"), "/ink/");
  });

  test("reads X-Portal-Theme: ink when the query is absent", () => {
    const url = new URL("http://local/login");
    assert.equal(PortalTheme.fromRequest({ headers: { "x-portal-theme": "ink" } }, url), "ink");
    assert.equal(PortalTheme.fromRequest({ headers: { "x-portal-theme": "INK" } }, url), "ink");
  });
});

describe("portal pages keep default markup unless ink is requested", () => {
  test("default login and home pages keep glass theme and unthemed entry links", () => {
    const login = renderLoginPage({ nonce: "abc" });
    assert.match(login, /<html lang="zh-CN">/);
    assert.doesNotMatch(login, /data-theme="ink"/);
    assert.match(login, /theme-color" content="#eef3fa"/);
    assert.match(login, /action="\/login"/);
    assert.match(login, /href="\/register"/);
    assert.match(login, /href="\/privacy"/);
    assert.doesNotMatch(login, /theme=ink/);
    assert.doesNotMatch(login, /name="theme"/);

    const home = renderHomePage(USER, INSTANCE, null);
    assert.match(home, /<html lang="zh-CN">/);
    assert.doesNotMatch(home, /data-theme="ink"/);
    assert.match(home, /href="\/privacy"/);
    assert.match(home, /action="\/logout"/);
    assert.match(home, /href="\/account\/delete"/);
    assert.doesNotMatch(home, /theme=ink/);
  });

  test("ink login, register, privacy, and home pages mark the theme and keep entry links", () => {
    const login = renderLoginPage({ nonce: "abc", theme: "ink" });
    assert.match(login, /<html lang="zh-CN" data-theme="ink">/);
    assert.match(login, /theme-color" content="#f6f3eb"/);
    assert.match(login, /action="\/login\?theme=ink"/);
    assert.match(login, /name="theme" value="ink"/);
    assert.match(login, /href="\/register\?theme=ink"/);
    assert.match(login, /href="\/privacy\?theme=ink"/);
    assert.match(login, /html\[data-theme="ink"\] \.notice/);

    const register = renderRegisterPage({ nonce: "abc", theme: "ink" });
    assert.match(register, /data-theme="ink"/);
    assert.match(register, /href="\/login\?theme=ink"/);

    const privacy = renderPrivacyPage("ink");
    assert.match(privacy, /data-theme="ink"/);
    assert.match(privacy, /href="\/login\?theme=ink"/);

    const home = renderHomePage(USER, INSTANCE, null, "ink");
    assert.match(home, /data-theme="ink"/);
    assert.match(home, /href="\/privacy\?theme=ink"/);
    assert.match(home, /action="\/logout\?theme=ink"/);
    assert.match(home, /href="\/account\/delete\?theme=ink"/);
    assert.match(home, /action="\/instance\/ensure\?theme=ink"/);

    const runningHome = renderHomePage(USER, RUNNING, null, "ink");
    assert.match(runningHome, /id="enter-workbench"/);
    assert.match(runningHome, /href="\/ink\/"/);
    assert.doesNotMatch(runningHome, new RegExp(`id="enter-workbench"[^>]*href="${RUNNING.url}"`));

    const defaultRunning = renderHomePage(USER, RUNNING, null);
    assert.match(defaultRunning, new RegExp(`href="${RUNNING.url}" id="enter-workbench"`));
    assert.doesNotMatch(defaultRunning, /href="\/ink\/"/);
  });
});

const TEST_DB = process.env.YX_TEST_DATABASE_URL;
const describeDb = TEST_DB ? describe : describe.skip;

describeDb("portal theme HTTP", () => {
  let pool;
  let app;
  let baseUrl;

  before(async () => {
    const { loadConfig } = await import("../src/config.ts");
    const { createPool } = await import("../src/db.ts");
    const { runMigrations } = await import("../src/migrate.ts");
    const { createApp } = await import("../src/http/app.ts");
    const config = loadConfig({
      YX_DATABASE_URL: TEST_DB,
      YX_PUBLIC_BASE_URL: "http://127.0.0.1:1",
      YX_SESSION_SECRET: "i".repeat(48),
      YX_TENANT_TOKEN_SECRET: "h".repeat(48),
      YX_COOKIE_SECURE: "false",
      YX_SPAWNER_PORT: "8081",
    });
    pool = createPool(config);
    await runMigrations(pool);
    app = createApp({
      config,
      pool,
      instances: {
        async getInstance() {
          return { status: "ready", host: RUNNING.host };
        },
        publicAuthority(host) {
          return `${host}:18080`;
        },
      },
    });
    await new Promise((resolve) => app.server.listen(0, "127.0.0.1", resolve));
    baseUrl = `http://127.0.0.1:${app.server.address().port}`;
  });

  after(async () => {
    if (app) await app.close();
    if (pool) await pool.end();
  });

  async function get(path, headers = {}) {
    const response = await fetch(`${baseUrl}${path}`, { headers, redirect: "manual" });
    return {
      status: response.status,
      headers: response.headers,
      setCookies: response.headers.getSetCookie(),
      text: await response.text(),
    };
  }

  async function postLogin(path, body, headers = {}) {
    const response = await fetch(`${baseUrl}${path}`, {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded", ...headers },
      body: new URLSearchParams(body).toString(),
      redirect: "manual",
    });
    return {
      status: response.status,
      location: response.headers.get("location"),
      text: await response.text(),
    };
  }

  test("GET /login stays on the default glass theme without query or header", async () => {
    const res = await get("/login");
    assert.equal(res.status, 200);
    assert.match(res.text, /<html lang="zh-CN">/);
    assert.doesNotMatch(res.text, /data-theme="ink"/);
    assert.match(res.text, /href="\/register"/);
    assert.match(res.text, /href="\/privacy"/);
    assert.doesNotMatch(res.text, /theme=ink/);
  });

  test("GET /login?theme=ink renders ink markup and themed entry links", async () => {
    const res = await get("/login?theme=ink");
    assert.equal(res.status, 200);
    assert.match(res.text, /data-theme="ink"/);
    assert.match(res.text, /href="\/register\?theme=ink"/);
    assert.match(res.text, /href="\/privacy\?theme=ink"/);
    assert.match(res.text, /action="\/login\?theme=ink"/);
  });

  test("GET /login with X-Portal-Theme: ink renders ink markup and themed entry links", async () => {
    const res = await get("/login", { "x-portal-theme": "ink" });
    assert.equal(res.status, 200);
    assert.match(res.text, /data-theme="ink"/);
    assert.match(res.text, /href="\/register\?theme=ink"/);
    assert.match(res.text, /href="\/privacy\?theme=ink"/);
  });

  test("GET / redirects anonymous users to login and preserves ink theme", async () => {
    const plain = await get("/");
    assert.equal(plain.status, 303);
    assert.equal(plain.headers.get("location"), "/login");

    const query = await get("/?theme=ink");
    assert.equal(query.status, 303);
    assert.equal(query.headers.get("location"), "/login?theme=ink");

    const header = await get("/", { "x-portal-theme": "ink" });
    assert.equal(header.status, 303);
    assert.equal(header.headers.get("location"), "/login?theme=ink");
  });

  test("POST /login keeps ink theme on credential failure", async () => {
    const bad = { username: "nobody", password: "wrong-password" };

    const plain = await postLogin("/login", bad);
    assert.equal(plain.status, 303);
    assert.equal(plain.location, "/login?error=invalid_credentials");

    const query = await postLogin("/login?theme=ink", bad);
    assert.equal(query.status, 303);
    assert.equal(query.location, "/login?error=invalid_credentials&theme=ink");

    const header = await postLogin("/login", bad, { "x-portal-theme": "ink" });
    assert.equal(header.status, 303);
    assert.equal(header.location, "/login?error=invalid_credentials&theme=ink");

    const form = await postLogin("/login", { ...bad, theme: "ink" });
    assert.equal(form.status, 303);
    assert.equal(form.location, "/login?error=invalid_credentials&theme=ink");

    const retry = await get(query.location);
    assert.equal(retry.status, 200);
    assert.match(retry.text, /data-theme="ink"/);
    assert.match(retry.text, /账号或密码不正确/);
  });

  test("GET / enter-workbench stays on the instance URL by default and uses /ink/ in ink mode", async () => {
    const { createInvite } = await import("../src/auth/invites.ts");
    const invite = await createInvite(pool, { note: "ink-theme" });
    const username = `ink${Date.now().toString(36)}`;
    const registered = await fetch(`${baseUrl}/api/auth/register`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        inviteCode: invite.code,
        username,
        password: "portal-theme-fixture",
        displayName: "墨客",
      }),
    });
    assert.equal(registered.status, 201);
    const cookie = (registered.headers.getSetCookie()[0] ?? "").split(";")[0];
    assert.match(cookie, /yx_session=/);

    const plain = await get("/", { cookie });
    assert.equal(plain.status, 200);
    assert.match(plain.text, new RegExp(`href="${RUNNING.url}" id="enter-workbench"`));
    assert.doesNotMatch(plain.text, /href="\/ink\/"/);

    const ink = await get("/?theme=ink", { cookie });
    assert.equal(ink.status, 200);
    assert.match(ink.text, /data-theme="ink"/);
    assert.match(ink.text, /id="enter-workbench"/);
    assert.match(ink.text, /href="\/ink\/"/);

    const header = await get("/", { cookie, "x-portal-theme": "ink" });
    assert.equal(header.status, 200);
    assert.match(header.text, /href="\/ink\/"/);

    const success = await postLogin("/login?theme=ink", {
      username,
      password: "portal-theme-fixture",
    });
    assert.equal(success.status, 303);
    assert.equal(success.location, "/?theme=ink");
  });
});
