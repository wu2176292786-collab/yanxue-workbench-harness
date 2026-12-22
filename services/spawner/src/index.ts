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
import { PlatformService } from "./platform/service.ts";
import { createModelListReader } from "./platform/catalog-file.ts";
import { join } from "node:path";
import { GatewayUsageReader, MockUsageReader } from "./admin/usage.ts";
import { GatewayUsageStatsReader, MockUsageStatsReader, type UsageStatsReader } from "./admin/stats.ts";
import { Pool } from "pg";
import { RedisClient } from "../../image-quota/src/redis.ts";
import { CreditsService } from "./credits/service.ts";
import { CreditBudgetService } from "./credits/budget.ts";
import { CreditIngest } from "./credits/ingest.ts";
import { CreditsScheduler } from "./credits/scheduler.ts";
import { LitellmConfigPricingSync } from "./credits/litellm-config.ts";
import { RadarEngine } from "./radar/engine.ts";
import { OfficialContactProvider } from "./radar/official-contacts.ts";
import { RadarService } from "./radar/service.ts";
import { RadarProviderHolder } from "./radar/provider-store.ts";

interface GatewayWiring {
  keys: VirtualKeyIssuer;
  usage: MockUsageReader | GatewayUsageReader;
  stats: UsageStatsReader;
  imageModels: string[];
  /** 管理台动态加模型需要直接写 LiteLLM；mock 模式下为 null。 */
  client: GatewayAdminClient | null;
  textModels: string[];
  usdPerCny: number;
  imageEditModel: string;
}

function createGatewayWiring(config: SpawnerConfig): GatewayWiring {
  if (config.instances.gatewayMode === "real") {
    const gatewayConfig = loadGatewayConfig();
    const client = new GatewayAdminClient(gatewayConfig);
    const models = createModelListReader(join(config.platform.dir, "catalog.json"));
    return {
      keys: new GatewayVirtualKeyIssuer(client, models),
      usage: new GatewayUsageReader(client, gatewayConfig.usdPerCny),
      stats: new GatewayUsageStatsReader({
        litellmDatabaseUrl: config.usage.litellmDatabaseUrl || undefined,
        redisUrl: config.usage.redisUrl || undefined,
        redisPrefix: config.usage.redisPrefix,
        usdPerCny: gatewayConfig.usdPerCny,
      }),
      imageModels: gatewayConfig.imageModels,
      client,
      textModels: gatewayConfig.textModels,
      usdPerCny: gatewayConfig.usdPerCny,
      imageEditModel: gatewayConfig.imageModels[1] ?? gatewayConfig.imageModels[0] ?? "",
    };
  }
  return {
    keys: new MockVirtualKeyIssuer(),
    usage: new MockUsageReader(),
    stats: new MockUsageStatsReader(),
    imageModels: [],
    client: null,
    textModels: [],
    usdPerCny: 0.139,
    imageEditModel: "",
  };
}

/**
 * 工作包 2-2 防错配校验（启动期）：spawner 的实例 owner 必须与它将要使用的
 * docker-api-proxy 的服务端固定 owner 一致。错配（生产 spawner 指向预发代理
 * 或反向）在这里 fail-fast，而不是等到实例操作被静默拒绝/误放行。
 * 代理不可达也是 fatal：代理是唯一的 Docker 通道，半可用状态没有意义。
 */
async function assertDockerProxyOwner(dockerProxyUrl: string, owner: string): Promise<void> {
  const url = `${dockerProxyUrl}/yx-proxy-meta`;
  let body: string;
  try {
    const res = await fetch(url, { signal: AbortSignal.timeout(5_000) });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    body = await res.text();
  } catch (error) {
    throw new ConfigError([
      `docker-api-proxy 不可达（${url}：${error instanceof Error ? error.message : String(error)}）——` +
        "spawner 的唯一 Docker 通道不可用，拒绝半可用启动",
    ]);
  }
  let meta: { owner?: unknown };
  try {
    meta = JSON.parse(body) as { owner?: unknown };
  } catch {
    throw new ConfigError(["docker-api-proxy 元信息不是合法 JSON——对端可能不是 docker-api-proxy，拒绝启动"]);
  }
  if (meta.owner !== owner) {
    throw new ConfigError([
      `docker-api-proxy owner 错配：代理固定 owner=${typeof meta.owner === "string" ? meta.owner : "未知"}，` +
        `spawner YX_INSTANCE_OWNER=${owner}——两栈配置必须一致（工作包 2-2），拒绝启动`,
    ]);
  }
}

