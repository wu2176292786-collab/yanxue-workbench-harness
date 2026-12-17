/**
 * 商机雷达后台引擎：调度租约、增量抓取、公告版本、规则匹配、通知 Outbox（Study-Radar.md §05）。
 *
 * 一次执行分两段：
 *   1. 刷新共享抓取游标——同一查询指纹在 minFetchGapMinutes 内只请求数据源一次，
 *      所有页成功落库后才推进水位；失败不跳过未处理页（游标保留，下次续抓）。
 *   2. 用公告库匹配本规则——只看上次成功之后（含重叠窗口）更新过的公告，
 *      匹配与通知在同一事务写入，按「接收人 + 公告 + 版本 + 事件」幂等。
 *
 * 定时监测在 Spawner 进程内运行，与用户实例是否休眠无关；不调用任何模型。
 */

import { dailyUsage, finishCall, reserveCall, type CallTarget } from "./calls.ts";
import { AppError } from "../errors.ts";
import { createHash, randomBytes } from "node:crypto";
import type { Pool, PoolClient } from "pg";
import type { AutoEnricher } from "./auto-enrich.ts";
import { withTransaction, type Queryable } from "../db.ts";
import { ProviderError, RETRYABLE, type ProviderPage, type ProviderQuery, type TenderProvider } from "./provider.ts";
import {
  matchNotice,
  nextRunAt,
  queryFingerprint,
  shanghaiDate,
  shanghaiDayStart,
  type FilterSpec,
  type MatchReason,
  type NormalizedNotice,
  type NotificationSpec,
  type ScheduleSpec,
} from "./spec.ts";

export interface RadarConfig {
  enabled: boolean;
  providerKind: "none" | "fixture";
  tickMs: number;
  leaseMs: number;
  maxRulesPerUser: number;
  minIntervalHours: number;
  manualRunsPerDay: number;
  /** 每日数据源调用次数与预估成本分别封顶。 */
  platformDailyCallLimit: number;
  platformDailyCoinLimit: number;
  contactDailyLimit: number;
  maxPagesPerRun: number;
  overlapMinutes: number;
  initialLookbackDays: number;
  /** 同一查询指纹两次真实请求的最小间隔。 */
  minFetchGapMinutes: number;
  maxRetries: number;
}

export const DEFAULT_RADAR_CONFIG: RadarConfig = {
  enabled: true,
  providerKind: "none",
  tickMs: 30_000,
  leaseMs: 5 * 60_000,
  maxRulesPerUser: 5,
  minIntervalHours: 2,
  manualRunsPerDay: 10,
  platformDailyCallLimit: 2000,
  platformDailyCoinLimit: 1000,
  contactDailyLimit: 50,
  maxPagesPerRun: 5,
  overlapMinutes: 60,
  initialLookbackDays: 7,
  minFetchGapMinutes: 30,
  maxRetries: 2,
};

export interface RuleRow {
  rule_id: string;
  tenant_id: string;
  owner_id: string;
  name: string;
  filter_spec: FilterSpec;
  schedule_spec: ScheduleSpec;
  notification_spec: NotificationSpec;
  enabled: boolean;
  revision: number;
  next_run_at: Date | null;
  last_run_at: Date | null;
  last_success_at: Date | null;
  lease_until: Date | null;
  lease_owner: string;
  match_cursor: { provider: string; revision: number; at: string; id: string } | null;
  created_at: Date;
}

export type RunStatus = "succeeded" | "partial" | "failed" | "skipped";

export interface RunResult {
  runId: string;
  status: RunStatus;
  apiCalls: number;
  fetched: number;
  matched: number;
  newMatches: number;
  errorKind: string | null;
}

export const newId = (prefix: string) => `${prefix}_${randomBytes(9).toString("base64url")}`;
const sha256 = (value: string) => createHash("sha256").update(value).digest("hex");

export { shanghaiDayStart } from "./spec.ts";

// ── 公告版本 ──────────────────────────────────────────────────────

