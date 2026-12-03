/**
 * D13 长跑证据（TASK-3.4 硬验收）：
 *
 *   1. 通过 Spawner 反向代理保持 WebSocket 长连接（真实 M1 容器 + 契约替身各一条）；
 *   2. 通过代理持续消费 SSE，记录逐事件到达时间，证明未被缓冲；
 *   3. 全程真实计时，跑满 D13_DURATION_SECONDS（默认 1860 秒 = 31 分钟）。
 *
 * 运行：
 *   YX_DATABASE_URL='postgres://...' node scripts/d13-longrun.mjs
 *
 * 产出：m3-spawner/docs/deploy/evidence/d13-<时间戳>.json + stdout 进度。
 * 不调用模型、不产生费用；真实容器结束后销毁。Docker 不可用时该段记为 skipped，
 * 其余段照常跑完，报告按实际结果如实记录。
 */

import { createServer } from "node:net";
import { connect } from "node:net";
import { request as httpRequest } from "node:http";
import { createHash, randomBytes } from "node:crypto";
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { setTimeout as delay } from "node:timers/promises";

const { loadConfig } = await import("../src/config.ts");
const { createPool } = await import("../src/db.ts");
const { runMigrations } = await import("../src/migrate.ts");
const { createApp } = await import("../src/http/app.ts");
const { AuthService } = await import("../src/auth/service.ts");
const { InstanceManager } = await import("../src/instances/manager.ts");
const { InstanceProxy } = await import("../src/proxy/instance-proxy.ts");
const { MockVirtualKeyIssuer } = await import("../src/instances/key-issuer.ts");
const { DockerRuntime } = await import("../src/instances/docker-runtime.ts");
const { createInvite } = await import("../src/auth/invites.ts");
const { FakeRuntime } = await import("../test/helpers/fake-runtime.mjs");

const DURATION_SECONDS = Number(process.env.D13_DURATION_SECONDS ?? 1860);
const TENANT_SECRET = process.env.YX_TENANT_TOKEN_SECRET ?? "";
const SESSION_SECRET = process.env.YX_SESSION_SECRET ?? "";
const DATABASE_URL = process.env.YX_DATABASE_URL ?? "";
const IMAGE = process.env.YX_INSTANCE_IMAGE?.trim() || "yx-harness:m1";
const WS_GUID = "258EAFA5-E914-47DA-95CA-C5AB0DC85B11";
const startedAt = new Date();
const stamp = startedAt.toISOString().replace(/[:.]/g, "-");

if (!DATABASE_URL || TENANT_SECRET.length < 32 || SESSION_SECRET.length < 32) {
  console.error("需要 YX_DATABASE_URL / YX_TENANT_TOKEN_SECRET(≥32) / YX_SESSION_SECRET(≥32)");
  process.exit(2);
}

function log(line) {
  console.log(`[d13 ${new Date().toISOString()}] ${line}`);
}

function freePort() {
  return new Promise((resolve, reject) => {
    const server = createServer();
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      server.close(() => resolve(address.port));
    });
  });
}

function frame(opcode, payload) {
  const body = Buffer.from(payload ?? "");
  const mask = randomBytes(4);
  let header;
  if (body.length < 126) header = Buffer.from([0x80 | opcode, 0x80 | body.length]);
  else if (body.length < 65_536) {
    header = Buffer.alloc(4);
    header[0] = 0x80 | opcode;
    header[1] = 0x80 | 126;
    header.writeUInt16BE(body.length, 2);
  } else {
    header = Buffer.alloc(10);
    header[0] = 0x80 | opcode;
    header[1] = 0x80 | 127;
    header.writeBigUInt64BE(BigInt(body.length), 2);
  }
  const masked = Buffer.from(body.map((byte, index) => byte ^ mask[index % 4]));
  return Buffer.concat([header, mask, masked]);
}

