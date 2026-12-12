/**
 * 记账管线：LiteLLM spend（文本按 token）+ image-quota 事件（生图按张）→ 积分账本。
 *
 * 文本：LiteLLM `LiteLLM_SpendLogs` 只读增量拉取；key token 经 instances /
 * user_key_hashes 归属到用户；幂等键 `litellm:<request_id>`。
 * 生图：gateway-front 在 settle 成功后 XADD 到 Redis Stream（YX_CREDITS_IMAGE_STREAM），
 * 本模块按游标消费；幂等键 `image:<stream_id>`。Stream 只保留最近 5 万条，
 * 长时间停机可能丢事件——管理台的对账会暴露「Redis 计数 > 账本张数」，如实提示。
 *
 * 两者都只写「成本/售价分离」的消费流水；余额不足时由 CreditsService 记欠费，
 * 不会把余额压成负数。
 */

import type { Pool } from "pg";
import type { RedisClient, RedisReply } from "../../../image-quota/src/redis.ts";
import { shanghaiDayKey } from "../../../image-quota/src/day.ts";
import type { CreditsConfig } from "../config.ts";
import {
  asNumber,
  costBasedCredits,
  isImageModel,
  normalizeModelName,
  round6,
  textPriceCredits,
} from "./pricing.ts";
import type { CreditsService } from "./service.ts";

export interface CreditIngestDeps {
  pool: Pool;
  litellmPool: Pool;
  redis: RedisClient | null;
  credits: CreditsService;
  config: CreditsConfig;
  logger?: (line: string) => void;
  now?: () => Date;
}

interface SpendRow {
  request_id: string;
  api_key: string;
  model: string;
  spend: number;
  prompt_tokens: number;
  completion_tokens: number;
  total_tokens: number;
  startTime: string;
  cache_hit: string | null;
}

interface ImageEvent {
  streamId: string;
  keyHash: string;
  count: number;
  day: string;
  model: string | null;
  idem: string | null;
}

function isSchemaMissing(error: unknown): boolean {
  const code = (error as { code?: string } | null)?.code;
  return code === "42P01" || code === "42703";
}

function timestampCursor(value: string): string {
  // SpendLogs 的 startTime 是 timestamp without time zone，值为 UTC 时钟。
  return value.replace("T", " ").replace("Z", "");
}

export class CreditIngest {
  readonly #deps: CreditIngestDeps;
  readonly #logger: (line: string) => void;
  readonly #now: () => Date;

  constructor(deps: CreditIngestDeps) {
    this.#deps = deps;
    this.#logger = deps.logger ?? ((line) => console.log(line));
    this.#now = deps.now ?? (() => new Date());
  }

