#!/usr/bin/env node
/**
 * SPIKE-03 云上复测：直接调用 dsh 的 LocalSandboxProvider.confine()，
 * 证明默认沙箱模式下命令是「能跑」还是「fail closed」。
 *
 * 用法（同 harness-sandbox-probe.mjs）：
 *   docker exec -i <容器> sh -c 'cat > /data/cp.mjs' < confine-probe.mjs
 *   docker exec <容器> node /data/cp.mjs
 *   docker exec <容器> rm -f /data/cp.mjs
 *
 * 期望：
 *   runc : { ok: true, enforcement: "full", stdout: "confined-ok" }
 *   runsc: { ok: false, name: "SandboxUnavailableError", code: "SANDBOX_UNAVAILABLE" }
 */

const { Context } = await import("/opt/harness/runtime/node_modules/@deepseek-ai/cordis/lib/index.js");
const mod = await import("/opt/harness/runtime/node_modules/@deepseek-ai/dsh-sandbox-local/lib/index.js");

const ctx = new Context();
const provider = new mod.LocalSandboxProvider(ctx, {
  runnerCommand: [],
  runnerFailureSignatures: [],
  probeTimeoutMs: 3000,
});

try {
  const wrapped = await provider.confine(["/bin/sh", "-c", "printf confined-ok"], {
    mode: "read-only",
    workspaceRoot: "/data/workspace",
  });
  const { spawnSync } = await import("node:child_process");
  const run = spawnSync(wrapped.argv[0], wrapped.argv.slice(1), { encoding: "utf8" });
  console.log(
    JSON.stringify(
      {
        ok: true,
        enforcement: wrapped.enforcement,
        argv0: wrapped.argv[0],
        status: run.status,
        stdout: (run.stdout || "").trim(),
        stderr: (run.stderr || "").trim().slice(0, 300),
      },
      null,
      2,
    ),
  );
} catch (error) {
  console.log(
    JSON.stringify(
      {
        ok: false,
        name: error.constructor?.name,
        code: error.code,
        message: String(error.message).slice(0, 400),
      },
      null,
      2,
    ),
  );
}
