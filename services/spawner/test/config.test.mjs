/**
 * TASK-3.1 配置校验测试。不连数据库、不发网络请求。
 */
import { test, describe } from "node:test";
import assert from "node:assert/strict";

const { loadConfig, ConfigError } = await import("../src/config.ts");

const SECRET = "t".repeat(48); // 测试夹具，不是凭据

const BASE = {
  YX_DATABASE_URL: "postgres://yx:dev@127.0.0.1:55432/yx_spawner",
  YX_PUBLIC_BASE_URL: "http://127.0.0.1:8080",
  YX_SESSION_SECRET: SECRET,
  YX_TENANT_TOKEN_SECRET: "h".repeat(48), // 测试夹具，不是凭据
  YX_COOKIE_SECURE: "false",
};

describe("loadConfig", () => {
  test("accepts a complete development configuration", () => {
    const config = loadConfig(BASE);
    assert.equal(config.env, "development");
    assert.equal(config.port, 8080);
    assert.equal(config.publicBaseUrl, "http://127.0.0.1:8080");
    assert.equal(config.cookieSecure, false);
    assert.equal(config.cookieSameSite, "Lax");
    assert.equal(config.sessionTtlSeconds, 168 * 3600);
    assert.equal(config.loginRateLimit.accountMaxFailures, 5);
    assert.equal(config.passwordMinLength, 6);
  });

  test("single-user canary requires a matching pair of account ID and immutable Docker image ID", () => {
    const pin = {
      YX_INSTANCE_CANARY_USER_ID: "u_abcdefghij_K",
      YX_INSTANCE_CANARY_IMAGE_ID: "sha256:" + "a".repeat(64),
    };
    assert.equal(loadConfig(BASE).instances.canary, null);
    assert.equal(loadConfig({ ...BASE, YX_INSTANCE_CANARY_USER_ID: "", YX_INSTANCE_CANARY_IMAGE_ID: "" }).instances.canary, null);
    const configured = loadConfig({ ...BASE, ...pin, YX_INSTANCE_IMAGE: "yx-harness:stable" });
    assert.equal(configured.instances.image, "yx-harness:stable");
    assert.deepEqual(configured.instances.canary, {
      userId: pin.YX_INSTANCE_CANARY_USER_ID, imageId: pin.YX_INSTANCE_CANARY_IMAGE_ID,
    });
    for (const bad of [
      { YX_INSTANCE_CANARY_USER_ID: "" }, { YX_INSTANCE_CANARY_IMAGE_ID: "" },
      { YX_INSTANCE_CANARY_USER_ID: "*" }, { YX_INSTANCE_CANARY_USER_ID: "wuliang" },
      { YX_INSTANCE_CANARY_USER_ID: "u_alice,u_bob" },
      { YX_INSTANCE_CANARY_IMAGE_ID: "yx-harness:latest" },
      { YX_INSTANCE_CANARY_IMAGE_ID: "sha256:abc" },
      { YX_INSTANCE_CANARY_IMAGE_ID: "--privileged" },
    ]) {
      assert.throws(() => loadConfig({ ...BASE, ...pin, ...bad }), /YX_INSTANCE_CANARY_/);
    }
  });

  test("reports every missing required variable at once", () => {
    assert.throws(
      () => loadConfig({}),
      (error) => {
        assert.ok(error instanceof ConfigError);
        const text = error.message;
        assert.match(text, /YX_DATABASE_URL/);
        assert.match(text, /YX_PUBLIC_BASE_URL/);
        assert.match(text, /YX_SESSION_SECRET/);
        return true;
      },
    );
  });

  test("rejects a short or placeholder session secret", () => {
    assert.throws(
      () => loadConfig({ ...BASE, YX_SESSION_SECRET: "short" }),
      /YX_SESSION_SECRET 太短/,
    );
    assert.throws(
      () => loadConfig({ ...BASE, YX_SESSION_SECRET: "changeme" }),
      /YX_SESSION_SECRET/,
    );
    assert.throws(
      () => loadConfig({ ...BASE, YX_SESSION_SECRET: "replace-me-with-openssl-rand-hex-32" }),
      /占位符/,
    );
  });

  test("production requires https and Secure cookies", () => {
    assert.throws(
      () => loadConfig({ ...BASE, NODE_ENV: "production" }),
      /https/,
    );
    assert.throws(
      () =>
        loadConfig({
          ...BASE,
          NODE_ENV: "production",
          YX_PUBLIC_BASE_URL: "https://spawner.example.com",
          YX_COOKIE_SECURE: "false",
        }),
      /Secure/,
    );
    const ok = loadConfig({
      ...BASE,
      NODE_ENV: "production",
      YX_PUBLIC_BASE_URL: "https://spawner.example.com/",
      YX_COOKIE_SECURE: "true",
      YX_GATEWAY_MODE: "real",
      YX_INSTANCE_NETWORK: "tenant-net",
      YX_REDIS_URL: "redis://redis:6379/0",
      YX_LITELLM_DATABASE_URL: "postgres://litellm@litellm-pg:5432/litellm",
      YX_PLATFORM_CONFIG_TOKEN: "p".repeat(64), // 测试夹具
      // 工作包 2-2：生产唯一 Docker 通道是 docker-api-proxy。
      YX_DOCKER_PROXY_URL: "http://docker-api-proxy:2375",
    });
    assert.equal(ok.publicBaseUrl, "https://spawner.example.com");
    assert.equal(ok.cookieSecure, true);
    // TASK-4.1：生产未显式配置时默认 gVisor。
    assert.equal(ok.instances.runtime, "runsc");
  });

  test("production refuses runc; development allows it", () => {
    assert.throws(
      () =>
        loadConfig({
          ...BASE,
          NODE_ENV: "production",
          YX_PUBLIC_BASE_URL: "https://spawner.example.com",
          YX_COOKIE_SECURE: "true",
          YX_GATEWAY_MODE: "real",
          YX_INSTANCE_RUNTIME: "runc",
        }),
      /YX_INSTANCE_RUNTIME 必须是 runsc/,
    );
    assert.equal(loadConfig({ ...BASE, YX_INSTANCE_RUNTIME: "runc" }).instances.runtime, "runc");
    assert.equal(loadConfig({ ...BASE, YX_INSTANCE_RUNTIME: "runsc" }).instances.runtime, "runsc");
    assert.throws(
      () => loadConfig({ ...BASE, YX_INSTANCE_RUNTIME: "kata" }),
      /只能是 runc 或 runsc/,
    );
    // TASK-4.2：生产必须显式指定隔离网络。
    assert.throws(
      () =>
        loadConfig({
          ...BASE,
          NODE_ENV: "production",
          YX_PUBLIC_BASE_URL: "https://spawner.example.com",
          YX_COOKIE_SECURE: "true",
          YX_GATEWAY_MODE: "real",
        }),
      /YX_INSTANCE_NETWORK/,
    );
  });

  test("rejects malformed database and public URLs", () => {
    assert.throws(() => loadConfig({ ...BASE, YX_DATABASE_URL: "mysql://x/y" }), /postgres/);
    assert.throws(() => loadConfig({ ...BASE, YX_DATABASE_URL: "not a url" }), /YX_DATABASE_URL/);
    assert.throws(
      () => loadConfig({ ...BASE, YX_PUBLIC_BASE_URL: "http://127.0.0.1:8080/spawner" }),
      /不得带路径/,
    );
  });

  test("production refuses the mock key issuer", () => {
    assert.throws(
      () =>
        loadConfig({
          ...BASE,
          NODE_ENV: "production",
          YX_PUBLIC_BASE_URL: "https://spawner.example.com",
          YX_COOKIE_SECURE: "true",
          YX_GATEWAY_MODE: "mock",
        }),
      /YX_GATEWAY_MODE/,
    );
  });

  test("parses instance lifecycle defaults (idle 30min / prewarm 2)", () => {
    const config = loadConfig({ ...BASE, YX_INSTANCE_ENDPOINT_MODE: "container-ip" });
    assert.equal(config.instances.idleStopMs, 30 * 60 * 1000);
    assert.equal(config.instances.prewarmSize, 2);
    assert.equal(config.instances.maxInstances, 40);
    assert.equal(config.instances.endpointMode, "container-ip");
    assert.equal(config.instances.hostDomain, "instances.localhost");
  });

  test("parses public instance port and shared cookie domain (TASK-3.4)", () => {
    const config = loadConfig({
      ...BASE,
      YX_INSTANCE_PUBLIC_PORT: "8080",
      YX_SESSION_COOKIE_DOMAIN: ".example.com",
    });
    assert.equal(config.instances.publicPort, 8080);
    assert.equal(config.sessionCookieDomain, "example.com");
    const defaults = loadConfig(BASE);
    assert.equal(defaults.instances.publicPort, null);
    assert.equal(defaults.sessionCookieDomain, null);
    assert.throws(() => loadConfig({ ...BASE, YX_INSTANCE_PUBLIC_PORT: "70000" }), /YX_INSTANCE_PUBLIC_PORT/);
    assert.throws(() => loadConfig({ ...BASE, YX_SESSION_COOKIE_DOMAIN: "bad domain" }), /YX_SESSION_COOKIE_DOMAIN/);
  });

  test("rejects prewarm pool larger than the global cap", () => {
    assert.throws(
      () => loadConfig({ ...BASE, YX_MAX_INSTANCES: "2", YX_PREWARM_SIZE: "3" }),
      /YX_PREWARM_SIZE/,
    );
  });

  test("rejects SameSite=None and invalid numbers", () => {
    assert.throws(() => loadConfig({ ...BASE, YX_COOKIE_SAMESITE: "none" }), /SameSite|YX_COOKIE_SAMESITE/);
    assert.throws(() => loadConfig({ ...BASE, YX_SPAWNER_PORT: "0" }), /YX_SPAWNER_PORT/);
    assert.throws(() => loadConfig({ ...BASE, YX_SESSION_TTL_HOURS: "0" }), /YX_SESSION_TTL_HOURS/);
  });
});

