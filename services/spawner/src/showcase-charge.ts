import { createHash } from "node:crypto";
import type { ShowcaseApprovalScope } from "./showcase-approval.ts";

type Approved = Readonly<ShowcaseApprovalScope & {
  tenantId: string; instanceId: string; actorId: string; projectId: string;
}>;
type Evidence = Readonly<{
  tenantId: string; instanceId: string; requestKey: string; requestSha: string;
} & ({ state: "reserved" | "unknown" | "not-dispatched" } | {
  state: "completed"; sha256: string; model: string; count: number; costMinor: number;
})>;
const digest = (values: readonly unknown[]) =>
  createHash("sha256").update(JSON.stringify(values)).digest("hex");
const sha = (v: unknown) => typeof v === "string" && /^[a-f0-9]{64}$/.test(v);

/**
 * Pure decision, not authentication or a ledger. Inputs must come from a
 * verified, frozen single-output quote and the gateway's trusted receipt and
 * dispatch grant, never a client. The ledger must atomically enforce uniqueness
 * of idempotencyKey and reject conflicting requestSha/outputSha on replay.
 */
export function calculateShowcaseCharge(approved: Approved, event: Evidence) {
  const {tenantId, instanceId, actorId, projectId, sourceSha, imageSha, promptSha,
    model, page, attempt, requestKey, maxCostMinor} = approved;
  if (![tenantId, instanceId, actorId, projectId, model, requestKey].every(v =>
      typeof v === "string" && v.length && v.length <= 256 && !/[\s\p{Cc}]/u.test(v)
      && Buffer.from(v).toString() === v)
    || ![sourceSha, imageSha, promptSha].every(sha)
    || !Number.isSafeInteger(page) || page < 1 || page > 180
    || !Number.isSafeInteger(attempt) || attempt < 1 || attempt > 3
    || !Number.isSafeInteger(maxCostMinor) || maxCostMinor <= 0)
    throw new Error("Invalid frozen showcase quote");

  // Match gateway-front/showcase-dispatch.scopeHash, including the exact quote.
  const requestSha = digest([tenantId, instanceId, actorId, projectId, sourceSha,
    imageSha, promptSha, model, page, attempt, requestKey, maxCostMinor]);
  if (event.tenantId !== tenantId || event.instanceId !== instanceId ||
      event.requestKey !== requestKey || event.requestSha !== requestSha)
    throw new Error("Showcase receipt scope mismatch");

  if (event.state === "unknown" || event.state === "reserved")
    return Object.freeze({action: "hold"} as const);
  if (event.state === "not-dispatched")
    return Object.freeze({action: "no-charge"} as const);
  if (event.state !== "completed" || !sha(event.sha256) || event.count !== 1 ||
      event.model !== model || event.costMinor !== maxCostMinor)
    throw new Error("Unverified showcase settlement");

  // Keep integer millionths of a credit until the actual ledger boundary.
  return Object.freeze({
    action: "charge", tenantId, instanceId, userId: actorId, projectId,
    sourceSha, page, attempt, model, count: 1, requestKey, requestSha,
    outputSha: event.sha256, priceCreditMinor: maxCostMinor,
    idempotencyKey: "showcase:" + digest([tenantId, instanceId, requestKey]),
  } as const);
}
