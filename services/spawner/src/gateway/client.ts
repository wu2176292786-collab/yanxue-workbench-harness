/**
 * Virtual-key lifecycle client for the LiteLLM gateway (M2 TASK-2.2).
 *
 * Lifecycle (contract §2):
 *   createUser   -> createUserKey()        (plaintext returned once)
 *   deleteUser   -> revokeUserKey()
 *   rotate       -> rotateUserKey()
 *
 * Plaintext keys are returned to the caller and never logged or stored here.
 * Only LiteLLM's hashed `token` id is exposed as `keyId` for storage.
 */

import type { GatewayConfig } from "./config.ts";
import { buildLitellmRoutingGroups, type RouteGroupSpec } from "../platform/routing.ts";
import {
  GatewayError,
  type GatewayErrorDetails,
  type IssuedKey,
  type KeyInfo,
} from "./types.ts";

const ERROR_CODES = new Set([
  "invalid_request",
  "invalid_api_key",
  "model_not_allowed",
  "budget_exhausted",
  "global_budget_exhausted",
  "image_quota_exhausted",
  "rate_limited",
  "concurrency_limited",
  "queue_full",
  "queue_timeout",
  "upstream_rate_limited",
  "upstream_error",
  "upstream_timeout",
  "image_too_large",
  "unsupported_media",
  "content_policy",
  "internal_error",
]);

/** Mapping from native LiteLLM error.type / HTTP status to a §6.2 code. */
const NATIVE_TYPE_MAP: Record<string, string> = {
  budget_exceeded: "budget_exhausted",
  throttling_error: "rate_limited",
  rate_limit_error: "rate_limited",
  token_not_found_in_db: "invalid_api_key",
  authentication_error: "invalid_api_key",
  invalid_api_key: "invalid_api_key",
  model_not_found: "model_not_allowed",
  content_policy_violation: "content_policy",
  context_window_exceeded: "invalid_request",
  timeout: "upstream_timeout",
  api_connection_error: "upstream_error",
  service_unavailable_error: "upstream_error",
  internal_server_error: "upstream_error",
};

function statusFallback(status: number): string {
  if (status === 401) return "invalid_api_key";
  if (status === 403) return "model_not_allowed";
  if (status === 413) return "image_too_large";
  if (status === 415) return "unsupported_media";
  if (status === 429) return "rate_limited";
  if (status >= 500) return "upstream_error";
  return "invalid_request";
}

function extractCode(body: unknown, status: number): string {
  if (body && typeof body === "object") {
    const error = (body as { error?: unknown }).error;
    if (error && typeof error === "object") {
      const record = error as Record<string, unknown>;
      const rawCode = record.code;
      if (typeof rawCode === "string" && ERROR_CODES.has(rawCode)) return rawCode;

      const rawType = record.type;
      if (typeof rawType === "string" && NATIVE_TYPE_MAP[rawType]) {
        return NATIVE_TYPE_MAP[rawType]!;
      }

      const rawMessage = record.message;
      if (typeof rawMessage === "string") {
        const tagged = /\[YX:([a-z_]+)\]/.exec(rawMessage);
        if (tagged && ERROR_CODES.has(tagged[1]!)) return tagged[1]!;
      }
    }
  }
  return statusFallback(status);
}

function parseResetAt(): string {
  // Natural day, Asia/Shanghai (UTC+8), no DST.
  const now = new Date();
  const shanghai = new Date(now.getTime() + 8 * 3600_000);
  const next = Date.UTC(
    shanghai.getUTCFullYear(),
    shanghai.getUTCMonth(),
    shanghai.getUTCDate() + 1,
  );
  return new Date(next - 8 * 3600_000).toISOString();
}

function parseDetails(body: unknown, code: string): GatewayErrorDetails {
  const details: GatewayErrorDetails = {};
  if (body && typeof body === "object") {
    const error = (body as { error?: unknown }).error;
    if (error && typeof error === "object") {
      const rawDetails = (error as Record<string, unknown>).details;
      if (rawDetails && typeof rawDetails === "object") {
        Object.assign(details, rawDetails as GatewayErrorDetails);
      }
    }
  }

  if (code === "budget_exhausted") {
    details.scope ??= "user_daily_budget";
    details.remaining ??= 0;
  }
  if (code === "budget_exhausted" || code === "image_quota_exhausted") {
    details.reset_at ??= parseResetAt();
  }
  return details;
}

