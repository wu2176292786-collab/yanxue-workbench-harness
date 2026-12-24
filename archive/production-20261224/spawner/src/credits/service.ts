/**
 * 薄积分层 v1：钱包 / 不可变流水 / 兑换码 / 每日免费额度 / 定价表。
 *
 * 账本纪律（docs/reports/R4-BILLING-REFS.md §2）：
 * - 流水只增不改（数据库触发器兜底）；钱包余额是流水的缓存；
 * - 同一行同时记上游成本（cost_cny）与用户价（price_credits）；
 * - 扣费在事务里先锁钱包行（SELECT ... FOR UPDATE），免费额度优先、付费余额其次；
 *   余额不足的部分记 uncovered_credits（欠费），余额永不为负；
 * - 所有消费以幂等键去重（LiteLLM request_id / 生图事件 id），重放不会二次扣费；
 * - 兑换码用条件 UPDATE（CAS）核销，重复/并发抢兑只有一个成功。
 */

import { createHash, randomBytes } from "node:crypto";
import type { Pool, PoolClient } from "pg";
import type { SessionUser } from "../auth/sessions.ts";
import { AppError as AppErrorClass } from "../errors.ts";
import { withTransaction } from "../db.ts";
import { writeAudit } from "../audit.ts";
import { shanghaiDayKey, shanghaiResetAt } from "../../../image-quota/src/day.ts";
import type { CreditsConfig } from "../config.ts";
import {
  asNumber,
  deriveCreditsPerMtok,
  numeric6,
  round6,
  type PricingRow,
} from "./pricing.ts";

export interface CreditSettingsView {
  cnyPerCredit: number;
  textMarkup: number;
  dailyFreeCredits: number;
  usdPerCny: number;
  litellmSyncStatus: string;
  litellmSyncedAt: Date | null;
  litellmSyncDetail: string | null;
}

export interface CreditPricingView extends PricingRow {
  updatedAt: Date | null;
  updatedBy: string | null;
}

export interface CreditWalletSummary {
  balanceCredits: number;
  freeRemaining: number;
  freeDay: string | null;
  arrearsCredits: number;
  availableCredits: number;
  dailyFreeCredits: number;
  todayConsumedCredits: number;
  todayFreeUsedCredits: number;
  todayCostCny: number;
  /** 本月（Asia/Shanghai 自然月）已消耗的用户价合计。 */
  monthConsumedCredits: number;
  resetAt: string;
}

/**
 * 用户可见的计费口径：只给售价与免费额度，**不含上游成本**。
 * 工作台「计费规则」与工具定价标注都读这一个结构。
 */
export interface UserPricingView {
  cnyPerCredit: number;
  dailyFreeCredits: number;
  imageModels: Array<{ model: string; creditsPerImage: number }>;
  textModels: Array<{
    model: string;
    inputCreditsPerMtok: number;
    outputCreditsPerMtok: number;
  }>;
}

export interface LedgerEntryView {
  id: string;
  kind: string;
  source: string;
  amountCredits: number;
  priceCredits: number;
  freeCredits: number;
  paidCredits: number;
  uncoveredCredits: number;
  model: string | null;
  inputTokens: number | null;
  outputTokens: number | null;
  imageCount: number | null;
  day: string;
  createdAt: Date;
  /** 管理员视图才有成本；用户 API 永远不返回。 */
  costCny?: number;
  refId?: string | null;
}

export interface ChargeInput {
  userId: string;
  kind: "consume";
  source: "text_token" | "image_count" | "reconcile" | "radar_detail";
  priceCredits: number;
  costCny: number;
  model?: string | null;
  inputTokens?: number | null;
  outputTokens?: number | null;
  imageCount?: number | null;
  refId?: string | null;
  day?: string;
  idempotencyKey: string;
  detail?: Record<string, unknown>;
  radarReservationId?: string;
}

export interface ChargeOutcome {
  applied: boolean;
  duplicate: boolean;
  reason?: string;
  priceCredits: number;
  freeUsed: number;
  paidUsed: number;
  uncovered: number;
}

export interface AdminCreditWalletView {
  userId: string;
  username: string | null;
  displayName: string | null;
  tenantId: string;
  balanceCredits: number;
  freeRemaining: number;
  arrearsCredits: number;
  availableCredits: number;
  todayConsumedCredits: number;
  todayCostCny: number;
  updatedAt: Date | null;
}

export interface CreditTotals {
  todayPriceCredits: number;
  todayCostCny: number;
  todayUncoveredCredits: number;
  totalPriceCredits: number;
  totalCostCny: number;
  totalUncoveredCredits: number;
  consumeEventsToday: number;
  consumeEventsTotal: number;
}

export interface RedemptionView {
  id: string;
  codeHint: string;
  /** 明文完整码；007 迁移前的历史行没有，为 null（界面显示尾号+标注）。 */
  codePlain: string | null;
  credits: number;
  note: string | null;
  state: "active" | "redeemed" | "revoked" | "expired";
  redeemedByUsername: string | null;
  redeemedAt: Date | null;
  expiresAt: Date | null;
  createdAt: Date;
}

export interface CreatedRedemptionCode {
  code: string;
  credits: number;
}

export interface CreatedRedemptionBatch {
  id: string;
  credits: number;
  count: number;
  codes: string[];
  expiresAt: Date | null;
}

export interface PricingUpdateInput {
  confirmDualWrite: boolean;
  syncLitellm: boolean;
  settings: {
    cnyPerCredit: number;
    textMarkup: number;
    dailyFreeCredits: number;
  };
  textModels: Array<{
    model: string;
    costInputCnyPerMtok: number;
    costOutputCnyPerMtok: number;
  }>;
  imageModels: Array<{
    model: string;
    costImageCny: number;
    imageCredits: number;
  }>;
}

export interface PricingSyncResult {
  status: "not_configured" | "written" | "failed";
  detail: string;
  changedModels: string[];
}

/** 由 litellm-config.ts 实现；测试可注入假实现。 */
export interface PricingSync {
  sync(input: {
    settings: CreditSettingsView;
    rows: CreditPricingView[];
  }): Promise<PricingSyncResult>;
  restart(): Promise<{ ok: boolean; detail: string }>;
  configured(): boolean;
}

export interface ReconcileMismatch {
  userId: string;
  balanceCredits: number;
  ledgerSum: number;
  freeRemaining: number;
  freeExpected: number;
}

