/**
 * 纯函数测试：密码哈希/策略、邀请码与摘要、会话 Cookie 序列化、实例状态机。
 * 不连数据库。
 */
import { test, describe } from "node:test";
import assert from "node:assert/strict";

const { hashPassword, verifyPassword } = await import("../src/auth/password.ts");
const { normalizeAndValidateUsername, validatePassword, normalizeDisplayName } = await import(
  "../src/auth/policy.ts"
);
const { generateInviteCode, normalizeInviteCode, sha256Hex, safeEqualHex, randomToken } = await import(
  "../src/auth/tokens.ts"
);
const { serializeCookie, parseCookies } = await import("../src/http/cookies.ts");
const { canTransition, INSTANCE_STATUSES } = await import("../src/instances/status.ts");

describe("argon2 password hashing", () => {
  test("produces an argon2id PHC string and verifies", async () => {
    const plain = "correct horse battery staple";
    const stored = await hashPassword(plain);
    assert.match(stored, /^\$argon2id\$v=19\$m=19456,t=2,p=1\$/);
    assert.equal(await verifyPassword(stored, plain), true);
    assert.equal(await verifyPassword(stored, "wrong credential"), false);
    assert.equal(await verifyPassword("not-a-hash", plain), false);
    assert.ok(!stored.includes(plain));
  });
});

describe("username and password policy", () => {
  test("normalizes usernames to lower case and rejects bad formats", () => {
    assert.equal(normalizeAndValidateUsername("  Alice_01 "), "alice_01");
    for (const bad of ["ab", "has space", "-start", "a".repeat(33), "汉字", ""]) {
      assert.throws(() => normalizeAndValidateUsername(bad));
    }
  });

  test("enforces length, common passwords and username containment", () => {
    const reasonOf = (fn) => {
      try {
        fn();
      } catch (error) {
        return error.code;
      }
      assert.fail("expected the password to be rejected");
    };

    // 放宽后：6 位、不在黑名单、不含用户名的普通密码应通过。
    assert.equal(validatePassword("yx2026", { minLength: 6 }), "yx2026");
    assert.equal(validatePassword("a-good-passphrase", { minLength: 10 }), "a-good-passphrase");

    // 每种拒绝都要有具体原因，而不是笼统的 password_weak。
    assert.equal(reasonOf(() => validatePassword("abc12", { minLength: 6 })), "password_too_short");
    assert.equal(reasonOf(() => validatePassword("123456", { minLength: 6 })), "password_too_common");
    assert.equal(
      reasonOf(() => validatePassword("alice2026", { minLength: 6, username: "alice" })),
      "password_contains_username",
    );
    assert.equal(reasonOf(() => validatePassword("xxxxxxxx", { minLength: 6 })), "password_repeated");
    assert.equal(reasonOf(() => validatePassword("x".repeat(129), { minLength: 6 })), "password_too_long");
  });

  test("display names drop control characters and cap length", () => {
    assert.equal(normalizeDisplayName("  张老师  "), "张老师");
    assert.equal(normalizeDisplayName(""), null);
    assert.throws(() => normalizeDisplayName("x".repeat(65)));
  });
});

describe("invite tokens", () => {
  test("formats invitation codes and normalizes user input", () => {
    const code = generateInviteCode();
    assert.match(code, /^YX-[0-9A-HJKMNP-TV-Z]{4}-[0-9A-HJKMNP-TV-Z]{4}-[0-9A-HJKMNP-TV-Z]{4}$/);
    assert.equal(normalizeInviteCode(" yx-abcd-efgh-jkmn "), "YX-ABCD-EFGH-JKMN");
    assert.equal(normalizeInviteCode("yx abcd_efgh jkmn"), "YX-ABCD-EFGH-JKMN");
  });

  test("hashes deterministically and compares in constant-time shape", () => {
    assert.equal(sha256Hex("YX-ABCD-EFGH-JKMN"), sha256Hex("YX-ABCD-EFGH-JKMN"));
    assert.notEqual(sha256Hex("a"), sha256Hex("b"));
    assert.equal(safeEqualHex(sha256Hex("a"), sha256Hex("a")), true);
    assert.equal(safeEqualHex(sha256Hex("a"), sha256Hex("b")), false);
    assert.equal(safeEqualHex("abc", "abc"), false);
    assert.equal(randomToken(16).length > 10, true);
  });
});

describe("session cookie", () => {
  test("always sets HttpOnly, Path=/ and SameSite; Secure when configured", () => {
    const secure = serializeCookie("yx_session", "opaque-token", {
      maxAgeSeconds: 3600,
      secure: true,
      sameSite: "Lax",
      httpOnly: true,
    });
    assert.match(secure, /^yx_session=opaque-token; Path=\/; Max-Age=3600; HttpOnly; Secure; SameSite=Lax$/);

    const dev = serializeCookie("yx_session", "x", {
      maxAgeSeconds: 60,
      secure: false,
      sameSite: "Strict",
      httpOnly: true,
    });
    assert.doesNotMatch(dev, /Secure/);
    assert.match(dev, /HttpOnly/);
    assert.match(dev, /SameSite=Strict/);
  });

  test("clears with Max-Age=0 and an epoch expiry", () => {
    const cleared = serializeCookie("yx_session", "", {
      maxAgeSeconds: 0,
      secure: true,
      sameSite: "Lax",
      httpOnly: true,
    });
    assert.match(cleared, /Max-Age=0/);
    assert.match(cleared, /Expires=Thu, 01 Jan 1970/);
  });

  test("parses cookie headers", () => {
    assert.deepEqual(parseCookies("a=1; yx_session=abc%3D; empty="), {
      a: "1",
      yx_session: "abc=",
      empty: "",
    });
  });
});

describe("instance state machine skeleton", () => {
  test("allows only contract transitions", () => {
    assert.equal(canTransition("requested", "creating"), true);
    assert.equal(canTransition("creating", "booting"), true);
    assert.equal(canTransition("booting", "ready"), true);
    assert.equal(canTransition("ready", "idle"), true);
    assert.equal(canTransition("idle", "stopping"), true);
    assert.equal(canTransition("stopping", "stopped"), true);
    assert.equal(canTransition("stopped", "starting"), true);
    assert.equal(canTransition("failed", "starting"), true);
    assert.equal(canTransition("destroying", "destroyed"), true);
    assert.equal(canTransition("prewarmed", "ready"), true);

    assert.equal(canTransition("requested", "ready"), false);
    assert.equal(canTransition("destroyed", "starting"), false);
    assert.equal(canTransition("ready", "creating"), false);
    assert.equal(INSTANCE_STATUSES.length, 12);
  });
});
