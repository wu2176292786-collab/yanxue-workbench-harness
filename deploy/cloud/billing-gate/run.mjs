#!/usr/bin/env node
// 计费门禁（billing gate）——四条计费路径的预留/结算证据冒烟。
//
// 用法：
//   node deploy/cloud/billing-gate/run.mjs                      全开链路冒烟（应通过）
//   node deploy/cloud/billing-gate/run.mjs --demo-kill text     演示：关掉文本计量 → 门禁必须失败
//   node deploy/cloud/billing-gate/run.mjs --demo-kill image    演示：生图计量裸接线 → 门禁必须失败
//   node deploy/cloud/billing-gate/run.mjs --demo-kill a5|ppt   演示：积分流写错名 → 门禁必须失败
//   node deploy/cloud/billing-gate/run.mjs --selftest           自动跑完「全开通过 + 四路关断全被抓」
//
// 需要：本机 python3（驱动真实计量钩子）、一个可用 Redis（--redis 或 YX_GATE_REDIS_URL，
// 默认 redis://127.0.0.1:6379/15）。全程 mock 上游，不产生任何费用，不接触真实模型。
//
// 退出码：0 = 结果符合预期（冒烟通过 / 关断被门禁抓到）；1 = 门禁失效或环境缺失。

import { bootHarness, driveText, driveImage, driveA5, drivePpt, STREAM_KEY } from "./harness.mjs";
import { PATHS, assertPath } from "./assert-evidence.mjs";

const DRIVERS = { driveText, driveImage, driveA5, drivePpt };

function argOf(name) {
  const at = process.argv.indexOf(name);
  return at >= 0 ? process.argv[at + 1] : null;
}
const redisUrl = argOf("--redis") ?? process.env.YX_GATE_REDIS_URL ?? "redis://127.0.0.1:6379/15";
const demoKill = argOf("--demo-kill");
const selftest = process.argv.includes("--selftest");
const jsonMode = process.argv.includes("--json");

const KILL_VARIANTS = {
  text: { variant: "textKill", explain: "LiteLLM 侧 YX_BUDGET_TOKEN 为空——预算钩子整体短路，文本请求免费通行" },
  image: { variant: "imageKill", explain: "生图计量裸接线——不配积分流（validate 放行的最小形态；配额仍按默认 dailyLimit=10 在，但结算永远变不成积分），普通生图免费通行" },
  // A5/PPT/普通生图共用同一个计费面（生图配额 settle 的积分流）——流级故障
  // 不存在「只打 A5 不打 PPT」的形态，两路演示用同一个流名事故；驱动仍按各自
  // 真实协议走，路径级断裂（metered 头、回执、pilotUser 钩子预留）各自可抓。
  a5: { variant: "streamTypo", explain: "积分流名写错一个字——生图家族计费事件消失，请求照常（A5/PPT/普通生图共用此计费面）" },
  ppt: { variant: "streamTypo", explain: "积分流名写错一个字——生图家族计费事件消失，请求照常（A5/PPT/普通生图共用此计费面）" },
};

function out(line) {
  if (!jsonMode) process.stdout.write(line + "\n");
}

async function redisPreflight() {
  const { RedisClient } = await import("../../../services/image-quota/src/index.ts");
  const client = new RedisClient({ url: redisUrl });
  try {
    await client.ping();
  } catch (error) {
    console.error(`✗ 连不上 Redis（${redisUrl}）：${error.message}`);
    console.error("  计费门禁需要一个真实 Redis（配额 Lua 与积分流的真实性靠它）。任选其一：");
    console.error("    brew install redis && redis-server --daemonize yes");
    console.error("    docker run -d --rm -p 6379:6379 redis:7-alpine");
    console.error("  或用 --redis / YX_GATE_REDIS_URL 指向已有实例。");
    process.exit(1);
  } finally {
    await client.close().catch(() => {});
  }
}

async function pythonPreflight() {
  const { spawnSync } = await import("node:child_process");
  const probe = spawnSync("python3", ["-I", "-B", "-c", "import sys; print(sys.version_info[:2])"], { encoding: "utf8" });
  if (probe.status !== 0) {
    console.error("✗ 需要 python3（驱动真实的 yanxue_guard 计量钩子）。");
    process.exit(1);
  }
}

async function runOnce(variant, { onlyPaths = null } = {}) {
  const h = await bootHarness(variant, { redisUrl });
  const report = { variant, paths: {}, ok: true };
  try {
    for (const pathDef of PATHS) {
      if (onlyPaths && !onlyPaths.includes(pathDef.key)) continue;
      const drive = await DRIVERS[pathDef.drive](h);
      const result = await assertPath(h, pathDef, drive);
      report.paths[pathDef.key] = {
        label: pathDef.label,
        http: drive.response?.status ?? "无响应",
        problems: result.problems,
        ok: result.problems.length === 0,
      };
      if (result.problems.length) report.ok = false;
    }
  } finally {
    await cleanup(h);
    await h.close();
  }
  return report;
}

