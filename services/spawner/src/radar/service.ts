/**
 * 商机雷达用户侧服务：规则 CRUD、商机列表/详情、收藏跟进、站内消息、执行记录。
 *
 * 身份只来自 Spawner 会话（SessionUser），所有查询都带 owner_id 条件；
 * 客户端提交的 tenantId / ownerId 一律忽略。公告库共享不代表租户数据共享：
 * 详情只对「自己的规则命中过」或「自己收藏/跟进过」的公告开放。
 */

import { opportunities, closingSoon, todayOnly } from "./opportunities.ts";
import { PublicRadarScan } from "./public-scan.ts";
import { checkContacts } from "./contact-checks.ts";
import type { ContactProvider } from "./official-contacts.ts";
import { extractContactsText, isStubDetail } from "./extract-contacts.ts";
import { enrichContacts } from "./enrich-contacts.ts";
import { fetchDetail, RADAR_COINS } from "./calls.ts";
import type { NoticeDetail } from "./provider.ts";
import type { Pool, PoolClient } from "pg";
import { ProviderError } from "./provider.ts";
import { providerMessage } from "./engine.ts";
import { writeAudit } from "../audit.ts";
import { withTransaction } from "../db.ts";
import { AppError } from "../errors.ts";
import type { SessionUser } from "../auth/sessions.ts";
import type { CreditsService } from "../credits/service.ts";
import { CreditBudgetService } from "../credits/budget.ts";
import { setTimeout as sleep } from "node:timers/promises";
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
  tab: "all" | "starred" | "following" | "hidden";
  today?: boolean;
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
    today: params.get("today") === "1",
    tab: tab === "hidden" || tab === "starred" || tab === "following" ? tab : "all",
    type: type && (NOTICE_TYPES as readonly string[]).includes(type) ? type : null,
    q: params.get("q")?.trim().slice(0, 40) || null,
    region: params.get("region")?.trim().slice(0, 20) || null,
    closingSoon: params.get("closing") === "1",
    sort: sort === "deadline" || sort === "budget" ? sort : "published",
    limit: Math.max(1, num("limit", 20, 50)),
    offset: num("offset", 0, 2_147_483_647),
  };
}

const visibleNotification = `NOT EXISTS (SELECT 1 FROM radar_followups f
  WHERE f.owner_id=$1 AND f.notice_id=radar_notifications.notice_id AND f.hidden_at IS NOT NULL)`;

export class RadarService {
  readonly publicScan = new PublicRadarScan();
  readonly #pool: Pool;
  readonly #engine: RadarEngine;

  #credits: CreditsService | null = null;
  readonly #contacts: ContactProvider | null;