function decodeFrames(buffer) {
  const frames = [];
  let offset = 0;
  while (buffer.length - offset >= 2) {
    const opcode = buffer[offset] & 0x0f;
    let length = buffer[offset + 1] & 0x7f;
    let cursor = offset + 2;
    if (length === 126) {
      if (buffer.length - cursor < 2) break;
      length = buffer.readUInt16BE(cursor);
      cursor += 2;
    } else if (length === 127) {
      if (buffer.length - cursor < 8) break;
      length = Number(buffer.readBigUInt64BE(cursor));
      cursor += 8;
    }
    const maskOffset = cursor;
    const masked = (buffer[offset + 1] & 0x80) !== 0;
    if (masked) cursor += 4;
    if (buffer.length - cursor < length) break;
    let payload = buffer.subarray(cursor, cursor + length);
    if (masked) {
      const mask = buffer.subarray(maskOffset, maskOffset + 4);
      payload = Buffer.from(payload.map((byte, index) => byte ^ mask[index % 4]));
    }
    frames.push({ opcode, payload });
    offset = cursor + length;
  }
  return { frames, rest: buffer.subarray(offset) };
}

/** 打开一条经代理的 WS，返回可观测句柄。 */
async function openProxiedWs({ appPort, authority, sessionCookie, pingEveryMs }) {
  const socket = connect(appPort, "127.0.0.1");
  await new Promise((resolve, reject) => {
    socket.once("connect", resolve);
    socket.once("error", reject);
  });
  const key = randomBytes(16).toString("base64");
  socket.write(
    [
      "GET /api/remote.mux HTTP/1.1",
      `Host: ${authority}`,
      "Upgrade: websocket",
      "Connection: Upgrade",
      `Sec-WebSocket-Key: ${key}`,
      "Sec-WebSocket-Version: 13",
      `Origin: http://${authority}`,
      `Cookie: ${sessionCookie}`,
      "",
      "",
    ].join("\r\n"),
  );

  let buffer = Buffer.alloc(0);
  const state = {
    connectedAt: null,
    closedAt: null,
    closeCode: null,
    error: null,
    pingsSent: 0,
    pongs: 0,
    pingsFromServer: 0,
    textFrames: 0,
    lastPongAt: null,
  };
  await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error("WS 握手超时")), 10_000);
    const onData = (chunk) => {
      buffer = Buffer.concat([buffer, chunk]);
      const end = buffer.indexOf("\r\n\r\n");
      if (end < 0) return;
      clearTimeout(timer);
      socket.off("data", onData);
      const head = buffer.subarray(0, end).toString("utf8");
      buffer = buffer.subarray(end + 4);
      if (!head.startsWith("HTTP/1.1 101")) {
        reject(new Error(`WS 握手失败：${head.split("\r\n")[0]}`));
        return;
      }
      const accept = head.match(/sec-websocket-accept:\s*(\S+)/i)?.[1];
      const expected = createHash("sha1").update(`${key}${WS_GUID}`).digest("base64");
      if (accept !== expected) {
        reject(new Error("Sec-WebSocket-Accept 不匹配"));
        return;
      }
      state.connectedAt = Date.now();
      resolve();
    };
    socket.on("data", onData);
    socket.once("error", reject);
  });

  socket.on("data", (chunk) => {
    buffer = Buffer.concat([buffer, chunk]);
    const parsed = decodeFrames(buffer);
    buffer = parsed.rest;
    for (const item of parsed.frames) {
      if (item.opcode === 0xa) {
        state.pongs += 1;
        state.lastPongAt = Date.now();
      } else if (item.opcode === 0x9) {
        // dsh 的 WS 心跳会 ping 客户端；不自动回 pong 会在 ~6s 被判定失联而 terminate。
        state.pingsFromServer += 1;
        if (!socket.destroyed) socket.write(frame(0xa, item.payload));
      } else if (item.opcode === 0x1) {
        state.textFrames += 1;
      } else if (item.opcode === 0x8) {
        state.closeCode = item.payload.length >= 2 ? item.payload.readUInt16BE(0) : 0;
        state.closedAt = Date.now();
      }
    }
  });
  socket.on("close", () => {
    if (!state.closedAt) state.closedAt = Date.now();
  });
  socket.on("error", (error) => {
    state.error = error.code ?? error.message;
    if (!state.closedAt) state.closedAt = Date.now();
  });

  const pinger = setInterval(() => {
    if (socket.destroyed) return;
    state.pingsSent += 1;
    socket.write(frame(0x9, `d13-${state.pingsSent}`));
  }, pingEveryMs);
  pinger.unref();

  return {
    state,
    close() {
      clearInterval(pinger);
      if (!socket.destroyed) socket.end(frame(0x8, Buffer.from([0x03, 0xe8])));
      socket.destroy();
    },
  };
}

