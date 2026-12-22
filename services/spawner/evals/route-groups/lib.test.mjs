/**
 * 只测评估框架自身：计分/门禁、多轮循环停止条件、钩子命令执行。不需要数据库。
 */
import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { scoreChecks, summarizeStability, TIER_WEIGHTS } from "./scoring.mjs";
import { runRounds, failuresOf } from "./loop.mjs";
import { HookBus } from "./hooks.mjs";

const check = (tier, pass, name = "c") => ({ caseId: "x", tier, name, pass });

describe("eval scoring & gate", () => {
  test("tier weights follow importance: P0 > P1 > P2 > P3", () => {
    assert.ok(TIER_WEIGHTS.P0 > TIER_WEIGHTS.P1);
    assert.ok(TIER_WEIGHTS.P1 > TIER_WEIGHTS.P2);
    assert.ok(TIER_WEIGHTS.P2 > TIER_WEIGHTS.P3);
  });

  test("all checks pass → score 100 and gate ok", () => {
    const result = scoreChecks([check("P0", true, "a"), check("P1", true, "b"), check("P2", true, "c")], { targetScore: 100 });
    assert.equal(result.score, 100);
    assert.equal(result.gate.ok, true);
    assert.equal(result.byTier.P0.passed, 1);
  });

  test("any P0 failure vetoes the gate even when weighted score is high", () => {
    const checks = [check("P0", false, "p0-fail")];
    for (let i = 0; i < 40; i += 1) checks.push(check("P1", true, `p1-${i}`));
    const result = scoreChecks(checks, { targetScore: 60 });
    assert.ok(result.score > 90);
    assert.equal(result.gate.ok, false);
    assert.match(result.gate.reasons.join(""), /P0 红线/);
    assert.equal(result.p0Failed.length, 1);
  });

  test("non-P0 failures reduce score and gate against target", () => {
    const result = scoreChecks([check("P0", true), check("P1", true), check("P2", false)], { targetScore: 100 });
    assert.ok(result.score < 100 && result.score > 80);
    assert.equal(result.gate.ok, false);
  });

  test("stability detects flaky checks across iterations", () => {
    const iterations = [
      { iteration: 1, cases: [{ id: "c1", title: "t", tier: "P1", checks: [{ name: "a", pass: true }, { name: "b", pass: false }] }] },
      { iteration: 2, cases: [{ id: "c1", title: "t", tier: "P1", checks: [{ name: "a", pass: true }, { name: "b", pass: true }] }] },
    ];
    const stability = summarizeStability(iterations);
    assert.equal(stability.flaky.length, 1);
    assert.equal(stability.flaky[0].name, "b");
    assert.equal(stability.flaky[0].passes, 1);
    assert.equal(stability.flaky[0].runs, 2);
    assert.equal(stability.alwaysFailed.length, 0);
  });
});

describe("eval loop driver", () => {
  test("stops at max iterations when never passing, and calls beforeNext between rounds", async () => {
    const seen = [];
    const result = await runRounds({
      maxIterations: 3,
      runIteration: async (i) => ({ iteration: i, gate: { ok: false, reasons: ["still failing"] } }),
      beforeNext: async (i) => { seen.push(i); },
    });
    assert.equal(result.reports.length, 3);
    assert.equal(result.converged, false);
    assert.equal(result.stoppedBy, "max-iterations");
    assert.deepEqual(seen, [1, 2]);
  });

  test("converges as soon as gate passes and does not run fix after success", async () => {
    const fixes = [];
    const result = await runRounds({
      maxIterations: 5,
      runIteration: async (i) => ({ iteration: i, gate: { ok: i >= 2, reasons: i >= 2 ? [] : ["fail"] } }),
      beforeNext: async (i) => { fixes.push(i); },
    });
    assert.equal(result.reports.length, 2);
    assert.equal(result.converged, true);
    assert.equal(result.stoppedBy, "converged");
    assert.deepEqual(fixes, [1]);
  });

  test("beforeNext can stop the loop early", async () => {
    const result = await runRounds({
      maxIterations: 5,
      runIteration: async (i) => ({ iteration: i, gate: { ok: false } }),
      beforeNext: async () => ({ stop: true, reason: "fixed-externally" }),
    });
    assert.equal(result.reports.length, 1);
    assert.equal(result.stoppedBy, "fixed-externally");
  });

  test("failuresOf lists failed cases and checks", () => {
    const report = {
      cases: [
        { id: "c1", checks: [{ name: "ok", pass: true }] },
        { id: "c2", checks: [{ name: "bad", pass: false, tier: "P1", detail: "x" }] },
      ],
    };
    const failures = failuresOf(report);
    assert.deepEqual(failures.failedCases, ["c2"]);
    assert.equal(failures.failedChecks[0].name, "bad");
  });
});

describe("hook bus", () => {
  test("builtin hook failure is recorded without aborting other hooks", async () => {
    const bus = new HookBus();
    const ran = [];
    bus.on("case:after", "bad-invariant", () => { throw new Error("leaked"); });
    bus.on("case:after", "second", () => { ran.push("second"); });
    const records = await bus.emit("case:after", { iteration: 1, case: { id: "c1" } });
    assert.equal(records.length, 2);
    assert.equal(records[0].ok, false);
    assert.match(records[0].error, /leaked/);
    assert.equal(records[1].ok, true);
    assert.deepEqual(ran, ["second"]);
  });

  test("external command hook receives JSON on stdin and env vars", async () => {
    const dir = mkdtempSync(join(tmpdir(), "yx-hook-test-"));
    try {
      const script = join(dir, "capture.mjs");
      writeFileSync(script, `import { readFileSync } from "node:fs";\nlet raw=""; for await (const c of process.stdin) raw += c;\nprocess.stdout.write(JSON.stringify({ event: process.env.YX_EVAL_EVENT, payload: JSON.parse(raw) }));\n`);
      const bus = new HookBus({
        outDir: dir,
        evalDir: dir,
        external: [{ event: "case:after", name: "capture", cmd: `node ${script}`, timeoutMs: 5000, cwd: dir }],
      });
      const records = await bus.emit("case:after", { iteration: 2, case: { id: "c9", tier: "P1" }, result: { ok: true } });
      assert.equal(records.length, 1);
      assert.equal(records[0].ok, true);
      assert.equal(records[0].kind, "command");
      const out = JSON.parse(records[0].stdout);
      assert.equal(out.event, "case:after");
      assert.equal(out.payload.case.id, "c9");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("external command non-zero exit is recorded as failure", async () => {
    const dir = mkdtempSync(join(tmpdir(), "yx-hook-test-"));
    try {
      const bus = new HookBus({ evalDir: dir, external: [{ event: "loop:end", name: "boom", cmd: "exit 3", timeoutMs: 5000, cwd: dir }] });
      const records = await bus.emit("loop:end", {});
      assert.equal(records[0].ok, false);
      assert.match(records[0].error, /退出码 3/);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
