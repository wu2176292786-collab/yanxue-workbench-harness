/**
 * Radar process entry: isolated schema pool, crawler/enrichment worker,
 * and the internal HTTP API that Spawner proxies.
 */

import { loadConfig, ConfigError } from "./config.ts";
import { createPool } from "./db.ts";
import { requireMigratedSchema } from "../../spawner/src/migrate.ts";
import { RadarEngine } from "./engine.ts";
import { OfficialContactProvider } from "./official-contacts.ts";
import { RadarService } from "./service.ts";
import { RadarProviderHolder } from "./provider-store.ts";
import { AutoEnricher } from "./auto-enrich.ts";
import { RadarHttp } from "./http.ts";
import { CreditsService as SpawnerCredits } from "../../spawner/src/credits/service.ts";
import type { CreditsConfig } from "../../spawner/src/config.ts";

function creditsConfig(): CreditsConfig {
  return {
    enabled: process.env.YX_CREDITS_ENABLED !== "false",
    cnyPerCredit: Number(process.env.YX_CREDIT_CNY_PER_CREDIT ?? 0.1),
    textMarkup: Number(process.env.YX_CREDIT_TEXT_MARKUP ?? 1.2),
    dailyFreeCredits: Number(process.env.YX_CREDIT_DAILY_FREE_CREDITS ?? 50),
    usdPerCny: Number(process.env.YX_USD_PER_CNY ?? 0.139),
    litellmAdminUrl: "",
    litellmContainer: "",
    dockerProxyUrl: "",
    litellmConfigPath: "",
    imageStreamKey: process.env.YX_CREDITS_IMAGE_STREAM ?? "yx:credits:image",
    syncIntervalMs: 60_000,
    imageModels: [],
  };
}

async function main(): Promise<void> {
  const config = loadConfig();
  const pool = createPool(config.databaseUrl);
  await requireMigratedSchema(pool);

  const radarProvider = new RadarProviderHolder({
    dir: config.platformDir,
    fixture: config.radar.providerKind === "fixture",
  });
  const radarEngine = new RadarEngine({
    pool,
    provider: radarProvider,
    config: config.radar,
    logger: (line) => console.log(line),
  });
  const contacts = config.webProxyToken
    ? new OfficialContactProvider(config.webProxyBaseUrl, config.webProxyToken)
    : null;
  const credits = config.creditsEnabled
    ? new SpawnerCredits({ pool, config: creditsConfig(), logger: (line) => console.log(line) })
    : null;
  const radar = new RadarService(pool, radarEngine, credits, contacts);
  radarEngine.autoEnricher = new AutoEnricher(pool);
  radarEngine.start();
  if (config.publicDaily) radar.publicScan.startDaily();

  const app = RadarHttp.create({
    pool,
    radar,
    provider: radarProvider,
    internalToken: config.internalToken,
  });
  app.server.listen(config.port, "0.0.0.0", () => {
    console.log(`[radar] listening on :${config.port} schema=radar`);
  });

  let shuttingDown = false;
  async function shutdown(signal: string): Promise<void> {
    if (shuttingDown) return;
    shuttingDown = true;
    console.log(`[radar] ${signal} 收到，正在关闭`);
    const timer = setTimeout(() => process.exit(1), 10_000);
    timer.unref();
    try {
      radar.publicScan.stopDaily();
      radarEngine.stop();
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
  if (error instanceof ConfigError) console.error(error.message);
  else console.error(`[radar] 启动失败：${error instanceof Error ? error.message : String(error)}`);
  process.exitCode = 1;
});
