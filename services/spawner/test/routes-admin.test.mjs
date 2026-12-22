/**
 * 路由组（主备 / 渠道池）与渠道体检测试（2026-12-18）。
 *   - 纯函数 / 网关客户端请求形状：不需要数据库，总是运行；
 *   - 管理台与服务：真实 PostgreSQL + Spawner HTTP，网关是内存假实现（不连任何真实服务商）。
 *     需要 YX_TEST_DATABASE_URL；没有就整体跳过。
 */
import { test, describe, before, after } from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { createServer as createNetServer } from "node:net";
import { mkdtempSync, rmSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const { buildLitellmRoutingGroups } = await import("../src/platform/routing.ts");
const { GatewayAdminClient } = await import("../src/gateway/client.ts");
const { loadConfig } = await import("../src/config.ts");
const { createPool } = await import("../src/db.ts");
const { runMigrations } = await import("../src/migrate.ts");
const { createApp } = await import("../src/http/app.ts");
const { AuthService } = await import("../src/auth/service.ts");
const { PlatformService } = await import("../src/platform/service.ts");
const { createInvite } = await import("../src/auth/invites.ts");
const { renderAdminRoutesPage } = await import("../src/http/admin-pages.ts");

const SECRET = "r".repeat(48);
const TENANT_SECRET = "s".repeat(48);

describe("routing group → LiteLLM payload (pure)", () => {
  test("priority sorts smallest first, ties break by name, and shape matches LiteLLM RoutingGroup", () => {
    const built = buildLitellmRoutingGroups([
      { name: "rg-main", members: [{ modelName: "b-model", priority: 2 }, { modelName: "a-model", priority: 1 }] },
      { name: "rg-pool", members: [{ modelName: "z-key", priority: 1 }, { modelName: "a-key", priority: 1 }] },
    ]);
    assert.deepEqual(built, [
      {
        group_name: "rg-main",
        models: ["a-model", "b-model"],
        routing_strategy: "priority",
        model_priorities: { "a-model": 1, "b-model": 2 },
      },
      {
        group_name: "rg-pool",
        models: ["a-key", "z-key"],
        routing_strategy: "priority",
        model_priorities: { "a-key": 1, "z-key": 1 },
      },
    ]);
  });

  test("duplicate members collapse to one entry and empty input clears groups", () => {
    const built = buildLitellmRoutingGroups([
      { name: "rg-dup", members: [{ modelName: "m1", priority: 2 }, { modelName: "m1", priority: 1 }] },
    ]);
    assert.deepEqual(built[0].models, ["m1"]);
    assert.deepEqual(built[0].model_priorities, { m1: 1 });
    assert.deepEqual(buildLitellmRoutingGroups([]), []);
  });

  test("GatewayAdminClient.updateRoutingGroups POSTs /config/update with router_settings.routing_groups", async () => {
    const seen = [];
    const server = createServer((req, res) => {
      let raw = "";
      req.on("data", (chunk) => { raw += chunk; });
      req.on("end", () => {
        seen.push({ method: req.method, url: req.url, auth: req.headers.authorization, body: JSON.parse(raw || "{}") });
        res.writeHead(200, { "content-type": "application/json" });
        res.end(JSON.stringify({ message: "Config updated successfully" }));
      });
    });
    await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
    const port = server.address().port;
    try {
      const client = new GatewayAdminClient({ baseUrl: `http://127.0.0.1:${port}`, masterKey: "test-master-key", timeoutMs: 5000 });
      await client.updateRoutingGroups([
        { name: "rg-main", members: [{ modelName: "slow", priority: 2 }, { modelName: "fast", priority: 1 }] },
      ]);
      assert.equal(seen.length, 1);
      assert.equal(seen[0].method, "POST");
      assert.equal(seen[0].url, "/config/update");
      assert.equal(seen[0].auth, "Bearer test-master-key");
      assert.deepEqual(seen[0].body, {
        router_settings: {
          routing_groups: [{
            group_name: "rg-main",
            models: ["fast", "slow"],
            routing_strategy: "priority",
            model_priorities: { fast: 1, slow: 2 },
          }],
        },
      });
      await client.updateRoutingGroups([]);
      assert.deepEqual(seen[1].body.router_settings.routing_groups, []);
    } finally {
      await new Promise((resolve) => server.close(resolve));
    }
  });

  test("routes page renders the new form, builtins, group members and health states", () => {
    const now = new Date("2026-12-18T08:00:00Z");
    const html = renderAdminRoutesPage({
      groups: [
        {
          id: "rg_1", name: "smart-main", kind: "text", created_by: null, created_at: now, updated_at: now,
          members: [
            { group_id: "rg_1", model_name: "builtin-text-a", platform_model_id: null, priority: 1 },
            { group_id: "rg_1", model_name: "deepseek-v3", platform_model_id: "pm_1", priority: 2 },
          ],
        },
      ],
      models: [
        { id: "pm_1", model_name: "deepseek-v3", kind: "text", enabled: true },
        { id: "pm_2", model_name: "img-1", kind: "image", enabled: true },
      ],
      builtinText: ["builtin-text-a", "builtin-text-b"],
      builtinImage: ["builtin-image"],
      health: [
        { model_name: "deepseek-v3", status: "bad", latency_ms: 12, message: "密钥无效", checked_at: now, consecutive_failures: 2 },
      ],
      liveInstances: 0,
    });
    assert.match(html, /路由组（主备与渠道池）/);
    assert.match(html, /新建路由组/);
    assert.match(html, /渠道体检/);
    assert.match(html, /smart-main/);
    assert.match(html, /老师看到的模型名就是它/);
    assert.match(html, /优先级 1 · 先试/);
    assert.match(html, /优先级 2/);
    assert.match(html, /连续 2 次/);
    assert.match(html, /密钥无效/);
    // 生图模型不作为候选出现
    assert.ok(!html.includes('value="img-1"'));
    assert.ok(!html.includes('value="builtin-image"'));
    assert.match(html, /action="\/admin\/routes\/rg_1\/update"/);
    assert.match(html, /action="\/admin\/routes\/rg_1\/delete"/);
    assert.match(html, /action="\/admin\/routes\/health"/);
    assert.match(html, /href="\/admin\/routes" class="active"/);
    assert.match(html, /保存后会把路由组写进模型网关/);
    assert.ok(!html.includes("发布后会把模型写进模型网关"));
  });

  test("equal priority members are shown as a shared pool, not as a first/second attempt order", () => {
    const now = new Date("2026-12-18T08:00:00Z");
    const html = renderAdminRoutesPage({
      groups: [
        {
          id: "rg_pool", name: "pool-demo", kind: "text", created_by: null, created_at: now, updated_at: now,
          members: [
            { group_id: "rg_pool", model_name: "key-a", platform_model_id: "pm_1", priority: 1 },
            { group_id: "rg_pool", model_name: "key-b", platform_model_id: "pm_2", priority: 1 },
          ],
        },
      ],
      models: [
        { id: "pm_1", model_name: "key-a", kind: "text", enabled: true },
        { id: "pm_2", model_name: "key-b", kind: "text", enabled: true },
      ],
      builtinText: [], builtinImage: [], health: [], liveInstances: 0,
    });
    assert.match(html, /优先级 1 · 同优先级分摊/);
    assert.match(html, /2 个成员分摊请求/);
    assert.ok(!html.includes("优先级 1 · 先试"));
    assert.ok(!html.includes("第 1 个尝试"));
    // 两端优先级输入都带 required，清空时浏览器先提示而不是提交空值
    assert.match(html, /name="priority:key-a" min="1" max="999" step="1" value="1" required/);
  });

  test("routes page without groups explains the empty state; insufficient candidates blocks creation", () => {
    const html = renderAdminRoutesPage({
      groups: [], models: [], builtinText: ["only-one"], builtinImage: [], health: [], liveInstances: 0,
    });
    assert.match(html, /还没有路由组/);
    assert.match(html, /不到两个，还不能创建路由组/);
    assert.ok(!html.includes('name="member"'));
  });
});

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

function fakeGateway() {
  const calls = { add: [], delete: [], sync: [], routingGroups: [] };
  let seq = 0;
  let failNextRouting = false;
  let routingAlwaysFails = false;
  return {
    calls,
    failNextRouting() { failNextRouting = true; },
    setRoutingAlwaysFail(value) { routingAlwaysFails = value; },
    async addModel(input) {
      calls.add.push(input);
      seq += 1;
      return { modelId: `litellm-model-${seq}` };
    },
    async deleteModel(modelId) {
      calls.delete.push(modelId);
    },
    async syncKeyModels(models) {
      calls.sync.push(models);
      return 0;
    },
    async updateRoutingGroups(groups) {
      if (routingAlwaysFails) throw new Error("gateway rejects routing groups");
      if (failNextRouting) {
        failNextRouting = false;
        throw new Error("gateway routing failed");
      }
      calls.routingGroups.push(JSON.parse(JSON.stringify(groups)));
    },
  };
}

const TEST_DB = process.env.YX_TEST_DATABASE_URL;
const describeDb = TEST_DB ? describe : describe.skip;

describeDb("admin route groups (主备 / 渠道池) and model health", () => {
  let pool;
  let app;
  let port;
  let baseUrl;
  let dir;
  let gateway;
  let service;
  let admin;
  let otherUser;
  let deepseekId;
  let qwenId;
  let imageId;
  const probeCalls = [];
  const probeBad = new Set();

  const sampleModel = {
    modelName: "deepseek-v3",
    kind: "text",
    upstreamModel: "deepseek-chat",
    apiBase: "https://api.deepseek.com/v1",
    apiKey: "{{API_KEY_aaaaaaaaaaaaaaaaaaaaaaaaaaaa}}",
    displayPriceCny: 2,
    inputPriceCny: 1,
    outputPriceCny: 3,
    contextWindow: 64000,
    maxTokens: 4096,
    supportsImage: false,
  };

  before(async () => {
    port = await freePort();
    const config = loadConfig({
      YX_DATABASE_URL: TEST_DB,
      YX_PUBLIC_BASE_URL: `http://127.0.0.1:${port}`,
      YX_SESSION_SECRET: SECRET,
      YX_TENANT_TOKEN_SECRET: TENANT_SECRET,
      YX_COOKIE_SECURE: "false",
      YX_GATEWAY_MODE: "mock",
    });
    pool = createPool(config);
    await runMigrations(pool);
    await pool.query("TRUNCATE audit_log, sessions, invites, platform_builtin_plugin_overrides, platform_plugins, platform_model_health, platform_route_members, platform_route_groups, platform_models, users RESTART IDENTITY CASCADE");
    dir = mkdtempSync(join(tmpdir(), "yx-routes-admin-"));
    gateway = fakeGateway();
    service = new PlatformService({
      pool,
      gateway,
      dir,
      internalBaseUrl: "http://spawner.test",
      builtinTextModels: ["builtin-text-a", "builtin-text-b"],
      builtinImageModels: ["builtin-image"],
      imageEditModel: "",
      usdPerCny: 0.139,
      logger: () => undefined,
      refreshInstances: async () => ({ total: 0, refreshed: 0, failed: 0, deferred: 0 }),
      probeModel: async (input) => {
        probeCalls.push(input);
        if (probeBad.has(input.model)) {
          return { ok: false, message: "密钥无效或已过期，服务商拒绝了请求。", durationMs: 12, calledModel: input.kind === "text" };
        }
        return { ok: true, message: "连通正常。", durationMs: 34, calledModel: input.kind === "text" };
      },
    });
    await service.init();
    app = createApp({ config, pool, auth: new AuthService(pool, config), platform: service, admin: null, logger: () => undefined });
    await new Promise((resolve) => app.server.listen(port, "127.0.0.1", resolve));
    baseUrl = `http://127.0.0.1:${port}`;

    admin = await register("route_admin");
    await pool.query("UPDATE users SET role = 'admin' WHERE id = $1", [admin.userId]);
    otherUser = await register("route_user");

    deepseekId = (await service.addModel(sampleModel, admin.userId)).id;
    qwenId = (await service.addModel({
      ...sampleModel,
      modelName: "qwen-max",
      upstreamModel: "qwen-max",
      apiBase: "https://dashscope.aliyuncs.com/compatible-mode/v1",
    }, admin.userId)).id;
    imageId = (await service.addModel({
      ...sampleModel,
      modelName: "img-1",
      upstreamModel: "gpt-image-1",
      kind: "image",
      displayPriceCny: 0.5,
      supportsImage: true,
    }, admin.userId)).id;
    assert.deepEqual(gateway.calls.routingGroups, [], "publishing models without groups must not wipe gateway routing");
  });

  after(async () => {
    await app?.close().catch(() => undefined);
    await pool?.end().catch(() => undefined);
    if (dir) rmSync(dir, { recursive: true, force: true });
  });

  async function register(name) {
    const invite = await createInvite(pool, { note: `test ${name}` });
    const response = await fetch(`${baseUrl}/api/auth/register`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ inviteCode: invite.code, username: name, displayName: name, "password": "TestPass!2026" }),
    });
    assert.equal(response.status, 201);
    const body = await response.json();
    return { cookie: (response.headers.get("set-cookie") ?? "").split(";")[0], userId: body.user.id };
  }

  async function get(path, user) {
    const response = await fetch(`${baseUrl}${path}`, { headers: { cookie: user.cookie } });
    return { status: response.status, body: await response.text() };
  }

  async function postFields(path, user, pairs) {
    const body = new URLSearchParams();
    for (const [key, value] of pairs) body.append(key, String(value));
    const response = await fetch(`${baseUrl}${path}`, {
      method: "POST",
      redirect: "manual",
      headers: { cookie: user.cookie, "content-type": "application/x-www-form-urlencoded" },
      body,
    });
    return { status: response.status, location: response.headers.get("location"), body: await response.text() };
  }

  let groupId;
  let builtinGroupId;

  test("page opens for admins, is linked from the nav, and stays closed to non-admins", async () => {
    const page = await get("/admin/routes", admin);
    assert.equal(page.status, 200);
    assert.match(page.body, /路由组（主备与渠道池）/);
    assert.match(page.body, /新建路由组/);
    assert.match(page.body, /还没有路由组/);
    assert.match(page.body, /value="deepseek-v3"/);
    assert.match(page.body, /value="builtin-text-a"/);
    assert.ok(!page.body.includes('value="img-1"'));
    const modelsPage = await get("/admin/models", admin);
    assert.match(modelsPage.body, /href="\/admin\/routes"/);
    const forbidden = await get("/admin/routes", otherUser);
    assert.equal(forbidden.status, 403);
    const forbiddenPost = await postFields("/admin/routes", otherUser, [["name", "hack-group"], ["member", "deepseek-v3"], ["priority:deepseek-v3", "1"], ["member", "qwen-max"], ["priority:qwen-max", "2"]]);
    assert.equal(forbiddenPost.status, 403);
    assert.equal((await service.listRouteGroups()).length, 0);
  });

  test("creating a group via the form syncs the gateway, publishes the catalog and whitelists the group name", async () => {
    const result = await postFields("/admin/routes", admin, [
      ["name", "smart-main"],
      ["member", "deepseek-v3"], ["priority:deepseek-v3", "1"],
      ["member", "qwen-max"], ["priority:qwen-max", "2"],
    ]);
    assert.equal(result.status, 303);
    assert.equal(result.location, "/admin/routes?ok=route_added");
    const groups = await service.listRouteGroups();
    assert.equal(groups.length, 1);
    groupId = groups[0].id;
    assert.equal(groups[0].name, "smart-main");
    assert.deepEqual(groups[0].members.map((m) => [m.model_name, m.priority, m.platform_model_id !== null]), [
      ["deepseek-v3", 1, true],
      ["qwen-max", 2, true],
    ]);
    const lastSpec = gateway.calls.routingGroups.at(-1);
    assert.deepEqual(lastSpec, [{ name: "smart-main", members: [{ modelName: "deepseek-v3", priority: 1 }, { modelName: "qwen-max", priority: 2 }] }]);
    const catalog = JSON.parse(readFileSync(service.catalogPath(), "utf8"));
    const groupModel = catalog.models.find((m) => m.id === "smart-main");
    assert.ok(groupModel);
    assert.equal(groupModel.kind, "text");
    assert.equal(groupModel.builtin, false);
    assert.equal(groupModel.contextWindow, 64000);
    assert.ok(gateway.calls.sync.at(-1).includes("smart-main"));
    assert.ok(gateway.calls.sync.at(-1).includes("deepseek-v3"));
    assert.ok(!JSON.stringify(catalog).includes("{{API_KEY_aaaaaaaaaaaaaaaaaaaaaaaaaaaa}}"));

    const page = await get("/admin/routes?ok=route_added", admin);
    assert.match(page.body, /路由组已创建并发布/);
    assert.match(page.body, /老师看到的模型名就是它/);
    assert.match(page.body, /优先级 1 · 先试/);
    assert.match(page.body, /优先级 2/);
  });

  test("invalid groups are rejected with a clear flash and never reach the gateway or database", async () => {
    const before = gateway.calls.routingGroups.length;
    const cases = [
      { pairs: [["name", "one-member"], ["member", "deepseek-v3"], ["priority:deepseek-v3", "1"]], code: "invalid_route" },
      { pairs: [["name", "bad-priority"], ["member", "deepseek-v3"], ["priority:deepseek-v3", "0"], ["member", "qwen-max"], ["priority:qwen-max", "2"]], code: "invalid_route" },
      { pairs: [["name", "fraction"], ["member", "deepseek-v3"], ["priority:deepseek-v3", "1.5"], ["member", "qwen-max"], ["priority:qwen-max", "2"]], code: "invalid_route" },
      { pairs: [["name", "bad name!"], ["member", "deepseek-v3"], ["priority:deepseek-v3", "1"], ["member", "qwen-max"], ["priority:qwen-max", "2"]], code: "invalid_route" },
      { pairs: [["name", "qwen-max"], ["member", "deepseek-v3"], ["priority:deepseek-v3", "1"], ["member", "qwen-max"], ["priority:qwen-max", "2"]], code: "route_name_taken" },
      { pairs: [["name", "builtin-text-a"], ["member", "deepseek-v3"], ["priority:deepseek-v3", "1"], ["member", "qwen-max"], ["priority:qwen-max", "2"]], code: "route_name_taken" },
      { pairs: [["name", "smart-main"], ["member", "deepseek-v3"], ["priority:deepseek-v3", "1"], ["member", "qwen-max"], ["priority:qwen-max", "2"]], code: "route_name_taken" },
      { pairs: [["name", "has-image"], ["member", "deepseek-v3"], ["priority:deepseek-v3", "1"], ["member", "img-1"], ["priority:img-1", "2"]], code: "invalid_route" },
      { pairs: [["name", "missing-model"], ["member", "deepseek-v3"], ["priority:deepseek-v3", "1"], ["member", "no-such-model"], ["priority:no-such-model", "2"]], code: "invalid_route" },
    ];
    for (const item of cases) {
      const result = await postFields("/admin/routes", admin, item.pairs);
      assert.equal(result.status, 303);
      assert.equal(result.location, `/admin/routes?error=${item.code}`, item.pairs[0][1]);
    }
    assert.equal(gateway.calls.routingGroups.length, before);
    assert.equal((await service.listRouteGroups()).length, 1);
    await assert.rejects(
      service.createRouteGroup({ name: "direct-image", members: [{ modelName: "img-1", priority: 1 }, { modelName: "deepseek-v3", priority: 2 }] }, admin.userId),
      /生图模型不能加入路由组/,
    );
    const flash = await get("/admin/routes?error=invalid_route", admin);
    assert.match(flash.body, /路由组没有保存/);
    const taken = await get("/admin/routes?error=route_name_taken", admin);
    assert.match(taken.body, /已经被已有模型或其他路由组使用/);
  });

  test("a gateway refusal on create leaves no group, no catalog entry and shows an honest error", async () => {
    gateway.setRoutingAlwaysFail(true);
    const result = await postFields("/admin/routes", admin, [
      ["name", "gateway-will-fail"],
      ["member", "deepseek-v3"], ["priority:deepseek-v3", "1"],
      ["member", "qwen-max"], ["priority:qwen-max", "1"],
    ]);
    gateway.setRoutingAlwaysFail(false);
    assert.equal(result.status, 303);
    assert.equal(result.location, "/admin/routes?error=route_gateway_failed");
    assert.ok(!(await service.listRouteGroups()).some((g) => g.name === "gateway-will-fail"));
    const catalog = JSON.parse(readFileSync(service.catalogPath(), "utf8"));
    assert.ok(!catalog.models.some((m) => m.id === "gateway-will-fail"));
    const flash = await get("/admin/routes?error=route_gateway_failed", admin);
    assert.match(flash.body, /写入模型网关没有成功/);
  });

  test("builtin text models can be members; metadata follows the highest-priority member", async () => {
    const result = await postFields("/admin/routes", admin, [
      ["name", "with-builtin"],
      ["member", "deepseek-v3"], ["priority:deepseek-v3", "1"],
      ["member", "builtin-text-a"], ["priority:builtin-text-a", "2"],
    ]);
    assert.equal(result.location, "/admin/routes?ok=route_added");
    const group = (await service.listRouteGroups()).find((g) => g.name === "with-builtin");
    builtinGroupId = group.id;
    assert.equal(group.members[0].model_name, "deepseek-v3");
    assert.equal(group.members[1].model_name, "builtin-text-a");
    assert.equal(group.members[1].platform_model_id, null);
    const catalog = JSON.parse(readFileSync(service.catalogPath(), "utf8"));
    const entry = catalog.models.find((m) => m.id === "with-builtin");
    assert.equal(entry.contextWindow, 64000);
    // 既有路由组仍在同步结果里（全量覆盖，不是只发变化的那一个）
    const spec = gateway.calls.routingGroups.at(-1);
    assert.deepEqual(spec.map((g) => g.name).sort(), ["smart-main", "with-builtin"]);
  });

  test("updating members and priorities posts the new pool to the gateway and keeps the group name", async () => {
    const result = await postFields(`/admin/routes/${groupId}/update`, admin, [
      ["member", "qwen-max"], ["priority:qwen-max", "1"],
      ["member", "deepseek-v3"], ["priority:deepseek-v3", "1"],
    ]);
    assert.equal(result.status, 303);
    assert.equal(result.location, "/admin/routes?ok=route_updated");
    const group = await service.findRouteGroup(groupId);
    assert.equal(group.name, "smart-main");
    assert.deepEqual(group.members.map((m) => [m.model_name, m.priority]), [["deepseek-v3", 1], ["qwen-max", 1]]);
    const spec = gateway.calls.routingGroups.at(-1).find((g) => g.name === "smart-main");
    assert.deepEqual(spec.members, [{ modelName: "deepseek-v3", priority: 1 }, { modelName: "qwen-max", priority: 1 }]);
    const page = await get("/admin/routes", admin);
    assert.match(page.body, /路由组已调整并发布|smart-main/);
    // 调整成一个成员是非法的：拒绝且原成员不变
    const bad = await postFields(`/admin/routes/${groupId}/update`, admin, [["member", "qwen-max"], ["priority:qwen-max", "1"]]);
    assert.equal(bad.location, "/admin/routes?error=invalid_route");
    assert.equal((await service.findRouteGroup(groupId)).members.length, 2);
  });

  test("health check probes every added model with its own stored key, records ok/bad and consecutive failures", async () => {
    probeCalls.length = 0;
    probeBad.add("qwen-max");
    const first = await postFields("/admin/routes/health", admin, []);
    assert.equal(first.status, 303);
    assert.equal(first.location, "/admin/routes?ok=health_checked&checked=3&bad=1");
    assert.equal(probeCalls.length, 3);
    const deepseekCall = probeCalls.find((c) => c.model === "deepseek-chat");
    assert.equal(deepseekCall.apiKey, "{{API_KEY_aaaaaaaaaaaaaaaaaaaaaaaaaaaa}}");
    assert.equal(deepseekCall.apiBase, "https://api.deepseek.com/v1");
    assert.equal(deepseekCall.kind, "text");
    assert.equal(probeCalls.find((c) => c.model === "qwen-max").kind, "text");
    assert.equal(probeCalls.find((c) => c.model === "gpt-image-1").kind, "image");

    let health = Object.fromEntries((await service.listModelHealth()).map((h) => [h.model_name, h]));
    assert.equal(health["deepseek-v3"].status, "ok");
    assert.equal(health["deepseek-v3"].consecutive_failures, 0);
    assert.equal(health["qwen-max"].status, "bad");
    assert.equal(health["qwen-max"].consecutive_failures, 1);
    assert.match(health["qwen-max"].message, /密钥无效/);
    assert.equal(health["img-1"].status, "ok");

    await postFields("/admin/routes/health", admin, []);
    health = Object.fromEntries((await service.listModelHealth()).map((h) => [h.model_name, h]));
    assert.equal(health["qwen-max"].consecutive_failures, 2);

    const page = await get("/admin/routes?ok=health_checked&checked=3&bad=1", admin);
    assert.match(page.body, /体检完成：检查了 3 个已添加模型，2 个正常，1 个异常/);
    assert.match(page.body, /连续 2 次/);
    assert.match(page.body, /密钥无效或已过期/);

    const modelsPage = await get("/admin/models", admin);
    assert.match(modelsPage.body, /上次体检：/);
    assert.match(modelsPage.body, /异常/);

    // 恢复后清零
    probeBad.delete("qwen-max");
    await postFields("/admin/routes/health", admin, []);
    health = Object.fromEntries((await service.listModelHealth()).map((h) => [h.model_name, h]));
    assert.equal(health["qwen-max"].status, "ok");
    assert.equal(health["qwen-max"].consecutive_failures, 0);
  });

  test("renaming a member model carries the route group and its health record to the new name", async () => {
    const existing = await service.findModel(deepseekId);
    await service.updateModel(deepseekId, {
      ...sampleModel,
      modelName: "deepseek-v3-fast",
      apiKey: "",
      contextWindow: existing.context_window,
      maxTokens: existing.max_tokens,
    }, admin.userId);
    const group = await service.findRouteGroup(groupId);
    assert.ok(group.members.some((m) => m.model_name === "deepseek-v3-fast"));
    assert.ok(!group.members.some((m) => m.model_name === "deepseek-v3"));
    const spec = gateway.calls.routingGroups.at(-1).find((g) => g.name === "smart-main");
    assert.deepEqual(spec.members.map((m) => m.modelName).sort(), ["deepseek-v3-fast", "qwen-max"]);
    const health = (await service.listModelHealth()).find((h) => h.model_name === "deepseek-v3-fast");
    assert.equal(health.status, "ok");
  });

  test("models referenced by a route group cannot be deleted or switched to image; unreferenced ones can", async () => {
    await assert.rejects(service.deleteModel(deepseekId), /正在被路由组「smart-main、with-builtin」使用/);
    assert.ok(await service.findModel(deepseekId));

    const imageAttempt = await postFields(`/admin/models/${deepseekId}/update`, admin, [
      ["modelName", "deepseek-v3-fast"], ["kind", "image"], ["upstreamModel", "deepseek-chat"],
      ["apiBase", "https://api.deepseek.com/v1"], ["apiKey", ""], ["displayPrice", "2"],
    ]);
    assert.equal(imageAttempt.status, 303);
    assert.match(imageAttempt.location, /\/admin\/models\/[^/]+\/edit\?error=model_in_use/);
    assert.equal((await service.findModel(deepseekId)).kind, "text");

    // 通过模型管理页的删除按钮删除被引用的模型：给出「正在被路由组使用」的明确提示，不能只说「填写不符合要求」
    const deleteAttempt = await postFields(`/admin/models/${deepseekId}/delete`, admin, []);
    assert.equal(deleteAttempt.status, 303);
    assert.equal(deleteAttempt.location, "/admin/models?error=model_in_use");
    assert.ok(await service.findModel(deepseekId));
    const flashPage = await get("/admin/models?error=model_in_use", admin);
    assert.match(flashPage.body, /这个模型正在被路由组使用/);
    assert.match(flashPage.body, /路由组（主备）/);

    // 不在任何路由组里的生图模型可以正常删除
    await service.deleteModel(imageId);
    assert.equal(await service.findModel(imageId), null);
  });

  test("deleting a route group removes it from the gateway and catalog but keeps its member models", async () => {
    const result = await postFields(`/admin/routes/${groupId}/delete`, admin, []);
    assert.equal(result.status, 303);
    assert.equal(result.location, "/admin/routes?ok=route_deleted");
    assert.equal(await service.findRouteGroup(groupId), null);
    const spec = gateway.calls.routingGroups.at(-1);
    assert.ok(!spec.some((g) => g.name === "smart-main"));
    assert.ok(spec.some((g) => g.name === "with-builtin"));
    const catalog = JSON.parse(readFileSync(service.catalogPath(), "utf8"));
    assert.ok(!catalog.models.some((m) => m.id === "smart-main"));
    assert.ok(catalog.models.some((m) => m.id === "deepseek-v3-fast"));
    assert.ok(catalog.models.some((m) => m.id === "qwen-max"));
    assert.ok(!gateway.calls.sync.at(-1).includes("smart-main"));
    // 还被另一个路由组（with-builtin）引用时仍然不能删除
    await assert.rejects(service.deleteModel(deepseekId), /正在被路由组「with-builtin」使用/);

    const after = await postFields(`/admin/routes/${builtinGroupId}/delete`, admin, []);
    assert.equal(after.location, "/admin/routes?ok=route_deleted");
    assert.deepEqual(gateway.calls.routingGroups.at(-1), []);
    // 不再被任何路由组引用后，成员模型本身不受影响、可以正常删除
    await service.deleteModel(deepseekId);
    assert.equal(await service.findModel(deepseekId), null);
    assert.ok(await service.findModel(qwenId));

    assert.equal((await pastFormSafe("/admin/routes/missing/delete", admin)).location, "/admin/routes?error=not_found");
  });

  async function pastFormSafe(path, user) {
    const response = await fetch(`${baseUrl}${path}`, {
      method: "POST", redirect: "manual", headers: { cookie: user.cookie, "content-type": "application/x-www-form-urlencoded" }, body: "",
    });
    return { status: response.status, location: response.headers.get("location") };
  }
});
