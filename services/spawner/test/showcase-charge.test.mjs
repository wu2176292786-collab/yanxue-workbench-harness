import test from "node:test";
import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {calculateShowcaseCharge as decide} from "../src/showcase-charge.ts";
import {quoteShowcasePage} from "../src/showcase-price.ts";

const prices = new Map([["img",{kind:"image",model:"img",imageCredits:0.123456}]]);
const a = {tenantId:"t",instanceId:"i",actorId:"u",projectId:"p",sourceSha:"a".repeat(64),
  imageSha:"b".repeat(64),promptSha:"c".repeat(64),page:2,attempt:1,requestKey:"key",
  ...quoteShowcasePage(prices,"img")};
const requestSha = createHash("sha256").update(JSON.stringify(["t","i","u","p",
  a.sourceSha,a.imageSha,a.promptSha,"img",2,1,"key",123456])).digest("hex");
const e = {tenantId:"t",instanceId:"i",requestKey:"key",requestSha,state:"completed",
  sha256:"d".repeat(64),model:"img",count:1,costMinor:123456};
test("one frozen image, stable key despite replay, no price lookup",()=>{
  prices.clear();
  const d = decide(a,e);
  assert.equal(d.action,"charge");
  assert.equal(d.priceCreditMinor,123456);
  assert.match(d.idempotencyKey,/^showcase:[a-f0-9]{64}$/);
  assert.deepEqual(d,decide({...a},{...e}));
  assert.equal(d.idempotencyKey,decide(a,{...e,sha256:"e".repeat(64)}).idempotencyKey);
});
test("pending and uncertain cannot authorize refund, retry or debit",()=>{
  for(const state of ["reserved","unknown","not-dispatched"])
    assert.deepEqual(decide(a,{...e,state}),{action:state==="not-dispatched"?"no-charge":"hold"});
});
test("reject scope changes, invalid quote, price drift and multiple outputs",()=>{
  for(const diff of [{projectId:"q"},{actorId:"v"},{sourceSha:e.sha256},{page:3},{attempt:2},
      {maxCostMinor:0},{maxCostMinor:1.1},{maxCostMinor:123457},{maxCostMinor:2**53}])
    assert.throws(()=>decide({...a,...diff},e));
  for(const diff of [{tenantId:"x"},{instanceId:"x"},{requestKey:"x"},{requestSha:a.sourceSha},
      {sha256:""},{model:"other"},{count:2},{costMinor:123455},{costMinor:123457},{state:"other"}])
    assert.throws(()=>decide(a,{...e,...diff}));
});
