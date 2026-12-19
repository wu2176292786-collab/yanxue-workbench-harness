// Offline integration test. Real plugin proxy, Spawner signer and backend with a temporary tenant.
// The host registration context is stubbed. No image generation channel is connected.
import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

process.env.TENANT_AUTH_MODE = 'optional';
process.env.TENANT_TOKEN_SECRET = randomBytes(32).toString('hex');
process.env.AUTH_REQUIRED = 'false';
process.env.NODE_ENV = 'test';
process.env.YX_LOCAL_TRUST_BROWSER = '1';

const { buildApp } = await import('../server/src/app.ts');
const { JsonlProjectStore } = await import('../server/src/projects/store.ts');
const { JsonlVisualStore } = await import('../server/src/visual/store.ts');
const { JsonlAssetStore } = await import('../server/src/assets/store.ts');
const { MemoryAuthStore } = await import('../server/src/auth/store.ts');
const { LocalStorageDriver } = await import('../server/src/storage/index.ts');
const { LogSmsSender } = await import('../server/src/auth/sms.ts');

const SECRET = process.env.TENANT_TOKEN_SECRET;
const b64url = (value) => Buffer.from(JSON.stringify(value)).toString('base64url');
function signToken(tenantId) {
  const now = Math.floor(Date.now() / 1000);
  const head = b64url({ alg: 'HS256', typ: 'JWT' });
  const payload = b64url({
    iss: 'yanxue-spawner',
    aud: 'yanxue-study-backend',
    sub: tenantId,
    inst: 'inst_test',
    iat: now,
    nbf: now,
    exp: now + 3600,
    scope: 'study:read study:write',
  });
  return `${head}.${payload}.${createHmac('sha256', SECRET).update(`${head}.${payload}`).digest('base64url')}`;
}
const USER = { authorization: `Bearer ${signToken('t_aaaaaaaaaaaaaaaa')}` };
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
    method: 'POST',
    url: '/api/projects',
    headers: USER,
    payload: { name: '湿地观鸟自然探索研学营', school: '阳光实验小学', theme: '湿地生态与候鸟观察' },
  });
  assert.equal(created.statusCode, 201, created.body);
  return { app, dir, id: created.json().project.projectId };
}
import { readFileSync, rmSync } from 'node:fs';
import { randomBytes } from 'node:crypto';
import { createServer } from 'node:http';
import { apply } from '../../plugins/study-material-design/lib/index.js';
import { proofPath, signBrowser } from '../../services/spawner/src/proxy/browser-proof.ts';
const samples = process.argv[2];
assert.ok(samples, 'Pass the output directory of check-vector.mjs');
const { app, id, dir } = await fresh();
const url = '/api/projects/' + id + '/studio/sheet';
const created = await app.inject({
  method: 'POST',
  url: url + '/items',
  headers: USER,
  payload: {
    items: [
      { materialId: 'banner', values: { title: '自然探索', organization: '示例学校', date: '2027年4月17日' } },
    ],
  },
});
assert.equal(created.statusCode, 201);
const row = created.json().sheet.items[0];
assert.equal(row.artworkEnabled, true);
const before = (await app.inject({ url, headers: USER })).json();
delete process.env.YX_LOCAL_TRUST_BROWSER;
delete process.env.YX_TENANT_TOKEN_FILE;
process.env.YX_TENANT_TOKEN = USER.authorization.slice(7);
process.env.YX_BROWSER_PROOF_KEY = randomBytes(32).toString('hex');
const base = await app.listen({ host: '127.0.0.1', port: 0 });
let handler;
apply(
  {
    effect: (f) => f(),
    inject: () => {},
    systemPrompt: { context: () => {} },
    tools: { register: () => {} },
    skills: { register: () => {} },
    webServer: {
      register: (r) => {
        handler = r.handler;
      },
    },
  },
  { studyApiBase: base, stateFile: join(dir, 'state.json') }
);
assert.ok(handler);
const proxy = createServer(handler);
await new Promise((ok) => proxy.listen(0, '127.0.0.1', ok));
try {
  const path = '/study' + url + '/items/' + row.rowId + '/artwork',
    apiUrl = 'http://127.0.0.1:' + proxy.address().port + path;
  assert.equal(proofPath(path), path.slice(6));
  for (const mode of ['ink', 'color', 'upscale']) {
    const fd = new FormData();
    fd.set('file', new Blob([readFileSync(samples + '/0.png')], { type: 'image/png' }), 'sample.png');
    fd.set('expectedRevision', String(row.revision));
    fd.set('mode', mode);
    const req = new Request(apiUrl, { method: 'POST', body: fd });
    const raw = Buffer.from(await req.arrayBuffer()),
      type = req.headers.get('content-type');
    const proof = signBrowser(
      process.env.YX_BROWSER_PROOF_KEY,
      't_aaaaaaaaaaaaaaaa',
      'inst_test',
      'POST',
      proofPath(path),
      type,
      raw
    );
    const call = (key) =>
      fetch(apiUrl, {
        method: 'POST',
        headers: { 'content-type': type, ...(key ? { 'x-yx-browser-proof': key } : {}) },
        body: raw,
      });
    assert.equal((await call(null)).status, 403);
    const resp = await call(proof),
      r = await resp.json();
    assert.equal(resp.status, 200, r.message);
    assert.equal(resp.headers.get('cache-control'), 'private, no-store');
    assert.equal(resp.headers.get('x-content-type-options'), 'nosniff');
    assert.equal(r.mode, mode);
    assert.equal((await call(proof)).status, 403);
    if (mode === 'ink')
      assert.deepEqual(Buffer.from(r.draft.data, 'base64'), readFileSync(samples + '/banner.svg'));
    console.log(
      mode,
      r.output.mimeType,
      r.output.width,
      r.output.height,
      'signed OK; missing and replay rejected; cache:',
      resp.headers.get('cache-control')
    );
  }
  const reread = await app.inject({ url, headers: USER });
  assert.deepEqual(reread.json(), before);
  console.log('sheet unchanged');
} finally {
  proxy.close();
  await app.close();
  rmSync(dir, { recursive: true, force: true });
}
