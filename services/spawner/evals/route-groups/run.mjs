#!/usr/bin/env node
/**
 * 路由组管理台 eval 运行器（优先级分级 + hooks + loop）。
 *
 * 常用：
 *   node evals/route-groups/run.mjs --list
 *   node evals/route-groups/run.mjs                       # 跑 1 轮
 *   node evals/route-groups/run.mjs --loop 3              # 重复跑 3 轮，检查稳定性（直到门禁通过或到轮数上限）
 *   node evals/route-groups/run.mjs --loop 3 --fix-cmd '...'  # 闭环：失败后执行修复命令，再跑下一轮（新子进程，重新加载源码）
 *   node evals/route-groups/run.mjs --tier P0,P1 --out /tmp/yx-eval
 *
 * 结构：
 *   父进程（loop 编排）为每一轮启动一个全新的子进程（--single），这样修复命令修改源码后，
 *   下一轮会真正在改动后的代码上运行。子进程里跑用例，并触发 hooks（内置不变量 + hooks.json 外部命令）。
 */
import { spawnSync } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { cases as allCases } from "./cases.mjs";
import { HookBus, loadExternalHooks, registerBuiltinHooks } from "./hooks.mjs";
import { runRounds, failuresOf } from "./loop.mjs";
import { scoreChecks, summarizeStability, TIER_ORDER, TIER_WEIGHTS } from "./scoring.mjs";

const EVAL_DIR = dirname(fileURLToPath(import.meta.url));
const SCRIPT = fileURLToPath(import.meta.url);

function parseArgs(argv) {
  const opts = {
    list: false,
    single: false,
    iteration: null,
    loop: 1,
    target: 100,
    fixCmd: null,
    out: null,
    only: null,
    tier: null,
    hooks: null,
    strictHooks: false,
    verbose: false,
    help: false,
  };
  const take = (name, index) => {
    const value = argv[index + 1];
    if (value === undefined || value.startsWith("--")) throw new Error(`${name} 需要一个值`);
    return value;
  };
  for (let i = 2; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "--list") opts.list = true;
    else if (arg === "--single") opts.single = true;
    else if (arg === "--strict-hooks") opts.strictHooks = true;
    else if (arg === "--verbose") opts.verbose = true;
    else if (arg === "--help" || arg === "-h") opts.help = true;
    else if (arg === "--iteration") { opts.iteration = Number(take(arg, i)); i += 1; }
    else if (arg === "--loop") { opts.loop = Number(take(arg, i)); i += 1; }
    else if (arg === "--target") { opts.target = Number(take(arg, i)); i += 1; }
    else if (arg === "--fix-cmd") { opts.fixCmd = take(arg, i); i += 1; }
    else if (arg === "--out") { opts.out = take(arg, i); i += 1; }
    else if (arg === "--only") { opts.only = take(arg, i); i += 1; }
    else if (arg === "--tier") { opts.tier = take(arg, i); i += 1; }
    else if (arg === "--hooks") { opts.hooks = take(arg, i); i += 1; }
    else throw new Error(`未知参数：${arg}`);
  }
  if (!Number.isInteger(opts.loop) || opts.loop < 1) throw new Error("--loop 必须是 >=1 的整数");
  if (!Number.isFinite(opts.target) || opts.target < 0 || opts.target > 100) throw new Error("--target 必须是 0–100 的分数");
  if (opts.single && (!Number.isInteger(opts.iteration) || opts.iteration < 1)) throw new Error("--single 需要 --iteration N");
  opts.only = opts.only ? opts.only.split(",").map((s) => s.trim()).filter(Boolean) : null;
  opts.tier = opts.tier ? opts.tier.split(",").map((s) => s.trim()).filter(Boolean) : null;
  if (opts.tier && opts.tier.some((t) => !TIER_ORDER.includes(t))) throw new Error(`--tier 只能是 ${TIER_ORDER.join("/")}`);
  return opts;
}

