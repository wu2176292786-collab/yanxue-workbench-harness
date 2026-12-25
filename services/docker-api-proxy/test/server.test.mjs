/**
 * 代理服务端集成测试：真实 proxy server（TCP）+ 假 daemon（unix socket）。
 *
 * 覆盖：owner 裁决与不可变 ID 转发 / 跨 owner 隐藏 / 清单过滤改写 /
 * exec 登记-启动链 / LiteLLM 唯一重启许可 / 未知端点拒绝。
 * hijack（upgrade）通道：101 闸门单测在此（P1-1 走私字节回归），
 * 端到端在 Lima E2E 用真实 docker CLI 覆盖。
 */
import { test, describe, before, after } from "node:test";
import assert from "node:assert/strict";
import net from "node:net";
import { mkdtempSync, rmSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import http from "node:http";

const { createProxyServer } = await import("../src/server.ts");

const here = dirname(fileURLToPath(import.meta.url));
const OWNER_ID = "a".repeat(64);
const FOREIGN_ID = "b".repeat(64);
const LITELLM_ID = "d".repeat(64);
const EXEC_ID = "e".repeat(64);

/** 假 daemon：unix socket HTTP 服务，按路由表回答并记录请求。 */
function startFakeDaemon(socketPath, requests) {
  const server = net.createServer((socket) => {
    const chunks = [];
    socket.on("data", (data) => {
      chunks.push(data);
      const buf = Buffer.concat(chunks);
      const idx = buf.indexOf("\r\n\r\n");
      if (idx < 0) return;
      const head = buf.slice(0, idx).toString("latin1");
      const m = /content-length:\s*(\d+)/i.exec(head);
      const len = m ? Number(m[1]) : 0;
      if (buf.length < idx + 4 + len) return;
      const body = buf.slice(idx + 4, idx + 4 + len).toString("utf8");
      const reqline = head.split("\r\n")[0];
      const [method, rawPath] = reqline.split(" ");
      requests.push({ method, path: rawPath, body });
      const reply = route(method, rawPath);
      const payload = reply.body ?? "";
      socket.end(
        `HTTP/1.1 ${reply.status} X\r\nContent-Type: application/json\r\nContent-Length: ${Buffer.byteLength(payload)}\r\n\r\n${payload}`,
      );
    });
    socket.on("error", () => {});
  });

  function containerJson(id, labels, name, running = true) {
    return JSON.stringify({
      Id: id,
      Name: `/${name}`,
      Config: { Labels: labels },
      State: { Running: running },
    });
  }

  function route(method, rawPath) {
    const path = rawPath.replace(/^\/v\d+\.\d+/, "").split("?")[0];
    if (path === "/_ping") return { status: 200, body: "OK" };
    if (path === "/version") return { status: 200, body: '{"Version":"29.10.2"}' };
    if (path === `/containers/own1/json`) {
      return { status: 200, body: containerJson(OWNER_ID, { "yx.spawner.owner": "yx-cloud", "yx.spawner.managed": "true" }, "yx-inst-inst_0123456789abcdef") };
    }
    if (path === `/containers/${OWNER_ID}/json`) {
      return { status: 200, body: containerJson(OWNER_ID, { "yx.spawner.owner": "yx-cloud" }, "yx-inst-inst_0123456789abcdef") };
    }
    if (path === "/containers/legacy1/json") {
      return { status: 200, body: containerJson(OWNER_ID, {}, "legacy-unlabeled") };
    }
    if (path === "/containers/foreign1/json") {
      return { status: 200, body: containerJson(FOREIGN_ID, { "yx.spawner.owner": "yx-staging", "yx.spawner.managed": "true" }, "yx-inst-inst_ffffffffffffffff") };
    }
    if (path === "/containers/yx-cloud-litellm-1/json") {
      return { status: 200, body: containerJson(LITELLM_ID, { "com.docker.compose.project": "yx-cloud" }, "yx-cloud-litellm-1") };
    }
    if (path === "/containers/spoofed-litellm/json") {
      // 名字对但 compose project 不对的伪装容器。
      return { status: 200, body: containerJson(LITELLM_ID, { "com.docker.compose.project": "evil" }, "spoofed-litellm") };
    }
    if (path === "/containers/json") {
      return {
        status: 200,
        body: JSON.stringify([
          { Id: OWNER_ID, Labels: { "yx.spawner.owner": "yx-cloud", "yx.spawner.managed": "true" } },
          { Id: FOREIGN_ID, Labels: { "yx.spawner.owner": "yx-staging", "yx.spawner.managed": "true" } },
          { Id: "c".repeat(64), Labels: { "yx.spawner.managed": "true" } },
        ]),
      };
    }
    if (path === `/containers/${OWNER_ID}/exec` && method === "POST") {
      return { status: 201, body: JSON.stringify({ Id: EXEC_ID }) };
    }
    if (path === `/exec/${EXEC_ID}/start` && method === "POST") {
      return { status: 200, body: "" };
    }
    if (path === `/exec/${EXEC_ID}/json` && method === "GET") {
      return { status: 200, body: '{"ID":"x","Running":false,"ExitCode":0}' };
    }
    if (path.startsWith("/containers/") && path.endsWith("/stats") && method === "GET") {
      return { status: 200, body: '{"memory_stats":{"usage":1024}}' };
    }
    if (path === "/volumes/yx-tenant-abc-data" && method === "GET") {
      return { status: 200, body: JSON.stringify({ Name: "yx-tenant-abc-data", Labels: { "yx.spawner.owner": "yx-cloud" } }) };
    }
    if (path === "/volumes/yx-tenant-t1-data" || path === "/volumes/yx-tenant-other-data") {
      const owner = path.includes("-t1-") ? "yx-cloud" : "yx-staging";
      return { status: 200, body: JSON.stringify({ Name: path.split("/").pop(), Labels: { "yx.spawner.owner": owner } }) };
    }
    if (path === "/volumes/yx-prewarm-inst_0123456789abcdef-data") {
      return { status: 200, body: JSON.stringify({ Name: path.split("/").pop(), Labels: {
        "yx.spawner.owner": "yx-cloud", "yx.adopted-tenant-id": "t1",
      } }) };
    }
    if (path === "/volumes/foreign-vol" && method === "GET") {
      return { status: 200, body: JSON.stringify({ Name: "foreign-vol", Labels: { "yx.spawner.owner": "yx-staging" } }) };
    }
    if (path === "/volumes/create") {
      return { status: 201, body: JSON.stringify({ Name: "x" }) };
    }
    // 生命周期/其他操作：204 空体。
    if (method === "POST" || method === "DELETE") return { status: 204, body: "" };

    return { status: 404, body: '{"message":"not found"}' };
  }

  return new Promise((resolve) => {
    server.listen(socketPath, () => resolve(server));
  });
}

function httpRequest(port, method, path, body) {
  return new Promise((resolve, reject) => {
    const payload = body === undefined ? null : typeof body === "string" ? body : JSON.stringify(body);
    const req = http.request(
      {
        host: "127.0.0.1",
        port,
        method,
        path,
        headers: payload !== null
          ? { "Content-Type": "application/json", "Content-Length": Buffer.byteLength(payload) }
          : {},
      },
      (res) => {
        const chunks = [];
        res.on("data", (chunk) => chunks.push(chunk));
        res.on("end", () => resolve({ status: res.statusCode, body: Buffer.concat(chunks).toString("utf8") }));
      },
    );
    req.on("error", reject);
    if (payload !== null) req.write(payload);
    req.end();
  });
}

describe("proxy server（假 daemon 集成）", () => {
  let tmp;
  let socketPath;
  let daemon;
  let proxy;
  let port;
  const requests = [];
  const config = {
    owner: "yx-cloud",
    legacyOwner: "yx-cloud",
    listenHost: "127.0.0.1",
    listenPort: 0,
    socketPath: "",
    allowedImages: ["yx-harness:test-tag"],
    tenantNetwork: "yx-tenant-net",
    runtime: "runsc",
    seccompJson: '{"defaultAction":"SCMP_ACT_ERRNO"}',
    litellmContainer: "yx-cloud-litellm-1",
    litellmProject: "yx-cloud",
    memoryMin: 128 * 1024 * 1024,
    memoryMax: 4096 * 1024 * 1024,
    nanoCpusMin: 100 * 1_000_000,
    nanoCpusMax: 8000 * 1_000_000,
    pidsMin: 16,
    pidsMax: 4096,
    envTotalBytesMax: 32_768,
    tmpfsSizeMax: 256 * 1024 * 1024,
    bodyBytesMax: 262_144,
    execStdinBytesMax: 16_384,
    upstreamTimeoutMs: 5_000,
  };

  before(async () => {
    tmp = mkdtempSync(join(tmpdir(), "yx-proxy-test-"));
    socketPath = join(tmp, "daemon.sock");
    config.socketPath = socketPath;
    daemon = await startFakeDaemon(socketPath, requests);
    proxy = createProxyServer({ config, logger: () => {} });
    await new Promise((resolve) => {
      proxy.listen(0, "127.0.0.1", () => {
        port = proxy.address().port;
        resolve();
      });
    });
  });

  after(async () => {
    proxy.close();
    daemon.close();
    rmSync(tmp, { recursive: true, force: true });
  });

  test("元信息端点暴露固定 owner", async () => {
    const res = await httpRequest(port, "GET", "/yx-proxy-meta");
    assert.equal(res.status, 200);
    assert.equal(JSON.parse(res.body).owner, "yx-cloud");
  });

  test("ping/version 放行", async () => {
    assert.equal((await httpRequest(port, "GET", "/_ping")).status, 200);
    assert.equal((await httpRequest(port, "GET", "/v1.57/version")).status, 200);
  });

  test("本 owner 容器 inspect 转发（不可变 ID）", async () => {
    const before = requests.length;
    const res = await httpRequest(port, "GET", "/v1.57/containers/own1/json");
    assert.equal(res.status, 200);
    const upstream = requests.slice(before).filter((r) => r.path.includes("/json") && !r.path.endsWith("/containers/json"));
    assert.ok(upstream.some((r) => r.path.includes(OWNER_ID)), "转发必须用不可变全 ID");
  });

  test("legacy 无标签容器（生产代理）可 inspect/stop/rm", async () => {
    assert.equal((await httpRequest(port, "GET", "/containers/legacy1/json")).status, 200);
    assert.equal((await httpRequest(port, "POST", "/containers/legacy1/stop?t=10")).status, 204);
    assert.equal((await httpRequest(port, "DELETE", "/containers/legacy1?force=1")).status, 204);
  });

  test("跨 owner 容器一律 404 隐藏（inspect/stop/rm/exec）", async () => {
    assert.equal((await httpRequest(port, "GET", "/containers/foreign1/json")).status, 404);
    assert.equal((await httpRequest(port, "POST", "/containers/foreign1/stop?t=10")).status, 404);
    assert.equal((await httpRequest(port, "DELETE", "/containers/foreign1?force=1")).status, 404);
    assert.ok([403, 404].includes((await httpRequest(port, "POST", "/containers/foreign1/exec", { Cmd: ["cat", "/data/dsh-home/run/launch-token"], User: "", Privileged: false, Tty: false, AttachStdin: false, AttachStderr: true, AttachStdout: true, DetachKeys: "", Env: null, WorkingDir: "" })).status));
    assert.equal((await httpRequest(port, "GET", "/containers/foreign1/stats?stream=false")).status, 404);
  });

  test("本 owner stop/start/rm/stats 放行", async () => {
    assert.equal((await httpRequest(port, "POST", "/containers/own1/start")).status, 204);
    assert.equal((await httpRequest(port, "POST", "/containers/own1/stop?t=10")).status, 204);
    assert.equal((await httpRequest(port, "DELETE", "/containers/own1?force=1")).status, 204);
    assert.equal((await httpRequest(port, "GET", "/containers/own1/stats?stream=false")).status, 200);
  });

  test("清单响应按规范化 owner 过滤改写", async () => {
    const filters = encodeURIComponent('{"label":{"yx.spawner.managed=true":true}}');
    const res = await httpRequest(port, "GET", `/v1.57/containers/json?all=1&filters=${filters}`);
    assert.equal(res.status, 200);
    const items = JSON.parse(res.body);
    // yx-cloud + legacy（无标签归 yx-cloud）可见，yx-staging 隐藏。
    assert.equal(items.length, 2);
    assert.ok(items.every((item) => item.Id !== FOREIGN_ID));
  });

  test("非法列表 filter 拒绝", async () => {
    const res = await httpRequest(port, "GET", `/v1.57/containers/json?all=1`);
    assert.equal(res.status, 403);
  });

  test("create 重写归属并转发", async () => {
    const lines = readFileSync(join(here, "fixtures", "cli-shapes.jsonl"), "utf8").trim().split("\n");
    const record = lines.map((l) => JSON.parse(l)).find((r) => r.head.includes("containers/create"));
    const body = JSON.parse(record.body);
    body.Image = "yx-harness:test-tag";
    body.Labels["yx.instance-id"] = "inst_0123456789abcdef";
    body.Labels["yx.tenant-id"] = "t1";
    delete body.Labels["yx.spawner.owner"]; // 省略 owner——代理补齐
    body.HostConfig.Binds = ["yx-tenant-t1-data:/data"];
    body.HostConfig.NetworkMode = "yx-tenant-net";
    const before = requests.length;
    const res = await httpRequest(port, "POST", "/v1.57/containers/create?name=yx-inst-inst_0123456789abcdef", body);
    assert.equal(res.status, 204, `实际 ${res.status} ${res.body}`);
    const upstream = requests.slice(before).find((r) => r.path.includes("containers/create"));
    assert.ok(upstream, "应转发到 daemon");
    const sent = JSON.parse(upstream.body);
    assert.equal(sent.Labels["yx.spawner.owner"], "yx-cloud", "owner 必须由代理注入");
    assert.ok(sent.HostConfig.SecurityOpt.some((o) => o.startsWith("seccomp=")), "seccomp 必须由代理注入");
    assert.equal(sent.HostConfig.Runtime, "runsc");
    const start = requests.length;
    for (const tenant of ["other", "missing"]) {
      body.Labels["yx.tenant-id"] = tenant;
      body.HostConfig.Binds = [`yx-tenant-${tenant}-data:/data`];
      const denied = await httpRequest(port, "POST", "/containers/create?name=yx-inst-inst_0123456789abcdef", body);
      assert.equal(denied.status, 403);
      assert.match(denied.body, /mount_unavailable/);
    }
    assert.equal((await httpRequest(port, "POST", "/volumes/create", { Name: "yx-tenant-other-data" })).status, 403);
    assert.ok(requests.slice(start).every(r => r.method === "GET"));
  });

  test("reject same-owner tenant swap, instance mismatch and readoption", async () => {
    const lines = readFileSync(join(here, "fixtures", "cli-shapes.jsonl"), "utf8").trim().split("\n");
    const body = JSON.parse(lines.map(l => JSON.parse(l)).find(r => r.head.includes("containers/create")).body);
    const path = "/containers/create?name=yx-inst-inst_0123456789abcdef";
    body.Image = "yx-harness:test-tag";
    body.Labels = { "yx.spawner.managed":"true", "yx.instance-id":"inst_0123456789abcdef", "yx.tenant-id":"t2" };
    body.HostConfig.NetworkMode = "yx-tenant-net";
    body.HostConfig.Binds = ["yx-tenant-t1-data:/data"];
    const submit = () => httpRequest(port, "POST", path, body);
    assert.match((await submit()).body, /volume_tenant_mismatch/);
    body.Labels["yx.tenant-id"] = "t1";
    body.Env = ["YX_TENANT_ID=t2"];
    assert.match((await submit()).body, /tenant_identity/);
    body.Env = ["YX_INSTANCE_ID=inst_ffffffffffffffff"];
    assert.match((await submit()).body, /instance_identity/);
    delete body.Labels["yx.tenant-id"];
    body.Labels["yx.prewarm"] = "true";
    body.HostConfig.Binds = ["yx-prewarm-inst_0123456789abcdef-data:/data"];
    body.Env = ["YX_TENANT_ID=__prewarm__"];
    assert.match((await submit()).body, /mount_unavailable/);
    body.Labels["yx.adopted-tenant-id"] = "t2";
    body.Env = ["YX_TENANT_ID=t2"];
    assert.match((await submit()).body, /mount_unavailable/);
    body.Labels["yx.adopted-tenant-id"] = "t1";
    body.Env = ["YX_TENANT_ID=t1"];
    assert.equal((await submit()).status, 204);
  });

  test("create 越权矩阵抽查（host bind / privileged / 镜像）拒绝且不转发", async () => {
    const lines = readFileSync(join(here, "fixtures", "cli-shapes.jsonl"), "utf8").trim().split("\n");
    const record = lines.map((l) => JSON.parse(l)).find((r) => r.head.includes("containers/create"));
    for (const mutate of [
      (b) => { b.HostConfig.Binds = ["/:/host"]; },
      (b) => { b.HostConfig.Privileged = true; },
      (b) => { b.Image = "alpine:latest"; },
    ]) {
      const body = JSON.parse(record.body);
      body.Image = "yx-harness:test-tag";
      body.Labels["yx.instance-id"] = "inst_0123456789abcdef";
      body.Labels["yx.tenant-id"] = "t1";
      body.HostConfig.NetworkMode = "yx-tenant-net";
      body.HostConfig.Binds = ["yx-tenant-t1-data:/data"];
      mutate(body);
      const before = requests.length;
      const res = await httpRequest(port, "POST", "/containers/create?name=yx-inst-inst_0123456789abcdef", body);
      assert.equal(res.status, 403, `应拒绝，实际 ${res.status}`);
      assert.ok(!requests.slice(before).some((r) => r.path.includes("containers/create")), "拒绝后不得转发");
    }
  });

  test("exec 登记-启动链：create 登记后 start 放行", async () => {
    const create = await httpRequest(port, "POST", "/containers/own1/exec", {
      User: "", Privileged: false, Tty: false,
      AttachStdin: false, AttachStderr: true, AttachStdout: true,
      DetachKeys: "", Env: null, WorkingDir: "",
      Cmd: ["cat", "/data/dsh-home/run/launch-token"],
    });
    assert.equal(create.status, 201, `实际 ${create.status} ${create.body}`);
    const start = await httpRequest(port, "POST", `/exec/${EXEC_ID}/start`, { Detach: false, Tty: false });
    assert.equal(start.status, 200, `实际 ${start.status} ${start.body}`);
    // CLI 在 exec 结束后查退出码：GET /exec/<id>/json 对登记过的 execId 放行。
    const inspect = await httpRequest(port, "GET", `/exec/${EXEC_ID}/json`);
    assert.equal(inspect.status, 200, `实际 ${inspect.status} ${inspect.body}`);
    // 单次性：start 消费后不得再次启动同一 execId。
    const again = await httpRequest(port, "POST", `/exec/${EXEC_ID}/start`, { Detach: false, Tty: false });
    assert.equal(again.status, 403, `二次 start 应拒绝，实际 ${again.status}`);
  });

  test("未登记 execId 的 start 拒绝", async () => {
    const res = await httpRequest(port, "POST", `/exec/${"f".repeat(64)}/start`, { Detach: false, Tty: false });
    assert.equal(res.status, 403);
  });

  test("未登记 execId 的 json inspect 拒绝", async () => {
    const res = await httpRequest(port, "GET", `/exec/${"f".repeat(64)}/json`);
    assert.equal(res.status, 403);
  });

  test("exec 任意命令拒绝且不转发", async () => {
    const before = requests.length;
    const res = await httpRequest(port, "POST", "/containers/own1/exec", {
      User: "", Privileged: false, Tty: false,
      AttachStdin: false, AttachStderr: true, AttachStdout: true,
      DetachKeys: "", Env: null, WorkingDir: "",
      Cmd: ["/bin/sh", "-c", "id"],
    });
    assert.equal(res.status, 403);
    assert.ok(!requests.slice(before).some((r) => r.path.includes("/exec")));
  });

  test("LiteLLM 重启：精确容器名+compose project 放行", async () => {
    const res = await httpRequest(port, "POST", "/containers/yx-cloud-litellm-1/restart?t=10");
    assert.equal(res.status, 204, `实际 ${res.status} ${res.body}`);
  });

  test("LiteLLM 重启：其他目标/伪装 project 拒绝", async () => {
    assert.equal((await httpRequest(port, "POST", "/containers/own1/restart?t=10")).status, 403);
    assert.equal((await httpRequest(port, "POST", "/containers/spoofed-litellm/restart?t=10")).status, 403);
    assert.equal((await httpRequest(port, "POST", "/containers/yx-cloud-litellm-1/restart?t=10&signal=HUP")).status, 403);
  });

  test("卷 inspect/rm 按 owner 裁决", async () => {
    assert.equal((await httpRequest(port, "GET", "/volumes/yx-tenant-abc-data")).status, 200);
    assert.equal((await httpRequest(port, "DELETE", "/volumes/yx-tenant-abc-data?force=1")).status, 204);
    assert.equal((await httpRequest(port, "GET", "/volumes/foreign-vol")).status, 404);
    assert.equal((await httpRequest(port, "DELETE", "/volumes/foreign-vol?force=1")).status, 404);
  });

  test("卷 create 合法放行/非法拒绝", async () => {
    const okRes = await httpRequest(port, "POST", "/volumes/create", { Driver: "local", Labels: {}, Name: "yx-tenant-new1-data" });
    assert.equal(okRes.status, 201, `实际 ${okRes.status} ${okRes.body}`);
    const badRes = await httpRequest(port, "POST", "/volumes/create", { Driver: "local", Labels: {}, Name: "postgres-data" });
    assert.equal(badRes.status, 403);
  });

  test("危险/未列端点全部拒绝", async () => {
    for (const [method, path] of [
      ["POST", "/containers/own1/kill"],
      ["POST", "/containers/own1/pause"],
      ["POST", "/containers/own1/rename"],
      ["POST", "/containers/own1/update"],
      ["GET", "/containers/own1/logs"],
      ["GET", "/containers/own1/top"],
      ["GET", "/containers/own1/changes"],
      ["POST", "/containers/own1/attach"],
      ["GET", "/containers/own1/export"],
      ["POST", "/containers/own1/exec-inspect"],
      ["GET", "/images/json"],
      ["POST", "/images/create"],
      ["POST", "/build"],
      ["GET", "/info"],
      ["GET", "/events"],
      ["GET", "/volumes"],
      ["POST", "/volumes/prune"],
      ["POST", "/containers/prune"],
      ["GET", "/networks"],
      ["POST", "/networks/create"],
      ["GET", "/system/df"],
      ["POST", "/commit"],
      ["DELETE", "/containers/own1?force=1&v=1"],
      ["PUT", "/containers/own1/json"],
    ]) {
      const res = await httpRequest(port, method, path, method === "POST" || method === "PUT" ? {} : undefined);
      assert.ok([403, 404, 400].includes(res.status), `${method} ${path} 应拒绝，实际 ${res.status}`);
    }
  });

  test("路径绕过拒绝", async () => {
    for (const path of [
      "/v1.57/../version",
      "//version",
      "/containers//json",
      "/containers/..%2f..%2fversion",
    ]) {
      const res = await httpRequest(port, "GET", path).catch(() => ({ status: 0 }));
      assert.ok([400, 403, 404, 0].includes(res.status), `${path} 不应到达 daemon，实际 ${res.status}`);
    }
  });
});

/**
 * hijack upgrade 通道（P1-1 走私字节回归）：
 * 组合假 daemon（HTTP 路由回答 exec create/inspect + 可控升级响应）
 * + 手工构造 upgrade 请求的原始 TCP 客户端。
 * 端到端（真实 docker CLI + 真实 daemon）在 Lima E2E 覆盖。
 */

/** 组合假 daemon：exec create/inspect 按 HTTP 回答，upgrade 按 behavior 回答。 */
function startComboDaemon(socketPath, behavior, received) {
  // behavior: "reject404"（升级返回 404 且 keep-alive 不关闭，模拟容器已停止）
  //           "accept101"（升级返回 101，之后回显 stdin 大写）
  const server = net.createServer((socket) => {
    const chunks = [];
    let upgraded = false;
    let upgradeAnswered = false;
    socket.on("data", (data) => {
      received.push(data);
      if (upgradeAnswered) {
        if (upgraded) {
          socket.write(Buffer.from(data.toString("latin1").toUpperCase(), "latin1"));
        }
        // reject404：字节只记录（ground truth），绝不回答——
        // 真 daemon 会把它们当管线化请求执行，这里只需证明它们没到达。
        return;
      }
      chunks.push(data);
      const buf = Buffer.concat(chunks);
      const idx = buf.indexOf("\r\n\r\n");
      if (idx < 0) return;
      const head = buf.slice(0, idx).toString("latin1");
      const m = /content-length:\s*(\d+)/i.exec(head);
      const len = m ? Number(m[1]) : 0;
      if (buf.length < idx + 4 + len) return;
      const reqline = head.split("\r\n")[0];
      const [method, rawPath] = reqline.split(" ");
      const path = rawPath.replace(/^\/v\d+\.\d+/, "").split("?")[0];
      const upgradeHdr = /upgrade:\s*tcp/i.test(head);
      const leftover = buf.slice(idx + 4 + len);
      chunks.length = 0;
      chunks.push(leftover);
      if (path === `/containers/${OWNER_ID}/exec` && method === "POST") {
        const payload = JSON.stringify({ Id: EXEC_ID });
        socket.end(`HTTP/1.1 201 Created\r\nContent-Type: application/json\r\nContent-Length: ${Buffer.byteLength(payload)}\r\n\r\n${payload}`);
        return;
      }
      if (path === `/containers/${OWNER_ID}/json`) {
        const payload = JSON.stringify({
          Id: OWNER_ID,
          Name: "/yx-inst-x",
          Config: { Labels: { "yx.spawner.owner": "yx-cloud", "yx.spawner.managed": "true" } },
          State: { Running: true },
        });
        socket.end(`HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: ${Buffer.byteLength(payload)}\r\n\r\n${payload}`);
        return;
      }
      if (upgradeHdr && path === `/exec/${EXEC_ID}/start` && method === "POST") {
        upgradeAnswered = true;
        if (behavior === "accept101") {
          upgraded = true;
          socket.write("HTTP/1.1 101 UPGRADED\r\nContent-Type: application/vnd.docker.raw-stream\r\nConnection: Upgrade\r\nUpgrade: tcp\r\n\r\n");
          if (leftover.length > 0) {
            socket.write(Buffer.from(leftover.toString("latin1").toUpperCase(), "latin1"));
          }
        } else {
          const payload = '{"message":"container not running"}';
          socket.write(`HTTP/1.1 404 Not Found\r\nContent-Type: application/json\r\nContent-Length: ${Buffer.byteLength(payload)}\r\n\r\n${payload}`);
          // keep-alive：故意不关闭——真 daemon 失败升级的真实行为，
          // 也是走私字节会被当作下一条管线化请求执行的前提。
        }
        return;
      }
      const payload = '{"message":"not found"}';
      socket.end(`HTTP/1.1 404 Not Found\r\nContent-Type: application/json\r\nContent-Length: ${Buffer.byteLength(payload)}\r\n\r\n${payload}`);
    });
    socket.on("end", () => {
      if (upgraded) socket.end();
    });
    socket.on("error", () => {});
  });
  return new Promise((resolve) => {
    server.listen(socketPath, () => resolve(server));
  });
}

describe("hijack 101 闸门（P1-1）", () => {
  let tmp;
  const baseProxyConfig = {
    owner: "yx-cloud",
    legacyOwner: "yx-cloud",
    listenHost: "127.0.0.1",
    listenPort: 0,
    socketPath: "",
    allowedImages: ["yx-harness:test-tag"],
    tenantNetwork: "yx-tenant-net",
    runtime: "runsc",
    seccompJson: '{"defaultAction":"SCMP_ACT_ERRNO"}',
    litellmContainer: "yx-cloud-litellm-1",
    litellmProject: "yx-cloud",
    memoryMin: 128 * 1024 * 1024,
    memoryMax: 4096 * 1024 * 1024,
    nanoCpusMin: 100 * 1_000_000,
    nanoCpusMax: 8000 * 1_000_000,
    pidsMin: 16,
    pidsMax: 4096,
    envTotalBytesMax: 32_768,
    tmpfsSizeMax: 256 * 1024 * 1024,
    bodyBytesMax: 262_144,
    execStdinBytesMax: 16_384,
    upstreamTimeoutMs: 5_000,
  };

  before(async () => {
    tmp = mkdtempSync(join(tmpdir(), "yx-proxy-hijack-"));
  });

  after(async () => {
    rmSync(tmp, { recursive: true, force: true });
  });

  async function startProxy(sockPath) {
    const config = { ...baseProxyConfig, socketPath: sockPath };
    const server = createProxyServer({ config, logger: () => {} });
    await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
    return server;
  }

  async function registerGrant(pxPort) {
    const res = await httpRequest(pxPort, "POST", `/containers/${OWNER_ID}/exec`, {
      User: "", Privileged: false, Tty: false,
      AttachStdin: false, AttachStderr: true, AttachStdout: true,
      DetachKeys: "", Env: null, WorkingDir: "",
      Cmd: ["cat", "/data/dsh-home/run/launch-token"],
    });
    assert.equal(res.status, 201, `exec create 实际 ${res.status} ${res.body}`);
  }

  /** 手工 upgrade 请求；smuggle 为正文后立即追加的字节。 */
  function rawUpgrade(pxPort, smuggle) {
    return new Promise((resolve) => {
      const socket = net.connect(pxPort, "127.0.0.1");
      const received = [];
      socket.on("data", (d) => received.push(d));
      socket.on("error", () => {});
      const body = JSON.stringify({ Detach: false, Tty: false });
      socket.on("connect", () => {
        socket.write(
          `POST /exec/${EXEC_ID}/start HTTP/1.1\r\n` +
          `Host: docker\r\n` +
          `Content-Type: application/json\r\n` +
          `Content-Length: ${Buffer.byteLength(body)}\r\n` +
          `Connection: Upgrade\r\n` +
          `Upgrade: tcp\r\n` +
          `\r\n` +
          body,
        );
        if (smuggle) socket.write(smuggle);
        resolve({ socket, received });
      });
    });
  }

  async function waitFor(cond, ms = 3000) {
    const deadline = Date.now() + ms;
    while (Date.now() < deadline) {
      if (cond()) return true;
      await new Promise((r) => setTimeout(r, 20));
    }
    return cond();
  }

  test("非 101（修前红）：走私字节不到达 daemon，客户端收原响应后连接关闭", async () => {
    const received = [];
    const sockPath = join(tmp, "combo404.sock");
    const combo = await startComboDaemon(sockPath, "reject404", received);
    const px = await startProxy(sockPath);
    const pxPort = px.address().port;
    await registerGrant(pxPort);

    const smuggle = "GET /version HTTP/1.1\r\nHost: docker\r\n\r\n";
    const { socket, received: clientReceived } = await rawUpgrade(pxPort, smuggle);
    await new Promise((resolve) => socket.on("close", resolve));
    await new Promise((r) => setTimeout(r, 100));

    const clientText = Buffer.concat(clientReceived).toString("latin1");
    assert.ok(clientText.includes("404 Not Found"), `客户端应收到 daemon 的 404 原响应，实际: ${clientText.slice(0, 120)}`);
    assert.ok(!clientText.includes('"Version"'), "走私的 GET /version 不应得到第二个响应");

    // 关键断言（ground truth）：daemon 收到的全部字节里绝无走私内容。
    // 修前（无 101 闸门）走私字节会被透传，此断言失败——红。
    const daemonText = Buffer.concat(received).toString("latin1");
    assert.ok(!daemonText.includes("GET /version"), `走私字节到达了 daemon！daemon 接收尾部: ${daemonText.slice(-200)}`);

    await new Promise((resolve) => px.close(resolve));
    combo.close();
  });

  test("非 101：grant 已消费，同 execId 二次 start 拒绝", async () => {
    const received = [];
    const sockPath = join(tmp, "combo404b.sock");
    const combo = await startComboDaemon(sockPath, "reject404", received);
    const px = await startProxy(sockPath);
    const pxPort = px.address().port;
    await registerGrant(pxPort);

    // 第一次 start（失败升级）：grant 必须被视为已消费。
    const { socket } = await rawUpgrade(pxPort, null);
    await new Promise((resolve) => socket.on("close", resolve));

    const again = await httpRequest(pxPort, "POST", `/exec/${EXEC_ID}/start`, { Detach: false, Tty: false });
    assert.equal(again.status, 403, `二次 start 应拒绝，实际 ${again.status}`);

    await new Promise((resolve) => px.close(resolve));
    combo.close();
  });

  test("101（回归）：正常升级贯通——缓冲 stdin 在确认后 flush，透传双向工作", async () => {
    const received = [];
    const sockPath = join(tmp, "combo101.sock");
    const combo = await startComboDaemon(sockPath, "accept101", received);
    const px = await startProxy(sockPath);
    const pxPort = px.address().port;
    await registerGrant(pxPort);

    // 正文后追加 "abc"：它在 daemon 101 确认之前到达代理（缓冲窗口）。
    const { socket, received: clientReceived } = await rawUpgrade(pxPort, "abc");
    const got101 = await waitFor(() =>
      Buffer.concat(clientReceived).toString("latin1").includes("101 UPGRADED"),
    );
    assert.ok(got101, `客户端应收到 101，实际: ${Buffer.concat(clientReceived).toString("latin1").slice(0, 160)}`);

    // 缓冲的 "abc" 应在 101 后 flush 到 daemon 并被回显为大写 "ABC"。
    const gotFlush = await waitFor(() =>
      Buffer.concat(clientReceived).toString("latin1").includes("ABC"),
    );
    assert.ok(gotFlush, `缓冲 stdin 应在 101 后 flush（回显 ABC），实际: ${Buffer.concat(clientReceived).toString("latin1").slice(-120)}`);

    // 透传阶段再写 "x"，应回显 "X"（双向贯通）。
    socket.write("x");
    const gotX = await waitFor(() =>
      Buffer.concat(clientReceived).toString("latin1").includes("X"),
    );
    assert.ok(gotX, "101 后透传应双向贯通");

    // ground truth：stdin 字节确实到达了 daemon（合法路径不受影响）。
    const daemonText = Buffer.concat(received).toString("latin1");
    assert.ok(daemonText.includes("abc"), "合法 stdin 应到达 daemon");

    socket.destroy();
    await new Promise((resolve) => px.close(resolve));
    combo.close();
  });
});
