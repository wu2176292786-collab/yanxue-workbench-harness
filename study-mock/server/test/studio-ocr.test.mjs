/**
 * M3 底图文字残留反检契约测试。
 *
 * 守住的承诺：
 * - 画带字的底图必须被检出来（会和合成文字重影的缺陷）；
 * - 干净插画、芦苇纹理不得误报；
 * - compose 路由如实记录扫描结果进配方，响应头可见；
 * - 扫描是建议性质检不是闸门：带字底图也照常合成（用户知情权优先）。
 */
import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

process.env.TENANT_AUTH_MODE = 'optional';
process.env.TENANT_TOKEN_SECRET = 'test-tenant-secret-for-ocr-suite-0123456789';
process.env.AUTH_REQUIRED = 'false';
process.env.NODE_ENV = 'test';
process.env.YX_LOCAL_TRUST_BROWSER = '1';

const { scanTextResidue, closeOcr, ocrDataReady } = await import('../src/studio/compositor/ocr.ts');
const { requiredFontFiles, FONT_REGISTRY } = await import('../src/studio/compositor/fonts.ts');

// 用仓库自带字体出字，不读系统字体：CI 机器没有中文字体，读系统字体会渲染出空白。
async function renderSvg(svg) {
  const { Resvg } = await import('@resvg/resvg-js');
  const font = { fontFiles: requiredFontFiles(), loadSystemFonts: false, defaultFontFamily: FONT_REGISTRY.find(f => f.key === 'sans').family };
  return Buffer.from(new Resvg(svg, { font }).render().asPng());
}
const textPng = () => renderSvg('<svg xmlns="http://www.w3.org/2000/svg" width="800" height="300"><rect width="800" height="300" fill="#eef4ea"/><text x="400" y="150" font-size="60" text-anchor="middle" font-family="sans" fill="#222">湿地观鸟探索营</text></svg>');
const cleanPng = () => renderSvg('<svg xmlns="http://www.w3.org/2000/svg" width="800" height="300"><defs><linearGradient id="s" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#a8d8ea"/><stop offset="1" stop-color="#e8f4e0"/></linearGradient></defs><rect width="800" height="300" fill="url(#s)"/><ellipse cx="240" cy="150" rx="180" ry="16" fill="#6a9a5a" opacity="0.7"/><path d="M 336 90 q 30 -40 60 0 q -30 -10 -60 0" fill="#3a5a6a"/><circle cx="620" cy="60" r="40" fill="#fff5d6"/></svg>');

test('语言数据供应链就位（fetch-ocrdata 已跑）', () => {
  assert.ok(ocrDataReady(), 'ocrdata/chi_sim.traineddata.gz 缺失——跑 node scripts/fetch-ocrdata.mjs');
});

test('反检区分度：带字图检出、干净插画与纹理不误报', async () => {
  const dirty = await scanTextResidue(await textPng());
  assert.ok(dirty.words >= 3, `带字图应检出多个文字块，实际 ${dirty.words}`);
  assert.ok(dirty.confidence >= 50);
  const clean = await scanTextResidue(await cleanPng());
  assert.equal(clean.words, 0, `干净插画不应有文字块，实际样本 ${JSON.stringify(clean.sample)}`);
  const reeds = await scanTextResidue(await renderSvg('<svg xmlns="http://www.w3.org/2000/svg" width="800" height="300"><rect width="800" height="300" fill="#c8d8b0"/><rect x="100" y="50" width="8" height="200" fill="#5a7a3a"/><rect x="130" y="60" width="6" height="190" fill="#6a8a4a"/><rect x="160" y="45" width="7" height="205" fill="#4a6a2a"/></svg>'));
  assert.equal(reeds.words, 0, '芦苇纹理不应误报');
});

test('compose 路由：带字底图残留如实上响应头+入配方，但不拦合成（知情权优先）', async () => {
  const { buildApp } = await import('../src/app.ts');
  const { JsonlProjectStore } = await import('../src/projects/store.ts');
  const { JsonlVisualStore } = await import('../src/visual/store.ts');
  const { JsonlAssetStore } = await import('../src/assets/store.ts');
  const { MemoryAuthStore } = await import('../src/auth/store.ts');
  const { LocalStorageDriver } = await import('../src/storage/index.ts');
  const { LogSmsSender } = await import('../src/auth/sms.ts');
  const b64url = (v) => Buffer.from(JSON.stringify(v)).toString('base64url');
  const now = Math.floor(Date.now() / 1000);
  const head = b64url({ alg: 'HS256', typ: 'JWT' });
  const payload = b64url({ iss: 'yanxue-spawner', aud: 'yanxue-study-backend', sub: 't_aaaaaaaaaaaaaaaa', inst: 'inst_test', iat: now, nbf: now, exp: now + 3600, scope: 'study:read study:write' });
  const USER = { authorization: `Bearer ${head}.${payload}.${createHmac('sha256', process.env.TENANT_TOKEN_SECRET).update(`${head}.${payload}`).digest('base64url')}` };
  const dir = mkdtempSync(join(tmpdir(), 'yx-ocr-app-'));
  const app = buildApp({
    projectStore: new JsonlProjectStore(join(dir, 'p.jsonl')),
    visualStore: new JsonlVisualStore(join(dir, 'v.jsonl')),
    assetStore: new JsonlAssetStore(join(dir, 'a.jsonl')),
    storage: new LocalStorageDriver(), authStore: new MemoryAuthStore(), smsSender: new LogSmsSender(),
    drivers: { storage: 'local', authStore: 'memory' },
  });
  const created = await app.inject({ method: 'POST', url: '/api/projects', headers: USER, payload: { name: 'x', school: 'y', theme: 'z' } });
  const id = created.json().project.projectId;
  const added = await app.inject({ method: 'POST', url: `/api/projects/${id}/studio/sheet/items`, headers: USER, payload: { items: [{ materialId: 'banner', values: { title: '湿地观鸟' } }] } });
  const rowId = added.json().sheet.items[0].rowId;
  const compose = async (png) => {
    const form = new FormData();
    form.set('file', new Blob([png], { type: 'image/png' }), 'base.png');
    form.set('materialRowId', rowId);
    const request = new Request('http://localhost', { method: 'POST', body: form });
    return app.inject({ method: 'POST', url: `/api/projects/${id}/studio/compose`, headers: { ...USER, 'content-type': request.headers.get('content-type') }, payload: Buffer.from(await request.arrayBuffer()) });
  };
  // 带字底图：照常 200 合成（不拦），但响应头如实报告残留
  const dirty = await compose(await textPng());
  assert.equal(dirty.statusCode, 200, dirty.body);
  assert.ok(Number(dirty.headers['x-base-text-residue']) >= 3, '残留字数上响应头');
  // 干净底图：零残留
  const clean = await compose(await cleanPng());
  assert.equal(clean.statusCode, 200);
  assert.equal(Number(clean.headers['x-base-text-residue']), 0);
  await app.close();
});

test.after(async () => {
  await closeOcr();
});