function usage() {
  console.log(`用法：node evals/route-groups/run.mjs [选项]

  --list                 列出用例、级别与权重，不连接数据库
  --loop N               最多跑 N 轮（默认 1）；门禁通过后提前停止
  --target 分数          门禁目标分（默认 100）；P0 永远一票否决
  --fix-cmd 命令         一轮未通过时执行修复命令（环境变量：YX_EVAL_REPORT / YX_EVAL_FAILURES / YX_EVAL_ITERATION / YX_EVAL_OUT）
  --out 目录             报告输出目录（默认 /tmp/yx-route-eval/<时间戳>）
  --only id1,id2         只跑指定用例
  --tier P0,P1           只跑指定级别
  --hooks 文件           外部命令钩子配置（默认同目录 hooks.json，存在就加载）
  --strict-hooks         外部钩子非零退出也算失败
  --verbose              打印钩子执行细节
  --help                 显示本帮助

环境变量：YX_EVAL_DATABASE_URL（推荐，独立测试库）；缺省尝试从 YX_TEST_DATABASE_URL 或 docker yx-test-pg 建独立评测库 yx_eval_routes。`);
}

function selectedCases(opts) {
  let list = allCases;
  if (opts.tier) list = list.filter((item) => opts.tier.includes(item.tier));
  if (opts.only) {
    const unknown = opts.only.filter((id) => !allCases.some((item) => item.id === id));
    if (unknown.length > 0) throw new Error(`--only 里有不存在的用例：${unknown.join(", ")}`);
    list = list.filter((item) => opts.only.includes(item.id));
  }
  return list;
}

function listCases() {
  console.log("路由组管理台 eval 用例（按重要性排序）：\n");
  for (const tier of TIER_ORDER) {
    const rows = allCases.filter((item) => item.tier === tier);
    if (rows.length === 0) continue;
    console.log(`${tier}（权重 ${TIER_WEIGHTS[tier]}）`);
    for (const row of rows) console.log(`  ${row.id}  ${row.title}`);
  }
}

function timestamp() {
  return new Date().toISOString().replace(/[:.]/g, "-");
}

function writeJson(path, data) {
  writeFileSync(path, `${JSON.stringify(data, null, 2)}\n`, "utf8");
}

function hookConfigPath(opts) {
  if (opts.hooks) return resolve(process.cwd(), opts.hooks);
  const defaults = join(EVAL_DIR, "hooks.json");
  return defaults;
}

function externalHooksFor(opts) {
  const file = hookConfigPath(opts);
  return loadExternalHooks(file, EVAL_DIR);
}

function summarizeCase(caseDef, checks) {
  const passed = checks.filter((c) => c.pass).length;
  return {
    id: caseDef.id,
    title: caseDef.title,
    tier: caseDef.tier,
    weight: TIER_WEIGHTS[caseDef.tier],
    ok: passed === checks.length && checks.length > 0,
    passed,
    total: checks.length,
    checks,
  };
}

function hookFailuresOf(records) {
  return records.filter((record) => !record.ok);
}

