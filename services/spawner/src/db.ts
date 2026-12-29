/**
 * PostgreSQL 连接与事务辅助（TASK-3.1）。
 *
 * 连接串只从 config（环境变量）来；本模块不读写任何密钥文件。
 * 查询一律参数化，禁止拼接用户输入。
 */

import pg from "pg";
import type { Pool as PgPool, PoolClient } from "pg";
import type { SpawnerConfig } from "./config.ts";

export type Queryable = Pick<PgPool | PoolClient, "query">;

export function createPool(config: Pick<SpawnerConfig, "databaseUrl">): PgPool {
  // Isolated-schema tests pass `options=-c search_path=...` on the URL.
  // Do not override that; production URLs have no options and use public,radar.
  const urlHasSearchPath = /(?:\?|&)options=/.test(config.databaseUrl);
  return new pg.Pool({
    connectionString: config.databaseUrl,
    max: 25,
    idleTimeoutMillis: 60_000,
    connectionTimeoutMillis: 5_000,
    application_name: "yx-spawner",
    // Radar tables live in schema `radar` after migration 017. public stays
    // first so auth/credits keep resolving as before; radar names remain
    // reachable for the unlock grant that still shares a credits transaction.
    ...(urlHasSearchPath ? {} : { options: "-c search_path=public,radar" }),
  });
}

/** 在单个事务中执行；回调抛错即回滚。 */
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
      // 连接已坏时 ROLLBACK 也会失败；保留原始错误。
    }
    throw error;
  } finally {
    client.release();
  }
}

/** 健康检查：只证明连接可用，不泄露库名/版本。 */
export async function pingDatabase(pool: PgPool): Promise<boolean> {
  try {
    await pool.query("SELECT 1");
    return true;
  } catch {
    return false;
  }
}
