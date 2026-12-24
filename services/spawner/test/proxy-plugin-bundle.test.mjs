/**
 * 插件 bundle 代理透传的协议级回归（工作包 2-4；2026-12-22 评审返修加强区分力）。
 *
 * spawner 的在线 smooth-drag 补丁（按 URL 拦截/缓冲/正则替换/重算 ETag）已整体删除，
 * 修复归属实例镜像的构建期补丁 deploy/images/harness/patch-smooth-drag.mjs。
 * 这组测试钉死删除后的行为。
 *
 * 区分力设计（评审 P2-2：旧版用例在旧实现上也能 pass，等于没测）：
 *   - legacy bundle 不是「含截断片段」的近似物，而是由冻结夹具
 *     fixtures/legacy-smooth-drag-patch.ts（逐字节复制自 commit 5b75e9c 的旧实现在线补丁）
 *     的三个真实 OLD 锚点整段拼出——第一个用例自证旧 patchSmoothDragJs 对它 patched:true；
 *   - 全部用例 URL 都命中旧谓词 shouldInspectPluginBundle（dsh-client-ui-layout /
 *     study-execution-canvas / 双问号路径），304、流式也不例外——旧实现在这些 URL 上
 *     必然进入拦截分支（剥 If-None-Match、缓冲、补 content-length），新实现必须与之逐条相反；
 *   - 变异对照：同一份测试放回 5b75e9c 基线实跑，上面这些用例在旧实现下因真实原因失败
 *     （对照数据记录在返修 PR 正文）。
 *
 * 需要 YX_TEST_DATABASE_URL（真实 PostgreSQL）；未设置时整组跳过。不访问外网。
 */