interface CreditServiceDeps {
  pool: Pool;
  config: CreditsConfig;
  logger?: (line: string) => void;
  pricingSync?: PricingSync | null;
  now?: () => Date;
}

const REDEEM_ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";

function newRedemptionCode(): string {
  const bytes = randomBytes(16);
  const chars: string[] = [];
  for (const byte of bytes) chars.push(REDEEM_ALPHABET[byte % REDEEM_ALPHABET.length]!);
  const joined = chars.join("");
  return `YXP-${joined.slice(0, 4)}-${joined.slice(4, 8)}-${joined.slice(8, 12)}-${joined.slice(12, 16)}`;
}

export function normalizeRedemptionCode(raw: string): string {
  return raw.trim().toUpperCase().replace(/[\s_]/g, "-").replace(/-+/g, "-");
}

export function sha256Hex(text: string): string {
  return createHash("sha256").update(text, "utf8").digest("hex");
}

function money(value: unknown): number {
  return round6(asNumber(value));
}

function ledgerView(row: Record<string, unknown>, includeCost: boolean): LedgerEntryView {
  const view: LedgerEntryView = {
    id: String(row.id),
    kind: String(row.kind),
    source: String(row.source),
    amountCredits: money(row.amount_credits),
    priceCredits: money(row.price_credits),
    freeCredits: money(row.free_credits),
    paidCredits: money(row.paid_credits),
    uncoveredCredits: money(row.uncovered_credits),
    model: (row.model as string | null) ?? null,
    inputTokens: row.input_tokens === null ? null : Number(row.input_tokens),
    outputTokens: row.output_tokens === null ? null : Number(row.output_tokens),
    imageCount: row.image_count === null ? null : Number(row.image_count),
    day: String(row.day),
    createdAt: row.created_at as Date,
  };
  if (includeCost) {
    view.costCny = money(row.cost_cny);
    view.refId = (row.ref_id as string | null) ?? null;
  }
  return view;
}

const radarHoldPrefix = (key: string) => `radar:${createHash("sha256").update(key).digest("hex")}:`;

export class CreditsService {
  readonly #pool: Pool;
  readonly #config: CreditsConfig;
  readonly #logger: (line: string) => void;
  readonly #pricingSync: PricingSync | null;
  readonly #now: () => Date;

  constructor(deps: CreditServiceDeps) {
    this.#pool = deps.pool;
    this.#config = deps.config;
    this.#logger = deps.logger ?? ((line) => console.log(line));
    this.#pricingSync = deps.pricingSync ?? null;
    this.#now = deps.now ?? (() => new Date());
  }

  get enabled(): boolean {
    return this.#config.enabled;
  }

  get config(): CreditsConfig {
    return this.#config;
  }

