import test from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createShowcaseChallengeStore } from "../src/showcase-challenge.ts";

const context = {
  session: { userId: "u", tenantId: "t", tokenHash: "a".repeat(64) },
  instance: { id: "i", user_id: "u", tenant_id: "t", status: "ready", gateway_key_id: "key" },
  projectId: "project", artifactId: "artifact",
};
const scope = { sourceSha: "b".repeat(64), imageSha: "c".repeat(64), promptSha: "d".repeat(64),
  model: "image", requestKey: "key", attempt: 1, page: 1, maxCostMinor: 100 };

test("one atomic winner across database connections and restart", t => {
  const dir = mkdtempSync(join(tmpdir(), "showcase-challenge-"));
  const file = join(dir, "trial.sqlite");
  const a = new DatabaseSync(file), b = new DatabaseSync(file);
  t.after(() => { a.close(); b.close(); rmSync(dir, { recursive: true }); });
  const first = createShowcaseChallengeStore(a);
  const second = createShowcaseChallengeStore(b);
  const { challengeId } = first.issue(context, scope);
  b.exec("BEGIN");
  assert.throws(() => second.consume(challengeId, context, scope));
  b.exec("ROLLBACK");
  second.consume(challengeId, context, scope);
  assert.throws(() => first.consume(challengeId, context, scope));
  const reopened = new DatabaseSync(file);
  try { assert.throws(() => createShowcaseChallengeStore(reopened).consume(challengeId, context, scope)); }
  finally { reopened.close(); }
});

test("changes to any verified binding fail without invalidating the original", t => {
  const db = new DatabaseSync(":memory:");
  t.after(() => db.close());
  const store = createShowcaseChallengeStore(db);
  const { challengeId } = store.issue(context, scope);
  for (const obj of [context.session, context.instance, context, scope]) {
    for (const [k, v] of Object.entries(obj)) {
      if (typeof v === "object") continue;
      const change = { ...obj, [k]: typeof v === "number" ? v + 1 : v.length === 64 ? "e".repeat(64) : v+"2" };
      const c = obj === context.session ? { ...context, session: change } :
        obj === context.instance ? { ...context, instance: change } : obj === context ? change : context;
      assert.throws(() => store.consume(challengeId, c, obj === scope ? change : scope), /challenge/, k);
    }
  }
  store.consume(challengeId, context, scope);
});

test("expiry is exclusive; reject invalid model, ceiling, TTL and clock rollback", t => {
  const db = new DatabaseSync(":memory:");
  t.after(() => db.close());
  let time = 100;
  const store = createShowcaseChallengeStore(db, () => time);
  for (const ttl of [0, 121, 0.5]) assert.throws(() => store.issue(context, scope, ttl));
  for (const patch of [{model:"openai/image"}, {maxCostMinor:1.2}, {maxCostMinor:0}, {attempt:4}, {page:181}])
    assert.throws(() => store.issue(context, {...scope, ...patch}));
  const {challengeId, expiresAt} = store.issue(context, scope);
  time--;
  assert.throws(() => store.consume(challengeId, context, scope));
  time = expiresAt;
  assert.throws(() => store.consume(challengeId, context, scope));
});
