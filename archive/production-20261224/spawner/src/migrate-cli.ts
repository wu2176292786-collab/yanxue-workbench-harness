/**
 * `npm run migrate` 入口。只读取 YX_DATABASE_URL，不要求其余应用配置，
 * 便于在部署流水线里先迁移再启动服务。
 */

import { loadConfig } from "./config.ts";
import { createPool } from "./db.ts";
import { runMigrations } from "./migrate.ts";

async function main(): Promise<void> {
  const config = loadConfig();
  const pool = createPool(config);
  try {
    const result = await runMigrations(pool, { log: (line) => console.log(line) });
    console.log(
      `迁移完成：新执行 ${result.applied.length} 个，跳过 ${result.skipped.length} 个。`,
    );
  } finally {
    await pool.end();
  }
}

main().catch((error: unknown) => {
  const message = error instanceof Error ? error.message : String(error);
  console.error(`迁移失败：${message}`);
  process.exitCode = 1;
});
