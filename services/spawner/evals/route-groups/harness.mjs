/**
 * 路由组管理台 eval 的隔离运行环境。
 *
 * 组成：
 *   - 独立 PostgreSQL 数据库（优先自动创建 yx_eval_routes，避免污染测试库与演示库）；
 *   - 真实的 Spawner HTTP 服务（createApp），管理员/普通用户都通过真实 HTTP 表单操作；
 *   - 真实 HTTP 的假 LiteLLM 管理接口（/model/new、/model/delete、/model/info、/key/list、/key/update、/config/update），
 *     Spawner 通过真实 GatewayAdminClient 访问它，因此网关载荷、密钥白名单、路由组同步都是端到端验证；
 *   - 注入的体检探针（probeModel）：记录调用参数，可按用例返回成功/失败，不访问任何真实服务商、不产生费用。
 */
import { createServer } from "node:http";
import { createServer as createNetServer } from "node:net";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { isDeepStrictEqual } from "node:util";
import pg from "pg";

const { loadConfig } = await import("../../src/config.ts");
const { createPool } = await import("../../src/db.ts");
const { runMigrations } = await import("../../src/migrate.ts");
const { createApp } = await import("../../src/http/app.ts");
const { AuthService } = await import("../../src/auth/service.ts");
const { PlatformService } = await import("../../src/platform/service.ts");
const { GatewayAdminClient } = await import("../../src/gateway/client.ts");
const { createInvite } = await import("../../src/auth/invites.ts");
const { buildLitellmRoutingGroups } = await import("../../src/platform/routing.ts");

export const BUILTIN_TEXT = ["builtin-text-a", "builtin-text-b", "MiniMax-M3"];
export const BUILTIN_IMAGE = ["builtin-image"];
export const GATEWAY_MASTER_KEY = "eval-gateway-master-key-123456";
const SESSION_SECRET = "e".repeat(48);
const TENANT_SECRET = "t".repeat(48);
export const EVAL_DB_NAME = "yx_eval_routes";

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

function withDbName(urlString, dbName) {
  const url = new URL(urlString);
  url.pathname = `/${dbName}`;
  return url.toString();
}

function dockerBaseDatabaseUrl() {
  try {
    const rawEnv = execFileSync("docker", ["inspect", "yx-test-pg", "--format", "{{range .Config.Env}}{{println .}}{{end}}"], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    });
    const map = {};
    for (const line of rawEnv.split("\n")) {
      const i = line.indexOf("=");
      if (i > 0) map[line.slice(0, i)] = line.slice(i + 1);
    }
    const portRaw = execFileSync("docker", ["port", "yx-test-pg", "5432/tcp"], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim();
    const portLine = portRaw.split("\n").find((line) => line.startsWith("127.0.0.1:")) ?? portRaw.split("\n")[0];
    if (!map.POSTGRES_USER || !map.POSTGRES_PASSWORD || !portLine) return null;
    const [host, port] = [portLine.slice(0, portLine.lastIndexOf(":")), portLine.slice(portLine.lastIndexOf(":") + 1)];
    const url = new URL("postgres://localhost");
    url.username = map.POSTGRES_USER;
    url.password = map.POSTGRES_PASSWORD;
    url.hostname = host.replace(/^\[|\]$/g, "") || "127.0.0.1";
    url.port = port;
    url.pathname = `/${map.POSTGRES_DB || "yx_test"}`;
    return url.toString();
  } catch {
    return null;
  }
}

/**
 * 解析评测数据库：优先 YX_EVAL_DATABASE_URL（原样使用）；否则尝试在测试 PG 上建独立库 yx_eval_routes；
 * 建库失败则退回 YX_TEST_DATABASE_URL / docker yx-test-pg（会在报告里注明）。
 */
