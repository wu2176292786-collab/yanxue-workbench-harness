/**
 * 运营控制台 v1：用量统计读取。
 *
 * 数据源与口径：
 * - 文本 token / 花费：LiteLLM 的 `LiteLLM_SpendLogs`（只读 PG），
 *   按 instances.gateway_key_id（key token）归属到用户；同一用户多次轮换
 *   的旧 key 通过「曾经出现在该用户任一实例行」的 token 归并。
 *   当日窗口按 Asia/Shanghai 自然日切分。
 * - 生图张数：image-quota 的 Redis 计数（`yx:imgq:<day>:<sha256(明文key)>:count`
 *   当日 + `yx:imgq:total:<hash>` 永久累计），按密钥指纹归属。
 *   指纹有两个等价来源：user_key_hashes（v1 起新签发的密钥会登记）和
 *   instances.gateway_key_id（LiteLLM 的 key token）。生产网关里 LiteLLM
 *   的 token 就是 `sha256(明文 key)`（gateway-front 也用同一算法做配额
 *   指纹，见 services/gateway-front/src/app.ts），所以 key token 本身
 *   可以直接当 Redis 指纹用——这样存量实例（v1 上线前创建、没登记
 *   user_key_hashes）的生图计数也能归属到用户，面板不再显示「不可用」。
 *   当日计数超过午夜后过期，所以「当日」只在当天有效；累计是永久键。
 * - 任何一端读不到（未配置/连接失败）返回 null，页面标注「不可用」，
 *   绝不拿 mock 数字冒充真实数据。mock 网关模式（本机开发）才允许示例值，
 *   且页面必须带「示例」标注（TASK-3.5 的既有约定）。
 */

import { createHash } from "node:crypto";
import { Pool } from "pg";
import type { Pool as PgPool } from "pg";
import { RedisClient } from "../../../image-quota/src/redis.ts";
import { shanghaiDayKey } from "../../../image-quota/src/day.ts";

export interface UserUsageRow {
  /** 当日花费（人民币）；null = 数据源不可用。 */
  todaySpendCny: number | null;
  /** 当日文本 token 总量；null = 不可用。 */
  todayTokens: number | null;
  /** 当日生图张数；null = 不可用。 */
  todayImages: number | null;
  /** 累计花费（人民币）；null = 不可用。 */
  totalSpendCny: number | null;
  totalTokens: number | null;
  totalImages: number | null;
}

export interface UsageStatsReader {
  /**
   * 按 key token（LiteLLM）与明文指纹（Redis）批量聚合。
   * keyTokens: userId → 该用户历史上出现过的全部 key token；
   * keyHashes: userId → 该用户记录过的全部明文指纹。
   */
  batch(input: {
    keyTokens: Map<string, string[]>;
    keyHashes: Map<string, string[]>;
    imageModels: string[];
  }): Promise<Map<string, UserUsageRow>>;
  close?(): Promise<void>;
}

function emptyRow(): UserUsageRow {
  return {
    todaySpendCny: null,
    todayTokens: null,
    todayImages: null,
    totalSpendCny: null,
    totalTokens: null,
    totalImages: null,
  };
}

/** 本机开发/测试：按 userId 派生确定性示例值。页面必须标注「示例」。 */
export class MockUsageStatsReader implements UsageStatsReader {
  async batch(input: {
    keyTokens: Map<string, string[]>;
    keyHashes: Map<string, string[]>;
    imageModels: string[];
  }): Promise<Map<string, UserUsageRow>> {
    const rows = new Map<string, UserUsageRow>();
    const userIds = new Set([...input.keyTokens.keys(), ...input.keyHashes.keys()]);
    for (const userId of userIds) {
      const digest = createHash("sha256").update(userId).digest();
      const base = ((digest[0]! << 8) | digest[1]!) / 65535;
      rows.set(userId, {
        todaySpendCny: Number((base * 4.99).toFixed(2)),
        todayTokens: 200 + Math.round(base * 4800),
        todayImages: Math.round(base * 8),
        totalSpendCny: Number((base * 39.99).toFixed(2)),
        totalTokens: 2000 + Math.round(base * 48000),
        totalImages: Math.round(base * 60),
      });
    }
    return rows;
  }
}

