import { createHmac } from "node:crypto";

/**
 * Server-only inputs. Resolve session via SessionStore, instance via its repository
 * and project via an authorized lookup. Never deserialize context from a request.
 * humanApproved denotes a verified human decision for this exact frozen scope;
 * neither a session alone nor an agent-supplied header constitutes approval.
 */
export interface ShowcaseApprovalContext {
  session: { userId: string; tenantId: string };
  instance: { id: string; user_id: string | null; tenant_id: string | null };
  projectId: string;
  humanApproved: true;
}

export interface ShowcaseApprovalScope {
  sourceSha: string;
  imageSha: string;
  promptSha: string;
  model: string;
  page: number;
  attempt: number;
  requestKey: string;
  maxCostMinor: number;
}

function identifier(value: unknown): boolean {
  return typeof value === "string" && value.length >= 1 && value.length <= 256
    && !/[\s\p{Cc}]/u.test(value) && Buffer.from(value).toString() === value;
}

function sha(value: unknown): boolean {
  return typeof value === "string" && /^[a-f0-9]{64}$/.test(value);
}

/** Only signs; one-time consumption and authoritative pricing belong at the gateway. */
export function issueShowcaseApproval(
  context: ShowcaseApprovalContext,
  scope: ShowcaseApprovalScope,
  secret: string,
  ttlSeconds = 120,
): string {
  if (typeof secret !== "string" || secret.trim() !== secret || Buffer.byteLength(secret) < 32
      || !Number.isSafeInteger(ttlSeconds) || ttlSeconds < 1 || ttlSeconds > 120
      || context?.humanApproved !== true || !context.session || !context.instance || !scope) {
    throw new Error("Showcase approval unavailable");
  }
  const { session, instance, projectId } = context;
  const { userId: actorId, tenantId } = session;
  const { id: instanceId } = instance;
  const { sourceSha, imageSha, promptSha, model, page, attempt, requestKey, maxCostMinor } = scope;
  if (instance.user_id !== actorId || instance.tenant_id !== tenantId
      || ![tenantId, instanceId, projectId, actorId, model, requestKey].every(identifier)
      || ![sourceSha, imageSha, promptSha].every(sha)
      || !Number.isSafeInteger(page) || page < 1 || page > 180
      || !Number.isSafeInteger(attempt) || attempt < 1 || attempt > 3
      || !Number.isSafeInteger(maxCostMinor) || maxCostMinor <= 0) {
    throw new Error("Invalid showcase approval scope");
  }
  const iat = Math.floor(Date.now() / 1000);
  const payload = Buffer.from(JSON.stringify({
    purpose: "yx-showcase-page-v1", tenantId, instanceId, projectId,
    sourceSha, imageSha, promptSha, model, page, attempt, requestKey,
    actorId, maxCostMinor, iat, exp: iat + ttlSeconds,
  })).toString("base64url");
  return payload + "." + createHmac("sha256", secret).update(payload).digest("base64url");
}
