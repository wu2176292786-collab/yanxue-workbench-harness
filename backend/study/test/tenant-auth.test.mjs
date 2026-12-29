/**
 * 租户凭据（TASK-5.1）—— required 模式端到端测试。
 *
 * config.ts 在 import 时读取环境变量，所以本文件必须先设 env 再动态 import。
 * 覆盖契约 §12 验收要点：B-1..B-10（B-11 由 off 模式的既有用例保证）。
 */
process.env.TENANT_AUTH_MODE = 'required';
process.env.TENANT_TOKEN_SECRET = 'test-tenant-secret-0123456789abcdef0123456789';
process.env.TENANT_TOKEN_ISSUER = 'yanxue-spawner';
process.env.TENANT_TOKEN_AUDIENCE = 'yanxue-study-backend';
process.env.AUTH_REQUIRED = 'false';

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createHmac } from 'node:crypto';
import { mkdtempSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';

const DATA_DIR = mkdtempSync(join(tmpdir(), 'yx-tenant-'));
process.env.YX_DATA_DIR = DATA_DIR;

const { buildApp, tenantPublicPath } = await import('../src/app.ts');
const { JsonlProjectStore } = await import('../src/projects/store.ts');
const { JsonlTemplateStore } = await import('../src/templates/store.ts');
const { JsonlAssetStore } = await import('../src/assets/store.ts');
const { MemoryAuthStore } = await import('../src/auth/store.ts');
const { LocalStorageDriver } = await import('../src/storage/index.ts');
const { LogSmsSender } = await import('../src/auth/sms.ts');

const SECRET = process.env.TENANT_TOKEN_SECRET;
const PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jWZkAAAAASUVORK5CYII=',
  'base64',
);

function b64url(value) {
  return Buffer.from(JSON.stringify(value)).toString('base64url');
}

function signToken(tenantId, overrides = {}, options = {}) {
  const now = options.now ?? Math.floor(Date.now() / 1000);
  const header = options.header ?? { alg: 'HS256', typ: 'JWT' };
  const claims = {
    iss: 'yanxue-spawner',
    aud: 'yanxue-study-backend',
    sub: tenantId,
    iat: now,
    nbf: now,
    exp: now + 3600,
    jti: `tk_${tenantId}`,
    inst: 'inst_test',
    scope: 'study:read study:write',
    ...overrides,
  };
  const head = b64url(header);
  const payload = b64url(claims);
  const signature = createHmac('sha256', options.secret ?? SECRET)
    .update(`${head}.${payload}`)
    .digest('base64url');
  return `${head}.${payload}.${signature}`;
}

const TENANT_A = 't_aaaaaaaaaaaaaaaa';
const TENANT_B = 't_bbbbbbbbbbbbbbbb';

function freshFixture() {
  const dir = mkdtempSync(join(tmpdir(), 'yx-tenant-app-'));
  const projectStore = new JsonlProjectStore(join(dir, 'projects.jsonl'));
  const templateStore = new JsonlTemplateStore(join(dir, 'templates.jsonl'));
  const assetStore = new JsonlAssetStore(join(dir, 'assets.jsonl'));
  const app = buildApp({
    projectStore,
    templateStore,
    assetStore,
    storage: new LocalStorageDriver(),
    authStore: new MemoryAuthStore(),
    smsSender: new LogSmsSender(),
    drivers: { storage: 'local', authStore: 'memory' },
  });
  return { app, projectStore, templateStore, assetStore };
}

async function withApp(fn) {
  const fixture = freshFixture();
  // 生产入口 index.ts 会在启动时注入种子模板；测试需要同样初始化。
  await fixture.templateStore.init();
  try {
    await fn(fixture.app, fixture);
  } finally {
    await fixture.app.close();
  }
}

const bearer = (tenantId, overrides, options) => ({
  authorization: `Bearer ${signToken(tenantId, overrides, options)}`,
});

async function createProject(app, tenantId, name = '湿地观鸟研学营') {
  const resp = await app.inject({
    method: 'POST',
    url: '/api/projects',
    headers: bearer(tenantId),
    payload: { name },
  });
  assert.equal(resp.statusCode, 201, resp.body);
  return resp.json().project;
}

test('B-1 无凭据访问受保护端点 → 401 tenant_auth_required；公开面保持开放', async () => {
  await withApp(async (app) => {
    const projects = await app.inject({ method: 'GET', url: '/api/projects' });
    assert.equal(projects.statusCode, 401);
    assert.equal(projects.json().error, 'tenant_auth_required');

    for (const url of ['/api/health', '/api/materials']) {
      const resp = await app.inject({ method: 'GET', url });
      assert.equal(resp.statusCode, 200, `${url} 应公开`);
    }
    const health = (await app.inject({ method: 'GET', url: '/api/health' })).json();
    assert.equal(health.tenantAuth.mode, 'required');
    assert.equal(JSON.stringify(health).includes(SECRET), false, 'health 不得泄露密钥');
  });
});

