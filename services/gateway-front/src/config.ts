import type { QuotaStore } from "../../image-quota/src/index.ts";
import { createCatalogReader, type ModelLists } from "./catalog.ts";

/**
 * Image-count quota (TASK-2.5 / D7). Only the two image routes are counted;
 * text keeps using LiteLLM's native budget/RPM.
 */
export interface QuotaSettings {
  /** Successful images per virtual key per Shanghai day. Zero meters without a daily cap. */
  dailyLimit: number;
  /** Largest `n` accepted in one generation request. */
  maxPerRequest: number;
  /** Do not buffer a success body larger than this to count `data[]`. */
  maxSettleBytes: number;
  redisUrl: string;
  /** Test seam: inject a store instead of opening a Redis connection. */
  store?: QuotaStore;
}

/** 薄积分层 v1：生图结算成功后把事件写进 Redis Stream，由 Spawner 记账。 */
export interface CreditEventSettings {
  redisUrl: string;
  streamKey: string;
}

export interface FrontConfig {
  isolatedShowcase?: boolean;
  pptMeterOnly?: boolean;
  studentA5Recovery?: { pilotUserId: string; root: string; secret: string; minFreeBytes?: number };
  pptRecovery?: { pilotUserId: string; root: string; minFreeBytes?: number };
  port: number;
  upstreamBase: string;
  /** Admin key for the read-only /key/info budget-header lookup. Optional. */
  masterKey: string | null;
  textModels: string[];
  imageModels: string[];
  /**
   * 动态目录（管理台添加的模型）。返回 null 时回落到上面的环境变量白名单。
   * 未配置 YX_PLATFORM_CATALOG_PATH 时为 undefined。
   */
  catalog?: (() => ModelLists | null) | null;
  /** USD per CNY (D8), same convention as the spawner client. */
  usdPerCny: number;
  perUserConcurrency: number;
  globalConcurrency: number;
  queueMaxWaitMs: number;
  queueCapacity: number;
  maxBodyBytes: number;
  /** null disables image counting (tests / non-production embedders). */
  quota: QuotaSettings | null;
  /** null disables credit event emission (tests / non-production embedders). */
  creditEvents?: CreditEventSettings | null;
}

function num(env: Record<string, string | undefined>, name: string, fallback: number): number {
  const raw = env[name]?.trim();
  if (!raw) return fallback;
  const value = Number(raw);
  if (!Number.isFinite(value) || value <= 0) {
    throw new Error(`${name} must be a positive number`);
  }
  return value;
}

function csv(value: string): string[] {
  return value.split(",").map((item) => item.trim()).filter(Boolean);
}

