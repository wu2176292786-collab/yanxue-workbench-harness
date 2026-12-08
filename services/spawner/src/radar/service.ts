/**
 * 商机雷达用户侧服务：规则 CRUD、商机列表/详情、收藏跟进、站内消息、执行记录。
 *
 * 身份只来自 Spawner 会话（SessionUser），所有查询都带 owner_id 条件；
 * 客户端提交的 tenantId / ownerId 一律忽略。公告库共享不代表租户数据共享：
 * 详情只对「自己的规则命中过」或「自己收藏/跟进过」的公告开放。
 */

import type { Pool } from "pg";
import { ProviderError } from "./provider.ts";
import { providerMessage } from "./engine.ts";
import { writeAudit } from "../audit.ts";
import { withTransaction } from "../db.ts";
import { AppError } from "../errors.ts";
import type { SessionUser } from "../auth/sessions.ts";
import type { CreditsService } from "../credits/service.ts";
import { newId, shanghaiDayStart, type RadarEngine, type RuleRow } from "./engine.ts";
import { BIDDABLE_NOTICE_TYPES, NOTICE_TYPES, nextRunAt, parseRuleInput, remainingDays, type RuleInput } from "./spec.ts";
import { RULE_TEMPLATES, KEYWORD_LIBRARY } from "./templates.ts";

export const FOLLOWUP_STATUSES = ["none", "following", "bidding", "won", "lost", "dropped"] as const;
type FollowupStatus = (typeof FOLLOWUP_STATUSES)[number];

export const ADOPT_DETAIL_PRICE = 80;

const iso = (value: Date | null | undefined) => (value ? new Date(value).toISOString() : null);

function ruleView(row: RuleRow & Record<string, any>) {
  return {
    ruleId: row.rule_id,
    name: row.name,
    filter: row.filter_spec,
    schedule: row.schedule_spec,
    notification: row.notification_spec,
    enabled: row.enabled,
    revision: row.revision,
    nextRunAt: iso(row.next_run_at),
    lastRunAt: iso(row.last_run_at),
    lastSuccessAt: iso(row.last_success_at),
    running: Boolean(row.lease_until && new Date(row.lease_until).getTime() > Date.now()),
    lastRun: row.last_status
      ? { status: row.last_status, errorSummary: row.last_error ?? null, newMatches: Number(row.last_new ?? 0), endedAt: iso(row.last_ended) }
      : null,
    matchCount: Number(row.match_count ?? 0),
    createdAt: iso(row.created_at),
  };
}

export interface ListQuery {
  tab: "all" | "starred" | "following";
  type: string | null;
  q: string | null;
  region: string | null;
  closingSoon: boolean;
  sort: "published" | "deadline" | "budget";
  limit: number;
  offset: number;
}

export function parseListQuery(params: URLSearchParams): ListQuery {
  const tab = params.get("tab");
  const sort = params.get("sort");
  const type = params.get("type");
  const num = (key: string, fallback: number, max: number) => {
    const n = Number(params.get(key) ?? fallback);
    return Number.isFinite(n) ? Math.max(0, Math.min(max, Math.trunc(n))) : fallback;
  };
  return {
    tab: tab === "starred" || tab === "following" ? tab : "all",
    type: type && (NOTICE_TYPES as readonly string[]).includes(type) ? type : null,
    q: params.get("q")?.trim().slice(0, 40) || null,
    region: params.get("region")?.trim().slice(0, 20) || null,
    closingSoon: params.get("closing") === "1",
    sort: sort === "deadline" || sort === "budget" ? sort : "published",
    limit: Math.max(1, num("limit", 20, 50)),
    offset: num("offset", 0, 10_000),
  };
}

export class RadarService {
  readonly #pool: Pool;
  readonly #engine: RadarEngine;

  #credits: CreditsService | null = null;

  constructor(pool: Pool, engine: RadarEngine, credits?: CreditsService | null) {
    this.#pool = pool;
    this.#engine = engine;
    this.#credits = credits ?? null;
  }

  get engine(): RadarEngine {
    return this.#engine;
  }

  private now(): Date {
    return this.#engine.now();
  }

  // ── 概览 ────────────────────────────────────────────────────────