test('B-2/B-3 过期、错误签名、错误算法与 iss/aud → 401', async () => {
  await withApp(async (app) => {
    const now = Math.floor(Date.now() / 1000);
    const cases = [
      [signToken(TENANT_A, { exp: now - 120 }, { now }), 'tenant_credential_expired'],
      [signToken(TENANT_A, { nbf: now + 600 }, { now }), 'tenant_credential_expired'],
      [signToken(TENANT_A, {}, { secret: 'wrong-secret-wrong-secret-wrong-secret' }), 'tenant_credential_invalid'],
      [signToken(TENANT_A, {}, { header: { alg: 'none', typ: 'JWT' } }), 'tenant_credential_invalid'],
      [signToken(TENANT_A, {}, { header: { alg: 'HS512', typ: 'JWT' } }), 'tenant_credential_invalid'],
      [signToken(TENANT_A, { iss: 'evil-issuer' }), 'tenant_credential_invalid'],
      [signToken(TENANT_A, { aud: 'evil-audience' }), 'tenant_credential_invalid'],
      ['deadbeefdeadbeef', 'tenant_credential_invalid'],
    ];
    for (const [token, error] of cases) {
      const resp = await app.inject({ method: 'GET', url: '/api/projects', headers: { authorization: `Bearer ${token}` } });
      assert.equal(resp.statusCode, 401, `${error} ${resp.body}`);
      assert.equal(resp.json().error, error);
    }
  });
});

test('scope 不足 → 403 tenant_scope_forbidden', async () => {
  await withApp(async (app) => {
    const resp = await app.inject({
      method: 'GET',
      url: '/api/projects',
      headers: bearer(TENANT_A, { scope: 'study:write' }),
    });
    assert.equal(resp.statusCode, 403);
    assert.equal(resp.json().error, 'tenant_scope_forbidden');
  });
});

test('B-4/B-5/B-6 项目按租户隔离：列表、详情、复制、删除全部 404', async () => {
  await withApp(async (app) => {
    const project = await createProject(app, TENANT_A);
    assert.equal(project.tenantId, TENANT_A);

    const listA = await app.inject({ method: 'GET', url: '/api/projects', headers: bearer(TENANT_A) });
    assert.equal(listA.json().total, 1);
    const listB = await app.inject({ method: 'GET', url: '/api/projects', headers: bearer(TENANT_B) });
    assert.equal(listB.json().total, 0, 'B 的列表不得出现 A 的项目');

    for (const [method, url] of [
      ['GET', `/api/projects/${project.projectId}`],
      ['PATCH', `/api/projects/${project.projectId}`],
      ['POST', `/api/projects/${project.projectId}/archive`],
      ['POST', `/api/projects/${project.projectId}/duplicate`],
      ['DELETE', `/api/projects/${project.projectId}`],
      ['POST', `/api/projects/${project.projectId}/materials`],
    ]) {
      const resp = await app.inject({
        method,
        url,
        headers: bearer(TENANT_B),
        ...(method === 'PATCH' ? { payload: { name: 'x' } } : {}),
        ...(method === 'POST' && url.endsWith('/materials') ? { payload: { materials: [{ materialId: 'poster', quantity: 1 }] } } : {}),
      });
      assert.equal(resp.statusCode, 404, `${method} ${url} 跨租户必须 404，实际 ${resp.statusCode}`);
    }

    // B 404 之后 A 的项目仍在
    const still = await app.inject({ method: 'GET', url: `/api/projects/${project.projectId}`, headers: bearer(TENANT_A) });
    assert.equal(still.statusCode, 200);
  });
});

test('B-6b 认领：A 的项目对 B 是 409 project_owned；legacy 项目可被租户认领', async () => {
  await withApp(async (app, fixture) => {
    const project = await createProject(app, TENANT_A);
    const denied = await app.inject({
      method: 'POST',
      url: `/api/projects/${project.projectId}/adopt`,
      headers: bearer(TENANT_B),
    });
    assert.equal(denied.statusCode, 409);
    assert.equal(denied.json().error, 'project_owned');

    // 造一个 legacy（无租户）项目，模拟单机版旧数据。
    const legacy = await fixture.projectStore.getProject(project.projectId);
    assert.ok(legacy);
    await fixture.projectStore.patchProject(project.projectId, { tenantId: 'legacy' });

    const adopted = await app.inject({
      method: 'POST',
      url: `/api/projects/${project.projectId}/adopt`,
      headers: bearer(TENANT_B),
    });
    assert.equal(adopted.statusCode, 200, adopted.body);
    const after = await app.inject({ method: 'GET', url: `/api/projects/${project.projectId}`, headers: bearer(TENANT_B) });
    assert.equal(after.statusCode, 200);
    assert.equal(after.json().project.tenantId, TENANT_B);
  });
});

