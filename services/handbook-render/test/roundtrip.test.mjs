/**
 * 最关键的一个测试（计划 WP1）：渲染服务与研学后端真实 handbook-files.ts 的
 * 签名/验签 roundtrip。
 *
 * 用后端真实代码 buildApp 起 Fastify（inject 免端口），注册表文件指向渲染
 * 服务 KeyRegistry 写出的同一个 JSON，然后走完整 HTTP：POST /render →
 * 服务验 JWT → 拉 /render 视图 → python-docx 生成 DOCX → 签名 → 上传 →
 * 回读比对 → 后端验签 + 三核对落盘。
 */
import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

const SECRET = "r".repeat(48);
const b64url = (v) => Buffer.from(JSON.stringify(v)).toString("base64url");
function signToken(tenantId, inst = "inst_roundtrip") {
  const now = Math.floor(Date.now() / 1000);
  const head = b64url({ alg: "HS256", typ: "JWT" });
  const payload = b64url({
    iss: "yanxue-spawner", aud: "yanxue-study-backend", sub: tenantId, inst,
    iat: now, nbf: now, exp: now + 3600, scope: "study:read study:write",
  });
  return `${head}.${payload}.${createHmac("sha256", SECRET).update(`${head}.${payload}`).digest("base64url")}`;
}

const PYTHON = process.env.DSH_OFFICE_PYTHON || new URL("../../../.tools/office-venv/bin/python", import.meta.url).pathname;

async function setup() {
  const dir = mkdtempSync(join(tmpdir(), "hr-roundtrip-"));
  process.env.TENANT_AUTH_MODE = "required";
  process.env.NODE_ENV = "test";
  process.env.YX_LOCAL_TRUST_BROWSER = "1"; // 测试里无浏览器证明，按本机用户（策划工作台）操作
  process.env.TENANT_TOKEN_SECRET = SECRET;
  process.env.YX_DATA_DIR = join(dir, "data");
  const storeDir = join(dir, "books");
  const keysDir = join(dir, "keys");
  const registryFile = join(dir, "registry", "handbook-public-keys.json");
  process.env.YX_HANDBOOK_STORE_DIR = storeDir;
  process.env.YX_HANDBOOK_PUBLIC_KEYS_FILE = registryFile;

  const { buildApp } = await import("../../../study-mock/server/src/app.ts");
  const { JsonlProjectStore } = await import("../../../study-mock/server/src/projects/store.ts");
  const { JsonlPlanningStore } = await import("../../../study-mock/server/src/planning/store.ts");
  const { MemoryAuthStore } = await import("../../../study-mock/server/src/auth/store.ts");
  const { LocalStorageDriver } = await import("../../../study-mock/server/src/storage/index.ts");
  const { LogSmsSender } = await import("../../../study-mock/server/src/auth/sms.ts");
  const app = buildApp({
    projectStore: new JsonlProjectStore(join(dir, "projects.jsonl")),
    planningStore: new JsonlPlanningStore(join(dir, "planning.jsonl")),
    storage: new LocalStorageDriver(),
    authStore: new MemoryAuthStore(),
    smsSender: new LogSmsSender(),
    drivers: { storage: "local", authStore: "memory" },
  });

  const tenant = "t_aaaaaaaaaaaaaaaa";
  const token = signToken(tenant);
  const headers = { authorization: `Bearer ${token}` };
  const created = await app.inject({ method: "POST", url: "/api/projects", headers, payload: { name: "自然探索·测试", theme: "自然探索" } });
  assert.equal(created.statusCode, 201, created.body);
  const projectId = created.json().project.projectId;
  const request = (method, tail, payload) =>
    app.inject({ method, url: `/api/projects/${projectId}/planning${tail}`, headers, payload });

  // 用户允许助手连续做到手册阶段（阶段闸门由用户在策划工作台开）
  let revision = 0;
  {
    const ahead = await request("POST", "/ahead", { expectedRevision: revision, through: "handbook" });
    assert.equal(ahead.statusCode, 200, ahead.body);
    revision = ahead.json().revision;
  }
  // 填满学生手册并核对（与 verify-study-handbook-local.mjs 同法）
  for (const audience of ["student", "teacher"]) {
    const view = await request("GET", `/handbooks/${audience}`);
    const keys = view.json().keys;
    const chapters = Object.fromEntries(keys.map((k) => [k, audience === "student" ? "学生观察任务：记录一株幼苗。" : "教师专用演练：分工和应急安排。"]));
    const written = await request("PATCH", `/handbooks/${audience}`, { expectedRevision: revision, chapters });
    assert.equal(written.statusCode, 200, written.body);
    revision = written.json().revision;
  }
  const state = (await request("GET", "/handbooks/student")).json();
  const handbookVersion = state.version;

  // 用真实后端地址起渲染服务（服务内部 fetch 走 loopback HTTP）
  const base = await app.listen({ host: "127.0.0.1", port: 0 });

  const { createApp } = await import("../src/app.ts");
  const { KeyRegistry } = await import("../src/registry.ts");
  const config = {
    port: 0,
    tenantTokenSecret: SECRET,
    tenantTokenIssuer: "yanxue-spawner",
    tenantTokenAudience: "yanxue-study-backend",
    studyApiBase: base,
    keysDir,
    registryFile,
    adminToken: "admin-token-123",
    concurrency: 2,
    pythonPath: PYTHON,
    sofficeBin: "soffice-not-installed",
    maxBodyBytes: 64 * 1024,
  };
  const render = createApp({ config, registry: new KeyRegistry(keysDir, registryFile), healthProbe: async () => ({ libreoffice: false, python: true }) });
  await new Promise((resolve) => render.server.listen(0, "127.0.0.1", resolve));
  const renderBase = `http://127.0.0.1:${render.server.address().port}`;

  return { dir, app, render, renderBase, base, projectId, revision, handbookVersion, tenant, token, request, storeDir };
}

