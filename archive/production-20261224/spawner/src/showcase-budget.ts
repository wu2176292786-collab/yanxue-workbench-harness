import { createHash } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import { calculateShowcaseCharge } from "./showcase-charge.ts";

type Quote = Parameters<typeof calculateShowcaseCharge>[0];
type Receipt = Parameters<typeof calculateShowcaseCharge>[1];
export type ShowcaseBudgetPin = Readonly<{
  quote: Quote;
  requestSha: string;
  artifactPin: string;
  reservationId: string;
  costCnyMinor: number; // millionths of CNY, distinct from maxCostMinor (millionths of a credit)
}>;
type LedgerProof = Readonly<{
  tenantId: string; userId: string; reservationId: string; idempotencyKey: string;
  requestSha: string; outputSha: string | null; priceCreditMinor: number; costCnyMinor: number;
  state: "released" | "settled";
}>;
function conflict(): never { throw Error("Unverified showcase budget transition"); }
const hash = (s: string) => createHash("sha256").update(s).digest("hex");

function canonical(pin: ShowcaseBudgetPin) {
  const {quote:q, requestSha, artifactPin, reservationId, costCnyMinor} = pin;
  const {tenantId,instanceId,actorId,projectId,sourceSha,imageSha,promptSha,
    model,page,attempt,requestKey,maxCostMinor} = q;
  calculateShowcaseCharge(q,{tenantId,instanceId,requestKey,requestSha,state:"reserved"});
  if (typeof artifactPin !== "string" || !/^[a-f0-9]{64}$/.test(artifactPin) ||
      typeof reservationId !== "string" || !/^[A-Za-z0-9_.:-]{1,256}$/.test(reservationId) ||
      !Number.isSafeInteger(costCnyMinor) || costCnyMinor < 0) conflict();
  const frozen = {quote:{tenantId,instanceId,actorId,projectId,sourceSha,imageSha,promptSha,
    model,page,attempt,requestKey,maxCostMinor},requestSha,artifactPin,reservationId,costCnyMinor};
  return {key:"showcase:"+hash(JSON.stringify([tenantId,instanceId,requestKey])), body:JSON.stringify(frozen)};
}

/**
 * Private recovery journal, NOT a wallet, identity check, or production registration.
 * Record only after a durable PG hold. A second hold call never authorizes dispatch.
 * No timer can release this hold. Only trusted gateway evidence may drive observe().
 * PG adapter MUST atomically consume/release that same hold and verify all fields on
 * duplicate, then pass its committed row to acknowledge(). Until then a pending intent
 * is replayed with the same key, never re-dispatched. Never use expiring generic holds.
 */
export function createShowcaseBudgetJournal(db: DatabaseSync) {
  if (db.isTransaction) conflict();
  db.exec(`CREATE TABLE IF NOT EXISTS showcase_budget_v1 (
    k TEXT PRIMARY KEY, reservation TEXT UNIQUE NOT NULL, body TEXT NOT NULL,
    phase TEXT NOT NULL CHECK (phase IN ('held','unknown','pending','done')),
    intent TEXT
  ) STRICT`);
  const read = db.prepare("SELECT phase,intent FROM showcase_budget_v1 WHERE k=? AND body=?");
  function lookup(pin: ShowcaseBudgetPin) {
    if (db.isTransaction) conflict();
    const {key,body} = canonical(pin);
    const row = read.get(key,body);
    if (!row) conflict();
    return {key,body,row};
  }
  return {
    hold(pin: ShowcaseBudgetPin) {
      if (db.isTransaction) conflict();
      const {key,body} = canonical(pin);
      const inserted = db.prepare("INSERT OR IGNORE INTO showcase_budget_v1 VALUES(?,?,?,'held',NULL)")
        .run(key,pin.reservationId,body);
      if (!inserted.changes) lookup(pin);
      return inserted.changes === 1 ? "held" : "duplicate";
    },
    observe(pin: ShowcaseBudgetPin, receipt: Receipt) {
      const {key,body} = lookup(pin);
      const decision = calculateShowcaseCharge(pin.quote,receipt);
      if (decision.action === "hold") {
        if (receipt.state === "unknown") db.prepare(
          "UPDATE showcase_budget_v1 SET phase='unknown' WHERE k=? AND body=? AND phase='held'"
        ).run(key,body);
        return {action:"hold"} as const;
      }
      const charge = decision.action === "charge" ? decision : null;
      const proof: LedgerProof = Object.freeze({
        tenantId:pin.quote.tenantId,userId:pin.quote.actorId,reservationId:pin.reservationId,
        idempotencyKey:key,requestSha:pin.requestSha,outputSha:charge?.outputSha ?? null,
        priceCreditMinor:charge?.priceCreditMinor ?? 0,costCnyMinor:charge ? pin.costCnyMinor : 0,
        state:charge ? "settled" : "released",
      });
      const intent = JSON.stringify(proof);
      db.prepare(`UPDATE showcase_budget_v1 SET phase='pending', intent=?
        WHERE k=? AND body=? AND phase IN ('held','unknown')`).run(intent,key,body);
      const {row} = lookup(pin);
      if (row.intent !== intent) conflict();
      return row.phase === "done" ? {action:"duplicate"} as const :
        {action:charge ? "settle" : "release", proof} as const;
    },
    acknowledge(pin: ShowcaseBudgetPin, committed: LedgerProof) {
      const {key,body,row} = lookup(pin);
      if (typeof row.intent !== "string") conflict();
      const expected = JSON.parse(row.intent) as LedgerProof;
      for (const k of Object.keys(expected) as (keyof LedgerProof)[]) {
        if (expected[k] !== committed[k]) conflict();
      }
      const result = db.prepare(`UPDATE showcase_budget_v1 SET phase='done'
        WHERE k=? AND body=? AND phase='pending' AND intent=?`).run(key,body,row.intent);
      return result.changes === 1 ? "confirmed" : "duplicate";
    },
    recover() {
      if (db.isTransaction) conflict();
      return db.prepare("SELECT body,phase,intent FROM showcase_budget_v1 WHERE phase!='done'").all()
        .map(row => ({pin:JSON.parse(String(row.body)) as ShowcaseBudgetPin, phase:row.phase,
          pending:row.intent === null ? null : JSON.parse(String(row.intent)) as LedgerProof}));
    },
  };
}