export function loadFrontConfig(env: Record<string, string | undefined> = process.env): FrontConfig {
  const creditEvents = creditEventSettings(env);
  const catalogPath = env.YX_PLATFORM_CATALOG_PATH?.trim();
  const isolated = env.YX_SHOWCASE_ISOLATED_FRONT;
  if (isolated !== undefined && isolated !== "1" && isolated !== "0") throw Error("Invalid isolated gateway mode");
  const config: FrontConfig = {
    isolatedShowcase: isolated === "1",
    pptMeterOnly: env.YX_PPT_IMAGE_METER_ONLY === "1",
    port: num(env, "YX_FRONT_PORT", 4010),
    upstreamBase: (env.YX_LITELLM_URL?.trim() || "http://127.0.0.1:4011").replace(/\/+$/, ""),
    masterKey: env.LITELLM_MASTER_KEY?.trim() || null,
    textModels: csv(env.YX_TEXT_MODEL_IDS ??
      "MiniMax-M3.1-Flash,MiniMax-M3,MiniMax-M2.7,MiniMax-M2.7-highspeed"),
    imageModels: csv(env.YX_IMAGE_MODEL_IDS ??
      "gpt-image-2.6-flare,gpt-image-2.6-sunburst"),
    catalog: catalogPath ? createCatalogReader(catalogPath) : null,
    usdPerCny: num(env, "YX_USD_PER_CNY", 0.139),
    perUserConcurrency: num(env, "YX_MAX_CONCURRENT", 1),
    globalConcurrency: num(env, "YX_GLOBAL_CONCURRENCY", 8),
    queueMaxWaitMs: num(env, "YX_QUEUE_MAX_WAIT_MS", 30_000),
    queueCapacity: num(env, "YX_QUEUE_CAPACITY", 200),
    maxBodyBytes: num(env, "YX_MAX_BODY_BYTES", 32 * 1024 * 1024),
    quota: quotaSettings(env, !!creditEvents),
    creditEvents,
  };
  if (config.pptMeterOnly && (config.isolatedShowcase || !creditEvents || config.quota?.dailyLimit !== 0)) {
    throw Error("Paid PPT requires uncapped image ledger and shared Redis");
  }
  const pilotUserId=env.YX_PPT_BATCH_PILOT_USER_ID?.trim();
  const root=env.YX_PPT_BATCH_RECEIPTS_ROOT?.trim();
  if (pilotUserId || root) {
    if (!config.pptMeterOnly || !config.masterKey || !pilotUserId ||
        !/^[a-z0-9_-]{3,128}$/i.test(pilotUserId) || root!=='/var/lib/yx-ppt-receipts') {
      throw Error("Paid PPT recovery requires one pilot user and dedicated receipt volume");
    }
    // Explicit operator override for the tenant-pinned PPT pilot only.
    // Keep the claim journal, window limit, identity checks and credit settlement unchanged.
    // （合并自生产热修 5999800 hotfix/ppt-pilot-disk-toggle-20261214）
    config.pptRecovery={pilotUserId,root,
      ...(env.YX_PPT_BATCH_DISABLE_DISK_GUARD === "1" ? {} : {minFreeBytes:15*1024**3+64*1024**2})};
  }
  const a5User = env.YX_STUDENT_A5_PILOT_USER_ID?.trim();
  const a5Root = env.YX_STUDENT_A5_RECEIPTS_ROOT?.trim();
  const a5Secret = env.YX_STUDENT_A5_DISPATCH_SECRET?.trim();
  if (a5User || a5Root || a5Secret) {
    if (config.isolatedShowcase || !config.masterKey || !config.creditEvents ||
        config.quota?.dailyLimit !== 0 || !a5User || !/^[a-z0-9_-]{3,128}$/i.test(a5User) ||
        a5Root !== '/var/lib/yx-a5-receipts' || !a5Secret || !/^[a-f0-9]{64,128}$/.test(a5Secret)) {
      throw Error('Paid student A5 requires trusted dispatch, one pilot user and dedicated receipt volume');
    }
    config.studentA5Recovery = {pilotUserId:a5User,root:a5Root,secret:a5Secret,minFreeBytes:15*1024**3+64*1024**2};
  }
  if (config.isolatedShowcase) {
    if (config.upstreamBase !== "http://showcase-litellm:4000" || config.catalog ||
        config.imageModels.join(",") !== "gpt-image-2.6-sunburst" ||
        !config.quota || !Number.isSafeInteger(config.quota.dailyLimit) ||
        config.quota.dailyLimit < 1 || config.quota.dailyLimit > 3 || config.quota.maxPerRequest !== 1) {
      throw Error("Isolated gateway requires a pinned model, private upstream and bounded quota");
    }
    config.maxBodyBytes = Math.min(config.maxBodyBytes, 9 * 1024 * 1024);
    config.quota.maxSettleBytes = Math.min(config.quota.maxSettleBytes, 12 * 1024 * 1024);
  }
  return config;
}

function creditEventSettings(
  env: Record<string, string | undefined>,
): CreditEventSettings | null {
  const flag = env.YX_CREDITS_EVENTS_ENABLED?.trim().toLowerCase();
  if (flag === "0" || flag === "false" || flag === "off") return null;
  const streamKey = env.YX_CREDITS_IMAGE_STREAM?.trim();
  if (!streamKey) return null;
  return {
    redisUrl: env.YX_REDIS_URL?.trim() || "redis://127.0.0.1:6379/0",
    streamKey,
  };
}

function quotaSettings(env: Record<string, string | undefined>, metered: boolean): QuotaSettings | null {
  const flag = env.YX_IMAGE_QUOTA_ENABLED?.trim().toLowerCase();
  const uncapped = flag === "0" || flag === "false" || flag === "off";
  if (uncapped && !metered) return null;
  return {
    dailyLimit: uncapped ? 0 : num(env, "YX_IMAGE_DAILY_LIMIT", 10),
    maxPerRequest: num(env, "YX_IMAGE_MAX_PER_REQUEST", 10),
    maxSettleBytes: num(env, "YX_IMAGE_SETTLE_MAX_BYTES", 32 * 1024 * 1024),
    redisUrl: env.YX_REDIS_URL?.trim() || "redis://127.0.0.1:6379/0",
  };
}