  async overview(user: SessionUser) {
    const now = this.now();
    const dayStart = shanghaiDayStart(now);
    const [counts, provider, unread] = await Promise.all([
      this.#pool.query<Record<string, string>>(
        `WITH mine AS (
           SELECT DISTINCT ON (m.notice_id) m.notice_id, m.created_at, n.deadline_date, n.deadline_at
             FROM radar_matches m JOIN radar_notices n ON n.notice_id = m.notice_id AND m.hidden_at IS NULL
            WHERE m.owner_id = $1 ORDER BY m.notice_id, m.created_at)
         SELECT
           (SELECT count(*) FROM mine WHERE created_at >= $2) AS today_new,
           (SELECT count(*) FROM mine) AS total,
           (SELECT count(*) FROM mine WHERE COALESCE(deadline_date, to_char(deadline_at AT TIME ZONE 'Asia/Shanghai', 'YYYY-MM-DD'))
              BETWEEN to_char($3::timestamptz AT TIME ZONE 'Asia/Shanghai', 'YYYY-MM-DD')
                  AND to_char(($3::timestamptz + interval '3 days') AT TIME ZONE 'Asia/Shanghai', 'YYYY-MM-DD')) AS closing_soon,
           (SELECT count(*) FROM radar_followups WHERE owner_id = $1 AND starred) AS starred,
           (SELECT count(*) FROM radar_followups WHERE owner_id = $1 AND followup_status IN ('following', 'bidding')) AS following`,
        [user.userId, dayStart, now],
      ),
      this.#pool.query<{ last: Date | null }>(
        `SELECT max(last_success_at) AS last FROM radar_provider_cursors WHERE provider_id = $1`,
        [this.#engine.provider.id],
      ),
      this.#pool.query<{ n: string }>(
        `SELECT count(*) AS n FROM radar_notifications WHERE recipient_id = $1 AND read_at IS NULL`,
        [user.userId],
      ),
    ]);
    const c = counts.rows[0] ?? {};
    return {
      provider: {
        id: this.#engine.provider.id,
        label: this.#engine.provider.label,
        configured: this.#engine.provider.configured,
        demo: this.#engine.provider.demo,
        lastSuccessAt: iso(provider.rows[0]?.last ?? null),
      },
      counts: {
        todayNew: Number(c.today_new ?? 0),
        total: Number(c.total ?? 0),
        closingSoon: Number(c.closing_soon ?? 0),
        starred: Number(c.starred ?? 0),
        following: Number(c.following ?? 0),
      },
      unread: Number(unread.rows[0]?.n ?? 0),
      limits: {
        maxRules: this.#engine.config.maxRulesPerUser,
        minIntervalHours: this.#engine.config.minIntervalHours,
        manualRunsPerDay: this.#engine.config.manualRunsPerDay,
      },
      now: now.toISOString(),
    };
  }

  templates() {
    return { templates: RULE_TEMPLATES, keywords: KEYWORD_LIBRARY, noticeTypes: NOTICE_TYPES, defaultNoticeTypes: BIDDABLE_NOTICE_TYPES };
  }

  // ── 商机列表 / 详情 ────────────────────────────────────────────

  async listOpportunities(user: SessionUser, query: ListQuery) {
    const now = this.now();
    const params: unknown[] = [user.userId];
    const where: string[] = [];
    const push = (value: unknown) => { params.push(value); return `$${params.length}`; };
    if (query.tab === "starred") where.push("f.starred");
    if (query.tab === "following") where.push("f.followup_status IN ('following','bidding')");
    if (query.q) {
      const p = push(`%${query.q.replace(/[%_\\]/g, (m) => `\\${m}`)}%`);
      where.push(`(n.title ILIKE ${p} OR n.buyer ILIKE ${p} OR n.project_no ILIKE ${p})`);
    }
    if (query.region) where.push(`n.region_name ILIKE ${push(`%${query.region.replace(/[%_\\]/g, (m) => `\\${m}`)}%`)}`);
    const deadlineExpr = `COALESCE(n.deadline_date, to_char(n.deadline_at AT TIME ZONE 'Asia/Shanghai', 'YYYY-MM-DD'))`;
    if (query.closingSoon) {
      const p = push(now);
      where.push(`${deadlineExpr} BETWEEN to_char(${p}::timestamptz AT TIME ZONE 'Asia/Shanghai','YYYY-MM-DD')
        AND to_char((${p}::timestamptz + interval '3 days') AT TIME ZONE 'Asia/Shanghai','YYYY-MM-DD')`);
    }
    const base = `
      WITH mine AS (
        SELECT notice_id, max(created_at) AS matched_at, min(created_at) AS first_matched_at,
               array_agg(DISTINCT rule_id) AS rule_ids,
               (array_agg(reason ORDER BY created_at DESC))[1] AS reason
          FROM radar_matches WHERE owner_id = $1 AND hidden_at IS NULL GROUP BY notice_id
        UNION ALL
        SELECT f.notice_id, f.updated_at, f.updated_at, '{}'::text[], '{}'::jsonb
          FROM radar_followups f
         WHERE f.owner_id = $1 AND (f.starred OR f.followup_status <> 'none')
           AND NOT EXISTS (SELECT 1 FROM radar_matches m WHERE m.owner_id = $1 AND m.notice_id = f.notice_id AND m.hidden_at IS NULL)
      )
      SELECT n.*, mine.matched_at, mine.first_matched_at, mine.rule_ids, mine.reason,
             COALESCE(f.starred, false) AS starred, COALESCE(f.followup_status, 'none') AS followup_status, f.adopted_at
        FROM mine JOIN radar_notices n ON n.notice_id = mine.notice_id
        LEFT JOIN radar_followups f ON f.owner_id = $1 AND f.notice_id = n.notice_id`;
    const filtered = where.length ? `${base} WHERE ${where.join(" AND ")}` : base;
    const typeFilter = query.type ? ` ${where.length ? "AND" : "WHERE"} n.notice_type = ${push(query.type)}` : "";
    const order = query.sort === "deadline"
      ? `${deadlineExpr} ASC NULLS LAST, n.published_at DESC NULLS LAST`
      : query.sort === "budget" ? "n.budget_cny DESC NULLS LAST, n.published_at DESC NULLS LAST" : "n.published_at DESC NULLS LAST, mine.matched_at DESC";
    const limitP = push(query.limit);
    const offsetP = push(query.offset);
    const [rows, types, rules] = await Promise.all([
      this.#pool.query(`${filtered}${typeFilter} ORDER BY ${order} LIMIT ${limitP} OFFSET ${offsetP}`, params),
      this.#pool.query<{ notice_type: string | null; n: string }>(
        `SELECT n.notice_type, count(*) AS n FROM (${filtered}) n GROUP BY n.notice_type`,
        params.slice(0, params.length - (query.type ? 3 : 2)),
      ),
      this.#pool.query<{ rule_id: string; name: string }>(`SELECT rule_id, name FROM radar_rules WHERE owner_id = $1`, [user.userId]),
    ]);
    const ruleNames = new Map(rules.rows.map((r) => [r.rule_id, r.name]));
    const typeCounts: Record<string, number> = {};
    let total = 0;
    for (const t of types.rows) {
      total += Number(t.n);
      typeCounts[t.notice_type ?? "未分类"] = Number(t.n);
    }
    return {
      items: rows.rows.map((row) => this.noticeView(row, now, ruleNames)),
      total,
      typeCounts,
      demo: this.#engine.provider.demo,
    };
  }

  private noticeView(row: Record<string, any>, now: Date, ruleNames: Map<string, string>) {
    const deadlineDate = row.deadline_date ?? null;
    return {
      noticeId: row.notice_id,
      sourceNoticeId: row.source_notice_id,
      provider: row.provider,
      demo: row.provider === "fixture",
      projectNo: row.project_no,
      title: row.title,
      buyer: row.buyer,
      regionName: row.region_name,
      noticeType: row.notice_type,
      budgetCny: row.budget_cny === null ? null : Number(row.budget_cny),
      publishedAt: iso(row.published_at),
      deadlineAt: iso(row.deadline_at),
      deadlineDate,
      remainingDays: remainingDays({ deadlineAt: row.deadline_at, deadlineDate }, now),
      sourceUrl: safeUrl(row.source_url),
      summary: row.summary,
      version: row.version,
      starred: Boolean(row.starred),
      adoptedAt: row.adopted_at ? iso(row.adopted_at) : null,
      followupStatus: row.followup_status ?? "none",
      matchedAt: iso(row.matched_at),
      rules: ((row.rule_ids ?? []) as string[]).map((id) => ({ ruleId: id, name: ruleNames.get(id) ?? "已删除的监测" })),
      reason: row.reason ?? null,
    };
  }

  async dismissOpportunity(user: SessionUser, noticeId: string, ip: string) {
    // 软隐藏该用户此公告下的全部匹配行；行仍在，engine 幂等插入不会复活它们
    const { rowCount } = await this.#pool.query(
      `UPDATE radar_matches SET hidden_at = now() WHERE owner_id = $1 AND notice_id = $2 AND hidden_at IS NULL`,
      [user.userId, noticeId],
    );
    if (!rowCount) throw new AppError("not_found", { message: "这条商机不存在，或已经被删除。" });
    await writeAudit(this.#pool, { actorUserId: user.userId, actorIp: ip, action: "radar.opportunity_dismissed", targetType: "radar_notice", targetId: noticeId });
    return { hidden: rowCount };
  }

  async getNotice(user: SessionUser, noticeId: string) {
    const now = this.now();
    const { rows } = await this.#pool.query(
      `SELECT n.*, COALESCE(f.starred,false) AS starred, COALESCE(f.followup_status,'none') AS followup_status, f.note, f.adopted_at,
              (SELECT array_agg(DISTINCT rule_id) FROM radar_matches m WHERE m.owner_id = $1 AND m.notice_id = n.notice_id AND m.hidden_at IS NULL) AS rule_ids,
              (SELECT reason FROM radar_matches m WHERE m.owner_id = $1 AND m.notice_id = n.notice_id AND m.hidden_at IS NULL ORDER BY created_at DESC LIMIT 1) AS reason,
              (SELECT max(created_at) FROM radar_matches m WHERE m.owner_id = $1 AND m.notice_id = n.notice_id AND m.hidden_at IS NULL) AS matched_at
         FROM radar_notices n
         LEFT JOIN radar_followups f ON f.owner_id = $1 AND f.notice_id = n.notice_id
        WHERE n.notice_id = $2
          AND (EXISTS (SELECT 1 FROM radar_matches m WHERE m.owner_id = $1 AND m.notice_id = n.notice_id AND m.hidden_at IS NULL) OR f.notice_id IS NOT NULL)`,
      [user.userId, noticeId],
    );
    const row = rows[0];
    if (!row) throw new AppError("not_found", { message: "这条商机不存在，或不在你的监测范围内。" });
    const [versions, rules] = await Promise.all([
      this.#pool.query(`SELECT version, change_kind, changed_fields, created_at FROM radar_notice_versions WHERE notice_id = $1 ORDER BY version DESC`, [noticeId]),
      this.#pool.query<{ rule_id: string; name: string }>(`SELECT rule_id, name FROM radar_rules WHERE owner_id = $1`, [user.userId]),
    ]);
    return {
      notice: { ...this.noticeView(row, now, new Map(rules.rows.map((r) => [r.rule_id, r.name]))), note: row.note ?? null },
      versions: versions.rows.map((v) => ({ version: v.version, changeKind: v.change_kind, changedFields: v.changed_fields, createdAt: iso(v.created_at) })),
    };
  }

  /**
   * 采用公告：首次采用触发付费详情抓取（平台级缓存，之后全平台免费再看）。
   * 费用纪律：先查缓存、再查平台每日上限，成功落库后才标记采用；失败不扣额度不标记。
   */
  async adoptNotice(user: SessionUser, noticeId: string) {
    const { notice } = await this.getNotice(user, noticeId);
    const followup = await this.#pool.query<{ adopted_at: Date | null }>(
      `SELECT adopted_at FROM radar_followups WHERE owner_id = $1 AND notice_id = $2`,
      [user.userId, noticeId],
    );
    if (followup.rows[0]?.adopted_at) return this.getNoticeDetail(user, noticeId);

    // 解锁原文扣 80 积分（2026-12-07 用户拍板：每人每条首次都扣，与平台
    // 缓存命中无关；余额不足硬拦截）。演示数据源不产生真实费用，豁免扣费。
    const demo = Boolean((notice as { demo?: boolean }).demo);
    const chargeable = this.#credits !== null && !demo;
    if (chargeable && this.#credits) {
      const wallet = await this.#credits.summary(user.userId);
      if (wallet.availableCredits < ADOPT_DETAIL_PRICE) {
        throw new AppError("insufficient_credits", {
          message: `解锁原文需要 ${ADOPT_DETAIL_PRICE} 积分，你当前可用 ${Math.floor(wallet.availableCredits)} 积分。请先到工作台右上角「充值」兑换积分，再回来解锁。`,
        });
      }
    }

    const cached = await this.#pool.query(`SELECT 1 FROM radar_notice_details WHERE notice_id = $1`, [noticeId]);
    if (cached.rows.length === 0) {
      const provider = this.#engine.provider;
      if (!provider.configured || !provider.detail) {
        throw new AppError("service_unavailable", { message: "招投标数据源不支持查看完整内容。" });
      }
      if (await this.#engine.callsToday() >= this.#engine.config.platformDailyCallLimit) {
        throw new AppError("quota_exceeded", { message: "平台当日数据源调用已达上限，完整内容明天再试。" });
      }
      let detail;
      try {
        detail = await provider.detail(notice.sourceNoticeId);
      } catch (error) {
        const kind = error instanceof ProviderError ? error.kind : "network";
        throw new AppError("service_unavailable", { message: `获取完整内容失败：${providerMessage(kind)}` });
      }
      await this.#pool.query(
        `INSERT INTO radar_notice_details (notice_id, detail) VALUES ($1, $2) ON CONFLICT (notice_id) DO NOTHING`,
        [noticeId, JSON.stringify(detail)],
      );
    }

    // 详情已确保可用才扣费：抓取失败不扣。幂等键按用户+公告——重复点击/
    // 网络重试不会重复扣费；扣费成功而采用行写入失败的极端情况下，
    // 用户重试时命中幂等不再扣，采用行自愈。
    if (chargeable && this.#credits) {
      await this.#credits.charge({
        userId: user.userId,
        kind: "consume",
        source: "radar_detail",
        priceCredits: ADOPT_DETAIL_PRICE,
        costCny: 0,
        refId: noticeId,
        detail: { noticeId, cacheHit: cached.rows.length > 0 },
        idempotencyKey: `radar_detail:${user.userId}:${noticeId}`,
      });
    }
    await this.#pool.query(
      `INSERT INTO radar_followups (owner_id, tenant_id, notice_id, adopted_at, followup_status)
       VALUES ($1, $2, $3, now(), 'following')
       ON CONFLICT (owner_id, notice_id) DO UPDATE SET
         adopted_at = COALESCE(radar_followups.adopted_at, now()),
         followup_status = CASE WHEN radar_followups.followup_status = 'none' THEN 'following' ELSE radar_followups.followup_status END,
         updated_at = now()`,
      [user.userId, user.tenantId, noticeId],
    );
    return this.getNoticeDetail(user, noticeId);
  }

  /** 完整内容：仅已采用的用户可见；缓存命中不再产生任何费用。 */
  async getNoticeDetail(user: SessionUser, noticeId: string) {
    const { rows } = await this.#pool.query<{ adopted_at: Date | null }>(
      `SELECT adopted_at FROM radar_followups WHERE owner_id = $1 AND notice_id = $2`,
      [user.userId, noticeId],
    );
    if (!rows[0]?.adopted_at) throw new AppError("forbidden", { message: "先点击「采用」才能查看完整内容。" });
    const detail = await this.#pool.query<{ detail: unknown; fetched_at: Date }>(
      `SELECT detail, fetched_at FROM radar_notice_details WHERE notice_id = $1`, [noticeId],
    );
    if (!detail.rows[0]) throw new AppError("not_found", { message: "完整内容尚未获取，请重新点击「采用」。" });
    const { notice, versions } = await this.getNotice(user, noticeId);
    return {
      notice,
      versions,
      detail: detail.rows[0].detail,
      detailFetchedAt: detail.rows[0].fetched_at.toISOString(),
      adoptedAt: rows[0].adopted_at!.toISOString(),
    };
  }

  async setFollowup(user: SessionUser, body: Record<string, unknown>) {
    const noticeId = typeof body.noticeId === "string" ? body.noticeId : "";
    if (!noticeId) throw new AppError("invalid_request", { message: "缺少商机编号。" });
    await this.getNotice(user, noticeId);
    const starred = typeof body.starred === "boolean" ? body.starred : null;
    const status = typeof body.followupStatus === "string" ? body.followupStatus : null;
    if (status !== null && !(FOLLOWUP_STATUSES as readonly string[]).includes(status)) {
      throw new AppError("invalid_request", { message: "跟进状态不正确。" });
    }
    const note = typeof body.note === "string" ? body.note.trim().slice(0, 500) : null;
    await this.#pool.query(
      `INSERT INTO radar_followups (owner_id, tenant_id, notice_id, starred, followup_status, note)
       VALUES ($1, $2, $3, COALESCE($4, false), COALESCE($5, 'none'), $6)
       ON CONFLICT (owner_id, notice_id) DO UPDATE SET
         starred = COALESCE($4, radar_followups.starred),
         followup_status = COALESCE($5, radar_followups.followup_status),
         note = COALESCE($6, radar_followups.note), updated_at = now()`,
      [user.userId, user.tenantId, noticeId, starred, status as FollowupStatus | null, note],
    );
    return this.getNotice(user, noticeId);
  }

  // ── 规则 ────────────────────────────────────────────────────────

  async listRules(user: SessionUser) {
    const { rows } = await this.#pool.query(
      `SELECT r.*, lr.status AS last_status, lr.error_summary AS last_error, lr.new_matches AS last_new, lr.ended_at AS last_ended,
              (SELECT count(DISTINCT notice_id) FROM radar_matches m WHERE m.rule_id = r.rule_id) AS match_count
         FROM radar_rules r
         LEFT JOIN LATERAL (SELECT * FROM radar_runs WHERE rule_id = r.rule_id AND status <> 'running' ORDER BY started_at DESC LIMIT 1) lr ON true
        WHERE r.owner_id = $1 AND r.deleted_at IS NULL ORDER BY r.created_at`,
      [user.userId],
    );
    return { rules: rows.map(ruleView), limits: { maxRules: this.#engine.config.maxRulesPerUser, minIntervalHours: this.#engine.config.minIntervalHours } };
  }

  private async ownRule(user: SessionUser, ruleId: string): Promise<RuleRow> {
    const { rows } = await this.#pool.query<RuleRow>(
      `SELECT * FROM radar_rules WHERE rule_id = $1 AND owner_id = $2 AND deleted_at IS NULL`,
      [ruleId, user.userId],
    );
    if (!rows[0]) throw new AppError("not_found", { message: "监测任务不存在或已删除。" });
    return rows[0];
  }

  private parse(body: unknown): RuleInput {
    return parseRuleInput(body, { minIntervalHours: this.#engine.config.minIntervalHours });
  }

  async createRule(user: SessionUser, body: unknown, ip: string) {
    const input = this.parse(body);
    const ruleId = newId("rule");
    const now = this.now();
    await withTransaction(this.#pool, async (client) => {
      // 串行化同一用户的创建，保证上限检查与插入原子。
      await client.query(`SELECT pg_advisory_xact_lock(hashtext($1))`, [`radar-rules:${user.userId}`]);
      const { rows } = await client.query<{ n: string }>(
        `SELECT count(*) AS n FROM radar_rules WHERE owner_id = $1 AND deleted_at IS NULL`,
        [user.userId],
      );
      if (Number(rows[0]?.n ?? 0) >= this.#engine.config.maxRulesPerUser) {
        throw new AppError("invalid_request", { message: `当前权益最多 ${this.#engine.config.maxRulesPerUser} 条监测任务，请先删除不用的任务。` });
      }
      await client.query(
        `INSERT INTO radar_rules (rule_id, tenant_id, owner_id, name, filter_spec, schedule_spec, notification_spec, enabled, next_run_at)
         VALUES ($1,$2,$3,$4,$5::jsonb,$6::jsonb,$7::jsonb,$8,$9)`,
        [ruleId, user.tenantId, user.userId, input.name, JSON.stringify(input.filter), JSON.stringify(input.schedule),
          JSON.stringify(input.notification), input.enabled, input.enabled ? nextRunAt(input.schedule, now) : null],
      );
      await writeAudit(client, { actorUserId: user.userId, actorIp: ip, action: "radar.rule_created", targetType: "radar_rule", targetId: ruleId });
    });
    return ruleView(await this.ownRule(user, ruleId) as any);
  }

  async updateRule(user: SessionUser, ruleId: string, body: unknown, ip: string) {
    await this.ownRule(user, ruleId);
    const input = this.parse(body);
    await this.#pool.query(
      `UPDATE radar_rules SET name=$3, filter_spec=$4::jsonb, schedule_spec=$5::jsonb, notification_spec=$6::jsonb,
         enabled=$7, revision = revision + 1, updated_at = now(),
         next_run_at = CASE WHEN $7 THEN $8::timestamptz ELSE NULL END
       WHERE rule_id = $1 AND owner_id = $2 AND deleted_at IS NULL`,
      [ruleId, user.userId, input.name, JSON.stringify(input.filter), JSON.stringify(input.schedule), JSON.stringify(input.notification),
        input.enabled, nextRunAt(input.schedule, this.now())],
    );
    await writeAudit(this.#pool, { actorUserId: user.userId, actorIp: ip, action: "radar.rule_updated", targetType: "radar_rule", targetId: ruleId });
    return ruleView(await this.ownRule(user, ruleId) as any);
  }

  async setEnabled(user: SessionUser, ruleId: string, enabled: boolean, ip: string) {
    const rule = await this.ownRule(user, ruleId);
    await this.#pool.query(
      `UPDATE radar_rules SET enabled = $3, updated_at = now(), next_run_at = $4 WHERE rule_id = $1 AND owner_id = $2`,
      [ruleId, user.userId, enabled, enabled ? nextRunAt(rule.schedule_spec, this.now()) : null],
    );
    await writeAudit(this.#pool, { actorUserId: user.userId, actorIp: ip, action: enabled ? "radar.rule_resumed" : "radar.rule_paused", targetType: "radar_rule", targetId: ruleId });
    return ruleView(await this.ownRule(user, ruleId) as any);
  }

  async deleteRule(user: SessionUser, ruleId: string, ip: string) {
    await this.ownRule(user, ruleId);
    // 软删除：停止调度；已产生的匹配、收藏和消息保留，列表里显示「已删除的监测」。
    await this.#pool.query(
      `UPDATE radar_rules SET deleted_at = now(), enabled = false, next_run_at = NULL, updated_at = now() WHERE rule_id = $1 AND owner_id = $2`,
      [ruleId, user.userId],
    );
    await writeAudit(this.#pool, { actorUserId: user.userId, actorIp: ip, action: "radar.rule_deleted", targetType: "radar_rule", targetId: ruleId });
    return { ok: true };
  }

  /** 立即执行：受每日手动次数与平台调用上限约束；后台执行，立即返回 runId。 */
  async runOnce(user: SessionUser, ruleId: string, ip: string) {
    await this.ownRule(user, ruleId);
    const { rows } = await this.#pool.query<{ n: string }>(
      `SELECT count(*) AS n FROM radar_runs WHERE owner_id = $1 AND trigger = 'manual' AND started_at >= $2`,
      [user.userId, shanghaiDayStart(this.now())],
    );
    if (Number(rows[0]?.n ?? 0) >= this.#engine.config.manualRunsPerDay) {
      throw new AppError("rate_limited", { message: `今天的手动执行次数已用完（每天 ${this.#engine.config.manualRunsPerDay} 次），定时任务不受影响。` });
    }
    const claimed = await this.#engine.claimRule(ruleId, user.userId);
    if (!claimed) throw new AppError("rate_limited", { message: "这条监测正在执行，请稍后再看结果。" });
    const runId = newId("run");
    await writeAudit(this.#pool, { actorUserId: user.userId, actorIp: ip, action: "radar.rule_run", targetType: "radar_rule", targetId: ruleId });
    const done = this.#engine.execute(claimed, "manual", runId);
    done.catch(() => undefined);
    return { runId, done };
  }

  async listRuns(user: SessionUser, ruleId: string | null, limit = 20) {
    const { rows } = await this.#pool.query(
      `SELECT r.*, rr.name FROM radar_runs r JOIN radar_rules rr ON rr.rule_id = r.rule_id
        WHERE r.owner_id = $1 AND ($2::text IS NULL OR r.rule_id = $2) ORDER BY r.started_at DESC LIMIT $3`,
      [user.userId, ruleId, Math.max(1, Math.min(100, limit))],
    );
    return {
      runs: rows.map((r) => ({
        runId: r.run_id, ruleId: r.rule_id, ruleName: r.name, trigger: r.trigger, status: r.status,
        startedAt: iso(r.started_at), endedAt: iso(r.ended_at), fetched: r.fetched, matched: r.matched, newMatches: r.new_matches,
        errorKind: r.error_kind, errorSummary: r.error_summary,
      })),
    };
  }

  // ── 站内消息 ────────────────────────────────────────────────────

  async listNotifications(user: SessionUser, limit = 20) {
    const { rows } = await this.#pool.query(
      `SELECT id, event_type, notice_id, notice_version, rule_ids, title, body, read_at, created_at
         FROM radar_notifications WHERE recipient_id = $1 ORDER BY created_at DESC, id DESC LIMIT $2`,
      [user.userId, Math.max(1, Math.min(100, limit))],
    );
    const unread = await this.#pool.query<{ n: string }>(`SELECT count(*) AS n FROM radar_notifications WHERE recipient_id = $1 AND read_at IS NULL`, [user.userId]);
    return {
      notifications: rows.map((r) => ({
        id: String(r.id), eventType: r.event_type, noticeId: r.notice_id, noticeVersion: r.notice_version, ruleIds: r.rule_ids,
        title: r.title, body: r.body, read: r.read_at !== null, createdAt: iso(r.created_at),
      })),
      unread: Number(unread.rows[0]?.n ?? 0),
    };
  }

  async markRead(user: SessionUser, body: Record<string, unknown>) {
    if (body.all === true) {
      await this.#pool.query(`UPDATE radar_notifications SET read_at = now() WHERE recipient_id = $1 AND read_at IS NULL`, [user.userId]);
    } else {
      const ids = Array.isArray(body.ids) ? body.ids.filter((id) => typeof id === "string" && /^\d{1,18}$/.test(id)).slice(0, 100) : [];
      if (ids.length === 0) throw new AppError("invalid_request", { message: "没有要标记的消息。" });
      await this.#pool.query(
        `UPDATE radar_notifications SET read_at = now() WHERE recipient_id = $1 AND id = ANY($2::bigint[]) AND read_at IS NULL`,
        [user.userId, ids],
      );
    }
    return this.listNotifications(user);
  }

  // ── 管理台 ──────────────────────────────────────────────────────

  async adminSummary() {
    const now = this.now();
    const dayStart = shanghaiDayStart(now);
    const [stats, runs, cursors] = await Promise.all([
      this.#pool.query<Record<string, string>>(
        `SELECT
           (SELECT count(*) FROM radar_rules WHERE deleted_at IS NULL) AS rules,
           (SELECT count(*) FROM radar_rules WHERE deleted_at IS NULL AND enabled) AS enabled_rules,
           (SELECT count(DISTINCT owner_id) FROM radar_rules WHERE deleted_at IS NULL) AS owners,
           (SELECT count(*) FROM radar_notices) AS notices,
           (SELECT COALESCE(sum(api_calls),0) FROM radar_runs WHERE started_at >= $1) AS calls_today,
           (SELECT count(*) FROM radar_runs WHERE started_at >= $1) AS runs_today,
           (SELECT count(*) FROM radar_runs WHERE started_at >= $1 AND status = 'failed') AS failed_today,
           (SELECT count(*) FROM radar_notifications WHERE created_at >= $1) AS notifications_today,
           (SELECT count(*) FROM radar_rules WHERE lease_until > $2) AS running`,
        [dayStart, now],
      ),
      this.#pool.query(
        `SELECT r.run_id, r.trigger, r.status, r.started_at, r.ended_at, r.api_calls, r.fetched, r.new_matches, r.error_kind, r.error_summary,
                rr.name, u.username
           FROM radar_runs r JOIN radar_rules rr ON rr.rule_id = r.rule_id LEFT JOIN users u ON u.id = r.owner_id
          ORDER BY r.started_at DESC LIMIT 30`,
      ),
      this.#pool.query<{ last: Date | null; pending: string }>(
        `SELECT max(last_success_at) AS last, count(*) FILTER (WHERE cursor IS NOT NULL) AS pending FROM radar_provider_cursors WHERE provider_id = $1`,
        [this.#engine.provider.id],
      ),
    ]);
    const s = stats.rows[0] ?? {};
    const n = (k: string) => Number(s[k] ?? 0);
    return {
      provider: { id: this.#engine.provider.id, label: this.#engine.provider.label, configured: this.#engine.provider.configured, demo: this.#engine.provider.demo },
      schedulerEnabled: this.#engine.config.enabled,
      lastSuccessAt: cursors.rows[0]?.last ?? null,
      pendingCursors: Number(cursors.rows[0]?.pending ?? 0),
      limits: this.#engine.config,
      rules: n("rules"), enabledRules: n("enabled_rules"), owners: n("owners"), notices: n("notices"),
      callsToday: n("calls_today"), runsToday: n("runs_today"), failedToday: n("failed_today"),
      notificationsToday: n("notifications_today"), running: n("running"),
      recentRuns: runs.rows,
    };
  }
}

/** 只放行 http(s) 原文链接，防止 javascript: 等协议进入页面。 */
export function safeUrl(value: unknown): string | null {
  if (typeof value !== "string" || !value) return null;
  try {
    const url = new URL(value);
    return url.protocol === "https:" || url.protocol === "http:" ? url.toString() : null;
  } catch {
    return null;
  }
}
