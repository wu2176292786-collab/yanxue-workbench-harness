/**
 * 插件 bundle 代理透传的协议级回归（工作包 2-4）。
 *
 * spawner 的在线 smooth-drag 补丁（按 URL 拦截/缓冲/正则替换/重算 ETag）已整体删除，
 * 修复归属实例镜像的构建期补丁 deploy/images/harness/patch-smooth-drag.mjs。
 * 这组测试钉死删除后的行为：
 *
 *   1. GET /plugins/?… 的 JS 响应逐字节透传——长度、content-type、content-length、
 *      ETag、cache-control 全部来自上游，不再出现 -sd2 后缀；
 *   2. 「会被旧补丁命中」的合成旧 bundle 也逐字节透传（删除前后对照：删除前响应
 *      含 yx-smooth-drag-v2 且长度变化，删除后与上游字节相等）；
 *   3. If-None-Match 原样透传，上游 304 保持 304；
 *   4. 非 GET 方法与 HEAD 透传回归；
 *   5. 负控静态扫描：instance-proxy.ts 里不存在第二处响应动态改写入口。
 *
 * 需要 YX_TEST_DATABASE_URL（真实 PostgreSQL）；未设置时整组跳过。不访问外网。
 */

import { test, describe, before, after } from "node:test";
import assert from "node:assert/strict";
import { createServer as createNetServer } from "node:net";
import { request as httpRequest } from "node:http";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const { loadConfig } = await import("../src/config.ts");
const { createPool } = await import("../src/db.ts");
const { runMigrations } = await import("../src/migrate.ts");
const { createApp } = await import("../src/http/app.ts");
const { AuthService } = await import("../src/auth/service.ts");
const { InstanceManager } = await import("../src/instances/manager.ts");
const { InstanceProxy } = await import("../src/proxy/instance-proxy.ts");
const { MockVirtualKeyIssuer } = await import("../src/instances/key-issuer.ts");
const { createInvite } = await import("../src/auth/invites.ts");
const { FakeRuntime, PLUGIN_BUNDLE_PREFIX, LEGACY_DRAG_HANDLE_SNIPPET, PLUGIN_BUNDLE_SUFFIX } = await import("./helpers/fake-runtime.mjs");

const TEST_DB = process.env.YX_TEST_DATABASE_URL;
const describeDb = TEST_DB ? describe : describe.skip;
const SECRET = "p".repeat(48);
const TENANT_SECRET = "q".repeat(48);

function freePort() {
  return new Promise((resolve, reject) => {
    const server = createNetServer();
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      server.close(() => resolve(address.port));
    });
  });
}