const SUBSTANTIVE = ["title", "buyer", "projectNo", "noticeType", "budgetCny", "deadlineAt", "deadlineDate", "summary", "regionName"] as const;

function snapshot(n: NormalizedNotice): Record<string, unknown> {
  return {
    title: n.title,
    buyer: n.buyer,
    projectNo: n.projectNo,
    noticeType: n.noticeType,
    budgetCny: n.budgetCny,
    deadlineAt: n.deadlineAt ? n.deadlineAt.toISOString() : null,
    deadlineDate: n.deadlineDate ?? (n.deadlineAt ? shanghaiDate(n.deadlineAt) : null),
    summary: n.summary,
    regionName: n.regionName,
    regionCode: n.regionCode,
    publishedAt: n.publishedAt ? n.publishedAt.toISOString() : null,
    sourceUrl: n.sourceUrl,
  };
}

export function contentHash(n: NormalizedNotice): string {
  const snap = snapshot(n);
  return sha256(JSON.stringify(SUBSTANTIVE.map((key) => snap[key] ?? null)));
}

export function changeKind(changed: string[]): "deadline_changed" | "budget_changed" | "type_changed" | "content_changed" {
  if (changed.includes("deadlineAt") || changed.includes("deadlineDate")) return "deadline_changed";
  if (changed.includes("budgetCny")) return "budget_changed";
  if (changed.includes("noticeType")) return "type_changed";
  return "content_changed";
}

/** 写入或更新公告；实质字段变化时版本 +1 并保留版本快照。 */
export async function upsertNotice(
  client: Queryable,
  providerId: string,
  n: NormalizedNotice,
  at: Date = new Date(),
): Promise<{ noticeId: string; version: number; changed: boolean }> {
  const noticeId = `${providerId}:${n.sourceNoticeId}`;
  const hash = contentHash(n);
  const snap = snapshot(n);
  const existing = await client.query<{ version: number; content_hash: string; snapshot: Record<string, unknown> | null }>(
    `SELECT n.version, n.content_hash, v.snapshot
       FROM radar_notices n
       LEFT JOIN radar_notice_versions v ON v.notice_id = n.notice_id AND v.version = n.version
      WHERE n.notice_id = $1 FOR UPDATE OF n`,
    [noticeId],
  );
  const columns = [
    noticeId, providerId, n.sourceNoticeId, n.projectNo, n.title, n.buyer, n.regionCode, n.regionName, n.noticeType,
    n.budgetCny, n.publishedAt, n.deadlineAt, snap.deadlineDate, n.sourceUrl, n.summary, hash,
  ];
  const row = existing.rows[0];
  if (!row) {
    await client.query(
      `INSERT INTO radar_notices (notice_id, provider, source_notice_id, project_no, title, buyer, region_code, region_name,
         notice_type, budget_cny, published_at, deadline_at, deadline_date, source_url, summary, content_hash, version, fetched_at, updated_at)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,1,$17,$17)`,
      [...columns, at],
    );
    await client.query(
      `INSERT INTO radar_notice_versions (notice_id, version, content_hash, change_kind, snapshot) VALUES ($1, 1, $2, 'created', $3::jsonb)`,
      [noticeId, hash, JSON.stringify(snap)],
    );
    return { noticeId, version: 1, changed: true };
  }
  if (row.content_hash === hash) {
    await client.query(`UPDATE radar_notices SET fetched_at = $2 WHERE notice_id = $1`, [noticeId, at]);
    return { noticeId, version: row.version, changed: false };
  }
  const previous = row.snapshot ?? {};
  const changed = SUBSTANTIVE.filter((key) => JSON.stringify(previous[key] ?? null) !== JSON.stringify(snap[key] ?? null));
  const version = row.version + 1;
  await client.query(
    `UPDATE radar_notices SET project_no=$4, title=$5, buyer=$6, region_code=$7, region_name=$8, notice_type=$9, budget_cny=$10,
       published_at=$11, deadline_at=$12, deadline_date=$13, source_url=$14, summary=$15, content_hash=$16,
       version=$17, fetched_at=$18, updated_at=$18
     WHERE notice_id=$1 AND provider=$2 AND source_notice_id=$3`,
    [...columns, version, at],
  );
  await client.query(
    `INSERT INTO radar_notice_versions (notice_id, version, content_hash, change_kind, changed_fields, snapshot)
     VALUES ($1, $2, $3, $4, $5, $6::jsonb)`,
    [noticeId, version, hash, changeKind(changed), changed, JSON.stringify(snap)],
  );
  // 只要平台收到同编号变更，就通知仍关注的用户，即使新版本已不满足原规则。
  await client.query(
    `INSERT INTO radar_notifications(dedup_key,tenant_id,recipient_id,event_type,notice_id,notice_version,rule_ids,title,body)
     SELECT f.owner_id||':'||f.notice_id||':'||$2::integer||':changed',f.tenant_id,f.owner_id,'changed',f.notice_id,$2,
            ARRAY(SELECT DISTINCT rule_id FROM radar_matches WHERE owner_id=f.owner_id AND notice_id=f.notice_id),
            $3,'你关注的公告有变更，请核对最新版本。'
       FROM radar_followups f WHERE f.notice_id=$1 AND f.hidden_at IS NULL
        AND (f.starred OR f.followup_status IN ('following','bidding'))
     ON CONFLICT (dedup_key) DO NOTHING`, [noticeId,version, `公告有变更：${n.title}`.slice(0,200)]);
  return { noticeId, version, changed: true };
}