export async function resolveEvalDatabase() {
  if (process.env.YX_EVAL_DATABASE_URL) {
    return { url: process.env.YX_EVAL_DATABASE_URL, source: "YX_EVAL_DATABASE_URL", dedicated: true, note: "使用 YX_EVAL_DATABASE_URL（评测会清空其中的平台配置表）" };
  }
  let baseUrl = process.env.YX_TEST_DATABASE_URL || null;
  let source = process.env.YX_TEST_DATABASE_URL ? "YX_TEST_DATABASE_URL" : null;
  if (!baseUrl) {
    baseUrl = dockerBaseDatabaseUrl();
    source = baseUrl ? "docker:yx-test-pg" : null;
  }
  if (!baseUrl) {
    throw new Error("找不到评测数据库：请设置 YX_EVAL_DATABASE_URL（或 YX_TEST_DATABASE_URL）指向一个可清空的 PostgreSQL 测试库。");
  }
  const dedicatedUrl = withDbName(baseUrl, EVAL_DB_NAME);
  const maintenance = new pg.Pool({ connectionString: withDbName(baseUrl, "postgres"), connectionTimeoutMillis: 4000, max: 1 });
  try {
    const exists = await maintenance.query("SELECT 1 FROM pg_database WHERE datname = $1", [EVAL_DB_NAME]);
    if (exists.rowCount === 0) await maintenance.query(`CREATE DATABASE ${EVAL_DB_NAME}`);
    await maintenance.end();
    return { url: dedicatedUrl, source, dedicated: true, note: `在 ${source} 所在实例上使用独立评测库 ${EVAL_DB_NAME}` };
  } catch (error) {
    await maintenance.end().catch(() => undefined);
    return {
      url: baseUrl,
      source,
      dedicated: false,
      note: `无法创建独立评测库（${String(error?.message ?? error).slice(0, 120)}），退回使用 ${source}；会清空其中的平台配置表`,
    };
  }
}

async function readJson(req) {
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > 2_000_000) throw new Error("request too large");
    chunks.push(chunk);
  }
  const raw = Buffer.concat(chunks).toString("utf8");
  if (!raw) return {};
  return JSON.parse(raw);
}

function sendJson(res, status, body) {
  res.writeHead(status, { "content-type": "application/json" });
  res.end(JSON.stringify(body));
}

