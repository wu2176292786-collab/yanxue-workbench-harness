import assert from "node:assert/strict";
import { test } from "node:test";
import { DatabaseSync } from "node:sqlite";
import { createHash, randomBytes } from "node:crypto";
import { createShowcaseCanary } from "../src/showcase-canary.ts";

const hash = input => createHash("sha256").update(input).digest("hex");
function fixture(t) {
  const db = new DatabaseSync(":memory:");
  t.after(() => db.close());
  const ledger = new Map();
  const price = {model:"test-model",kind:"image",imageCredits:10,costImageCny:0.37};
  const live = {id:"i",user_id:"u",tenant_id:"t",status:"ready",gateway_key_id:"test-key"};
  const ports = {
    db,mode:"isolated-pilot",legacyIngestDisabled:true,signingSecret:randomBytes(32).toString("hex"),
    slot:{actorId:"u",instanceId:"i",tenantId:"t",gatewayKeyId:"test-key",projectId:"p",
      artifactId:"artifact",slotId:"slot",requestKey:"page1",page:1,attempt:1,model:price.model,
      maxCostMinor:10_000_000,sourceSha:hash("source"),imageSha:hash("input"),promptSha:hash("prompt")},
    sessions:{resolve:async token => ["session","second"].includes(token) ? {userId:"u",tenantId:"t"} : null},
    instances:{findLiveByUser:async () => live},
    confirmed:async ({confirmationId}) => confirmationId === "review",
    credits:{
      pricingMap:async () => new Map([[price.model,price]]),
      charge:async input => {
        const duplicate = ledger.has(input.idempotencyKey);
        if (!duplicate) ledger.set(input.idempotencyKey,input);
        return {applied:!duplicate,duplicate};
      },
    },
  };
  const c = createShowcaseCanary(ports);
  const approve = async () => c.approve("session",(await c.prepare("session")).challengeId,"review");
  return {c,ports,ledger,price,live,approve};
}
const output = (data = "offline") => ({state:"completed",png:Buffer.from(data),sha256:hash(data)});

test("restricted canary requires live owner, trusted review, current price and one session", async t => {
  const {ports,c,price,live} = fixture(t);
  assert.throws(() => createShowcaseCanary({...ports,mode:undefined}));
  assert.throws(() => createShowcaseCanary({...ports,legacyIngestDisabled:false}));
  await assert.rejects(c.prepare("admin"));
  const {challengeId} = await c.prepare("session");
  const approve = () => c.approve("session",challengeId,"review");
  await assert.rejects(c.approve("second",challengeId,"review"));
  await assert.rejects(c.approve("session",challengeId,"not-reviewed"));
  price.imageCredits = 11;
  await assert.rejects(approve());
  price.imageCredits = 10;
  live.gateway_key_id = "rotated";
  await assert.rejects(approve());
  live.gateway_key_id = "test-key";
  await approve();
  await assert.rejects(approve());
});

test("only matching successful receipt settles, pinned quote survives restart and price change", async t => {
  const {c,ports,ledger,price,approve} = fixture(t);
  const {requestSha} = await approve();
  await assert.rejects(approve());
  price.imageCredits = 12;
  price.costImageCny = 1;
  const restarted = createShowcaseCanary(ports);
  const settle = receipt => restarted.settle({requestSha,receipt});
  for (const receipt of [null,{state:"unknown"},{state:"reserved"}])
    assert.equal((await settle(receipt)).action,"hold");
  await assert.rejects(c.settle({requestSha:hash("mismatch"),receipt:output()}));
  await assert.rejects(settle({...output(),sha256:hash("tampered")}));
  assert.equal(ledger.size,0);
  assert.equal((await settle(output())).action,"charge");
  assert.equal((await settle(output())).action,"duplicate");
  await assert.rejects(settle(output("conflict")));
  await assert.rejects(settle({state:"not-dispatched"}));
  assert.equal(ledger.size,1);
  const [entry] = ledger.values();
  assert.equal(entry.priceCredits,10);
  assert.equal(entry.costCny,0.37);
  assert.equal(entry.detail.requestSha,requestSha);
  assert.match(entry.idempotencyKey,/^showcase:[a-f0-9]{64}$/);
});

test("definitive non-dispatch is terminal, no debit",async t => {
  const {c,approve,ledger} = fixture(t);
  const {requestSha} = await approve();
  assert.equal((await c.settle({requestSha,receipt:{state:"not-dispatched"}})).action,"no-charge");
  await assert.rejects(c.settle({requestSha,receipt:output()}));
  assert.equal(ledger.size,0);
});

test("lost ledger acknowledgement retries identical output and debit key only",async t => {
  const {c,approve,ports,ledger} = fixture(t);
  const {requestSha} = await approve();
  const original = ports.credits.charge;
  ports.credits.charge = async input => {await original(input); throw Error("lost reply");};
  await assert.rejects(c.settle({requestSha,receipt:output()}),/lost reply/);
  ports.credits.charge = original;
  await assert.rejects(c.settle({requestSha,receipt:output("conflict")}));
  assert.equal((await c.settle({requestSha,receipt:output()})).action,"duplicate");
  assert.equal(ledger.size,1);
});
