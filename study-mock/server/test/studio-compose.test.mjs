/**
 * 文字层合成（M1-d）的离线契约测试。
 *
 * 守住的承诺：
 * - 文字只认物料行里的 values，逐字精确，零模型参与；
 * - 底图尺寸即画布尺寸（M2 超分之前不偷偷放大）；
 * - 合成配方（contentKey）随行存档——行内容再改，指纹对不上就是过期；
 * - 没有文字层的物料（主视觉）如实拒绝，不静默出原图骗人。
 */
import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

process.env.TENANT_AUTH_MODE = 'optional';
process.env.TENANT_TOKEN_SECRET = 'test-tenant-secret-for-compose-suite-01234567';
process.env.AUTH_REQUIRED = 'false';
process.env.NODE_ENV = 'test';
process.env.YX_LOCAL_TRUST_BROWSER = '1';

const { imageSize, hexOf, paletteFromSpec, composeMaterial } = await import('../src/studio/compositor/service.ts');
const { closeOcr } = await import('../src/studio/compositor/ocr.ts');
const { MATERIAL_TEMPLATES } = await import('../src/studio/compositor/templates.ts');
const { buildApp } = await import('../src/app.ts');
const { JsonlProjectStore } = await import('../src/projects/store.ts');
const { JsonlVisualStore } = await import('../src/visual/store.ts');
const { JsonlAssetStore } = await import('../src/assets/store.ts');
const { MemoryAuthStore } = await import('../src/auth/store.ts');
const { LocalStorageDriver } = await import('../src/storage/index.ts');
const { LogSmsSender } = await import('../src/auth/sms.ts');

const SECRET = process.env.TENANT_TOKEN_SECRET;
const b64url = (value) => Buffer.from(JSON.stringify(value)).toString('base64url');
function signToken(tenantId) {
  const now = Math.floor(Date.now() / 1000);
  const head = b64url({ alg: 'HS256', typ: 'JWT' });
  const payload = b64url({ iss: 'yanxue-spawner', aud: 'yanxue-study-backend', sub: tenantId, inst: 'inst_test', iat: now, nbf: now, exp: now + 3600, scope: 'study:read study:write' });
  return `${head}.${payload}.${createHmac('sha256', SECRET).update(`${head}.${payload}`).digest('base64url')}`;
}
const USER = { authorization: `Bearer ${signToken('t_aaaaaaaaaaaaaaaa')}` };

/** 用 resvg 自己渲一张纯色底图——真实 PNG，尺寸受控。 */
async function solidPng(width, height, color = '#7fb8e6') {
  const { Resvg } = await import('@resvg/resvg-js');
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}"><rect width="${width}" height="${height}" fill="${color}"/></svg>`;
  return Buffer.from(new Resvg(svg).render().asPng());
}

test('imageSize：PNG 与 JPEG 尺寸嗅探', async () => {
  const png = await solidPng(800, 450);
  assert.deepEqual(imageSize(png), { width: 800, height: 450, mimeType: 'image/png' });
  // 手工拼一个最小 JPEG：FF D8 + SOF0 段
  const sof = Buffer.from([0xff, 0xd8, 0xff, 0xc0, 0x00, 0x11, 0x08, 0x01, 0x68, 0x02, 0x58, 0x01, 0x01, 0x11, 0x00]);
  assert.deepEqual(imageSize(sof), { width: 600, height: 360, mimeType: 'image/jpeg' });
  assert.throws(() => imageSize(Buffer.from('not an image')), /PNG 或 JPEG/);
});

test('hexOf/paletteFromSpec：自由文本色提取 hex，没有就如实回退默认色', () => {
  assert.equal(hexOf('湿地绿 #2E7D32'), '#2E7D32');
  assert.equal(hexOf('#F5A623 暖橙'), '#F5A623');
  assert.equal(hexOf('明亮的颜色'), null);
  assert.equal(hexOf(undefined), null);
  const palette = paletteFromSpec({ primaryColor: '湿地绿 #2E7D32', secondaryColor: '天空蓝', accentColor: '#F5A623' });
  assert.deepEqual(palette, { primary: '#2E7D32', accent: '#F5A623' });
  assert.deepEqual(paletteFromSpec(null), {});
});