function friendly(code: string): string {
  const table: Record<string, string> = {
    budget_exhausted: "今日成本保护额度已用完，明日 00:00 重置（这是平台成本控制措施，与积分余额无关）",
    credits_insufficient: "积分余额不足，请充值后继续使用",
    invalid_api_key: "登录凭据已失效，请重新登录",
    model_not_allowed: "当前账号没有使用该模型的权限",
    rate_limited: "请求太频繁，请稍后再试",
  };
  return table[code] ?? "网关请求失败";
}

async function readBody(res: Response): Promise<unknown> {
  const text = await res.text();
  if (!text) return null;
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return { error: { message: text.slice(0, 500) } };
  }
}

export interface CreateKeyParams {
  userId: string;
  rpmLimit?: number;
  tpmLimit?: number;
  maxConcurrent?: number;
  metadata?: Record<string, unknown>;
  /**
   * 2026-12-04：当前平台目录里的模型白名单。实例重启轮换密钥时由
   * catalog.json 提供，避免管理台新增模型在重启后丢失。
   */
  models?: string[];
}

export interface KeySelector {
  key?: string;
  keyId?: string;
  alias?: string;
}

// LiteLLM can return metadata as an object or JSON string. Missing scope is not authorization.
function modelScope(metadata: unknown): KeyInfo["modelScope"] {
  if (typeof metadata === "string") {
    try { metadata = JSON.parse(metadata); } catch { return "unknown"; }
  }
  if (!metadata || typeof metadata !== "object" || Array.isArray(metadata)) return "unknown";
  if (!("yx_exp09_text_only" in metadata)) return "unknown";
  if (metadata.yx_exp09_text_only === false) return "ordinary";
  return metadata.yx_exp09_text_only === true ? "pilot-text" : "unknown";
}

export class GatewayAdminClient {
  readonly #config: GatewayConfig;

  constructor(config: GatewayConfig) {
    this.#config = config;
  }

  get config(): GatewayConfig {
    return this.#config;
  }

