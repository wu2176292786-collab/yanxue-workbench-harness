import { createHash } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import type { ChargeInput } from "./credits/service.ts";
import { round6 } from "./credits/pricing.ts";
import { createShowcaseApprovalService, type ShowcaseApprovalServicePorts } from "./showcase-approval-service.ts";
import { createShowcaseChallengeStore, type ShowcaseChallengeContext } from "./showcase-challenge.ts";
import { calculateShowcaseCharge } from "./showcase-charge.ts";
import { checkShowcasePagePrice } from "./showcase-price.ts";

type Grant = Parameters<typeof calculateShowcaseCharge>[0];
type ImagePrice = { model: string; kind: string; imageCredits: number | null; costImageCny: number | null };
export interface ShowcaseCanaryPorts {
  mode: "isolated-pilot";
  /** Dedicated gateway quota/Redis namespace. Never settle the legacy image stream as well. */
  legacyIngestDisabled: true;
  db: DatabaseSync;
  signingSecret: string;
  /** Immutable, server-registered, synthetic page only. Never constructed from a browser request. */
  slot: Grant & { slotId: string; artifactId: string; gatewayKeyId: string };
  sessions: { resolve(token: string): Promise<{userId:string;tenantId:string} | null> };
  instances: { findLiveByUser(id: string): Promise<ShowcaseChallengeContext["instance"] | null> };
  credits: {
    pricingMap(): Promise<ReadonlyMap<string, ImagePrice>>;
    charge(input: ChargeInput): Promise<{applied:boolean;duplicate:boolean}>;
  };
  confirmed: ShowcaseApprovalServicePorts["confirmed"];
}
type Result = {requestSha:string;receipt: {
  state:"reserved"|"unknown"|"not-dispatched"|"completed";sha256?:string;png?:Uint8Array;
} | null};
function fail(): never { throw new Error("Showcase canary unavailable"); }
const hash = (input: string | Uint8Array) => createHash("sha256").update(input).digest("hex");

/** Private in-process interface only. No token or charge API is exposed to the browser.
 * The durable approval DB and ledger must remain paired across restarts.
 */
