import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";

const root = mkdtempSync(join(tmpdir(), "planning-evals-"));
process.on("exit", () => rmSync(root, { recursive: true, force: true }));
Object.assign(process.env, {
  YX_DATA_DIR: root,
  TENANT_AUTH_MODE: "off",
  AUTH_REQUIRED: "false",
  NODE_ENV: "test",
  YX_LOCAL_TRUST_BROWSER: "0",
  YX_STUDENT_A5_PAID_PILOT_ON: "0",
  YX_STUDENT_A5_DRAFT_TENANT: "",
  YX_BROWSER_PROOF_KEY: randomBytes(32).toString("hex"),
});
for (const k of [
  "YX_TENANT_TOKEN",
  "YX_TENANT_TOKEN_FILE",
  "YX_TENANT_ID",
  "YX_TENANT_REQUIRED",
])
  delete process.env[k];
const { buildApp } = await import("../../study-mock/server/src/app.ts");
const { JsonlProjectStore } = await import(
  "../../study-mock/server/src/projects/store.ts"
);
const { JsonlPlanningStore } = await import(
  "../../study-mock/server/src/planning/store.ts"
);
const { LocalStorageDriver } = await import(
  "../../study-mock/server/src/storage/index.ts"
);
const { MemoryAuthStore } = await import(
  "../../study-mock/server/src/auth/store.ts"
);
const { LogSmsSender } = await import(
  "../../study-mock/server/src/auth/sms.ts"
);
const { apply } = await import(
  "../../plugins/study-planning/src/host/index.ts"
);

export async function fixture(initial) {
  const dir = mkdtempSync(join(root, "case-"));
  const store = new JsonlPlanningStore(join(dir, "planning.jsonl"));
  const app = buildApp({
    projectStore: new JsonlProjectStore(join(dir, "projects.jsonl")),
    planningStore: store,
    storage: new LocalStorageDriver(),
    authStore: new MemoryAuthStore(),
    smsSender: new LogSmsSender(),
    drivers: { storage: "local", authStore: "memory" },
  });
  const created = await app.inject({
    method: "POST",
    url: "/api/projects",
    payload: { name: "合成测试项目" },
  });
  assert.equal(created.statusCode, 201, created.body);
  const projectId = created.json().project.projectId;
  const base = "/api/projects/" + projectId + "/planning";
  const { confirmed, ...seed } = initial;
  if (Object.keys(seed).length) {
    process.env.YX_LOCAL_TRUST_BROWSER = confirmed ? "1" : "0";
    try {
      const saved = await app.inject({
        method: "PATCH",
        url: base,
        payload: { expectedRevision: 0, ...seed },
      });
      assert.equal(saved.statusCode, 200, saved.body);
    } finally {
      process.env.YX_LOCAL_TRUST_BROWSER = "0";
    }
  }
  const tools = new Map();
  let hook;
  apply(
    {
      tools: { register: (tool) => tools.set(tool.name, tool) },
      skills: { register() {} },
      effect: (f) => f(),
      on: (_, fn) => {
        hook = fn;
      },
    },
    {
      studyApiBase: "http://fixture.invalid",
      fetchImpl: async (url, init) => {
        assert.equal(url.origin, "http://fixture.invalid");
        assert.ok(url.pathname === base || url.pathname.startsWith(base + "/"));
        const res = await app.inject({
          method: init.method,
          url: url.pathname,
          headers: init.headers,
          payload: init.body,
        });
        return new Response(res.body, { status: res.statusCode });
      },
    },
  );
  const trace = [];
  async function invoke(name, args) {
    assert.equal(args.projectId, projectId);
    assert.ok(tools.has(name));
    const exec = { name, arguments: args, callId: String(trace.length) };
    const entry = { name, args };
    trace.push(entry);
    const decision = await hook(exec, async () => ({ kind: "allow" }));
    try {
      if (decision.kind !== "allow") throw Error(decision.reason);
      return (await tools.get(name).execute(args, exec)).text;
    } catch (err) {
      entry.error = err.message;
      return err.message;
    }
  }
  return {
    app,
    projectId,
    tools,
    invoke,
    trace,
    doc: () => store.get(projectId),
  };
}
