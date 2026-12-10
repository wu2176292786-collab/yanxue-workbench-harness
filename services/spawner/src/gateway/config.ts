/**
 * Spawner-side gateway config (M2 TASK-2.2).
 *
 * D8: the CNY→USD rate is a configuration value, not code. TBD-1 budgets are
 * denominated in CNY (¥5/day); LiteLLM's ledger is USD, so the key's
 * `max_budget` is `dailyBudgetCny * usdPerCny`.
 *
 * Naming is deliberate: `usdPerCny` is the multiplier, matching the decision
 * text "日预算按 ¥5×汇率 换算". A rate expressed as CNY-per-USD must be
 * inverted before it is put here; `loadGatewayConfig` rejects values > 1 so a
 * mistakenly inverted rate fails loudly instead of silently under-budgeting.
 */

import { GatewayConfigError } from "./types.ts";

export interface GatewayConfig {
  /** Base URL of the gateway front (or LiteLLM directly when no front is deployed). */
  baseUrl: string;
  /** Admin key. Host-only (contract §1); never injected into instances. */
  masterKey: string;
  /** 0 = 不封顶（2026-12-09 起，用户拍板取消日预算）。>0 时按 CNY/自然日封顶；积分预检是真实超支闸门。 */
  dailyBudgetCny: number;
  /** D8: USD per CNY, operator-confirmed fixed value (e.g. 0.139). */
  usdPerCny: number;
  /** Derived: dailyBudgetCny * usdPerCny, the value sent as max_budget. */
  dailyBudgetUsd: number;
  /** Contract §2 default: at least 20 requests/minute for text. */
  rpmLimit: number;
  /** Contract §2 default example. */
  tpmLimit: number;
  /** Contract §2: one in-flight agent request per user. */
  maxConcurrent: number;
  /** Contract §5.1/§5.2 public model ids. */
  textModels: string[];
  imageModels: string[];
  /** Per-key alias prefix; one key per tenant. */
  aliasPrefix: string;
  /** Request timeout for management calls. */
  timeoutMs: number;
}

export type GatewayEnv = Record<string, string | undefined>;

function requireString(env: GatewayEnv, name: string): string {
  const value = env[name]?.trim();
  if (!value) {
    throw new GatewayConfigError(`缺少配置 ${name}`);
  }
  return value;
}

function positiveNumber(env: GatewayEnv, name: string, fallback?: number): number {
  const raw = env[name]?.trim();
  if (!raw) {
    if (fallback === undefined) throw new GatewayConfigError(`缺少配置 ${name}`);
    return fallback;
  }
  const value = Number(raw);
  if (!Number.isFinite(value) || value <= 0) {
    throw new GatewayConfigError(`${name} 必须是正数，当前为 ${raw}`);
  }
  return value;
}

function integer(env: GatewayEnv, name: string, fallback: number): number {
  const value = positiveNumber(env, name, fallback);
  if (!Number.isInteger(value)) {
    throw new GatewayConfigError(`${name} 必须是整数，当前为 ${value}`);
  }
  return value;
}

function csv(value: string): string[] {
  return value
    .split(",")
    .map((item) => item.trim())
    .filter((item) => item.length > 0);
}

function defaultBaseUrl(env: GatewayEnv): string {
  // Behind the thin front adapter. Set YX_GATEWAY_BASE_URL to LiteLLM directly
  // only for diagnostics.
  return env.YX_GATEWAY_BASE_URL?.trim() || "http://127.0.0.1:4010";
}

export function loadGatewayConfig(env: GatewayEnv = process.env): GatewayConfig {
  const masterKey = requireString(env, "LITELLM_MASTER_KEY");
  if (masterKey === "replace-me") {
    throw new GatewayConfigError("LITELLM_MASTER_KEY 仍是占位符 replace-me，拒绝启动");
  }

  // 0 = 不封顶（2026-12-09 用户拍板取消日预算）：积分预检（reserve）已是真正的超支闸门，
  // LiteLLM 静态帽只是防跑飞兜底；跑飞上游已被质量门收敛机制治理。
  const dailyBudgetRaw = env.YX_DAILY_BUDGET_CNY?.trim();
  const dailyBudgetCny = dailyBudgetRaw === undefined || dailyBudgetRaw === ""
    ? 0
    : (() => {
        const value = Number(dailyBudgetRaw);
        if (!Number.isFinite(value) || value < 0) {
          throw new GatewayConfigError(`YX_DAILY_BUDGET_CNY 必须是非负数（0 = 不封顶），当前为 ${dailyBudgetRaw}`);
        }
        return value;
      })();
  const usdPerCny = positiveNumber(env, "YX_USD_PER_CNY");
  if (usdPerCny > 1) {
    throw new GatewayConfigError(
      `YX_USD_PER_CNY=${usdPerCny} 看起来是「人民币/美元」；本配置要求「美元/人民币」（例如 0.139）`,
    );
  }

  const textModels = csv(
    env.YX_TEXT_MODEL_IDS ??
      "MiniMax-M3.1-Flash,MiniMax-M3,MiniMax-M2.7,MiniMax-M2.7-highspeed",
  );
  const imageModels = csv(
    env.YX_IMAGE_MODEL_IDS ?? "gpt-image-2.6-flare,gpt-image-2.6-sunburst",
  );
  if (textModels.length === 0 || imageModels.length === 0) {
    throw new GatewayConfigError("模型白名单不能为空（YX_TEXT_MODEL_IDS / YX_IMAGE_MODEL_IDS）");
  }

  const dailyBudgetUsd = Number((dailyBudgetCny * usdPerCny).toFixed(6));

  return {
    baseUrl: defaultBaseUrl(env).replace(/\/+$/, ""),
    masterKey,
    dailyBudgetCny,
    usdPerCny,
    dailyBudgetUsd,
    rpmLimit: integer(env, "YX_RPM_LIMIT", 120),
    tpmLimit: integer(env, "YX_TPM_LIMIT", 100_000),
    maxConcurrent: integer(env, "YX_MAX_CONCURRENT", 4),
    textModels,
    imageModels,
    aliasPrefix: env.YX_KEY_ALIAS_PREFIX?.trim() || "yx-user-",
    timeoutMs: integer(env, "YX_GATEWAY_TIMEOUT_MS", 10_000),
  };
}
