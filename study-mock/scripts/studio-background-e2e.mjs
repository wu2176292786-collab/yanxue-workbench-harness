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
const pressTest = true;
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
const { closeOcr } = await import('../server/src/studio/compositor/ocr.ts');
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
const projectStore = new JsonlProjectStore(join(dir, 'projects.jsonl'));
async function fresh() {
  const app = buildApp({
    projectStore,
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
    ],
  },
});
assert.equal(created.statusCode, 201);
const row = created.json().sheet.items[0];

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
  const origin = 'http://127.0.0.1:' + proxy.address().port;
  const { StudyApi } = await import('../../plugins/study-material-design/src/study-api.ts');
  const { approveBackground } = await import(
    '../../plugins/study-material-design/src/client/studio/background-batch.ts'
  );
  const { processJob, startBackground, instancePrices } = await import(
    '../../plugins/study-material-design/src/background.ts'
  );
  const { MATERIAL_BY_ID } = await import('../../plugins/study-material-design/src/client/studio/materials.ts');
  const { previewPrint, queuePress } = await import(
    '../../plugins/study-material-design/src/client/studio/print-api.ts'
  );
  const { writeFileSync } = await import('node:fs');
  const api = new StudyApi({ baseUrl: base, tenantToken: process.env.YX_TENANT_TOKEN });
  const sheet = async () => (await api.sheet(id)).items;
  const signal = AbortSignal.timeout(90000);
  const model = 'gpt-image-2',
    ratios = ['1:1', '3:2', '2:3'];
  const png = readFileSync(samples + '/5.png');
  let calls = [],
    browser = true,
    cost = 3;
  const entries = async (count = 2) =>
    (await sheet()).slice(0, count).map((row) => ({
      key: row.rowId,
      row,
      material: MATERIAL_BY_ID.get(row.materialId),
      materialId: row.materialId,
      picked: row.size.custom ? 'custom' : row.size.index,
      size: row.size,
      values: row.values,
      style: row.style,
      extra: row.extra,
      format: 'PNG',
    }));
  const original = globalThis.fetch;
  globalThis.fetch = async (path, init = {}) => {
    const prices = [{ model, creditsPerImage: cost }];
    if (String(path) === base + '/internal/instance-pricing') {
      assert.equal(init.headers.authorization, 'Bearer test-price');
      return Response.json({ imageModels: prices });
    }
    if (!String(path).startsWith('/')) {
      assert.equal(new URL(path).origin, base);
      const res = await original(path, init);
      if (!res.ok && res.status !== 409)
        console.log('backend', new URL(path).pathname, res.status, (await res.clone().text()).slice(0, 170));
      return res;
    }
    assert.ok(browser, 'unexpected browser request');
    if (path === '/__yx/credits/pricing') return Response.json({ pricing: { imageModels: prices } });
    const request = new Request(origin + path, init);
    if (request.method !== 'GET' && proofPath(path)) {
      request.headers.set(
        'x-yx-browser-proof',
        signBrowser(
          process.env.YX_BROWSER_PROOF_KEY,
          't_aaaaaaaaaaaaaaaa',
          'inst_test',
          request.method,
          proofPath(path),
          request.headers.get('content-type') ?? '',
          Buffer.from(await request.clone().arrayBuffer())
        )
      );
    }
    return original(request);
  };
  const worker = {
    api,
    price: instancePrices(base, 'test-price'),
    tools: {
      get(name) {
        return {
          async execute(args, exec) {
            assert.ok(args.prompt && args.model === model);
            if (name === 'edit_image') assert.deepEqual(readFileSync(args.source_path), png);
            calls.push(name);
            const savedTo = join(exec.agent.session.header.cwd, 'sample.png');
            writeFileSync(savedTo, png);
            return { savedTo };
          },
        };
      },
    },
  };
  const visual = async () => (await fetch('/study/api/projects/' + id + '/visual')).json();
  const approve = async (count = 2) =>
    approveBackground(id, await entries(count), await visual(), model, ratios, cost, signal, () => {});
  const pending = async () => (await api.pendingBackground(signal)).jobs;
  const state = async () => (await sheet()).map((x) => x.run?.background?.state);
  const waitFor = async (predicate) => {
    for (let i = 0; i < 400; i++) {
      if (await predicate()) return;
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
    assert.fail('timeout ' + JSON.stringify(await state()));
  };
  const post = async (path, payload) =>
    fetch('/study' + url + path, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(payload),
    });
  assert.equal(
    (await app.inject({ method: 'POST', url: url + '/runs', headers: USER, payload: { background: true } }))
      .statusCode,
    403
  );
  await approve();
  assert.deepEqual(await state(), ['queued', 'queued']);
  assert.equal(
    (
      await app.inject({
        url: '/api/studio/background/pending',
        headers: { authorization: 'Bearer ' + signToken('t_bbbbbbbbbbbbbbbb') },
      })
    ).json().jobs.length,
    0
  );
  browser = false;
  const first = (await pending())[0];
  await Promise.all([processJob(worker, first, signal), processJob(worker, first, signal)]);
  assert.deepEqual(await state(), ['candidate', 'queued']);
  assert.deepEqual(calls, ['generate_image']);
  // Start a fresh poller without retaining a single job or browser connection.
  const stop = startBackground(worker, () => assert.fail('worker error'), 20);
  try {
    await waitFor(async () => (await state())[1] === 'candidate');
  } finally {
    stop();
  }
  assert.deepEqual(calls, ['generate_image', 'generate_image']);
  const result = await sheet();
  assert.ok(result.every((r) => !r.assetId && !r.acceptance && r.run.background.candidateAssetId));
  assert.equal((await pending()).length, 0);
  console.log('PASS signed approval, tenant isolation, competing workers, restart, two unarchived candidates');
  browser = true;
  const second = result[1];
  const raw = await fetch('/study/files' + second.run.background.rawUrl);
  assert.equal(raw.status, 200);
  const image = await raw.blob();
  assert.deepEqual(Buffer.from(await image.arrayBuffer()), png);
  const review = await fetch('/study/api/projects/' + id + '/materials/' + second.rowId + '/review', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ assetId: second.run.background.candidateAssetId }),
  });
  assert.equal(review.status, 200, await review.clone().text());
  await runWorker();
  const proof = await previewPrint(
    { projectId: id, rowId: second.rowId, revision: second.revision },
    image,
    'standard',
    signal,
    fetch
  );
  const order = await queuePress(proof, 3, signal, fetch);
  assert.equal(order.state, 'queued');
  browser = false;
  await runWorker();
  assert.equal((await sheet())[1].press.state, 'ready');
  console.log('PASS review, original base to independent press worker, PDF ready while browser offline');
  browser = true;
  await approve();
  cost++;
  await processJob(worker, (await pending())[0], signal);
  assert.deepEqual(await state(), ['failed', 'stopped']);
  assert.equal(calls.length, 2);
  cost--;
  const { runId } = await approve();
  const job = (await pending())[0];
  assert.equal((await post('/runs/' + runId + '/cancel', {})).status, 200);
  await processJob(worker, job, signal);
  assert.equal((await pending()).length, 0);
  assert.equal(calls.length, 2);
  await approve();
  const change = (await sheet())[1];
  const edit = await fetch('/study' + url + '/items/' + change.rowId, {
    method: 'PATCH',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ expectedRevision: change.revision, extra: '色调清新' }),
  });
  assert.ok(edit.ok);
  await processJob(worker, (await pending())[0], signal);
  assert.deepEqual(await state(), ['failed', 'stopped']);
  assert.equal(calls.length, 2);
  console.log('PASS repricing, cancellation, change to later row stops whole run');
  const hero = await api.uploadAsset(
    { filename: 'hero.png', data: png, contentType: 'image/png', projectId: id },
    signal
  );
  const setHero = async () =>
    app.inject({
      method: 'PUT',
      url: '/api/projects/' + id + '/visual/hero',
      headers: USER,
      payload: { assetId: hero.asset.id },
    });
  assert.equal((await setHero()).statusCode, 200);
  await approve();
  await setHero();
  await processJob(worker, (await pending())[0], signal);
  assert.deepEqual(await state(), ['failed', 'stopped']);
  await approve();
  await processJob(
    {
      ...worker,
      tools: {
        get: () => ({
          parameters: { type: 'object', required: ['other'] },
          execute() {
            throw Error('schema');
          },
        }),
      },
    },
    (
      await pending()
    )[0],
    signal
  );
  assert.deepEqual(await state(), ['failed', 'stopped']);
  assert.equal((await sheet())[0].run.claimed, false);
  await approve();
  await processJob(worker, (await pending())[0], signal);
  assert.deepEqual(await state(), ['candidate', 'queued']);
  assert.equal(calls[2], 'edit_image');
  const failJob = (await pending())[0];
  let failed = 0;
  await processJob(
    {
      ...worker,
      tools: {
        get: () => ({
          execute() {
            failed++;
            throw Error('upstream timeout');
          },
        }),
      },
    },
    failJob,
    signal
  );
  await processJob(worker, failJob, signal);
  assert.deepEqual(await state(), ['candidate', 'unknown']);
  assert.equal(failed, 1);
  assert.equal(calls.length, 3);
  console.log('PASS hero drift, schema rejected before claim, image edit, lost response never retried');
  await approve();
  const stale = (await pending())[0];
  const body = { runId: stale.runId, unitPrice: stale.price };
  const preview = await api.sheetDispatch(id, row.rowId, signal, { ...body, preview: true });
  await api.sheetDispatch(id, row.rowId, signal, { ...body, generationKey: preview.generationKey });
  assert.equal((await pending()).length, 0);
  assert.equal((await api.pendingBackground(signal)).active, true);
  const reopened = new JsonlProjectStore(join(dir, 'projects.jsonl'));
  assert.ok((await reopened.listMaterials(id))[0].specs.studio.run.claimedAt);
  const crashed = (await projectStore.listMaterials(id))[0];
  crashed.specs.studio.run.claimedAt -= 16 * 60 * 1000;
  await projectStore.patchMaterial(id, crashed.id, { specs: crashed.specs });
  assert.deepEqual(await state(), ['unknown', 'queued']);
  await processJob(worker, (await pending())[0], signal);
  assert.deepEqual(await state(), ['unknown', 'failed']);
  assert.equal(calls.length, 3);
  console.log('PASS simulated process death, timed-out claim quarantined, no subsequent paid dispatch');
  assert.equal((await api.pendingBackground(signal)).active, false);
  for (const [code, message] of [
    ['credits_insufficient', '积分余额不足'],
    ['budget_exhausted', '成本上限'],
  ]) {
    await approve();
    await processJob(
      {
        ...worker,
        tools: {
          get: () => ({
            execute() {
              throw Error(code);
            },
          }),
        },
      },
      (
        await pending()
      )[0],
      signal
    );
    assert.deepEqual(await state(), ['failed', 'stopped']);
    assert.ok((await sheet())[0].run.background.reason.includes(message));
  }
  const approved = await approve();
  await processJob(
    {
      ...worker,
      attachment: async () => png,
      tools: {
        get: () => ({
          async execute() {
            const cancelled = await post('/runs/' + approved.runId + '/cancel', {});
            assert.equal((await cancelled.json()).cancelled, 1);
            return { attachment: { attachmentId: 'offline-attachment' } };
          },
        }),
      },
    },
    (
      await pending()
    )[0],
    signal
  );
  assert.deepEqual(await state(), ['candidate', undefined]);
  console.log('PASS distinct cost errors, cancel during generation preserves claimed row, attachment-only result');
  const freshEntry = { ...(await entries(1))[0], key: 'new:banner', row: undefined };
  await approveBackground(id, [freshEntry], await visual(), model, ratios, cost, signal, () => {});
  const newJob = (await pending())[0];
  assert.notEqual(newJob.rowId, row.rowId);
  await processJob(
    {
      ...worker,
      api: new Proxy(api, {
        get(target, field) {
          if (field === 'composeCandidate')
            return async () => {
              throw Error('compose failed');
            };
          return Reflect.get(target, field);
        },
      }),
    },
    newJob,
    signal
  );
  const partial = (await sheet()).find((r) => r.rowId === newJob.rowId);
  assert.equal(partial.run.background.state, 'unknown');
  assert.ok(partial.run.background.rawUrl && !partial.assetId);
  assert.equal((await pending()).length, 0);
  console.log('PASS new sheet row, failed composition preserves original and stops without paid retry');
} finally {
  await new Promise((resolve) => proxy.close(resolve));
  await app.close();
  await closeOcr();
  rmSync(dir, { recursive: true, force: true });
}
