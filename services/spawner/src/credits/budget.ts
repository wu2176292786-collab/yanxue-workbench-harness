import type { Pool, PoolClient } from "pg";
import { randomUUID } from "node:crypto";
import { withTransaction } from "../db.ts";

export type BudgetState = "active" | "settled" | "released" | "expired";
export interface BudgetReservation { id: string; userId: string; amountCredits: number; status: BudgetState; expiresAt: Date; }
export class BudgetError extends Error {
  readonly code: "insufficient_credits" | "reservation_not_found";
  constructor(code: "insufficient_credits" | "reservation_not_found", message: string) { super(message); this.code = code; }
}
const n = (v: unknown) => Number(v ?? 0);
const money = (v: number) => Math.round(Math.max(0, v) * 1_000_000) / 1_000_000;

export class CreditBudgetService {
  private readonly pool: Pool;
  private readonly ttlMs: number;
  constructor(pool: Pool, ttlMs = 120_000) { this.pool = pool; this.ttlMs = ttlMs; }

  async reserve(input: { userId: string; tenantId: string; amountCredits: number; idempotencyKey: string; }): Promise<BudgetReservation> {
    const amount = money(input.amountCredits);
    if (amount <= 0) throw new BudgetError("insufficient_credits", "预留额度必须大于 0");
    return withTransaction(this.pool, async (client) => {
      const old = await client.query<any>("SELECT * FROM credit_reservations WHERE idempotency_key=$1", [input.idempotencyKey]);
      if (old.rows[0]) return this.map(old.rows[0]);
      await client.query("INSERT INTO credit_wallets (user_id, tenant_id) VALUES ($1,$2) ON CONFLICT (user_id) DO NOTHING", [input.userId, input.tenantId]);
      const wallet = await client.query<any>("SELECT balance_credits, free_remaining, reserved_credits FROM credit_wallets WHERE user_id=$1 FOR UPDATE", [input.userId]);
      const row = wallet.rows[0];
      if (!row || n(row.balance_credits) + n(row.free_remaining) - n(row.reserved_credits) < amount) throw new BudgetError("insufficient_credits", "积分余额不足");
      const id = `res_${randomUUID()}`;
      const expires = new Date(Date.now() + this.ttlMs);
      await client.query("UPDATE credit_wallets SET reserved_credits=reserved_credits+$2, updated_at=now() WHERE user_id=$1", [input.userId, amount]);
      const result = await client.query<any>("INSERT INTO credit_reservations (id,user_id,tenant_id,amount_credits,status,expires_at,idempotency_key) VALUES ($1,$2,$3,$4,'active',$5,$6) RETURNING *", [id,input.userId,input.tenantId,amount,expires,input.idempotencyKey]);
      return this.map(result.rows[0]);
    });
  }

  async settle(id: string, actualCredits: number): Promise<BudgetReservation> {
    return withTransaction(this.pool, async (client) => {
      const reservation = await this.lockActive(client, id);
      if (!reservation) return this.finished(client, id);
      const actual = money(actualCredits);
      await client.query("UPDATE credit_wallets SET reserved_credits=GREATEST(0,reserved_credits-$2), updated_at=now() WHERE user_id=$1", [reservation.user_id, reservation.amount_credits]);
      const wallet = await client.query<any>("SELECT balance_credits, free_remaining FROM credit_wallets WHERE user_id=$1 FOR UPDATE", [reservation.user_id]);
      const free = Math.min(n(wallet.rows[0].free_remaining), actual);
      const paid = actual - free;
      const balance = n(wallet.rows[0].balance_credits);
      if (paid > balance) throw new BudgetError("insufficient_credits", "实际消耗超过可用积分");
      await client.query("UPDATE credit_wallets SET free_remaining=free_remaining-$2,balance_credits=balance_credits-$3,updated_at=now() WHERE user_id=$1", [reservation.user_id,free,paid]);
      const row = await client.query<any>("UPDATE credit_reservations SET status='settled',actual_credits=$2,finished_at=now() WHERE id=$1 RETURNING *", [id,actual]);
      return this.map(row.rows[0]);
    });
  }

  async release(id: string): Promise<BudgetReservation> {
    return withTransaction(this.pool, async (client) => {
      const reservation = await this.lockActive(client, id);
      if (!reservation) return this.finished(client, id);
      await client.query("UPDATE credit_wallets SET reserved_credits=GREATEST(0,reserved_credits-$2),updated_at=now() WHERE user_id=$1", [reservation.user_id,reservation.amount_credits]);
      const row = await client.query<any>("UPDATE credit_reservations SET status='released',finished_at=now() WHERE id=$1 RETURNING *", [id]);
      return this.map(row.rows[0]);
    });
  }

  async expire(): Promise<number> {
    return withTransaction(this.pool, async (client) => {
      const rows = await client.query<any>("SELECT id FROM credit_reservations WHERE status='active' AND expires_at <= now() FOR UPDATE SKIP LOCKED");
      for (const row of rows.rows) await this.releaseLocked(client, row.id);
      return rows.rowCount ?? 0;
    });
  }
  private async lockActive(c: PoolClient, id: string): Promise<any | null> {
    const q = await c.query<any>("SELECT * FROM credit_reservations WHERE id=$1 FOR UPDATE", [id]);
    const row = q.rows[0]; if (!row) throw new BudgetError("reservation_not_found", "预留不存在");
    if (row.status !== "active") return null;
    if (new Date(row.expires_at).getTime() <= Date.now()) { await this.releaseLocked(c,id); return null; }
    return row;
  }
  private async releaseLocked(c: PoolClient,id:string): Promise<void> { const q=await c.query<any>("SELECT user_id,amount_credits FROM credit_reservations WHERE id=$1 FOR UPDATE",[id]); const r=q.rows[0]; if(!r)return; await c.query("UPDATE credit_wallets SET reserved_credits=GREATEST(0,reserved_credits-$2),updated_at=now() WHERE user_id=$1",[r.user_id,r.amount_credits]); await c.query("UPDATE credit_reservations SET status='expired',finished_at=now() WHERE id=$1",[id]); }
  private async finished(c: PoolClient,id:string): Promise<BudgetReservation> { const q=await c.query<any>("SELECT * FROM credit_reservations WHERE id=$1",[id]); if(!q.rows[0])throw new BudgetError("reservation_not_found","预留不存在"); return this.map(q.rows[0]); }
  private map(r:any): BudgetReservation { return {id:r.id,userId:r.user_id,amountCredits:n(r.amount_credits),status:r.status,expiresAt:new Date(r.expires_at)}; }
}