/** 子进程：真正连接隔离环境跑一轮用例。 */
async function runSingle(opts) {
  const { createEvalContext } = await import("./harness.mjs");
  const outDir = resolve(opts.out ?? join("/tmp", "yx-route-eval", timestamp()));
  mkdirSync(outDir, { recursive: true });
  const started = Date.now();
  const selected = selectedCases(opts);
  if (selected.length === 0) throw new Error("没有选中任何用例");
  const log = opts.verbose ? (line) => console.log(line) : () => undefined;
  let ctx;
  try {
    ctx = await createEvalContext({ log });
    const external = externalHooksFor(opts);
    const bus = new HookBus({ outDir, external, evalDir: EVAL_DIR, iteration: opts.iteration });
    registerBuiltinHooks(bus, ctx);

    const startRecords = await bus.emit("run:start", { iteration: opts.iteration });
    const startBuiltinFailed = startRecords.filter((r) => r.kind === "builtin" && !r.ok);
    if (startBuiltinFailed.length > 0) {
      throw new Error(`预检失败：${startBuiltinFailed.map((r) => `${r.name}（${r.error}）`).join("；")}`);
    }
    await bus.emit("iteration:start", { iteration: opts.iteration, cases: selected.map((c) => ({ id: c.id, tier: c.tier, title: c.title })) });

    const results = [];
    for (const caseDef of selected) {
      const caseMeta = { id: caseDef.id, title: caseDef.title, tier: caseDef.tier };
      const beforeRecords = await bus.emit("case:before", { iteration: opts.iteration, case: caseMeta });
      let checks = [];
      try {
        const raw = await caseDef.run(ctx);
        checks = (Array.isArray(raw) ? raw : []).map((item) => ({
          caseId: caseDef.id,
          tier: caseDef.tier,
          weight: TIER_WEIGHTS[caseDef.tier],
          name: item.name,
          pass: Boolean(item.pass),
          detail: item.pass ? "" : String(item.detail ?? ""),
        }));
        if (checks.length === 0) {
          checks.push({ caseId: caseDef.id, tier: caseDef.tier, weight: TIER_WEIGHTS[caseDef.tier], name: "用例至少产出一条检查", pass: false, detail: "用例没有返回检查项" });
        }
      } catch (error) {
        checks = [{
          caseId: caseDef.id,
          tier: caseDef.tier,
          weight: TIER_WEIGHTS[caseDef.tier],
          name: "用例执行完成",
          pass: false,
          detail: `执行抛错：${String(error?.message ?? error).slice(0, 400)}`,
        }];
      }

      // case:before 的内置钩子失败（例如夹具重置失败）也算 P0 失败。
      for (const record of beforeRecords.filter((r) => r.kind === "builtin" && !r.ok)) {
        checks.push({ caseId: caseDef.id, tier: "P0", weight: TIER_WEIGHTS.P0, name: `钩子·${record.name}`, pass: false, detail: record.error ?? "钩子失败" });
      }

      const preliminaryPassed = checks.filter((c) => c.pass).length;
      const afterRecords = await bus.emit("case:after", {
        iteration: opts.iteration,
        case: caseMeta,
        result: {
          ok: preliminaryPassed === checks.length,
          passed: preliminaryPassed,
          total: checks.length,
          failed: checks.filter((c) => !c.pass).map((c) => c.name),
        },
      });
      for (const record of afterRecords.filter((r) => r.kind === "builtin" && !r.ok)) {
        checks.push({ caseId: caseDef.id, tier: "P0", weight: TIER_WEIGHTS.P0, name: `钩子·${record.name}`, pass: false, detail: record.error ?? "不变量失败" });
      }

      const caseHookFailure = hookFailuresOf([...beforeRecords, ...afterRecords]);
      if (opts.strictHooks) {
        for (const record of caseHookFailure.filter((r) => r.kind === "command")) {
          checks.push({ caseId: caseDef.id, tier: "P0", weight: TIER_WEIGHTS.P0, name: `外部钩子·${record.name}`, pass: false, detail: record.error ?? "外部钩子非零退出" });
        }
      }

      const failedNames = checks.filter((c) => !c.pass).map((c) => c.name);
      if (failedNames.length > 0) {
        await bus.emit("case:failed", { iteration: opts.iteration, case: caseMeta, failed: failedNames });
      }
      const caseResult = summarizeCase(caseDef, checks);
      results.push(caseResult);
      console.log(`  ${caseResult.ok ? "✅" : "❌"} [${caseDef.tier}] ${caseDef.id} — ${caseResult.title}（${caseResult.passed}/${caseResult.total}）`);
      for (const check of checks.filter((c) => !c.pass)) {
        console.log(`       ✖ ${check.name}${check.detail ? `：${check.detail}` : ""}`);
      }
    }

    const flatChecks = results.flatMap((item) => item.checks);
    const scored = scoreChecks(flatChecks, { targetScore: opts.target });
    const report = {
      eval: "route-groups",
      iteration: opts.iteration,
      startedAt: new Date(started).toISOString(),
      durationMs: Date.now() - started,
      environment: {
        database: ctx.dbInfo.note,
        databaseDedicated: ctx.dbInfo.dedicated,
        gateway: "真实 HTTP 的假 LiteLLM 管理接口（不连任何真实模型服务）",
        probe: "注入的假体检探针（不访问外网、不产生费用）",
        scope: "管理面契约（HTTP 表单、网关载荷、目录/白名单、数据库）；真实 LiteLLM 数据面自动切换不在本 eval 内自动执行",
      },
      targetScore: opts.target,
      cases: results,
      score: scored.score,
      summary: {
        totalChecks: scored.totalChecks,
        passedChecks: scored.passedChecks,
        failedChecks: scored.failedChecks,
        weightedTotal: scored.weightedTotal,
        weightedPassed: scored.weightedPassed,
        byTier: scored.byTier,
        p0Failed: scored.p0Failed,
      },
      gate: scored.gate,
      hooks: {
        records: bus.records.slice(),
        failures: hookFailuresOf(bus.records),
      },
    };
    const endRecords = await bus.emit("iteration:end", {
      iteration: opts.iteration,
      score: scored.score,
      gate: scored.gate,
      passedChecks: scored.passedChecks,
      totalChecks: scored.totalChecks,
      failedCases: results.filter((r) => !r.ok).map((r) => r.id),
    });
    report.hooks.records.push(...endRecords);
    report.hooks.failures = hookFailuresOf(report.hooks.records);
    if (opts.strictHooks && report.hooks.failures.some((r) => r.kind === "command")) {
      report.summary.strictHookFailure = true;
    }

    writeJson(join(outDir, `iteration-${opts.iteration}.json`), report);
    console.log(`[eval] 第 ${opts.iteration} 轮：得分 ${report.score}，检查 ${report.summary.passedChecks}/${report.summary.totalChecks}，门禁${report.gate.ok ? "通过" : `未通过（${report.gate.reasons.join("；")}）`}`);
    return report.gate.ok ? 0 : 2;
  } finally {
    if (ctx) await ctx.close().catch(() => undefined);
  }
}

