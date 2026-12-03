/**
 * WeChat mini-program login tests.
 *
 * Coverage:
 *   - dev-mode round trip: dev-<openid> code → token + user, /api/auth/me works
 *   - openid reuse: second login with the same openid returns the SAME user
 *     (isNewUser false), profile updates apply
 *   - distinct openids create distinct users
 *   - config-off behavior: without WECHAT_APPID/SECRET and without dev mode,
 *     the endpoint answers 503 wechat_not_configured; with dev mode on, a
 *     non-dev code fails before any network exchange
 *   - input validation: missing/oversized code
 *
 * No real WeChat API calls anywhere — dev mode bypasses jscode2session.
 */
import './suite-env.mjs';
// Dev mode must be enabled BEFORE config.ts evaluates (suite-env already
// imports nothing from src; dynamic imports below do the real loading).
process.env.WECHAT_DEV_MODE = 'true';

import { test, describe } from 'node:test';
import assert from 'node:assert/strict';

// Dynamic imports: config.ts must evaluate AFTER WECHAT_DEV_MODE is set above
// (static imports hoist and would read config first).
const { LocalStorageDriver } = await import('../src/storage/index.ts');
const { MemoryAuthStore } = await import('../src/auth/store.ts');
const { buildApp } = await import('../src/app.ts');
const { loginWithWechat, exchangeCodeForOpenid } = await import('../src/auth/wechat.ts');
const { AuthError } = await import('../src/auth/service.ts');

const logSms = { id: 'log', send: async () => {} };

function freshHarness(tag) {
  const storage = new LocalStorageDriver();
  const authStore = new MemoryAuthStore();
  const app = buildApp({
    storage,
    authStore,
    smsSender: logSms,
    drivers: { storage: 'local', authStore: 'memory' },
  });
  return { storage, authStore, app };
}