/** 经代理持续消费 SSE，记录到达时间。 */
async function openProxiedSse({ appPort, authority, sessionCookie }) {
  const arrivals = [];
  const state = { status: 0, error: null, endedAt: null, firstAt: null };
  let aborted = false;
  const req = httpRequest({
    host: "127.0.0.1",
    port: appPort,
    method: "GET",
    path: "/events?interval=1000",
    headers: { host: authority, cookie: sessionCookie },
  });
  req.on("response", (res) => {
    state.status = res.statusCode ?? 0;
    res.on("data", (chunk) => {
      for (const line of chunk.toString("utf8").split("\n")) {
        if (!line.startsWith("data:")) continue;
        const now = Date.now();
        if (state.firstAt === null) state.firstAt = now;
        arrivals.push(now);
      }
    });
    res.on("end", () => {
      state.endedAt = Date.now();
    });
  });
  req.on("error", (error) => {
    if (!aborted) state.error = error.code ?? error.message;
  });
  req.end();
  return {
    state,
    arrivals,
    close() {
      aborted = true;
      req.destroy();
    },
  };
}

async function register(baseUrl, pool, name) {
  const invite = await createInvite(pool, { note: `d13 ${name}` });
  const response = await fetch(`${baseUrl}/api/auth/register`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ inviteCode: invite.code, username: name, password: "d13-pass-2026" }),
  });
  if (response.status !== 201) throw new Error(`注册失败 ${response.status}`);
  const cookie = response.headers.getSetCookie()[0].split(";")[0];
  const body = await response.json();
  const ensured = await fetch(`${baseUrl}/api/instances/ensure`, {
    method: "POST",
    headers: { cookie, "content-type": "application/json" },
    body: "{}",
  });
  if (ensured.status !== 200) throw new Error(`实例创建失败 ${ensured.status}: ${await ensured.text()}`);
  const outcome = await ensured.json();
  return {
    cookie,
    userId: body.user.id,
    tenantId: body.user.tenantId,
    instanceId: outcome.instance.id,
    host: outcome.instance.host,
  };
}

function baseEnv(port, extra = {}) {
  return {
    YX_DATABASE_URL: DATABASE_URL,
    YX_PUBLIC_BASE_URL: `http://127.0.0.1:${port}`,
    YX_SESSION_SECRET: SESSION_SECRET,
    YX_TENANT_TOKEN_SECRET: TENANT_SECRET,
    YX_COOKIE_SECURE: "false",
    YX_GATEWAY_MODE: "mock",
    YX_INSTANCE_ENDPOINT_MODE: "published",
    YX_INSTANCE_DOMAIN: "instances.localhost",
    YX_INSTANCE_PUBLIC_PORT: String(port),
    YX_MAX_INSTANCES: "10",
    YX_PREWARM_SIZE: "0",
    YX_INSTANCE_START_TIMEOUT_MS: "120000",
    YX_INSTANCE_HEALTH_POLL_MS: "250",
    YX_INSTANCE_QUEUE_WAIT_SECONDS: "30",
    ...extra,
  };
}

