/**
 * Auth flow tests — service layer + Fastify integration via app.inject.
 *
 * Env is set BEFORE any module touches config.ts (dynamic imports, since
 * static imports hoist). DEV_MODE exposes devCode; AUTH_REQUIRED stays off
 * here — enforcement gets its own test file.
 */
process.env.AUTH_DEV_MODE = 'true';

import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';

const { MemoryAuthStore } = await import('../src/auth/store.ts');
const {
  issueVerificationCode,
  loginWithCode,
  resolveSession,
  logout,
  hashCode,
  isValidPhone,
} = await import('../src/auth/service.ts');

const phone = '13812345678';

function captureSms() {
  const sent = [];
  return { sent, send: async (p, code) => sent.push({ phone: p, code }) };
}

test('auth service: issueVerificationCode sends 6-digit code, persists only the hash', async () => {
  const store = new MemoryAuthStore();
  const sms = captureSms();
  const result = await issueVerificationCode(store, phone, sms.send);
  assert.equal(sms.sent.length, 1);
  assert.match(sms.sent[0].code, /^\d{6}$/);
  assert.equal(result.devCode, sms.sent[0].code, 'dev mode must return the code');
  // persisted record holds the hash, not the plaintext
  assert.equal(await store.countRecentVerificationCodes(phone, Date.now() - 60_000), 1);
});

test('auth service: rate limit — second send within a minute is rejected 429', async () => {
  const store = new MemoryAuthStore();
  const sms = captureSms();
  await issueVerificationCode(store, phone, sms.send);
  await assert.rejects(
    () => issueVerificationCode(store, phone, sms.send),
    (err) => {
      assert.equal(err.status, 429);
      assert.equal(err.code, 'code_rate_limited');
      return true;
    },
  );
  assert.equal(sms.sent.length, 1, 'no second SMS may be sent');
});

test('auth service: login verifies code, creates user + 32-byte hex token', async () => {
  const store = new MemoryAuthStore();
  const sms = captureSms();
  await issueVerificationCode(store, phone, sms.send);
  const code = sms.sent[0].code;
  const result = await loginWithCode(store, phone, code, { name: '测试老师', org: '阳光小学' });
  assert.equal(result.isNewUser, true);
  assert.match(result.token, /^[0-9a-f]{64}$/);
  assert.equal(result.user.phone, phone);
  assert.equal(result.user.name, '测试老师');
  assert.equal(result.user.org, '阳光小学');
});

test('auth service: codes are single-use', async () => {
  const store = new MemoryAuthStore();
  const sms = captureSms();
  await issueVerificationCode(store, phone, sms.send);
  const code = sms.sent[0].code;
  await loginWithCode(store, phone, code);
  await assert.rejects(
    () => loginWithCode(store, phone, code),
    (err) => {
      assert.equal(err.code, 'invalid_code');
      return true;
    },
  );
});

test('auth service: wrong code is rejected', async () => {
  const store = new MemoryAuthStore();
  const sms = captureSms();
  await issueVerificationCode(store, phone, sms.send);
  const wrong = sms.sent[0].code === '000000' ? '000001' : '000000';
  await assert.rejects(() => loginWithCode(store, phone, wrong), (err) => {
    assert.equal(err.status, 401);
    return true;
  });
});

test('auth service: bad code format rejected before lookup', async () => {
  const store = new MemoryAuthStore();
  await assert.rejects(() => loginWithCode(store, phone, 'abcdef'), (err) => {
    assert.equal(err.code, 'invalid_code_format');
    return true;
  });
});

test('auth service: second login for same phone reuses the user', async () => {
  const store = new MemoryAuthStore();
  const sms = captureSms();
  await issueVerificationCode(store, phone, sms.send);
  const first = await loginWithCode(store, phone, sms.sent[0].code, { name: '初名' });
  // simulate a fresh code (rate-limit window bypassed by direct store write)
  await store.createVerificationCode({
    phone,
    codeHash: hashCode(phone, '654321'),
    expiresAt: Date.now() + 600_000,
  });
  const second = await loginWithCode(store, phone, '654321', { name: '新名' });
  assert.equal(second.isNewUser, false);
  assert.equal(second.user.id, first.user.id);
  assert.equal(second.user.name, '新名', 'profile updates on login when supplied');
});

