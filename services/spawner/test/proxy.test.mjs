/**
 * TASK-3.4 集成测试：HTTP/WS 反向代理 + 代认证 + 双实例隔离 + SSE 流式。
 *
 * 真实 PostgreSQL + 真实 Spawner HTTP 服务；实例是 test/helpers/fake-runtime.mjs
 * 的真实 HTTP/WS 服务（127.0.0.1 随机端口），Host 校验与 Cookie 语义按契约 v0.2。
 * 不访问外网、不产生费用。
 */

import { test, describe, before, after } from "node:test";
import assert from "node:assert/strict";
import { createServer as createNetServer, connect } from "node:net";
import { request as httpRequest } from "node:http";
import { randomBytes } from "node:crypto";

const { loadConfig } = await import("../src/config.ts");
const { createPool } = await import("../src/db.ts");
const { runMigrations } = await import("../src/migrate.ts");
const { createApp } = await import("../src/http/app.ts");
const { AuthService } = await import("../src/auth/service.ts");
const { AdminService } = await import("../src/admin/service.ts");
const { MockUsageReader } = await import("../src/admin/usage.ts");
const { InstanceManager } = await import("../src/instances/manager.ts");
const { InstanceProxy } = await import("../src/proxy/instance-proxy.ts");
const { MockVirtualKeyIssuer } = await import("../src/instances/key-issuer.ts");
const { createInvite } = await import("../src/auth/invites.ts");
const { FakeRuntime } = await import("./helpers/fake-runtime.mjs");

const TEST_DB = process.env.YX_TEST_DATABASE_URL;
const describeDb = TEST_DB ? describe : describe.skip;
const SECRET = "p".repeat(48); // 测试夹具
const TENANT_SECRET = "q".repeat(48); // 测试夹具

function freePort() {
  return new Promise((resolve, reject) => {
    const server = createNetServer();
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      server.close(() => resolve(address.port));
    });
  });
}

function clientFrame(opcode, payload) {
  const body = Buffer.from(payload);
  const mask = randomBytes(4);
  let header;
  if (body.length < 126) {
    header = Buffer.from([0x80 | opcode, 0x80 | body.length]);
  } else {
    header = Buffer.alloc(4);
    header[0] = 0x80 | opcode;
    header[1] = 0x80 | 126;
    header.writeUInt16BE(body.length, 2);
  }
  const masked = Buffer.from(body.map((byte, index) => byte ^ mask[index % 4]));
  return Buffer.concat([header, mask, masked]);
}

function decodeServerFrames(buffer) {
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
    if (buffer.length - cursor < length) break;
    frames.push({ opcode, payload: buffer.subarray(cursor, cursor + length).toString("utf8") });
    offset = cursor + length;
  }
  return { frames, rest: buffer.subarray(offset) };
}

async function openWebSocket(port, authority, sessionCookie) {
  const socket = connect(port, "127.0.0.1");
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
  const handshake = await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error("WS 握手超时")), 5_000);
    socket.on("data", function onData(chunk) {
      buffer = Buffer.concat([buffer, chunk]);
      const end = buffer.indexOf("\r\n\r\n");
      if (end < 0) return;
      socket.off("data", onData);
      clearTimeout(timer);
      const head = buffer.subarray(0, end).toString("utf8");
      buffer = buffer.subarray(end + 4);
      if (!head.startsWith("HTTP/1.1 101")) {
        socket.destroy();
        reject(new Error(`WS 握手失败：${head.split("\r\n")[0]}`));
        return;
      }
      resolve(head);
    });
    socket.once("error", reject);
  });
  return { socket, handshake, key, readBuffer: () => buffer, setBuffer: (value) => { buffer = value; } };
}

