/**
 * Project deletion under AUTH_REQUIRED — separate file because config.ts reads
 * env at import time and node:test isolates files into processes.
 *
 * Verifies: anonymous callers are turned away by the protected-route gate, a
 * foreign owner sees the same 404 as a missing id (no existence leak), and the
 * owner's delete is permanent.
 */
process.env.AUTH_REQUIRED = 'true';
process.env.AUTH_DEV_MODE = 'true';

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';

const { buildApp } = await import('../src/app.ts');
const { JsonlProjectStore } = await import('../src/projects/store.ts');
const { MemoryAuthStore } = await import('../src/auth/store.ts');
const { LocalStorageDriver } = await import('../src/storage/index.ts');
const { LogSmsSender } = await import('../src/auth/sms.ts');

function freshApp() {
  const dir = mkdtempSync(join(tmpdir(), 'yxprojauth-'));
  const app = buildApp({
    storage: new LocalStorageDriver(),
    authStore: new MemoryAuthStore(),
    smsSender: new LogSmsSender(),
    drivers: { storage: 'local', authStore: 'memory' },
    projectStore: new JsonlProjectStore(join(dir, 'projects.jsonl')),
  });
  return app;
}

async function loginUser(app, phone, name) {
  const send = await app.inject({ method: 'POST', url: '/api/auth/send-code', payload: { phone } });
  const { devCode } = send.json();
  const login = await app.inject({ method: 'POST', url: '/api/auth/login', payload: { phone, code: devCode, name } });
  assert.equal(login.statusCode, 200);
  return login.json();
}

const bearer = (token) => ({ authorization: `Bearer ${token}` });

test('projects delete: auth required, foreign owner is 404, owner delete is permanent', async () => {
  const app = freshApp();
  const alice = await loginUser(app, '13800000101', 'Alice');
  const bob = await loginUser(app, '13800000102', 'Bob');

  const created = await app.inject({
    method: 'POST',
    url: '/api/projects',
    headers: bearer(alice.token),
    payload: { name: '湿地观鸟研学营' },
  });
  assert.equal(created.statusCode, 201);
  const id = created.json().project.projectId;

  const anonymous = await app.inject({ method: 'DELETE', url: `/api/projects/${id}` });
  assert.equal(anonymous.statusCode, 401);
  assert.equal(anonymous.json().error, 'auth_required');

  const foreign = await app.inject({ method: 'DELETE', url: `/api/projects/${id}`, headers: bearer(bob.token) });
  assert.equal(foreign.statusCode, 404);
  assert.equal(foreign.json().error, 'project_not_found');

  const stillThere = await app.inject({ method: 'GET', url: `/api/projects/${id}`, headers: bearer(alice.token) });
  assert.equal(stillThere.statusCode, 200, 'a refused delete must not touch the record');

  const own = await app.inject({ method: 'DELETE', url: `/api/projects/${id}`, headers: bearer(alice.token) });
  assert.equal(own.statusCode, 200);
  const gone = await app.inject({ method: 'GET', url: `/api/projects/${id}`, headers: bearer(alice.token) });
  assert.equal(gone.statusCode, 404);
  await app.close();
});