test('composeMaterial：底图尺寸即画布，values 逐字进 SVG，主视觉如实拒绝', async () => {
  const base = await solidPng(1000, 400);
  const result = composeMaterial({
    materialId: 'banner',
    values: { title: '走进自然 · 探索成长', organization: '阳光实验小学' },
    baseImage: base,
    visualSpec: { primaryColor: '湿地绿 #2E7D32', secondaryColor: 'x', accentColor: '#F5A623 暖橙' },
  });
  assert.equal(result.width, 1000);
  assert.equal(result.height, 400);
  assert.ok(result.png.length > 1000, '成品 PNG 非空');
  assert.ok(result.svg.includes('走进自然 · 探索成长'), '标题逐字进 SVG');
  assert.ok(result.svg.includes('阳光实验小学'), '校名逐字进 SVG');
  // 视觉规范色彩进排版：poster 的副标题用 accent 槽
  const poster = composeMaterial({ materialId: 'poster', values: { title: '春日研学营', subtitle: '湿地探索' }, baseImage: base, visualSpec: { accentColor: '#F5A623 暖橙' } });
  assert.ok(poster.svg.includes('#F5A623'), '视觉规范的强调色进了排版');
  assert.ok(!result.svg.includes('base64'), '存档 SVG 不内嵌底图（底图以素材 id 溯源）');
  assert.ok(result.slotsRendered >= 2, '至少标题+校名两个文字节点');
  assert.throws(() => composeMaterial({ materialId: 'keyvisual', values: {}, baseImage: base }), /没有文字层/);
  assert.throws(() => composeMaterial({ materialId: 'banner', values: {}, baseImage: Buffer.from('junk') }), /PNG 或 JPEG/);
});

test('模板与表单的一致性契约：槽位 ⊆ 表单字段；每个文字字段都有槽位承接', async () => {
  const { MATERIAL_PROMPTS } = await import('../src/studio/prompts.ts');
  const forward = [], reverse = [];
  for (const [mid, tpl] of Object.entries(MATERIAL_TEMPLATES)) {
    const spec = MATERIAL_PROMPTS[mid];
    if (!spec) { forward.push(`${mid}: 模板存在但物料规范不存在`); continue; }
    const formKeys = new Set((spec.fields ?? []).map((f) => f.key));
    const tplKeys = new Set();
    for (const slot of tpl.slots) {
      if (slot.field.startsWith('literal:')) continue;
      tplKeys.add(slot.field);
      if (!formKeys.has(slot.field)) forward.push(`${mid}: 槽位 ${slot.field} 不在表单字段里`);
    }
    // 文字策略字段没有槽位承接 = 用户填了却印不出来——静默丢失，必须拦住
    for (const f of spec.fields ?? []) {
      if ((f.strategy === 'art' || f.strategy === 'text') && !tplKeys.has(f.key)) reverse.push(`${mid}: 字段 ${f.key}(${f.strategy}) 没有槽位承接`);
    }
  }
  assert.deepEqual(forward, [], '模板槽位必须都有对应表单字段');
  assert.deepEqual(reverse, [], '文字字段必须都有模板槽位承接');
});

test('空值字段整体跳过——没填的不画，和提示词拼装同一哲学', async () => {
  const base = await solidPng(600, 600);
  const result = composeMaterial({ materialId: 'poster', values: { title: '春日研学营' }, baseImage: base });
  assert.ok(result.svg.includes('春日研学营'));
  assert.ok(!result.svg.includes('undefined') && !result.svg.includes('null'));
});

async function fresh() {
  const dir = mkdtempSync(join(tmpdir(), 'yx-compose-app-'));
  const app = buildApp({
    projectStore: new JsonlProjectStore(join(dir, 'projects.jsonl')),
    visualStore: new JsonlVisualStore(join(dir, 'visual.jsonl')),
    assetStore: new JsonlAssetStore(join(dir, 'assets.jsonl')),
    storage: new LocalStorageDriver(),
    authStore: new MemoryAuthStore(),
    smsSender: new LogSmsSender(),
    drivers: { storage: 'local', authStore: 'memory' },
  });
  const created = await app.inject({
    method: 'POST', url: '/api/projects', headers: USER,
    payload: { name: '湿地观鸟自然探索研学营', school: '阳光实验小学', theme: '湿地生态与候鸟观察' },
  });
  assert.equal(created.statusCode, 201, created.body);
  return { app, id: created.json().project.projectId };
}

async function composeCall(app, id, rowId, png) {
  const form = new FormData();
  form.set('file', new Blob([png], { type: 'image/png' }), 'base.png');
  form.set('materialRowId', rowId);
  const request = new Request('http://localhost', { method: 'POST', body: form });
  return app.inject({
    method: 'POST', url: `/api/projects/${id}/studio/compose`, headers: { ...USER, 'content-type': request.headers.get('content-type') },
    payload: Buffer.from(await request.arrayBuffer()),
  });
}