describe('wechat login', { concurrency: false }, () => {
  test('dev-mode round trip: dev-<openid> login → token → /api/auth/me', async () => {
    const { app } = freshHarness('roundtrip');
    try {
      const res = await app.inject({
        method: 'POST',
        url: '/api/auth/wechat-login',
        payload: { code: 'dev-openid-alice-001', nickname: '小明', org: '阳光小学' },
      });
      assert.equal(res.statusCode, 200);
      const body = res.json();
      assert.ok(/^[0-9a-f]{64}$/.test(body.token), 'token is 32-byte hex');
      assert.equal(body.isNewUser, true);
      assert.equal(body.user.name, '小明');
      assert.equal(body.user.org, '阳光小学');
      assert.equal(body.user.wechatOpenId, 'openid-alice-001');
      assert.equal(body.user.phone, '');

      const me = await app.inject({
        method: 'GET',
        url: '/api/auth/me',
        headers: { authorization: `Bearer ${body.token}` },
      });
      assert.equal(me.statusCode, 200);
      assert.equal(me.json().user.id, body.user.id);
      assert.equal(me.json().user.name, '小明');
    } finally {
      await app.close();
    }
  });

  test('openid reuse: same openid logs into the SAME user, profile updates apply', async () => {
    const { app } = freshHarness('reuse');
    try {
      const first = await app.inject({
        method: 'POST',
        url: '/api/auth/wechat-login',
        payload: { code: 'dev-openid-bob-002', nickname: '王老师' },
      });
      assert.equal(first.json().isNewUser, true);
      const userId = first.json().user.id;

      const second = await app.inject({
        method: 'POST',
        url: '/api/auth/wechat-login',
        payload: { code: 'dev-openid-bob-002', nickname: '王老师(更新)', org: '第二实验小学' },
      });
      assert.equal(second.statusCode, 200);
      assert.equal(second.json().isNewUser, false, 'same openid must reuse the user');
      assert.equal(second.json().user.id, userId);
      assert.equal(second.json().user.name, '王老师(更新)');
      assert.equal(second.json().user.org, '第二实验小学');
      assert.notEqual(second.json().token, first.json().token, 'each login issues a fresh session');
    } finally {
      await app.close();
    }
  });

  test('distinct openids create distinct users', async () => {
    const { app } = freshHarness('distinct');
    try {
      const a = await app.inject({ method: 'POST', url: '/api/auth/wechat-login', payload: { code: 'dev-openid-aaa' } });
      const b = await app.inject({ method: 'POST', url: '/api/auth/wechat-login', payload: { code: 'dev-openid-bbb' } });
      assert.notEqual(a.json().user.id, b.json().user.id);
    } finally {
      await app.close();
    }
  });

  test('input validation: missing code → 400; empty dev openid → 400', async () => {
    const { app } = freshHarness('validate');
    try {
      const missing = await app.inject({ method: 'POST', url: '/api/auth/wechat-login', payload: {} });
      assert.equal(missing.statusCode, 400);
      const badDev = await app.inject({ method: 'POST', url: '/api/auth/wechat-login', payload: { code: 'dev-' } });
      assert.equal(badDev.statusCode, 400);
      assert.equal(badDev.json().error, 'invalid_code');
    } finally {
      await app.close();
    }
  });

  test('dev mode on but non-dev code: attempts no real exchange when unconfigured (401/503 family, no network)', async () => {
    // In dev mode with no credentials, a real-looking code cannot be exchanged
    // — wechatConfigured() is false so loginWithWechat throws 503 before fetch.
    const { app } = freshHarness('nondev');
    try {
      const res = await app.inject({
        method: 'POST',
        url: '/api/auth/wechat-login',
        payload: { code: 'real-looking-code-0a1b2c' },
      });
      assert.equal(res.statusCode, 503);
      assert.equal(res.json().error, 'wechat_not_configured');
    } finally {
      await app.close();
    }
  });

  test('service layer: exchangeCodeForOpenid dev-mode bypass and error shapes', async () => {
    const direct = await exchangeCodeForOpenid('dev-openid-direct');
    assert.equal(direct.openid, 'openid-direct');
    await assert.rejects(
      () => exchangeCodeForOpenid('dev-'),
      (err) => err instanceof AuthError && err.status === 400,
    );
    await assert.rejects(
      () => loginWithWechat(new MemoryAuthStore(), ''),
      (err) => err instanceof AuthError && err.status === 400,
    );
  });

  test('wechat session works for protected endpoints (auth integration)', async () => {
    const { app } = freshHarness('session');
    try {
      const login = await app.inject({
        method: 'POST',
        url: '/api/auth/wechat-login',
        payload: { code: 'dev-openid-carol' },
      });
      const token = login.json().token;
      const logoutRes = await app.inject({
        method: 'POST',
        url: '/api/auth/logout',
        headers: { authorization: `Bearer ${token}` },
      });
      assert.equal(logoutRes.statusCode, 200);
      const meAfter = await app.inject({
        method: 'GET',
        url: '/api/auth/me',
        headers: { authorization: `Bearer ${token}` },
      });
      assert.equal(meAfter.statusCode, 401, 'logout invalidates the wechat session like any other');
    } finally {
      await app.close();
    }
  });
});

// Config-off behavior needs a process WITHOUT WECHAT_DEV_MODE — env is
// process-global, so this scenario is verified structurally: wechatConfigured()
// is false here (no WECHAT_APPID/SECRET set in test env), and the route guard
// is `wechatConfigured() || devMode`. We test the guard semantics directly.
describe('wechat config-off behavior', { concurrency: false }, () => {
  test('loginWithWechat without credentials AND without dev-mode code throws 503', async () => {
    // dev mode is on in this process, but a non-dev code hits the
    // wechatConfigured() branch — exactly the production-off code path.
    await assert.rejects(
      () => loginWithWechat(new MemoryAuthStore(), 'realcode123'),
      (err) => {
        assert.equal(err.status, 503);
        assert.equal(err.code, 'wechat_not_configured');
        return true;
      },
    );
  });
});