describeDb("instance proxy (HTTP + WS + SSE)", () => {
  let pool;
  let runtime;
  let manager;
  let app;
  let port;
  let baseUrl;
  let config;
  let alice;
  let bob;

  before(async () => {
    port = await freePort();
    config = loadConfig({
      YX_DATABASE_URL: TEST_DB,
      YX_PUBLIC_BASE_URL: `http://127.0.0.1:${port}`,
      YX_SESSION_SECRET: SECRET,
      YX_TENANT_TOKEN_SECRET: TENANT_SECRET,
      YX_LEARNING_ADMIN_KEY: "z".repeat(48),
      YX_LEARNING_ADMIN_BASE_URL: "http://127.0.0.1:1",
      YX_COOKIE_SECURE: "false",
      YX_GATEWAY_MODE: "mock",
      YX_INSTANCE_ENDPOINT_MODE: "published",
      YX_INSTANCE_DOMAIN: "instances.localhost",
      YX_INSTANCE_PUBLIC_PORT: String(port),
      YX_MAX_INSTANCES: "10",
      YX_PREWARM_SIZE: "0",
      YX_INSTANCE_START_TIMEOUT_MS: "4000",
      YX_INSTANCE_HEALTH_POLL_MS: "50",
      YX_INSTANCE_QUEUE_WAIT_SECONDS: "5",
    });
    pool = createPool(config);
    await runMigrations(pool);
    await pool.query(
      "TRUNCATE audit_log, sessions, invites, instances, users RESTART IDENTITY CASCADE",
    );
    runtime = new FakeRuntime({ expertImage: true });
    manager = new InstanceManager({
      config,
      pool,
      runtime,
      keys: new MockVirtualKeyIssuer(),
      autoReaper: false,
      logger: () => undefined,
    });
    await manager.start();
    const auth = new AuthService(pool, config);
    const proxy = new InstanceProxy({ config, pool, auth, manager, logger: () => undefined });
    const admin = new AdminService({ pool, manager, usage: new MockUsageReader(),
      disconnectUser: id => proxy.disconnectUser(id) });
    app = createApp({ config, pool, auth, instances: manager, proxy, admin });
    await new Promise((resolve) => app.server.listen(port, "127.0.0.1", resolve));
    baseUrl = `http://127.0.0.1:${port}`;
    alice = await register("proxy_alice");
    bob = await register("proxy_bob");
  });

  after(async () => {
    await app?.close().catch(() => undefined);
    await manager?.shutdown().catch(() => undefined);
    await runtime?.shutdown().catch(() => undefined);
    await pool?.end().catch(() => undefined);
  });

  async function register(name, pilot = false) {
    const invite = await createInvite(pool, { note: name });
    const response = await fetch(`${baseUrl}/api/auth/register`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        inviteCode: invite.code,
        username: name,
        password: "test-password-2026",
      }),
    });
    assert.equal(response.status, 201);
    const cookie = response.headers.getSetCookie()[0].split(";")[0];
    const body = await response.json();
    if (pilot) {
      config.instances.canary = {
        userId: body.user.id, imageId: "sha256:" + "a".repeat(64),
        pilot: { browserProofKey: randomBytes(32).toString("hex"), studyApiBase: "http://study-pilot:8896", tenantTokenSecret: randomBytes(32).toString("hex"), bindings: "[]" },
      };
    }
    const ensured = await fetch(`${baseUrl}/api/instances/ensure`, {
      method: "POST",
      headers: { cookie, "content-type": "application/json" },
      body: "{}",
    });
    assert.equal(ensured.status, 200);
    const outcome = await ensured.json();
    return {
      cookie,
      userId: body.user.id,
      tenantId: body.user.tenantId,
      host: outcome.instance.host,
      instanceId: outcome.instance.id,
      authority: `${outcome.instance.host}:${port}`,
    };
  }

  function proxyGet(user, path, extraHeaders = {}) {
    return new Promise((resolve, reject) => {
      const req = httpRequestTo(user.authority, path, {
        cookie: user.cookie,
        ...extraHeaders,
      });
      req.on("response", (res) => {
        const chunks = [];
        res.on("data", (chunk) => chunks.push(chunk));
        res.on("end", () =>
          resolve({ status: res.statusCode, headers: res.headers, body: Buffer.concat(chunks).toString("utf8") }),
        );
      });
      req.on("error", reject);
      req.end();
    });
  }

  function httpRequestTo(authority, path, extraHeaders = {}) {
    return httpRequest({
      host: "127.0.0.1",
      port,
      method: "GET",
      path,
      headers: { host: authority, ...extraHeaders },
    });
  }

  test("reminder proof binds authenticated owner and replaces client headers", async t => {
    const prior = process.env.YX_BROWSER_PROOF_KEY;
    const key = randomBytes(32).toString("hex");
    process.env.YX_BROWSER_PROOF_KEY = key;
    t.after(() => {
      if (prior === undefined) delete process.env.YX_BROWSER_PROOF_KEY;
      else process.env.YX_BROWSER_PROOF_KEY = prior;
    });
    const url = "/study/api/workspace/draft-reminders";
    const container = runtime.activeContainers().find(item => item.spec.tenantId === alice.tenantId);
    const proof = async (site) => {
      await proxyGet(alice,url,{"sec-fetch-site":site,"x-yx-browser-proof":"forged"});
      return container.requests.filter(r => r.url === url).at(-1).headers["x-yx-browser-proof"];
    };
    assert.equal(await proof("cross-site"),undefined);
    const signed = await proof("same-origin");
    assert.match(signed,/^[0-9]{10}\.[a-f0-9]{32}\.[a-f0-9]{64}$/);
    assert.ok(!JSON.stringify(container.spec.env).includes(key));
    if (process.env.YX_EXP09_INTEGRATION === "1") {
      const { checkReminder } = await import("../../../evals/experts/proxy-reminder.mjs");
      await checkReminder(t, container.spec.env.YX_TENANT_TOKEN, TENANT_SECRET, signed, () => proof("same-origin"));
    }
  });

  test("proxies the page with server-side page cookie and strips browser cookies", async () => {
    const response = await proxyGet(alice, "/", { "x-yx-learning-admin-key": "untrusted" });
    assert.equal(response.status, 200);
    assert.equal(response.headers["x-fake-instance"], alice.instanceId);
    assert.match(response.body, new RegExp(alice.instanceId));
    assert.equal(response.headers["set-cookie"], undefined, "上游 Set-Cookie 不得透传");

    const container = runtime.activeContainers().find((item) => item.spec.tenantId === alice.tenantId);
    const last = container.requests.filter((item) => item.method === "GET" && item.url === "/").at(-1);
    assert.equal(last.headers.host, alice.authority);
    assert.equal(last.headers["x-yx-learning-admin-key"], undefined);
    assert.equal(JSON.stringify(container.spec.env).includes(config.learningAdmin.key), false);
    assert.equal(container.spec.env.YX_LEARNING_ADMIN_KEY, undefined);
    assert.ok(last.headers.cookie.startsWith(container.cookieName), "必须注入 Harness 页面 Cookie");
    assert.ok(!last.headers.cookie.includes(alice.cookie.split("=")[1]), "Spawner 会话 Cookie 不得进入实例");
  });

  test("two users are isolated even when the Host is swapped", async () => {
    const own = await proxyGet(bob, "/");
    assert.equal(own.status, 200);
    assert.match(own.body, new RegExp(bob.instanceId));

    const swapped = await proxyGet(alice, "/", { host: bob.authority });
    assert.equal(swapped.status, 403);
    assert.ok(!swapped.body.includes(bob.instanceId));

    await assert.rejects(
      openWebSocket(port, bob.authority, alice.cookie),
      /403/,
      "他人会话升级 WebSocket 必须被拒绝",
    );

    const anonymous = await new Promise((resolve, reject) => {
      const req = httpRequestTo(alice.authority, "/");
      req.on("response", (res) => {
        res.resume();
        res.on("end", () => resolve({ status: res.statusCode, location: res.headers.location }));
      });
      req.on("error", reject);
      req.end();
    });
    assert.equal(anonymous.status, 303);
    assert.match(anonymous.location, /\/login$/);
  });

  test("SSE is streamed incrementally, not buffered", async () => {
    const arrivals = [];
    await new Promise((resolve, reject) => {
      const req = httpRequestTo(alice.authority, "/events?count=4&interval=120", { cookie: alice.cookie });
      req.on("response", (res) => {
        assert.equal(res.statusCode, 200);
        assert.match(res.headers["content-type"], /text\/event-stream/);
        res.on("data", (chunk) => {
          for (const line of chunk.toString("utf8").split("\n")) {
            if (line.startsWith("data:")) arrivals.push(Date.now());
          }
        });
        res.on("end", resolve);
      });
      req.on("error", reject);
      req.end();
    });
    assert.equal(arrivals.length, 4);
    assert.ok(arrivals[0] < arrivals[3] - 200, "首个事件必须早到，不能被整包缓冲");
    assert.ok(arrivals[3] - arrivals[0] >= 300);
  });

  test("each WebSocket gets its own /connect API cookie; echo and heartbeat work", async () => {
    const first = await openWebSocket(port, alice.authority, alice.cookie);
    assert.match(first.handshake, /^HTTP\/1\.1 101/);
    first.socket.write(clientFrame(0x1, "hello"));
    const firstEcho = await new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error("未收到 echo")), 5_000);
      const onData = (chunk) => {
        const { frames, rest } = decodeServerFrames(Buffer.concat([first.readBuffer(), chunk]));
        first.setBuffer(rest);
        const echo = frames.find((frame) => frame.payload.startsWith("echo:"));
        if (echo) {
          clearTimeout(timer);
          first.socket.off("data", onData);
          resolve(echo.payload);
        }
      };
      first.socket.on("data", onData);
    });
    assert.equal(firstEcho, "echo:hello");
    first.socket.destroy();

    const second = await openWebSocket(port, alice.authority, alice.cookie);
    assert.match(second.handshake, /^HTTP\/1\.1 101/);
    second.socket.destroy();

    const container = runtime.activeContainers().find((item) => item.spec.tenantId === alice.tenantId);
    assert.equal(container.wsCount, 2);
    assert.equal(container.apiCookies.size, 2, "每条 WS 必须单独 /connect");
    const connectCalls = container.requests.filter((item) => item.url?.startsWith("/connect"));
    assert.equal(connectCalls.length, 2);
    assert.ok(connectCalls.every((item) => item.url.includes("interactions=answer")));
  });

  test("WebSocket reconnects cleanly after the instance is restarted", async () => {
    const first = await openWebSocket(port, alice.authority, alice.cookie);
    assert.match(first.handshake, /^HTTP\/1\.1 101/);
    await new Promise((resolve) => {
      first.socket.once("close", resolve);
      first.socket.destroy();
    });

    await manager.stopInstance(alice.userId, "proxy_ws_restart");
    const page = await proxyGet(alice, "/");
    assert.equal(page.status, 200, "停机后首次页面请求应自动重建实例");

    const second = await openWebSocket(port, alice.authority, alice.cookie);
    assert.match(second.handshake, /^HTTP\/1\.1 101/);
    second.socket.write(clientFrame(0x1, "again"));
    const echo = await new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error("重连后未收到 echo")), 5_000);
      const onData = (chunk) => {
        const parsed = decodeServerFrames(Buffer.concat([second.readBuffer(), chunk]));
        second.setBuffer(parsed.rest);
        const found = parsed.frames.find((frame) => frame.payload === "echo:again");
        if (found) {
          clearTimeout(timer);
          second.socket.off("data", onData);
          resolve(found.payload);
        }
      };
      second.socket.on("data", onData);
    });
    assert.equal(echo, "echo:again");
    second.socket.destroy();

    // 重连发生在重建后的新容器上：必须重新 /connect，旧容器的 v2 Cookie 不会被搬过来。
    const container = runtime.activeContainers().find((item) => item.spec.tenantId === alice.tenantId);
    const connectCalls = container.requests.filter((item) => item.url?.startsWith("/connect"));
    assert.equal(connectCalls.length, 1, "重连必须在新容器上重新 /connect");
    assert.equal(container.apiCookies.size, 1);
  });

  test("a stopped instance is restarted on the next proxied request", async () => {
    const before = runtime.createsForTenant(alice.tenantId).length;
    await manager.stopInstance(alice.userId, "proxy_test_restart");
    const response = await proxyGet(alice, "/");
    assert.equal(response.status, 200);
    assert.equal(response.headers["x-fake-instance"], alice.instanceId);
    assert.equal(runtime.createsForTenant(alice.tenantId).length, before + 1, "代理必须触发重建");
    const row = await pool.query("SELECT status FROM instances WHERE id = $1", [alice.instanceId]);
    assert.equal(row.rows[0].status, "ready");
  });

  test("停机失败也立即断开停用用户的 WebSocket，恢复后旧 Cookie 仍不能连接", async t => {
    const ws = await openWebSocket(port, alice.authority, alice.cookie);
    t.after(() => ws.socket.destroy());
    const closed = new Promise(resolve => ws.socket.once("close", () => resolve(true)));
    t.mock.method(manager, "stopInstance", async () => { throw new Error("offline"); });
    await pool.query("UPDATE users SET role = 'admin' WHERE id = $1", [bob.userId]);
    const change = action => fetch(baseUrl + '/admin/users/' + alice.userId + '/' + action, {
      method: 'POST', redirect: 'manual', headers: { cookie: bob.cookie },
    });
    assert.equal((await change('disable')).status, 303);
    assert.equal(await Promise.race([closed, new Promise(resolve => setTimeout(resolve, 1500, false).unref())]), true);
    assert.equal((await proxyGet(alice, '/')).status, 303);
    assert.equal((await change('enable')).status, 303);
    await assert.rejects(openWebSocket(port, alice.authority, alice.cookie), /401/);
    assert.equal((await proxyGet(bob, '/')).status, 200);
  });

  test("pilot reminders use the isolated proof key and reject replays", async t => {
    const user = await register("proof_pilot", true);
    const prior = process.env.YX_BROWSER_PROOF_KEY;
    t.after(() => {
      config.instances.canary = null;
      if (prior === undefined) delete process.env.YX_BROWSER_PROOF_KEY;
      else process.env.YX_BROWSER_PROOF_KEY = prior;
    });
    delete process.env.YX_BROWSER_PROOF_KEY;
    const pilot = config.instances.canary.pilot;
    const container = runtime.activeContainers().find(c => c.spec.instanceId === user.instanceId);
    const url = "/study/api/workspace/draft-reminders";
    const proof = async () => {
      const response = await proxyGet(user, url, { "sec-fetch-site": "same-origin", "x-yx-browser-proof": "client" });
      assert.equal(response.status, 200);
      return container.requests.filter(r => r.url === url).at(-1).headers["x-yx-browser-proof"];
    };
    const signed = await proof();
    assert.match(signed, /^[0-9]{10}\.[a-f0-9]{32}\.[a-f0-9]{64}$/);
    assert.ok(!JSON.stringify(container.spec.env).includes(pilot.browserProofKey));
    if (process.env.YX_EXP09_INTEGRATION === "1") {
      const { checkReminder } = await import("../../../evals/experts/proxy-reminder.mjs");
      process.env.YX_BROWSER_PROOF_KEY = randomBytes(32).toString("hex");
      await checkReminder(t, container.spec.env.YX_EXPERT_PILOT_TOKEN, pilot.tenantTokenSecret,
        signed, proof, pilot.browserProofKey);
    }
  });

  test("pilot pause closes existing WS and SSE only for the affected user", async t => {
    const pilot = await register("proxy_pilot", true);
    t.after(() => { config.instances.canary = null; });
    const ws = await openWebSocket(port, pilot.authority, pilot.cookie);
    const other = await openWebSocket(port, bob.authority, bob.cookie);
    t.after(() => { ws.socket.destroy(); other.socket.destroy(); });
    const stream = await new Promise((resolve, reject) => {
      const req = httpRequestTo(pilot.authority, "/events?interval=30", { cookie: pilot.cookie });
      req.on("response", res => {
        res.once("data", () => resolve(res));
        res.on("error", () => {});
      });
      req.on("error", reject);
      req.end();
    });
    t.after(() => stream.destroy());
    assert.equal(stream.statusCode, 200);
    const closed = Promise.all([ws.socket, stream].map(conn => new Promise(resolve => conn.once("close", resolve))));
    const live = runtime.activeContainers().find(c => c.spec.instanceId === pilot.instanceId);
    live.spec.labels["yx.study-pilot-bindings"] = "changed";
    await manager.renewTenantTokens(Date.now() + 2 * 86400000);
    assert.equal((await manager.getInstance(pilot.userId)).status, "failed");
    await assert.rejects(openWebSocket(port, pilot.authority, pilot.cookie), /503/);
    await Promise.race([closed, new Promise((_, reject) =>
      setTimeout(() => reject(new Error("paused connections still open")), 1500).unref())]);
    assert.equal(other.socket.destroyed, false);
    assert.ok((await runtime.inspect(live.id)).running);
  });
});
