/**
 * Spawner 启动入口（TASK-3.1）。
 *
 * 启动顺序：读配置（缺项/占位符/不安全组合 → 立即退出）→ 连数据库 →
 * 确认迁移已执行 → 监听端口。任何一步失败都以非 0 退出，不进入半可用状态。
 */

import { ConfigError, describeConfig, loadConfig, type SpawnerConfig } from "./config.ts";
import { redactText } from "../../shared/log-redact.ts";
import { createPool } from "./db.ts";
import { requireMigratedSchema } from "./migrate.ts";
import { createApp } from "./http/app.ts";
import { AuthService } from "./auth/service.ts";
import { InstanceProxy } from "./proxy/instance-proxy.ts";
import { DockerRuntime } from "./instances/docker-runtime.ts";
import { InstanceManager } from "./instances/manager.ts";
import {
  GatewayVirtualKeyIssuer,
  MockVirtualKeyIssuer,
  type VirtualKeyIssuer,
} from "./instances/key-issuer.ts";
import { GatewayAdminClient } from "./gateway/client.ts";
import { loadGatewayConfig } from "./gateway/config.ts";
import { AdminService } from "./admin/service.ts";
import { GatewayUsageReader, MockUsageReader } from "./admin/usage.ts";
import { GatewayUsageStatsReader, MockUsageStatsReader, type UsageStatsReader } from "./admin/stats.ts";

interface GatewayWiring {
  keys: VirtualKeyIssuer;
  usage: MockUsageReader | GatewayUsageReader;
  stats: UsageStatsReader;
  imageModels: string[];
}

function createGatewayWiring(config: SpawnerConfig): GatewayWiring {
  if (config.instances.gatewayMode === "real") {
    const gatewayConfig = loadGatewayConfig();
    const client = new GatewayAdminClient(gatewayConfig);
    return {
      keys: new GatewayVirtualKeyIssuer(client),
      usage: new GatewayUsageReader(client, gatewayConfig.usdPerCny),
      stats: new GatewayUsageStatsReader({
        litellmDatabaseUrl: config.usage.litellmDatabaseUrl || undefined,
        redisUrl: config.usage.redisUrl || undefined,
        redisPrefix: config.usage.redisPrefix,
        usdPerCny: gatewayConfig.usdPerCny,
      }),
      imageModels: gatewayConfig.imageModels,
    };
  }
  return {
    keys: new MockVirtualKeyIssuer(),
    usage: new MockUsageReader(),
    stats: new MockUsageStatsReader(),
    imageModels: [],
  };
}

async function main(): Promise<void> {
  const config = loadConfig();
  const pool = createPool(config);
  const schemaVersion = await requireMigratedSchema(pool);

  const gateway = createGatewayWiring(config);
  const instances = new InstanceManager({
    config,
    pool,
    runtime: new DockerRuntime({
      runtime: config.instances.runtime,
      seccompProfile: config.instances.seccompProfile,
      endpointMode: config.instances.endpointMode,
      network: config.instances.network,
      publishHost: config.instances.publishHost,
      memoryMb: config.instances.memoryMb,
      pidsLimit: config.instances.pidsLimit,
    }),
    keys: gateway.keys,
  });
  await instances.start();

  const auth = new AuthService(pool, config);
  const proxy = new InstanceProxy({ config, pool, auth, manager: instances });
  const admin = new AdminService({
    pool,
    manager: instances,
    usage: gateway.usage,
    stats: gateway.stats,
    imageModels: gateway.imageModels,
  });
  const app = createApp({ config, pool, auth, instances, proxy, admin });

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
      await instances.shutdown();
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
    console.error(redactText(error.message));
  } else {
    const message = error instanceof Error ? error.message : String(error);
    console.error(redactText(`[spawner] 启动失败：${message}`));
  }
  process.exitCode = 1;
});