test('B-7/B-8 模板：种子公开，用户模板按租户隔离', async () => {
  await withApp(async (app) => {
    const seeds = await app.inject({ method: 'GET', url: '/api/templates?origin=seed', headers: bearer(TENANT_A) });
    assert.equal(seeds.statusCode, 200);
    assert.equal(seeds.json().total, 13, '13 个官方模板对所有租户公开');
    const seedsB = await app.inject({ method: 'GET', url: '/api/templates?origin=seed', headers: bearer(TENANT_B) });
    assert.equal(seedsB.json().total, 13, '另一个租户看到同一份官方模板');

    // 平台参考图同样是全局只读资源；租户模式下必须携带实例 JWT。
    const refsAnon = await app.inject({ method: 'GET', url: '/api/template-refs/manifest' });
    assert.equal(refsAnon.statusCode, 401);
    const refs = await app.inject({
      method: 'GET',
      url: '/api/template-refs/manifest',
      headers: bearer(TENANT_B),
    });
    assert.equal(refs.statusCode, 200);
    assert.ok(refs.json().total >= 13, '平台参考图清单对租户可见');

    const created = await app.inject({
      method: 'POST',
      url: '/api/templates',
      headers: bearer(TENANT_A),
      payload: { title: 'A 的模板', materialId: 'poster', theme: '自然探索', style: '现代东方' },
    });
    assert.equal(created.statusCode, 201, created.body);
    const template = created.json().template;
    assert.equal(template.tenantId, TENANT_A);

    const listA = await app.inject({ method: 'GET', url: '/api/templates?origin=user', headers: bearer(TENANT_A) });
    assert.equal(listA.json().total, 1);
    const listB = await app.inject({ method: 'GET', url: '/api/templates?origin=user', headers: bearer(TENANT_B) });
    assert.equal(listB.json().total, 0);

    for (const [method, url, payload] of [
      ['GET', `/api/templates/${template.id}`],
      ['POST', `/api/templates/${template.id}/fill`, {}],
      ['DELETE', `/api/templates/${template.id}`],
    ]) {
      const resp = await app.inject({ method, url, headers: bearer(TENANT_B), ...(payload ? { payload } : {}) });
      assert.equal(resp.statusCode, 404, `${method} ${url} → ${resp.statusCode}`);
      assert.equal(resp.json().error, 'template_not_found');
    }

    const seedId = seeds.json().templates[0].id;
    const seedForB = await app.inject({ method: 'GET', url: `/api/templates/${seedId}`, headers: bearer(TENANT_B) });
    assert.equal(seedForB.statusCode, 200, '种子模板任意租户可读');
    const seedDelete = await app.inject({ method: 'DELETE', url: `/api/templates/${seedId}`, headers: bearer(TENANT_B) });
    assert.equal(seedDelete.statusCode, 403);
  });
});

async function uploadAsset(app, tenantId) {
  const form = new FormData();
  form.set('file', new Blob([PNG], { type: 'image/png' }), 'logo.png');
  const request = new Request('http://localhost', { method: 'POST', body: form });
  return app.inject({
    method: 'POST',
    url: '/api/assets/upload',
    payload: Buffer.from(await request.arrayBuffer()),
    headers: { ...bearer(tenantId), 'content-type': request.headers.get('content-type') },
  });
}

