/**
 * Workspace overview aggregate tests — the Mission Control home must only see
 * numbers derived from stored projects and material statuses.
 */
import './suite-env.mjs';

import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';

const { buildApp } = await import('../src/app.ts');
const { JsonlProjectStore } = await import('../src/projects/store.ts');
const { MemoryAuthStore } = await import('../src/auth/store.ts');
const { LocalStorageDriver } = await import('../src/storage/index.ts');
const { LogSmsSender } = await import('../src/auth/sms.ts');
const { parseActivityDate } = await import('../src/workspace/overview.ts');

function freshApp(tag) {
  const dir = mkdtempSync(join(tmpdir(), `yxws-${tag}-`));
  const projectStore = new JsonlProjectStore(join(dir, 'projects.jsonl'));
  const app = buildApp({
    storage: new LocalStorageDriver(),
    authStore: new MemoryAuthStore(),
    smsSender: new LogSmsSender(),
    drivers: { storage: 'local', authStore: 'memory' },
    projectStore,
  });
  return { app, projectStore };
}

async function create(app, payload) {
  const res = await app.inject({
    method: 'POST',
    url: '/api/projects',
    payload: { name: '测试研学项目', activityDate: '2026-12-25', headcount: 80, ...payload },
  });
  assert.equal(res.statusCode, 201, res.body);
  return res.json().project.projectId;
}

async function addMaterials(app, id, materials) {
  const res = await app.inject({ method: 'POST', url: `/api/projects/${id}/materials`, payload: { materials } });
  assert.equal(res.statusCode, 201, res.body);
  return res.json().materials;
}

describe('parseActivityDate', () => {
  const now = new Date('2026-12-03T00:00:00Z');
  test('ISO single day and range', () => {
    assert.deepEqual(parseActivityDate('2026-12-25', now), { start: '2026-12-25', end: '2026-12-25', assumedYear: false });
    assert.deepEqual(parseActivityDate('2026-04-15至2026-04-17', now), { start: '2026-04-15', end: '2026-04-17', assumedYear: false });
  });
  test('Chinese dates with an inherited month/year', () => {
    assert.deepEqual(parseActivityDate('2025年1月20日 – 1月24日', now), { start: '2025-01-20', end: '2025-01-24', assumedYear: false });
  });
  test('missing year is assumed, missing month inherits', () => {
    assert.deepEqual(parseActivityDate('12月24日', now), { start: '2026-12-24', end: '2026-12-24', assumedYear: true });
  });
  test('unparseable text returns null instead of a guess', () => {
    assert.equal(parseActivityDate('待定', now), null);
    assert.equal(parseActivityDate('', now), null);
  });
});

describe('GET /api/workspace/overview', () => {
  test('empty store is all zeros, not placeholder content', async () => {
    const { app } = freshApp('empty');
    const res = await app.inject({ method: 'GET', url: '/api/workspace/overview' });
    assert.equal(res.statusCode, 200);
    const body = res.json();
    assert.deepEqual(body.stats, { activeProjects: 0, pendingConfirmation: 0, doneToday: 0 });
    assert.deepEqual(body.todos, []);
    assert.deepEqual(body.schedule.items, []);
    assert.deepEqual(body.projects, []);
  });

  test('project without materials produces a plan-confirmation todo', async () => {
    const { app } = freshApp('plan');
    const id = await create(app, { name: '西溪湿地研学' });
    const res = await app.inject({ method: 'GET', url: '/api/workspace/overview' });
    const body = res.json();
    assert.equal(body.stats.activeProjects, 1);
    assert.equal(body.stats.pendingConfirmation, 1);
    assert.equal(body.todos.length, 1);
    assert.equal(body.todos[0].kind, '方案确认');
    assert.equal(body.todos[0].projectId, id);
    assert.equal(body.projects[0].stage, 'plan');
    assert.equal(body.projects[0].activityStart, '2026-12-25');
    assert.equal(body.schedule.items.length, 1);
    assert.equal(body.schedule.items[0].start, '2026-12-25');
  });

  test('material statuses drive counts, stage and done-today', async () => {
    const { app, projectStore } = freshApp('materials');
    const id = await create(app, { name: '冬季滑雪研学' });
    const rows = await addMaterials(app, id, [
      { materialId: 'poster', quantity: 2 },
      { materialId: 'badge', quantity: 120 },
    ]);
    await projectStore.patchMaterial(id, rows[0].id, { status: 'done' });

    let body = (await app.inject({ method: 'GET', url: '/api/workspace/overview' })).json();
    assert.equal(body.stats.doneToday, 1, 'a done row updated now counts for today');
    assert.equal(body.projects[0].stage, 'material');
    assert.equal(body.todos[0].kind, '清单确认');
    assert.match(body.todos[0].title, /1 项待生成物料/);

    await projectStore.patchMaterial(id, rows[1].id, { status: 'done' });
    body = (await app.inject({ method: 'GET', url: '/api/workspace/overview' })).json();
    assert.equal(body.projects[0].stage, 'done');
    assert.equal(body.stats.pendingConfirmation, 0, 'completed projects are not waiting on confirmation');
    assert.equal(body.todos[0].kind, '交付');
  });

  test('failed rows surface a review todo and archived projects leave the counters', async () => {
    const { app, projectStore } = freshApp('failed');
    const id = await create(app, { name: '待审核项目' });
    const rows = await addMaterials(app, id, [{ materialId: 'poster', quantity: 1 }]);
    await projectStore.patchMaterial(id, rows[0].id, { status: 'failed' });
    let body = (await app.inject({ method: 'GET', url: '/api/workspace/overview' })).json();
    assert.equal(body.todos[0].kind, '审核');

    await app.inject({ method: 'POST', url: `/api/projects/${id}/archive` });
    body = (await app.inject({ method: 'GET', url: '/api/workspace/overview' })).json();
    assert.equal(body.stats.activeProjects, 0);
    assert.deepEqual(body.todos, []);
    assert.deepEqual(body.schedule.items, []);
  });
});