function renderMarkdown(full) {
  const final = full.final;
  const lines = [];
  lines.push("# 路由组管理台 eval 报告", "");
  lines.push(`- 生成时间：${full.generatedAt}`);
  lines.push(`- 运行环境：${final.environment.database}`);
  lines.push(`- 网关与探针：${final.environment.gateway}；${final.environment.probe}`);
  lines.push(`- 范围：${final.environment.scope}`);
  lines.push(`- 门禁结果：**${final.gate.ok ? "通过" : "未通过"}**（总分 ${final.score} / 100，目标 ${full.loop.targetScore}，P0 一票否决）`);
  if (!final.gate.ok) lines.push(`- 未通过原因：${final.gate.reasons.join("；")}`);
  lines.push("");

  lines.push("## 分级得分", "");
  lines.push("| 级别 | 权重 | 检查通过 | 得分 |", "|---|---|---|---|");
  for (const tier of TIER_ORDER) {
    const row = final.summary.byTier[tier];
    if (!row || row.checks === 0) continue;
    lines.push(`| ${tier} | ${row.weight} | ${row.passed}/${row.checks} | ${row.score} |`);
  }
  lines.push("");

  lines.push("## 循环（loop）", "");
  lines.push(`- 最大轮数 ${full.loop.maxIterations}，实际 ${full.loop.iterations.length} 轮，结束原因：${full.loop.stoppedBy}`);
  lines.push(`- 修复命令：${full.loop.fixCmd ? `\`${full.loop.fixCmd}\`（执行 ${full.loop.fixRuns.length} 次）` : "未配置（多轮即重复性/稳定性检查）"}`);
  lines.push("", "| 轮次 | 得分 | 通过/总数 | 门禁 |", "|---|---|---|---|");
  for (const it of full.loop.iterations) {
    lines.push(`| ${it.iteration} | ${it.score} | ${it.passedChecks}/${it.totalChecks} | ${it.gateOk ? "通过" : it.reasons.join("；")} |`);
  }
  if (full.stability.flaky.length > 0) {
    lines.push("", `**抖动检查项（多轮里有时过有时不过）**：`);
    for (const row of full.stability.flaky) lines.push(`- ${row.caseId} / ${row.name}：${row.passes}/${row.runs}`);
  } else if (full.loop.iterations.length > 1) {
    lines.push("", "多轮之间没有抖动检查项。");
  }
  if (full.loop.fixRuns.length > 0) {
    lines.push("", "### 修复命令执行记录", "");
    for (const fix of full.loop.fixRuns) {
      lines.push(`- 第 ${fix.iteration} 轮后：退出码 ${fix.status}${fix.error ? `（${fix.error}）` : ""}${fix.stdout ? `；输出：${fix.stdout.split("\n")[0].slice(0, 120)}` : ""}`);
    }
  }
  lines.push("");

  lines.push("## 钩子（hooks）", "");
  const hookRecords = full.loop.iterations.flatMap((it) => it.hookRecords ?? []);
  const builtinRecords = hookRecords.filter((r) => r.kind === "builtin");
  const commandRecords = hookRecords.filter((r) => r.kind === "command");
  lines.push(`- 内置钩子：${builtinRecords.length} 次，失败 ${builtinRecords.filter((r) => !r.ok).length} 次（case:before 重置夹具；case:after 不泄漏密钥 / 状态一致；run:start 预检）`);
  lines.push(`- 外部命令钩子：${commandRecords.length} 次，失败 ${commandRecords.filter((r) => !r.ok).length} 次（事件日志：${full.hookEventsFile}）`);
  const badHooks = hookRecords.filter((r) => !r.ok);
  if (badHooks.length > 0) {
    lines.push("", "钩子失败明细：");
    for (const rec of badHooks) lines.push(`- [第${rec.iteration ?? "?"}轮] ${rec.event} / ${rec.name}：${rec.error ?? "未知错误"}`);
  }
  lines.push("");

  lines.push("## 用例明细", "");
  for (const item of final.cases) {
    lines.push(`### ${item.ok ? "✅" : "❌"} [${item.tier}] ${item.id} — ${item.title}（${item.passed}/${item.total}）`, "");
    for (const check of item.checks) {
      lines.push(`- ${check.pass ? "✅" : "❌"} ${check.name}${!check.pass && check.detail ? ` — ${check.detail}` : ""}`);
    }
    lines.push("");
  }

  lines.push("## 说明", "");
  lines.push("- P0 是红线：安全、资金口径、发布一致性；任何一条失败都会直接判不通过。");
  lines.push("- 评测使用独立测试库（会清空平台配置表）与假网关、假探针，不调用任何付费模型，也不会生成图片。");
  lines.push("- 多轮没有修复命令时用于发现抖动；提供 `--fix-cmd` 时，每轮在全新子进程里运行，修复命令改源码后下一轮会生效。");
  lines.push("");
  return lines.join("\n");
}

