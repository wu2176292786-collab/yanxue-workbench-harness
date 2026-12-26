/**
 * AUTH_REQUIRED enforcement tests — separate file because config.ts reads
 * env at import time and node:test isolates files into processes.
 *
 * Verifies: project/plan endpoints reject anonymous callers when enforcement
 * is on, public endpoints stay open, projects carry userId, cross-user access
 * is invisible (404, not 403 — no existence leak), and retired generation
 * endpoints are gone.
 */
process.env.AUTH_REQUIRED = 'true';
process.env.AUTH_DEV_MODE = 'true';

import './suite-env.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';

const { buildApp } = await import('../src/app.ts');
const { JsonlProjectStore } = await import('../src/projects/store.ts');
const { MemoryAuthStore } = await import('../src/auth/store.ts');
const { LocalStorageDriver } = await import('../src/storage/index.ts');
const { LogSmsSender } = await import('../src/auth/sms.ts');
const { mkdtempSync } = await import('node:fs');
const { join } = await import('node:path');
const { tmpdir } = await import('node:os');

async function freshApp() {
  const dir = mkdtempSync(join(tmpdir(), 'yx-authreq-'));
  return buildApp({
    projectStore: new JsonlProjectStore(join(dir, 'projects.jsonl')),
    storage: new LocalStorageDriver(),
    authStore: new MemoryAuthStore(),
    smsSender: new LogSmsSender(),
    drivers: { storage: 'local', authStore: 'memory' },
  });
}

async function loginUser(app, phone, name) {
  const send = await app.inject({ method: 'POST', url: '/api/auth/send-code', payload: { phone } });
  const { devCode } = send.json();
  const login = await app.inject({ method: 'POST', url: '/api/auth/login', payload: { phone, code: devCode, name } });
  return login.json();
}

test('enforcement: project endpoints reject anonymous callers with 401 auth_required', async () => {
  const app = await freshApp();
  for (const [method, url] of [
    ['GET', '/api/projects'],
    ['POST', '/api/projects'],
    ['GET', '/api/projects/p_whatever'],
    ['POST', '/api/projects/p_whatever/archive'],
    ['GET', '/api/plans/parse-status'],
    ['POST', '/api/plans/parse'],
  ]) {
    const resp = await app.inject({ method, url, ...(method === 'POST' ? { payload: {} } : {}) });
    assert.equal(resp.statusCode, 401, `${method} ${url} must be protected`);
    assert.equal(resp.json().error, 'auth_required');
  }
  await app.close();
});

test('enforcement: public data endpoints stay open', async () => {
  const app = await freshApp();
  for (const [method, url] of [
    ['GET', '/api/health'],
    ['GET', '/api/materials'],
    ['GET', '/api/templates'],
    ['POST', '/api/auth/send-code'],
  ]) {
    const resp = await app.inject({ method, url, ...(method === 'POST' ? { payload: { phone: '13812345678' } } : {}) });
    assert.notEqual(resp.statusCode, 401, `${method} ${url} must stay public`);
  }
  await app.close();
});

test('enforcement: project creation with a valid token stamps userId', async () => {
  const app = await freshApp();
  const { token, user } = await loginUser(app, '13812345678', '李老师');
  const resp = await app.inject({
    method: 'POST',
    url: '/api/projects',
    headers: { authorization: `Bearer ${token}` },
    payload: { name: '湿地观鸟研学营' },
  });
  assert.equal(resp.statusCode, 201);
  const { project } = resp.json();
  assert.equal(project.userId, user.id, 'project must carry the owner userId');
  const list = await app.inject({ method: 'GET', url: '/api/projects', headers: { authorization: `Bearer ${token}` } });
  assert.equal(list.json().total, 1);
  await app.close();
});

test('enforcement: cross-user project access is invisible (404, no existence leak)', async () => {
  const app = await freshApp();
  const alice = await loginUser(app, '13800000001', '甲');
  const bob = await loginUser(app, '13800000002', '乙');

  const created = await app.inject({
    method: 'POST',
    url: '/api/projects',
    headers: { authorization: `Bearer ${alice.token}` },
    payload: { name: '甲的项目' },
  });
  const { project } = created.json();

  const bobGet = await app.inject({
    method: 'GET',
    url: `/api/projects/${project.projectId}`,
    headers: { authorization: `Bearer ${bob.token}` },
  });
  assert.equal(bobGet.statusCode, 404, "another user's project must not be visible");

  const bobDelete = await app.inject({
    method: 'DELETE',
    url: `/api/projects/${project.projectId}`,
    headers: { authorization: `Bearer ${bob.token}` },
  });
  assert.equal(bobDelete.statusCode, 404);

  const aliceList = await app.inject({ method: 'GET', url: '/api/projects', headers: { authorization: `Bearer ${alice.token}` } });
  assert.equal(aliceList.json().total, 1);

  const bobList = await app.inject({ method: 'GET', url: '/api/projects', headers: { authorization: `Bearer ${bob.token}` } });
  assert.equal(bobList.json().total, 0, 'list must be scoped to the caller');
  await app.close();
});

test('enforcement: invalid token is treated as anonymous', async () => {
  const app = await freshApp();
  const resp = await app.inject({
    method: 'POST',
    url: '/api/projects',
    headers: { authorization: 'Bearer deadbeefdeadbeef' },
    payload: { name: '测试' },
  });
  assert.equal(resp.statusCode, 401);
  await app.close();
});

test('retired generation endpoints are gone (404)', async () => {
  const app = await freshApp();
  for (const [method, url] of [
    ['POST', '/api/generate'],
    ['POST', '/api/edits'],
    ['POST', '/api/upscale'],
    ['POST', '/api/composite'],
    ['GET', '/api/tasks'],
    ['GET', '/api/suites'],
    ['POST', '/api/prompt-preview'],
  ]) {
    const resp = await app.inject({ method, url, ...(method === 'POST' ? { payload: {} } : {}) });
    assert.equal(resp.statusCode, 404, `${method} ${url} must be retired`);
  }
  await app.close();
});