  constructor(pool: Pool, engine: RadarEngine, credits?: CreditsService | null, contacts?: ContactProvider | null) {
    this.#pool = pool;
    this.#engine = engine;
    this.#credits = credits ?? null;
    this.#contacts = contacts ?? null;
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
    const [counts, provider, unread] = await Promise.all([
      this.#pool.query<Record<string, string>>(
        `${opportunities}
         SELECT count(*) FILTER (WHERE ${todayOnly}) AS today_new, count(*) AS total,
                count(*) FILTER (WHERE ${closingSoon}) AS closing_soon,
                count(*) FILTER (WHERE n.starred) AS starred,
                count(*) FILTER (WHERE n.followup_status IN ('following','bidding')) AS following
           FROM opportunities n WHERE n.hidden_at IS NULL`,
        [user.userId, now],
      ),
      this.#pool.query<{ last: Date | null }>(
        `SELECT max(last_success_at) AS last FROM radar_provider_cursors WHERE provider_id = $1`,
        [this.#engine.provider.id],
      ),
      this.#pool.query<{ n: string }>(
        `SELECT count(*) AS n FROM radar_notifications WHERE recipient_id = $1 AND read_at IS NULL AND ${visibleNotification}`,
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
    const params: unknown[] = [user.userId, now];
    const where = [query.tab === "hidden" ? "n.hidden_at IS NOT NULL" : "n.hidden_at IS NULL"];
    if (query.today) where.push(todayOnly);
    if (query.closingSoon) where.push(closingSoon);
    const push = (value: unknown) => { params.push(value); return `$${params.length}`; };
    if (query.tab === "starred") where.push("n.starred");
    if (query.tab === "following") where.push("n.followup_status IN ('following','bidding')");
    if (query.q) {
      const p = push(`%${query.q.replace(/[%_\\]/g, (m) => `\\${m}`)}%`);
      where.push(`(n.title ILIKE ${p} OR n.buyer ILIKE ${p} OR n.project_no ILIKE ${p})`);
    }
    if (query.region) where.push(`n.region_name ILIKE ${push(`%${query.region.replace(/[%_\\]/g, (m) => `\\${m}`)}%`)}`);
    const filtered = `${opportunities} SELECT n.* FROM opportunities n WHERE ${where.join(" AND ")}`;
    const typeFilter = query.type ? ` AND n.notice_type = ${push(query.type)}` : "";
    const order = query.sort === "deadline"
      ? `n.next_end ASC NULLS LAST, n.published_at DESC NULLS LAST`
      : query.sort === "budget" ? "n.budget_cny DESC NULLS LAST, n.published_at DESC NULLS LAST" : "n.published_at DESC NULLS LAST, n.matched_at DESC";
    const limitP = push(query.limit);
    const offsetP = push(query.offset);
    const [rows, types, rules] = await Promise.all([
      this.#pool.query(`${filtered}${typeFilter} ORDER BY ${order}, n.notice_id LIMIT ${limitP} OFFSET ${offsetP}`, params),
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
    const items = rows.rows.map((row) => this.noticeView(row, now, ruleNames));
    await this.mergeEnrichment(items);
    return {
      items,
      total: query.type ? typeCounts[query.type] ?? 0 : total,
      typeCounts,
      demo: this.#engine.provider.demo,
    };
  }

  /**
   * 自动化丰富管线结果合并（2026-12-17）：批量把 radar_notice_enrichment 的
   * 联系方式/预算/截止时间并入商机视图。enrich 的预算/截止优先级高于 search 层
   * （后者本来就恒为空）。
   */
  private async mergeEnrichment(items: Array<Record<string, any>>) {
    if (items.length === 0) return;
    const ids = items.map((i) => i.noticeId);
    const { rows } = await this.#pool.query<{
      notice_id: string; hits: unknown; budget_cny: string | null; deadline_at: Date | null; status: string; enriched_at: Date;
    }>(
      `SELECT notice_id, hits, budget_cny, deadline_at, status, enriched_at FROM radar_notice_enrichment WHERE notice_id = ANY($1)`,
      [ids],
    );
    const byId = new Map(rows.map((r) => [r.notice_id, r]));
    for (const item of items) {
      const e = byId.get(item.noticeId);
      if (!e) continue;
      const hits = (e.hits ?? []) as Array<{ phones: string[]; emails: string[]; source: string }>;
      const phones = [...new Set(hits.flatMap((h) => h.phones ?? []))];
      item.enrichment = {
        phones,
        hitCount: hits.length,
        status: e.status,
        enrichedAt: e.enriched_at instanceof Date ? e.enriched_at.toISOString() : null,
      };
      if (item.budgetCny === null && e.budget_cny !== null) item.budgetCny = Number(e.budget_cny);
      if (!item.deadlineAt && e.deadline_at) item.deadlineAt = e.deadline_at instanceof Date ? e.deadline_at.toISOString() : null;
    }
  }

  private noticeView(row: Record<string, any>, now: Date, ruleNames: Map<string, string>) {
    const deadlineDate = row.deadline_date ?? null;
    return {
      noticeId: row.notice_id,
      sourceNoticeId: row.source_notice_id,
      provider: row.provider,
      demo: row.provider === "fixture",
      adoptPrice: row.provider === "fixture" ? 0 : ADOPT_DETAIL_PRICE,
      projectNo: row.project_no,
      title: row.title,
      buyer: row.buyer,
      regionName: row.region_name,
      noticeType: row.notice_type,
      budgetCny: row.budget_cny === null ? null : Number(row.budget_cny),
      publishedAt: iso(row.published_at),
      detailStale: Boolean(row.detail_stale),
      parseWarnings: (row.parse_warnings ?? []) as string[],
      hidden: Boolean(row.hidden_at),
      signupDeadlineAt: iso(row.signup_at),
      signupDeadlineDate: row.signup_date ?? null,
      nextDeadlineKind: !row.next_end ? null : row.next_end.getTime() === row.signup_end?.getTime() ? "signup" : "bid",
      nextRemainingDays: remainingDays({ deadlineAt: row.next_end, deadlineDate: null }, now),
      bidExpired: Boolean(row.bid_end && row.bid_end <= now),
      deadlineAt: iso(row.deadline_at),
      deadlineDate,
      remainingDays: remainingDays({ deadlineAt: row.deadline_at, deadlineDate }, now),
      sourceUrl: safeUrl(row.source_url),
      summary: row.summary,
      // 列表摘要宽松提取的电话/邮箱线索（零成本，正文截断窗口偶尔会落入明文）。
      listContacts: extractContactsText(row.summary),
      version: row.version,
      starred: Boolean(row.starred),
      adoptedAt: row.adopted_at ? iso(row.adopted_at) : null,
      followupStatus: row.followup_status ?? "none",
      matchedAt: iso(row.matched_at),
      rules: ((row.rule_ids ?? []) as string[]).map((id) => ({ ruleId: id, name: ruleNames.get(id) ?? "已删除的监测" })),
      reason: row.reason ?? null,
    };
  }

  /**
   * 自动化丰富管线回填（2026-12-17）：对该用户已命中但未 enrich 的公告批量入队。
   * 幂等——AutoEnricher 自身跳过已完成的；返回入队数量供 UI 提示。
   */
  async backfillEnrichment(user: SessionUser) {
    const enricher = this.#engine.autoEnricher;
    if (!enricher) throw new AppError("service_unavailable", { message: "丰富管线未启用。" });
    const { rows } = await this.#pool.query<{
      notice_id: string; title: string; buyer: string | null; region_name: string | null; summary: string | null;
    }>(
      `SELECT DISTINCT n.notice_id, n.title, n.buyer, n.region_name, n.summary
       FROM radar_matches m JOIN radar_notices n ON n.notice_id = m.notice_id
       WHERE m.owner_id = $1 AND n.notice_id NOT IN (SELECT notice_id FROM radar_notice_enrichment)
       LIMIT 20`,
      [user.userId],
    );
    await enricher.enqueue(rows.map((r) => ({
      noticeId: r.notice_id, title: r.title, buyer: r.buyer, regionName: r.region_name, summary: r.summary,
    })));
    return { queued: rows.length };
  }

  async dismissOpportunity(user: SessionUser, noticeId: string, ip: string) {
    await this.getNotice(user, noticeId);
    return withTransaction(this.#pool, async client => {
      const changed = await client.query(
        `INSERT INTO radar_followups(owner_id,tenant_id,notice_id,hidden_at) VALUES ($1,$2,$3,now())
         ON CONFLICT (owner_id,notice_id) DO UPDATE SET hidden_at=now() WHERE radar_followups.hidden_at IS NULL`,
        [user.userId,user.tenantId,noticeId]);
      if (!changed.rowCount) throw new AppError("not_found", { message: "商机已隐藏。" });
      // 即使用户紧接着恢复商机，隐藏前已派出的请求也不得写回旧结果。
      await client.query(`UPDATE radar_contact_checks SET lease_id=NULL, lease_until=NULL
        WHERE owner_id=$1 AND notice_id=$2 AND lease_id IS NOT NULL`, [user.userId, noticeId]);
      await writeAudit(client, { actorUserId: user.userId, actorIp: ip, action: "radar.opportunity_dismissed", targetType: "radar_notice", targetId: noticeId });
      return { hidden: changed.rowCount };
    });
  }

