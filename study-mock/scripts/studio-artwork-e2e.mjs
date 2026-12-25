// Offline integration test. Real plugin proxy, Spawner signer and backend with a temporary tenant.
// The host registration context is stubbed. No image generation channel is connected.
import assert from 'node:assert/strict';
import { promisify } from 'node:util';
import { execFile } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { createHmac } from 'node:crypto';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const dir = mkdtempSync(join(tmpdir(), 'yx-print-app-'));
process.env.YX_DATA_DIR = dir;
const pressTest = process.argv.includes('--press');
if (pressTest) process.env.YX_PRESS_DIR = join(dir, 'private-press');
else delete process.env.YX_PRESS_DIR;
const runWorker = () =>
  promisify(execFile)(
    'python3',
    [fileURLToPath(new URL('../server/artwork/press/worker.py', import.meta.url)), '--once'],
    {
      env: {
        PATH: process.env.PATH,
        YX_PRESS_DIR: process.env.YX_PRESS_DIR,
        PYTHONDONTWRITEBYTECODE: '1',
      },
      timeout: 90000,
    }
  );
process.env.TENANT_AUTH_MODE = 'optional';
process.env.TENANT_TOKEN_SECRET = randomBytes(32).toString('hex');
process.env.AUTH_REQUIRED = 'false';
process.env.NODE_ENV = 'test';
delete process.env.YX_UPSCALE_URL;
process.env.YX_UPSCALE_LOCAL = 'on';
const { closeOcr, ocrDataReady } = await import('../server/src/studio/compositor/ocr.ts');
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
const { app, id } = await fresh();
const url = '/api/projects/' + id + '/studio/sheet';
const created = await app.inject({
  method: 'POST',
  url: url + '/items',
  headers: USER,
  payload: {
    items: [
      { materialId: 'banner', values: { title: '自然探索', organization: '示例学校', date: '2027年4月17日' } },
      { materialId: 'banner', customSize: { w: 50.8, h: 12.7, unit: 'cm' }, values: { title: '自然探索' } },
      ...(process.argv.includes('--large')
        ? [
            {
              materialId: 'rollup',
              values: {
                title: '自然探索',
                brand: '示例学校',
                date: '2027年4月17日',
                highlights: '观察水土与植物',
                place: '自然博物馆',
              },
            },
          ]
        : []),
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
    on: () => {},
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
  // Connect the real frontend multipart client to the real plugin proxy. Only the browser session is stubbed.
  const { previewPrint, savePrint } = await import(
    '../../plugins/study-material-design/src/client/studio/print-api.ts'
  );
  const origin = 'http://127.0.0.1:' + proxy.address().port;
  const signed = async (path, init) => {
    const request = new Request(origin + path, init);
    const raw = Buffer.from(await request.arrayBuffer());
    const type = request.headers.get('content-type');
    const proof = signBrowser(
      process.env.YX_BROWSER_PROOF_KEY,
      't_aaaaaaaaaaaaaaaa',
      'inst_test',
      init.method,
      proofPath(path),
      type,
      raw
    );
    return fetch(origin + path, {
      method: init.method,
      headers: { 'content-type': type, 'x-yx-browser-proof': proof },
      body: raw,
    });
  };
  const target = { projectId: id, rowId: row.rowId, revision: row.revision };
  const image = new Blob([readFileSync(samples + '/5.png')], { type: 'image/png' });
  const title = new Blob([readFileSync(samples + '/0.png')], { type: 'image/png' });
  const signal = new AbortController().signal;
  const preview = (mode, input = image) => previewPrint(target, input, mode, signal, signed);
  const basic = await preview('standard');
  const hd = await preview('upscale');
  const ink = await preview('ink', title);
  assert.equal(ink.baseScan, 'skipped');
  assert.equal(basic.physical, null);
  await assert.rejects(preview('physical'), /本机/);
  assert.ok(ocrDataReady() ? ['clean', 'residue'].includes(basic.baseScan) : basic.baseScan === 'unavailable');
  assert.equal(basic.width, 480);
  assert.equal(basic.offRatio, true);
  assert.equal(hd.width, 960);
  assert.equal(hd.height, 84);
  assert.equal(hd.cropped, true);
  assert.equal(hd.print.pass, false);
  assert.equal(ink.title, '自然探索');
  assert.deepEqual(Buffer.from(await ink.vector.arrayBuffer()), readFileSync(samples + '/banner.svg'));
  assert.deepEqual((await app.inject({ url, headers: USER })).json(), before);
  await assert.rejects(savePrint({ ...ink, input: image }, signal, signed));
  await assert.rejects(savePrint({ ...hd, proofId: basic.proofId }, signal, signed));
  await assert.rejects(savePrint({ ...basic, revision: row.revision + 1 }, signal, signed));
  const assets = async () => (await app.inject({ url: '/api/assets?projectId=' + id, headers: USER })).json();
  assert.equal((await assets()).total, 0);
  const upload = await savePrint(hd, signal, signed);
  const banner = await savePrint(ink, signal, signed);
  assert.deepEqual((await app.inject({ url, headers: USER })).json(), before);
  assert.equal((await assets()).total, 2);
  assert.equal((await assets()).assets[0].printRecipe, undefined);
  const action = async (kind, payload) =>
    signed('/study/api/projects/' + id + '/materials/' + row.rowId + '/' + kind, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(payload),
    });
  for (const [assetId, version] of [
    [upload, hd],
    [banner, ink],
  ]) {
    const review = await action('review', { assetId });
    assert.equal(review.status, 200);
    const result = await review.json();
    assert.equal(result.printMode, version.mode);
    const data = await app.inject({ url: result.url.replace('/study/files', ''), headers: USER });
    assert.deepEqual(data.rawPayload, Buffer.from(await version.png.arrayBuffer()));
    const payload = { assetId, reviewKey: result.reviewKey, accepted: true };
    assert.equal((await action('complete', payload)).status, 409);
    assert.equal((await action('complete', { ...payload, reviewKey: 'old', acceptedWarnings: true })).status, 409);
    if (assetId === banner) {
      const accept = await action('complete', { ...payload, acceptedWarnings: true });
      assert.equal(accept.status, 200);
      assert.equal((await accept.json()).material.status, 'done');
      assert.equal((await action('complete', { ...payload, acceptedWarnings: true })).status, 200);
    }
  }
  assert.equal((await action('review', { assetId: upload })).status, 409);
  assert.equal((await assets()).total, 2);
  const final = (await app.inject({ url, headers: USER })).json().items[0];
  assert.equal(final.assetId, banner);
  assert.equal(final.acceptance.vector, true);
  const vector = await fetch(origin + '/study/api/assets/' + banner + '/print-source');
  assert.equal(vector.status, 200);
  assert.equal(vector.headers.get('cache-control'), 'private, no-store');
  assert.deepEqual(Buffer.from(await vector.arrayBuffer()), readFileSync(samples + '/banner.svg'));
  assert.equal((await fetch(origin + '/study/api/assets/' + upload + '/print-source')).status, 404);
  // A second row exercises local physical sizing, a real sheet edit, then final acceptance.
  const second = before.items[1];
  const small = { projectId: id, rowId: second.rowId, revision: second.revision };
  let download;
  if (pressTest) {
    const { queuePress } = await import('../../plugins/study-material-design/src/client/studio/print-api.ts');
    const source = await previewPrint(small, image, 'standard', signal, signed);
    assert.equal(source.pressAvailable, false);
    const status = async () => (await app.inject({ url, headers: USER })).json().items[1];
    await assert.rejects(queuePress(source, 3, signal, signed), /未连接/);
    await runWorker();
    const proof = await previewPrint(small, image, 'standard', signal, signed);
    assert.equal(proof.pressAvailable, true);
    assert.equal(source.proofId, proof.proofId);
    const order = (n = 3) => queuePress(proof, n, signal, signed);
    await assert.rejects(order(99));
    await assert.rejects(queuePress({ ...proof, input: title }, 3, signal, signed));
    const queued = await order();
    assert.equal(queued.state, 'queued');
    assert.equal((await order()).id, queued.id);
    await assert.rejects(order(0), /还有任务/);
    const prefix = '/study' + url + '/items/' + second.rowId + '/press/';
    const cancel = prefix + queued.id + '/cancel';
    assert.equal((await fetch(origin + cancel, { method: 'POST' })).status, 403);
    assert.equal(
      (await signed(cancel, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' }))
        .status,
      200
    );
    assert.equal((await status()).press.state, 'cancelled');
    const active = await order();
    assert.notEqual(active.id, queued.id);
    download = origin + prefix + active.id + '/proof.pdf';
    assert.equal((await fetch(download)).status, 404);
    // No browser request or open browser connection drives the independent worker.
    await runWorker();
    const item = await status();
    assert.equal(item.press.state, 'ready', item.press.error);
    assert.equal(item.press.progress, 100);
    assert.equal(item.assetId, null);
    assert.equal(item.acceptance, null);
    assert.equal(item.press.width, 1518);
    assert.equal(item.press.height, 393);
    assert.equal((await order()).id, active.id);
    const pdf = await fetch(download);
    assert.equal(pdf.status, 200);
    assert.equal(pdf.headers.get('cache-control'), 'private, no-store');
    assert.equal(pdf.headers.get('content-type'), 'application/pdf');
    const bytes = Buffer.from(await pdf.arrayBuffer());
    assert.ok(bytes.toString('ascii', 0, 5) === '%PDF-');
    assert.ok(bytes.includes('/TrimBox') && bytes.includes('/BleedBox'));
    const type = await (await fetch(origin + prefix + active.id + '/type.svg')).text();
    assert.match(type, /<path /);
    assert.match(type, /id="art-title-/);
    assert.match(type, /width="508mm" height="127mm"/);
    assert.equal(item.press.crop.length, 2);
    assert.doesNotMatch(type, /<image|<text/);
    const jpeg = await fetch(origin + prefix + active.id + '/base.jpg');
    assert.equal(jpeg.headers.get('content-type'), 'image/jpeg');
    assert.ok((await jpeg.arrayBuffer()).byteLength > 100);
    assert.equal((await fetch(download.replace(second.rowId, row.rowId))).status, 404);
    const other = { authorization: 'Bearer ' + signToken('t_bbbbbbbbbbbbbbbb') };
    const denied = await app.inject({ url: prefix.slice(6) + active.id + '/proof.pdf', headers: other });
    assert.ok([403, 404].includes(denied.statusCode));
    const project2 = await app.inject({
      method: 'POST',
      url: '/api/projects',
      headers: USER,
      payload: { name: '独立项目' },
    });
    assert.equal(project2.statusCode, 201);
    const wrongProject = download.replace(
      '/projects/' + id + '/',
      '/projects/' + project2.json().project.projectId + '/'
    );
    assert.equal((await fetch(wrongProject)).status, 404);
    if (process.argv.includes('--large')) {
      await runWorker();
      const roll = before.items[2];
      const input = new Blob([readFileSync(new URL('../../template-refs/rollup/02.jpg', import.meta.url))], {
        type: 'image/jpeg',
      });
      const raw = await previewPrint(
        { projectId: id, rowId: roll.rowId, revision: roll.revision },
        input,
        'standard',
        signal,
        signed
      );
      const big = await queuePress(raw, 3, signal, signed);
      const started = Date.now();
      const processing = runWorker();
      const concurrent = await fetch(origin + '/study' + url);
      assert.equal(concurrent.status, 200);
      assert.ok(['queued', 'running'].includes((await concurrent.json()).items[2].press.state));
      await processing;
      const ready = (await app.inject({ url, headers: USER })).json().items[2];
      assert.equal(ready.press.state, 'ready', ready.press.error);
      assert.equal(ready.press.width, 4760);
      assert.equal(ready.press.height, 11847);
      assert.equal(ready.assetId, null);
      const file = await fetch(
        origin + '/study' + url + '/items/' + roll.rowId + '/press/' + big.id + '/proof.pdf'
      );
      assert.equal(file.status, 200);
      const data = Buffer.from(await file.arrayBuffer());
      assert.deepEqual(data, readFileSync(join(process.env.YX_PRESS_DIR, big.id, 'proof.pdf')));
      console.log(
        'large: 800x2000 mm + 3 mm, 4760x11847 px, PDF ' +
          data.length +
          ' bytes, ' +
          (Date.now() - started) +
          ' ms'
      );
    }
    console.log(
      'press: offline, signed order, dedup, cancellation, detached process, tenant isolation, PDF and layers OK'
    );
  }
  const sized = await previewPrint(small, image, 'physical', signal, signed);
  assert.equal(sized.width, 1500);
  assert.equal(sized.height, 375);
  assert.equal(sized.print.pass, true);
  assert.equal(sized.cropped, true);
  const physicalId = await savePrint(sized, signal, signed);
  const nextAction = (kind, payload) =>
    signed('/study/api/projects/' + id + '/materials/' + second.rowId + '/' + kind, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(payload),
    });
  assert.equal((await nextAction('review', { assetId: banner })).status, 409);
  const previousReview = await nextAction('review', { assetId: physicalId });
  assert.equal(previousReview.status, 200);
  const oldKey = (await previousReview.json()).reviewKey;
  const edit = await signed('/study' + url + '/items/' + second.rowId, {
    method: 'PATCH',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ expectedRevision: second.revision, values: { title: '自然观察' } }),
  });
  assert.equal(edit.status, 200);
  if (pressTest) {
    assert.equal((await fetch(download)).status, 409);
    assert.equal((await app.inject({ url, headers: USER })).json().items[1].press.state, 'stale');
  }
  await assert.rejects(savePrint(sized, signal, signed));
  assert.equal(
    (
      await nextAction('complete', {
        assetId: physicalId,
        reviewKey: oldKey,
        accepted: true,
        acceptedWarnings: true,
      })
    ).status,
    409
  );
  const updated = await previewPrint(
    { ...small, revision: (await edit.json()).item.revision },
    image,
    'upscale',
    signal,
    signed
  );
  assert.equal(updated.title, '自然观察');
  const updatedId = await savePrint(updated, signal, signed);
  const reviewed = await (await nextAction('review', { assetId: updatedId })).json();
  assert.equal(reviewed.printMode, 'upscale');
  assert.equal(
    (
      await nextAction('complete', {
        assetId: updatedId,
        reviewKey: reviewed.reviewKey,
        accepted: true,
        acceptedWarnings: true,
      })
    ).status,
    200
  );
  assert.equal((await app.inject({ url, headers: USER })).json().items[1].assetId, updatedId);
  console.log('physical: 1500x375 at 75 PPI, stale save and acceptance rejected after edit, new HD accepted');
  console.log(
    'print: exact preview bytes, stale/wrong input rejected, risk gate, idempotent acceptance and archived SVG OK'
  );
} finally {
  proxy.close();
  await closeOcr();
  await app.close();
  rmSync(dir, { recursive: true, force: true });
}