/**
 * 生产实现：LiteLLM PG（只读）+ Redis。
 * 查询失败不抛出——面板不能因为一个数据源挂了就整页 500；
 * 对应列返回 null，由页面标注「不可用」。
 */
export class GatewayUsageStatsReader implements UsageStatsReader {
  readonly #pool: PgPool | null;
  readonly #redis: RedisClient | null;
  readonly #prefix: string;
  readonly #usdPerCny: number;

  constructor(options: {
    litellmDatabaseUrl?: string;
    redisUrl?: string;
    redisPrefix?: string;
    usdPerCny: number;
  }) {
    this.#pool = options.litellmDatabaseUrl
      ? new Pool({ connectionString: options.litellmDatabaseUrl, max: 2 })
      : null;
    this.#redis = options.redisUrl
      ? new RedisClient({ url: options.redisUrl })
      : null;
    this.#prefix = options.redisPrefix ?? "yx:imgq";
    this.#usdPerCny = options.usdPerCny;
  }

  async batch(input: {
    keyTokens: Map<string, string[]>;
    keyHashes: Map<string, string[]>;
    imageModels: string[];
  }): Promise<Map<string, UserUsageRow>> {
    const rows = new Map<string, UserUsageRow>();
    const userIds = new Set([...input.keyTokens.keys(), ...input.keyHashes.keys()]);
    for (const userId of userIds) rows.set(userId, emptyRow());

    await Promise.all([
      this.fillLitellm(rows, input).catch(() => undefined),
      this.fillImages(rows, input).catch(() => undefined),
    ]);
    return rows;
  }

  async close(): Promise<void> {
    await this.#pool?.end().catch(() => undefined);
    await this.#redis?.close().catch(() => undefined);
  }

