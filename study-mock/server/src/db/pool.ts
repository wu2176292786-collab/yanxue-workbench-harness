/**
 * PostgreSQL pool + forward-only migration runner.
 *
 * Migrations are plain SQL files in server/migrations/, applied in filename
 * order, tracked in a `schema_migrations` table. Forward-only by design:
 * expand-and-contract schema evolution is a human decision, rollback is a
 * new migration, never a hidden inverse.
 */
import { readdirSync, readFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import pg from 'pg';

const { Pool } = pg;

export type PgPool = InstanceType<typeof Pool>;

let pool: PgPool | null = null;

export function createPool(databaseUrl: string, overrides: Record<string, unknown> = {}): PgPool {
  const p = new Pool({
    connectionString: databaseUrl,
    max: 10,
    idleTimeoutMillis: 30_000,
    connectionTimeoutMillis: 10_000,
    ...overrides,
  });
  p.on('error', (err) => {
    console.error('[db] idle client error:', err.message);
  });
  return p;
}

/** Lazily create the shared pool; returns null when DATABASE_URL is not set. */
export function getPool(databaseUrl: string | null): PgPool | null {
  if (!databaseUrl) return null;
  if (!pool) pool = createPool(databaseUrl);
  return pool;
}

/** Test/injection seam: install an externally-owned pool. */
export function setPool(p: PgPool | null): void {
  pool = p;
}

export async function closePool(): Promise<void> {
  if (pool) {
    const p = pool;
    pool = null;
    await p.end();
  }
}

interface MigrationRow {
  name: string;
  applied_at: Date;
}

/**
 * Apply all pending migrations from `migrationsDir` (files ending in .sql,
 * sorted lexicographically — use zero-padded numeric prefixes). Each file
 * runs inside its own transaction together with its bookkeeping row.
 */
export async function runMigrations(
  targetPool: PgPool,
  migrationsDir: string,
): Promise<{ applied: string[]; alreadyApplied: number }> {
  await targetPool.query(`
    CREATE TABLE IF NOT EXISTS schema_migrations (
      name TEXT PRIMARY KEY,
      applied_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )
  `);
  const { rows } = await targetPool.query<MigrationRow>('SELECT name FROM schema_migrations');
  const done = new Set(rows.map((r) => r.name));

  if (!existsSync(migrationsDir)) return { applied: [], alreadyApplied: done.size };

  const files = readdirSync(migrationsDir)
    .filter((f) => f.endsWith('.sql'))
    .sort();

  const applied: string[] = [];
  for (const file of files) {
    if (done.has(file)) continue;
    const sql = readFileSync(join(migrationsDir, file), 'utf8');
    const client = await targetPool.connect();
    try {
      await client.query('BEGIN');
      await client.query(sql);
      await client.query('INSERT INTO schema_migrations (name) VALUES ($1)', [file]);
      await client.query('COMMIT');
      applied.push(file);
    } catch (err) {
      await client.query('ROLLBACK');
      throw new Error(`migration ${file} failed: ${(err as Error).message}`);
    } finally {
      client.release();
    }
  }
  return { applied, alreadyApplied: done.size };
}
