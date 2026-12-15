import type { Pool } from "pg";
import { setTimeout as sleep } from "node:timers/promises";
import { withTransaction, type Queryable } from "../db.ts";
import { AppError } from "../errors.ts";
import { ProviderError, type TenderProvider } from "./provider.ts";
import { shanghaiDayStart } from "./spec.ts";

/** 剑鱼币预估单价。仅用于控制平台上游预算，用户解锁积分单独结算。 */
export const RADAR_COINS = { search: 20, detail: 100 } as const;

export async function dailyUsage(db: Queryable, day: Date) {
  // 013 的历史检索可能合并了多次调用。详情的版本号包含 0，公告删除后仍保留。
  const { rows: [row] } = await db.query(
    `SELECT coalesce(sum(units),0) AS calls,
            coalesce(sum(units) FILTER (WHERE notice_version IS NOT NULL OR notice_id IS NOT NULL),0) AS details
       FROM radar_call_attempts
      WHERE started_at >= $1 AND started_at < $1::timestamptz + interval '24 hours'`, [day]);
  const calls = Number(row.calls);
  const details = Number(row.details);
  return { calls, coins: (calls - details) * RADAR_COINS.search + details * RADAR_COINS.detail };
}

export type CallTarget = { runId: string } | { noticeId: string; version: number };
type CallLimits = { platformDailyCallLimit: number; platformDailyCoinLimit: number };
type Reservation = { kind: "cached" } | { kind: "wait"; id: string } | { kind: "start"; id: string };

// 全局短事务串行预留。网络请求和等候者都不占用连接或数据库锁。
export async function reserveCall(pool: Pool, clock: () => Date, limits: CallLimits, target: CallTarget): Promise<Reservation> {
  return withTransaction(pool, async client => {
    await client.query("SELECT pg_advisory_xact_lock(hashtext('radar:daily-calls'))");
    const detail = "noticeId" in target ? target : null;
    if (detail) {
      const key = [detail.noticeId, detail.version];
      if ((await client.query("SELECT 1 FROM radar_notice_details WHERE notice_id=$1 AND notice_version=$2", key)).rowCount) {
        return { kind: "cached" };
      }
      const active = await client.query(
        `SELECT id FROM radar_call_attempts WHERE notice_id=$1 AND notice_version=$2
          AND state='running' AND lease_until > clock_timestamp() LIMIT 1`, key);
      if (active.rowCount) return { kind: "wait", id: active.rows[0].id };
    }
    // 取得锁后再取北京时间，避免跨日等待的请求仍占用昨天的额度。
    const now = clock();
    const used = await dailyUsage(client, shanghaiDayStart(now));
    if (used.calls + 1 > limits.platformDailyCallLimit) {
      throw new AppError("quota_exceeded", { message: "平台当日数据源调用已达上限，请明天再试。" });
    }
    const cost = detail ? RADAR_COINS.detail : RADAR_COINS.search;
    if (used.coins + cost > limits.platformDailyCoinLimit) {
      throw new AppError("quota_exceeded", { message: "平台今日数据源预算不足以完成本次查询，请明天再试。" });
    }
    const result = await client.query(
      `INSERT INTO radar_call_attempts(started_at,run_id,notice_id,notice_version,state,lease_until)
       VALUES ($1,$2,$3,$4,'running',clock_timestamp()+interval '45 seconds') RETURNING id`,
      [now, "runId" in target ? target.runId : null, detail?.noticeId, detail?.version]);
    return { kind: "start", id: result.rows[0].id };
  });
}

export async function finishCall(db: Queryable, id: string, success: boolean): Promise<void> {
  await db.query("UPDATE radar_call_attempts SET state=$2,lease_until=NULL WHERE id=$1",
    [id, success ? "succeeded" : "failed"]);
}

export async function fetchDetail(pool: Pool, reservation: Reservation, target: {
  noticeId: string; sourceNoticeId: string; version: number;
}, fetch: NonNullable<TenderProvider["detail"]>): Promise<void> {
  if (reservation.kind === "cached") return;
  if (reservation.kind === "wait") {
    for (let i = 0; i < 100; i++) {
      await sleep(Math.min(50 * (i + 1), 250));
      const { rows } = await pool.query("SELECT state FROM radar_call_attempts WHERE id=$1", [reservation.id]);
      if (rows[0]?.state === "succeeded") return;
      if (rows[0]?.state !== "running") throw new ProviderError("network", "详情获取失败");
    }
    throw new ProviderError("timeout", "详情获取超时");
  }
  try {
    const detail = await fetch(target.sourceNoticeId, AbortSignal.timeout(20_000));
    await withTransaction(pool, async client => {
      const inserted = await client.query(
        `INSERT INTO radar_notice_details (notice_id,notice_version,detail)
         SELECT notice_id,version,$3::jsonb FROM radar_notices WHERE notice_id=$1 AND version=$2
         ON CONFLICT DO NOTHING`, [target.noticeId, target.version, JSON.stringify(detail)]);
      if (!inserted.rowCount) throw new ProviderError("format", "公告版本有变动");
      await finishCall(client, reservation.id, true);
    });
  } catch (error) {
    await finishCall(pool, reservation.id, false);
    throw error;
  }
}