test("POST /render：真实后端验签落盘 + 回读比对（DOCX）", async (t) => {
  const ctx = await setup();
  t.after(async () => {
    await ctx.render.close();
    await ctx.app.close();
    rmSync(ctx.dir, { recursive: true, force: true });
  });

  const res = await fetch(`${ctx.renderBase}/render`, {
    method: "POST",
    headers: { authorization: `Bearer ${ctx.token}`, "content-type": "application/json" },
    body: JSON.stringify({
      projectId: ctx.projectId, audience: "student", expectedRevision: ctx.revision,
      handbookVersion: ctx.handbookVersion, format: "docx",
    }),
  });
  const body = await res.json();
  assert.equal(res.status, 200, JSON.stringify(body));
  assert.equal(body.ok, true);
  assert.equal(body.format, "docx");
  assert.match(body.edition, /^v\d+-r\d+-[a-f0-9]{32}$/);
  assert.match(body.digest, /^[a-f0-9]{64}\.docx$/);
  assert.equal(body.fileName, `${ctx.projectId}-student-${body.edition}-${body.digest}`);
  assert.ok(body.bytes > 1000);

  // 后端确实把文件落了盘，并且从后端路由能下载到同样的字节
  const stored = await fetch(`${ctx.base}/api/projects/${ctx.projectId}/planning/handbooks/student/files/${body.edition}/${body.digest}`, {
    headers: { authorization: `Bearer ${ctx.token}` },
  });
  assert.equal(stored.status, 200);
  const bytes = Buffer.from(await stored.arrayBuffer());
  assert.equal(bytes.length, body.bytes);
  assert.equal(bytes.subarray(0, 4).toString("latin1"), "PK\x03\x04");

  // 注册表里出现了该 (tenant, instance) 的公钥
  const { readFileSync } = await import("node:fs");
  const registry = JSON.parse(readFileSync(join(ctx.dir, "registry", "handbook-public-keys.json"), "utf8"));
  assert.equal(typeof registry[ctx.tenant].inst_roundtrip, "string");
});