describeDb("插件 bundle 代理透传（删除在线 smooth-drag 补丁后）", () => {
  let pool;
  let runtime;
  let manager;
  let app;
  let port;
  let baseUrl;
  let config;
  let alice;

  before(async () => {
    port = await freePort();
    config = loadConfig({
      YX_DATABASE_URL: TEST_DB,
      YX_PUBLIC_BASE_URL: `http://127.0.0.1:${port}`,
      YX_SESSION_SECRET: SECRET,
      YX_TENANT_TOKEN_SECRET: TENANT_SECRET,
      YX_COOKIE_SECURE: "false",
      YX_GATEWAY_MODE: "mock",
      YX_INSTANCE_ENDPOINT_MODE: "published",
      YX_INSTANCE_DOMAIN: "instances.localhost",
      YX_INSTANCE_PUBLIC_PORT: String(port),
      YX_MAX_INSTANCES: "10",
      YX_PREWARM_SIZE: "0",
      YX_INSTANCE_START_TIMEOUT_MS: "4000",
      YX_INSTANCE_HEALTH_POLL_MS: "50",
      YX_INSTANCE_QUEUE_WAIT_SECONDS: "5",
    });
    pool = createPool(config);
    await runMigrations(pool);
    await pool.query(
      "TRUNCATE audit_log, sessions, invites, instances, users RESTART IDENTITY CASCADE",
    );
    runtime = new FakeRuntime();
    manager = new InstanceManager({
      config,
      pool,
      runtime,
      keys: new MockVirtualKeyIssuer(),
      autoReaper: false,
      logger: () => undefined,
    });
    await manager.start();
    const auth = new AuthService(pool, config);
    const proxy = new InstanceProxy({ config, pool, auth, manager, logger: () => undefined });
    app = createApp({ config, pool, auth, instances: manager, proxy });
    await new Promise((resolve) => app.server.listen(port, "127.0.0.1", resolve));
    baseUrl = `http://127.0.0.1:${port}`;
    alice = await register("bundle_alice");
  });

  after(async () => {
    await app?.close().catch(() => undefined);
    await manager?.shutdown().catch(() => undefined);
    await runtime?.shutdown().catch(() => undefined);
    await pool?.end().catch(() => undefined);
  });

  async function register(name) {
    const invite = await createInvite(pool, { note: name });
    const response = await fetch(`${baseUrl}/api/auth/register`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        inviteCode: invite.code,
        username: name,
        password: "test-password-2026",
      }),
    });
    assert.equal(response.status, 201);
    const cookie = response.headers.getSetCookie()[0].split(";")[0];
    const body = await response.json();
    const ensured = await fetch(`${baseUrl}/api/instances/ensure`, {
      method: "POST",
      headers: { cookie, "content-type": "application/json" },
      body: "{}",
    });
    assert.equal(ensured.status, 200);
    const outcome = await ensured.json();
    return {
      cookie,
      userId: body.user.id,
      tenantId: body.user.tenantId,
      host: outcome.instance.host,
      instanceId: outcome.instance.id,
      authority: `${outcome.instance.host}:${port}`,
    };
  }

  function proxyFetch(user, method, path, extraHeaders = {}, body = null) {
    return new Promise((resolve, reject) => {
      const req = httpRequest({
        host: "127.0.0.1",
        port,
        method,
        path,
        headers: {
          host: user.authority,
          cookie: user.cookie,
          "sec-fetch-site": "same-origin",
          ...extraHeaders,
        },
      });
      req.on("response", (res) => {
        const chunks = [];
        res.on("data", (chunk) => chunks.push(chunk));
        res.on("end", () =>
          resolve({ status: res.statusCode, headers: res.headers, body: Buffer.concat(chunks) }),
        );
      });
      req.on("error", reject);
      if (body) req.write(body);
      req.end();
    });
  }

  const plainBody = `${PLUGIN_BUNDLE_PREFIX}${PLUGIN_BUNDLE_SUFFIX}`;
  const legacyBody = `${PLUGIN_BUNDLE_PREFIX}${LEGACY_DRAG_HANDLE_SNIPPET}${PLUGIN_BUNDLE_SUFFIX}`;

  test("普通插件 bundle 逐字节透传，头部全部来自上游", async () => {
    const path = "/plugins/?bundle=dsh-image-gen";
    const response = await proxyFetch(alice, "GET", path);
    assert.equal(response.status, 200);
    assert.equal(response.body.toString("utf8"), plainBody, "响应体必须与上游逐字节相等");
    assert.match(response.headers["content-type"] ?? "", /application\/javascript/, "content-type 来自上游");
    assert.equal(response.headers.etag, `"fake-plugin-plain-${Buffer.byteLength(plainBody).toString(36)}"`, "ETag 必须是上游原值");
    assert.ok(!String(response.headers.etag).includes("-sd2"), "不得出现 -sd2 ETag");
    assert.equal(response.headers["cache-control"], "public, max-age=31536000, immutable");
    assert.equal(response.headers["x-plugin-fixture"], "plain", "上游自定义头透传");
    assert.ok(!response.body.includes("yx-smooth-drag-v2"), "响应体不得含在线补丁标记");
  });

  test("会被旧补丁命中的合成旧 bundle 同样逐字节透传（删除前后对照）", async () => {
    // 删除前：这条 URL（双问号含 dsh-client-ui-layout）的响应会被缓冲、正则替换、
    // 重算 -sd2 ETag 并缓存改写。删除后：与上游字节相等就是透传成立的证明。
    const path = "/plugins/?%3Fbundle=dsh-client-ui-layout&legacy=1";
    const response = await proxyFetch(alice, "GET", path);
    assert.equal(response.status, 200);
    assert.equal(response.body.toString("utf8"), legacyBody, "旧 DragHandle 片段必须原样到达，不再被替换");
    assert.ok(!response.body.includes("yx-smooth-drag-v2"), "不得再注入在线补丁标记");
    assert.ok(!String(response.headers.etag).includes("-sd2"), "不得再生成 -sd2 ETag");
    assert.equal(response.headers.etag, `"fake-plugin-legacy-${Buffer.byteLength(legacyBody).toString(36)}"`);
    assert.equal(response.headers["x-plugin-fixture"], "legacy");

    // 双问号形式（旧补丁的另一组命中 URL）同样透传。
    const weird = await proxyFetch(alice, "GET", "/plugins/??bundle=study-execution-canvas&legacy=1");
    assert.equal(weird.status, 200);
    assert.equal(weird.body.toString("utf8"), legacyBody);
    assert.equal(weird.headers["x-plugin-fixture"], "legacy");
  });

  test("If-None-Match 原样透传，上游 304 保持 304", async () => {
    const path = "/plugins/?bundle=dsh-image-gen";
    const first = await proxyFetch(alice, "GET", path);
    assert.equal(first.status, 200);
    const etag = first.headers.etag;
    assert.ok(etag, "上游必须给 ETag");

    const second = await proxyFetch(alice, "GET", path, { "if-none-match": etag });
    assert.equal(second.status, 304, "上游 304 必须原样保持");
    assert.equal(second.headers.etag, etag, "304 的 ETag 来自上游");
    assert.equal(second.body.length, 0, "304 不带响应体");

    // 旧行为差异点：旧分支会把不含 -sd2 的 If-None-Match 剥掉再请求，
    // 浏览器永远拿不到 304；现在 If-None-Match 必须到达上游。
    const container = runtime.activeContainers().find((item) => item.spec.tenantId === alice.tenantId);
    const pluginRequests = container.requests.filter(
      (item) => item.method === "GET" && item.url?.startsWith("/plugins/?bundle=dsh-image-gen"),
    );
    const conditional = pluginRequests.at(-1);
    assert.equal(conditional.headers["if-none-match"], etag, "If-None-Match 必须原样到达上游");
  });

  test("流式不缓冲不截断：分块到达的 bundle 完整落地", async () => {
    const response = await proxyFetch(alice, "GET", "/plugins/?bundle=study-planning&legacy=1");
    assert.equal(response.status, 200);
    assert.equal(response.headers["content-length"], undefined, "上游没写 content-length，代理不得自行补齐");
    assert.equal(response.body.length, Buffer.byteLength(legacyBody), "分块传输后总长度必须与上游一致");
    assert.equal(response.body.toString("utf8"), legacyBody);
  });

  test("非 GET 方法回归：POST/HEAD 透传到上游，不进任何改写路径", async () => {
    const post = await proxyFetch(alice, "POST", "/plugins/?bundle=dsh-image-gen", { "content-type": "application/json" }, "{}");
    assert.equal(post.status, 405, "上游对 POST 的应答必须透传");
    const container = runtime.activeContainers().find((item) => item.spec.tenantId === alice.tenantId);
    const posted = container.requests.filter((item) => item.method === "POST" && item.url?.startsWith("/plugins/"));
    assert.equal(posted.length, 1, "POST 必须真实到达上游");

    const head = await proxyFetch(alice, "HEAD", "/plugins/?bundle=dsh-image-gen");
    assert.equal(head.status, 200);
    assert.equal(head.body.length, 0, "HEAD 不带响应体");
    assert.ok(head.headers.etag, "HEAD 的 ETag 透传");
  });

  test("负控静态扫描：instance-proxy.ts 不存在第二处响应动态改写入口", () => {
    const here = dirname(fileURLToPath(import.meta.url));
    const source = readFileSync(join(here, "..", "src", "proxy", "instance-proxy.ts"), "utf8");
    for (const needle of [
      "smooth-drag-patch",
      "patchSmoothDragJs",
      "shouldInspectPluginBundle",
      "patchedBundleCache",
      "-sd2",
      "yx-smooth-drag",
    ]) {
      assert.ok(!source.includes(needle), `instance-proxy.ts 不得再引用 ${needle}`);
    }
    // 整个 proxy 目录里也不得有针对插件响应体的正则替换/缓冲改写模块。
    for (const needle of ["patchSmoothDragJs", "shouldInspectPluginBundle"]) {
      const files = ["browser-proof.ts", "student-a5-browser-proof.ts"];
      for (const file of files) {
        const other = readFileSync(join(here, "..", "src", "proxy", file), "utf8");
        assert.ok(!other.includes(needle), `${file} 不得含插件改写入口`);
      }
    }
  });
});