async function main(): Promise<void> {
  const config = loadConfig();
  if (config.credits.dockerProxyUrl) {
    await assertDockerProxyOwner(config.credits.dockerProxyUrl, config.instances.owner);
  }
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
      owner: config.instances.owner,
    }),
    keys: gateway.keys,
  });
  await instances.start();

  // 平台级模型/插件分发：gateway 客户端只在真实网关模式下存在；mock 模式
  // 下管理台仍可打开但「加模型」会明确失败，不伪造成功。
  const platform = gateway.client
    ? new PlatformService({
        pool,
        gateway: gateway.client,
        dir: config.platform.dir,
        internalBaseUrl: config.platform.internalBaseUrl,
        builtinTextModels: gateway.textModels,
        builtinImageModels: gateway.imageModels,
        imageEditModel: gateway.imageEditModel,
        usdPerCny: gateway.usdPerCny,
        logger: (line) => console.log(line),
        refreshInstances: () => instances.refreshLiveInstances(),
      })
    : null;
  await platform?.init();

  const auth = new AuthService(pool, config);

  // 薄积分层：服务对象一直可用（管理台可查历史），记账调度只在启用时启动。
  const pricingSync = new LitellmConfigPricingSync({
    configPath: config.credits.litellmConfigPath,
    containerName: config.credits.litellmContainer,
    adminUrl: config.credits.litellmAdminUrl,
    dockerProxyUrl: config.credits.dockerProxyUrl || undefined,
  });
  const credits = new CreditsService({
    pool,
    config: config.credits,
    pricingSync,
    logger: (line) => console.log(line),
  });
  const budget = new CreditBudgetService(pool);
  // 商机雷达：平台后台定时监测（不在用户实例里，也不走模型循环）。
  // 数据源由管理台配置（密钥存 platform.dir/radar-provider.json，0600），运行中可切换。
  const radarProvider = new RadarProviderHolder({ dir: config.platform.dir, fixture: config.radar.providerKind === "fixture" });
  const radarEngine = new RadarEngine({
    pool,
    provider: radarProvider,
    config: config.radar,
    logger: (line) => console.log(line),
  });
  const { webProxyBaseUrl, webProxyToken } = config.instances;
  const contacts = webProxyToken ? new OfficialContactProvider(webProxyBaseUrl, webProxyToken) : null;
  const radar = new RadarService(pool, radarEngine, credits, contacts);
  // 自动化丰富管线：新命中公告后台免费补齐联系方式/预算/截止时间。
  const { AutoEnricher } = await import("./radar/auto-enrich.ts");
  radarEngine.autoEnricher = new AutoEnricher(pool);
  radarEngine.start();

  // 实例子域的 /__yx/credits/* 与 /__yx/radar/* 由 Spawner 直接应答（实例零配置、无控制面凭据）。
  const proxy = new InstanceProxy({ config, pool, auth, manager: instances, credits, radar });
  let creditsLitellmPool: Pool | null = null;
  let creditsRedis: RedisClient | null = null;
  let creditsScheduler: CreditsScheduler | null = null;
  if (config.credits.enabled) {
    creditsLitellmPool = new Pool({
      connectionString: config.usage.litellmDatabaseUrl,
      max: 2,
      application_name: "yx-credits",
    });
    creditsRedis = config.usage.redisUrl ? new RedisClient({ url: config.usage.redisUrl }) : null;
    const ingest = new CreditIngest({
      pool,
      litellmPool: creditsLitellmPool,
      redis: creditsRedis,
      credits,
      config: config.credits,
      logger: (line) => console.log(line),
    });
    creditsScheduler = new CreditsScheduler({
      credits,
      ingest,
      config: config.credits,
      logger: (line) => console.log(line),
    });
    creditsScheduler.start();
  }

  const admin = new AdminService({
    pool,
    manager: instances,
    usage: gateway.usage,
    stats: gateway.stats,
    imageModels: gateway.imageModels,
    // 薄积分层启用时，用量面板直接读积分账本：与「积分与定价」同源，
    // 不再依赖会随密钥轮换而丢失归属的 LiteLLM api_key。
    usageFromLedger: config.credits.enabled,
  });
  const app = createApp({ config, pool, auth, instances, proxy, admin, platform, credits, budget, radar, radarProvider });

  app.server.listen(config.port, "0.0.0.0", () => {
    console.log(`[spawner] listening on :${config.port} (${describeConfig(config)} schema=${schemaVersion})`);
  });

  // 预算预留 TTL 清扫：每 30 秒归还过期预留（调用方崩溃/失败未 release 的兜底）。
  // 失败只记日志不带崩进程，下一轮重试；unref 不阻碍进程退出。
  const budgetExpireTimer = setInterval(() => {
    void budget.expire().catch((error: unknown) => {
      console.log(`[budget] expire 失败：${error instanceof Error ? error.message : String(error)}`);
    });
  }, 30_000);
  budgetExpireTimer.unref();

  let shuttingDown = false;
  async function shutdown(signal: string): Promise<void> {
    if (shuttingDown) return;
    shuttingDown = true;
    console.log(`[spawner] ${signal} 收到，正在关闭`);
    const timer = setTimeout(() => process.exit(1), 10_000);
    timer.unref();
    try {
      creditsScheduler?.stop();
      radarEngine.stop();
      await app.close();
      await instances.shutdown();
      await creditsLitellmPool?.end().catch(() => undefined);
      await creditsRedis?.close().catch(() => undefined);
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
