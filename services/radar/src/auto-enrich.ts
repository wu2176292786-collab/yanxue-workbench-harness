/**
 * 自动化丰富管线（2026-12-17）：新命中公告后台免费补齐。
 *
 * 设计：
 * - 触发点：engine 每次 run 结束后，对 fresh 命中异步启动（不阻塞 run）；
 * - 成本：全部走免费瀑布（tier0 政采网/tier1.5 代理库/tier1 搜索代理），
 *   零剑鱼币、零积分；代理流量每条约几百 KB；
 * - 并发：单 worker 串行队列，防对搜索引擎/政采网的请求洪峰；
 * - 幂等：notice_id 主键，失败/零命中也记录（避免反复重试烧代理流量）；
 * - 预算/截止：tier0 详情页全文里按正则提取，写回 enrichment 表供 UI 展示。
 */

import type { Pool } from "pg";
import { enrichContacts } from "./enrich-contacts.ts";

export interface EnrichJob {
  noticeId: string;
  title: string;
  buyer: string | null;
  regionName: string | null;
  summary: string | null;
}

/** 从全文本里提取预算（人民币分）。覆盖「预算金额：45万元」「预算：1200000元」两态。 */
export function extractBudgetCny(text: string): number | null {
  const m = text.match(/预算(?:金额|价)?[：:\s]*(?:人民币)?\s*([0-9]+(?:\.[0-9]+)?)\s*(万)?\s*元/);
  if (!m) return null;
  const base = parseFloat(m[1]!);
  if (!Number.isFinite(base) || base <= 0) return null;
  return Math.round(base * (m[2] ? 10_000 : 1) * 100);
}

/**
 * 从全文本提取截止时间。
 * 两种语序都要覆盖（2026-12-17 实测政采网原文）：
 * - 「投标截止时间：2027年01月06日 10点00分」（关键词在前）
 * - 「并于 2027年01月06日 10点00分 前递交投标文件」（关键词在后）
 * 实现：先找日期时间，再验证 ±60 字符窗口内有截止类关键词。
 */
export function extractDeadlineAt(text: string): Date | null {
  const KEY = /递交投标文件|提交响应文件|投标截止|报名截止|响应文件开启|截止时间|磋商时间|开标时间/;
  const scan = (y: string, mo: string, d: string, h: string | undefined, mi: string | undefined, idx: number): Date | null => {
    const win = text.slice(Math.max(0, idx - 60), idx + 60);
    if (!KEY.test(win)) return null;
    const hour = h ? +h : 9;
    const minute = mi ? +mi : 0;
    if (hour > 23 || minute > 59) return null;
    return new Date(Date.UTC(+y, +mo - 1, +d, hour - 8, minute));
  };
  // 中文格式
  for (const m of text.matchAll(/(20\d{2})\s*年\s*(\d{1,2})\s*月\s*(\d{1,2})\s*日\s*(\d{1,2})\s*[时点:]\s*(\d{1,2})\s*分?/g)) {
    const r = scan(m[1]!, m[2]!, m[3]!, m[4], m[5], m.index ?? 0);
    if (r) return r;
  }
  // ISO 格式
  for (const m of text.matchAll(/(20\d{2})-(\d{1,2})-(\d{1,2})[T\s]+(\d{1,2}):(\d{2})/g)) {
    const r = scan(m[1]!, m[2]!, m[3]!, m[4], m[5], m.index ?? 0);
    if (r) return r;
  }
  return null;
}

export class AutoEnricher {
  #pool: Pool;
  #queue: EnrichJob[] = [];
  #working = false;

  constructor(pool: Pool) {
    this.#pool = pool;
  }

  /** 入队一批公告；已 enrich 过的跳过。 */
  async enqueue(jobs: EnrichJob[]): Promise<void> {
    if (jobs.length === 0) return;
    const { rows } = await this.#pool.query<{ notice_id: string }>(
      `SELECT notice_id FROM radar_notice_enrichment WHERE notice_id = ANY($1)`,
      [jobs.map((j) => j.noticeId)],
    );
    const done = new Set(rows.map((r) => r.notice_id));
    for (const job of jobs) {
      if (!done.has(job.noticeId) && !this.#queue.some((q) => q.noticeId === job.noticeId)) {
        this.#queue.push(job);
      }
    }
    if (!this.#working) void this.#drain();
  }

  async #drain(): Promise<void> {
    if (this.#working) return;
    this.#working = true;
    try {
      while (this.#queue.length > 0) {
        const job = this.#queue.shift()!;
        try {
          await this.#enrichOne(job);
        } catch (e) {
          // 单条失败不阻塞队列
          await this.#pool.query(
            `INSERT INTO radar_notice_enrichment (notice_id, status, error, enriched_at)
             VALUES ($1, 'failed', $2, now())
             ON CONFLICT (notice_id) DO UPDATE SET status='failed', error=$2, enriched_at=now()`,
            [job.noticeId, (e as Error).message.slice(0, 300)],
          ).catch(() => {});
        }
      }
    } finally {
      this.#working = false;
    }
  }

  async #enrichOne(job: EnrichJob): Promise<void> {
    await this.#pool.query(
      `INSERT INTO radar_notice_enrichment (notice_id, status, enriched_at)
       VALUES ($1, 'running', now()) ON CONFLICT (notice_id) DO NOTHING`,
      [job.noticeId],
    );
    const result = await enrichContacts({
      title: job.title,
      buyerName: job.buyer,
      regionName: job.regionName,
      extraText: job.summary,
    });
    // 从瀑布收集到的全文提取预算/截止（tier0/代理官网详情页文本）
    let budgetCny: number | null = null;
    let deadlineAt: Date | null = null;
    for (const text of result.texts ?? []) {
      budgetCny ??= extractBudgetCny(text);
      deadlineAt ??= extractDeadlineAt(text);
      if (budgetCny !== null && deadlineAt !== null) break;
    }
    await this.#pool.query(
      `INSERT INTO radar_notice_enrichment (notice_id, hits, attempts, budget_cny, deadline_at, status, enriched_at)
       VALUES ($1, $2::jsonb, $3::jsonb, $4, $5, 'done', now())
       ON CONFLICT (notice_id) DO UPDATE SET hits=$2::jsonb, attempts=$3::jsonb, budget_cny=$4, deadline_at=$5, status='done', enriched_at=now()`,
      [job.noticeId, JSON.stringify(result.hits), JSON.stringify(result.attempts), budgetCny, deadlineAt],
    );
  }

  get queueSize(): number {
    return this.#queue.length;
  }
}