  async restoreOpportunity(user: SessionUser, noticeId: string, ip: string) {
    return withTransaction(this.#pool, async client => {
      const changed = await client.query(
        `UPDATE radar_followups SET hidden_at=NULL WHERE owner_id=$1 AND notice_id=$2 AND hidden_at IS NOT NULL`,
        [user.userId,noticeId]);
      if (!changed.rowCount) throw new AppError("not_found", { message: "未找到已隐藏的商机。" });
      await client.query("UPDATE radar_matches SET hidden_at=NULL WHERE owner_id=$1 AND notice_id=$2 AND hidden_at IS NOT NULL", [user.userId,noticeId]);
      await writeAudit(client, { actorUserId: user.userId, actorIp: ip, action: "radar.opportunity_restored", targetType: "radar_notice", targetId: noticeId });
      return { restored: changed.rowCount };
    });
  }

  async getNotice(user: SessionUser, noticeId: string) {
    const now = this.now();
    const { rows } = await this.#pool.query(
      `${opportunities} SELECT * FROM opportunities WHERE notice_id=$3 AND hidden_at IS NULL`,
      [user.userId, now, noticeId],
    );
    const row = rows[0];
    if (!row) throw new AppError("not_found", { message: "这条商机不存在，或不在你的监测范围内。" });
    const [versions, rules] = await Promise.all([
      this.#pool.query(`SELECT version, change_kind, changed_fields, created_at FROM radar_notice_versions WHERE notice_id = $1 ORDER BY version DESC`, [noticeId]),
      this.#pool.query<{ rule_id: string; name: string }>(`SELECT rule_id, name FROM radar_rules WHERE owner_id = $1`, [user.userId]),
    ]);
    const notice = { ...this.noticeView(row, now, new Map(rules.rows.map((r) => [r.rule_id, r.name]))), note: row.note ?? null };
    await this.mergeEnrichment([notice]);
    return {
      notice,
      versions: versions.rows.map((v) => ({ version: v.version, changeKind: v.change_kind, changedFields: v.changed_fields, createdAt: iso(v.created_at) })),
    };
  }

  /** 首次解锁或显式刷新。普通 GET 绝不触发供应商请求。 */
  async adoptNotice(user: SessionUser, noticeId: string, expectedVersion?: unknown) {
    const { notice } = await this.getNotice(user, noticeId);
    if (expectedVersion !== undefined && notice.version !== expectedVersion) {
      throw new AppError("invalid_request", { message: "公告已变更，请重新打开后确认。" });
    }
    if (notice.adoptedAt && !notice.detailStale) return this.getNoticeDetail(user, noticeId);

    // 解锁原文扣 80 积分（2026-12-07 用户拍板：每人每条首次都扣，与平台
    // 缓存命中无关；余额不足硬拦截）。演示数据源不产生真实费用，豁免扣费。
    const chargeable = !notice.adoptedAt && !notice.demo;
    const idempotencyKey = `radar_detail:${user.userId}:${noticeId}`;
    if (chargeable && !this.#credits) throw new AppError("service_unavailable", { message: "积分服务暂不可用。" });
    const hold = chargeable && this.#credits
      ? await this.#credits.reserveRadarDetail(user.userId, idempotencyKey, ADOPT_DETAIL_PRICE) : null;
    if (hold?.kind === "wait") {
      // 相同账号、相同公告的重复点击只读首个请求的结果，不预留第二笔，也不触发上游调用。
      for (let i = 0; i < 110; i++) {
        await sleep(Math.min(50 * (i + 1), 250));
        const { rows } = await this.#pool.query("SELECT status FROM credit_reservations WHERE id=$1 AND user_id=$2", [hold.id,user.userId]);
        if (rows[0]?.status === "settled") return this.getNoticeDetail(user, noticeId);
        if (rows[0]?.status !== "active") break;
      }
      throw new AppError("service_unavailable", { message: "首次解锁暂未完成，请稍后重新打开。" });
    }
    try {
      const cached = await this.#pool.query("SELECT 1 FROM radar_notice_details WHERE notice_id=$1 AND notice_version=$2", [noticeId,notice.version]);
      if (!cached.rowCount) {
        const provider = this.#engine.provider;
        const getDetail = provider.detail?.bind(provider);
        if (provider.id !== notice.provider || !provider.configured || !getDetail) {
          throw new AppError("service_unavailable", { message: "当前数据源不支持查看此公告的完整内容。" });
        }
        const reservation = await this.#engine.reserve({ noticeId, version: notice.version });
        try {
          await fetchDetail(this.#pool, reservation, notice, getDetail);
        } catch (error) {
          const kind = error instanceof ProviderError ? error.kind : "network";
          throw new AppError("service_unavailable", { message: `获取完整内容失败：${providerMessage(kind)}` });
        }
      }
      // 桩详情免扣费（2026-12-16 付费实测：政采/合同/信用信息类公告的付费详情
      // 只有「所属地区+点击查看公告来源+标题」一行桩文本，无正文、无预算、无截止。
      // 用户为这样的内容付 80 积分是对付费信任的直接伤害；桩判定保守，宁可漏判）。
      const { rows: [stored] } = await this.#pool.query<{ detail: NoticeDetail }>(
        "SELECT detail FROM radar_notice_details WHERE notice_id=$1 AND notice_version=$2",
        [noticeId, notice.version]);
      const stub = stored ? isStubDetail(stored.detail?.contentText) : false;
      // 和扣费同一事务确认版本及写入权益。版本在网络请求期间变化时不扣费。
      const grant = async (client: PoolClient) => {
        const current = await client.query("SELECT 1 FROM radar_notices WHERE notice_id=$1 AND version=$2 FOR SHARE", [noticeId,notice.version]);
        if (!current.rowCount) throw new AppError("invalid_request", { message: "公告已变更，请重新打开后确认。" });
        const saved = await client.query(
          `INSERT INTO radar_followups (owner_id,tenant_id,notice_id,adopted_at)
           VALUES ($1,$2,$3,now())
           ON CONFLICT (owner_id,notice_id) DO UPDATE SET adopted_at=COALESCE(radar_followups.adopted_at,now())
           WHERE radar_followups.hidden_at IS NULL`, [user.userId,user.tenantId,noticeId]);
        if (!saved.rowCount) throw new AppError("not_found", { message: "商机已隐藏，未解锁。" });
      };
      if (chargeable && this.#credits && !stub) {
        const charge = await this.#credits.charge({
          userId: user.userId,
          kind: "consume",
          source: "radar_detail",
          priceCredits: ADOPT_DETAIL_PRICE,
          costCny: 0,
          refId: noticeId,
          detail: { noticeId, cacheHit: cached.rows.length > 0 },
          idempotencyKey, radarReservationId: hold?.kind === "reserved" ? hold.id : undefined,
        }, grant);
        if (!charge.applied && !charge.duplicate) throw new AppError("insufficient_credits", { message: "积分扣款未完成，未解锁。" });
      } else {
        await withTransaction(this.#pool, grant);
        // 桩详情跳过扣费：释放积分预留，权益照常授予。
        if (stub && hold?.kind === "reserved") await new CreditBudgetService(this.#pool).release(hold.id);
      }
    } catch (error) {
      if (hold?.kind === "reserved") await new CreditBudgetService(this.#pool).release(hold.id);
      throw error;
    }
    return this.getNoticeDetail(user, noticeId);
  }

  /** 完整内容：仅已采用的用户可见；缓存命中不再产生任何费用。 */
  async getNoticeDetail(user: SessionUser, noticeId: string) {
    const { notice, versions } = await this.getNotice(user, noticeId);
    if (!notice.adoptedAt) throw new AppError("forbidden", { message: "请先解锁原文。" });
    const { rows } = await this.#pool.query<{ detail: NoticeDetail; fetched_at: Date; notice_version: number }>(
      `SELECT detail, fetched_at, notice_version FROM radar_notice_details WHERE notice_id=$1 AND notice_version<=$2
       ORDER BY notice_version DESC LIMIT 1`, [noticeId,notice.version]);
    const snapshot = rows[0];
    if (!snapshot) throw new AppError("not_found", { message: "完整内容尚未获取，请刷新详情。" });
    // 桩详情标记 + 正文宽松提取的联系方式线索（只对完整全文形态有产出）。
    // 提取结果是提示线索不是核验结论，客户端必须与官方核验结果分开展示。
    const detailContacts = extractContactsText(snapshot.detail.contentText);
    return {
      notice, versions,
      detail: { ...snapshot.detail, sourceUrl: safeUrl(snapshot.detail.sourceUrl) },
      detailVersion: snapshot.notice_version,
      detailFetchedAt: snapshot.fetched_at.toISOString(),
      adoptedAt: notice.adoptedAt,
      stub: isStubDetail(snapshot.detail.contentText),
      detailContacts,
    };
  }

  async contactCheck(user: SessionUser, noticeId: string, body: Record<string, unknown>) {
    const { notice } = await this.getNotice(user, noticeId);
    if (!notice.adoptedAt) throw new AppError("forbidden", { message: "请先解锁原文。" });
    if (notice.detailStale || notice.version !== body.expectedVersion) {
      throw new AppError("invalid_request", { message: "当前详情已过期，请刷新后再核实联系方式。" });
    }
    // 管理台可在运行中切换数据源。解锁历史详情不等于仍可使用原数据源检索。
    const enabled = () => {
      const { provider, config } = this.#engine;
      return config.enabled && config.contactDailyLimit > 0 && !notice.demo &&
        provider.configured && !provider.demo && provider.id === notice.provider;
    };
    const disabled = { status: "disabled", version: notice.version } as const;
    if (!this.#contacts || !enabled()) return disabled;
    const target = {
      noticeId, version: notice.version, title: notice.title, buyer: notice.buyer,
      projectNo: notice.projectNo, publishedAt: notice.publishedAt,
    };
    const result = await checkContacts(this.#pool, this.#contacts, user.userId, target, body.refresh === true,
      this.#engine.config.contactDailyLimit, () => this.now(), enabled);
    const current = await this.getNotice(user, noticeId);
    if (current.notice.version !== target.version || !current.notice.adoptedAt || current.notice.detailStale) {
      throw new AppError("invalid_request", { message: "公告已更正，请先刷新详情。" });
    }
    return enabled() ? result : disabled;
  }

  /**
   * 免费联系方式瀑布抓取（2026-12-16 PR3）：搜索引擎 + 转载站/官网公开页面。
   * 不消耗剑鱼币、不消耗积分。结果只标注机构公开办公电话，供人工核对。
   * 结果不入库缓存——公开页面内容会变，每次现取现给，命中代价仅几次 HTTP。
   */
  async enrichNoticeContacts(user: SessionUser, noticeId: string) {
    const { notice } = await this.getNotice(user, noticeId);
    if (!notice.adoptedAt) throw new AppError("forbidden", { message: "请先解锁原文。" });
    const result = await enrichContacts({
      title: notice.title,
      buyerName: notice.buyer,
      regionName: notice.regionName,
      // 摘要里常有代理机构全名（剑鱼 summary 截断但前 100 字符通常含代理线索）
      extraText: (notice as unknown as { summary?: string }).summary ?? null,
    });
    await writeAudit(this.#pool, {
      actorUserId: user.userId, actorIp: null,
      action: "radar.contacts_enriched", targetType: "radar_notice", targetId: noticeId,
      metadata: { hits: result.hits.length, phones: result.hits.flatMap((h) => h.phones).length },
    });
    return { noticeId, ...result };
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
         FROM radar_notifications WHERE recipient_id = $1 AND ${visibleNotification} ORDER BY created_at DESC, id DESC LIMIT $2`,
      [user.userId, Math.max(1, Math.min(100, limit))],
    );
    const unread = await this.#pool.query<{ n: string }>(`SELECT count(*) AS n FROM radar_notifications WHERE recipient_id = $1 AND read_at IS NULL AND ${visibleNotification}`, [user.userId]);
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
      await this.#pool.query(`UPDATE radar_notifications SET read_at = now() WHERE recipient_id = $1 AND read_at IS NULL AND ${visibleNotification}`, [user.userId]);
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
    const [stats, runs, cursors, usage] = await Promise.all([

      this.#pool.query<Record<string, string>>(
        `SELECT
           (SELECT count(*) FROM radar_rules WHERE deleted_at IS NULL) AS rules,
           (SELECT count(*) FROM radar_rules WHERE deleted_at IS NULL AND enabled) AS enabled_rules,
           (SELECT count(DISTINCT owner_id) FROM radar_rules WHERE deleted_at IS NULL) AS owners,
           (SELECT count(*) FROM radar_notices) AS notices,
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
      this.#engine.usageToday(),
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
      callsToday: usage.calls, coinsToday: usage.coins, coinRates: RADAR_COINS,
      runsToday: n("runs_today"), failedToday: n("failed_today"),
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
