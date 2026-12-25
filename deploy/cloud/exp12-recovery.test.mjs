// Standalone cross-release check. All requests use Fastify inject and ephemeral
// tenant/browser credentials. Only the billing service and worker are synthetic.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { join } from 'node:path';
import { test } from 'node:test';
import { setTimeout } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { pilot } from '../../study-mock/server/test/desk-pilot-fixture.mjs';

const root = fileURLToPath(new URL('../../', import.meta.url));
const secret = () => randomBytes(32).toString('hex');
const worker = secret();
const env = process.env;
Object.assign(env, {
  YX_DESK_SPEND_LIMIT: '30', YX_DESK_BILLING_URL: 'http://127.0.0.1:1',
  YX_DESK_WORKER_TOKEN: worker, YX_DESK_REVIEW_TOKEN: secret(), YX_DESK_BILLING_TOKEN: secret(),
  YX_DESK_PAID: 'on',
});

async function desk(f, url, server, body) {
  const res = await f.signed(url, body, server);
  assert.equal(res.statusCode, 200);
  return res.json();
}

async function settleText(f, url, item, data) {
  const post = (command, payload) => desk(f, url, f.app, {revision: 2, command, payload});
  const service = async (path, payload = {}) => (await f.app.inject({
    url: '/api/studio/desk-worker/' + path, method: 'POST',
    headers: {...f.A, 'x-desk-worker': worker}, payload,
  })).json();
  const quote = (await post('paidQuote', {item, version: 1, mode: 'text', topic: '海河晨光'})).paid.history[0];
  assert.deepEqual(await service('claim'), {});
  const {id, model, cap} = quote;
  await post('paidConfirm', {item, version: 1, consent: true, privacyChecked: true, id, model, cap});
  assert.equal((await service('claim')).id, id);
  assert.equal((await service('result', {id, data})).accepted, true);
  // Wait for the application's regular settlement timer.
  for (let i = 0; i < 100; i++) {
    const row = (await desk(f, url, f.app)).paid.history.find(row => row.id === id);
    if (row.status === 'ready') return [url + '/results/' + row.result, data];
    await setTimeout(100);
  }
  assert.fail('模拟账单未结算');
}

test('两个个人项目和三份付费结果迁移、分别保存后，按旧键认证读回稿件和原始下载', async t => {
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    assert.equal(url, 'http://127.0.0.1:1/internal/desk-paid');
    const {id} = JSON.parse(options.body);
    return Response.json(id ? {receipt: 'fixture-' + id, charge: 0.0144, input: 1000, output: 50} :
      {available: 50, rates: {'MiniMax-M3.1-Flash': [12,48]}});
  });
  const f = await pilot(t);
  const tenant = env.YX_DESK_PILOT_TENANT;
  const second = await f.app.inject({method: 'POST', url: '/api/projects', headers: f.A,
    payload: {name: '海河研学', activityDate: '2027-04-13', school: '阳光小学', headcount: 120}});
  assert.equal(second.statusCode, 201);
  const ids = [f.projectId, second.json().project.projectId];
  const paths = ids.map(id => '/api/projects/' + id + '/studio/desk');
  const owners = server => Promise.all(ids.map(async id => {
    const project = (await server.inject({url: '/api/projects/' + id, headers: f.A})).json().project;
    assert.equal(project.tenantId, tenant);
    assert.equal(project.projectId, id);
    return project;
  }));
  const reads = server => Promise.all(paths.map(path => desk(f, path, server)));
  const source = env.YX_DESK_DB, scoped = join(f.dir, 'scoped.sqlite'), output = join(f.dir, 'back.sqlite');
  const files = [];
  for (const [index, url] of paths.entries()) {
    const post = (revision, command, payload) => desk(f, url, f.app, {revision, command, payload});
    const item = (await post(0, 'createItem', {materialId: 'poster'})).state.items[0].id;
    await post(1, 'saveDraft', {itemId: item, version: 0, design: {title: '海河', background: null}});
    for (let n = 0; n <= index; n++) {
      files.push(await settleText(f, url, item, '海河晨光-' + index + '-' + n));
    }
  }
  const expectedOwners = await owners(f.app);
  const previous = await reads(f.app);
  await f.app.close();

  const migration = spawnSync(process.execPath, [
    join(root, 'study-mock/server/src/studio/desk/migrate.mjs'), source, scoped,
  ], {env: {YX_DATA_DIR: f.dir, YX_DESK_PILOT_TENANT: tenant}, encoding: 'utf8'});
  assert.equal(migration.status, 0, migration.stderr);
  const {count, paid, reviews} = JSON.parse(migration.stdout);
  assert.deepEqual([count, paid, reviews], [2,3,0]);

  env.YX_DESK_PAID = 'off';
  env.YX_DESK_DB = scoped;
  env.YX_DESK_TENANT_MODE = 'pilot';
  const active = f.buildApp(f.deps);
  t.after(() => active.close());
  for (const url of paths) {
    await desk(f, url, active, {revision: 2, command: 'setLayout', payload: {layout: 'list'}});
  }
  const saved = await reads(active);
  assert.deepEqual(await owners(active), expectedOwners);
  await active.close();

  const recovery = spawnSync('python3', ['-B', '-c', `
from exp12_recovery import recover_pilot
from pathlib import Path
import json, sys
source, scoped, output, tenant, previous, saved, owners = json.load(sys.stdin)
recover_pilot(Path(source), Path(scoped), Path(output), tenant, previous, saved, owners=owners)
`], {encoding: 'utf8', env: {PATH: env.PATH, PYTHONPATH: join(root, 'deploy/cloud')},
    input: JSON.stringify([source, scoped, output, tenant, previous, saved, expectedOwners])});
  assert.equal(recovery.status, 0, recovery.stderr);

  delete env.YX_DESK_TENANT_MODE;
  env.YX_DESK_DB = output;
  const legacy = f.buildApp(f.deps);
  t.after(() => legacy.close());
  const back = await reads(legacy);
  for (const i of [0,1]) {
    assert.equal(back[i].revision, 3);
    for (const k of ['projectId','revision','updatedAt','state']) assert.deepEqual(back[i][k], saved[i][k]);
    assert.deepEqual(back[i].paid.history, saved[i].paid.history);
  }
  for (const [url, data] of files) assert.equal((await f.signed(url, undefined, legacy)).body, data);
});
