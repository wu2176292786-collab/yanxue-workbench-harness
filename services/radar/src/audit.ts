/**
 * Radar audit writes go to the shared `public.audit_log` table. The radar
 * process never updates users, sessions, or instance rows.
 */

import type { Queryable } from "./db.ts";

export type RadarAuditAction =
  | "radar.rule_created"
  | "radar.rule_updated"
  | "radar.opportunity_dismissed"
  | "radar.opportunity_restored"
  | "radar.rule_deleted"
  | "radar.rule_paused"
  | "radar.rule_resumed"
  | "radar.rule_run"
  | "radar.contacts_enriched"
  | "radar.provider_key_saved"
  | "radar.provider_enabled"
  | "radar.provider_disabled";

export interface AuditEntry {
  actorUserId?: string | null;
  actorIp?: string | null;
  action: RadarAuditAction;
  targetType?: string | null;
  targetId?: string | null;
  metadata?: Record<string, unknown>;
}

export async function writeAudit(db: Queryable, entry: AuditEntry): Promise<void> {
  await db.query(
    `INSERT INTO audit_log (actor_user_id, actor_ip, action, target_type, target_id, metadata)
     VALUES ($1, $2, $3, $4, $5, $6::jsonb)`,
    [
      entry.actorUserId ?? null,
      entry.actorIp ?? null,
      entry.action,
      entry.targetType ?? null,
      entry.targetId ?? null,
      JSON.stringify(entry.metadata ?? {}),
    ],
  );
}