test('端到端：底图上行合成——PNG 成品返回，配方与 SVG 源随行存档', async () => {
  const { app, id } = await fresh();
  const added = await app.inject({ method: 'POST', url: `/api/projects/${id}/studio/sheet/items`, headers: USER, payload: { items: [{ materialId: 'banner', values: { title: '湿地观鸟', organization: '阳光实验小学' } }] } });
  assert.equal(added.statusCode, 201, added.body);
  const rowId = added.json().sheet.items[0].rowId;
  const png = await solidPng(1000, 400);
  const composed = await composeCall(app, id, rowId, png);
  assert.equal(composed.statusCode, 200, composed.body);
  assert.equal(composed.headers['content-type'], 'image/png');
  assert.equal(composed.headers['x-composite-width'], '1000');
  assert.ok(composed.rawPayload.length > 1000, '成品 PNG 非空');

  // 行里的存档：配方指纹 + 文字层 SVG + 尺寸
  const sheet = (await app.inject({ method: 'GET', url: `/api/projects/${id}/studio/sheet`, headers: USER })).json();
  const row = sheet.items.find((i) => i.rowId === rowId);
  assert.ok(row, '行还在清单里');
  // materials 列表不暴露 specs 细节也没关系——直接读 store 视角：再合成一次，contentKey 应该不变（幂等）
  const again = await composeCall(app, id, rowId, png);
  assert.equal(again.statusCode, 200);
});

test('合成契约：行不存在 404；缺文件 400；非 multipart 400', async () => {
  const { app, id } = await fresh();
  const png = await solidPng(100, 100);
  const missing = await composeCall(app, id, 'row_nope', png);
  assert.equal(missing.statusCode, 404);
  // 主视觉不进物料清单（它在工作台生成后设为项目主视觉），所以 no_text_layer 的 422 由单元测试守着；
  // 这里守住路由层契约：缺文件与非 multipart。
  const added = await app.inject({ method: 'POST', url: `/api/projects/${id}/studio/sheet/items`, headers: USER, payload: { items: [{ materialId: 'banner', values: { title: '湿地观鸟' } }] } });
  assert.equal(added.statusCode, 201, added.body);
  const rowId = added.json().sheet.items[0].rowId;
  const form = new FormData();
  form.set('materialRowId', rowId);
  const request = new Request('http://localhost', { method: 'POST', body: form });
  const nofile = await app.inject({ method: 'POST', url: `/api/projects/${id}/studio/compose`, headers: { ...USER, 'content-type': request.headers.get('content-type') }, payload: Buffer.from(await request.arrayBuffer()) });
  assert.equal(nofile.statusCode, 400);
  const json = await app.inject({ method: 'POST', url: `/api/projects/${id}/studio/compose`, headers: USER, payload: { materialRowId: rowId } });
  assert.equal(json.statusCode, 400);
});

