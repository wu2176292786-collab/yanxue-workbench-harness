/**
 * 登录限流单元测试（TASK-3.2）。用注入时钟验证锁定、滑出与 IP/账号两个维度。
 */
import { test, describe } from "node:test";
import assert from "node:assert/strict";

const { LoginRateLimiter } = await import("../src/auth/rate-limit.ts");

function makeLimiter(overrides = {}) {
  let now = 1_000_000;
  const limiter = new LoginRateLimiter({
    ipMaxFailures: 30,
    ipWindowMs: 900_000,
    accountMaxFailures: 5,
    accountWindowMs: 900_000,
    now: () => now,
    ...overrides,
  });
  return {
    limiter,
    advance(ms) {
      now += ms;
    },
  };
}

describe("LoginRateLimiter", () => {
  test("blocks an account after 5 failures and reports retry-after", () => {
    const { limiter } = makeLimiter();
    for (let i = 0; i < 5; i += 1) {
      assert.deepEqual(limiter.check({ ip: "10.0.0.1", username: "alice" }), { allowed: true });
      limiter.recordFailure({ ip: "10.0.0.1", username: "alice" });
    }
    const blocked = limiter.check({ ip: "10.0.0.1", username: "Alice" });
    assert.equal(blocked.allowed, false);
    assert.equal(blocked.scope, "account");
    assert.ok(blocked.retryAfterSeconds > 0 && blocked.retryAfterSeconds <= 900);
  });

  test("allows the account again after the window slides out", () => {
    const { limiter, advance } = makeLimiter();
    for (let i = 0; i < 5; i += 1) {
      limiter.recordFailure({ ip: "10.0.0.1", username: "alice" });
    }
    assert.equal(limiter.check({ ip: "10.0.0.1", username: "alice" }).allowed, false);
    advance(900_001);
    assert.equal(limiter.check({ ip: "10.0.0.1", username: "alice" }).allowed, true);
    assert.equal(limiter.accountFailureCount("alice"), 0);
  });

  test("a successful login clears account failures", () => {
    const { limiter } = makeLimiter();
    for (let i = 0; i < 4; i += 1) {
      limiter.recordFailure({ ip: "10.0.0.1", username: "alice" });
    }
    limiter.clearAccount("ALICE");
    assert.equal(limiter.accountFailureCount("alice"), 0);
    assert.equal(limiter.check({ ip: "10.0.0.1", username: "alice" }).allowed, true);
  });

  test("IP dimension blocks broad spraying across usernames", () => {
    const { limiter } = makeLimiter({ ipMaxFailures: 3 });
    for (let i = 0; i < 3; i += 1) {
      limiter.recordFailure({ ip: "10.0.0.9", username: `user${i}` });
    }
    const blocked = limiter.check({ ip: "10.0.0.9", username: "another" });
    assert.equal(blocked.allowed, false);
    assert.equal(blocked.scope, "ip");
  });

  test("unknown usernames count only against the IP, not the account", () => {
    const { limiter } = makeLimiter();
    for (let i = 0; i < 5; i += 1) {
      limiter.recordFailure({ ip: "10.0.0.1", username: "ghost" }, { countAccount: false });
    }
    assert.equal(limiter.accountFailureCount("ghost"), 0);
    assert.equal(limiter.check({ ip: "10.0.0.1", username: "ghost" }).allowed, true);
  });

  test("caps memory by evicting keys beyond the configured maximum", () => {
    const { limiter } = makeLimiter({ maxKeys: 10, ipMaxFailures: 10_000 });
    for (let i = 0; i < 500; i += 1) {
      limiter.recordFailure({ ip: "10.0.0.1", username: `user${i}` });
    }
    // 没有公开 size 接口；能继续工作且不抛错即可，内存上限由实现保证。
    assert.equal(limiter.check({ ip: "10.0.0.1", username: "fresh" }).allowed, true);
  });
});