function buildFinalReport({ opts, outDir, reports, parentRecords, fixRuns, startedAt, stoppedBy, converged, hookEventsFile }) {
  const final = reports.at(-1);
  const stability = summarizeStability(reports);
  return {
    eval: "route-groups",
    generatedAt: new Date().toISOString(),
    durationMs: Date.now() - startedAt,
    environment: final.environment,
    options: { loop: opts.loop, target: opts.target, fixCmd: opts.fixCmd, only: opts.only, tier: opts.tier, strictHooks: opts.strictHooks },
    final: {
      iteration: final.iteration,
      score: final.score,
      gate: final.gate,
      summary: final.summary,
      cases: final.cases,
      environment: final.environment,
    },
    loop: {
      maxIterations: opts.loop,
      targetScore: opts.target,
      fixCmd: opts.fixCmd,
      stoppedBy,
      converged,
      iterations: reports.map((report) => ({
        iteration: report.iteration,
        score: report.score,
        passedChecks: report.summary.passedChecks,
        totalChecks: report.summary.totalChecks,
        gateOk: report.gate.ok,
        reasons: report.gate.reasons,
        failedCases: report.cases.filter((c) => !c.ok).map((c) => c.id),
        hookRecords: report.hooks?.records ?? [],
        hookFailures: report.hooks?.failures ?? [],
      })),
      fixRuns,
      parentHookRecords: parentRecords,
    },
    stability,
    hookEventsFile,
  };
}

