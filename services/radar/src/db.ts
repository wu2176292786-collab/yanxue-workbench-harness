/**
 * Radar PostgreSQL pool. Connections set `search_path` to the isolated
 * `radar` schema first, then `public` for the narrow credit/audit/user
 * reads that unlock still needs. Radar never writes auth or session tables.
 */

import pg from "pg";
import type { Pool as PgPool, PoolClient } from "pg";

export type Queryable = Pick<PgPool | PoolClient, "query">;

export const RADAR_SEARCH_PATH = "radar,public";

export function createPool(config: string | { databaseUrl: string }): PgPool {
  const databaseUrl = typeof config === "string" ? config : config.databaseUrl;
  return new pg.Pool({
    connectionString: databaseUrl,
    max: 15,
    idleTimeoutMillis: 60_000,
    connectionTimeoutMillis: 5_000,
    application_name: "yx-radar",
    options: `-c search_path=${RADAR_SEARCH_PATH}`,
  });
}

export async function withTransaction<T>(
  pool: PgPool,
  fn: (client: PoolClient) => Promise<T>,
): Promise<T> {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const result = await fn(client);
    await client.query("COMMIT");
    return result;
  } catch (error) {
    try {
      await client.query("ROLLBACK");
    } catch {
      // Connection may already be broken.
    }
    throw error;
  } finally {
    client.release();
  }
}

export async function pingDatabase(pool: PgPool): Promise<boolean> {
  try {
    await pool.query("SELECT 1");
    return true;
  } catch {
    return false;
  }
}
