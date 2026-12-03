/**
 * Migration runner tests — gated behind YX_TEST_DATABASE_URL.
 * Verifies: schema_migrations bookkeeping, forward-only idempotency,
 * expected tables exist after 001_initial.sql.
 */
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import pg from 'pg';
import { runMigrations } from '../src/db/pool.ts';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const TEST_URL = process.env.YX_TEST_DATABASE_URL;
const migrationsDir = join(dirname(fileURLToPath(import.meta.url)), '..', 'migrations');
const describe = TEST_URL ? test : test.skip;

let pool;

before(async () => {
  if (!TEST_URL) return;
  pool = new pg.Pool({ connectionString: TEST_URL, max: 2 });
  // Clean slate: drop everything the migration creates (test database only).
  await pool.query('DROP TABLE IF EXISTS schema_migrations, sessions, users, verification_codes, projects, project_materials, templates, asset_folders, assets, workspace_invites, workspace_members, workspaces CASCADE');
});

after(async () => {
  if (pool) await pool.end();
});

describe('migrations: first run applies every migration file in order and records them', async () => {
  const result = await runMigrations(pool, migrationsDir);
  const expected = ['001_initial.sql', '003_wechat.sql', '004_projects.sql', '008_templates.sql', '009_assets.sql', '010_workspaces.sql', '011_tenants.sql'];
  assert.deepEqual(result.applied, expected);
  const { rows } = await pool.query('SELECT name FROM schema_migrations');
  assert.deepEqual(rows.map((r) => r.name), expected);
});

describe('migrations: expected tables exist', async () => {
  const { rows } = await pool.query(
    `SELECT table_name FROM information_schema.tables
     WHERE table_schema = 'public' ORDER BY table_name`,
  );
  const names = rows.map((r) => r.table_name);
  for (const expected of ['schema_migrations', 'users', 'sessions', 'verification_codes', 'projects', 'project_materials', 'templates', 'asset_folders', 'assets', 'workspaces', 'workspace_members', 'workspace_invites']) {
    assert.ok(names.includes(expected), `missing table ${expected}`);
  }
});

describe('migrations: re-running is a no-op (forward-only, idempotent)', async () => {
  const result = await runMigrations(pool, migrationsDir);
  assert.deepEqual(result.applied, []);
  assert.equal(result.alreadyApplied, 7);
});

describe('migrations: 010_workspaces — ownership columns and one personal space per user', async () => {
  const cols = async (table) =>
    (await pool.query(
      `SELECT column_name FROM information_schema.columns WHERE table_name = $1`,
      [table],
    )).rows.map((r) => r.column_name);
  assert.ok((await cols('projects')).includes('workspace_id'));
  assert.ok((await cols('templates')).includes('workspace_id'));
  assert.ok((await cols('assets')).includes('workspace_id'));
  assert.ok((await cols('projects')).includes('anon_key'));

  await pool.query(`INSERT INTO users (id, phone) VALUES ('u_ws1', '13800000101'), ('u_ws2', '13800000102')`);
  await pool.query(
    `INSERT INTO workspaces (id, name, owner_user_id, kind) VALUES ('ws_a', '个人', 'u_ws1', 'personal')`,
  );
  await assert.rejects(
    () =>
      pool.query(
        `INSERT INTO workspaces (id, name, owner_user_id, kind) VALUES ('ws_b', '第二个个人空间', 'u_ws1', 'personal')`,
      ),
    undefined,
    'a user may only have one personal workspace',
  );
  // Team spaces are unlimited.
  await pool.query(`INSERT INTO workspaces (id, name, owner_user_id, kind) VALUES ('ws_t', '团队', 'u_ws1', 'team')`);
  await assert.rejects(
    () =>
      pool.query(
        `INSERT INTO workspace_members (workspace_id, user_id, role) VALUES ('ws_t', 'u_ws2', 'superuser')`,
      ),
    undefined,
    'unknown roles must violate the CHECK constraint',
  );
});

describe('migrations: 011_tenants — tenant columns on projects/templates/assets', async () => {
  const cols = async (table) =>
    (await pool.query(
      `SELECT column_name FROM information_schema.columns WHERE table_name = $1`,
      [table],
    )).rows.map((r) => r.column_name);
  assert.ok((await cols('projects')).includes('tenant_id'));
  assert.ok((await cols('templates')).includes('tenant_id'));
  assert.ok((await cols('assets')).includes('tenant_id'));
  assert.ok((await cols('asset_folders')).includes('tenant_id'));

  // assets.tenant_id is a generated column over the JSONB record.
  await pool.query(
    `INSERT INTO assets (record) VALUES ($1::jsonb)`,
    [JSON.stringify({ id: 'a_tenant_probe', kind: 'upload', tags: [], tenantId: 't_mig_probe', createdAt: '2026-01-01T00:00:00Z' })],
  );
  const { rows } = await pool.query('SELECT tenant_id FROM assets WHERE id = $1', ['a_tenant_probe']);
  assert.equal(rows[0].tenant_id, 't_mig_probe');
});

describe('migrations: users.phone is unique', async () => {
  await pool.query(`INSERT INTO users (id, phone) VALUES ('u_mig1', '13800000001')`);
  await assert.rejects(() => pool.query(`INSERT INTO users (id, phone) VALUES ('u_mig2', '13800000001')`));
});

describe('migrations: 003_wechat — phone nullable, wechat_openid unique when present', async () => {
  // wechat-only users carry no phone (NULL since 003)
  await pool.query(`INSERT INTO users (id, phone, wechat_openid) VALUES ('u_wx1', NULL, 'openid-abc')`);
  await pool.query(`INSERT INTO users (id, phone, wechat_openid) VALUES ('u_wx2', NULL, NULL)`);
  await assert.rejects(
    () => pool.query(`INSERT INTO users (id, phone, wechat_openid) VALUES ('u_wx3', NULL, 'openid-abc')`),
    undefined,
    'duplicate openid must violate the unique index',
  );
  // multiple NULL openids are fine (partial unique index)
  await pool.query(`INSERT INTO users (id, phone, wechat_openid) VALUES ('u_wx4', NULL, NULL)`);
});