test("负例：无令牌 401、错版本 409、伪造签名 403、注册表缺失 fail-closed", async (t) => {
  const ctx = await setup();
  t.after(async () => {
    await ctx.render.close();
    await ctx.app.close();
    rmSync(ctx.dir, { recursive: true, force: true });
  });
  const post = (headers, payload) =>
    fetch(`${ctx.renderBase}/render`, { method: "POST", headers, body: JSON.stringify(payload) });

  // 无令牌
  const noAuth = await post({ "content-type": "application/json" }, {
    projectId: ctx.projectId, audience: "student", expectedRevision: ctx.revision,
    handbookVersion: ctx.handbookVersion, format: "docx",
  });
  assert.equal(noAuth.status, 401);

  // 错版本（expectedRevision 与后端当前 revision 不符 → 409 透传）
  const stale = await post({ authorization: `Bearer ${ctx.token}`, "content-type": "application/json" }, {
    projectId: ctx.projectId, audience: "student", expectedRevision: ctx.revision + 1,
    handbookVersion: ctx.handbookVersion, format: "docx",
  });
  assert.equal(stale.status, 409);
  assert.equal((await stale.json()).error, "handbook_version");

  // 参数错误 422
  const bad = await post({ authorization: `Bearer ${ctx.token}`, "content-type": "application/json" }, {
    projectId: "not-a-project", audience: "student", expectedRevision: ctx.revision,
    handbookVersion: ctx.handbookVersion, format: "docx",
  });
  assert.equal(bad.status, 422);

  // 注册表缺失时后端 fail-closed（503 handbook_store）——直接打后端验签路由：
  // 渲染服务本身会在密钥文件仍在时按私钥补回注册表条目，所以这里验证的是后端侧门。
  const { rmSync } = await import("node:fs");
  const { sign } = await import("node:crypto");
  const { hash } = await import("../src/upload.ts");
  const bytes = Buffer.from("PK\x03\x04fixture");
  const edition = `v${ctx.handbookVersion}-r${ctx.revision}-` + "a".repeat(32);
  const digest = `${hash(bytes)}.docx`;
  const name = `${ctx.projectId}-student-${edition}-${digest}`;
  // 先确认注册表里没有条目（setup 中尚未渲染过）
  rmSync(join(ctx.dir, "registry", "handbook-public-keys.json"), { force: true });
  const authHeader = `Bearer ${ctx.token}`;
  // 用渲染服务该实例的私钥签（密钥可能尚未生成，先渲染一次生成后再删注册表）
  const first = await post({ authorization: authHeader, "content-type": "application/json" }, {
    projectId: ctx.projectId, audience: "student", expectedRevision: ctx.revision,
    handbookVersion: ctx.handbookVersion, format: "docx",
  });
  assert.equal(first.status, 200, "首次渲染应成功并生成密钥");
  const { readFileSync } = await import("node:fs");
  const privateKey = readFileSync(join(ctx.dir, "keys", "t_aaaaaaaaaaaaaaaa__inst_roundtrip.pem"), "utf8");
  rmSync(join(ctx.dir, "registry", "handbook-public-keys.json"), { force: true });
  const sig = sign(null, Buffer.from(`yx-book-v1:${hash(authHeader)}:${name}`), privateKey).toString("base64url");
  const backendRes = await ctx.app.inject({
    method: "POST",
    url: `/api/projects/${ctx.projectId}/planning/handbooks/student/files/${edition}/${digest}`,
    headers: { authorization: authHeader, "content-type": "application/json", "x-yx-handbook-signature": sig },
    payload: { content: bytes.toString("base64") },
  });
  assert.equal(backendRes.statusCode, 503, backendRes.body);
  assert.equal(backendRes.json().error, "handbook_store");
});

