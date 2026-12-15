import './suite-env.mjs';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import pg from 'pg';
import { fileURLToPath } from 'node:url';
import { runMigrations } from '../src/db/pool.ts';
import { JsonlProjectStore, PostgresProjectStore } from '../src/projects/store.ts';

const migrationsDir = fileURLToPath(new URL('../migrations/', import.meta.url));
const TEST_DATABASE_URL = process.env.YX_TEST_DATABASE_URL;

const project = (id = 'p_cas_test') => ({
  projectId: id,
  userId: 'u_test',
  tenantId: null,
  workspaceId: null,
  anonKey: null,
  name: '原子写入测试',
  school: null,
  theme: null,
  activityDate: null,
  location: null,
  audience: null,
  headcount: null,
  courses: [],
  logoUploadId: null,
  brandColor: null,
  extra: {},
  status: 'active',
  createdAt: 1000,
  updatedAt: 1000,
});
const row = (id = 'pm_cas_test') => ({
  id,
  materialId: 'poster',
  quantity: 1,
  specs: { studio: { rev: 1, values: { title: '初稿' } } },
  status: 'pending',
  taskId: null,
  assetId: null,
  createdAt: 1000,
  updatedAt: 1000,
});

async function exercise(store, t) {
  const id = 'p_cas_' + randomUUID().replaceAll('-', '').slice(0, 12);
  const materialId = 'pm_cas_' + randomUUID().replaceAll('-', '').slice(0, 12);
  const baseRow = row(materialId);
  await store.createProject(project(id), [baseRow]);
  const before = (await store.listMaterials(id))[0];
  await store.patchMaterial(id, materialId, { quantity: 2 }, before);
  const after = (await store.listMaterials(id))[0];
  assert.equal(after.quantity, 2);
  await assert.rejects(
    () => store.patchMaterial(id, materialId, { quantity: 3 }, before),
    (error) => error?.code === 'revision_conflict' && error?.status === 409,
  );
  assert.equal((await store.listMaterials(id))[0].quantity, 2);
  await store.patchMaterial(id, materialId, { specs: { studio: { rev: 2, values: { title: '二稿' } } } }, after);
  assert.equal((await store.listMaterials(id))[0].specs.studio.rev, 2);
}

test('jsonl project store compare-and-set rejects stale material snapshots', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'yx-project-cas-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  await exercise(new JsonlProjectStore(join(dir, 'projects.jsonl')), t);
});

test('batch material patches are all-or-nothing when one row is stale', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'yx-project-cas-batch-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const store = new JsonlProjectStore(join(dir, 'projects.jsonl'));
  const id = 'p_cas_batch';
  const first = { ...row('pm_cas_batch_a'), quantity: 1 };
  const second = { ...row('pm_cas_batch_b'), quantity: 1 };
  await store.createProject(project(id), [first, second]);
  const rows = await store.listMaterials(id);
  await store.patchMaterials(id, [
    { rowId: first.id, patch: { quantity: 2 }, expectedRow: rows.find((entry) => entry.id === first.id) },
    { rowId: second.id, patch: { quantity: 2 }, expectedRow: rows.find((entry) => entry.id === second.id) },
  ]);
  assert.deepEqual((await store.listMaterials(id)).map((entry) => entry.quantity), [2, 2]);
  const current = await store.listMaterials(id);
  const currentSecond = current.find((entry) => entry.id === second.id);
  const currentFirst = current.find((entry) => entry.id === first.id);
  assert.ok(currentFirst && currentSecond);
  const staleSecond = { ...currentSecond, quantity: 1 };
  await assert.rejects(
    () => store.patchMaterials(id, [
      { rowId: first.id, patch: { quantity: 3 }, expectedRow: currentFirst },
      { rowId: second.id, patch: { quantity: 3 }, expectedRow: staleSecond },
    ]),
    (error) => error?.code === 'revision_conflict',
  );
  assert.deepEqual((await store.listMaterials(id)).map((entry) => entry.quantity), [2, 2], 'first row must not be written when the second is stale');
});