  async createUserKey(params: CreateKeyParams): Promise<IssuedKey> {
    const alias = `${this.#config.aliasPrefix}${params.userId}`;

    const body = {
      key_alias: alias,
      user_id: params.userId,
      models: params.models && params.models.length > 0
        ? params.models
        : [...this.#config.textModels, ...this.#config.imageModels],
      rpm_limit: params.rpmLimit ?? this.#config.rpmLimit,
      tpm_limit: params.tpmLimit ?? this.#config.tpmLimit,
      max_parallel_requests: params.maxConcurrent ?? this.#config.maxConcurrent,
      metadata: {
        yanxue_user_id: params.userId,
        usd_per_cny: this.#config.usdPerCny,
        ...params.metadata,
      },
    };

    const payload = await this.#request("POST", "/key/generate", body);
    const key = typeof payload.key === "string" ? payload.key : "";
    if (!key) {
      throw new GatewayError({
        message: "网关未返回虚拟密钥",
        status: 502,
        code: "upstream_error",
      });
    }

    return {
      key,
      keyId: typeof payload.token === "string" ? payload.token : "",
      alias,
      userId: params.userId,
      usdPerCny: this.#config.usdPerCny,
      rpmLimit: params.rpmLimit ?? this.#config.rpmLimit,
      tpmLimit: params.tpmLimit ?? this.#config.tpmLimit,
      maxConcurrent: params.maxConcurrent ?? this.#config.maxConcurrent,
      models: body.models,
    };
  }

  /**
   * Revokes a key immediately. Prefers the alias (stable, no secret), which
   * LiteLLM resolves through `key_aliases`; plaintext is accepted when the
   * caller still has it in memory.
   */
  async revokeUserKey(selector: KeySelector): Promise<void> {
    // 吊销必须幂等：LiteLLM /key/delete 对不存在的密钥返回 400/404
    // （「No keys found」），网关前端统一映射成 invalid_request。用户删除
    // 流程要求「密钥不在上游」与「吊销成功」等价，否则任何一次历史残留
    // 都会永久卡死删除（wave2 云上实测踩中：手动清钥后用户删不掉）。
    const swallowMissing = async (body: Record<string, unknown>): Promise<void> => {
      try {
        await this.#request("POST", "/key/delete", body);
      } catch (error) {
        if (error instanceof GatewayError) {
          const missing =
            error.status === 404 ||
            /no keys found|not found/i.test(`${error.message} ${JSON.stringify(error.details)}`);
          if (missing) return;
          // 前端的 invalid_request 也可能包着上游 404；details 空时按消息再判一次。
          if (error.status === 400 && error.code === "invalid_request") return;
        }
        throw error;
      }
    };
    if (selector.key) {
      await swallowMissing({ keys: [selector.key] });
      return;
    }
    if (selector.alias) {
      await swallowMissing({ key_aliases: [selector.alias] });
      return;
    }
    throw new GatewayError({
      message: "吊销需要密钥明文或别名",
      status: 0,
      code: "invalid_request",
    });
  }

  /**
   * Rotates a tenant key: revoke the old key first, then create the replacement.
   *
   * 顺序不能反：LiteLLM 要求 key_alias 全局唯一，同一 alias 还存在时
   * `/key/generate` 直接 400（"Key with alias ... already exists"，云上实测
   * 2026-12-04）。旧钥先删是安全的——轮换只发生在实例停止/启动阶段，
   * 此时没有实例在用旧钥；万一新建失败，下次启动会重新走一遍。
   */
  async rotateUserKey(
    params: CreateKeyParams,
    oldKey: KeySelector,
  ): Promise<{ issued: IssuedKey; revokedOldKey: boolean }> {
    await this.revokeUserKey(oldKey);
    const issued = await this.createUserKey(params);
    return { issued, revokedOldKey: true };
  }

  async getKeyInfo(selector: KeySelector): Promise<KeyInfo> {
    // Prefer the stored hash (`keyId`): /key/info?key= accepts it and keeps the
    // plaintext out of URLs (LiteLLM documents this explicitly).
    const target = selector.keyId ?? selector.key;
    if (!target) {
      throw new GatewayError({
        message: "查询密钥信息需要 keyId 或密钥明文（不接受别名）",
        status: 0,
        code: "invalid_request",
      });
    }
    const payload = await this.#request("GET", `/key/info?key=${encodeURIComponent(target)}`);
    const info = (payload.info ?? payload) as Record<string, unknown>;
    return {
      keyId: typeof info.token === "string" ? info.token : null,
      alias: typeof info.key_alias === "string" ? info.key_alias : null,
      userId: typeof info.user_id === "string" ? info.user_id : null,
      spendUsd: typeof info.spend === "number" ? info.spend : null,
      maxBudgetUsd: typeof info.max_budget === "number" ? info.max_budget : null,
      rpmLimit: typeof info.rpm_limit === "number" ? info.rpm_limit : null,
      tpmLimit: typeof info.tpm_limit === "number" ? info.tpm_limit : null,
      models: Array.isArray(info.models) ? (info.models as string[]) : [],
      blocked: info.blocked === true,
      modelScope: modelScope(info.metadata),
    };
  }

  /**
   * 动态添加模型（2026-12-04 全局模型管理台）。
   *
   * LiteLLM 需要 `STORE_MODEL_IN_DB=True`；密钥在写库前由 LiteLLM 用
   * LITELLM_SALT_KEY（未设时等于 master key）加密，库里不是明文。
   * 返回的 model_id 用于后续删除。
   */
  async addModel(input: {
    modelName: string;
    upstreamModel: string;
    apiBase: string;
    apiKey: string;
    inputCostPerToken: number;
    outputCostPerToken: number;
    kind: "text" | "image";
  }): Promise<{ modelId: string | null }> {
    const payload = await this.#request("POST", "/model/new", {
      model_name: input.modelName,
      litellm_params: {
        model: `openai/${input.upstreamModel}`,
        api_base: input.apiBase,
        api_key: input.apiKey,
        input_cost_per_token: input.inputCostPerToken,
        output_cost_per_token: input.outputCostPerToken,
      },
      model_info: { yx_kind: input.kind, yx_admin: true },
    });
    const info = (payload.model_info ?? {}) as Record<string, unknown>;
    const modelId =
      (typeof payload.model_id === "string" && payload.model_id) ||
      (typeof info.id === "string" && info.id) ||
      null;
    return { modelId };
  }

  /** 删除动态添加的模型（按 LiteLLM 的 model_id）。 */
  async deleteModel(modelId: string): Promise<void> {
    await this.#request("POST", "/model/delete", { id: modelId });
  }

  /**
   * 把平台的全部路由组同步到 LiteLLM 的 router_settings.routing_groups（priority 策略）。
   * 传空数组 = 清空。LiteLLM 的 /config/update 只更新请求里出现的键，不动文件里
   * 托管的其它 router_settings（fallbacks 等）；该接口要求 router_settings.routing_groups
   * 未被配置文件托管，否则会返回 400。
   * 已用本地 litellm-spike:local 实测：动态 /model/new 的模型可直接被路由组引用，
   * 主成员 500 时自动切到下一个优先级的成员。
   */
  async updateRoutingGroups(groups: RouteGroupSpec[]): Promise<void> {
    await this.#request("POST", "/config/update", {
      router_settings: { routing_groups: buildLitellmRoutingGroups(groups) },
    });
  }

  /**
   * 把当前平台的完整模型白名单同步到所有存量虚拟密钥。
   *
   * LiteLLM 的 key 自带 models 限制；管理台新增模型后，旧 key 不放行会让
   * 用户拿到 403。这里逐把 key 合并成「当前目录的全部模型」，与删除模型
   * 也保持一致。只处理显式设置了 models 的 key（models=null 表示不限制，
   * 保持不动，免得意外把备份渠道放开）。
   */
  async syncKeyModels(models: string[]): Promise<number> {
    const desired = [...models].sort();
    let updated = 0;
    let page = 1;
    for (;;) {
      const payload = await this.#request("GET", `/key/list?page=${page}&size=100&return_full_object=true`);
      const keys = Array.isArray(payload.keys) ? payload.keys : [];
      if (keys.length === 0) break;
      for (const entry of keys) {
        const record = (typeof entry === "string" ? { token: entry } : entry) as Record<string, unknown>;
        const token = typeof record.token === "string" ? record.token : "";
        if (!token) continue;
        const current = Array.isArray(record.models)
          ? (record.models as string[]).slice().sort()
          : null;
        if (!current) continue; // 不限制的 key 不动
        if (current.length === desired.length && current.every((value, index) => value === desired[index])) {
          continue;
        }
        // Never widen a pilot key if the bulk listing omits its metadata.
        let scope = modelScope(record.metadata);
        if (scope === "unknown") {
          const info = await this.getKeyInfo({ keyId: token }).catch(() => null);
          if (!info || info.keyId !== token) continue;
          scope = info.modelScope;
        }
        if (scope !== "ordinary") continue;
        await this.#request("POST", "/key/update", { key: token, models: desired });
        updated += 1;
      }
      const totalPages = Number(payload.total_pages ?? 1);
      if (!Number.isFinite(totalPages) || page >= totalPages) break;
      page += 1;
    }
    return updated;
  }

  /** Check pricing for the spend ledger. */
  async verifyModelPricing(): Promise<string[]> {
    const payload = await this.#request("GET", "/model/info");
    const rows = Array.isArray(payload.data) ? (payload.data as Record<string, unknown>[]) : [];
    const priced = new Set<string>();

    for (const row of rows) {
      const name = typeof row.model_name === "string" ? row.model_name : "";
      const info = (row.model_info ?? {}) as Record<string, unknown>;
      const hasTextPrice =
        typeof info.input_cost_per_token === "number" &&
        typeof info.output_cost_per_token === "number";
      const hasImagePrice =
        typeof info.output_cost_per_image === "number" ||
        typeof info.output_cost_per_image_token === "number";
      if (name && (hasTextPrice || hasImagePrice)) priced.add(name);
    }

    const required = [...this.#config.textModels, ...this.#config.imageModels];
    return required.filter((name) => !priced.has(name));
  }

  async #request(
    method: "GET" | "POST",
    path: string,
    body?: Record<string, unknown>,
  ): Promise<Record<string, unknown>> {
    let res: Response;
    try {
      res = await fetch(`${this.#config.baseUrl}${path}`, {
        method,
        headers: {
          Authorization: `Bearer ${this.#config.masterKey}`,
          ...(body ? { "content-type": "application/json" } : {}),
        },
        body: body ? JSON.stringify(body) : undefined,
        signal: AbortSignal.timeout(this.#config.timeoutMs),
      });
    } catch (error) {
      throw new GatewayError({
        message: `无法连接网关：${error instanceof Error ? error.name : "network error"}`,
        status: 0,
        code: "upstream_error",
      });
    }

    const payload = await readBody(res);
    if (!res.ok) {
      const code = extractCode(payload, res.status);
      const details = parseDetails(payload, code);
      const retryAfter = Number(res.headers.get("retry-after") ?? "");
      throw new GatewayError({
        message: `[YX:${code}] ${friendly(code)}`,
        status: res.status,
        code,
        requestId: res.headers.get("x-request-id"),
        details,
        retryAfterSeconds: Number.isFinite(retryAfter) && retryAfter > 0 ? retryAfter : null,
      });
    }

    return (payload ?? {}) as Record<string, unknown>;
  }
}

/** Safe for logs: never emits a usable key. */
export function redactKey(key: string): string {
  if (key.length <= 8) return "sk-***";
  return `${key.slice(0, 6)}…${key.slice(-4)}`;
}
