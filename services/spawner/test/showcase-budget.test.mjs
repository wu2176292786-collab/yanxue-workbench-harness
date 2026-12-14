import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import { createShowcaseBudgetJournal } from "../src/showcase-budget.ts";

const hash = v => createHash("sha256").update(v).digest("hex");
const quote = {tenantId:"t",instanceId:"i",actorId:"u",projectId:"p",
  sourceSha:hash("s"),imageSha:hash("img"),promptSha:hash("prompt"),model:"model",
  page:1,attempt:1,requestKey:"request",maxCostMinor:10_000_000};
const requestSha = hash(JSON.stringify(Object.values(quote)));
const pin = {quote,requestSha,artifactPin:hash("registered"),reservationId:"r1",costCnyMinor:720_000};
const event = {tenantId:"t",instanceId:"i",requestKey:"request",requestSha};
const ok = {...event,state:"completed",model:"model",count:1,costMinor:10_000_000,sha256:hash("out")};
const no = {...event,state:"not-dispatched"};
function fixture(t) {
  const dir = mkdtempSync(join(tmpdir(),"showcase-budget-"));
  let db;
  const open = () => {
    db?.close();
    db = new DatabaseSync(join(dir,"journal.db"));
    return createShowcaseBudgetJournal(db);
  };
  t.after(()=>{db.close();rmSync(dir,{recursive:true,force:true});});
  return open;
}

test("unknown survives restart and time passage; later settlement is replayable until committed", t => {
  const open = fixture(t);
  let j = open();
  assert.equal(j.hold(pin),"held");
  assert.equal(j.observe(pin,{...event,state:"unknown"}).action,"hold");
  t.mock.timers.enable({apis:["Date"],now:Date.now()});
  t.mock.timers.tick(7*86400*1000);
  j = open();
  assert.equal(j.hold(pin),"duplicate");
  j.observe(pin,{...event,state:"reserved"});
  assert.deepEqual(j.recover(),[{pin,phase:"unknown",pending:null}]);
  const {action,proof} = j.observe(pin,ok);
  assert.equal(action,"settle");
  assert.equal(proof.priceCreditMinor,10_000_000);
  assert.equal(proof.costCnyMinor,720_000);
  j = open();
  assert.deepEqual(j.recover(),[{pin,phase:"pending",pending:proof}]);
  assert.deepEqual(j.observe(pin,ok).proof,proof);
  assert.throws(()=>j.observe(pin,no));
  assert.throws(()=>j.observe(pin,{...ok,sha256:hash("wrong")}));
  for (const field of Object.keys(proof))
    assert.throws(()=>j.acknowledge(pin,{...proof,[field]:"different"}));
  assert.equal(j.acknowledge(pin,proof),"confirmed");
  j = open();
  assert.equal(j.acknowledge(pin,proof),"duplicate");
  assert.equal(j.observe(pin,ok).action,"duplicate");
  assert.deepEqual(j.recover(),[]);
});

test("only explicit trusted non-dispatch authorizes a zero debit release", t => {
  const j = fixture(t)();
  assert.throws(()=>j.observe(pin,no));
  j.hold(pin);
  assert.throws(()=>j.acknowledge(pin,{}));
  const {action,proof} = j.observe(pin,no);
  assert.equal(action,"release");
  assert.equal(proof.priceCreditMinor,0);
  assert.equal(proof.costCnyMinor,0);
  assert.equal(j.acknowledge(pin,proof),"confirmed");
  assert.throws(()=>j.observe(pin,ok));
  assert.equal(j.observe(pin,no).action,"duplicate");
});

test("reject conflicting hold, tenant, quote, reservation reuse and wrong receipt", t => {
  const j = fixture(t)();
  j.hold(pin);
  for (const change of [{reservationId:"r2"},{artifactPin:hash("v2")},{costCnyMinor:1}])
    assert.throws(()=>j.hold({...pin,...change}));
  for (const field of ["actorId","tenantId","instanceId","requestKey","model","maxCostMinor"]) {
    const q = {...quote,[field]:field === "maxCostMinor" ? 1 : "another"};
    assert.throws(()=>j.hold({...pin,quote:q,requestSha:hash(JSON.stringify(Object.values(q)))}));
  }
  for (const change of [{tenantId:"other"},{count:2},{costMinor:1},{requestSha:hash("other")}])
    assert.throws(()=>j.observe(pin,{...ok,...change}));
  assert.equal(j.recover()[0].phase,"held");
});
