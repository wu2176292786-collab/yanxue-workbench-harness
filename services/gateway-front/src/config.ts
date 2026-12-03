export interface FrontConfig {
  port: number;
  upstreamBase: string;
  /** Admin key for the read-only /key/info budget-header lookup. Optional. */
  masterKey: string | null;
  textModels: string[];
  imageModels: string[];
  /** USD per CNY (D8), same convention as the spawner client. */
  usdPerCny: number;
  perUserConcurrency: number;
  globalConcurrency: number;
  queueMaxWaitMs: number;
  queueCapacity: number;
  maxBodyBytes: number;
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
  return {
    port: num(env, "YX_FRONT_PORT", 4010),
    upstreamBase: (env.YX_LITELLM_URL?.trim() || "http://127.0.0.1:4011").replace(/\/+$/, ""),
    masterKey: env.LITELLM_MASTER_KEY?.trim() || null,
    textModels: csv(env.YX_TEXT_MODEL_IDS ??
      "MiniMax-M3.1-Flash,MiniMax-M3,MiniMax-M2.7,MiniMax-M2.7-highspeed"),
    imageModels: csv(env.YX_IMAGE_MODEL_IDS ??
      "gpt-image-2.6-flare,gpt-image-2.6-sunburst"),
    usdPerCny: num(env, "YX_USD_PER_CNY", 0.139),
    perUserConcurrency: num(env, "YX_MAX_CONCURRENT", 1),
    globalConcurrency: num(env, "YX_GLOBAL_CONCURRENCY", 8),
    queueMaxWaitMs: num(env, "YX_QUEUE_MAX_WAIT_MS", 30_000),
    queueCapacity: num(env, "YX_QUEUE_CAPACITY", 200),
    maxBodyBytes: num(env, "YX_MAX_BODY_BYTES", 32 * 1024 * 1024),
  };
}
