import { test } from "node:test";
import assert from "node:assert/strict";
import { quoteShowcasePage, checkShowcasePagePrice } from "../src/showcase-price.ts";

const prices = (imageCredits, kind = "image", model = "m") =>
  new Map([["m", { model, imageCredits, kind, costImageCny: 7 }]]);
test("single image uses exact microcredits and binds the full requested model", () => {
  for (const [price, minor] of [[10, 10000000], [1.000001, 1000001], [0.000001, 1], [0.3, 300000]]) {
    const quote = quoteShowcasePage(prices(price), "p/m");
    assert.ok(Object.isFrozen(quote));
    assert.deepEqual(quote, {model:"p/m", maxCostMinor:minor});
    assert.deepEqual(checkShowcasePagePrice(prices(price), "p/m", quote), quote);
  }
});
test("no fallback, wrong kind, mismatched key, implicit rounding or unsafe integer", () => {
  for (const p of [null, undefined, 0, -1, Infinity, NaN, "10", 0.1+0.2, 1.0000009, 1e12])
    assert.throws(() => quoteShowcasePage(prices(p), "m"));
  for (const map of [new Map(), prices(2,"text"), prices(2,"image","other")])
    assert.throws(() => quoteShowcasePage(map,"m"));
  assert.throws(() => quoteShowcasePage(prices(2),"unknown"));
});
test("one microcredit change, malformed ceiling or model substitution fails closed", () => {
  const approved = quoteShowcasePage(prices(1), "p/m");
  for (const p of [1.000001,0.999999,1.0000001])
    assert.throws(() => checkShowcasePagePrice(prices(p),"p/m",approved));
  for (const maxCostMinor of [undefined,NaN,1e6+0.1,"1000000"])
    assert.throws(() => checkShowcasePagePrice(prices(1),"p/m",{...approved,maxCostMinor}));
  assert.throws(() => checkShowcasePagePrice(prices(1),"q/m",approved));
});
