/**
 * 模型管理（添加/调整/探测）集成测试：真实 PostgreSQL + 真实 Spawner HTTP 服务，
 * 网关是记录调用的内存假实现（不发 LiteLLM 请求、不产生费用）。
 * 需要 YX_TEST_DATABASE_URL；没有就整体跳过。
 */
import { test, describe, before, after } from "node:test";
import assert from "node:assert/strict";
import { createServer as createNetServer } from "node:net";
import { mkdtempSync, rmSync, existsSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const { loadConfig } = await import("../src/config.ts");
const { createPool } = await import("../src/db.ts");
const { runMigrations } = await import("../src/migrate.ts");
const { createApp } = await import("../src/http/app.ts");
const { AuthService } = await import("../src/auth/service.ts");
const { PlatformService } = await import("../src/platform/service.ts");
const { createInvite } = await import("../src/auth/invites.ts");
const { renderAdminModelsPage, renderAdminModelEditPage, VENDOR_PRESETS } = await import("../src/http/admin-pages.ts");

const TEST_DB = process.env.YX_TEST_DATABASE_URL;
const describeDb = TEST_DB ? describe : describe.skip;
const SECRET = "p".repeat(48);
const TENANT_SECRET = "q".repeat(48);
const OLD_KEY = "sk-old-0123456789abcdef";
const NEW_KEY = "sk-new-9876543210fedcba";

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
  const calls = { add: [], delete: [], sync: [] };
  let seq = 0;
  let failNextAdd = false;
  return {
    calls,
    failNextAdd() { failNextAdd = true; },
    async addModel(input) {
      if (failNextAdd) {
        failNextAdd = false;
        throw new Error("gateway add failed");
      }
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
  };
}

describeDb("admin model management: add / adjust / probe", () => {
  let pool;
  let app;
  let port;
  let baseUrl;
  let dir;
  let gateway;
  let service;
  let admin;
  let otherUser;
  let rateAdmin;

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
    await pool.query("TRUNCATE audit_log, sessions, invites, platform_builtin_plugin_overrides, platform_plugins, platform_models, users RESTART IDENTITY CASCADE");
    dir = mkdtempSync(join(tmpdir(), "yx-models-admin-"));
    gateway = fakeGateway();
    service = new PlatformService({
      pool,
      gateway,
      dir,
      internalBaseUrl: "http://spawner.test",
      builtinTextModels: ["builtin-text"],
      builtinImageModels: ["builtin-image"],
      imageEditModel: "",
      usdPerCny: 0.139,
      refreshInstances: async () => ({ total: 0, refreshed: 0, failed: 0, deferred: 0 }),
    });
    await service.init();
    app = createApp({ config, pool, auth: new AuthService(pool, config), platform: service, admin: null, logger: () => undefined });
    await new Promise((resolve) => app.server.listen(port, "127.0.0.1", resolve));
    baseUrl = `http://127.0.0.1:${port}`;

    admin = await register("model_admin");
    await pool.query("UPDATE users SET role = 'admin' WHERE id = $1", [admin.userId]);
    otherUser = await register("model_user");
    rateAdmin = await register("rate_admin");
    await pool.query("UPDATE users SET role = 'admin' WHERE id = $1", [rateAdmin.userId]);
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
      body: JSON.stringify({ inviteCode: invite.code, username: name, displayName: name, password: "TestPass!2026" }),
    });
    assert.equal(response.status, 201);
    const body = await response.json();
    return {
      cookie: (response.headers.get("set-cookie") ?? "").split(";")[0],
      userId: body.user.id,
    };
  }

  async function get(path, user, init = {}) {
    const response = await fetch(`${baseUrl}${path}`, { headers: { cookie: user.cookie }, ...init });
    return { status: response.status, body: await response.text(), response };
  }

  async function postForm(path, user, fields, extraHeaders = {}) {
    const body = new URLSearchParams();
    for (const [key, value] of Object.entries(fields)) body.set(key, String(value));
    const response = await fetch(`${baseUrl}${path}`, {
      method: "POST",
      redirect: "manual",
      headers: { cookie: user.cookie, "content-type": "application/x-www-form-urlencoded", ...extraHeaders },
      body,
    });
    const text = await response.text();
    let json = null;
    try { json = JSON.parse(text); } catch { /* not json */ }
    return { status: response.status, location: response.headers.get("location"), body: text, json };
  }

  const sampleModel = {
    modelName: "deepseek-v3",
    kind: "text",
    upstreamModel: "deepseek-chat",
    apiBase: "https://api.deepseek.com/v1",
    apiKey: OLD_KEY,
    displayPriceCny: 2,
    inputPriceCny: 1,
    outputPriceCny: 3,
    contextWindow: 64000,
    maxTokens: 4096,
    supportsImage: false,
  };

  test("adds a model, publishes the catalog, and writes the key only to a 0400 file", async () => {
    const row = await service.addModel(sampleModel, admin.userId);
    assert.equal(row.model_name, "deepseek-v3");
    assert.equal(row.upstream_model, "deepseek-chat");
    assert.equal(row.api_base, "https://api.deepseek.com/v1");
    assert.equal(row.litellm_model_id, "litellm-model-1");
    assert.equal(gateway.calls.add.length, 1);
    assert.equal(gateway.calls.add[0].apiKey, OLD_KEY);
    const keyFile = join(dir, "keys", row.api_key_file);
    assert.equal(readFileSync(keyFile, "utf8").trim(), OLD_KEY);
    const catalog = JSON.parse(readFileSync(service.catalogPath(), "utf8"));
    assert.ok(catalog.models.some((m) => m.id === "deepseek-v3" && m.kind === "text"));
    assert.ok(!JSON.stringify(catalog).includes(OLD_KEY));
  });

  test("admin models page shows the new add-model flow and an adjust entry, no stale 'not open' note", async () => {
    const { status, body } = await get("/admin/models", admin);
    assert.equal(status, 200);
    for (const needle of ["获取可用模型", "测试连接", "服务商", "渠道里的模型名", "调整"]) {
      assert.ok(body.includes(needle), `page should include ${needle}`);
    }
    // magpie 式细节：服务商分组与「去后台获取密钥」链接、密钥显示切换、模型标签列表与筛选框
    for (const needle of [
      "国内服务商（厂商直连）",
      "聚合 / 中转渠道",
      "data-keys-link",
      "去服务商后台获取密钥",
      "data-key-eye",
      "data-model-chips",
      "data-model-filter",
      "data-model-more",
      "只查询，不会保存",
    ]) {
      assert.ok(body.includes(needle), `page should include ${needle}`);
    }
    assert.ok(!body.includes("data-model-pick]"), "old single select listbox should be gone");
    assert.ok(body.includes("DeepSeek 深度求索"));
    assert.ok(body.includes("https://api.deepseek.com/v1"));
    assert.ok(body.includes('data-keys-url="https://platform.deepseek.com/api_keys"'));
    assert.ok(!body.includes("本次未开放"));
    assert.ok(body.includes(`/admin/models/${encodeURIComponent((await service.listModels(true))[0].id)}/edit`));
  });

  test("vendor presets are unique, https, grouped, carry key pages, and include the providers we actually use", () => {
    const ids = new Set();
    for (const preset of VENDOR_PRESETS) {
      assert.ok(!ids.has(preset.id), `duplicate preset ${preset.id}`);
      ids.add(preset.id);
      assert.match(preset.apiBase, /^https:\/\//);
      assert.ok(["cn", "relay", "global"].includes(preset.group), `bad group on ${preset.id}`);
      if (preset.keysUrl !== undefined) {
        assert.match(preset.keysUrl, /^https:\/\//, `keysUrl on ${preset.id} must be https`);
        assert.ok(!preset.keysUrl.includes("aff="), `strip affiliate params from ${preset.id}`);
      }
    }
    // 与 magpie internal/provider/presets.go（main，2026-12）对齐的几条关键地址
    assert.ok(VENDOR_PRESETS.some((p) => p.apiBase === "https://api.minimaxi.com/v1"), "MiniMax China endpoint follows magpie");
    assert.ok(VENDOR_PRESETS.some((p) => p.apiBase === "https://api.deepseek.com/v1"));
    assert.ok(VENDOR_PRESETS.some((p) => p.apiBase === "https://open.bigmodel.cn/api/coding/paas/v4"), "GLM Coding Plan region");
    assert.ok(VENDOR_PRESETS.some((p) => p.apiBase === "https://ark.cn-beijing.volces.com/api/coding/v3"), "Volcengine Coding Plan region");
    assert.ok(VENDOR_PRESETS.some((p) => p.apiBase === "https://ark.cn-beijing.volces.com/api/plan/v3"), "Volcengine Agent Plan region");
    assert.ok(VENDOR_PRESETS.some((p) => p.apiBase === "https://api.siliconflow.com/v1"), "SiliconFlow global");
    assert.ok(VENDOR_PRESETS.some((p) => p.apiBase === "https://tokenhub.tencentmaas.com/v1"), "Tencent TokenHub");
    assert.ok(VENDOR_PRESETS.every((p) => p.id === "custom" || typeof p.keysUrl === "string"), "every preset links to its key page");
  });

  test("edit page prefills the current configuration but never echoes the stored key", async () => {
    const [row] = await service.listModels(true);
    const { status, body } = await get(`/admin/models/${encodeURIComponent(row.id)}/edit`, admin);
    assert.equal(status, 200);
    assert.ok(body.includes("调整模型：deepseek-v3"));
    assert.ok(body.includes(`data-model-id="${row.id}"`));
    assert.ok(body.includes('value="deepseek-chat"'));
    assert.ok(body.includes('value="https://api.deepseek.com/v1"'));
    assert.ok(body.includes('action="/admin/models/' + encodeURIComponent(row.id) + '/update"'));
    assert.ok(body.includes("留空表示不改"));
    assert.ok(!body.includes(OLD_KEY), "stored key must not be rendered into the page");
    assert.ok(body.includes('value="1"')); // 输入单价（元/百万字）由成本反算回来
    assert.ok(body.includes('value="3"')); // 输出单价
    // 重新选服务商时 DeepSeek 预设应处于选中状态
    assert.match(body, /value="deepseek" data-base="https:\/\/api\.deepseek\.com\/v1" selected/);
  });

  test("edit page for an unknown id redirects back with a not-found flash", async () => {
    const result = await get("/admin/models/pm_does_not_exist/edit", admin, { redirect: "manual" });
    assert.equal(result.status, 303);
    assert.equal(result.response.headers.get("location"), "/admin/models?error=not_found");
  });

  test("non-admins and unauthenticated callers cannot probe or open model admin", async () => {
    const plain = await postForm("/admin/models/probe", otherUser, { apiBase: "https://api.example.com/v1", apiKey: OLD_KEY });
    assert.equal(plain.status, 403);
    const anon = await fetch(`${baseUrl}/admin/models/probe`, {
      method: "POST",
      redirect: "manual",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ apiBase: "https://api.example.com/v1", apiKey: OLD_KEY }).toString(),
    });
    assert.equal(anon.status, 303);
    assert.equal(anon.headers.get("location"), "/login");
    const page = await get("/admin/models", otherUser);
    assert.equal(page.status, 403);
  });

  test("probe refuses internal addresses and only reuses saved keys for the original channel", async () => {
    const blocked = await postForm("/admin/models/probe", admin, { apiBase: "http://127.0.0.1:9/v1", apiKey: OLD_KEY });
    assert.equal(blocked.status, 200);
    assert.equal(blocked.json.ok, false);
    assert.equal(blocked.json.code, "blocked_target");
    assert.match(blocked.json.message, /内网或本机/);
    assert.ok(!blocked.body.includes(OLD_KEY), "key must not be echoed back");

    const metadata = await postForm("/admin/models/test", admin, { apiBase: "http://169.254.169.254/latest", apiKey: OLD_KEY, upstreamModel: "x", kind: "text" });
    assert.equal(metadata.json.ok, false);
    assert.equal(metadata.json.code, "blocked_target");
    assert.equal(metadata.json.calledModel, undefined);

    // 调整页换地址时先要求重新填写，不能把已保存的密钥交给其他渠道。
    const [row] = await service.listModels(true);
    const viaStored = await postForm("/admin/models/test", admin, { apiBase: "http://127.0.0.1:9/v1", apiKey: "", modelId: row.id, upstreamModel: "deepseek-chat", kind: "text" });
    assert.equal(viaStored.json.ok, false);
    assert.match(viaStored.json.message, /地址已更改/);
    assert.ok(!viaStored.body.includes(OLD_KEY));
    assert.equal(await service.readStoredKey(row.id, row.api_base + "/"), OLD_KEY);
    assert.equal(await service.readStoredKey(row.id, "https://changed.example/v1"), null);

    const unknownId = await postForm("/admin/models/probe", admin, { apiBase: "https://api.example.com/v1", apiKey: "", modelId: "pm_unknown" });
    assert.equal(unknownId.json.ok, false);
    assert.match(unknownId.json.message, /没有找到这个模型原来的密钥/);

    const missing = await postForm("/admin/models/probe", admin, { apiBase: "", apiKey: "" });
    assert.equal(missing.json.ok, false);
    assert.match(missing.json.message, /请先填写接口地址和 API Key/);

    const badScheme = await postForm("/admin/models/probe", admin, { apiBase: "file:///etc/passwd", apiKey: OLD_KEY });
    assert.equal(badScheme.json.ok, false);
    assert.equal(badScheme.json.code, "invalid_target");
  });

  test("cross-site Origin is rejected on probe and update", async () => {
    const probe = await postForm("/admin/models/probe", admin, { apiBase: "http://127.0.0.1:9/v1", apiKey: OLD_KEY }, { origin: "https://evil.example" });
    assert.equal(probe.status, 403);
    const [row] = await service.listModels(true);
    const update = await postForm(`/admin/models/${row.id}/update`, admin, { modelName: "deepseek-v3", apiBase: "https://api.deepseek.com/v1", displayPrice: "2" }, { origin: "https://evil.example" });
    assert.equal(update.status, 403);
  });

  test("update via HTTP changes name, upstream, address, key, pricing and republishes", async () => {
    const [before] = await service.listModels(true);
    const result = await postForm(`/admin/models/${before.id}/update`, admin, {
      modelName: "deepseek-v3-fast",
      kind: "text",
      upstreamModel: "deepseek-ai/DeepSeek-V3",
      apiBase: "https://api.deepseek.com/v1/",
      apiKey: NEW_KEY,
      displayPrice: "4",
      inputPrice: "2",
      outputPrice: "6",
      contextWindow: "128000",
      maxTokens: "8192",
    });
    assert.equal(result.status, 303);
    assert.equal(result.location, "/admin/models?ok=model_updated");

    const afterRow = await service.findModel(before.id);
    assert.equal(afterRow.model_name, "deepseek-v3-fast");
    assert.equal(afterRow.upstream_model, "deepseek-ai/DeepSeek-V3");
    assert.equal(afterRow.api_base, "https://api.deepseek.com/v1");
    assert.equal(afterRow.display_price_cny, 4);
    assert.equal(afterRow.model_name, "deepseek-v3-fast");
    assert.equal(Number(afterRow.input_cost_per_token), Number(((2 / 1_000_000) * 0.139).toFixed(12)));
    assert.equal(Number(afterRow.output_cost_per_token), Number(((6 / 1_000_000) * 0.139).toFixed(12)));
    // 网关：先删旧配置，再加新配置
    assert.deepEqual(gateway.calls.delete, ["litellm-model-1"]);
    const added = gateway.calls.add.at(-1);
    assert.equal(added.modelName, "deepseek-v3-fast");
    assert.equal(added.upstreamModel, "deepseek-ai/DeepSeek-V3");
    assert.equal(added.apiKey, NEW_KEY);
    // 密钥文件：旧名文件清掉，新名文件写入新密钥
    assert.equal(existsSync(join(dir, "keys", before.api_key_file)), false);
    assert.equal(readFileSync(join(dir, "keys", afterRow.api_key_file), "utf8").trim(), NEW_KEY);
    // 目录：旧名消失、新名出现
    const catalog = JSON.parse(readFileSync(service.catalogPath(), "utf8"));
    assert.ok(!catalog.models.some((m) => m.id === "deepseek-v3"));
    assert.ok(catalog.models.some((m) => m.id === "deepseek-v3-fast" && m.kind === "text"));

    // 页面提示「已调整」
    const flashPage = await get("/admin/models?ok=model_updated", admin);
    assert.match(flashPage.body, /模型已调整并发布/);
  });

  test("update with a blank key keeps the stored key; unchanged name keeps the same key file", async () => {
    const before = (await service.listModels(true))[0];
    const keyPath = join(dir, "keys", before.api_key_file);
    const mtimeBefore = readFileSync(keyPath, "utf8");
    await service.updateModel(before.id, {
      modelName: before.model_name,
      kind: "text",
      upstreamModel: "deepseek-reasoner",
      apiBase: "https://api.deepseek.com/v1",
      apiKey: "",
      displayPriceCny: 3,
      supportsImage: false,
    }, admin.userId);
    const afterRow = await service.findModel(before.id);
    assert.equal(afterRow.upstream_model, "deepseek-reasoner");
    assert.equal(afterRow.api_key_file, before.api_key_file);
    assert.equal(readFileSync(keyPath, "utf8"), mtimeBefore);
    assert.equal(readFileSync(keyPath, "utf8").trim(), NEW_KEY);
    const added = gateway.calls.add.at(-1);
    assert.equal(added.apiKey, NEW_KEY, "stored key should be reused");
    // 没有单独填输入/输出单价时，统一单价同时作用于输入与输出
    assert.equal(Number(afterRow.input_cost_per_token), Number(((3 / 1_000_000) * 0.139).toFixed(12)));
    assert.equal(Number(afterRow.output_cost_per_token), Number(((3 / 1_000_000) * 0.139).toFixed(12)));
    // 未提供的上限沿用旧值
    assert.equal(afterRow.context_window, before.context_window);
    assert.equal(afterRow.max_tokens, before.max_tokens);
  });

  test("update rejects duplicate/builtin names without touching the gateway", async () => {
    const row = (await service.listModels(true))[0];
    const addCallsBefore = gateway.calls.add.length;
    const deleteCallsBefore = gateway.calls.delete.length;
    await assert.rejects(
      () => service.updateModel(row.id, { ...sampleModel, modelName: "builtin-text", apiKey: "" }, admin.userId),
      /已经存在/,
    );
    await assert.rejects(
      () => service.updateModel("pm_missing", { ...sampleModel, apiKey: NEW_KEY }, admin.userId),
      (error) => error.code === "not_found",
    );
    assert.equal(gateway.calls.add.length, addCallsBefore);
    assert.equal(gateway.calls.delete.length, deleteCallsBefore);

    // 通过表单改成一个非法名字 → 回到编辑页并带错误码
    const result = await postForm(`/admin/models/${encodeURIComponent(row.id)}/update`, admin, {
      modelName: "带中文的名字",
      kind: "text",
      upstreamModel: "x",
      apiBase: "https://api.deepseek.com/v1",
      apiKey: "",
      displayPrice: "1",
    });
    assert.equal(result.status, 303);
    assert.match(result.location, new RegExp(`^/admin/models/${encodeURIComponent(row.id)}/edit\\?error=invalid_model$`));
    assert.equal((await service.findModel(row.id)).model_name, row.model_name);
  });

  test("a failed gateway add during update restores the previous gateway config and keeps the DB row intact", async () => {
    const before = (await service.listModels(true))[0];
    gateway.failNextAdd();
    const addedBefore = gateway.calls.add.length;
    await assert.rejects(
      () => service.updateModel(before.id, {
        modelName: "would-fail",
        kind: "text",
        upstreamModel: "other-upstream",
        apiBase: "https://other.example.com/v1",
        apiKey: NEW_KEY,
        displayPriceCny: 9,
        supportsImage: false,
      }, admin.userId),
      /写入模型网关没有成功/,
    );
    // 删除旧配置后加新配置失败 → 再用旧配置加回去（同一个 apiKey / 地址 / 价格）
    const restore = gateway.calls.add.at(-1);
    assert.equal(gateway.calls.add.length, addedBefore + 1);
    assert.equal(restore.modelName, before.model_name);
    assert.equal(restore.upstreamModel, before.upstream_model);
    assert.equal(restore.apiBase, before.api_base);
    assert.equal(restore.apiKey, NEW_KEY);
    const afterRow = await service.findModel(before.id);
    assert.equal(afterRow.model_name, before.model_name);
    assert.equal(afterRow.upstream_model, before.upstream_model);
    assert.ok(afterRow.litellm_model_id && afterRow.litellm_model_id !== before.litellm_model_id, "restored model id should be recorded so it can still be adjusted/deleted");
    assert.equal(readFileSync(join(dir, "keys", before.api_key_file), "utf8").trim(), NEW_KEY, "key file untouched on failure");
  });

  test("changing channels without a new key leaves the gateway and model unchanged", async () => {
    const [row] = await service.listModels(true);
    const calls = [gateway.calls.add.length, gateway.calls.delete.length];
    await assert.rejects(
      () => service.updateModel(row.id, { ...sampleModel, modelName: row.model_name,
        apiBase: "https://image.example.com/v1", apiKey: "" }, admin.userId),
      /更换渠道地址时请重新填写密钥/,
    );
    assert.deepEqual([gateway.calls.add.length, gateway.calls.delete.length], calls);
    assert.equal((await service.findModel(row.id)).api_key_file, row.api_key_file);
    assert.equal(await service.readStoredKey(row.id, row.api_base), NEW_KEY);
  });

  test("image kind via update switches pricing unit to per-image and hides text-only pricing", async () => {
    const before = (await service.listModels(true))[0];
    const result = await postForm(`/admin/models/${encodeURIComponent(before.id)}/update`, admin, {
      modelName: before.model_name,
      kind: "image",
      upstreamModel: "gpt-image-2.6-flare",
      apiBase: "https://image.example.com/v1",
      apiKey: NEW_KEY,
      displayPrice: "0.5",
      inputPrice: "999",
      outputPrice: "999",
    });
    assert.equal(result.status, 303);
    const afterRow = await service.findModel(before.id);
    assert.equal(afterRow.kind, "image");
    assert.equal(afterRow.display_price_unit, "per_image");
    assert.equal(afterRow.supports_image, true);
    const expectedOutput = Number(((0.5 * 0.139) / 272).toFixed(12));
    assert.equal(Number(afterRow.output_cost_per_token), expectedOutput, "image pricing uses per-image formula, not the text fields");

    const editPage = await get(`/admin/models/${encodeURIComponent(before.id)}/edit`, admin);
    assert.ok(editPage.body.includes("data-text-pricing hidden"));
  });

  test("rendering helpers: edit page falls back to custom vendor for non-preset addresses; add page has no key value", () => {
    const row = {
      id: "pm_test",
      model_name: "custom-model",
      kind: "text",
      upstream_model: "org/custom-model",
      api_base: "https://llm.internal-partner.example.com/v1",
      api_key_file: "custom-model.key",
      input_cost_per_token: 0.000000278,
      output_cost_per_token: 0.000000556,
      display_price_cny: 2,
      display_price_unit: "per_million_tokens",
      context_window: 32000,
      max_tokens: 4096,
      supports_image: false,
      litellm_model_id: "m1",
      enabled: true,
      created_by: "u1",
      created_at: new Date("2026-12-18T02:00:00Z"),
    };
    const html = renderAdminModelEditPage({ model: row, usdPerCny: 0.139, liveInstances: 0 });
    assert.match(html, /value="custom" data-base="" selected/);
    assert.ok(html.includes("https://llm.internal-partner.example.com/v1"));
    assert.ok(html.includes("当前在线 0 个工作台"));
    const add = renderAdminModelsPage({ models: [], builtinText: ["builtin-text"], builtinImage: [], liveInstances: null });
    assert.match(add, /value="custom" data-base="" selected/);
    assert.match(add, /name="apiKey" type="password" required/);
    assert.ok(!add.includes(OLD_KEY));
  });

  test("probe endpoint is rate limited per admin (20 per minute)", async () => {
    let last = null;
    for (let i = 0; i < 20; i += 1) {
      last = await postForm("/admin/models/probe", rateAdmin, { apiBase: "http://127.0.0.1:9/v1", apiKey: OLD_KEY });
      assert.equal(last.status, 200, `request ${i + 1} should be allowed`);
    }
    const limited = await postForm("/admin/models/probe", rateAdmin, { apiBase: "http://127.0.0.1:9/v1", apiKey: OLD_KEY });
    assert.equal(limited.status, 429);
    assert.equal(limited.json.ok, false);
    assert.match(limited.json.message, /太频繁/);
    // 另一个管理员不受影响
    const other = await postForm("/admin/models/probe", admin, { apiBase: "http://127.0.0.1:9/v1", apiKey: OLD_KEY });
    assert.equal(other.status, 200);
  });
});
