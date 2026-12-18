import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { test } from "node:test";
import { bearerTokenOf, verifyTenantToken } from "../src/jwt.ts";

const SECRET = "s".repeat(48);
const CONFIG = { secret: SECRET, issuer: "yanxue-spawner", audience: "yanxue-study-backend" };

const b64url = (v) => Buffer.from(JSON.stringify(v)).toString("base64url");
function token(claims = {}, header = { alg: "HS256", typ: "JWT" }, secret = SECRET) {
  const now = Math.floor(Date.now() / 1000);
  const head = b64url(header);
  const payload = b64url({
    iss: "yanxue-spawner", aud: "yanxue-study-backend", sub: "t_aaaaaaaaaaaaaaaa", inst: "inst_123",
    iat: now, nbf: now, exp: now + 3600, scope: "study:read study:write", ...claims,
  });
  return `${head}.${payload}.${createHmac("sha256", secret).update(`${head}.${payload}`).digest("base64url")}`;
}

test("有效租户 JWT 通过并返回 sub/inst", () => {
  const result = verifyTenantToken(token(), CONFIG);
  assert.equal(result.ok, true);
  assert.equal(result.claims.sub, "t_aaaaaaaaaaaaaaaa");
  assert.equal(result.claims.inst, "inst_123");
});

test("签名错误、alg=none、非 HS256、iss/aud 不符、缺 inst 都拒绝", () => {
  assert.equal(verifyTenantToken(token({}, undefined, "x".repeat(48)), CONFIG).ok, false);
  const noneHeader = b64url({ alg: "none", typ: "JWT" });
  const payload = b64url({ iss: "yanxue-spawner", aud: "yanxue-study-backend", sub: "t_a", inst: "i", nbf: 0, exp: 9e9 });
  assert.equal(verifyTenantToken(`${noneHeader}.${payload}.`, CONFIG).ok, false);
  assert.equal(verifyTenantToken(token({ iss: "other" }), CONFIG).ok, false);
  assert.equal(verifyTenantToken(token({ aud: "other" }), CONFIG).ok, false);
  assert.equal(verifyTenantToken(token({ inst: undefined }), CONFIG).ok, false);
  assert.equal(verifyTenantToken(token({ sub: "" }), CONFIG).ok, false);
});

test("过期与未生效的 JWT 拒绝（expired）", () => {
  const now = Math.floor(Date.now() / 1000);
  const expired = verifyTenantToken(token({ exp: now - 3600, nbf: now - 3600 }), CONFIG);
  assert.equal(expired.ok, false);
  assert.equal(expired.error, "expired");
  const future = verifyTenantToken(token({ nbf: now + 3600, exp: now + 7200 }), CONFIG);
  assert.equal(future.ok, false);
});

test("bearerTokenOf：缺头/重复头/非 Bearer 的处理", () => {
  assert.deepEqual(bearerTokenOf(undefined), { ok: true, token: null });
  assert.deepEqual(bearerTokenOf("Bearer abc.def.ghi"), { ok: true, token: "abc.def.ghi" });
  assert.equal(bearerTokenOf("Bearer a, Bearer b").ok, false);
  assert.equal(bearerTokenOf("Basic abc").ok, false);
  assert.equal(bearerTokenOf("Bearer").ok, false);
});