test("desk pin requires independent credentials and never overrides an expert image", () => {
  const desk = {
    ...BASE, YX_INSTANCE_CANARY_USER_ID: "u_abcdefghij_K",
    YX_INSTANCE_CANARY_IMAGE_ID: "sha256:" + "a".repeat(64),
    YX_PLATFORM_CONFIG_TOKEN: "b".repeat(64), YX_DESK_PILOT_TOKEN: "c".repeat(64),
    YX_DESK_PILOT_SHA256: "d".repeat(64), YX_DESK_PILOT_TENANT: "t_0123456789abcdef",
    YX_DESK_PILOT_INSTANCE: "inst_0123456789abcdef",
  };
  assert.equal(loadConfig(desk).instances.deskPilot?.user, desk.YX_INSTANCE_CANARY_USER_ID);
  for (const bad of [
    { YX_DESK_PILOT_TOKEN: desk.YX_PLATFORM_CONFIG_TOKEN },
    { YX_DESK_PILOT_TENANT: undefined },
    { YX_INSTANCE_CANARY_STUDY_API_BASE: "http://study-pilot:8896", YX_INSTANCE_CANARY_TENANT_SECRET: "e".repeat(48), YX_INSTANCE_CANARY_BROWSER_PROOF_KEY: "f".repeat(64) },
  ]) assert.throws(() => loadConfig({ ...desk, ...bad }), /YX_DESK_PILOT/);
});

test("pilot browser proof cannot fall back to a shared key", () => {
  const env = { ...BASE, YX_INSTANCE_CANARY_USER_ID: "u_abcdefghij_K",
    YX_INSTANCE_CANARY_IMAGE_ID: "sha256:" + "a".repeat(64),
    YX_INSTANCE_CANARY_STUDY_API_BASE: "http://study-pilot:8896",
    YX_BROWSER_PROOF_KEY: "b".repeat(64), YX_INSTANCE_CANARY_TENANT_SECRET: "c".repeat(64) };
  for (const key of [undefined, "short", env.YX_BROWSER_PROOF_KEY, env.YX_INSTANCE_CANARY_TENANT_SECRET]) {
    assert.throws(() => loadConfig({ ...env, YX_INSTANCE_CANARY_BROWSER_PROOF_KEY: key }), /CANARY_BROWSER_PROOF_KEY/);
  }
});
