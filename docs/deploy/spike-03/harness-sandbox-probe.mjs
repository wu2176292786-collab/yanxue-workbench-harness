#!/usr/bin/env node
/**
 * SPIKE-03 云上复测：在真实 harness 容器内探测沙箱相关能力。
 *
 * 用法（容器需要可写 /data；镜像的 rootfs 是只读的，不能 docker cp 到 /）：
 *   docker exec -i <容器> sh -c 'cat > /data/hsp.mjs' < harness-sandbox-probe.mjs
 *   docker exec <容器> node /data/hsp.mjs
 *   docker exec <容器> rm -f /data/hsp.mjs
 *
 * 探测项与 dsh-sandbox-local 的实际选择逻辑一致：
 *   - bwrap 的 read-only profile 探测（默认 Linux 链的第一级）
 *   - landlock-run probe（第二级；runc 下 full，runsc 下 unusable）
 *   - node-pty / fs.watch / child_process.spawnSync
 */

import { spawnSync } from "node:child_process";
import { createRequire } from "node:module";

const req = createRequire("/opt/harness/runtime/package.json");
const out = {};

// 1) bwrap 探测：与 dsh-sandbox-local 的 defaultProbeBwrap 完全一致
const bwrap = spawnSync(
  "bwrap",
  ["--ro-bind", "/", "/", "--dev", "/dev", "--unshare-pid", "--proc", "/proc", "--die-with-parent", "--", "true"],
  { timeout: 5000, encoding: "utf8" },
);
out.bwrap = { status: bwrap.status, stderr: (bwrap.stderr || "").trim().slice(0, 200) };

// 2) landlock 探测
try {
  const mod = await import(req.resolve("@deepseek-ai/node-addon-system/landlock-run"));
  out.landlock = { launcher: mod.launcherPath(), probe: mod.probe(mod.launcherPath(), { timeoutMs: 3000 }) };
} catch (error) {
  out.landlock = { error: String(error).slice(0, 300) };
}

// 3) node-pty
try {
  const { spawn } = await import(req.resolve("node-pty"));
  const term = spawn("/bin/sh", ["-c", "printf pty-ok; exit 0"], {
    name: "xterm-color",
    cols: 80,
    rows: 24,
    cwd: "/tmp",
    env: { ...process.env, TERM: "xterm-color" },
  });
  let data = "";
  term.onData((chunk) => (data += chunk));
  const code = await new Promise((resolve) => term.onExit((event) => resolve(event.exitCode)));
  out.nodePty = { exitCode: code, output: data.trim() };
} catch (error) {
  out.nodePty = { error: String(error).slice(0, 300) };
}

// 4) fs.watch + spawnSync
try {
  const fs = await import("node:fs");
  fs.rmSync("/tmp/hprobe", { recursive: true, force: true });
  fs.mkdirSync("/tmp/hprobe", { recursive: true });
  const events = [];
  const watcher = fs.watch("/tmp/hprobe", (event, file) => events.push(`${event}:${file}`));
  await new Promise((resolve) => setTimeout(resolve, 100));
  fs.writeFileSync("/tmp/hprobe/a.txt", "1");
  fs.writeFileSync("/tmp/hprobe/a.txt", "2");
  await new Promise((resolve) => setTimeout(resolve, 700));
  watcher.close();
  out.fsWatch = events.slice(0, 5);
} catch (error) {
  out.fsWatch = { error: String(error).slice(0, 300) };
}
out.spawn = spawnSync("/bin/sh", ["-c", "printf spawn-ok"], { encoding: "utf8" }).stdout;
out.uid = process.getuid();
out.node = process.version;

console.log(JSON.stringify(out, null, 2));
