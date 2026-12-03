/**
 * Spawner 启动入口（TASK-3.1）。
 *
 * 启动顺序：读配置（缺项/占位符/不安全组合 → 立即退出）→ 连数据库 →
 * 确认迁移已执行 → 监听端口。任何一步失败都以非 0 退出，不进入半可用状态。
 */

import { ConfigError, describeConfig, loadConfig } from "./config.ts";
import { createPool } from "./db.ts";
import { requireMigratedSchema } from "./migrate.ts";
import { createApp } from "./http/app.ts";

async function main(): Promise<void> {
  const config = loadConfig();
  const pool = createPool(config);
  const schemaVersion = await requireMigratedSchema(pool);
  const app = createApp({ config, pool });

  app.server.listen(config.port, "0.0.0.0", () => {
    console.log(`[spawner] listening on :${config.port} (${describeConfig(config)} schema=${schemaVersion})`);
  });

  let shuttingDown = false;
  async function shutdown(signal: string): Promise<void> {
    if (shuttingDown) return;
    shuttingDown = true;
    console.log(`[spawner] ${signal} 收到，正在关闭`);
    const timer = setTimeout(() => process.exit(1), 10_000);
    timer.unref();
    try {
      await app.close();
      await pool.end();
      clearTimeout(timer);
      process.exit(0);
    } catch {
      process.exit(1);
    }
  }

  process.on("SIGINT", () => void shutdown("SIGINT"));
  process.on("SIGTERM", () => void shutdown("SIGTERM"));
}

main().catch((error: unknown) => {
  if (error instanceof ConfigError) {
    console.error(error.message);
  } else {
    const message = error instanceof Error ? error.message : String(error);
    console.error(`[spawner] 启动失败：${message}`);
  }
  process.exitCode = 1;
});