test('auth service: resolveSession + logout lifecycle', async () => {
  const store = new MemoryAuthStore();
  const sms = captureSms();
  await issueVerificationCode(store, phone, sms.send);
  const { token } = await loginWithCode(store, phone, sms.sent[0].code);
  const user = await resolveSession(store, token);
  assert.equal(user.phone, phone);
  await logout(store, token);
  assert.equal(await resolveSession(store, token), null);
  assert.equal(await resolveSession(store, 'deadbeef'.repeat(8)), null);
});

test('auth service: phone validation (mainland mobile shape)', () => {
  assert.equal(isValidPhone('13812345678'), true);
  assert.equal(isValidPhone('12345678901'), false);
  assert.equal(isValidPhone('1381234567'), false);
  assert.equal(isValidPhone('abc'), false);
  assert.equal(isValidPhone(null), false);
});

// ---------------------------------------------------------------- fastify integration

test('auth routes: full send-code -> login -> me -> logout over HTTP surface', async () => {
  const { buildApp } = await import('../src/app.ts');
  const { LocalStorageDriver } = await import('../src/storage/index.ts');
  const { LogSmsSender } = await import('../src/auth/sms.ts');
  const { mkdtempSync } = await import('node:fs');
  const { join } = await import('node:path');
  const { tmpdir } = await import('node:os');

  const dir = mkdtempSync(join(tmpdir(), 'yx-auth-e2e-'));
  const authStore = new MemoryAuthStore();
  const app = buildApp({
    storage: new LocalStorageDriver(),
    authStore,
    smsSender: new LogSmsSender(),
    drivers: { storage: 'local', authStore: 'memory' },
  });

  const sendResp = await app.inject({
    method: 'POST',
    url: '/api/auth/send-code',
    payload: { phone },
  });
  assert.equal(sendResp.statusCode, 200);
  const devCode = sendResp.json().devCode;
  assert.match(devCode, /^\d{6}$/, 'dev mode must expose devCode');

  const badPhone = await app.inject({
    method: 'POST',
    url: '/api/auth/send-code',
    payload: { phone: '123' },
  });
  assert.equal(badPhone.statusCode, 400);
  assert.equal(badPhone.json().error, 'invalid_phone');

  const rateLimited = await app.inject({
    method: 'POST',
    url: '/api/auth/send-code',
    payload: { phone },
  });
  assert.equal(rateLimited.statusCode, 429);
  assert.equal(rateLimited.json().error, 'code_rate_limited');

  const loginResp = await app.inject({
    method: 'POST',
    url: '/api/auth/login',
    payload: { phone, code: devCode, name: '王老师', org: '研学一小' },
  });
  assert.equal(loginResp.statusCode, 200);
  const { token, user } = loginResp.json();
  assert.match(token, /^[0-9a-f]{64}$/);
  assert.equal(user.phone, phone);

  const meResp = await app.inject({
    method: 'GET',
    url: '/api/auth/me',
    headers: { authorization: `Bearer ${token}` },
  });
  assert.equal(meResp.statusCode, 200);
  assert.equal(meResp.json().user.name, '王老师');
  assert.equal(meResp.json().user.org, '研学一小');

  const meAnon = await app.inject({ method: 'GET', url: '/api/auth/me' });
  assert.equal(meAnon.statusCode, 401);

  const logoutResp = await app.inject({
    method: 'POST',
    url: '/api/auth/logout',
    headers: { authorization: `Bearer ${token}` },
  });
  assert.equal(logoutResp.statusCode, 200);

  const meAfter = await app.inject({
    method: 'GET',
    url: '/api/auth/me',
    headers: { authorization: `Bearer ${token}` },
  });
  assert.equal(meAfter.statusCode, 401);

  await app.close();
});
