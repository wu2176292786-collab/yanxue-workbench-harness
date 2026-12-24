/**
 * 迁移执行器（TASK-3.1）。
 *
 * - 按文件名排序执行 `migrations/*.sql`，已执行记录在 `schema_migrations`；
 * - 每个文件单独事务，失败即回滚且不记录；
 * - 全程持有 advisory lock，多个实例同时启动时不会互相踩；
 * - 迁移文件只允许新增，不允许改历史（checksum 记录在案，改动会报错）。
 */

import { readdir, readFile } from "node:fs/promises";
import { createHash } from "node:crypto";
import { fileURLToPath } from "node:url";
import path from "node:path";
import type { Pool } from "pg";

export const DEFAULT_MIGRATIONS_DIR = fileURLToPath(new URL("../migrations", import.meta.url));

const LOCK_KEY = 7_240_311_907; // 固定 advisory lock key（项目私有）

export interface MigrationResult {
  applied: string[];
  skipped: string[];
}

interface MigrationFile {
  version: string;
  sql: string;
  checksum: string;
}

async function readMigrations(dir: string): Promise<MigrationFile[]> {
  const names = (await readdir(dir)).filter((name) => name.endsWith(".sql")).sort();
  const files: MigrationFile[] = [];
  for (const name of names) {
    const sql = await readFile(path.join(dir, name), "utf8");
    files.push({
      version: name,
      sql,
      checksum: createHash("sha256").update(sql, "utf8").digest("hex"),
    });
  }
  return files;
}

export async function runMigrations(
  pool: Pool,
  options: { dir?: string; log?: (line: string) => void } = {},
): Promise<MigrationResult> {
  const dir = options.dir ?? DEFAULT_MIGRATIONS_DIR;
  const log = options.log ?? (() => undefined);
  const files = await readMigrations(dir);
  if (files.length === 0) throw new Error(`迁移目录为空：${dir}`);

  const client = await pool.connect();
  const applied: string[] = [];
  const skipped: string[] = [];
  try {
    await client.query("SELECT pg_advisory_lock($1)", [LOCK_KEY]);
    await client.query(`
      CREATE TABLE IF NOT EXISTS schema_migrations (
        version    text PRIMARY KEY,
        checksum   text NOT NULL,
        applied_at timestamptz NOT NULL DEFAULT now()
      )
    `);

    for (const file of files) {
      const { rows } = await client.query<{ checksum: string }>(
        `SELECT checksum FROM schema_migrations WHERE version = $1`,
        [file.version],
      );
      if (rows[0]) {
        if (rows[0].checksum !== file.checksum) {
          throw new Error(
            `迁移 ${file.version} 已执行但文件被修改（checksum 不一致）。只允许新增迁移文件。`,
          );
        }
        skipped.push(file.version);
        continue;
      }

      await client.query("BEGIN");
      try {
        await client.query(file.sql);
        await client.query(
          `INSERT INTO schema_migrations (version, checksum) VALUES ($1, $2)`,
          [file.version, file.checksum],
        );
        await client.query("COMMIT");
        applied.push(file.version);
        log(`applied ${file.version}`);
      } catch (error) {
        await client.query("ROLLBACK");
        throw error;
      }
    }
  } finally {
    try {
      await client.query("SELECT pg_advisory_unlock($1)", [LOCK_KEY]);
    } catch {
      // 连接已坏时忽略；锁会随连接关闭释放。
    }
    client.release();
  }

  return { applied, skipped };
}

/** 启动前确认迁移已跑过至少一次；返回最新版本。 */
export async function requireMigratedSchema(pool: Pool): Promise<string> {
  try {
    const { rows } = await pool.query<{ version: string }>(
      `SELECT version FROM schema_migrations ORDER BY version DESC LIMIT 1`,
    );
    if (!rows[0]) throw new Error("没有已执行的迁移");
    return rows[0].version;
  } catch {
    throw new Error("数据库表结构尚未初始化，请先运行 `npm run migrate`（services/spawner）");
  }
}
