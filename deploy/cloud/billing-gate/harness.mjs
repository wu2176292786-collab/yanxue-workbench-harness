// 计费门禁的链路装配：mock 上游 + LiteLLM 替身（真实钩子）+ 预算替身 +
// 真实 gateway-front + 真实 Redis。
//
// 每个 boot 都是一次「按生产 compose 的 env 接线」——gateway 侧配置走真实的
// loadFrontConfig 解析与校验，唯一的测试缝合是收据根目录的重定向（生产校验
// 要求固定路径 /var/lib/yx-*-receipts，门禁用临时目录替换；这只影响文件落点，
// 不影响计量语义）。

import { spawn } from "node:child_process";
import { createHash, createHmac, randomInt, randomUUID } from "node:crypto";
import { mkdtemp, mkdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { crc32, deflateSync } from "node:zlib";

import { createMockUpstream } from "./mock-upstream.mjs";
import { createMockBudget } from "./mock-budget.mjs";

const here = fileURLToPath(new URL(".", import.meta.url));
const repoRoot = join(here, "..", "..", "..");

export const PILOT_USER = "u_gate_pilot";
export const PLAIN_USER = "u_gate_plain";
export const STREAM_KEY = "yx:credits:image"; // 生产规范名，故意不写变量替身

export const sha256 = (value) => createHash("sha256").update(value).digest("hex");

/** 网关只采纳 /^req_[A-Za-z0-9]{26}$/ 的请求号，其余一概自造——驱动必须发合规号。 */
export function gateRequestId() {
  const alphabet = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
  let id = "";
  for (let i = 0; i < 26; i += 1) id += alphabet[randomInt(alphabet.length)];
  return `req_${id}`;
}

const listen = (server) =>
  new Promise((resolve) => server.listen(0, "127.0.0.1", () => resolve(`http://127.0.0.1:${server.address().port}`)));

export function idemRedisKey(day, userKeyHash, idempotencyKey) {
  // 与 services/image-quota/src/quota.ts 的 quotaKeys 同款拼法（测试断言用，
  // 不改变任何生产行为）。
  const safeIdem = idempotencyKey.slice(0, 64).replace(/[^A-Za-z0-9_.:-]/g, "_");
  const digest = sha256(idempotencyKey).slice(0, 10);
  return `yx:imgq:${day}:${userKeyHash}:idem:${safeIdem}:${digest}`;
}

export function shanghaiDay(date = new Date()) {
  const shifted = new Date(date.getTime() + 8 * 3600_000);
  return shifted.toISOString().slice(0, 10);
}

export function receiptIdentify(namespace, pilotUser, attempt) {
  return sha256(JSON.stringify([`yx-paid-${namespace}-v1`, sha256(pilotUser), attempt]));
}

function spawnShim() {
  const child = spawn("python3", ["-I", "-B", join(here, "litellm-shim.py")], {
    stdio: ["pipe", "pipe", "pipe"],
    env: { ...process.env, YX_GATE_GUARD_PATH: join(repoRoot, "deploy", "gateway", "hooks", "yanxue_guard.py") },
  });
  child.stderr.setEncoding("utf8");
  let stderrBuf = "";
  child.stderr.on("data", (chunk) => { stderrBuf += chunk; });
  const lines = [];
  const waiters = [];
  child.stdout.setEncoding("utf8");
  let buf = "";
  child.stdout.on("data", (chunk) => {
    buf += chunk;
    for (;;) {
      const at = buf.indexOf("\n");
      if (at < 0) break;
      const line = buf.slice(0, at).trim();
      buf = buf.slice(at + 1);
      if (!line) continue;
      try {
        const parsed = JSON.parse(line);
        if (waiters.length) waiters.shift()(parsed);
        else lines.push(parsed);
      } catch { /* ignore */ }
    }
  });
  function nextLine(timeoutMs = 5000) {
    if (lines.length) return Promise.resolve(lines.shift());
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error(`shim reply timeout; stderr: ${stderrBuf.slice(-400)}`)), timeoutMs);
      waiters.push((value) => { clearTimeout(timer); resolve(value); });
    });
  }
  return {
    async command(payload) {
      child.stdin.write(JSON.stringify(payload) + "\n");
      return nextLine();
    },
    stderr: () => stderrBuf,
    async close() {
      try { child.stdin.end(); } catch { /* ignore */ }
      child.kill("SIGTERM");
      await new Promise((resolve) => { child.once("exit", resolve); setTimeout(resolve, 1500).unref?.(); });
    },
  };
}

