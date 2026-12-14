import { test } from "node:test";
import assert from "node:assert/strict";
import { createHmac, randomBytes } from "node:crypto";
import { issueShowcaseApproval } from "../src/showcase-approval.ts";

const secret = randomBytes(32).toString("hex");
const context = {
  session: { userId: "alice", tenantId: "t1" },
  instance: { id: "i1", user_id: "alice", tenant_id: "t1" },
  projectId: "p1", humanApproved: true,
};
const scope = {
  sourceSha: "a".repeat(64), imageSha: "b".repeat(64), promptSha: "c".repeat(64),
  model: "offline", page: 180, attempt: 3, requestKey: "job:180:3", maxCostMinor: 100,
};

test("only trusted session, instance, project and exact frozen inputs enter the signed payload", () => {
  const start = Math.floor(Date.now() / 1000);
  const token = issueShowcaseApproval(context, {
    ...scope, actorId: "admin", projectId: "other", purpose: "other", exp: 1, tenantId: "other",
  }, secret);
  assert.match(token, /^[\w-]+\.[\w-]{43}$/);
  const [body, signature] = token.split(".");
  assert.equal(signature, createHmac("sha256", secret).update(body).digest("base64url"));
  const proof = JSON.parse(Buffer.from(body, "base64url"));
  assert.ok(proof.iat >= start && proof.iat <= Math.floor(Date.now() / 1000));
  assert.deepEqual(proof, {
    purpose: "yx-showcase-page-v1", actorId: "alice", tenantId: "t1", instanceId: "i1",
    projectId: "p1", ...scope, iat: proof.iat, exp: proof.iat + 120,
  });
});

test("role/header, missing human decision and unmatched ownership cannot authorize", () => {
  for (const bad of [
    { session: undefined, role: "admin", headers: { "x-yx-actor": "user" } },
    { humanApproved: false }, { humanApproved: "true" },
    { instance: { ...context.instance, user_id: "other" } },
    { instance: { ...context.instance, tenant_id: null } }, { projectId: "" },
  ]) assert.throws(() => issueShowcaseApproval({ ...context, ...bad }, scope, secret));
});

test("reject malformed page, digest, price, signing key and validity window", () => {
  for (const bad of [
    { page: 0 }, { page: 181 }, { attempt: 4 }, { attempt: 0 }, { attempt: 1.5 },
    { sourceSha: "bad" }, { imageSha: undefined }, { promptSha: "C".repeat(64) },
    { maxCostMinor: 1.5 }, { maxCostMinor: -1 }, { maxCostMinor: 2 ** 53 },
    { requestKey: "k\n" }, { model: "a".repeat(257) },
  ]) assert.throws(() => issueShowcaseApproval(context, { ...scope, ...bad }, secret));
  for (const key of [undefined, "", "x".repeat(31), " ".repeat(32)])
    assert.throws(() => issueShowcaseApproval(context, scope, key));
  for (const ttl of [0, 1.5, 121, Infinity])
    assert.throws(() => issueShowcaseApproval(context, scope, secret, ttl));
});