  async #getCursor(source: string): Promise<string | null> {
    const { rows } = await this.#deps.pool.query<{ cursor: string }>(
      `SELECT cursor FROM credit_ingest_state WHERE source = $1`,
      [source],
    );
    return rows[0]?.cursor ?? null;
  }

  async #setCursor(source: string, cursor: string): Promise<void> {
    await this.#deps.pool.query(
      `INSERT INTO credit_ingest_state (source, cursor, updated_at)
       VALUES ($1, $2, now())
       ON CONFLICT (source) DO UPDATE SET cursor = EXCLUDED.cursor, updated_at = now()`,
      [source, cursor],
    );
  }

  /** key token（LiteLLM）与明文指纹（Redis）→ user_id。 */
  async attribution(): Promise<{
    tokenToUser: Map<string, string>;
    hashToUser: Map<string, string>;
    imageModels: string[];
  }> {
    const [instances, hashes] = await Promise.all([
      this.#deps.pool.query<{ user_id: string; gateway_key_id: string }>(
        `SELECT DISTINCT user_id, gateway_key_id FROM instances
          WHERE user_id IS NOT NULL AND gateway_key_id IS NOT NULL`,
      ),
      this.#deps.pool.query<{ user_id: string; key_hash: string; key_id: string | null }>(
        `SELECT user_id, key_hash, key_id FROM user_key_hashes`,
      ),
    ]);
    const tokenToUser = new Map<string, string>();
    const hashToUser = new Map<string, string>();
    for (const row of instances.rows) {
      tokenToUser.set(row.gateway_key_id, row.user_id);
      hashToUser.set(row.gateway_key_id, row.user_id);
    }
    for (const row of hashes.rows) {
      hashToUser.set(row.key_hash, row.user_id);
      if (row.key_id) tokenToUser.set(row.key_id, row.user_id);
    }
    return { tokenToUser, hashToUser, imageModels: this.#deps.config.imageModels };
  }

  // ── 文本 ─────────────────────────────────────────────────────────

  /**
   * 增量拉取 SpendLogs 并逐条记账。返回本次处理的事件数。
   * 失败不抛到进程外：调度器负责记日志并在下一轮重试。
   */
  async ingestText(): Promise<{ processed: number; skipped: number }> {
    if (!this.#deps.config.enabled) return { processed: 0, skipped: 0 };
    const attribution = await this.attribution();
    if (attribution.tokenToUser.size === 0) return { processed: 0, skipped: 0 };

    const cursor = (await this.#getCursor("litellm_text")) ??
      timestampCursor(new Date(this.#now().getTime() - 24 * 3600_000).toISOString());
    const tokens = [...attribution.tokenToUser.keys()];
    let rows: SpendRow[];
    try {
      const result = await this.#deps.litellmPool.query<SpendRow>(
        `SELECT request_id, api_key, model, spend, prompt_tokens, completion_tokens,
                total_tokens, "startTime"::text AS "startTime", cache_hit
           FROM "LiteLLM_SpendLogs"
          WHERE api_key = ANY($1::text[])
            -- 只取游标之后的记录。旧版用 (cursor - 1 hour) 做迟到容错，但窗口
            -- 锚在游标上：没有新事件时同一批记录会被每分钟重扫，游标永不前进。
            -- LiteLLM 的 SpendLogs 在请求结束时同步落库，按严格 > 游标即可。
            AND "startTime" > $2::timestamp
            AND "startTime" <= now()
          ORDER BY "startTime" ASC, request_id ASC
          LIMIT 1000`,
        [tokens, cursor],
      );
      rows = result.rows;
    } catch (error) {
      if (isSchemaMissing(error)) return { processed: 0, skipped: 0 };
      throw error;
    }
    if (rows.length === 0) return { processed: 0, skipped: 0 };

    const [pricing, settings] = await Promise.all([
      this.#deps.credits.pricingMap(),
      this.#deps.credits.settings(),
    ]);

    let processed = 0;
    let skipped = 0;
    let maxStart = cursor;
    for (const row of rows) {
      if (row.startTime > maxStart) maxStart = row.startTime;
      const userId = attribution.tokenToUser.get(row.api_key);
      if (!userId) {
        skipped += 1;
        continue;
      }
      if (isImageModel(row.model, attribution.imageModels)) {
        // 生图成本按 image-quota 事件记，文本管线只看非生图模型。
        skipped += 1;
        continue;
      }
      const spend = asNumber(row.spend);
      if (spend <= 0) {
        // 缓存命中 / 零成本请求：不产生上游费用，也就不扣用户积分。
        skipped += 1;
        continue;
      }
      const costCny = round6(spend / this.#deps.config.usdPerCny);
      const modelName = normalizeModelName(row.model);
      const pricingRow = pricing.get(modelName) ?? pricing.get(row.model) ?? null;
      const tokenPrice = textPriceCredits(pricingRow, {
        prompt: row.prompt_tokens,
        completion: row.completion_tokens,
        total: row.total_tokens,
      });
      const priceCredits = tokenPrice ??
        costBasedCredits(costCny, settings.textMarkup, settings.cnyPerCredit);
      try {
        const outcome = await this.#deps.credits.charge({
          userId,
          kind: "consume",
          source: "text_token",
          priceCredits,
          costCny,
          model: modelName,
          inputTokens: row.prompt_tokens,
          outputTokens: row.completion_tokens,
          refId: row.request_id,
          idempotencyKey: `litellm:${row.request_id}`,
          detail: {
            providerModel: row.model,
            spendUsd: round6(spend),
            cacheHit: row.cache_hit === "True" || row.cache_hit === "true",
            pricedBy: tokenPrice === null ? "cost_fallback" : "pricing_table",
          },
        });
        // 幂等命中不是「处理了一笔」，日志里要和真正入账区分开。
        if (outcome.applied) processed += 1;
        else skipped += 1;
      } catch (error) {
        skipped += 1;
        this.#logger(
          `[credits] text charge failed request=${row.request_id.slice(0, 12)}… kind=${error instanceof Error ? error.name : "unknown"}`,
        );
      }
    }

    if (maxStart > cursor) await this.#setCursor("litellm_text", maxStart);
    return { processed, skipped };
  }

  // ── 生图 ─────────────────────────────────────────────────────────

  /** 消费 Redis Stream；返回本次记账张数与事件数。 */
  async ingestImages(): Promise<{ events: number; images: number; skipped: number }> {
    if (!this.#deps.config.enabled || !this.#deps.redis) {
      return { events: 0, images: 0, skipped: 0 };
    }
    const cursor = await this.#getCursor("image_stream");
    let reply: RedisReply;
    try {
      reply = await this.#deps.redis.command([
        "XRANGE",
        this.#deps.config.imageStreamKey,
        // 首次读取用 "-"（最小 id）；有游标时用 "(" 前缀表示开区间。
        // 注意 Redis 语法是 "(id" 而不是 "(id)"；"(-" 与 "(id)" 都是非法 id
        // （云上两轮实测均报 RedisReplyError）。
        cursor ? `(${cursor}` : "-",
        "+",
        "COUNT",
        200,
      ]);
    } catch (error) {
      this.#logger(`[credits] image stream read failed kind=${error instanceof Error ? error.name : "unknown"}`);
      return { events: 0, images: 0, skipped: 0 };
    }
    const events = parseStream(reply);
    if (events.length === 0) return { events: 0, images: 0, skipped: 0 };

    const attribution = await this.attribution();
    const pricing = await this.#deps.credits.pricingMap();
    const defaultImage = [...pricing.values()].find((row) => row.kind === "image") ?? null;

    let processed = 0;
    let images = 0;
    let skipped = 0;
    let maxId = cursor ?? "0-0";
    for (const event of events) {
      // XRANGE 已按数值排序。字符串比较会把同毫秒的 -10 排在 -9 前面。
      const userId = attribution.hashToUser.get(event.keyHash);
      if (!userId) {
        this.#logger(`[credits] unattributed image event=${event.streamId}`);
        skipped += 1;
        maxId = event.streamId;
        continue;
      }
      const pricingRow = event.model
        ? pricing.get(normalizeModelName(event.model)) ?? null
        : null;
      const row = pricingRow?.kind === "image" ? pricingRow : defaultImage;
      if (event.model && pricingRow?.kind !== "image") {
        this.#logger(`[credits] image price fallback event=${event.streamId}`);
      }
      const unitPrice = row?.imageCredits ?? 10;
      const unitCost = row?.costImageCny ?? 0;
      try {
        const result = await this.#deps.credits.charge({
          userId,
          kind: "consume",
          source: "image_count",
          priceCredits: round6(unitPrice * event.count),
          costCny: round6(unitCost * event.count),
          model: event.model ?? row?.model ?? null,
          imageCount: event.count,
          day: event.day || shanghaiDayKey(this.#now()),
          idempotencyKey: `image:${event.streamId}`,
          detail: { streamId: event.streamId, requestedModel: event.model, pricingModel: row?.model ?? null },
        });
        maxId = event.streamId;
        if (result.applied) {
          processed += 1;
          images += event.count;
        } else {
          skipped += 1;
        }
      } catch (error) {
        skipped += 1;
        this.#logger(`[credits] image charge failed event=${event.streamId} kind=${error instanceof Error ? error.name : "unknown"}`);
        // 下轮从失败事件重试。历史去重由 image:<streamId> 保证。
        break;
      }
    }
    if (maxId !== (cursor ?? "0-0")) await this.#setCursor("image_stream", maxId);
    return { events: processed, images, skipped };
  }

  // ── 每日预算清零 ─────────────────────────────────────────────────

  /**
   * 每个 Asia/Shanghai 自然日调用一次 LiteLLM `/global/spend/reset`，
   * 把「滚动窗口预算」变成自然日预算（替代原先未安装的手工 cron）。
   */
  async maybeResetDailyBudget(): Promise<boolean> {
    const config = this.#deps.config;
    if (!config.enabled || !config.litellmAdminUrl || !config.litellmMasterKey) return false;
    const day = shanghaiDayKey(this.#now());
    const cursor = await this.#getCursor("litellm_budget_reset");
    if (cursor === day) return false;
    try {
      const res = await fetch(`${config.litellmAdminUrl}/global/spend/reset`, {
        method: "POST",
        headers: { authorization: `Bearer ${config.litellmMasterKey}` },
        signal: AbortSignal.timeout(10_000),
      });
      if (!res.ok) {
        this.#logger(`[credits] litellm spend reset failed status=${res.status}`);
        return false;
      }
      await this.#setCursor("litellm_budget_reset", day);
      this.#logger(`[credits] litellm spend reset ok day=${day}`);
      return true;
    } catch (error) {
      this.#logger(`[credits] litellm spend reset error kind=${error instanceof Error ? error.name : "unknown"}`);
      return false;
    }
  }
}

/**
 * 解析 XRANGE 回复：
 *   [[id, [field, value, field, value, ...]], ...]
 */
export function parseStream(reply: RedisReply): ImageEvent[] {
  if (!Array.isArray(reply)) return [];
  const events: ImageEvent[] = [];
  for (const entry of reply) {
    if (!Array.isArray(entry)) continue;
    const streamId = typeof entry[0] === "string" ? entry[0] : String(entry[0] ?? "");
    const fields = entry[1];
    if (!streamId || !Array.isArray(fields)) continue;
    const map = new Map<string, string>();
    for (let index = 0; index + 1 < fields.length; index += 2) {
      const key = fields[index];
      const value = fields[index + 1];
      if (typeof key === "string" && typeof value === "string") map.set(key, value);
    }
    const count = Math.trunc(asNumber(map.get("count")));
    if (count <= 0) continue;
    events.push({
      streamId,
      keyHash: map.get("hash") ?? "",
      count,
      day: map.get("day") ?? "",
      model: map.get("model") ?? null,
      idem: map.get("idem") ?? null,
    });
  }
  return events;
}
