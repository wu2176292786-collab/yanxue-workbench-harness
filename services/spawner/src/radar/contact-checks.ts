import { randomUUID } from "node:crypto";
import type { Pool } from "pg";
import { withTransaction } from "../db.ts";
import { AppError } from "../errors.ts";
import { shanghaiDate } from "./spec.ts";
import { emptyContacts, type ContactProvider, type ContactResult, type ContactTarget } from "./official-contacts.ts";

type Saved = ContactResult & { checkedAt: string; provider: ContactProvider["id"]; version: number };
type Check = Saved | { status: "pending" | "limited" | "disabled"; version: number };
const lifetime = { verified: 86400, missing: 3600, review: 3600, unavailable: 600 };

/** 先在短事务内认领，再离开事务访问网页。仅同一用户同一版本可复用核验结果。 */
export async function checkContacts(pool: Pool, provider: ContactProvider | null, owner: string,
  target: ContactTarget, refresh: boolean, dailyLimit: number, now: () => Date): Promise<Check> {
  const { noticeId, version } = target;
  if (!provider || !dailyLimit) return { status: "disabled", version };
  const key = [owner, noticeId, version, provider.id];
  const lease = randomUUID();
  const cached = await withTransaction<Check | null>(pool, async client => {
    await client.query(`INSERT INTO radar_contact_checks(owner_id,notice_id,version,provider)
      VALUES ($1,$2,$3,$4) ON CONFLICT DO NOTHING`, key);
    const { rows } = await client.query<{ result: ContactResult | null; checked_at: Date | null; busy: boolean }>(
      `SELECT result,checked_at,lease_until>clock_timestamp() AS busy FROM radar_contact_checks
        WHERE owner_id=$1 AND notice_id=$2 AND version=$3 AND provider=$4 FOR UPDATE`, key);
    const prior = rows[0]!;
    if (prior.busy) return { status: "pending", version };
    const at = now();
    if (prior.result && prior.checked_at) {
      const ttl = refresh ? 60 : lifetime[prior.result.status];
      if (at.getTime() - prior.checked_at.getTime() < ttl * 1000) {
        return { ...prior.result, version, provider: provider.id, checkedAt: prior.checked_at.toISOString() };
      }
    }
    const allowed = await client.query(
      `INSERT INTO radar_contact_usage(day,lookups) VALUES ($1,1)
       ON CONFLICT (day) DO UPDATE SET lookups=radar_contact_usage.lookups+1
        WHERE radar_contact_usage.lookups < $2 RETURNING lookups`, [shanghaiDate(at), dailyLimit]);
    if (!allowed.rowCount) return { status: "limited", version };
    await client.query(`UPDATE radar_contact_checks SET lease_id=$5,lease_until=clock_timestamp()+interval '45 seconds'
      WHERE owner_id=$1 AND notice_id=$2 AND version=$3 AND provider=$4`, [...key, lease]);
    return null;
  });
  if (cached) return cached;
  let result: ContactResult;
  try {
    result = await provider.lookup(target, AbortSignal.timeout(25_000));
  } catch {
    result = emptyContacts("unavailable");
  }
  const checkedAt = now();
  const saved = await pool.query(
    `UPDATE radar_contact_checks c SET result=$6,checked_at=$7,lease_id=NULL,lease_until=NULL
      FROM radar_notices n JOIN radar_followups f ON f.notice_id=n.notice_id
      WHERE c.owner_id=$1 AND c.notice_id=$2 AND c.version=$3 AND c.provider=$4 AND c.lease_id=$5
        AND n.notice_id=c.notice_id AND n.version=c.version AND f.owner_id=c.owner_id
        AND f.hidden_at IS NULL AND f.adopted_at IS NOT NULL`, [...key, lease, result, checkedAt]);
  if (!saved.rowCount) throw new AppError("invalid_request", { message: "商机状态已变更，请重新打开后再核实。" });
  return { ...result, checkedAt: checkedAt.toISOString(), version, provider: provider.id };
}