function rowToNotice(row: Record<string, any>): NormalizedNotice & { noticeId: string; version: number } {
  return {
    noticeId: row.notice_id,
    version: row.version,
    sourceNoticeId: row.source_notice_id,
    projectNo: row.project_no,
    title: row.title,
    buyer: row.buyer,
    regionCode: row.region_code,
    regionName: row.region_name,
    noticeType: row.notice_type,
    budgetCny: row.budget_cny === null ? null : Number(row.budget_cny),
    publishedAt: row.published_at,
    deadlineAt: row.deadline_at,
    deadlineDate: row.deadline_date,
    sourceUrl: row.source_url,
    summary: row.summary,
  };
}

// ── 引擎 ──────────────────────────────────────────────────────────

export interface RadarEngineOptions {
  pool: Pool;
  provider: TenderProvider;
  config: RadarConfig;
  logger?: (line: string) => void;
  now?: () => Date;
  sleep?: (ms: number) => Promise<void>;
}

export class RadarEngine {
  autoEnricher?: AutoEnricher;
  readonly pool: Pool;
  readonly provider: TenderProvider;
  readonly config: RadarConfig;
  readonly #logger: (line: string) => void;
  readonly #now: () => Date;
  readonly #sleep: (ms: number) => Promise<void>;
  #timer: NodeJS.Timeout | null = null;
  #ticking = false;
  #schemaReady = false;

  constructor(options: RadarEngineOptions) {
    this.pool = options.pool;
    this.provider = options.provider;
    this.config = options.config;
    this.#logger = options.logger ?? ((line) => console.log(line));
    this.#now = options.now ?? (() => new Date());
    this.#sleep = options.sleep ?? ((ms) => new Promise((resolve) => setTimeout(resolve, ms)));
  }

  now(): Date {
    return this.#now();
  }

