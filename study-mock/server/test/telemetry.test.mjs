/**
 * 使用埋点：记了什么、没记什么（内容）、汇总怎么算、按租户隔离、写失败不影响业务。
 * 全程内存里的埋点和 JSONL 临时目录，不调任何外部服务。
 */
process.env.TENANT_AUTH_MODE = 'optional';
process.env.TENANT_TOKEN_SECRET = 'test-tenant-secret-for-telemetry-suite-012345';
process.env.AUTH_REQUIRED = 'false';
// 测试里没有实例代理来签浏览器操作证明：让不带 x-yx-actor 的请求算用户（只在 NODE_ENV=test 下生效）。
process.env.NODE_ENV = 'test';
process.env.YX_LOCAL_TRUST_BROWSER = '1';

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createHmac } from 'node:crypto';
import { mkdtempSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';

process.env.YX_DATA_DIR = mkdtempSync(join(tmpdir(), 'yx-telemetry-'));

const { buildApp } = await import('../src/app.ts');
const { JsonlProjectStore } = await import('../src/projects/store.ts');
const { JsonlPlanningStore } = await import('../src/planning/store.ts');
const { JsonlVisualStore } = await import('../src/visual/store.ts');
const { MemoryAuthStore } = await import('../src/auth/store.ts');
const { LocalStorageDriver } = await import('../src/storage/index.ts');
const { LogSmsSender } = await import('../src/auth/sms.ts');
const { JsonlTelemetry, MemoryTelemetry } = await import('../src/telemetry/index.ts');

const SECRET = process.env.TENANT_TOKEN_SECRET;
const b64url = (value) => Buffer.from(JSON.stringify(value)).toString('base64url');
function signToken(tenantId) {
  const now = Math.floor(Date.now() / 1000);
  const head = b64url({ alg: 'HS256', typ: 'JWT' });
  const payload = b64url({ iss: 'yanxue-spawner', aud: 'yanxue-study-backend', sub: tenantId, iat: now, nbf: now, exp: now + 3600, scope: 'study:read study:write' });
  return `${head}.${payload}.${createHmac('sha256', SECRET).update(`${head}.${payload}`).digest('base64url')}`;
}
const USER = { authorization: `Bearer ${signToken('t_aaaaaaaaaaaaaaaa')}` };
const AGENT = { ...USER, 'x-yx-actor': 'agent' };
const OTHER = { authorization: `Bearer ${signToken('t_bbbbbbbbbbbbbbbb')}` };

async function fresh(telemetry = new MemoryTelemetry()) {
  const dir = mkdtempSync(join(tmpdir(), 'yx-telemetry-app-'));
  const app = buildApp({
    projectStore: new JsonlProjectStore(join(dir, 'projects.jsonl')),
    planningStore: new JsonlPlanningStore(join(dir, 'planning.jsonl')),
    visualStore: new JsonlVisualStore(join(dir, 'visual.jsonl')),
    storage: new LocalStorageDriver(), authStore: new MemoryAuthStore(), smsSender: new LogSmsSender(),
    drivers: { storage: 'local', authStore: 'memory' },
    telemetry,
  });
  const created = await app.inject({ method: 'POST', url: '/api/projects', headers: USER, payload: { name: '湿地观鸟自然探索研学营', school: '阳光实验小学', theme: '湿地生态与候鸟观察' } });
  const id = created.json().project.projectId;
  const sheet = (method, path, payload, headers = USER) => app.inject({ method, url: `/api/projects/${id}/studio/sheet${path}`, headers, ...(payload === undefined ? {} : { payload }) });
  return { app, id, sheet, telemetry, dir };
}
const brief = (events) => events.map((e) => [e.actor, e.op, e.outcome, e.code]);

test('物料清单的每个操作记一条：谁、做了什么、成了还是被哪条规则拦了', async () => {
  const { sheet, telemetry, id } = await fresh();
  const rowId = (await sheet('POST', '/items', { items: [{ materialId: 'banner', values: { subtitle: '走进自然' }, evidence: { subtitle: '用户说：走进自然' } }] }, AGENT)).json().added[0].rowId;
  await sheet('GET', '', undefined, AGENT);
  await sheet('GET', '');
  await sheet('POST', `/items/${rowId}/prompt`, {}, AGENT);
  await sheet('POST', `/items/${rowId}/confirm`, {});
  await sheet('PATCH', `/items/${rowId}`, { expectedRevision: 2, values: { subtitle: '候鸟季' } });
  await sheet('PATCH', `/items/${rowId}`, { expectedRevision: 3, values: { subtitle: '改回去' }, evidence: { subtitle: '用户说：改回去' } }, AGENT);
  await sheet('PATCH', `/items/${rowId}`, { expectedRevision: 1, quantity: 2 });
  await sheet('POST', `/items/${rowId}/prompt`, { model: 'minimax-H3' });
  assert.deepEqual(brief(telemetry.events), [
    ['agent', 'sheet.add', 'ok', null],
    ['agent', 'sheet.read', 'ok', null],
    ['agent', 'sheet.request_generation', 'rejected', 'unconfirmed_row'],
    ['user', 'sheet.confirm', 'ok', null],
    ['user', 'sheet.edit', 'ok', null],
    ['agent', 'sheet.edit', 'rejected', 'user_owned'],
    ['user', 'sheet.edit', 'rejected', 'sheet_conflict'],
    ['user', 'sheet.request_generation', 'ok', null],
  ], '用户读清单不记（界面每次回到窗口都会读）');
  assert.ok(telemetry.events.every((e) => e.projectId === id && e.tenantId === 't_aaaaaaaaaaaaaaaa'));
  assert.deepEqual(telemetry.events[0].meta, { rows: 1, agentFieldsWritten: 1 }, '项目带入的字段不算 Agent 写的');
  assert.deepEqual(telemetry.events[4].meta, { agentFieldsWritten: 0, agentFieldsOverwritten: 1 });
});

test('只记元数据：事件里没有任何填写的文字', async () => {
  const { sheet, telemetry } = await fresh();
  await sheet('POST', '/items', { items: [{ materialId: 'banner', values: { subtitle: '这句口号不该出现在埋点里' }, evidence: { subtitle: '用户说：这句口号不该出现在埋点里' }, extra: '补充要求也不该出现' }] }, AGENT);
  const dump = JSON.stringify(telemetry.events);
  for (const text of ['这句口号', '补充要求', '湿地观鸟', '阳光实验小学']) assert.ok(!dump.includes(text), text);
});

test('策划工作台：写入和被拒绝都记；Agent 确认阶段被拦下也记', async () => {
  const { app, id, telemetry } = await fresh();
  const base = `/api/projects/${id}/planning`;
  const doc = (await app.inject({ method: 'GET', url: base, headers: AGENT })).json();
  await app.inject({ method: 'PATCH', url: base, headers: AGENT, payload: { expectedRevision: doc.revision, requirements: { teachers: 4 } } });
  await app.inject({ method: 'PATCH', url: base, headers: AGENT, payload: { expectedRevision: doc.revision, requirements: { teachers: 5 } } });
  await app.inject({ method: 'POST', url: `${base}/stages/requirements/confirm`, headers: AGENT, payload: { expectedRevision: doc.revision + 1 } });
  await app.inject({ method: 'POST', url: `${base}/ahead`, headers: AGENT, payload: { expectedRevision: doc.revision + 1, through: 'curriculum' } });
  await app.inject({ method: 'POST', url: `${base}/ahead`, headers: USER, payload: { expectedRevision: doc.revision + 1, through: 'curriculum' } });
  assert.deepEqual(brief(telemetry.events), [
    ['agent', 'planning.read', 'ok', null],
    ['agent', 'planning.edit', 'ok', null],
    ['agent', 'planning.edit', 'rejected', 'revision_conflict'],
    ['agent', 'planning.confirm_stage', 'rejected', 'user_only'],
    ['agent', 'planning.allow_ahead', 'rejected', 'user_only'],
    ['user', 'planning.allow_ahead', 'ok', null],
  ]);
});

test('界面事件：只收白名单里的事件和字段，自由文本不收', async () => {
  const { app, id, telemetry } = await fresh();
  const post = (payload) => app.inject({ method: 'POST', url: '/api/telemetry/ui', headers: USER, payload });
  assert.equal((await post({ event: 'ui.sheet_confirm_click', projectId: id, meta: { msSinceShown: 812.6, all: false, rows: 1, note: '不在白名单里' } })).statusCode, 200);
  assert.equal((await post({ event: 'ui.generate_click', projectId: id, meta: { materialId: 'banner', fromSheet: true, smart: '这是一段自由文本，不该被收下' } })).statusCode, 200);
  assert.equal((await post({ event: 'ui.something_else', meta: {} })).json().error, 'unknown_event');
  assert.deepEqual(telemetry.events.map((e) => [e.op, e.meta]), [
    ['ui.sheet_confirm_click', { msSinceShown: 813, all: false, rows: 1 }],
    ['ui.generate_click', { materialId: 'banner', fromSheet: true }],
  ]);
});

test('汇总：各操作次数、被拦原因、Agent 写的字段被用户改掉的比例、确认前停留多久', async () => {
  const { app, sheet, id } = await fresh();
  const rowId = (await sheet('POST', '/items', { items: [{ materialId: 'banner', values: { subtitle: '走进自然', organization: '东滩研学社' }, evidence: { subtitle: '用户说：走进自然', organization: '用户说：东滩研学社' } }] }, AGENT)).json().added[0].rowId;
  await sheet('POST', `/items/${rowId}/prompt`, {}, AGENT);
  await sheet('POST', `/items/${rowId}/confirm`, {});
  await sheet('PATCH', `/items/${rowId}`, { expectedRevision: 2, values: { subtitle: '候鸟季' } });
  for (const ms of [600, 1500, 9000]) await app.inject({ method: 'POST', url: '/api/telemetry/ui', headers: USER, payload: { event: 'ui.sheet_confirm_click', projectId: id, meta: { msSinceShown: ms } } });
  const summary = (await app.inject({ method: 'GET', url: '/api/telemetry/summary?days=7', headers: USER })).json();
  assert.equal(summary.projects, 1);
  assert.deepEqual(summary.ops['sheet.add'], { user: 0, agent: 1, rejected: 0 });
  assert.deepEqual(summary.ops['sheet.request_generation'], { user: 0, agent: 1, rejected: 1 });
  assert.deepEqual(summary.rejections, { unconfirmed_row: { user: 0, agent: 1 } });
  assert.deepEqual(summary.sheet, { agentFieldsWritten: 2, agentFieldsOverwrittenByUser: 1, agentOverwriteRate: 0.5 });
  assert.deepEqual(summary.confirm, { clicks: 3, medianMs: 1500, under2s: 2 });
  const other = (await app.inject({ method: 'GET', url: '/api/telemetry/summary', headers: OTHER })).json();
  assert.deepEqual([other.events, other.sheet.agentOverwriteRate], [0, null], '别的租户看不到，也不会除以零');
});

test('落盘：一行一个事件，重启后读得回来；写失败不影响业务', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'yx-telemetry-file-'));
  const file = join(dir, 'telemetry.jsonl');
  const { sheet } = await fresh(new JsonlTelemetry(file));
  await sheet('POST', '/items', { items: [{ materialId: 'banner' }] });
  assert.equal(readFileSync(file, 'utf8').trim().split('\n').length, 1);
  assert.equal(new JsonlTelemetry(file).read('t_aaaaaaaaaaaaaaaa', 0)[0].op, 'sheet.add');
  const broken = { record() { throw new Error('disk full'); }, read: () => [] };
  const failing = await fresh(broken);
  const resp = await failing.sheet('POST', '/items', { items: [{ materialId: 'banner' }] });
  assert.equal(resp.statusCode, 201, '埋点写不进去，请求照常成功');
});

test('没开埋点时：业务照常，汇总接口如实说没开启', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'yx-telemetry-off-'));
  const app = buildApp({ projectStore: new JsonlProjectStore(join(dir, 'projects.jsonl')), storage: new LocalStorageDriver(), authStore: new MemoryAuthStore(), smsSender: new LogSmsSender(), drivers: { storage: 'local', authStore: 'memory' } });
  assert.equal((await app.inject({ method: 'GET', url: '/api/telemetry/summary', headers: USER })).statusCode, 503);
  assert.equal((await app.inject({ method: 'POST', url: '/api/telemetry/ui', headers: USER, payload: { event: 'ui.stage_view', meta: { stage: 'requirements' } } })).statusCode, 200);
});