async function main() {
  const pool = createPool({ databaseUrl: DATABASE_URL });
  await runMigrations(pool);
  await pool.query("TRUNCATE audit_log, sessions, invites, instances, users RESTART IDENTITY CASCADE");

  const report = {
    task: "TASK-3.4 D13",
    startedAt: startedAt.toISOString(),
    plannedDurationSeconds: DURATION_SECONDS,
    fakeStack: null,
    realStack: null,
    verdict: null,
  };

  // ── 栈 1：契约替身（SSE + WS，确定性强，proxy 路径与真实一致） ──
  const fakePort = await freePort();
  const fakeConfig = loadConfig(baseEnv(fakePort));
  const fakeRuntime = new FakeRuntime();
  const fakeManager = new InstanceManager({
    config: fakeConfig,
    pool,
    runtime: fakeRuntime,
    keys: new MockVirtualKeyIssuer(),
    autoReaper: false,
    logger: (line) => log(`fake-manager ${line}`),
  });
  await fakeManager.start();
  const fakeAuth = new AuthService(pool, fakeConfig);
  const fakeProxy = new InstanceProxy({
    config: fakeConfig,
    pool,
    auth: fakeAuth,
    manager: fakeManager,
    logger: (line) => log(`fake-proxy ${line}`),
  });
  const fakeApp = createApp({ config: fakeConfig, pool, auth: fakeAuth, instances: fakeManager, proxy: fakeProxy });
  await new Promise((resolve) => fakeApp.server.listen(fakePort, "127.0.0.1", resolve));
  const fakeBase = `http://127.0.0.1:${fakePort}`;
  const fakeUser = await register(fakeBase, pool, "d13_fake");
  report.fakeStack = { port: fakePort, host: fakeUser.host, instanceId: fakeUser.instanceId };
  log(`fake stack ready port=${fakePort} host=${fakeUser.host}`);

  const fakeWs = await openProxiedWs({
    appPort: fakePort,
    authority: `${fakeUser.host}:${fakePort}`,
    sessionCookie: fakeUser.cookie,
    pingEveryMs: 10_000,
  });
  const sse = await openProxiedSse({ appPort: fakePort, authority: `${fakeUser.host}:${fakePort}`, sessionCookie: fakeUser.cookie });

  // ── 栈 2：真实 M1 容器（WS 长连接；Docker 不可用则如实记 skipped） ──
  let realApp = null;
  let realManager = null;
  let realRuntime = null;
  let realUser = null;
  let realWs = null;
  try {
    const realPort = await freePort();
    const realConfig = loadConfig(baseEnv(realPort, { YX_INSTANCE_IMAGE: IMAGE }));
    realRuntime = new DockerRuntime({
      endpointMode: "published",
      network: "",
      publishHost: "127.0.0.1",
      memoryMb: 768,
      pidsLimit: 256,
    });
    await realRuntime.ping();
    realManager = new InstanceManager({
      config: realConfig,
      pool,
      runtime: realRuntime,
      keys: new MockVirtualKeyIssuer(),
      autoReaper: false,
      logger: (line) => log(`real-manager ${line}`),
    });
    await realManager.start();
    const realAuth = new AuthService(pool, realConfig);
    const realProxy = new InstanceProxy({
      config: realConfig,
      pool,
      auth: realAuth,
      manager: realManager,
      logger: (line) => log(`real-proxy ${line}`),
    });
    realApp = createApp({ config: realConfig, pool, auth: realAuth, instances: realManager, proxy: realProxy });
    await new Promise((resolve) => realApp.server.listen(realPort, "127.0.0.1", resolve));
    const realBase = `http://127.0.0.1:${realPort}`;
    realUser = await register(realBase, pool, "d13_real");
    log(`real stack ready port=${realPort} host=${realUser.host} instance=${realUser.instanceId}`);
    realWs = await openProxiedWs({
      appPort: realPort,
      authority: `${realUser.host}:${realPort}`,
      sessionCookie: realUser.cookie,
      pingEveryMs: 15_000,
    });
    log("real WS 101 established through proxy");
  } catch (error) {
    report.realStack = { status: "skipped", error: error instanceof Error ? error.message : String(error) };
    log(`real stack unavailable: ${report.realStack.error}`);
  }

  const endAt = Date.now() + DURATION_SECONDS * 1000;
  log(`long run begins, will end at ${new Date(endAt).toISOString()}`);
  const samples = [];
  while (Date.now() < endAt) {
    const wait = Math.min(60_000, endAt - Date.now());
    await delay(wait);
    const sample = {
      at: new Date().toISOString(),
      elapsedSeconds: Math.round((Date.now() - startedAt.getTime()) / 1000),
      fakeWs: fakeWs.state.closedAt ? "closed" : "open",
      fakePongs: fakeWs.state.pongs,
      realWs: realWs ? (realWs.state.closedAt ? "closed" : "open") : "n/a",
      realPongs: realWs ? realWs.state.pongs : null,
      sseEvents: sse.arrivals.length,
    };
    samples.push(sample);
    log(JSON.stringify(sample));
  }

  // ── 汇总 ──
  const gaps = [];
  for (let i = 1; i < sse.arrivals.length; i += 1) gaps.push(sse.arrivals[i] - sse.arrivals[i - 1]);
  const sorted = [...gaps].sort((a, b) => a - b);
  const percentile = (p) => (sorted.length ? sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * p))] : null);
  const sseSummary = {
    status: sse.state.status,
    error: sse.state.error,
    events: sse.arrivals.length,
    firstEventAfterMs: sse.state.firstAt ? sse.state.firstAt - startedAt.getTime() : null,
    durationSeconds: sse.arrivals.length > 1 ? (sse.arrivals.at(-1) - sse.arrivals[0]) / 1000 : 0,
    gapMs: { min: sorted[0] ?? null, p50: percentile(0.5), p95: percentile(0.95), p99: percentile(0.99), max: sorted.at(-1) ?? null },
    bufferedBurst: gaps.filter((gap) => gap < 100).length,
    endedEarly: sse.state.endedAt !== null,
  };

  const wsSummary = (state) => ({
    connectedAt: state.connectedAt ? new Date(state.connectedAt).toISOString() : null,
    connectedSeconds: state.connectedAt ? ((state.closedAt ?? Date.now()) - state.connectedAt) / 1000 : 0,
    closedAt: state.closedAt ? new Date(state.closedAt).toISOString() : null,
    closeCode: state.closeCode,
    error: state.error,
    pingsSent: state.pingsSent,
    pongs: state.pongs,
    pingsFromServer: state.pingsFromServer,
    textFrames: state.textFrames,
    aliveAtEnd: state.connectedAt !== null && state.closedAt === null,
  });

  report.fakeStack.ws = wsSummary(fakeWs.state);
  report.fakeStack.sse = sseSummary;
  if (realWs && realUser) {
    report.realStack = {
      status: "ran",
      image: IMAGE,
      host: realUser.host,
      instanceId: realUser.instanceId,
      ws: wsSummary(realWs.state),
    };
  }
  report.samples = samples;
  report.finishedAt = new Date().toISOString();
  report.actualDurationSeconds = (Date.now() - startedAt.getTime()) / 1000;

  const sseOk =
    sseSummary.error === null &&
    sseSummary.status === 200 &&
    !sseSummary.endedEarly &&
    sseSummary.events >= Math.floor(DURATION_SECONDS * 0.9) &&
    sseSummary.gapMs.p99 !== null &&
    sseSummary.gapMs.p99 <= 2000;
  const fakeWsOk = report.fakeStack.ws.aliveAtEnd && report.fakeStack.ws.pongs >= 10;
  const realWsOk = report.realStack?.status === "ran" ? report.realStack.ws.aliveAtEnd && report.realStack.ws.pongs >= 5 : null;
  report.verdict = {
    sseStreamingUnbuffered: sseOk,
    wsFake30min: fakeWsOk,
    wsRealContainer30min: realWsOk,
    d13Passed: sseOk && fakeWsOk && (realWsOk === true),
  };
  log(`verdict ${JSON.stringify(report.verdict)}`);

  const repoDeployDir = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "..", "docs", "deploy");
  const outPath = join(repoDeployDir, "evidence", `d13-${stamp}.json`);
  mkdirSync(dirname(outPath), { recursive: true });
  writeFileSync(outPath, JSON.stringify(report, null, 2));
  log(`evidence written to ${outPath}`);

  // ── 清理 ──
  sse.close();
  fakeWs.close();
  realWs?.close();
  await fakeApp.close().catch(() => undefined);
  await fakeManager.shutdown().catch(() => undefined);
  await fakeRuntime.shutdown().catch(() => undefined);
  if (realUser) {
    await pool.query("UPDATE instances SET status = 'stopped' WHERE id = $1", [realUser.instanceId]).catch(() => undefined);
  }
  if (realManager) {
    await realManager.destroyInstance(realUser.userId).catch((error) => log(`real destroy failed: ${error.message}`));
    await realManager.shutdown().catch(() => undefined);
  }
  await realApp?.close().catch(() => undefined);
  await pool.end().catch(() => undefined);

  process.exitCode = report.verdict.d13Passed ? 0 : 1;
}

main().catch((error) => {
  console.error(`[d13] failed: ${error.stack ?? error.message}`);
  process.exitCode = 1;
});