/**
 * bootHarness(variant)
 * variant:
 *   full            生产试点全接线（计量全开：文本预算钩子 + 生图配额/积分流 + A5/PPT 回执）
 *   textKill        同 full，但 LiteLLM 侧预算令牌为空（钩子短路，文本不再预留）
 *   imageKill       没有任何计量接线的裸配置（不配积分流、不配试点——validate 放行的
 *                   最小形态；配额按默认 dailyLimit=10 仍在，但结算变不成积分）——普通生图免费通行
 *   streamTypo      同 full，但积分流名写错一个字（生图家族计费事件消失，请求照常）
 */
export async function bootHarness(variant, { redisUrl } = {}) {
  const runId = randomUUID().replaceAll("-", "").slice(0, 12);
  const masterKey = `sk-gate-master-${runId}`;
  const pilotKey = `sk-gate-pilot-${runId}`;
  const plainKey = `sk-gate-plain-${runId}`;
  const budgetToken = `gate-budget-${runId}`;
  const a5Secret = randomUUID().replaceAll("-", "") + randomUUID().replaceAll("-", "");
  // 试点用户按 run 随机化：回执窗口键（7 天 TTL）与回执摘要都按它派生，
  // 固定值会让共享 Redis 上的并发/累积运行互相污染甚至撞 maxClaims 上限。
  const pilotUser = `u_gate_pilot_${runId}`;

  const upstream = createMockUpstream();
  const upstreamBase = await upstream.listen();
  const budget = createMockBudget(budgetToken);
  const budgetBase = await budget.listen();

  const shim = spawnShim();
  const shimReply = await shim.command({
    op: "serve",
    port: 0,
    upstreamBase,
    keys: {
      [pilotKey]: { userId: pilotUser },
      [plainKey]: { userId: PLAIN_USER },
    },
    masterKey,
    budgetUrl: variant === "textKill" ? "" : budgetBase,
    budgetToken: variant === "textKill" ? "" : budgetToken,
    textModels: ["MiniMax-M3.1-Flash"],
    imageModels: ["gpt-image-2.6-flare", "gpt-image-2.6-sunburst"],
  });
  if (!shimReply.ok) throw new Error(`shim boot failed: ${JSON.stringify(shimReply)} ${shim.stderr()}`);
  const shimBase = `http://127.0.0.1:${shimReply.port}`;

  const { loadFrontConfig } = await import(join(repoRoot, "services", "gateway-front", "src", "config.ts"));
  const { createGatewayFront } = await import(join(repoRoot, "services", "gateway-front", "src", "app.ts"));
  const { RedisClient } = await import(join(repoRoot, "services", "image-quota", "src", "index.ts"));

  const streamTypoed = variant === "streamTypo" ? "yx:credits:image-typo-demo" : STREAM_KEY;
  const baseEnv = {
    YX_LITELLM_URL: shimBase,
    LITELLM_MASTER_KEY: masterKey,
    YX_TEXT_MODEL_IDS: "MiniMax-M3.1-Flash",
    YX_IMAGE_MODEL_IDS: "gpt-image-2.6-flare,gpt-image-2.6-sunburst",
    YX_REDIS_URL: redisUrl,
  };
  let env;
  if (variant === "imageKill") {
    // 裸配置：不设配额开关、不设积分流、不设试点——validate 放行的最小形态。
    // 注意「不设配额开关」不等于「没有配额」：quotaSettings 在此形态给出默认
    // dailyLimit=10 的配额，照常在 Redis 里 reserved→committed；消失的只是
    // creditEvents——结算永远变不成积分。这正是事故形态：请求通行、计量全无。
    env = { ...baseEnv };
  } else {
    env = {
      ...baseEnv,
      YX_IMAGE_QUOTA_ENABLED: "0",
      YX_CREDITS_IMAGE_STREAM: streamTypoed,
      YX_PPT_IMAGE_METER_ONLY: "1",
      YX_PPT_BATCH_PILOT_USER_ID: pilotUser,
      YX_PPT_BATCH_RECEIPTS_ROOT: "/var/lib/yx-ppt-receipts",
      YX_PPT_BATCH_DISABLE_DISK_GUARD: "1",
      YX_STUDENT_A5_PILOT_USER_ID: pilotUser,
      YX_STUDENT_A5_RECEIPTS_ROOT: "/var/lib/yx-a5-receipts",
      YX_STUDENT_A5_DISPATCH_SECRET: a5Secret,
    };
  }
  const config = loadFrontConfig(env);

  // 测试缝合：收据根目录重定向到临时目录（loadFrontConfig 的校验已在上方真实跑过，
  // 这里只换落点）。生产上这两个目录是独立持久卷；门禁不往 /var/lib 写。
  // 同时摘掉磁盘水位守卫：守卫按 scratch 所在文件系统（TMPDIR）判断，要求
  // ≥15.06GiB 空闲——CI runner / 小盘机器会让 A5 claim 直接返回 202 不发上游，
  // 门禁崩在超时。守卫语义是保护生产共享卷，对临时目录没有意义；
  // PPT 侧本来就有 YX_PPT_BATCH_DISABLE_DISK_GUARD=1 关掉同一道守卫。
  const scratch = await mkdtemp(join(tmpdir(), `yx-billing-gate-${runId}-`));
  if (config.pptRecovery) {
    const root = join(scratch, "ppt-receipts");
    await mkdir(root, { recursive: true });
    config.pptRecovery.root = root;
  }
  if (config.studentA5Recovery) {
    const root = join(scratch, "a5-receipts");
    await mkdir(root, { recursive: true });
    config.studentA5Recovery.root = root;
    delete config.studentA5Recovery.minFreeBytes;
  }

  const front = createGatewayFront(config, { logger: () => {} });
  const frontBase = await listen(front.server);
  const redis = new RedisClient({ url: redisUrl });
  await redis.ping();

  const closed = [];
  async function close() {
    if (closed.length) return;
    closed.push(true);
    await front.close().catch(() => {});
    await shim.close().catch(() => {});
    await upstream.close().catch(() => {});
    await budget.close().catch(() => {});
    await redis.close().catch(() => {});
  }

  return {
    variant,
    runId,
    scratch,
    pilotUser,
    keys: { masterKey, pilotKey, plainKey },
    secrets: { budgetToken, a5Secret },
    bases: { upstreamBase, budgetBase, shimBase, frontBase },
    upstream,
    budget,
    redis,
    frontBaseUrl: frontBase,
    close,
  };
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

export async function waitFor(check, { timeoutMs = 3000, intervalMs = 25, label = "condition" } = {}) {
  const deadline = Date.now() + timeoutMs;
  let last;
  while (Date.now() < deadline) {
    last = await check();
    if (last) return last;
    await sleep(intervalMs);
  }
  throw new Error(`timeout waiting for ${label}`);
}

export async function readIdemRedis(redis, key) {
  const raw = await redis.command(["HGETALL", key]);
  const flat = Array.isArray(raw) ? raw.flat(Infinity).map(String) : [];
  const map = {};
  for (let i = 0; i + 1 < flat.length; i += 2) map[flat[i]] = flat[i + 1];
  return map;
}

/** 上游被闸门挂起期间的计量快照：此刻「已预留、未结算」必须是唯一状态。 */
async function midSnapshot(h, key, idempotencyKey) {
  const snap = { at: Date.now() };
  if (idempotencyKey) {
    const idemKey = idemRedisKey(shanghaiDay(), sha256(key), idempotencyKey);
    snap.idemKey = idemKey;
    snap.idem = await readIdemRedis(h.redis, idemKey).catch(() => ({}));
  }
  snap.journalLength = h.budget.journal.length;
  return snap;
}

function a5Body(size = "1024x1536") {
  return Buffer.from(JSON.stringify({
    model: "gpt-image-2.6-flare",
    n: 1,
    size,
    prompt: "计费门禁无字插画",
    response_format: "b64_json",
  }));
}

export function a5DispatchMac(secret, key, attempt, stamp, body) {
  return createHmac("sha256", secret)
    .update(JSON.stringify(["student-a5-dispatch-v1", "/v1/handbook-a5/paid-generate", sha256(key), attempt, stamp, sha256(body)]))
    .digest("hex");
}

export function pngInput(width = 640, height = 360) {
  // 上传给编辑接口的输入图：内容无所谓，合法 PNG 即可。
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8;
  ihdr[9] = 2;
  const chunk = (name, value) => {
    const label = Buffer.from(name);
    const size = Buffer.alloc(4);
    size.writeUInt32BE(value.length);
    const sum = Buffer.alloc(4);
    sum.writeUInt32BE(crc32(Buffer.concat([label, value])));
    return Buffer.concat([size, label, value, sum]);
  };
  const raw = Buffer.alloc((width * 3 + 1) * height);
  return Buffer.concat([
    Buffer.from("89504e470d0a1a0a", "hex"),
    chunk("IHDR", ihdr),
    chunk("IDAT", deflateSync(raw)),
    chunk("IEND", Buffer.alloc(0)),
  ]);
}

/**
 * 驱动核心：挂起上游 → 发请求 → 竞速等待「上游收到」或「响应先回来」。
 *
 * 上游前 fail-closed（预留被拒 402、配额耗尽、回执窗口 claim 202、试点配置
 * 缺失 404/503）时请求根本到不了上游：那种情况下等命中只会超时，而且超时的
 * 报错会把「该路径请求被拒」伪装成门禁自身的 bug。竞速后：
 *  - 上游命中：正常走 midState 快照（先预留后放行的构造性证明）；
 *  - 响应先到/谁都没到：放行闸门、收回响应，标 upstreamMissed，
 *    由断言层按「请求在上游之前被拒绝」记录为该路径的问题，其余路径照常评估。
 */
async function driveCore(h, tag, key, idempotencyKey, start) {
  h.upstream.armHold(tag);
  const hitsBefore = h.upstream.hitCount();
  const pending = start();
  let hit = false;
  let response = null;
  await Promise.race([
    (async () => {
      await waitFor(() => h.upstream.hitCount() > hitsBefore, { label: `${tag} upstream hit` });
      hit = true;
    })().catch(() => {}),
    (async () => { response = await pending; })().catch(() => {}),
  ]);
  if (hit) {
    await sleep(50); // 给钩子 settle 竞速窗口外的预留落账时间
    const midState = await midSnapshot(h, key, idempotencyKey);
    h.upstream.releaseHold(tag);
    const finalResponse = response ?? await pending.catch(() => null);
    const body = finalResponse ? await finalResponse.text().catch(() => "") : "";
    return { midState, response: finalResponse, body, upstreamMissed: false };
  }
  h.upstream.releaseHold(tag);
  const finalResponse = response ?? await pending.catch(() => null);
  const body = finalResponse ? await finalResponse.text().catch(() => "") : "";
  return { midState: null, response: finalResponse, body, upstreamMissed: true };
}

export async function driveText(h) {
  const key = h.keys.plainKey;
  const reqId = gateRequestId();
  const result = await driveCore(h, "text", key, null, () => fetch(`${h.frontBaseUrl}/v1/chat/completions`, {
    method: "POST",
    headers: { authorization: `Bearer ${key}`, "content-type": "application/json", "x-request-id": reqId },
    body: JSON.stringify({ model: "MiniMax-M3.1-Flash", messages: [{ role: "user", content: "ping" }], max_tokens: 8 }),
  }));
  return { ...result, reqId, key };
}

export async function driveImage(h) {
  const key = h.keys.plainKey;
  const reqId = gateRequestId();
  const result = await driveCore(h, "image", key, reqId, () => fetch(`${h.frontBaseUrl}/v1/images/generations`, {
    method: "POST",
    headers: { authorization: `Bearer ${key}`, "content-type": "application/json", "x-request-id": reqId },
    body: JSON.stringify({ model: "gpt-image-2.6-flare", prompt: "billing gate probe", n: 2, size: "1024x1024" }),
  }));
  return { ...result, reqId, key, idempotencyKey: reqId };
}

export async function driveA5(h) {
  const key = h.keys.pilotKey;
  const attempt = sha256(`a5-${h.runId}`);
  const body = a5Body();
  const stamp = String(Math.floor(Date.now() / 1000));
  const signature = a5DispatchMac(h.secrets.a5Secret, key, attempt, stamp, body);
  const result = await driveCore(h, "a5", key, attempt, () => fetch(`${h.frontBaseUrl}/v1/handbook-a5/paid-generate`, {
    method: "POST",
    headers: {
      authorization: `Bearer ${key}`,
      "content-type": "application/json",
      "idempotency-key": attempt,
      "x-yx-a5-time": stamp,
      "x-yx-a5-dispatch": signature,
    },
    body,
  }));
  return { ...result, attempt, key, idempotencyKey: attempt };
}

export async function drivePpt(h) {
  const key = h.keys.pilotKey;
  const attempt = sha256(`ppt-${h.runId}`);
  const form = new FormData();
  form.set("model", "gpt-image-2.6-sunburst");
  form.set("image", new Blob([pngInput()], { type: "image/png" }), "slide.png");
  const result = await driveCore(h, "ppt", key, attempt, () => fetch(`${h.frontBaseUrl}/v1/images/edits`, {
    method: "POST",
    headers: {
      authorization: `Bearer ${key}`,
      "x-yx-ppt-page": "v1",
      "x-yx-ppt-receipt": "v1",
      "idempotency-key": attempt,
    },
    body: form,
  }));
  return { ...result, attempt, key, idempotencyKey: attempt };
}
