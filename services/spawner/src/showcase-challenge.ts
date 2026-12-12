import { createHash, randomBytes } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import type { ShowcaseApprovalScope } from "./showcase-approval.ts";
import { normalizeModelName } from "./credits/pricing.ts";

/** Re-resolve from the authenticated management session, live instance and
 * authorized project revision at BOTH steps. Never accept this from the wire. */
export type ShowcaseChallengeContext = {
  session: { userId: string; tenantId: string; tokenHash: string };
  instance: { id: string; user_id: string | null; tenant_id: string | null;
    status: string; gateway_key_id: string | null };
  projectId: string;
  artifactId: string;
};

const digest = (value: string) => createHash("sha256").update(value).digest("hex");
const identifier = (v: unknown) => typeof v === "string" && v.length > 0 && v.length <= 256
  && !/[\s\p{Cc}]/u.test(v) && Buffer.from(v).toString() === v;
const sha = (v: unknown) => typeof v === "string" && /^[0-9a-f]{64}$/.test(v);
const valid = (n: number, max: number) => Number.isSafeInteger(n) && n >= 1 && n <= max;
function reject(): never { throw new Error("Invalid or unavailable showcase challenge"); }

function binding(context: ShowcaseChallengeContext, scope: ShowcaseApprovalScope) {
  const { session, instance, projectId, artifactId } = context;
  const { userId, tenantId, tokenHash } = session;
  const { id, gateway_key_id } = instance;
  const { sourceSha, imageSha, promptSha, page, model, attempt, requestKey, maxCostMinor } = scope;
  if (instance.status !== "ready" || instance.user_id !== userId || instance.tenant_id !== tenantId
      || ![userId, tenantId, id, gateway_key_id, projectId, artifactId, requestKey, model].every(identifier)
      || ![tokenHash, sourceSha, imageSha, promptSha].every(sha)
      || normalizeModelName(model) !== model || model.includes("/")
      || !valid(page, 180) || !valid(attempt, 3) || !valid(maxCostMinor, Number.MAX_SAFE_INTEGER)) reject();
  return digest(JSON.stringify(["yx-showcase-challenge-v1", userId, tenantId, tokenHash,
    id, gateway_key_id, projectId, artifactId, sourceSha, imageSha, promptSha,
    page, model, attempt, requestKey, maxCostMinor]));
}

/** Single-host trial: all callers share one durable private database in autocommit
 * mode. This is anti-replay only, NOT proof of human consent or a signing endpoint. */
export function createShowcaseChallengeStore(db: DatabaseSync,
  nowSeconds = () => Math.floor(Date.now() / 1000)) {
  db.exec(`CREATE TABLE IF NOT EXISTS showcase_challenge_v1 (
    token TEXT PRIMARY KEY, binding TEXT NOT NULL, issued INTEGER NOT NULL, expires INTEGER NOT NULL
  ) STRICT;
  CREATE INDEX IF NOT EXISTS showcase_expiry_v1 ON showcase_challenge_v1(expires)`);
  const prune = db.prepare("DELETE FROM showcase_challenge_v1 WHERE expires <= ?");
  const insert = db.prepare("INSERT INTO showcase_challenge_v1 VALUES (?, ?, ?, ?)");
  const consume = db.prepare(`DELETE FROM showcase_challenge_v1
    WHERE token = ? AND binding = ? AND issued <= ? AND expires > ?`);
  function now() {
    const n = nowSeconds();
    if (db.isTransaction || !valid(n, Number.MAX_SAFE_INTEGER - 120)) reject();
    return n;
  }
  return {
    issue(context: ShowcaseChallengeContext, scope: ShowcaseApprovalScope, ttlSeconds = 120) {
      if (!valid(ttlSeconds, 120)) reject();
      const key = binding(context, scope);
      const issued = now();
      const expiresAt = issued + ttlSeconds;
      const challengeId = randomBytes(32).toString("hex");
      prune.run(issued);
      insert.run(digest(challengeId), key, issued, expiresAt);
      return { challengeId, expiresAt };
    },
    /** Only after explicit human confirmation. A failed match does not burn another session's token. */
    consume(challengeId: string, context: ShowcaseChallengeContext, scope: ShowcaseApprovalScope) {
      if (!sha(challengeId)) reject();
      const key = binding(context, scope);
      const t = now();
      if (consume.run(digest(challengeId), key, t, t).changes !== 1) reject();
    },
  };
}
