/** Optional bid audit sink. Harness telemetry can be wired later; events never block the request path. */
export interface AuditStore {
  record?(event: BidAuditEvent): void | Promise<void>;
}
export interface BidAuditEvent {
  tenantId: string;
  userId: string;
  action: string;
  targetType: string;
  targetId: string;
  detail: Record<string, unknown>;
}
export async function audit(store: AuditStore | undefined, event: BidAuditEvent): Promise<void> {
  try { await store?.record?.(event); } catch { /* diagnostics only; business result already committed */ }
}
