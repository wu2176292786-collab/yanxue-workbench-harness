/**
 * 评测钩子（hooks）。
 *
 * 两类钩子走同一条事件总线：
 *   1. 内置钩子（builtin）：挂在 case:before / case:after / run:start 上——
 *      - case:before  reset-fixture：清空测试库平台表、清理密钥目录、重置假网关（保证用例独立）；
 *      - case:after   invariant:no-secret-leak：任何管理台响应、catalog.json、路由组网关载荷里出现明文密钥即失败；
 *      - case:after   invariant:state-consistency：老师目录 / 虚拟密钥白名单 / 网关 routing_groups 必须与数据库一致；
 *      - run:start    preflight：数据库、假网关、管理员会话可用性检查。
 *      内置钩子失败会由运行器记成一条 P0 失败检查（直接触发一票否决）。
 *   2. 外部命令钩子（command）：来自 hooks.json（或 --hooks 参数），
 *      事件发生时把 JSON 载荷写到命令 stdin，附带环境变量 YX_EVAL_EVENT / YX_EVAL_OUT / YX_EVAL_ITERATION。
 *      命令以 shell 执行，超时默认 10 秒；非零退出记入报告（--strict-hooks 时也触发门禁失败）。
 *
 * 事件：run:start, case:before, case:after, case:failed, iteration:start, iteration:end,
 *       loop:start, loop:iteration:end, loop:fix, loop:end
 */
import { spawnSync } from "node:child_process";
import { readFileSync, existsSync } from "node:fs";
import { isAbsolute, join } from "node:path";

export const HOOK_EVENTS = Object.freeze([
  "run:start",
  "case:before",
  "case:after",
  "case:failed",
  "iteration:start",
  "iteration:end",
  "loop:start",
  "loop:iteration:end",
  "loop:fix",
  "loop:end",
]);

export function loadExternalHooks(file, evalDir) {
  if (!file || !existsSync(file)) return [];
  let raw;
  try {
    raw = JSON.parse(readFileSync(file, "utf8"));
  } catch (error) {
    throw new Error(`hooks 配置不是合法 JSON（${file}）：${error.message}`);
  }
  const hooks = [];
  for (const [event, entries] of Object.entries(raw || {})) {
    if (!HOOK_EVENTS.includes(event)) throw new Error(`hooks 配置里有未知事件「${event}」；可用事件：${HOOK_EVENTS.join("、")}`);
    const list = Array.isArray(entries) ? entries : [entries];
    list.forEach((entry, index) => {
      const spec = typeof entry === "string" ? { cmd: entry } : entry;
      if (!spec || typeof spec.cmd !== "string" || !spec.cmd.trim()) throw new Error(`hooks 配置 ${event}[${index}] 缺少 cmd`);
      hooks.push({
        event,
        name: spec.name || `hook:${event}#${index + 1}`,
        cmd: spec.cmd,
        timeoutMs: Number.isFinite(Number(spec.timeoutMs)) ? Number(spec.timeoutMs) : 10_000,
        cwd: spec.cwd ? (isAbsolute(spec.cwd) ? spec.cwd : join(evalDir, spec.cwd)) : evalDir,
      });
    });
  }
  return hooks;
}

export class HookBus {
  constructor({ outDir = null, external = [], evalDir = process.cwd(), iteration = null } = {}) {
    this.outDir = outDir;
    this.external = external;
    this.evalDir = evalDir;
    this.iteration = iteration;
    this.records = [];
    this.#handlers = [];
  }

  #handlers;

  /** 注册内置钩子。fn 返回 undefined 表示通过；抛错即钩子失败。 */
  on(event, name, fn) {
    this.#handlers.push({ event, name, fn, kind: "builtin" });
  }

  async emit(event, payload = {}) {
    const results = [];
    const iteration = payload.iteration ?? this.iteration ?? null;
    for (const handler of this.#handlers.filter((h) => h.event === event)) {
      const started = Date.now();
      try {
        await handler.fn(payload);
        results.push({ iteration, event, name: handler.name, kind: handler.kind, ok: true, ms: Date.now() - started });
      } catch (error) {
        const record = {
          iteration,
          event,
          name: handler.name,
          kind: handler.kind,
          ok: false,
          error: String(error?.message ?? error).slice(0, 1000),
          ms: Date.now() - started,
        };
        results.push(record);
      }
    }
    for (const hook of this.external.filter((h) => h.event === event)) {
      results.push(this.#runCommand(hook, event, payload, iteration));
    }
    this.records.push(...results);
    return results;
  }

  #runCommand(hook, event, payload, iteration) {
    const started = Date.now();
    const input = JSON.stringify({ event, iteration, ...payload });
    const run = spawnSync("/bin/sh", ["-c", hook.cmd], {
      cwd: hook.cwd,
      env: {
        ...process.env,
        YX_EVAL_EVENT: event,
        YX_EVAL_ITERATION: iteration === null ? "" : String(iteration),
        ...(this.outDir ? { YX_EVAL_OUT: this.outDir } : {}),
      },
      input,
      encoding: "utf8",
      timeout: hook.timeoutMs,
      maxBuffer: 2_000_000,
    });
    const ok = run.status === 0 && !run.error;
    return {
      iteration,
      event,
      name: hook.name,
      kind: "command",
      cmd: hook.cmd,
      ok,
      status: run.status,
      error: ok ? undefined : (run.error?.message ?? `退出码 ${run.status}`),
      stdout: (run.stdout ?? "").trim().slice(0, 400) || undefined,
      stderr: (run.stderr ?? "").trim().slice(0, 400) || undefined,
      ms: Date.now() - started,
    };
  }
}

/** 把内置守卫挂到总线上；ctx 由 harness 提供。 */
export function registerBuiltinHooks(bus, ctx) {
  bus.on("run:start", "preflight", async () => {
    await ctx.preflight();
  });

  // 每个用例开始前重置夹具：数据库平台表、密钥目录、假网关、探针行为、响应审计。
  // 注册顺序保证它在外部 case:before 钩子之前运行。
  bus.on("case:before", "reset-fixture", async () => {
    await ctx.resetCase();
  });

  // 用例结束后两个不变量钩子：任何泄漏/不一致都会变成 P0 失败检查。
  bus.on("case:after", "invariant:no-secret-leak", async () => {
    const failure = await ctx.auditSecrets();
    if (failure) throw new Error(failure);
  });

  bus.on("case:after", "invariant:state-consistency", async () => {
    const failure = await ctx.auditConsistency();
    if (failure) throw new Error(failure);
  });
}