export function createShowcaseCanary(p: ShowcaseCanaryPorts) {
  if (p.mode !== "isolated-pilot" || p.legacyIngestDisabled !== true || !p.slot?.slotId ||
      !p.slot.gatewayKeyId || typeof p.confirmed !== "function" || p.db.isTransaction) fail();
  const {db} = p;
  const {slotId, artifactId, gatewayKeyId, tenantId, instanceId, actorId, projectId,
    sourceSha, imageSha, promptSha, model, page, attempt, requestKey, maxCostMinor} = p.slot;
  const frozen = {tenantId, instanceId, actorId, projectId, sourceSha, imageSha,
    promptSha, model, page, attempt, requestKey, maxCostMinor};
  const requestSha = hash(JSON.stringify(Object.values(frozen)));
  const base = {tenantId, instanceId, requestKey, requestSha};
  calculateShowcaseCharge(frozen, {...base, state:"reserved"});
  const pin = hash(JSON.stringify([slotId, artifactId, gatewayKeyId, requestSha]));
  const key = hash(JSON.stringify([tenantId, instanceId, requestKey]));
  db.exec(`CREATE TABLE IF NOT EXISTS showcase_canary_v1 (
    key TEXT PRIMARY KEY, pin TEXT NOT NULL, cost REAL NOT NULL,
    output TEXT, settled INTEGER NOT NULL DEFAULT 0
  ) STRICT`);
  const read = db.prepare("SELECT cost,output,settled FROM showcase_canary_v1 WHERE key=? AND pin=?");
  const service = createShowcaseApprovalService({
    signingSecret: p.signingSecret,
    challenges: createShowcaseChallengeStore(db),
    confirmed: p.confirmed,
    async getSlot({sessionCredential,slotId:requested}) {
      if (requested !== slotId || typeof sessionCredential !== "string" || !sessionCredential) return null;
      const session = await p.sessions.resolve(sessionCredential);
      if (session?.userId !== actorId || session.tenantId !== tenantId) return null;
      const row = await p.instances.findLiveByUser(actorId);
      if (row?.id !== instanceId || row.gateway_key_id !== gatewayKeyId ||
          row.status !== "ready" || row.user_id !== actorId || row.tenant_id !== tenantId) return null;
      return {context:{session:{userId:actorId,tenantId,tokenHash:hash(sessionCredential)},
        instance:{id:instanceId,user_id:actorId,tenant_id:tenantId,status:"ready",gateway_key_id:gatewayKeyId},
        projectId, artifactId}, attempt:{sourceSha,imageSha,promptSha,model,page,attempt,requestKey}};
    },
    async pricing() {
      const map = await p.credits.pricingMap();
      const row = map.get(model);
      if (!row || row.kind !== "image") fail();
      const pricing = new Map([[model, {model:row.model,kind:"image" as const,imageCredits:row.imageCredits}]]);
      checkShowcasePagePrice(pricing,model,frozen);
      return pricing;
    }
  });
  return {
    prepare(sessionCredential:string) {
      return service.prepare(sessionCredential,slotId);
    },
    async approve(sessionCredential:string,challengeId:string,confirmationId:string) {
      if (!confirmationId || typeof confirmationId !== "string") fail();
      const result = await service.approve(sessionCredential,slotId,challengeId,confirmationId);
      const row = (await p.credits.pricingMap()).get(model);
      if (!row || row.kind !== "image" || row.model !== model || row.costImageCny === null ||
          !Number.isFinite(row.costImageCny) || row.costImageCny < 0 || round6(row.costImageCny) !== row.costImageCny ||
          row.imageCredits !== maxCostMinor / 1e6 || db.isTransaction) fail();
      // No signed permit leaves this function before the quote survives a restart.
      const added = db.prepare("INSERT OR IGNORE INTO showcase_canary_v1(key,pin,cost) VALUES (?,?,?)")
        .run(key,pin,row.costImageCny);
      if (added.changes !== 1) fail();
      return {...result,requestSha};
    },
    /** Only accept the direct result of trusted submit/lookup, not a user-supplied receipt. */
    async settle(result:Result) {
      if (db.isTransaction || result.requestSha !== requestSha) fail();
      const saved = read.get(key,pin);
      if (!saved || typeof saved.cost !== "number") fail();
      const r = result.receipt;
      if (!r || r.state === "unknown" || r.state === "reserved") return {action:"hold"} as const;
      if (r.state === "not-dispatched") {
        if (saved.output !== null && saved.output !== "not-dispatched") fail();
        if (db.prepare("UPDATE showcase_canary_v1 SET output='not-dispatched' WHERE key=? AND pin=? AND (output IS NULL OR output='not-dispatched')").run(key,pin).changes !== 1) fail();
        return {action:"no-charge"} as const;
      }
      if (r.state !== "completed" || !(r.png instanceof Uint8Array) || !r.png.length ||
          !r.sha256 || hash(r.png) !== r.sha256) fail();
      const charge = calculateShowcaseCharge(frozen, {...base, state:"completed",
        sha256:r.sha256, model, count:1, costMinor:maxCostMinor});
      if (charge.action !== "charge") fail();
      const claimed = db.prepare(`UPDATE showcase_canary_v1 SET output=?
        WHERE key=? AND pin=? AND (output IS NULL OR output=?)`).run(r.sha256,key,pin,r.sha256);
      if (claimed.changes !== 1) fail();
      if (saved.settled === 1) return {action:"duplicate"} as const;
      // A crash between charge and the local acknowledgement retries the same PG ledger key.
      const outcome = await p.credits.charge({
        userId:actorId,kind:"consume",source:"image_count",priceCredits:charge.priceCreditMinor/1e6,
        costCny:saved.cost,model,imageCount:1,idempotencyKey:charge.idempotencyKey,
        detail:{requestSha,outputSha:charge.outputSha,tenantId,instanceId,projectId,artifactId,page,attempt},
      });
      if (!outcome.applied && !outcome.duplicate) fail();
      db.prepare("UPDATE showcase_canary_v1 SET settled=1 WHERE key=? AND pin=?").run(key,pin);
      return {action:outcome.applied ? "charge" : "duplicate"} as const;
    },
  };
}