  day(): string {
    return shanghaiDayKey(this.#now());
  }

  resetAt(): string {
    return shanghaiResetAt(this.#now());
  }

  // ── 参数 ──────────────────────────────────────────────────────────

  async settings(): Promise<CreditSettingsView> {
    const { rows } = await this.#pool.query(`SELECT * FROM credit_settings WHERE id = true`);
    return this.#mapSettings(rows[0]);
  }

  #mapSettings(row: Record<string, unknown> | undefined): CreditSettingsView {
    return {
      cnyPerCredit: money(row?.cny_per_credit ?? this.#config.cnyPerCredit),
      textMarkup: money(row?.text_markup ?? this.#config.textMarkup),
      dailyFreeCredits: money(row?.daily_free_credits ?? this.#config.dailyFreeCredits),
      usdPerCny: money(row?.usd_per_cny ?? this.#config.usdPerCny),
      litellmSyncStatus: String(row?.litellm_sync_status ?? "not_configured"),
      litellmSyncedAt: (row?.litellm_synced_at as Date | null) ?? null,
      litellmSyncDetail: (row?.litellm_sync_detail as string | null) ?? null,
    };
  }

  async pricingRows(): Promise<CreditPricingView[]> {
    const { rows } = await this.#pool.query(
      `SELECT * FROM credit_pricing ORDER BY kind ASC, model ASC`,
    );
    return rows.map((row) => ({
      model: String(row.model),
      kind: row.kind === "image" ? "image" : "text",
      costInputCnyPerMtok: row.cost_input_cny_per_mtok === null ? null : money(row.cost_input_cny_per_mtok),
      costOutputCnyPerMtok: row.cost_output_cny_per_mtok === null ? null : money(row.cost_output_cny_per_mtok),
      costImageCny: row.cost_image_cny === null ? null : money(row.cost_image_cny),
      inputCreditsPerMtok: row.input_credits_per_mtok === null ? null : money(row.input_credits_per_mtok),
      outputCreditsPerMtok: row.output_credits_per_mtok === null ? null : money(row.output_credits_per_mtok),
      imageCredits: row.image_credits === null ? null : money(row.image_credits),
      creditsOverridden: Boolean(row.credits_overridden),
      updatedAt: (row.updated_at as Date | null) ?? null,
      updatedBy: (row.updated_by as string | null) ?? null,
    }));
  }

  /** 记账管线用：model → 定价行（含 provider 前缀回退由调用方 normalize）。 */
  async pricingMap(): Promise<Map<string, PricingRow>> {
    return new Map((await this.pricingRows()).map((row) => [row.model, row]));
  }

  // ── 钱包与每日免费额度 ───────────────────────────────────────────

  async #ensureWalletTx(client: PoolClient, userId: string, tenantId?: string | null): Promise<string> {
    let tenant = tenantId ?? null;
    if (!tenant) {
      const { rows } = await client.query<{ tenant_id: string }>(
        `SELECT tenant_id FROM users WHERE id = $1`,
        [userId],
      );
      tenant = rows[0]?.tenant_id ?? null;
    }
    if (!tenant) throw new AppErrorClass("not_found");
    await client.query(
      `INSERT INTO credit_wallets (user_id, tenant_id) VALUES ($1, $2)
       ON CONFLICT (user_id) DO NOTHING`,
      [userId, tenant],
    );
    return tenant;
  }

  /**
   * 每人每天发放一次免费额度，并把钱包的免费余额「补满」到当日额度。
   * 幂等：credit_daily_grants 主键 (user_id, day) + 账本幂等键双重保险。
   */
  async #grantDailyTx(
    client: PoolClient,
    userId: string,
    tenantId: string | null,
    day: string,
    credits: number,
    expiresAt: Date,
  ): Promise<boolean> {
    const tenant = await this.#ensureWalletTx(client, userId, tenantId);
    const inserted = await client.query(
      `INSERT INTO credit_daily_grants (user_id, day, credits)
       VALUES ($1, $2, $3) ON CONFLICT (user_id, day) DO NOTHING
       RETURNING user_id`,
      [userId, day, numeric6(credits)],
    );
    if (inserted.rowCount === 0) return false;

    await client.query(
      `UPDATE credit_wallets
          SET free_remaining = $2, free_day = $3, updated_at = now()
        WHERE user_id = $1`,
      [userId, numeric6(credits), day],
    );
    const ledger = await client.query<{ id: string }>(
      `INSERT INTO credit_ledger
         (user_id, tenant_id, kind, source, amount_credits, price_credits, cost_cny,
          free_credits, day, expires_at, idempotency_key, detail)
       VALUES ($1, $2, 'grant_free', 'daily', 0, 0, 0, $3, $4, $5, $6, $7::jsonb)
       ON CONFLICT (idempotency_key) DO NOTHING
       RETURNING id`,
      [
        userId,
        tenant,
        numeric6(credits),
        day,
        expiresAt,
        `daily:${day}:${userId}`,
        JSON.stringify({ dailyFreeCredits: credits }),
      ],
    );
    if (ledger.rows[0]) {
      await client.query(
        `UPDATE credit_daily_grants SET ledger_id = $3 WHERE user_id = $1 AND day = $2`,
        [userId, day, ledger.rows[0].id],
      );
    }
    return true;
  }

  /** 为单个用户补发当日免费额度（记账前惰性调用，保证先发后用）。 */
  async grantDaily(userId: string, tenantId?: string | null): Promise<boolean> {
    if (!this.#config.enabled) return false;
    const settings = await this.settings();
    const day = this.day();
    const expiresAt = new Date(shanghaiResetAt(this.#now()));
    return withTransaction(this.#pool, (client) =>
      this.#grantDailyTx(client, userId, tenantId ?? null, day, settings.dailyFreeCredits, expiresAt),
    );
  }

  /** 为全部活跃用户补发当日免费额度；返回本次新发放人数。 */
  async grantDailyAll(): Promise<number> {
    if (!this.#config.enabled) return 0;
    const settings = await this.settings();
    const day = this.day();
    const expiresAt = new Date(shanghaiResetAt(this.#now()));
    const { rows } = await this.#pool.query<{ id: string; tenant_id: string }>(
      `SELECT id, tenant_id FROM users WHERE status = 'active' ORDER BY created_at ASC`,
    );
    let granted = 0;
    for (const user of rows) {
      try {
        const inserted = await withTransaction(this.#pool, (client) =>
          this.#grantDailyTx(client, user.id, user.tenant_id, day, settings.dailyFreeCredits, expiresAt),
        );
        if (inserted) granted += 1;
      } catch (error) {
        this.#logger(
          `[credits] daily grant failed user=${user.id.slice(0, 8)}… kind=${error instanceof Error ? error.name : "unknown"}`,
        );
      }
    }
    return granted;
  }

  // ── 消费记账 ─────────────────────────────────────────────────────

  /** 雷达在访问付费详情前占用本次解锁的积分。跨进程同一笔只让一个请求执行。 */
  async reserveRadarDetail(userId: string, key: string, price: number) {
    const day = this.day();
    const settings = await this.settings();
    const prefix = radarHoldPrefix(key);
    return withTransaction(this.#pool, async client => {
      const tenant = await this.#ensureWalletTx(client, userId);
      // 与 charge 使用同一把钱包行锁。网络请求不在本事务内执行。
      const wallet = await client.query(`SELECT balance_credits,free_remaining,free_day,reserved_credits
        FROM credit_wallets WHERE user_id=$1 FOR UPDATE`, [userId]);
      const paid = await client.query(`SELECT 1 FROM credit_ledger WHERE idempotency_key=$1 AND user_id=$2 AND source='radar_detail'`, [key,userId]);
      if (paid.rowCount) return { kind: "paid" } as const;
      const current = await client.query<{ id: string }>(`SELECT id FROM credit_reservations
        WHERE user_id=$1 AND status='active' AND starts_with(idempotency_key,$2) LIMIT 1`, [userId,prefix]);
      if (current.rows[0]) return { kind: "wait", id: current.rows[0].id } as const;
      const row = wallet.rows[0];
      const free = row.free_day === day ? money(row.free_remaining) : settings.dailyFreeCredits;
      const available = round6(money(row.balance_credits) + free - money(row.reserved_credits));
      if (available < price) throw new AppErrorClass("insufficient_credits", {
        message: `解锁原文需要 ${price} 积分，你当前可用 ${Math.max(0, Math.floor(available))} 积分。请等待其他任务完成或充值后再试。`,
      });
      if (row.free_day !== day) await this.#grantDailyTx(client, userId, tenant, day, free, new Date(this.resetAt()));
      // 每次尝试独立保留记录，失败后可重试；进程中断由已有的预算过期任务归还。
      const id = `res_${randomBytes(16).toString("hex")}`;
      await client.query(`UPDATE credit_wallets SET reserved_credits=reserved_credits+$2 WHERE user_id=$1`, [userId,price]);
      await client.query(`INSERT INTO credit_reservations(id,user_id,tenant_id,amount_credits,status,expires_at,idempotency_key)
        VALUES ($1,$2,$3,$4,'active',clock_timestamp()+interval '2 minutes',$5)`, [id,userId,tenant,price,prefix + id]);
      return { kind: "reserved", id } as const;
    });
  }

  /**
   * 记一笔消费。价格与成本由调用方按定价表算好传入；本方法只负责
   * 「幂等去重 + 免费优先 + 余额不为负 + 流水不可变」。
   * onPaid 在同一事务内写入权益，失败一起回滚。重放也会调用，必须幂等。
   */
  async charge(input: ChargeInput, onPaid?: (client: PoolClient) => Promise<void>): Promise<ChargeOutcome> {
    const price = round6(Math.max(0, input.priceCredits));
    const cost = round6(Math.max(0, input.costCny));
    if (price <= 0 && cost <= 0) {
      return { applied: false, duplicate: false, reason: "zero", priceCredits: 0, freeUsed: 0, paidUsed: 0, uncovered: 0 };
    }
    const day = input.day ?? this.day();
    const settings = await this.settings();

    return withTransaction(this.#pool, async (client) => {
      const { rows: users } = await client.query<{ tenant_id: string }>(
        `SELECT tenant_id FROM users WHERE id = $1`,
        [input.userId],
      );
      const tenantId = users[0]?.tenant_id ?? null;
      if (!tenantId) {
        return { applied: false, duplicate: false, reason: "user_missing", priceCredits: price, freeUsed: 0, paidUsed: 0, uncovered: 0 };
      }

      // 幂等：先看这笔事件是否已经记过（同用户同事件只会有一行）。
      const existing = await client.query(
        `SELECT 1 FROM credit_ledger WHERE idempotency_key = $1`,
        [input.idempotencyKey],
      );
      if ((existing.rowCount ?? 0) > 0) {
        await onPaid?.(client);
        return { applied: false, duplicate: true, priceCredits: price, freeUsed: 0, paidUsed: 0, uncovered: 0 };
      }

      // 与预算回收器保持先锁预留、再锁钱包的顺序。预留、单笔流水和解锁权益一起提交或回滚。
      if (input.source === "radar_detail" && input.radarReservationId) {
        const settled = await client.query(`UPDATE credit_reservations SET status='settled', actual_credits=$3, finished_at=now()
          WHERE id=$1 AND user_id=$2 AND amount_credits=$3 AND idempotency_key=$4 AND status='active' AND expires_at>clock_timestamp()`,
          [input.radarReservationId,input.userId,price,radarHoldPrefix(input.idempotencyKey) + input.radarReservationId]);
        if (!settled.rowCount) throw new AppErrorClass("reservation_not_found");
        const released = await client.query(`UPDATE credit_wallets SET reserved_credits=reserved_credits-$2
          WHERE user_id=$1 AND reserved_credits>=$2`, [input.userId,price]);
        if (!released.rowCount) throw new AppErrorClass("reservation_not_found");
      }
      await this.#ensureWalletTx(client, input.userId, tenantId);
      // 先锁钱包，再计算免费/付费拆分；并发消费在同一用户上串行化。
      const { rows: walletRows } = await client.query<{
        balance_credits: string;
        free_remaining: string;
        free_day: string | null;
      }>(
        `SELECT balance_credits, free_remaining, free_day
           FROM credit_wallets WHERE user_id = $1 FOR UPDATE`,
        [input.userId],
      );
      let wallet = walletRows[0]!;

      // 并发同键：首个事务持锁期间，另一个可能在预检时还没看到流水行。
      // 拿到钱包锁后必须再查一次——否则后面会撞 idempotency_key 唯一约束，
      // 调用方拿到的是异常而不是「重复」结果。
      const replayed = await client.query(
        `SELECT 1 FROM credit_ledger WHERE idempotency_key = $1`,
        [input.idempotencyKey],
      );
      if ((replayed.rowCount ?? 0) > 0) {
        await onPaid?.(client);
        return { applied: false, duplicate: true, priceCredits: price, freeUsed: 0, paidUsed: 0, uncovered: 0 };
      }

      // 惰性补发当日额度：记账可能先于定时任务发生。
      if (wallet.free_day !== day) {
        const expiresAt = new Date(shanghaiResetAt(this.#now()));
        await this.#grantDailyTx(client, input.userId, tenantId, day, settings.dailyFreeCredits, expiresAt);
        const refreshed = await client.query<{
          balance_credits: string;
          free_remaining: string;
          free_day: string | null;
        }>(
          `SELECT balance_credits, free_remaining, free_day
             FROM credit_wallets WHERE user_id = $1 FOR UPDATE`,
          [input.userId],
        );
        wallet = refreshed.rows[0]!;
      }

      const balance = money(wallet.balance_credits);
      const freeRemaining = money(wallet.free_remaining);
      const freeUsed = round6(Math.min(freeRemaining, price));
      const remaining = round6(price - freeUsed);
      const paidUsed = round6(Math.min(balance, remaining));
      const uncovered = round6(remaining - paidUsed);
      // 雷达按次解锁必须足额。预检后并发消费仍可能先拿到钱包锁。
      if (input.source === "radar_detail" && uncovered > 0) {
        throw new AppErrorClass("insufficient_credits", { message: "可用积分不足，未解锁原文。" });
      }
      const newBalance = round6(balance - paidUsed);
      const newFree = round6(freeRemaining - freeUsed);
      if (newBalance < 0 || newFree < 0) {
        throw new AppErrorClass("internal_error", { message: "积分账本状态异常，已阻止扣费。" });
      }

      await client.query(
        `UPDATE credit_wallets
            SET balance_credits = $2,
                free_remaining = $3,
                free_day = $4,
                arrears_credits = arrears_credits + $5,
                updated_at = now()
          WHERE user_id = $1`,
        [input.userId, numeric6(newBalance), numeric6(newFree), day, numeric6(uncovered)],
      );

      await client.query(
        `INSERT INTO credit_ledger
           (user_id, tenant_id, kind, source, amount_credits, price_credits, cost_cny,
            free_credits, paid_credits, uncovered_credits, model,
            input_tokens, output_tokens, image_count, ref_id, detail, day, idempotency_key)
         VALUES ($1, $2, 'consume', $3, $4, $5, $6, $7, $8, $9, $10,
                 $11, $12, $13, $14, $15::jsonb, $16, $17)`,
        [
          input.userId,
          tenantId,
          input.source,
          numeric6(-paidUsed),
          numeric6(price),
          numeric6(cost),
          numeric6(freeUsed),
          numeric6(paidUsed),
          numeric6(uncovered),
          input.model ?? null,
          input.inputTokens ?? null,
          input.outputTokens ?? null,
          input.imageCount ?? null,
          input.refId ?? null,
          JSON.stringify(input.detail ?? {}),
          day,
          input.idempotencyKey,
        ],
      );

      await onPaid?.(client);
      return { applied: true, duplicate: false, priceCredits: price, freeUsed, paidUsed, uncovered };
    });
  }

  // ── 用户侧只读视图 ───────────────────────────────────────────────

  async summary(userId: string): Promise<CreditWalletSummary> {
    const day = this.day();
    const monthStart = `${day.slice(0, 7)}-01`;
    const settings = await this.settings();
    const { rows } = await this.#pool.query(
      `SELECT w.balance_credits, w.free_remaining, w.free_day, w.arrears_credits,
              coalesce((SELECT sum(l.price_credits) FROM credit_ledger l
                         WHERE l.user_id = w.user_id AND l.day = $2 AND l.kind = 'consume'), 0) AS today_price,
              coalesce((SELECT sum(l.free_credits) FROM credit_ledger l
                         WHERE l.user_id = w.user_id AND l.day = $2 AND l.kind = 'consume'), 0) AS today_free,
              coalesce((SELECT sum(l.cost_cny) FROM credit_ledger l
                         WHERE l.user_id = w.user_id AND l.day = $2 AND l.kind = 'consume'), 0) AS today_cost,
              coalesce((SELECT sum(l.price_credits) FROM credit_ledger l
                         WHERE l.user_id = w.user_id AND l.day >= $3 AND l.kind = 'consume'), 0) AS month_price
         FROM credit_wallets w WHERE w.user_id = $1`,
      [userId, day, monthStart],
    );
    const row = rows[0];
    const balance = money(row?.balance_credits ?? 0);
    const freeRemaining = row && row.free_day === day ? money(row.free_remaining) : settings.dailyFreeCredits;
    const arrears = money(row?.arrears_credits ?? 0);
    return {
      balanceCredits: balance,
      freeRemaining,
      freeDay: day,
      arrearsCredits: arrears,
      availableCredits: round6(balance + freeRemaining),
      dailyFreeCredits: settings.dailyFreeCredits,
      todayConsumedCredits: money(row?.today_price ?? 0),
      todayFreeUsedCredits: money(row?.today_free ?? 0),
      todayCostCny: money(row?.today_cost ?? 0),
      monthConsumedCredits: money(row?.month_price ?? 0),
      resetAt: this.resetAt(),
    };
  }

  /** 用户可见定价：售价与免费额度；上游成本永远不进入这个视图。 */
  async userPricing(): Promise<UserPricingView> {
    const settings = await this.settings();
    const rows = await this.pricingRows();
    return {
      cnyPerCredit: settings.cnyPerCredit,
      dailyFreeCredits: settings.dailyFreeCredits,
      imageModels: rows
        .filter((row) => row.kind === "image")
        .map((row) => ({ model: row.model, creditsPerImage: row.imageCredits ?? 0 })),
      textModels: rows
        .filter((row) => row.kind === "text")
        .map((row) => ({
          model: row.model,
          inputCreditsPerMtok: row.inputCreditsPerMtok ?? 0,
          outputCreditsPerMtok: row.outputCreditsPerMtok ?? 0,
        })),
    };
  }

  async ledger(userId: string, limit = 50): Promise<LedgerEntryView[]> {
    const { rows } = await this.#pool.query(
      `SELECT * FROM credit_ledger WHERE user_id = $1 ORDER BY id DESC LIMIT $2`,
      [userId, Math.max(1, Math.min(200, limit))],
    );
    return rows.map((row) => ledgerView(row, false));
  }

  // ── 兑换码 ───────────────────────────────────────────────────────

  async createRedemptionCodes(
    actor: SessionUser,
    input: { credits: number; count: number; note?: string | null; expiresDays?: number | null },
    ip: string,
  ): Promise<CreatedRedemptionBatch> {
    this.#assertAdmin(actor);
    const credits = round6(input.credits);
    const count = Math.trunc(input.count);
    if (!(credits > 0) || !Number.isFinite(credits)) {
      throw new AppErrorClass("invalid_request", { message: "兑换积分数必须大于 0。" });
    }
    if (!Number.isInteger(count) || count < 1 || count > 50) {
      throw new AppErrorClass("invalid_request", { message: "一次最多生成 50 个兑换码。" });
    }
    const expiresAt = input.expiresDays
      ? new Date(Date.now() + input.expiresDays * 24 * 3600_000)
      : null;
    const batchId = `red_${randomBytes(8).toString("hex")}`;
    const note = typeof input.note === "string" ? input.note.trim().slice(0, 120) : null;
    const codes = Array.from({ length: count }, () => newRedemptionCode());

    await withTransaction(this.#pool, async (client) => {
      for (const code of codes) {
        const hint = code.slice(-4);
        // 每码独立行 id（修复：历史上整批共用 batchId，count>=2 必主键冲突回滚）。
        const rowId = `red_${randomBytes(8).toString("hex")}`;
        await client.query(
          `INSERT INTO credit_redemptions
             (id, code_hash, code_hint, credits, note, created_by, expires_at, code_plain)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
          [rowId, sha256Hex(code), hint, numeric6(credits), note, actor.userId, expiresAt, code],
        );
      }
      // 审计只记批次、张数与面额。明文自 007 起入库（用户决策：运营需要事后查看完整码）。
      await writeAudit(client, {
        actorUserId: actor.userId,
        actorIp: ip,
        action: "credits.redemption_created",
        targetType: "credit_redemption_batch",
        targetId: batchId,
        metadata: { count, credits, expiresAt: expiresAt?.toISOString() ?? null },
      });
    });

    return { id: batchId, credits, count, codes, expiresAt };
  }

  async listRedemptions(limit = 200): Promise<RedemptionView[]> {
    const { rows } = await this.#pool.query(
      `SELECT r.*, u.username AS redeemed_by_username
         FROM credit_redemptions r
         LEFT JOIN users u ON u.id = r.redeemed_by_user_id
        ORDER BY r.created_at DESC LIMIT $1`,
      [Math.max(1, Math.min(500, limit))],
    );
    const now = Date.now();
    return rows.map((row) => {
      let state: RedemptionView["state"] = "active";
      if (row.redeemed_at) state = "redeemed";
      else if (row.revoked_at) state = "revoked";
      else if (row.expires_at && new Date(row.expires_at).getTime() <= now) state = "expired";
      return {
        id: String(row.id),
        codeHint: String(row.code_hint),
        codePlain: (row.code_plain as string | null) ?? null,
        credits: money(row.credits),
        note: (row.note as string | null) ?? null,
        state,
        redeemedByUsername: (row.redeemed_by_username as string | null) ?? null,
        redeemedAt: (row.redeemed_at as Date | null) ?? null,
        expiresAt: (row.expires_at as Date | null) ?? null,
        createdAt: row.created_at as Date,
      };
    });
  }

  async revokeRedemption(actor: SessionUser, id: string, ip: string): Promise<"revoked" | "already" | "missing"> {
    this.#assertAdmin(actor);
    return withTransaction(this.#pool, async (client) => {
      const { rows } = await client.query(
        `SELECT revoked_at, redeemed_at FROM credit_redemptions WHERE id = $1`,
        [id],
      );
      const row = rows[0];
      if (!row) return "missing";
      if (row.redeemed_at) {
        throw new AppErrorClass("invalid_request", { message: "已兑换的码不能撤销。" });
      }
      if (row.revoked_at) return "already";
      await client.query(`UPDATE credit_redemptions SET revoked_at = now() WHERE id = $1`, [id]);
      await writeAudit(client, {
        actorUserId: actor.userId,
        actorIp: ip,
        action: "credits.redemption_revoked",
        targetType: "credit_redemption_batch",
        targetId: id,
        metadata: {},
      });
      return "revoked";
    });
  }

  /**
   * 用户兑换。CAS：只有「未兑换 + 未撤销 + 未过期」的行能被抢先核销，
   * 并发/重放只有一个请求能拿到 credits。
   */
  async redeem(user: SessionUser, rawCode: string, ip: string): Promise<{ credits: number; summary: CreditWalletSummary }> {
    if (!this.#config.enabled) {
      throw new AppErrorClass("service_unavailable", { message: "积分功能暂未开放。" });
    }
    const code = normalizeRedemptionCode(rawCode);
    if (code.length < 8) throw new AppErrorClass("invalid_request", { message: "兑换码格式不正确。" });
    const hash = sha256Hex(code);

    const credits = await withTransaction(this.#pool, async (client) => {
      const claimed = await client.query<{ id: string; credits: string }>(
        `UPDATE credit_redemptions
            SET redeemed_by_user_id = $1, redeemed_at = now()
          WHERE code_hash = $2
            AND redeemed_at IS NULL
            AND revoked_at IS NULL
            AND (expires_at IS NULL OR expires_at > now())
          RETURNING id, credits`,
        [user.userId, hash],
      );
      const row = claimed.rows[0];
      if (!row) {
        throw new AppErrorClass("invalid_request", { message: "兑换码无效、已使用或已过期。" });
      }
      const amount = money(row.credits);
      const tenant = await this.#ensureWalletTx(client, user.userId, user.tenantId);
      await client.query(
        `UPDATE credit_wallets
            SET balance_credits = balance_credits + $2, updated_at = now()
          WHERE user_id = $1`,
        [user.userId, numeric6(amount)],
      );
      await client.query(
        `INSERT INTO credit_ledger
           (user_id, tenant_id, kind, source, amount_credits, price_credits, cost_cny,
            paid_credits, ref_id, day, idempotency_key, detail)
         VALUES ($1, $2, 'grant_paid', 'redemption', $3, $3, 0, $3, $4, $5, $6, $7::jsonb)`,
        [
          user.userId,
          tenant,
          numeric6(amount),
          row.id,
          this.day(),
          `redeem:${row.id}`,
          JSON.stringify({ redemptionId: row.id }),
        ],
      );
      await writeAudit(client, {
        actorUserId: user.userId,
        actorIp: ip,
        action: "credits.redeemed",
        targetType: "credit_redemption_batch",
        targetId: row.id,
        metadata: { credits: amount },
      });
      return amount;
    });

    return { credits, summary: await this.summary(user.userId) };
  }

  // ── 管理员调整 ───────────────────────────────────────────────────

  async adjust(
    actor: SessionUser,
    input: { userId: string; deltaCredits: number; reason: string },
    ip: string,
  ): Promise<CreditWalletSummary> {
    this.#assertAdmin(actor);
    const delta = round6(input.deltaCredits);
    if (delta === 0 || !Number.isFinite(delta)) {
      throw new AppErrorClass("invalid_request", { message: "调整积分不能为 0。" });
    }
    const reason = input.reason.trim().slice(0, 200);
    if (reason.length < 2) {
      throw new AppErrorClass("invalid_request", { message: "请填写调整原因（至少 2 个字）。" });
    }

    await withTransaction(this.#pool, async (client) => {
      const { rows } = await client.query<{ tenant_id: string }>(
        `SELECT tenant_id FROM users WHERE id = $1`,
        [input.userId],
      );
      const tenant = rows[0]?.tenant_id;
      if (!tenant) throw new AppErrorClass("not_found");
      await this.#ensureWalletTx(client, input.userId, tenant);
      const locked = await client.query<{ balance_credits: string }>(
        `SELECT balance_credits FROM credit_wallets WHERE user_id = $1 FOR UPDATE`,
        [input.userId],
      );
      const balance = money(locked.rows[0]!.balance_credits);
      const next = round6(balance + delta);
      if (next < 0) {
        throw new AppErrorClass("invalid_request", {
          message: `调整后余额会变成负数（当前 ${balance} 积分），已拒绝。`,
        });
      }
      await client.query(
        `UPDATE credit_wallets SET balance_credits = $2, updated_at = now() WHERE user_id = $1`,
        [input.userId, numeric6(next)],
      );
      await client.query(
        `INSERT INTO credit_ledger
           (user_id, tenant_id, kind, source, amount_credits, price_credits, cost_cny,
            paid_credits, day, idempotency_key, detail)
         VALUES ($1, $2, 'adjust', 'admin', $3, $4, 0, $4, $5, $6, $7::jsonb)`,
        [
          input.userId,
          tenant,
          numeric6(delta),
          numeric6(Math.abs(delta)),
          this.day(),
          `adjust:${randomBytes(12).toString("hex")}`,
          JSON.stringify({ reason, actorUserId: actor.userId }),
        ],
      );
      await writeAudit(client, {
        actorUserId: actor.userId,
        actorIp: ip,
        action: "credits.adjusted",
        targetType: "user",
        targetId: input.userId,
        metadata: { deltaCredits: delta, reason },
      });
    });

    return this.summary(input.userId);
  }

  // ── 管理台总览 ───────────────────────────────────────────────────

  async adminOverview(limit = 200): Promise<{
    settings: CreditSettingsView;
    totals: CreditTotals;
    wallets: AdminCreditWalletView[];
    recentLedger: LedgerEntryView[];
    redemptions: RedemptionView[];
    mismatches: ReconcileMismatch[];
  }> {
    const day = this.day();
    const settings = await this.settings();
    const totalsQuery = this.#pool.query(
      `SELECT
         coalesce(sum(price_credits) FILTER (WHERE kind = 'consume' AND day = $1), 0) AS today_price,
         coalesce(sum(cost_cny) FILTER (WHERE kind = 'consume' AND day = $1), 0) AS today_cost,
         coalesce(sum(uncovered_credits) FILTER (WHERE kind = 'consume' AND day = $1), 0) AS today_uncovered,
         count(*) FILTER (WHERE kind = 'consume' AND day = $1) AS today_events,
         coalesce(sum(price_credits) FILTER (WHERE kind = 'consume'), 0) AS total_price,
         coalesce(sum(cost_cny) FILTER (WHERE kind = 'consume'), 0) AS total_cost,
         coalesce(sum(uncovered_credits) FILTER (WHERE kind = 'consume'), 0) AS total_uncovered,
         count(*) FILTER (WHERE kind = 'consume') AS total_events
       FROM credit_ledger`,
      [day],
    );
    const walletsQuery = this.#pool.query(
      `SELECT w.*, u.username, u.display_name,
              coalesce((SELECT sum(l.price_credits) FROM credit_ledger l
                         WHERE l.user_id = w.user_id AND l.day = $1 AND l.kind = 'consume'), 0) AS today_price,
              coalesce((SELECT sum(l.cost_cny) FROM credit_ledger l
                         WHERE l.user_id = w.user_id AND l.day = $1 AND l.kind = 'consume'), 0) AS today_cost
         FROM credit_wallets w
         LEFT JOIN users u ON u.id = w.user_id
        ORDER BY w.arrears_credits DESC, w.balance_credits ASC, w.updated_at DESC
        LIMIT $2`,
      [day, Math.max(1, Math.min(500, limit))],
    );
    const recentQuery = this.#pool.query(
      `SELECT * FROM credit_ledger ORDER BY id DESC LIMIT 100`,
    );
    const [totalsResult, walletsResult, recentResult, redemptions, mismatches] = await Promise.all([
      totalsQuery,
      walletsQuery,
      recentQuery,
      this.listRedemptions(100),
      this.reconcile(),
    ]);
    const t = totalsResult.rows[0] ?? {};
    return {
      settings,
      totals: {
        todayPriceCredits: money(t.today_price),
        todayCostCny: money(t.today_cost),
        todayUncoveredCredits: money(t.today_uncovered),
        totalPriceCredits: money(t.total_price),
        totalCostCny: money(t.total_cost),
        totalUncoveredCredits: money(t.total_uncovered),
        consumeEventsToday: Number(t.today_events ?? 0),
        consumeEventsTotal: Number(t.total_events ?? 0),
      },
      wallets: walletsResult.rows.map((row) => ({
        userId: String(row.user_id),
        username: (row.username as string | null) ?? null,
        displayName: (row.display_name as string | null) ?? null,
        tenantId: String(row.tenant_id),
        balanceCredits: money(row.balance_credits),
        freeRemaining: row.free_day === day ? money(row.free_remaining) : settings.dailyFreeCredits,
        arrearsCredits: money(row.arrears_credits),
        availableCredits: round6(money(row.balance_credits) + (row.free_day === day ? money(row.free_remaining) : settings.dailyFreeCredits)),
        todayConsumedCredits: money(row.today_price),
        todayCostCny: money(row.today_cost),
        updatedAt: (row.updated_at as Date | null) ?? null,
      })),
      recentLedger: recentResult.rows.map((row) => ledgerView(row, true)),
      redemptions,
      mismatches,
    };
  }

  // ── 定价与双写 ───────────────────────────────────────────────────

  async updatePricing(actor: SessionUser, input: PricingUpdateInput, ip: string): Promise<{
    settings: CreditSettingsView;
    sync: PricingSyncResult | null;
  }> {
    this.#assertAdmin(actor);
    if (!input.confirmDualWrite) {
      throw new AppErrorClass("invalid_request", {
        message: "请先勾选「我已了解双写一致性风险」再保存定价。",
      });
    }
    const cnyPerCredit = round6(input.settings.cnyPerCredit);
    const textMarkup = round6(input.settings.textMarkup);
    const dailyFree = round6(input.settings.dailyFreeCredits);
    if (!(cnyPerCredit > 0) || !(textMarkup > 0) || dailyFree < 0) {
      throw new AppErrorClass("invalid_request", { message: "倍率/每日额度必须为正数。" });
    }

    const textRows = input.textModels.map((row) => {
      const inputCost = round6(row.costInputCnyPerMtok);
      const outputCost = round6(row.costOutputCnyPerMtok);
      if (inputCost < 0 || outputCost < 0) {
        throw new AppErrorClass("invalid_request", { message: `模型 ${row.model} 的成本价不能为负。` });
      }
      return {
        model: row.model.slice(0, 120),
        inputCost,
        outputCost,
        inputCredits: deriveCreditsPerMtok(inputCost, textMarkup, cnyPerCredit),
        outputCredits: deriveCreditsPerMtok(outputCost, textMarkup, cnyPerCredit),
      };
    });
    const imageRows = input.imageModels.map((row) => {
      const cost = round6(row.costImageCny);
      const credits = round6(row.imageCredits);
      if (cost < 0 || !(credits > 0)) {
        throw new AppErrorClass("invalid_request", { message: `生图模型 ${row.model} 的成本/售价不合法。` });
      }
      return { model: row.model.slice(0, 120), cost, credits };
    });
    if (textRows.length === 0 && imageRows.length === 0) {
      throw new AppErrorClass("invalid_request", { message: "没有可保存的定价行。" });
    }

    await withTransaction(this.#pool, async (client) => {
      await client.query(
        `UPDATE credit_settings
            SET cny_per_credit = $1, text_markup = $2, daily_free_credits = $3,
                usd_per_cny = $4, updated_at = now()
          WHERE id = true`,
        [numeric6(cnyPerCredit), numeric6(textMarkup), numeric6(dailyFree), money(this.#config.usdPerCny).toFixed(10)],
      );
      for (const row of textRows) {
        await client.query(
          `INSERT INTO credit_pricing
             (model, kind, cost_input_cny_per_mtok, cost_output_cny_per_mtok,
              input_credits_per_mtok, output_credits_per_mtok, credits_overridden, updated_at, updated_by)
           VALUES ($1, 'text', $2, $3, $4, $5, false, now(), $6)
           ON CONFLICT (model) DO UPDATE
             SET kind = 'text',
                 cost_input_cny_per_mtok = EXCLUDED.cost_input_cny_per_mtok,
                 cost_output_cny_per_mtok = EXCLUDED.cost_output_cny_per_mtok,
                 input_credits_per_mtok = EXCLUDED.input_credits_per_mtok,
                 output_credits_per_mtok = EXCLUDED.output_credits_per_mtok,
                 credits_overridden = false,
                 updated_at = now(),
                 updated_by = EXCLUDED.updated_by`,
          [row.model, numeric6(row.inputCost), numeric6(row.outputCost), numeric6(row.inputCredits), numeric6(row.outputCredits), actor.userId],
        );
      }
      for (const row of imageRows) {
        await client.query(
          `INSERT INTO credit_pricing
             (model, kind, cost_image_cny, image_credits, credits_overridden, updated_at, updated_by)
           VALUES ($1, 'image', $2, $3, false, now(), $4)
           ON CONFLICT (model) DO UPDATE
             SET kind = 'image',
                 cost_image_cny = EXCLUDED.cost_image_cny,
                 image_credits = EXCLUDED.image_credits,
                 credits_overridden = false,
                 updated_at = now(),
                 updated_by = EXCLUDED.updated_by`,
          [row.model, numeric6(row.cost), numeric6(row.credits), actor.userId],
        );
      }
    });

    const settings = await this.settings();
    const rows = await this.pricingRows();
    let sync: PricingSyncResult | null = null;
    if (input.syncLitellm && this.#pricingSync) {
      sync = await this.#pricingSync.sync({ settings, rows });
      await this.#pool.query(
        `UPDATE credit_settings
            SET litellm_sync_status = $1, litellm_synced_at = now(), litellm_sync_detail = $2
          WHERE id = true`,
        [sync.status, sync.detail.slice(0, 500)],
      );
      await this.#pool.query(
        `INSERT INTO audit_log (actor_user_id, actor_ip, action, target_type, metadata)
         VALUES ($1, $2, 'credits.pricing_updated', 'credit_pricing', $3::jsonb)`,
        [
          actor.userId,
          ip,
          JSON.stringify({
            textModels: textRows.length,
            imageModels: imageRows.length,
            syncStatus: sync.status,
            changedModels: sync.changedModels.length,
          }),
        ],
      );
    } else {
      await this.#pool.query(
        `INSERT INTO audit_log (actor_user_id, actor_ip, action, target_type, metadata)
         VALUES ($1, $2, 'credits.pricing_updated', 'credit_pricing', $3::jsonb)`,
        [
          actor.userId,
          ip,
          JSON.stringify({ textModels: textRows.length, imageModels: imageRows.length, syncStatus: "skipped" }),
        ],
      );
    }

    return { settings: await this.settings(), sync };
  }

  /** 明确确认后重启 LiteLLM 容器，使双写的成本配置生效。 */
  async applyGatewayConfig(actor: SessionUser, ip: string): Promise<{ ok: boolean; detail: string }> {
    this.#assertAdmin(actor);
    if (!this.#pricingSync?.configured()) {
      throw new AppErrorClass("service_unavailable", { message: "未配置网关容器，无法自动应用。" });
    }
    const result = await this.#pricingSync.restart();
    await this.#pool.query(
      `UPDATE credit_settings
          SET litellm_sync_status = $1, litellm_synced_at = now(), litellm_sync_detail = $2
        WHERE id = true`,
      [result.ok ? "applied" : "failed", result.detail.slice(0, 500)],
    );
    await this.#pool.query(
      `INSERT INTO audit_log (actor_user_id, actor_ip, action, target_type, metadata)
       VALUES ($1, $2, 'credits.gateway_restarted', 'litellm', $3::jsonb)`,
      [actor.userId, ip, JSON.stringify({ ok: result.ok })],
    );
    return result;
  }

  // ── 对账 ─────────────────────────────────────────────────────────

  /**
   * 对账：钱包余额必须等于流水 amount 之和；当日免费余额必须等于
   * 「当日发放 - 当日免费消耗」。不一致只报告不自动改账（流水不可变）。
   */
  async reconcile(): Promise<ReconcileMismatch[]> {
    const day = this.day();
    const settings = await this.settings();
    const { rows } = await this.#pool.query(
      `SELECT w.user_id, w.balance_credits, w.free_remaining, w.free_day,
              coalesce((SELECT sum(l.amount_credits) FROM credit_ledger l
                         WHERE l.user_id = w.user_id), 0) AS ledger_sum,
              coalesce((SELECT sum(l.free_credits) FROM credit_ledger l
                         WHERE l.user_id = w.user_id AND l.day = $1 AND l.kind = 'grant_free'), 0) AS free_granted,
              coalesce((SELECT sum(l.free_credits) FROM credit_ledger l
                         WHERE l.user_id = w.user_id AND l.day = $1 AND l.kind = 'consume'), 0) AS free_used,
              (SELECT g.credits FROM credit_daily_grants g
                WHERE g.user_id = w.user_id AND g.day = $1) AS today_grant
         FROM credit_wallets w`,
      [day],
    );
    const mismatches: ReconcileMismatch[] = [];
    for (const row of rows) {
      const balance = money(row.balance_credits);
      const ledgerSum = money(row.ledger_sum);
      const freeRemaining = money(row.free_remaining);
      const grant = row.today_grant === null ? settings.dailyFreeCredits : money(row.today_grant);
      // 免费等式只在 free_day 已是今天时校验：额度是惰性重置的，
      // 用户当天首次消费前钱包仍保留昨日余量——那是设计好的待重置状态，不是腐败。
      const freeCheckable = row.free_day === day;
      const expectedFree = freeCheckable ? round6(grant - money(row.free_used)) : freeRemaining;
      if (Math.abs(balance - ledgerSum) > 0.000001 || (freeCheckable && Math.abs(freeRemaining - expectedFree) > 0.000001)) {
        mismatches.push({
          userId: String(row.user_id),
          balanceCredits: balance,
          ledgerSum,
          freeRemaining,
          freeExpected: expectedFree,
        });
      }
    }
    if (mismatches.length > 0) {
      this.#logger(`[credits] reconcile mismatch count=${mismatches.length}`);
    }
    return mismatches;
  }

  #assertAdmin(actor: SessionUser): void {
    if (actor.role !== "admin") throw new AppErrorClass("forbidden");
  }
}