async function runParent(opts) {
  const startedAt = Date.now();
  const outDir = resolve(opts.out ?? join("/tmp", "yx-route-eval", timestamp()));
  mkdirSync(outDir, { recursive: true });
  const hookEventsFile = join(outDir, "hook-events.jsonl");
  let external = [];
  try {
    external = externalHooksFor(opts);
  } catch (error) {
    console.error(`[eval] ${error.message}`);
    process.exit(1);
  }
  const bus = new HookBus({ outDir, external, evalDir: EVAL_DIR, iteration: null });
  const selected = selectedCases(opts);
  const childArgs = [SCRIPT, "--single", "--out", outDir, "--target", String(opts.target)];
  if (opts.only) childArgs.push("--only", opts.only.join(","));
  if (opts.tier) childArgs.push("--tier", opts.tier.join(","));
  if (opts.hooks) childArgs.push("--hooks", opts.hooks);
  if (opts.strictHooks) childArgs.push("--strict-hooks");
  if (opts.verbose) childArgs.push("--verbose");

  await bus.emit("loop:start", {
    maxIterations: opts.loop,
    targetScore: opts.target,
    cases: selected.map((c) => ({ id: c.id, tier: c.tier, title: c.title })),
    hasFixCmd: Boolean(opts.fixCmd),
  });

  const fixRuns = [];
  const runIteration = async (iteration) => {
    const args = [...childArgs, "--iteration", String(iteration)];
    console.log(`\n═══ 第 ${iteration}/${opts.loop} 轮 ═══`);
    const child = spawnSync(process.execPath, args, { stdio: "inherit", env: { ...process.env, YX_EVAL_OUT: outDir }, timeout: 300_000 });
    const reportPath = join(outDir, `iteration-${iteration}.json`);
    let report;
    try {
      report = JSON.parse(readFileSync(reportPath, "utf8"));
    } catch (error) {
      throw new Error(`第 ${iteration} 轮没有产出报告（子进程退出码 ${child.status}${child.error ? `，${child.error.message}` : ""}）：${error.message}`);
    }
    return report;
  };

  let loopResult;
  try {
    loopResult = await runRounds({
      maxIterations: opts.loop,
      runIteration,
      onIteration: async (report) => {
        const failedCases = report.cases.filter((c) => !c.ok).map((c) => c.id);
        await bus.emit("loop:iteration:end", { iteration: report.iteration, score: report.score, gate: report.gate, failedCases });
        console.log(`[loop] 第 ${report.iteration} 轮结果：得分 ${report.score} / 100，门禁${report.gate.ok ? "通过" : "未通过"}`);
      },
      beforeNext: async (iteration, report) => {
        const reportPath = join(outDir, `iteration-${iteration}.json`);
        const failures = failuresOf(report);
        if (opts.fixCmd) {
          await bus.emit("loop:fix", { iteration, failedCases: failures.failedCases, failedChecks: failures.failedChecks, reportPath, cmd: opts.fixCmd });
          console.log(`[loop] 执行修复命令（第 ${iteration} 轮失败用例：${failures.failedCases.join(", ") || "无"}）…`);
          const fix = spawnSync("/bin/sh", ["-c", opts.fixCmd], {
            cwd: process.cwd(),
            env: {
              ...process.env,
              YX_EVAL_OUT: outDir,
              YX_EVAL_ITERATION: String(iteration),
              YX_EVAL_REPORT: reportPath,
              YX_EVAL_FAILURES: failures.failedCases.join(","),
            },
            encoding: "utf8",
            timeout: 180_000,
            maxBuffer: 4_000_000,
          });
          const ok = fix.status === 0 && !fix.error;
          fixRuns.push({
            iteration,
            cmd: opts.fixCmd,
            status: fix.status,
            ok,
            error: fix.error?.message,
            stdout: (fix.stdout ?? "").trim().slice(0, 2000),
            stderr: (fix.stderr ?? "").trim().slice(0, 2000),
          });
          console.log(`[loop] 修复命令结束：${ok ? "成功" : `失败（退出码 ${fix.status}${fix.error ? `，${fix.error.message}` : ""}）`}`);
        }
        return undefined;
      },
    });
  } catch (error) {
    console.error(`[eval] 运行失败：${error.message}`);
    process.exit(1);
  }

  const reports = loopResult.reports;
  const full = buildFinalReport({
    opts,
    outDir,
    reports,
    parentRecords: bus.records.slice(),
    fixRuns,
    startedAt,
    stoppedBy: loopResult.stoppedBy,
    converged: loopResult.converged,
    hookEventsFile,
  });
  await bus.emit("loop:end", { converged: full.loop.converged, finalScore: full.final.score, iterations: reports.length, stoppedBy: full.loop.stoppedBy });
  full.loop.parentHookRecords = bus.records.slice();
  writeJson(join(outDir, "report.json"), full);
  writeFileSync(join(outDir, "report.md"), renderMarkdown(full), "utf8");

  const final = full.final;
  console.log("\n──────── 评测结果 ────────");
  console.log(`门禁：${final.gate.ok ? "✅ 通过" : "❌ 未通过"}  总分：${final.score} / 100  检查：${final.summary.passedChecks}/${final.summary.totalChecks}`);
  for (const tier of TIER_ORDER) {
    const row = final.summary.byTier[tier];
    if (row && row.checks > 0) console.log(`  ${tier}（权重 ${row.weight}）：${row.passed}/${row.checks} 得分 ${row.score}`);
  }
  if (!final.gate.ok) console.log(`原因：${final.gate.reasons.join("；")}`);
  console.log(`轮次：${reports.length}/${opts.loop}（${full.loop.stoppedBy}）`);
  if (full.stability.flaky.length > 0) {
    console.log(`抖动检查项：${full.stability.flaky.map((f) => `${f.caseId}/${f.name}（${f.passes}/${f.runs}）`).join("；")}`);
  }
  console.log(`报告：${join(outDir, "report.md")}`);
  console.log(`数据：${join(outDir, "report.json")}`);
  process.exit(final.gate.ok ? 0 : 1);
}

const opts = (() => {
  try {
    return parseArgs(process.argv);
  } catch (error) {
    console.error(`参数错误：${error.message}\n`);
    usage();
    process.exit(1);
  }
})();

if (opts.help) {
  usage();
  process.exit(0);
}
if (opts.list) {
  listCases();
  process.exit(0);
}
if (opts.single) {
  try {
    const code = await runSingle(opts);
    process.exit(code);
  } catch (error) {
    console.error(`[eval] 子进程失败：${error.message}`);
    process.exit(1);
  }
} else {
  await runParent(opts);
}