test('postgres project store compare-and-set rejects stale material snapshots', { skip: !TEST_DATABASE_URL }, async (t) => {
  const schema = 'project_cas_test_' + randomUUID().replaceAll('-', '');
  const root = new pg.Pool({ connectionString: TEST_DATABASE_URL });
  await root.query(`CREATE SCHEMA ${schema}`);
  const pool = new pg.Pool({ connectionString: TEST_DATABASE_URL, options: `-c search_path=${schema}` });
  t.after(async () => {
    await pool.end();
    await root.query(`DROP SCHEMA ${schema} CASCADE`);
    await root.end();
  });
  await runMigrations(pool, migrationsDir);
  await exercise(new PostgresProjectStore(pool), t);
});


test('postgres batch material patches roll back every row when one row is stale', { skip: !TEST_DATABASE_URL }, async (t) => {
  const schema = 'project_cas_batch_' + randomUUID().replaceAll('-', '');
  const root = new pg.Pool({ connectionString: TEST_DATABASE_URL });
  await root.query(`CREATE SCHEMA ${schema}`);
  const pool = new pg.Pool({ connectionString: TEST_DATABASE_URL, max: 4, options: `-c search_path=${schema}` });
  t.after(async () => {
    await pool.end();
    await root.query(`DROP SCHEMA ${schema} CASCADE`);
    await root.end();
  });
  await runMigrations(pool, migrationsDir);
  const store = new PostgresProjectStore(pool);
  const id = 'p_cas_batch_pg';
  const first = { ...row('pm_cas_batch_pg_a'), quantity: 1 };
  const second = { ...row('pm_cas_batch_pg_b'), quantity: 1 };
  await store.createProject(project(id), [first, second]);
  const rows = await store.listMaterials(id);
  await store.patchMaterials(id, [
    { rowId: first.id, patch: { quantity: 2 }, expectedRow: rows.find((entry) => entry.id === first.id) },
    { rowId: second.id, patch: { quantity: 2 }, expectedRow: rows.find((entry) => entry.id === second.id) },
  ]);
  assert.deepEqual((await store.listMaterials(id)).map((entry) => entry.quantity), [2, 2]);
  const current = await store.listMaterials(id);
  const currentFirst = current.find((entry) => entry.id === first.id);
  const currentSecond = current.find((entry) => entry.id === second.id);
  assert.ok(currentFirst && currentSecond);
  await assert.rejects(
    () => store.patchMaterials(id, [
      { rowId: first.id, patch: { quantity: 3 }, expectedRow: currentFirst },
      { rowId: second.id, patch: { quantity: 3 }, expectedRow: { ...currentSecond, quantity: 1 } },
    ]),
    (error) => error?.code === 'revision_conflict',
  );
  assert.deepEqual((await store.listMaterials(id)).map((entry) => entry.quantity), [2, 2], 'postgres transaction must roll back the first row too');
});

test('postgres concurrent compare-and-set admits exactly one writer', { skip: !TEST_DATABASE_URL }, async (t) => {
  const schema = 'project_cas_race_' + randomUUID().replaceAll('-', '');
  const root = new pg.Pool({ connectionString: TEST_DATABASE_URL });
  await root.query(`CREATE SCHEMA ${schema}`);
  const pool = new pg.Pool({ connectionString: TEST_DATABASE_URL, max: 4, options: `-c search_path=${schema}` });
  t.after(async () => {
    await pool.end();
    await root.query(`DROP SCHEMA ${schema} CASCADE`);
    await root.end();
  });
  await runMigrations(pool, migrationsDir);
  const store = new PostgresProjectStore(pool);
  const id = 'p_cas_race';
  const materialId = 'pm_cas_race';
  const baseRow = row(materialId);
  await store.createProject(project(id), [baseRow]);
  const before = (await store.listMaterials(id))[0];
  const outcomes = await Promise.allSettled([
    store.patchMaterial(id, materialId, { status: 'done', assetId: 'a_first' }, before),
    store.patchMaterial(id, materialId, { status: 'done', assetId: 'a_second' }, before),
  ]);
  assert.equal(outcomes.filter((entry) => entry.status === 'fulfilled').length, 1);
  assert.equal(outcomes.filter((entry) => entry.status === 'rejected').length, 1);
  const final = (await store.listMaterials(id))[0];
  assert.ok(final.assetId === 'a_first' || final.assetId === 'a_second');
});