  start(): void {
    if (!this.config.enabled || this.#timer) return;
    const run = () => void this.tick().catch((error: unknown) => this.#logger(`[radar] tick 失败：${error instanceof Error ? error.message : String(error)}`));
    setTimeout(run, 3000).unref?.();
    this.#timer = setInterval(run, this.config.tickMs);
    this.#timer.unref?.();
    this.#logger(`[radar] scheduler started provider=${this.provider.id} interval=${this.config.tickMs}ms`);
  }

  stop(): void {
    if (this.#timer) clearInterval(this.#timer);
    this.#timer = null;
  }

  /** 认领到期规则并逐个执行。租约在库里，多进程/重启都不会重复执行同一规则。 */
  async tick(limit = 5): Promise<RunResult[]> {
    if (this.#ticking) return [];
    this.#ticking = true;
    try {
      // 迁移 013 尚未执行时安静跳过（deploy.sh 在容器启动后才跑迁移）。
      if (!this.#schemaReady) {
        const { rows } = await this.pool.query<{ t: string | null }>(`SELECT to_regclass('public.radar_call_attempts')::text AS t`);
        this.#schemaReady = Boolean(rows[0]?.t);
        if (!this.#schemaReady) return [];
      }
      const results: RunResult[] = [];
      const rules = await this.claimDue(limit);
      for (const rule of rules) results.push(await this.execute(rule, "schedule"));
      return results;
    } finally {
      this.#ticking = false;
    }
  }

  async claimDue(limit: number): Promise<RuleRow[]> {
    const now = this.#now();
    const { rows } = await this.pool.query<RuleRow>(
      `UPDATE radar_rules SET lease_until = $1, lease_owner = $2
        WHERE rule_id IN (
          SELECT rule_id FROM radar_rules
           WHERE enabled AND deleted_at IS NULL AND next_run_at <= $3
             AND (lease_until IS NULL OR lease_until < $3)
           ORDER BY next_run_at LIMIT $4 FOR UPDATE SKIP LOCKED)
        RETURNING *`,
      [new Date(now.getTime() + this.config.leaseMs), newId("lease"), now, limit],
    );
    return rows;
  }

  /** 手动执行用：认领指定规则；已在执行中返回 null。 */
  async claimRule(ruleId: string, ownerId: string): Promise<RuleRow | null> {
    const now = this.#now();
    const { rows } = await this.pool.query<RuleRow>(
      `UPDATE radar_rules SET lease_until = $1, lease_owner = $2
        WHERE rule_id = $3 AND owner_id = $4 AND deleted_at IS NULL AND (lease_until IS NULL OR lease_until < $5)
        RETURNING *`,
      [new Date(now.getTime() + this.config.leaseMs), newId("lease"), ruleId, ownerId, now],
    );
    return rows[0] ?? null;
  }

  /** 执行一条已认领的规则，结束时释放租约并排下一次。 */
  async execute(rule: RuleRow, trigger: "schedule" | "manual", runId = newId("run")): Promise<RunResult> {
    const startedAt = this.#now();
    await this.pool.query(
      `INSERT INTO radar_runs (run_id, rule_id, owner_id, rule_revision, trigger, scheduled_at, started_at, status)
       VALUES ($1,$2,$3,$4,$5,$6,$7,'running') ON CONFLICT (run_id) DO NOTHING`,
      [runId, rule.rule_id, rule.owner_id, rule.revision, trigger, trigger === "schedule" ? rule.next_run_at : null, startedAt],
    );
    const result: RunResult = { runId, status: "succeeded", apiCalls: 0, fetched: 0, matched: 0, newMatches: 0, errorKind: null };
    let errorSummary: string | null = null;
    try {
      const fetch = await this.refreshFingerprint(rule, result);
      if (fetch.errorKind) {
        result.errorKind = fetch.errorKind;
        errorSummary = fetch.message;
        result.status = fetch.errorKind === "not_configured" || (fetch.errorKind === "platform_limit" && !fetch.partial) ? "skipped" : fetch.partial ? "partial" : "failed";
      } else if (fetch.partial) {
        result.status = "partial";
        errorSummary = fetch.message;
      }
      if (result.status !== "skipped" && await this.stillActive(rule.rule_id)) {
        const complete = await this.matchRule(rule, runId, result);
        if (!complete && result.status === "succeeded") {
          result.status = "partial";
          errorSummary = "匹配尚未完成，已保留进度，下一周期继续。";
        }
      }
    } catch (error) {
      result.status = "failed";
      result.errorKind = "internal";
      errorSummary = "执行异常，已记录，下一周期自动重试。";
      this.#logger(`[radar] rule=${rule.rule_id} 执行异常：${error instanceof Error ? error.message : String(error)}`);
    }

    const endedAt = this.#now();
    await withTransaction(this.pool, async (client) => {
      await client.query(
        `UPDATE radar_runs SET ended_at=$2, status=$3, api_calls=$4, fetched=$5, matched=$6, new_matches=$7, error_kind=$8, error_summary=$9
          WHERE run_id=$1`,
        [runId, endedAt, result.status, result.apiCalls, result.fetched, result.matched, result.newMatches, result.errorKind, errorSummary],
      );
      const succeeded = result.status === "succeeded";
      await client.query(
        `UPDATE radar_rules SET lease_until = NULL, lease_owner = NULL, last_run_at = $2,
           last_success_at = CASE WHEN $3::boolean AND revision=$7 THEN $4::timestamptz ELSE last_success_at END,
           next_run_at = CASE WHEN revision<>$7 THEN next_run_at WHEN enabled AND deleted_at IS NULL THEN $5::timestamptz ELSE NULL END
         WHERE rule_id = $1 AND lease_owner=$6`,
        [rule.rule_id, endedAt, succeeded, startedAt, nextRunAt(rule.schedule_spec, endedAt),rule.lease_owner,rule.revision],
      );
      if (result.status === "failed") {
        await insertNotification(client, {
          dedupKey: `run_failed:${rule.rule_id}:${shanghaiDate(endedAt)}`,
          tenantId: rule.tenant_id,
          recipientId: rule.owner_id,
          eventType: "run_failed",
          noticeId: null,
          noticeVersion: null,
          ruleId: rule.rule_id,
          title: `「${rule.name}」本次监测没有完成`,
          body: `${errorSummary ?? "数据源暂不可用"}已保留进度，下一周期会自动补抓。`,
        });
      }
    });
    if (result.newMatches > 0 && this.autoEnricher) {
      // 自动化丰富管线：对本 run 新命中的公告后台免费补齐联系方式/预算/截止。
      // 异步执行，不阻塞 run 结束；失败不影响监测主链路。
      void (async () => {
        try {
          const { rows } = await this.pool.query<{
            notice_id: string; title: string; buyer: string | null; region_name: string | null; summary: string | null;
          }>(
            `SELECT DISTINCT n.notice_id, n.title, n.buyer, n.region_name, n.summary
             FROM radar_matches m JOIN radar_notices n ON n.notice_id = m.notice_id
             WHERE m.run_id = $1`,
            [runId],
          );
          await this.autoEnricher!.enqueue(rows.map((r) => ({
            noticeId: r.notice_id, title: r.title, buyer: r.buyer, regionName: r.region_name, summary: r.summary,
          })));
        } catch (e) {
          this.#logger(`[radar] auto-enrich 入队失败：${e instanceof Error ? e.message : String(e)}`);
        }
      })();
    }
    this.#logger(`[radar] rule=${rule.rule_id} trigger=${trigger} status=${result.status} calls=${result.apiCalls} fetched=${result.fetched} new=${result.newMatches}`);
    return result;
  }

  private async stillActive(ruleId: string): Promise<boolean> {
    const { rows } = await this.pool.query<{ ok: boolean }>(
      `SELECT (enabled AND deleted_at IS NULL) AS ok FROM radar_rules WHERE rule_id = $1`,
      [ruleId],
    );
    return rows[0]?.ok === true;
  }

  usageToday() {
    return dailyUsage(this.pool, shanghaiDayStart(this.now()));
  }

  async callsToday(): Promise<number> {
    return (await this.usageToday()).calls;
  }

  reserve(target: CallTarget) {
    return reserveCall(this.pool, this.#now, this.config, target);
  }

  /** 第一段：按查询指纹刷新公告库。 */
  private async refreshFingerprint(
    rule: RuleRow,
    result: RunResult,
  ): Promise<{ errorKind: string | null; message: string | null; partial: boolean }> {
    if (!this.provider.configured) {
      return { errorKind: "not_configured", message: "招投标数据源尚未配置，平台接入后自动开始监测。", partial: false };
    }
    const filter = rule.filter_spec;
    const fingerprint = sha256(queryFingerprint(this.provider.id, filter));
    const now = this.#now();
    const cursorRow = (await this.pool.query<{ watermark: Date | null; cursor: string | null; last_success_at: Date | null }>(
      `SELECT watermark, cursor, last_success_at FROM radar_provider_cursors WHERE provider_id = $1 AND query_fingerprint = $2`,
      [this.provider.id, fingerprint],
    )).rows[0];
    const pending = cursorRow?.cursor ? JSON.parse(cursorRow.cursor) as { page: string | null; since: string; sweepStart: string } : null;
    if (!pending && cursorRow?.last_success_at && now.getTime() - cursorRow.last_success_at.getTime() < this.config.minFetchGapMinutes * 60_000) {
      return { errorKind: null, message: null, partial: false };
    }
    const since = pending
      ? new Date(pending.since)
      : cursorRow?.watermark
        ? new Date(cursorRow.watermark.getTime() - this.config.overlapMinutes * 60_000)
        : new Date(now.getTime() - this.config.initialLookbackDays * 86_400_000);
    const sweepStart = pending ? new Date(pending.sweepStart) : now;
    let page = pending?.page ?? null;

    for (let pages = 0; pages < this.config.maxPagesPerRun; pages += 1) {
      if (!(await this.stillActive(rule.rule_id))) {
        await this.saveCursor(fingerprint, cursorRow?.watermark ?? null, { page, since: since.toISOString(), sweepStart: sweepStart.toISOString() }, false);
        return { errorKind: null, message: "监测已暂停，本次在安全边界停止。", partial: true };
      }
      const query: ProviderQuery = {
        regions: filter.regions,
        keywords: filter.includeAny,
        requiredKeywords: filter.includeAll,
        noticeTypes: filter.noticeTypes,
        updatedSince: since,
        cursor: page,
      };
      let response: ProviderPage;
      try {
        response = await this.searchWithRetry(query, result);
      } catch (error) {
        const kind = error instanceof AppError && error.code === "quota_exceeded" ? "platform_limit"
          : error instanceof ProviderError ? error.kind : "network";
        // 游标保留在失败页：下次从这一页续抓，不跳过。
        await this.saveCursor(fingerprint, cursorRow?.watermark ?? null, { page, since: since.toISOString(), sweepStart: sweepStart.toISOString() }, false);
        const message = error instanceof AppError && error.code === "quota_exceeded" ? error.message : providerMessage(kind);
        return { errorKind: kind, message, partial: pages > 0 };
      }
      await withTransaction(this.pool, async (client) => {
        for (const item of response.items) await upsertNotice(client, this.provider.id, item, this.#now());
      });
      result.fetched += response.items.length;
      page = response.nextCursor;
      if (!page) {
        await this.saveCursor(fingerprint, sweepStart, null, true);
        return { errorKind: null, message: null, partial: false };
      }
    }
    await this.saveCursor(fingerprint, cursorRow?.watermark ?? null, { page, since: since.toISOString(), sweepStart: sweepStart.toISOString() }, false);
    return { errorKind: null, message: "本次结果较多，已抓取部分页，下一周期继续。", partial: true };
  }

  private async searchWithRetry(query: ProviderQuery, result: RunResult): Promise<ProviderPage> {
    for (let attempt = 0; ; attempt += 1) {
      const attemptRecord = await this.reserve({ runId: result.runId });
      if (attemptRecord.kind !== "start") throw new Error("检索预留异常");
      result.apiCalls += 1;
      try {
        const response = await this.provider.search(query, AbortSignal.timeout(20_000));
        await finishCall(this.pool, attemptRecord.id, true);
        return response;
      } catch (error) {
        await finishCall(this.pool, attemptRecord.id, false);
        const retryable = error instanceof ProviderError && RETRYABLE.has(error.kind);
        if (!retryable || attempt >= this.config.maxRetries) throw error;
        const wait = Math.min(error.retryAfterMs ?? 1000 * 2 ** attempt, 10_000);
        await this.#sleep(wait);
      }
    }
  }

  private async saveCursor(fingerprint: string, watermark: Date | null, pending: object | null, success: boolean): Promise<void> {
    await this.pool.query(
      `INSERT INTO radar_provider_cursors (provider_id, query_fingerprint, watermark, cursor, last_success_at, updated_at)
       VALUES ($1, $2, $3, $4, CASE WHEN $5::boolean THEN $6::timestamptz ELSE NULL END, $6)
       ON CONFLICT (provider_id, query_fingerprint) DO UPDATE SET
         watermark = EXCLUDED.watermark, cursor = EXCLUDED.cursor, updated_at = $6,
         last_success_at = CASE WHEN $5::boolean THEN $6::timestamptz ELSE radar_provider_cursors.last_success_at END`,
      [this.provider.id, fingerprint, watermark, pending ? JSON.stringify(pending) : null, success, this.#now()],
    );
  }

  /** 第二段：用公告库匹配规则，并在同一事务写入匹配与站内消息。 */
  private async matchRule(rule: RuleRow, runId: string, result: RunResult): Promise<boolean> {
    const now = this.now();
    const since = rule.last_success_at
      ? new Date(rule.last_success_at.getTime() - this.config.overlapMinutes * 60_000)
      : new Date(now.getTime() - this.config.initialLookbackDays * 86_400_000);
    const provider = this.provider.id;
    let cursor = rule.match_cursor?.revision === rule.revision && rule.match_cursor.provider === provider
      ? rule.match_cursor : null;
    let digestCount = 0;
    // 一次最多扫描 10,000 条，逐页提交，断点使用数据库原始时间精度。
    const pageSize = 500;
    for (let page = 0; page < 20; page++) {
      const { rows } = await this.pool.query(
        `SELECT n.*, n.updated_at::text AS cursor_at FROM radar_notices n
          WHERE provider=$1 AND (updated_at,notice_id) > ($2::timestamptz,$3)
          ORDER BY updated_at,notice_id LIMIT $4`,
        [provider, cursor?.at ?? since, cursor?.id ?? "", pageSize+1]);
      const more = rows.length > pageSize;
      const batch = rows.slice(0,pageSize);
      const last = batch.at(-1);
      cursor = more ? { provider, revision: rule.revision, at: last.cursor_at, id: last.notice_id } : null;
      const hits: Array<{ notice: ReturnType<typeof rowToNotice>; reason: MatchReason }> = [];
      for (const row of batch) {
        const notice = rowToNotice(row);
        const reason = matchNotice(rule.filter_spec, notice, now);
        if (reason) hits.push({ notice, reason });
      }
      const committed = await withTransaction(this.pool, async client => {
        const active = await client.query(
          `UPDATE radar_rules SET match_cursor=$2, lease_until=$5
           WHERE rule_id=$1 AND revision=$3 AND lease_owner=$4 AND enabled AND deleted_at IS NULL`,
          [rule.rule_id,cursor,rule.revision,rule.lease_owner,new Date(this.now().getTime()+this.config.leaseMs)]);
        if (!active.rowCount) return false;
        digestCount = await this.saveMatches(client, rule, runId, result, hits, now, digestCount);
        return true;
      });
      if (!committed) return false;
      if (!more) return true;
    }
    return false;
  }

  private async saveMatches(client: PoolClient, rule: RuleRow, runId: string, result: RunResult,
    hits: Array<{ notice: ReturnType<typeof rowToNotice>; reason: MatchReason }>, now: Date, digestCount: number) {
    result.matched += hits.length;
    const fresh: typeof hits = [];
    for (const hit of hits) {
      const inserted = await client.query(
        `INSERT INTO radar_matches (tenant_id, owner_id, rule_id, notice_id, notice_version, run_id, reason, created_at)
         SELECT $1,$2,$3,$4,$5,$6,$7::jsonb,$8 WHERE NOT EXISTS (
           SELECT 1 FROM radar_followups WHERE owner_id=$2 AND notice_id=$4 AND hidden_at IS NOT NULL)
         ON CONFLICT (rule_id, notice_id, notice_version) DO NOTHING RETURNING id`,
        [rule.tenant_id, rule.owner_id, rule.rule_id, hit.notice.noticeId, hit.notice.version, runId, JSON.stringify(hit.reason),now],
      );
      if (inserted.rowCount) fresh.push(hit);
    }
    result.newMatches += fresh.length;
    const digestNew: typeof hits = [];
    for (const hit of fresh) {
      const earlier = await client.query(
        `SELECT 1 FROM radar_matches WHERE owner_id = $1 AND notice_id = $2 AND notice_version < $3 LIMIT 1`,
        [rule.owner_id, hit.notice.noticeId, hit.notice.version],
      );
      const changed = (earlier.rowCount ?? 0) > 0;
      if (!changed && rule.notification_spec.mode === "digest") {
        digestNew.push(hit);
        continue;
      }
      await insertNotification(client, {
        dedupKey: `${rule.owner_id}:${hit.notice.noticeId}:${hit.notice.version}:${changed ? "changed" : "new"}`,
        tenantId: rule.tenant_id,
        recipientId: rule.owner_id,
        eventType: changed ? "changed" : "new",
        noticeId: hit.notice.noticeId,
        noticeVersion: hit.notice.version,
        ruleId: rule.rule_id,
        title: changed ? `公告有变更：${hit.notice.title}` : `新商机：${hit.notice.title}`,
        body: `来自「${rule.name}」`,
      });
    }
    if (digestNew.length > 0) {
      digestCount += digestNew.length;
      await insertNotification(client, {
        dedupKey: `digest:${rule.rule_id}:${runId}`,
        tenantId: rule.tenant_id,
        recipientId: rule.owner_id,
        eventType: "digest",
        noticeId: null,
        noticeVersion: null,
        ruleId: rule.rule_id,
        title: `新增 ${digestCount} 条研学相关商机`,
        body: `来自「${rule.name}」`,
      });
    }
    return digestCount;
  }
}

export interface NotificationInput {
  dedupKey: string;
  tenantId: string;
  recipientId: string;
  eventType: "new" | "changed" | "digest" | "run_failed";
  noticeId: string | null;
  noticeVersion: number | null;
  ruleId: string;
  title: string;
  body: string;
}

/** 同一 dedupKey 只写一条；多条规则命中同一公告时把规则合并进 rule_ids。 */
export async function insertNotification(client: PoolClient | Queryable, input: NotificationInput): Promise<void> {
  await client.query(
    `INSERT INTO radar_notifications (dedup_key, tenant_id, recipient_id, event_type, notice_id, notice_version, rule_ids, title, body)
     VALUES ($1,$2,$3,$4,$5,$6,ARRAY[$7]::text[],$8,$9)
     ON CONFLICT (dedup_key) DO UPDATE SET
       title = CASE WHEN EXCLUDED.event_type='digest' THEN EXCLUDED.title ELSE radar_notifications.title END,
       rule_ids = CASE
       WHEN $7 = ANY(radar_notifications.rule_ids) THEN radar_notifications.rule_ids
       ELSE array_append(radar_notifications.rule_ids, $7) END`,
    [input.dedupKey, input.tenantId, input.recipientId, input.eventType, input.noticeId, input.noticeVersion, input.ruleId, input.title.slice(0, 200), input.body.slice(0, 500)],
  );
}

export function providerMessage(kind: string): string {
  const map: Record<string, string> = {
    platform_limit: "平台当日数据源调用已达上限，明天继续。",
    auth: "数据源鉴权失败，平台需要更新接入凭据。",
    rate_limited: "数据源限流，稍后自动重试。",
    timeout: "数据源响应超时。",
    network: "连接数据源失败。",
    format: "数据源返回格式发生变化，平台正在排查。",
    insufficient_balance: "数据源账户余额不足，平台需要续费。",
    not_configured: "招投标数据源尚未配置。",
  };
  return map[kind] ?? "数据源暂不可用。";
}