/** 真实 HTTP 的假 LiteLLM 管理接口。所有请求体都只留在内存用于断言，不写盘、不进报告。 */
async function startFakeGateway(masterKey = GATEWAY_MASTER_KEY) {
  const state = {
    seq: 0,
    models: new Map(),
    keys: [],
    routing_groups: [],
    failRouting: false,
    requests: [],
  };
  const server = createServer(async (req, res) => {
    const url = new URL(req.url || "/", "http://127.0.0.1");
    if (url.pathname === "/health") return sendJson(res, 200, { ok: true });
    if ((req.headers.authorization || "") !== `Bearer ${masterKey}`) {
      return sendJson(res, 401, { error: { message: "unauthorized" } });
    }
    try {
      if (req.method === "POST" && url.pathname === "/model/new") {
        const body = await readJson(req);
        state.seq += 1;
        const id = `eval-gw-model-${state.seq}`;
        state.models.set(id, {
          model_id: id,
          model_name: body.model_name,
          litellm_params: structuredClone(body.litellm_params ?? {}),
          model_info: { ...(body.model_info ?? {}), id },
        });
        state.requests.push({ path: url.pathname, body: structuredClone(body) });
        return sendJson(res, 200, { model_id: id, model_info: { id } });
      }
      if (req.method === "POST" && url.pathname === "/model/delete") {
        const body = await readJson(req);
        const id = String(body.id ?? "");
        if (!state.models.has(id)) return sendJson(res, 404, { error: { message: "model not found" } });
        state.models.delete(id);
        state.requests.push({ path: url.pathname, body: structuredClone(body) });
        return sendJson(res, 200, { ok: true });
      }
      if (url.pathname === "/model/info") {
        const data = [...state.models.values()].map((model) => ({
          model_name: model.model_name,
          litellm_params: model.litellm_params,
          model_info: {
            ...model.model_info,
            input_cost_per_token: model.litellm_params.input_cost_per_token,
            output_cost_per_token: model.litellm_params.output_cost_per_token,
          },
        }));
        return sendJson(res, 200, { data });
      }
      if (url.pathname === "/key/list") {
        const keys = state.keys.map((key) => ({ token: key.token, models: [...key.models] }));
        return sendJson(res, 200, { keys, total_pages: 1 });
      }
      if (req.method === "POST" && url.pathname === "/key/update") {
        const body = await readJson(req);
        const key = state.keys.find((item) => item.token === body.key);
        if (!key) return sendJson(res, 404, { error: { message: "key not found" } });
        if (Array.isArray(body.models)) key.models = [...body.models];
        state.requests.push({ path: url.pathname, body: structuredClone(body) });
        return sendJson(res, 200, { ok: true });
      }
      if (req.method === "POST" && url.pathname === "/config/update") {
        const body = await readJson(req);
        if (state.failRouting) {
          return sendJson(res, 500, { error: { message: "eval: routing group update rejected" } });
        }
        const groups = body?.router_settings?.routing_groups;
        if (groups !== undefined) {
          if (!Array.isArray(groups)) return sendJson(res, 400, { error: { message: "routing_groups must be an array" } });
          for (const group of groups) {
            if (!group || typeof group.group_name !== "string" || !Array.isArray(group.models) || group.models.length === 0) {
              return sendJson(res, 400, { error: { message: "routing_groups: priority groups require nonempty models" } });
            }
            if (group.routing_strategy !== "priority") {
              return sendJson(res, 400, { error: { message: "routing_groups: only priority strategy is supported" } });
            }
            const names = new Set(group.models);
            const priorities = group.model_priorities ?? {};
            if (Object.keys(priorities).length !== names.size || ![...names].every((name) => Number.isInteger(priorities[name]) && priorities[name] >= 1)) {
              return sendJson(res, 400, { error: { message: "routing_groups: model_priorities keys must match models and be integers >= 1" } });
            }
          }
          state.routing_groups = structuredClone(groups);
        }
        state.requests.push({ path: url.pathname, body: structuredClone(body) });
        return sendJson(res, 200, { message: "Config updated successfully" });
      }
      return sendJson(res, 404, { error: { message: `not found: ${req.method} ${url.pathname}` } });
    } catch (error) {
      return sendJson(res, 400, { error: { message: String(error?.message ?? error) } });
    }
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const port = server.address().port;
  return {
    url: `http://127.0.0.1:${port}`,
    state,
    reset({ keyModels = [...BUILTIN_TEXT, ...BUILTIN_IMAGE] } = {}) {
      state.seq = 0;
      state.models.clear();
      state.keys = [{ token: "vk_eval_tenant", models: [...keyModels] }];
      state.routing_groups = [];
      state.failRouting = false;
      state.requests = [];
    },
    close: () => new Promise((resolve) => server.close(resolve)),
  };
}

const DEFAULT_PROBE = async (input) => ({
  ok: true,
  message: input.kind === "text" ? "连通正常。" : "模型列表可用。",
  durationMs: input.kind === "text" ? 34 : 18,
  calledModel: input.kind === "text",
});

export async function createEvalContext({ log = () => undefined } = {}) {
  const db = await resolveEvalDatabase();
  log(`[eval] 数据库：${db.note}`);
  const port = await freePort();
  const config = loadConfig({
    YX_DATABASE_URL: db.url,
    YX_PUBLIC_BASE_URL: `http://127.0.0.1:${port}`,
    YX_SESSION_SECRET: SESSION_SECRET,
    YX_TENANT_TOKEN_SECRET: TENANT_SECRET,
    YX_COOKIE_SECURE: "false",
    YX_GATEWAY_MODE: "mock",
  });
  const pool = createPool(config);
  await runMigrations(pool);

  const dir = mkdtempSync(join(tmpdir(), "yx-route-eval-"));
  const gateway = await startFakeGateway();
  gateway.reset();
  const gatewayConfig = {
    baseUrl: gateway.url,
    masterKey: GATEWAY_MASTER_KEY,
    usdPerCny: 0.139,
    rpmLimit: 60,
    tpmLimit: 100_000,
    maxConcurrent: 4,
    textModels: [...BUILTIN_TEXT],
    imageModels: [...BUILTIN_IMAGE],
    aliasPrefix: "eval-",
    timeoutMs: 5000,
  };
  const gatewayClient = new GatewayAdminClient(gatewayConfig);

  let probeHandler = DEFAULT_PROBE;
  const probeCalls = [];
  const service = new PlatformService({
    pool,
    gateway: gatewayClient,
    dir,
    internalBaseUrl: "http://spawner.eval",
    builtinTextModels: [...BUILTIN_TEXT],
    builtinImageModels: [...BUILTIN_IMAGE],
    imageEditModel: "",
    usdPerCny: 0.139,
    logger: () => undefined,
    refreshInstances: async () => ({ total: 0, refreshed: 0, failed: 0, deferred: 0 }),
    probeModel: async (input) => {
      probeCalls.push({ apiBase: input.apiBase, apiKey: input.apiKey, model: input.model, kind: input.kind });
      return probeHandler(input);
    },
  });
  await service.init();

  const app = createApp({ config, pool, auth: new AuthService(pool, config), platform: service, admin: null, logger: () => undefined });
  await new Promise((resolve) => app.server.listen(port, "127.0.0.1", resolve));
  const baseUrl = `http://127.0.0.1:${port}`;

  async function register(username) {
    const invite = await createInvite(pool, { note: `eval ${username}` });
    const response = await fetch(`${baseUrl}/api/auth/register`, {
      method: "POST",
      headers: { "content-type": "application/json", origin: baseUrl },
      body: JSON.stringify({ inviteCode: invite.code, username, displayName: username, password: crypto.randomUUID() }),
    });
    if (response.status !== 201) throw new Error(`注册评测用户失败：${response.status} ${await response.text()}`);
    const body = await response.json();
    return { cookie: (response.headers.get("set-cookie") ?? "").split(";")[0], userId: body.user.id, username };
  }
  const runSuffix = `${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
  const admin = await register(`route_eval_admin_${runSuffix}`);
  await pool.query("UPDATE users SET role = 'admin' WHERE id = $1", [admin.userId]);
  const user = await register(`route_eval_user_${runSuffix}`);

  const knownSecrets = new Set();
  const responses = [];
  let secretSeq = 0;

  function newSecret() {
    secretSeq += 1;
    const secret = `sk-eval-secret-${String(secretSeq).padStart(2, "0")}-${"z".repeat(24)}`;
    knownSecrets.add(secret);
    return secret;
  }

  async function resetCase() {
    await pool.query(
      "TRUNCATE platform_model_health, platform_route_members, platform_route_groups, platform_models RESTART IDENTITY CASCADE",
    );
    const keysDir = join(dir, "keys");
    rmSync(keysDir, { recursive: true, force: true });
    mkdirSync(keysDir, { recursive: true, mode: 0o700 });
    gateway.reset();
    knownSecrets.clear();
    responses.length = 0;
    probeCalls.length = 0;
    probeHandler = DEFAULT_PROBE;
    await service.materialize();
  }

  function cookieFor(as) {
    if (as === "admin") return admin.cookie;
    if (as === "user") return user.cookie;
    return null;
  }

  async function httpGet(path, { as = "admin" } = {}) {
    const cookie = cookieFor(as);
    const response = await fetch(`${baseUrl}${path}`, {
      headers: cookie ? { cookie } : {},
      redirect: "manual",
    });
    const body = await response.text();
    responses.push({ method: "GET", path, as, status: response.status, body });
    return { status: response.status, location: response.headers.get("location"), body };
  }

  async function postForm(path, pairs, { as = "admin" } = {}) {
    const form = new URLSearchParams();
    const list = Array.isArray(pairs) ? pairs : Object.entries(pairs ?? {});
    for (const [key, value] of list) form.append(key, String(value));
    const cookie = cookieFor(as);
    const response = await fetch(`${baseUrl}${path}`, {
      method: "POST",
      redirect: "manual",
      headers: {
        ...(cookie ? { cookie } : {}),
        origin: baseUrl,
        "content-type": "application/x-www-form-urlencoded",
      },
      body: form,
    });
    const body = await response.text();
    responses.push({ method: "POST", path, status: response.status, body });
    return { status: response.status, location: response.headers.get("location"), body };
  }

  async function seedTextModel(name, overrides = {}) {
    const apiKey = overrides.apiKey ?? newSecret();
    knownSecrets.add(apiKey);
    return service.addModel(
      {
        modelName: name,
        kind: "text",
        upstreamModel: overrides.upstreamModel ?? `${name}-upstream`,
        apiBase: overrides.apiBase ?? "https://api.deepseek.com/v1",
        apiKey,
        displayPriceCny: overrides.displayPriceCny ?? 2,
        inputPriceCny: overrides.inputPriceCny ?? 1,
        outputPriceCny: overrides.outputPriceCny ?? 3,
        contextWindow: overrides.contextWindow ?? 64000,
        maxTokens: overrides.maxTokens ?? 4096,
        supportsImage: false,
      },
      admin.userId,
    );
  }

  async function seedImageModel(name, overrides = {}) {
    const apiKey = overrides.apiKey ?? newSecret();
    knownSecrets.add(apiKey);
    return service.addModel(
      {
        modelName: name,
        kind: "image",
        upstreamModel: overrides.upstreamModel ?? `${name}-upstream`,
        apiBase: overrides.apiBase ?? "https://api.openai.com/v1",
        apiKey,
        displayPriceCny: overrides.displayPriceCny ?? 0.5,
        inputPriceCny: undefined,
        outputPriceCny: undefined,
        contextWindow: overrides.contextWindow ?? 8192,
        maxTokens: overrides.maxTokens ?? 4096,
        supportsImage: true,
      },
      admin.userId,
    );
  }

  function catalogRaw() {
    return readFileSync(service.catalogPath(), "utf8");
  }

  function catalog() {
    return JSON.parse(catalogRaw());
  }

  function gatewayModels() {
    return [...gateway.state.models.values()].map((model) => ({
      modelId: model.model_id,
      modelName: model.model_name,
      apiKey: model.litellm_params?.api_key,
      upstream: model.litellm_params?.model,
    }));
  }

  function gatewayRoutingGroups() {
    return structuredClone(gateway.state.routing_groups ?? []);
  }

  function gatewayKeyModels() {
    return [...(gateway.state.keys[0]?.models ?? [])];
  }

  function routingUpdateBodies() {
    return gateway.state.requests.filter((r) => r.path === "/config/update").map((r) => structuredClone(r.body));
  }

  function keyUpdateBodies() {
    return gateway.state.requests.filter((r) => r.path === "/key/update").map((r) => structuredClone(r.body));
  }

  function modelNewBodies() {
    return gateway.state.requests.filter((r) => r.path === "/model/new").map((r) => structuredClone(r.body));
  }

  function gatewayRequests() {
    return gateway.state.requests.map((r) => ({ path: r.path, body: structuredClone(r.body) }));
  }

  /** 密钥明文泄漏审计：只扫「不该有密钥」的通道（HTTP 响应、catalog、路由组/白名单载荷）。 */
  async function auditSecrets() {
    if (knownSecrets.size === 0) return null;
    const haystacks = [];
    for (const entry of responses) haystacks.push({ where: `HTTP ${entry.method} ${entry.path} 响应`, text: entry.body ?? "" });
    haystacks.push({ where: "catalog.json", text: catalogRaw() });
    for (const body of routingUpdateBodies()) haystacks.push({ where: "网关 /config/update 载荷", text: JSON.stringify(body) });
    for (const body of keyUpdateBodies()) haystacks.push({ where: "网关 /key/update 载荷", text: JSON.stringify(body) });
    const healthRows = await service.listModelHealth();
    for (const row of healthRows) haystacks.push({ where: `体检记录 ${row.model_name}`, text: row.message ?? "" });
    for (const { where, text } of haystacks) {
      for (const secret of knownSecrets) {
        if (text.includes(secret)) return `明文密钥泄漏到「${where}」`;
      }
    }
    return null;
  }

  /** 状态一致性审计：目录模型集合、网关 routing_groups、虚拟密钥白名单都要与数据库一致。 */
  async function auditConsistency() {
    const [rows, groups] = await Promise.all([service.listModels(true), service.listRouteGroups()]);
    const expectedIds = [
      ...BUILTIN_TEXT,
      ...BUILTIN_IMAGE,
      ...rows.filter((row) => row.enabled).map((row) => row.model_name),
      ...groups.map((group) => group.name),
    ].sort();
    const catalogIds = catalog().models.map((model) => model.id).sort();
    if (!isDeepStrictEqual(catalogIds, expectedIds)) {
      return `catalog.json 模型集合与数据库不一致：目录 [${catalogIds.join(", ")}] ≠ 期望 [${expectedIds.join(", ")}]`;
    }
    const expectedRouting = buildLitellmRoutingGroups(
      groups.map((group) => ({
        name: group.name,
        members: group.members.map((member) => ({ modelName: member.model_name, priority: Number(member.priority) })),
      })),
    );
    const actualRouting = gatewayRoutingGroups();
    if (!isDeepStrictEqual(actualRouting, expectedRouting)) {
      return `网关 routing_groups 与数据库路由组不一致：网关 ${JSON.stringify(actualRouting)} ≠ 期望 ${JSON.stringify(expectedRouting)}`;
    }
    const expectedKeys = [...expectedIds].sort();
    const actualKeys = [...gatewayKeyModels()].sort();
    if (!isDeepStrictEqual(actualKeys, expectedKeys)) {
      return `虚拟密钥白名单与目录不一致：白名单 [${actualKeys.join(", ")}] ≠ 期望 [${expectedKeys.join(", ")}]`;
    }
    return null;
  }

  async function preflight() {
    await pool.query("SELECT 1");
    const health = await fetch(`${gateway.url}/health`);
    if (!health.ok) throw new Error("假 LiteLLM 网关不可用");
    const page = await fetch(`${baseUrl}/admin/routes`, { headers: { cookie: admin.cookie } });
    if (page.status !== 200) throw new Error(`管理员会话不可用：/admin/routes 返回 ${page.status}`);
  }

  const ctx = {
    dbInfo: db,
    baseUrl,
    dir,
    pool,
    service,
    admin,
    user,
    secrets: knownSecrets,
    responses,
    probeCalls,
    get: httpGet,
    postForm,
    seedTextModel,
    seedImageModel,
    resetCase,
    catalog,
    catalogRaw,
    gatewayModels,
    gatewayRoutingGroups,
    gatewayKeyModels,
    routingUpdateBodies,
    keyUpdateBodies,
    modelNewBodies,
    gatewayRequests,
    setGatewayFailRouting(value) {
      gateway.state.failRouting = Boolean(value);
    },
    setProbe(fn) {
      probeHandler = fn;
    },
    newSecret,
    auditSecrets,
    auditConsistency,
    preflight,
    keyFileMode(id) {
      const rowsDir = join(dir, "keys");
      if (!existsSync(rowsDir)) return null;
      return { files: readdirSync(rowsDir).map((file) => ({ file, mode: statSync(join(rowsDir, file)).mode & 0o777 })) };
    },
    async close() {
      await app.close().catch(() => undefined);
      await gateway.close().catch(() => undefined);
      await pool.end().catch(() => undefined);
      rmSync(dir, { recursive: true, force: true });
    },
  };
  return ctx;
}
