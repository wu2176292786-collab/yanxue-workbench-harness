/**
 * Radar runtime configuration. Missing secrets fail closed at startup.
 * Values are never echoed in error messages.
 */

import { DEFAULT_RADAR_CONFIG, type RadarConfig } from "./engine.ts";

export class ConfigError extends Error {
  readonly issues: string[];
  constructor(issues: string[]) {
    super(`配置校验失败：\n- ${issues.join("\n- ")}`);
    this.name = "ConfigError";
    this.issues = issues;
  }
}

export interface RadarServiceConfig {
  env: "development" | "production" | "test";
  port: number;
  databaseUrl: string;
  internalToken: string;
  platformDir: string;
  radar: RadarConfig;
  publicDaily: boolean;
  webProxyBaseUrl: string;
  webProxyToken: string;
  creditsEnabled: boolean;
}

function parseBoolean(env: NodeJS.ProcessEnv, name: string, fallback: boolean, issues: string[]): boolean {
  const raw = env[name]?.trim();
  if (!raw) return fallback;
  if (raw === "true" || raw === "1" || raw === "on") return true;
  if (raw === "false" || raw === "0" || raw === "off") return false;
  issues.push(`${name} 只支持 true/false`);
  return fallback;
}

function parseInteger(
  env: NodeJS.ProcessEnv,
  name: string,
  fallback: number,
  issues: string[],
  min: number,
  max: number,
): number {
  const raw = env[name]?.trim();
  if (!raw) return fallback;
  const value = Number(raw);
  if (!Number.isInteger(value) || value < min || value > max) {
    issues.push(`${name} 必须是 ${min}–${max} 的整数`);
    return fallback;
  }
  return value;
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): RadarServiceConfig {
  const issues: string[] = [];
  const appEnv = (env.YX_APP_ENV?.trim() || env.NODE_ENV?.trim() || "development") as RadarServiceConfig["env"];
  const databaseUrl = env.YX_RADAR_DATABASE_URL?.trim() || env.YX_DATABASE_URL?.trim() || "";
  if (!databaseUrl) issues.push("YX_RADAR_DATABASE_URL 或 YX_DATABASE_URL 必须设置");
  const internalToken = env.YX_RADAR_INTERNAL_TOKEN?.trim() || "";
  if (internalToken.length < 32) issues.push("YX_RADAR_INTERNAL_TOKEN 至少 32 个字符");
  const providerRaw = env.YX_RADAR_PROVIDER?.trim() || "none";
  if (providerRaw !== "none" && providerRaw !== "fixture") {
    issues.push("YX_RADAR_PROVIDER 只支持 none / fixture（真实数据源接入后再扩展）");
  }
  if (providerRaw === "fixture" && appEnv === "production") {
    issues.push("生产环境禁止 YX_RADAR_PROVIDER=fixture（演示数据不能冒充真实公告）");
  }
  const radar: RadarConfig = {
    enabled: parseBoolean(env, "YX_RADAR_ENABLED", DEFAULT_RADAR_CONFIG.enabled, issues),
    providerKind: providerRaw === "fixture" ? "fixture" : "none",
    tickMs: parseInteger(env, "YX_RADAR_TICK_MS", DEFAULT_RADAR_CONFIG.tickMs, issues, 1_000, 3_600_000),
    leaseMs: parseInteger(env, "YX_RADAR_LEASE_MS", DEFAULT_RADAR_CONFIG.leaseMs, issues, 10_000, 3_600_000),
    maxRulesPerUser: parseInteger(env, "YX_RADAR_MAX_RULES_PER_USER", DEFAULT_RADAR_CONFIG.maxRulesPerUser, issues, 1, 100),
    minIntervalHours: parseInteger(env, "YX_RADAR_MIN_INTERVAL_HOURS", DEFAULT_RADAR_CONFIG.minIntervalHours, issues, 1, 168),
    manualRunsPerDay: parseInteger(env, "YX_RADAR_MANUAL_RUNS_PER_DAY", DEFAULT_RADAR_CONFIG.manualRunsPerDay, issues, 0, 1000),
    contactDailyLimit: parseInteger(env, "YX_RADAR_CONTACT_DAILY_LIMIT", DEFAULT_RADAR_CONFIG.contactDailyLimit, issues, 0, 100000),
    platformDailyCallLimit: parseInteger(env, "YX_RADAR_DAILY_CALL_LIMIT", DEFAULT_RADAR_CONFIG.platformDailyCallLimit, issues, 0, 10_000_000),
    platformDailyCoinLimit: parseInteger(env, "YX_RADAR_DAILY_COIN_LIMIT", DEFAULT_RADAR_CONFIG.platformDailyCoinLimit, issues, 0, 1_000_000_000),
    maxPagesPerRun: parseInteger(env, "YX_RADAR_MAX_PAGES_PER_RUN", DEFAULT_RADAR_CONFIG.maxPagesPerRun, issues, 1, 100),
    overlapMinutes: parseInteger(env, "YX_RADAR_OVERLAP_MINUTES", DEFAULT_RADAR_CONFIG.overlapMinutes, issues, 0, 1440),
    initialLookbackDays: parseInteger(env, "YX_RADAR_LOOKBACK_DAYS", DEFAULT_RADAR_CONFIG.initialLookbackDays, issues, 1, 90),
    minFetchGapMinutes: parseInteger(env, "YX_RADAR_MIN_FETCH_GAP_MINUTES", DEFAULT_RADAR_CONFIG.minFetchGapMinutes, issues, 0, 1440),
    maxRetries: parseInteger(env, "YX_RADAR_MAX_RETRIES", DEFAULT_RADAR_CONFIG.maxRetries, issues, 0, 5),
  };
  const port = parseInteger(env, "YX_RADAR_PORT", 8091, issues, 1, 65535);
  if (issues.length) throw new ConfigError(issues);
  return {
    env: appEnv === "production" || appEnv === "test" ? appEnv : "development",
    port,
    databaseUrl,
    internalToken,
    platformDir: env.YX_PLATFORM_DIR?.trim() || "/etc/yx/agent-config",
    radar,
    publicDaily: env.YX_RADAR_PUBLIC_DAILY === "on",
    webProxyBaseUrl: env.YX_INSTANCE_WEB_PROXY_BASE?.trim() || env.YX_WEB_PROXY_BASE?.trim() || "",
    webProxyToken: env.YX_PLATFORM_CONFIG_TOKEN?.trim() || env.YX_WEB_PROXY_TOKEN?.trim() || "",
    creditsEnabled: env.YX_CREDITS_ENABLED !== "false",
  };
}
