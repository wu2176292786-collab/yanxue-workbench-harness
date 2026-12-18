/**
 * 手册隔离渲染签名服务入口（契约 §5.1）。
 *
 * 启动：node src/main.ts（Node 24 直接跑 TypeScript 源码，无构建步骤）。
 * 端口 8081，只监听 tenant-net 内网，无公网映射。
 */
import { mkdirSync } from "node:fs";
import { loadConfig, ConfigError } from "./config.ts";
import { createApp } from "./app.ts";

function main(): void {
  let config;
  try {
    config = loadConfig(process.env);
  } catch (error) {
    if (error instanceof ConfigError) {
      process.stderr.write(`${error.message}\n`);
      process.exit(78); // EX_CONFIG
    }
    throw error;
  }

  try {
    mkdirSync(config.keysDir, { recursive: true, mode: 0o700 });
  } catch (error) {
    process.stderr.write(`无法创建私钥目录 ${config.keysDir}：${error instanceof Error ? error.message : String(error)}\n`);
    process.exit(78);
  }

  const app = createApp({ config });
  app.server.listen(config.port, "0.0.0.0", () => {
    process.stdout.write(JSON.stringify({ event: "handbook_render_listening", port: config.port, concurrency: config.concurrency }) + "\n");
  });

  const shutdown = (signal: string) => {
    process.stdout.write(JSON.stringify({ event: "handbook_render_shutdown", signal }) + "\n");
    void app.close().then(() => process.exit(0));
    setTimeout(() => process.exit(0), 8_000).unref();
  };
  process.on("SIGTERM", () => shutdown("SIGTERM"));
  process.on("SIGINT", () => shutdown("SIGINT"));
}

main();
