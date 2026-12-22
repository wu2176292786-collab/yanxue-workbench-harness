/**
 * docker-api-proxy 启动入口。
 *
 * 这是新的高权限组件：持有真实 docker.sock。设计约束（工作包 2-2 任务卡）：
 * - 尽量小：单进程、无依赖、无数据库、无外网；
 * - 配置缺失/非法时拒绝启动（不知道 owner 或允许镜像集时绝不能放行）；
 * - 日志脱敏：只有 method/路径形态/裁决码，绝不写正文与 token。
 */

import { ProxyConfigError, loadConfig } from "./config.ts";
import { createProxyServer } from "./server.ts";

function main(): void {
  let config;
  try {
    config = loadConfig();
  } catch (error) {
    if (error instanceof ProxyConfigError) {
      console.error(`[docker-api-proxy] 配置错误：${error.message}`);
    } else {
      console.error(`[docker-api-proxy] 启动失败：${error instanceof Error ? error.message : String(error)}`);
    }
    process.exitCode = 1;
    return;
  }

  const server = createProxyServer({ config });
  server.listen(config.listenPort, config.listenHost, () => {
    console.log(
      `[docker-api-proxy] listening on ${config.listenHost}:${config.listenPort} owner=${config.owner} images=${config.allowedImages.length} net=${config.tenantNetwork} runtime=${config.runtime || "default"} seccomp=${config.seccompJson ? "on" : "off"} litellm=${config.litellmContainer || "off"}`,
    );
  });

  let closing = false;
  const shutdown = (signal: string): void => {
    if (closing) return;
    closing = true;
    console.log(`[docker-api-proxy] ${signal} 收到，正在关闭`);
    const timer = setTimeout(() => process.exit(1), 5_000);
    timer.unref();
    server.close(() => {
      clearTimeout(timer);
      process.exit(0);
    });
  };
  process.on("SIGINT", () => shutdown("SIGINT"));
  process.on("SIGTERM", () => shutdown("SIGTERM"));
}

main();