async function cleanup(h) {
  // 只删本次 run 自己的键：密钥/用户/幂等键全部按 run 随机化，扫描后按指纹过滤。
  // 注意不能整前缀盲删——共享 Redis 上可能有别的门禁并行在跑。
  try {
    const { createHash } = await import("node:crypto");
    const sha = (v) => createHash("sha256").update(v).digest("hex");
    const ownHashes = new Set([sha(h.keys.pilotKey), sha(h.keys.plainKey)]);
    const ownPilotScope = sha(h.pilotUser);
    const ownKeys = [];
    const scanAll = async (pattern) => {
      const found = [];
      let cursor = "0";
      do {
        const reply = await h.redis.command(["SCAN", cursor, "MATCH", pattern, "COUNT", 200]);
        if (Array.isArray(reply) && Array.isArray(reply[1])) {
          for (const key of reply[1]) found.push(String(key));
        }
        cursor = String(Array.isArray(reply) ? reply[0] : "0");
      } while (cursor !== "0");
      return found;
    };
    for (const key of await scanAll("yx:imgq:*")) {
      if ([...ownHashes].some((hash) => key.includes(hash))) ownKeys.push(key);
    }
    for (const key of await scanAll("yx:ppt-paid:*")) {
      if (key.includes(`window:${ownPilotScope}`)) ownKeys.push(key);
    }
    for (const key of await scanAll("yx:student-a5-paid:*")) {
      if (key.includes(`window:${ownPilotScope}`)) ownKeys.push(key);
    }
    // 回执键名是本 run 随机 attempt 派生的 64 位摘要，无法按指纹归属——
    // 但它们有 7 天 TTL 且互不碰撞，留着不影响判定；窗口键按上面指纹删。
    // 积分流：逐个删掉本 run 的条目（idem 摘要前缀随机，用 XDEL）。
    for (const streamName of new Set([STREAM_KEY, "yx:credits:image-typo-demo"])) {
      const entries = await h.redis.command(["XRANGE", streamName, "-", "+"]).catch(() => []);
      if (!Array.isArray(entries)) continue;
      let removed = 0;
      for (const [id, fields] of entries) {
        const flat = Array.isArray(fields) ? fields.flat(Infinity).map(String) : [];
        const hashIdx = flat.indexOf("hash");
        if (hashIdx >= 0 && ownHashes.has(flat[hashIdx + 1])) {
          await h.redis.command(["XDEL", streamName, id]).catch(() => 0);
          removed += 1;
        }
      }
      const remaining = await h.redis.command(["XLEN", streamName]).catch(() => 0);
      if (removed > 0 && Number(remaining) === 0) await h.redis.command(["DEL", streamName]).catch(() => 0);
    }
    if (ownKeys.length) await h.redis.command(["DEL", ...ownKeys]);
  } catch { /* 清理失败不影响判定 */ }
}

function printReport(report) {
  for (const [key, info] of Object.entries(report.paths)) {
    if (info.ok) {
      out(`  ✔ ${info.label}（${key}）：HTTP ${info.http}，预留+结算证据齐全`);
    } else {
      out(`  ✘ ${info.label}（${key}）：HTTP ${info.http}`);
      for (const problem of info.problems) out(`      - ${problem}`);
    }
  }
}

async function gatePass() {
  out("── 计费门禁：全开链路冒烟");
  const report = await runOnce("full");
  printReport(report);
  if (jsonMode) console.log(JSON.stringify(report, null, 2));
  if (report.ok) {
    out("GATE PASS：四条计费路径的预留与结算证据齐全");
    return 0;
  }
  out("GATE FAIL：至少一条路径未通过——逐条看上面的问题清单（计量缺失/请求被上游前拦截都算失败）");
  return 1;
}

async function gateDemo(pathKey) {
  const demo = KILL_VARIANTS[pathKey];
  if (!demo) {
    console.error(`未知的 --demo-kill 路径：${pathKey}（可选 ${Object.keys(KILL_VARIANTS).join("/")}）`);
    return 2;
  }
  out(`── 关断演示 [${pathKey}]：${demo.explain}`);
  // 只驱动目标路径：关断是按路径的事故形态，其他路径在此配置下不一定还能通行
  // （例如裸接线没有 A5/PPT 试点配置，那两条路径根本不存在，而不是「计量被关」）。
  const report = await runOnce(demo.variant, { onlyPaths: [pathKey] });
  printReport(report);
  if (jsonMode) console.log(JSON.stringify(report, null, 2));
  const target = report.paths[pathKey];
  if (!target) {
    console.error("内部错误：目标路径未执行");
    return 1;
  }
  // 演示成功 = 门禁在目标路径上失败（抓到了计量缺失）。
  if (!target.ok) {
    out(`DEMO OK：${pathKey} 路径的计量被关断后，门禁如实失败——该路径的关断演示成立`);
    return 0;
  }
  out(`DEMO FAIL：${pathKey} 计量已关断但门禁仍然通过——门禁本身失效！`);
  return 1;
}

await redisPreflight();
await pythonPreflight();

if (selftest) {
  let failures = 0;
  const pass = await gatePass();
  if (pass !== 0) failures += 1;
  for (const key of Object.keys(KILL_VARIANTS)) {
    const code = await gateDemo(key);
    if (code !== 0) failures += 1;
  }
  out(failures === 0 ? "SELFTEST PASS：全开通过，四路关断全部被门禁抓到" : `SELFTEST FAIL（${failures} 段）`);
  process.exit(failures === 0 ? 0 : 1);
}
if (demoKill) {
  process.exit(await gateDemo(demoKill));
}
process.exit(await gatePass());