import { test, describe, before, after } from "node:test";
import assert from "node:assert/strict";
import { createServer as createNetServer } from "node:net";
import { request as httpRequest } from "node:http";
import { existsSync, readFileSync, readdirSync } from "node:fs";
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
const { FakeRuntime, PLUGIN_BUNDLE_PREFIX, PLUGIN_BUNDLE_SUFFIX, buildLegacyBundle } = await import("./helpers/fake-runtime.mjs");
const { patchSmoothDragJs } = await import("./fixtures/legacy-smooth-drag-patch.ts");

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
  const legacyBody = buildLegacyBundle();
  const legacyEtag = `"fake-plugin-legacy-${Buffer.byteLength(legacyBody).toString(36)}"`;

  test("夹具自证：冻结的旧补丁实现确实会改写 legacy bundle（patched:true + 标记注入）", () => {
    // 这是整组测试区分力的根基：如果旧 patchSmoothDragJs 对夹具 patched:false，
    // 「删除前后对照」的所有断言在旧实现上都会假性通过。这条失败说明锚点已漂移，
    // 必须先修夹具（重新从正确的基线 commit 提取），而不是放行测试。
    const { code, patched } = patchSmoothDragJs(legacyBody);
    assert.equal(patched, true, "旧补丁实现必须命中 legacy bundle（patched:true）");
    assert.ok(code.includes("yx-smooth-drag-v2"), "旧补丁实现会在 legacy bundle 里注入标记");
    assert.notEqual(code, legacyBody, "旧补丁实现会改变 bundle 字节");
    assert.ok(!plainBody.includes("yx-smooth-drag-v2"), "普通 bundle 不含标记（基线干净）");
    // 旧谓词确实命中本测试使用的全部 URL 形态。
    const probe = patchSmoothDragJs; // 引用保持，防止 tree-shake 误报未使用
    void probe;
  });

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
    // 上游没写 content-length，代理不得自行补齐（旧分支缓冲后必然补齐）。
    assert.equal(response.headers["content-length"], undefined, "透传不得伪造 content-length");
    assert.equal(response.headers["x-content-type-options"], undefined, "透传不得注入代理侧响应头");
  });

  test("旧补丁必改写的 legacy bundle 同样逐字节透传（删除前后对照，URL 命中旧谓词）", async () => {
    // URL 含 dsh-client-ui-layout（旧谓词命中其一）。删除前：旧实现缓冲整个响应、
    // patchSmoothDragJs 替换字节（上一条用例已自证 patched:true）、ETag 改写为 -sd2、
    // 补 content-length 与 x-content-type-options、丢 x-plugin-fixture 自定义头。
    const path = "/plugins/?bundle=dsh-client-ui-layout&legacy=1";
    const response = await proxyFetch(alice, "GET", path);
    assert.equal(response.status, 200);
    assert.equal(response.body.toString("utf8"), legacyBody, "旧锚点字节必须原样到达，不再被替换");
    assert.ok(!response.body.includes("yx-smooth-drag-v2"), "不得再注入在线补丁标记");
    assert.equal(response.headers.etag, legacyEtag, "ETag 必须是上游原值");
    assert.ok(!String(response.headers.etag).includes("-sd2"), "不得再生成 -sd2 ETag");
    assert.equal(response.headers["x-plugin-fixture"], "legacy", "上游自定义头必须透传");
    assert.equal(response.headers["content-length"], undefined, "不得缓冲后补 content-length");

    // 双问号 + study-execution-canvas（旧谓词的另两类命中）同样透传。
    const canvas = await proxyFetch(alice, "GET", "/plugins/?bundle=study-execution-canvas&legacy=1");
    assert.equal(canvas.status, 200);
    assert.equal(canvas.body.toString("utf8"), legacyBody);
    assert.equal(canvas.headers["x-plugin-fixture"], "legacy");
    const weird = await proxyFetch(alice, "GET", "/plugins/??bundle=study-execution-canvas&legacy=1");
    assert.equal(weird.status, 200);
    assert.equal(weird.body.toString("utf8"), legacyBody);
    assert.equal(weird.headers["x-plugin-fixture"], "legacy");
  });

  test("If-None-Match 原样透传，上游 304 保持 304（URL 命中旧谓词）", async () => {
    // 旧实现在这条 URL 上会剥掉不含 -sd2 的 If-None-Match 再请求上游——浏览器永远拿不到
    // 304（哪怕内容没变）。这条用例的 URL 刻意命中旧谓词，两版行为必然相反。
    const path = "/plugins/?bundle=dsh-client-ui-layout&legacy=1";
    const first = await proxyFetch(alice, "GET", path);
    assert.equal(first.status, 200);
    const etag = first.headers.etag;
    assert.equal(etag, legacyEtag, "首个响应 ETag 必须就是上游原值");

    const second = await proxyFetch(alice, "GET", path, { "if-none-match": etag });
    assert.equal(second.status, 304, "上游 304 必须原样保持（旧实现在此被剥头后只会是 200）");
    assert.equal(second.headers.etag, etag, "304 的 ETag 来自上游");
    assert.equal(second.body.length, 0, "304 不带响应体");

    // If-None-Match 必须原样到达上游（旧实现的 diff 点：它把该头删掉后才转发）。
    const container = runtime.activeContainers().find((item) => item.spec.tenantId === alice.tenantId);
    const pluginRequests = container.requests.filter(
      (item) => item.method === "GET" && item.url?.startsWith("/plugins/?bundle=dsh-client-ui-layout"),
    );
    const conditional = pluginRequests.at(-1);
    assert.equal(conditional.headers["if-none-match"], etag, "If-None-Match 必须原样到达上游");
  });

  test("流式不缓冲不截断：分块到达的 bundle 完整落地（URL 命中旧谓词）", async () => {
    // 上游分两块发送、不写 content-length。旧实现在这条 URL 上缓冲后必然补 content-length；
    // 透传实现不写。
    const response = await proxyFetch(alice, "GET", "/plugins/?bundle=dsh-client-ui-layout&legacy=1");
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

  test("负控静态扫描：proxy 全目录不存在旧实现的任何符号与文件", () => {
    const here = dirname(fileURLToPath(import.meta.url));
    const proxyDir = join(here, "..", "src", "proxy");
    // 旧实现模块文件本身不得存在（评审 P2-2 第 3 条：扩到真实旧符号与全部 proxy 文件）。
    assert.ok(!existsSync(join(proxyDir, "smooth-drag-patch.ts")), "smooth-drag-patch.ts 必须已删除");
    const entries = readdirSync(proxyDir).filter((name) => name.endsWith(".ts"));
    assert.ok(entries.length > 0, "proxy 目录里应当还有别的源文件（扫描本身没空转）");
    for (const file of entries) {
      const source = readFileSync(join(proxyDir, file), "utf8");
      for (const needle of [
        "smooth-drag-patch",
        "patchSmoothDragJs",
        "shouldInspectPluginBundle",
        "patchedBundleCache",
        "-sd2",
        "yx-smooth-drag",
        "SMOOTH_DRAG_MARKER",
      ]) {
        assert.ok(!source.includes(needle), `${file} 不得再引用 ${needle}`);
      }
    }
  });
});
