/**
 * 租户凭据 —— optional（灰度/兼容期）模式。
 *
 * 目标：单机版旧行为不变（无凭据 → legacy/公开路径），同时允许携带租户 JWT
 * 提前按租户隔离。与 required 模式分文件，因为 config.ts 在 import 时读 env。
 */
process.env.TENANT_AUTH_MODE = 'optional';
process.env.TENANT_TOKEN_SECRET = 'test-tenant-secret-0123456789abcdef0123456789';
process.env.AUTH_REQUIRED = 'false';

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createHmac } from 'node:crypto';
import { mkdtempSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';

const DATA_DIR = mkdtempSync(join(tmpdir(), 'yx-tenant-opt-'));
process.env.YX_DATA_DIR = DATA_DIR;

const { buildApp } = await import('../src/app.ts');
const { JsonlProjectStore } = await import('../src/projects/store.ts');
const { MemoryAuthStore } = await import('../src/auth/store.ts');
const { LocalStorageDriver } = await import('../src/storage/index.ts');
const { LogSmsSender } = await import('../src/auth/sms.ts');

const SECRET = process.env.TENANT_TOKEN_SECRET;
const TENANT_A = 't_aaaaaaaaaaaaaaaa';

function b64url(value) {
  return Buffer.from(JSON.stringify(value)).toString('base64url');
}
function signToken(tenantId, secret = SECRET) {
  const now = Math.floor(Date.now() / 1000);
  const head = b64url({ alg: 'HS256', typ: 'JWT' });
  const payload = b64url({
    iss: 'yanxue-spawner',
    aud: 'yanxue-study-backend',
    sub: tenantId,
    iat: now,
    nbf: now,
    exp: now + 3600,
    scope: 'study:read study:write',
  });
  const sig = createHmac('sha256', secret).update(`${head}.${payload}`).digest('base64url');
  return `${head}.${payload}.${sig}`;
}

async function freshApp() {
  const dir = mkdtempSync(join(tmpdir(), 'yx-tenant-opt-app-'));
  const projectStore = new JsonlProjectStore(join(dir, 'projects.jsonl'));
  const app = buildApp({
    projectStore,
    storage: new LocalStorageDriver(),
    authStore: new MemoryAuthStore(),
    smsSender: new LogSmsSender(),
    drivers: { storage: 'local', authStore: 'memory' },
  });
  return { app, projectStore };
}

test('optional：无凭据保持单机版旧行为（公开、无租户字段）', async () => {
  const { app } = await freshApp();
  try {
    const created = await app.inject({ method: 'POST', url: '/api/projects', payload: { name: '单机版项目' } });
    assert.equal(created.statusCode, 201);
    assert.equal(created.json().project.tenantId, null);

    const list = await app.inject({ method: 'GET', url: '/api/projects' });
    assert.equal(list.statusCode, 200);
    assert.equal(list.json().total, 1);
  } finally {
    await app.close();
  }
});

test('optional：携带租户 JWT 时按租户隔离，无凭据行不可见', async () => {
  const { app } = await freshApp();
  try {
    const legacy = await app.inject({ method: 'POST', url: '/api/projects', payload: { name: '旧数据' } });
    assert.equal(legacy.statusCode, 201);

    const tenantCreated = await app.inject({
      method: 'POST',
      url: '/api/projects',
      headers: { authorization: `Bearer ${signToken(TENANT_A)}` },
      payload: { name: '租户项目' },
    });
    assert.equal(tenantCreated.statusCode, 201);
    assert.equal(tenantCreated.json().project.tenantId, TENANT_A);

    const tenantList = await app.inject({
      method: 'GET',
      url: '/api/projects',
      headers: { authorization: `Bearer ${signToken(TENANT_A)}` },
    });
    assert.equal(tenantList.json().total, 1, '租户只看到自己的项目');
    assert.equal(tenantList.json().projects[0].name, '租户项目');

    const legacyList = await app.inject({ method: 'GET', url: '/api/projects' });
    // 纵深防御（2026-12-18）：即使在 optional 模式下，无凭据调用方也只能看到无租户归属的旧数据，不可见租户项目。
    assert.equal(legacyList.json().total, 1, '无凭据不可枚举租户项目');
    assert.equal(legacyList.json().projects[0].name, '旧数据');

    const tenantProjId = tenantCreated.json().project.projectId;
    const anonGetTenant = await app.inject({ method: 'GET', url: `/api/projects/${tenantProjId}` });
    assert.equal(anonGetTenant.statusCode, 404, '无凭据不可直查租户项目');
  } finally {
    await app.close();
  }
});

test('optional：携带了错误签名的 JWT → 401，不静默回落 legacy', async () => {
  const { app } = await freshApp();
  try {
    const resp = await app.inject({
      method: 'GET',
      url: '/api/projects',
      headers: { authorization: `Bearer ${signToken(TENANT_A, 'wrong-secret-wrong-secret-wrong-secret')}` },
    });
    assert.equal(resp.statusCode, 401);
    assert.equal(resp.json().error, 'tenant_credential_invalid');
  } finally {
    await app.close();
  }
});