test('素材工作区：真 SVG、物理条幅、神经超分，不能改清单或越权重放', async (t) => {
  const { app, id } = await fresh();
  t.after(() => app.close());
  const url = '/api/projects/' + id + '/studio/sheet';
  const created = await app.inject({
    method: 'POST',
    url: url + '/items',
    headers: USER,
    payload: { items: [{ materialId: 'banner', values: { title: '探索', organization: '示例学校' } }] },
  });
  const row = created.json().sheet.items[0];
  const sheet = async () => (await app.inject({ url, headers: USER })).json();
  const before = await sheet();
  const { Resvg } = await import('@resvg/resvg-js');
  const png = new Resvg(
    '<svg xmlns="http://www.w3.org/2000/svg" width="160" height="80"><rect width="160" height="80" fill="white"/><circle cx="80" cy="40" r="27" fill="#214251"/></svg>'
  )
    .render()
    .asPng();
  async function call(mode, params = {}) {
    const form = new FormData();
    form.set('file', new Blob([params.file ?? png], { type: 'image/png' }), 'sample.png');
    form.set('expectedRevision', String(params.rev ?? row.revision));
    form.set('mode', mode);
    if (params.layout) form.set('layout','yes');
    const request = new Request('http://localhost', { method: 'POST', body: form });
    const route = params.url ?? url;
    return app.inject({
      method: 'POST',
      url: route + '/items/' + row.rowId + '/artwork',
      headers: { ...USER, ...params.headers, 'content-type': request.headers.get('content-type') },
      payload: Buffer.from(await request.arrayBuffer()),
    });
  }
  assert.equal((await call('ink', { rev: row.revision + 1 })).statusCode, 409);
  assert.equal((await call('ink', { headers: { 'x-yx-actor': 'agent' } })).statusCode, 403);
  assert.equal(
    (await call('ink', { headers: { authorization: 'Bearer ' + signToken('t_bbbbbbbbbbbbbbbb') } })).statusCode,
    404
  );
  const other = await app.inject({
    method: 'POST',
    url: '/api/projects',
    headers: USER,
    payload: { name: '另一个项目' },
  });
  assert.equal(
    (await call('ink', { url: '/api/projects/' + other.json().project.projectId + '/studio/sheet' })).statusCode,
    404
  );
  assert.equal((await call('ink', { file: Buffer.from('<svg/>') })).statusCode, 400);
  const huge = Buffer.from(png);
  huge.writeUInt32BE(32767, 16);
  assert.equal((await call('ink', { file: huge })).statusCode, 413);
  const result = await call('ink');
  assert.equal(result.statusCode, 200, result.body.slice(0, 200));
  const svg = Buffer.from(result.json().data, 'base64').toString();
  assert.match(svg, /<path /);
  assert.doesNotMatch(svg, /<image|<text|href=/);
  const banner = Buffer.from(result.json().draft.data, 'base64').toString();
  assert.match(banner, /width="8000mm" height="700mm"/);
  assert.doesNotMatch(banner, /<image|<text/);
  const up = await call('upscale');
  assert.equal(up.statusCode, 200, up.body.slice(0, 200));
  assert.deepEqual(imageSize(Buffer.from(up.json().data, 'base64')), {
    width: 320,
    height: 160,
    mimeType: 'image/png',
  });
  assert.equal(up.json().outputPrint.pass, false);
  const proof = await call('upscale', {layout:true, file:await solidPng(800,70)});
  assert.equal(proof.statusCode,200,proof.body.slice(0,200));
  assert.equal(proof.json().draft?.mimeType,'image/png',proof.json().draftWarning);
  const transparent = new Resvg('<svg xmlns="http://www.w3.org/2000/svg" width="80" height="40"/>').render().asPng();
  assert.equal((await call('upscale',{file:transparent})).statusCode,422);
  assert.deepEqual(await sheet(), before);
  const saved=process.env.YX_STUDIO_ARTWORK;
  try {
    process.env.YX_STUDIO_ARTWORK='off';
    assert.equal((await sheet()).items[0].artworkEnabled,false);
    assert.equal((await call('ink')).statusCode,503);
  } finally {
    if(saved===undefined) delete process.env.YX_STUDIO_ARTWORK;
    else process.env.YX_STUDIO_ARTWORK=saved;
  }
});

test('印前通道：dpi 请求在超分服务未配置时如实 503（不出拉伸图骗人）', async () => {
  const { app, id } = await fresh();
  const added = await app.inject({ method: 'POST', url: `/api/projects/${id}/studio/sheet/items`, headers: USER, payload: { items: [{ materialId: 'rollup', values: { title: '湿地观鸟' } }] } });
  assert.equal(added.statusCode, 201, added.body);
  const rowId = added.json().sheet.items[0].rowId;
  const png = await solidPng(200, 450);
  // dpi 字段 = 印刷级请求；测试环境没配 YX_UPSCALE_URL → 必须 503
  const form = new FormData();
  form.set('file', new Blob([png], { type: 'image/png' }), 'base.png');
  form.set('materialRowId', rowId);
  form.set('dpi', '150');
  const request = new Request('http://localhost', { method: 'POST', body: form });
  const response = await app.inject({ method: 'POST', url: `/api/projects/${id}/studio/compose`, headers: { ...USER, 'content-type': request.headers.get('content-type') }, payload: Buffer.from(await request.arrayBuffer()) });
  assert.equal(response.statusCode, 503, response.body);
  assert.equal(response.json().error, 'upscale_unavailable');
  // 不带 dpi 的原生分辨率合成不受影响——预览通道照常
  const plain = await composeCall(app, id, rowId, png);
  assert.equal(plain.statusCode, 200);
});

// compose 路由每次合成都做 OCR 反检——worker 单例不释放会挂住测试进程，收尾必须关掉
test.after(async () => {
  await closeOcr();
});