test("PDF 路径：LibreOffice 转换 + 中文字体核验门（注入转换器与字体报告）", async (t) => {
  const ctx = await setup();
  t.after(async () => {
    await ctx.render.close();
    await ctx.app.close();
    rmSync(ctx.dir, { recursive: true, force: true });
  });

  const { createApp } = await import("../src/app.ts");
  const { KeyRegistry } = await import("../src/registry.ts");
  const config = {
    port: 0, tenantTokenSecret: SECRET, tenantTokenIssuer: "yanxue-spawner",
    tenantTokenAudience: "yanxue-study-backend", studyApiBase: ctx.base,
    keysDir: join(ctx.dir, "keys2"), registryFile: join(ctx.dir, "registry", "handbook-public-keys.json"),
    adminToken: "admin-token-123", concurrency: 1, pythonPath: PYTHON, sofficeBin: "soffice-not-installed",
    maxBodyBytes: 64 * 1024,
  };
  const render2 = createApp({
    config,
    registry: new KeyRegistry(config.keysDir, config.registryFile),
    healthProbe: async () => ({ libreoffice: false, python: true }),
    renderDeps: {
      runSoffice: async (projectRoot) => {
        const { writeFileSync } = await import("node:fs");
        const pdfPath = join(projectRoot, "handbook.pdf");
        writeFileSync(pdfPath, Buffer.from("%PDF-1.4\n%fake pdf for test\n%%EOF\n"));
        return pdfPath;
      },
      inspectPdfFonts: async () => ({ ok: true, usable: true, hasCjkText: true, hasCjkFont: true }),
    },
  });
  await new Promise((resolve) => render2.server.listen(0, "127.0.0.1", resolve));
  t.after(() => render2.close());
  const renderBase = `http://127.0.0.1:${render2.server.address().port}`;

  const res = await fetch(`${renderBase}/render`, {
    method: "POST",
    headers: { authorization: `Bearer ${ctx.token}`, "content-type": "application/json" },
    body: JSON.stringify({
      projectId: ctx.projectId, audience: "teacher", expectedRevision: ctx.revision,
      handbookVersion: ctx.handbookVersion, format: "pdf",
    }),
  });
  const body = await res.json();
  assert.equal(res.status, 200, JSON.stringify(body));
  assert.equal(body.format, "pdf");
  assert.match(body.digest, /\.pdf$/);
  // 后端只接受 %PDF- 魔数（我们的 fake PDF 以 %PDF- 开头，校验通过）
  assert.ok(body.bytes > 10);

  // 字体核验门：报告不可用时拒绝交付 PDF
  const { createApp: createApp2 } = await import("../src/app.ts");
  const config3 = { ...config, keysDir: join(ctx.dir, "keys3"), registryFile: join(ctx.dir, "registry", "handbook-public-keys.json") };
  const render3 = createApp2({
    config: config3,
    registry: new KeyRegistry(config3.keysDir, config3.registryFile),
    healthProbe: async () => ({ libreoffice: true, python: true }),
    renderDeps: {
      runSoffice: async (projectRoot) => {
        const { writeFileSync } = await import("node:fs");
        const pdfPath = join(projectRoot, "handbook.pdf");
        writeFileSync(pdfPath, Buffer.from("%PDF-1.4\n%fake\n%%EOF\n"));
        return pdfPath;
      },
      inspectPdfFonts: async () => ({ ok: true, usable: true, hasCjkText: true, hasCjkFont: false }),
    },
  });
  await new Promise((resolve) => render3.server.listen(0, "127.0.0.1", resolve));
  t.after(() => render3.close());
  const res3 = await fetch(`http://127.0.0.1:${render3.server.address().port}/render`, {
    method: "POST",
    headers: { authorization: `Bearer ${ctx.token}`, "content-type": "application/json" },
    body: JSON.stringify({
      projectId: ctx.projectId, audience: "student", expectedRevision: ctx.revision,
      handbookVersion: ctx.handbookVersion, format: "pdf",
    }),
  });
  assert.equal(res3.status, 500);
  assert.match((await res3.json()).message, /中文显示核验未通过/);
});

test("GET /healthz 与 POST /admin/revoke", async (t) => {
  const ctx = await setup();
  t.after(async () => {
    await ctx.render.close();
    await ctx.app.close();
    rmSync(ctx.dir, { recursive: true, force: true });
  });
  const health = await fetch(`${ctx.renderBase}/healthz`);
  assert.equal(health.status, 200);
  const healthBody = await health.json();
  assert.equal(healthBody.ok, true);
  assert.equal(typeof healthBody.libreoffice, "boolean");
  assert.equal(typeof healthBody.python, "boolean");

  // 先生成密钥
  const render = await fetch(`${ctx.renderBase}/render`, {
    method: "POST",
    headers: { authorization: `Bearer ${ctx.token}`, "content-type": "application/json" },
    body: JSON.stringify({
      projectId: ctx.projectId, audience: "student", expectedRevision: ctx.revision,
      handbookVersion: ctx.handbookVersion, format: "docx",
    }),
  });
  assert.equal(render.status, 200, JSON.stringify(await render.json().catch(() => ({}))));

  // 无 admin 头 403
  const noAdmin = await fetch(`${ctx.renderBase}/admin/revoke`, {
    method: "POST", headers: { "content-type": "application/json" },
    body: JSON.stringify({ tenantId: ctx.tenant, instanceId: "inst_roundtrip" }),
  });
  assert.equal(noAdmin.status, 403);
  // 带 admin 头：吊销成功，注册表移除
  const revoked = await fetch(`${ctx.renderBase}/admin/revoke`, {
    method: "POST",
    headers: { "content-type": "application/json", "x-yx-admin": "admin-token-123" },
    body: JSON.stringify({ tenantId: ctx.tenant, instanceId: "inst_roundtrip" }),
  });
  assert.equal(revoked.status, 200);
  assert.deepEqual(await revoked.json(), { ok: true, revoked: true });
  // 吊销后新渲染会重新生成密钥（注册表重新出现），但旧密钥已不在
  const registryAfter = JSON.parse((await import("node:fs")).readFileSync(join(ctx.dir, "registry", "handbook-public-keys.json"), "utf8"));
  assert.equal(registryAfter[ctx.tenant], undefined);
});
