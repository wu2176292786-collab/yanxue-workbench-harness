/**
 * Narrow credits port used by radar unlock. Production injects Spawner's
 * CreditsService so charge + grant stay in one database transaction.
 * CreditBudgetService is local so stub-detail refunds do not import the
 * rest of the billing stack.
 */

import type { Pool, PoolClient } from "pg";
import { withTransaction } from "./db.ts";

export interface ChargeInput {
  userId: string;
  kind: "consume";
  source: "radar_detail";
  priceCredits: number;
  costCny: number;
  refId?: string | null;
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

export type RadarHold =
  | { kind: "paid" }
  | { kind: "wait"; id: string }
  | { kind: "reserved"; id: string };

export interface CreditsService {
  reserveRadarDetail(userId: string, key: string, price: number): Promise<RadarHold>;
  charge(input: ChargeInput, onPaid?: (client: PoolClient) => Promise<void>): Promise<ChargeOutcome>;
}

export type BudgetState = "active" | "settled" | "released" | "expired";
export interface BudgetReservation {
  id: string;
  userId: string;
  amountCredits: number;
  status: BudgetState;
  expiresAt: Date;
}

export class BudgetError extends Error {
  readonly code: "insufficient_credits" | "reservation_not_found";
  constructor(code: "insufficient_credits" | "reservation_not_found", message: string) {
    super(message);
    this.code = code;
  }
}

/** Same reservation release path Spawner uses after a stub unlock. */
export class CreditBudgetService {
  private readonly pool: Pool;
  constructor(pool: Pool, _ttlMs = 120_000) {
    this.pool = pool;
  }

  async release(id: string): Promise<BudgetReservation> {
    return withTransaction(this.pool, async (client) => {
      const reservation = await this.lockActive(client, id);
      if (!reservation) return this.finished(client, id);
      await client.query(
        "UPDATE credit_wallets SET reserved_credits=GREATEST(0,reserved_credits-$2),updated_at=now() WHERE user_id=$1",
        [reservation.user_id, reservation.amount_credits],
      );
      const row = await client.query<any>(
        "UPDATE credit_reservations SET status='released',finished_at=now() WHERE id=$1 RETURNING *",
        [id],
      );
      return this.map(row.rows[0]);
    });
  }

  private async lockActive(c: PoolClient, id: string): Promise<any | null> {
    const q = await c.query<any>("SELECT * FROM credit_reservations WHERE id=$1 FOR UPDATE", [id]);
    const row = q.rows[0];
    if (!row) throw new BudgetError("reservation_not_found", "预留不存在");
    if (row.status !== "active") return null;
    if (new Date(row.expires_at).getTime() <= Date.now()) {
      await this.releaseLocked(c, id);
      return null;
    }
    return row;
  }

  private async releaseLocked(c: PoolClient, id: string): Promise<void> {
    const q = await c.query<any>("SELECT user_id,amount_credits FROM credit_reservations WHERE id=$1 FOR UPDATE", [id]);
    const r = q.rows[0];
    if (!r) return;
    await c.query(
      "UPDATE credit_wallets SET reserved_credits=GREATEST(0,reserved_credits-$2),updated_at=now() WHERE user_id=$1",
      [r.user_id, r.amount_credits],
    );
    await c.query("UPDATE credit_reservations SET status='expired',finished_at=now() WHERE id=$1", [id]);
  }

  private async finished(c: PoolClient, id: string): Promise<BudgetReservation> {
    const q = await c.query<any>("SELECT * FROM credit_reservations WHERE id=$1", [id]);
    if (!q.rows[0]) throw new BudgetError("reservation_not_found", "预留不存在");
    return this.map(q.rows[0]);
  }

  private map(r: any): BudgetReservation {
    return {
      id: r.id,
      userId: r.user_id,
      amountCredits: Number(r.amount_credits ?? 0),
      status: r.status,
      expiresAt: new Date(r.expires_at),
    };
  }
}