  /**
   * LiteLLM SpendLogs：startTime/endTime 是 timestamp without time zone，
   * 值为请求时的 UTC 时钟（LiteLLM 进程口径）。当日窗口按 Asia/Shanghai
   * 自然日换算成 UTC 边界：当天 00:00+08:00 = UTC 前一天 16:00。
   * 文本 token 只统计非生图模型；生图模型的费用计入花费但不计入文本 token。
   */
  private async fillLitellm(
    rows: Map<string, UserUsageRow>,
    input: { keyTokens: Map<string, string[]>; imageModels: string[] },
  ): Promise<void> {
    if (!this.#pool) return;
    const tokenToUser = new Map<string, string>();
    const allTokens: string[] = [];
    for (const [userId, tokens] of input.keyTokens) {
      for (const token of tokens) {
        if (!tokenToUser.has(token)) {
          tokenToUser.set(token, userId);
          allTokens.push(token);
        }
      }
    }
    if (allTokens.length === 0) return;

    // 当日 UTC 边界（Asia/Shanghai 自然日）。
    const dayKey = shanghaiDayKey();
    const dayStartUtc = new Date(`${dayKey}T00:00:00+08:00`);

    // LiteLLM 账本里的 model 常带 provider 前缀（openai/gpt-image-2.6-flare），
    // 排除规则：精确相等或以「/模型名」结尾，都视为生图模型，不计入文本 token。
    // 花费（spend）不分模型全部计入。
    const imageModels = input.imageModels;
    let imageExclusion = "";
    const params: unknown[] = [allTokens, dayStartUtc];
    if (imageModels.length > 0) {
      const clauses = imageModels.map((model) => {
        params.push(model);
        const exact = `model = $${params.length}`;
        params.push(`%/${model}`);
        const suffixed = `model LIKE $${params.length}`;
        return `(${exact} OR ${suffixed})`;
      });
      imageExclusion = `AND NOT (${clauses.join(" OR ")})`;
    }
    const { rows: spent } = await this.#pool.query<{
      api_key: string;
      today_spend: string;
      total_spend: string;
      today_tokens: string;
      total_tokens: string;
    }>(
      `SELECT api_key,
              coalesce(sum(spend) FILTER (WHERE "startTime" >= $2), 0)::text AS today_spend,
              coalesce(sum(spend), 0)::text AS total_spend,
              coalesce(sum(total_tokens) FILTER (
                WHERE "startTime" >= $2 ${imageExclusion}
              ), 0)::text AS today_tokens,
              coalesce(sum(total_tokens) FILTER (
                WHERE "startTime" IS NOT NULL ${imageExclusion}
              ), 0)::text AS total_tokens
         FROM "LiteLLM_SpendLogs"
        WHERE api_key = ANY($1::text[])
        GROUP BY api_key`,
      params,
    );

    // 查询成功后才把相关列归零：「无消费记录」是 0；查询失败时保持
    // null，页面如实标「不可用」，不把故障冒充成 0。
    for (const userId of input.keyTokens.keys()) {
      const row = rows.get(userId);
      if (!row) continue;
      row.todaySpendCny ??= 0;
      row.totalSpendCny ??= 0;
      row.todayTokens ??= 0;
      row.totalTokens ??= 0;
    }

    for (const row of spent) {
      const userId = tokenToUser.get(row.api_key);
      if (!userId) continue;
      const target = rows.get(userId) ?? emptyRow();
      target.todaySpendCny = round2(
        (target.todaySpendCny ?? 0) + (Number(row.today_spend) / this.#usdPerCny),
      );
      target.totalSpendCny = round2(
        (target.totalSpendCny ?? 0) + (Number(row.total_spend) / this.#usdPerCny),
      );
      target.todayTokens = (target.todayTokens ?? 0) + Number(row.today_tokens);
      target.totalTokens = (target.totalTokens ?? 0) + Number(row.total_tokens);
      rows.set(userId, target);
    }
  }

  /**
   * image-quota Redis：当日计数键（有过期时间）+ 永久累计键。
   *
   * 指纹取两个来源的并集（见文件头注释）：
   * - user_key_hashes.key_hash：v1 之后签发的密钥，按明文 sha256 登记；
   * - instances.gateway_key_id / user_key_hashes.key_id：LiteLLM key token，
   *   生产网关里与明文 sha256 相同，也就能匹配网关写入 Redis 的键。
   */
  private async fillImages(
    rows: Map<string, UserUsageRow>,
    input: { keyTokens: Map<string, string[]>; keyHashes: Map<string, string[]> },
  ): Promise<void> {
    if (!this.#redis) return;
    const day = shanghaiDayKey();
    const hashToUser = new Map<string, string>();
    const allHashes: string[] = [];
    const addFingerprints = (map: Map<string, string[]>): void => {
      for (const [userId, hashes] of map) {
        for (const hash of hashes) {
          if (!hashToUser.has(hash)) {
            hashToUser.set(hash, userId);
            allHashes.push(hash);
          }
        }
      }
    };
    addFingerprints(input.keyHashes);
    addFingerprints(input.keyTokens);
    if (allHashes.length === 0) return;

    // MGET 当日键与累计键，同一连接顺序流水线（RedisClient 按序配对回复）。
    const dayKeys = allHashes.map((hash) => `${this.#prefix}:${day}:${hash}:count`);
    const totalKeys = allHashes.map((hash) => `${this.#prefix}:total:${hash}`);
    const [dayCounts, totalCounts] = await Promise.all([
      this.#redis.command(["MGET", ...dayKeys]),
      this.#redis.command(["MGET", ...totalKeys]),
    ]);
    const dayList = Array.isArray(dayCounts) ? dayCounts : [];
    const totalList = Array.isArray(totalCounts) ? totalCounts : [];

    // 读取成功后才把相关列归零：「没生过图」是 0；Redis 故障时保持 null，
    // 页面如实标「不可用」。
    for (const userId of new Set([...input.keyHashes.keys(), ...input.keyTokens.keys()])) {
      const row = rows.get(userId);
      if (!row) continue;
      row.todayImages ??= 0;
      row.totalImages ??= 0;
    }

    for (let index = 0; index < allHashes.length; index += 1) {
      const userId = hashToUser.get(allHashes[index]!);
      if (!userId) continue;
      const target = rows.get(userId) ?? emptyRow();
      const today = Number(dayList[index] ?? 0) || 0;
      const total = Number(totalList[index] ?? 0) || 0;
      // 累计键是 v1 新加的：存量环境历史上没有，可能出现「当日 > 累计」的
      // 观感错乱；以 max 兜底保证不矛盾（累计仍然只少不多，如实显示）。
      target.todayImages = (target.todayImages ?? 0) + today;
      target.totalImages = Math.max((target.totalImages ?? 0) + total, target.todayImages ?? 0);
      rows.set(userId, target);
    }
  }
}

function round2(value: number): number {
  return Math.round(value * 100) / 100;
}