test('B-9 素材与文件夹按租户隔离，文件 URL 只能由本租户读取', async () => {
  await withApp(async (app) => {
    const uploaded = await uploadAsset(app, TENANT_A);
    assert.equal(uploaded.statusCode, 201, uploaded.body);
    const asset = uploaded.json().asset;
    assert.equal(asset.tenantId, TENANT_A);
    assert.ok(asset.url.startsWith(`/api/files/tenants/${TENANT_A}/assets/`), asset.url);

    const listB = await app.inject({ method: 'GET', url: '/api/assets', headers: bearer(TENANT_B) });
    assert.equal(listB.json().total, 0);
    const listA = await app.inject({ method: 'GET', url: '/api/assets', headers: bearer(TENANT_A) });
    assert.equal(listA.json().total, 1);

    for (const [method, url] of [
      ['GET', asset.url],
      ['PATCH', `/api/assets/${asset.id}`],
      ['POST', `/api/assets/${asset.id}/trash`],
      ['DELETE', `/api/assets/${asset.id}`],
    ]) {
      const resp = await app.inject({
        method,
        url,
        headers: bearer(TENANT_B),
        ...(method === 'PATCH' ? { payload: { filename: 'x.png' } } : {}),
      });
      assert.equal(resp.statusCode, 404, `${method} ${url} → ${resp.statusCode}`);
    }
    // 猜中 A 的文件路径，B 也读不到
    const fileB = await app.inject({ method: 'GET', url: asset.url, headers: bearer(TENANT_B) });
    assert.equal(fileB.statusCode, 404);

    const ownFile = await app.inject({ method: 'GET', url: asset.url, headers: bearer(TENANT_A) });
    assert.equal(ownFile.statusCode, 200);
    assert.equal(ownFile.headers['content-type'], 'image/png');

    // 文件夹：parentId 指向别家目录 → 404
    const folderA = await app.inject({
      method: 'POST',
      url: '/api/assets/folders',
      headers: bearer(TENANT_A),
      payload: { name: 'A 的文件夹' },
    });
    assert.equal(folderA.statusCode, 201);
    const folderB = await app.inject({
      method: 'POST',
      url: '/api/assets/folders',
      headers: bearer(TENANT_B),
      payload: { name: 'B 的文件夹' },
    });
    assert.equal(folderB.statusCode, 201);

    const crossParent = await app.inject({
      method: 'POST',
      url: '/api/assets/folders',
      headers: bearer(TENANT_B),
      payload: { name: 'B 的子文件夹', parentId: folderA.json().folder.id },
    });
    assert.equal(crossParent.statusCode, 404, '不得创建跨租户父子关系');

    const foldersB = await app.inject({ method: 'GET', url: '/api/assets/folders', headers: bearer(TENANT_B) });
    assert.equal(foldersB.json().folders.length, 1, '只看到自己的文件夹');
  });
});

test('B-10 上传文件写入租户目录，旧 uploads/ 对租户不可见', async () => {
  await withApp(async (app) => {
    const form = new FormData();
    form.set('file', new Blob([PNG], { type: 'image/png' }), 'logo.png');
    const request = new Request('http://localhost', { method: 'POST', body: form });
    const resp = await app.inject({
      method: 'POST',
      url: '/api/uploads',
      payload: Buffer.from(await request.arrayBuffer()),
      headers: { ...bearer(TENANT_A), 'content-type': request.headers.get('content-type') },
    });
    assert.equal(resp.statusCode, 201, resp.body);
    const body = resp.json();
    assert.ok(body.url.startsWith(`/api/files/tenants/${TENANT_A}/uploads/`), body.url);

    const own = await app.inject({ method: 'GET', url: body.url, headers: bearer(TENANT_A) });
    assert.equal(own.statusCode, 200);
    const other = await app.inject({ method: 'GET', url: body.url, headers: bearer(TENANT_B) });
    assert.equal(other.statusCode, 404);

    const legacy = await app.inject({
      method: 'GET',
      url: '/api/files/uploads/does-not-matter.png',
      headers: bearer(TENANT_A),
    });
    assert.equal(legacy.statusCode, 404, '租户凭据读不到单机版旧文件');
  });
});

test('认证端点与 public 文件不要求租户凭据', async () => {
  await withApp(async (app) => {
    assert.equal(tenantPublicPath('/api/health'), true);
    assert.equal(tenantPublicPath('/api/materials'), true);
    assert.equal(tenantPublicPath('/api/auth/login'), true);
    assert.equal(tenantPublicPath('/api/files/public/logo.png'), true);
    assert.equal(tenantPublicPath('/api/projects'), false);

    const send = await app.inject({ method: 'POST', url: '/api/auth/send-code', payload: { phone: '13812345678' } });
    assert.equal(send.statusCode, 200, '认证端点在 required 模式下仍可用于小程序/legacy 路径');
  });
});

test('legacy 会话 token 在 required 模式下不被当作租户凭据', async () => {
  await withApp(async (app) => {
    // 32 字节十六进制 = legacy 形状
    const legacy = 'a'.repeat(64);
    const resp = await app.inject({ method: 'GET', url: '/api/projects', headers: { authorization: `Bearer ${legacy}` } });
    assert.equal(resp.statusCode, 401);
    assert.equal(resp.json().error, 'tenant_credential_invalid');
  });
});

test('多个 Authorization 头 → 401 tenant_credential_invalid', async () => {
  await withApp(async (app) => {
    const token = signToken(TENANT_A);
    const resp = await app.inject({
      method: 'GET',
      url: '/api/projects',
      headers: { authorization: `Bearer ${token}, Bearer ${token}` },
    });
    assert.equal(resp.statusCode, 401);
    assert.equal(resp.json().error, 'tenant_credential_invalid');
  });
});
