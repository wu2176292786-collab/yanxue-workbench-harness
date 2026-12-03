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
  await pool.query('DROP TABLE IF EXISTS schema_migrations, sessions, users, verification_codes, projects, project_materials, templates, asset_folders, assets CASCADE');
});

after(async () => {
  if (pool) await pool.end();
});

describe('migrations: first run applies every migration file in order and records them', async () => {
  const result = await runMigrations(pool, migrationsDir);
  assert.deepEqual(result.applied, ['001_initial.sql', '003_wechat.sql', '004_projects.sql', '008_templates.sql', '009_assets.sql']);
  const { rows } = await pool.query('SELECT name FROM schema_migrations');
  assert.deepEqual(rows.map((r) => r.name), ['001_initial.sql', '003_wechat.sql', '004_projects.sql', '008_templates.sql', '009_assets.sql']);
});

describe('migrations: expected tables exist', async () => {
  const { rows } = await pool.query(
    `SELECT table_name FROM information_schema.tables
     WHERE table_schema = 'public' ORDER BY table_name`,
  );
  const names = rows.map((r) => r.table_name);
  for (const expected of ['schema_migrations', 'users', 'sessions', 'verification_codes', 'projects', 'project_materials', 'templates', 'asset_folders', 'assets']) {
    assert.ok(names.includes(expected), `missing table ${expected}`);
  }
});

describe('migrations: re-running is a no-op (forward-only, idempotent)', async () => {
  const result = await runMigrations(pool, migrationsDir);
  assert.deepEqual(result.applied, []);
  assert.equal(result.alreadyApplied, 5);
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
