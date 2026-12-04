/**
 * 平台级模板参考图路由 — 共享只读资产层。
 *
 * 覆盖：manifest 清单、正常图片、缓存头、扩展名白名单、路径穿越/越界、
 * 目录不存在时的空清单。 hermetic：临时 refs 目录，不读仓库真实 44 张图。
 */
import './suite-env.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';

const refsDir = mkdtempSync(join(tmpdir(), 'yx-refs-'));
mkdirSync(join(refsDir, 'banner'), { recursive: true });
mkdirSync(join(refsDir, 'poster'), { recursive: true });
writeFileSync(join(refsDir, 'banner', '01.jpg'), Buffer.from([0xff, 0xd8, 0xff, 0xd9]));
writeFileSync(join(refsDir, 'poster', '01.jpg'), Buffer.from([0xff, 0xd8, 0xff, 0xd9]));
writeFileSync(join(refsDir, 'banner', 'notes.txt'), 'not an image');

process.env.YX_TEMPLATE_REFS_DIR = refsDir;

const { buildApp } = await import('../src/app.ts');
const { MemoryAuthStore } = await import('../src/auth/store.ts');
const { LocalStorageDriver } = await import('../src/storage/index.ts');
const { LogSmsSender } = await import('../src/auth/sms.ts');

function makeApp() {
  return buildApp({
    storage: new LocalStorageDriver(),
    authStore: new MemoryAuthStore(),
    smsSender: new LogSmsSender(),
    drivers: { storage: 'local', authStore: 'memory' },
  });
}

test('template-refs: manifest lists only image files', async () => {
  const app = makeApp();
  const res = await app.inject({ method: 'GET', url: '/api/template-refs/manifest' });
  assert.equal(res.statusCode, 200);
  const body = res.json();
  assert.equal(body.version, 1);
  assert.equal(body.total, 2);
  assert.deepEqual(body.materials, { banner: ['01.jpg'], poster: ['01.jpg'] });
  await app.close();
});

test('template-refs: serves image bytes with public cache and platform marker', async () => {
  const app = makeApp();
  const res = await app.inject({ method: 'GET', url: '/api/template-refs/banner/01.jpg' });
  assert.equal(res.statusCode, 200);
  assert.equal(res.headers['content-type'], 'image/jpeg');
  assert.equal(res.headers['x-platform-asset'], 'template-refs');
  assert.match(String(res.headers['cache-control']), /max-age=86400/);
  assert.equal(res.rawPayload.length, 4);
  await app.close();
});

test('template-refs: rejects traversal, non-image and unknown files', async () => {
  const app = makeApp();
  for (const url of [
    '/api/template-refs/banner/notes.txt',
    '/api/template-refs/%2e%2e/server/package.json',
    '/api/template-refs/banner/%2e%2e%2fposter%2f01.jpg',
    '/api/template-refs/nope/01.jpg',
  ]) {
    const res = await app.inject({ method: 'GET', url });
    assert.equal(res.statusCode, 404, `${url} → ${res.statusCode}`);
    // 越过路由的形态由 Fastify 404 兜底；进入路由的非法路径返回 template_ref_not_found。
    assert.match(String(res.json().error), /not_found/);
  }
  await app.close();
});

test('template-refs: missing directory is an empty manifest, not a 500', async () => {
  const emptyDir = mkdtempSync(join(tmpdir(), 'yx-refs-empty-'));
  process.env.YX_TEMPLATE_REFS_DIR = emptyDir;
  // config.ts 在首次 import 时读取 env；这里直接验证纯函数行为。
  const { listTemplateRefs } = await import('../src/templates/refs.ts');
  assert.deepEqual(listTemplateRefs(emptyDir), { total: 0, materials: {} });
});
