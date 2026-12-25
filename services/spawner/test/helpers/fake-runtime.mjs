/**
 * TASK-3.3/3.4 测试替身：模拟 Docker 容器运行时 + 实例内的 Harness HTTP/WS 服务。
 *
 * 每个「容器」是一个真实的 node:http 服务（127.0.0.1 随机端口），按契约 v0.2
 * 实现三层探针：
 *   GET /                      无凭据        → 401
 *   GET /?token=<launch token>                → 303 + Set-Cookie
 *   GET /（带页面 Cookie）                     → 200 text/html
 * 并校验 Host 必须是该实例的公开 authority（随机子域名）。TASK-3.4 增加：
 * `/connect` 每次签发独立 v2 API Cookie、`/events` 流式 SSE、真实 WebSocket
 * 升级（Host/Origin/Cookie 校验、ping/pong、echo、关闭）。
 *
 * 容器未 start 前一律 503，start 后按 startupDelayMs 生成 token 文件，用于
 * 覆盖「token 尚未出现」的轮询路径。不访问网络、不产生费用。
 */

import { createHash } from "node:crypto";
import { createServer } from "node:http";
import { FIXTURE_ANCHORS } from "../fixtures/legacy-smooth-drag-patch.ts";

const TOKEN_PATH = "/data/dsh-home/run/launch-token";
const WS_GUID = "258EAFA5-E914-47DA-95CA-C5AB0DC85B11";

// 插件 bundle 夹具的两半外壳。legacy bundle 由冻结夹具 fixtures/legacy-smooth-drag-patch.ts
//（逐字节复制自已删除的旧实现在线补丁，commit 5b75e9c）的 OLD 锚点整段拼出——旧实现
// patchSmoothDragJs 对它必然 patched:true（测试里有自证用例），而不是只含截断片段的近似物。

const PLUGIN_BUNDLE_PREFIX = 'function boot(){const root=document.getElementById("root");';
// 兼容导出：旧调用方只用到这个片段；完整 legacy bundle 用 buildLegacyBundle()。
const LEGACY_DRAG_HANDLE_SNIPPET = FIXTURE_ANCHORS.dragHandle.slice(0, 200);
const PLUGIN_BUNDLE_SUFFIX = "root.textContent=bundleReady;export{boot}}";

/** 「旧实现在线补丁必然改写」的完整合成 bundle：三个真实锚点 + 外壳。 */
function buildLegacyBundle() {
  return (
    PLUGIN_BUNDLE_PREFIX +
    FIXTURE_ANCHORS.dragHandle +
    FIXTURE_ANCHORS.handlesJsx +
    FIXTURE_ANCHORS.layoutCssTail +
    PLUGIN_BUNDLE_SUFFIX
  );
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function sha256(input) {
  return createHash("sha256").update(input).digest("hex");
}

function wsAccept(key) {
  return createHash("sha1").update(`${key}${WS_GUID}`).digest("base64");
}

/** 最小 WebSocket 帧编解码：只需 text/ping/pong/close。 */
function encodeFrame(opcode, payload) {
  const body = Buffer.from(payload);
  let header;
  if (body.length < 126) {
    header = Buffer.from([0x80 | opcode, body.length]);
  } else if (body.length < 65_536) {
    header = Buffer.alloc(4);
    header[0] = 0x80 | opcode;
    header[1] = 126;
    header.writeUInt16BE(body.length, 2);
  } else {
    header = Buffer.alloc(10);
    header[0] = 0x80 | opcode;
    header[1] = 127;
    header.writeBigUInt64BE(BigInt(body.length), 2);
  }
  return Buffer.concat([header, body]);
}

function decodeFrames(buffer) {
  const frames = [];
  let offset = 0;
  while (buffer.length - offset >= 2) {
    const first = buffer[offset];
    const second = buffer[offset + 1];
    const opcode = first & 0x0f;
    const masked = (second & 0x80) !== 0;
    let length = second & 0x7f;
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

export class FakeRuntime {
  constructor(options = {}) {
    this.startupDelayMs = options.startupDelayMs ?? 0;
    this.healthy = options.healthy ?? true;
    this.expertImage = options.expertImage ?? false;
    // 与真实 docker-runtime 对齐：实例容器创建时打上 owner 归属标签
    //（2026-12-21，PR #33 返修 P0）。
    this.owner = options.owner ?? "yx-cloud";
    this.containers = new Map();
    this.volumes = new Set();
    this.removedVolumes = [];
    this.creates = [];
    this.seq = 0;
    this.failNextCreate = null;
  }

  /** 测试仪表：改写某容器的 owner 标签——模拟共享 daemon 上其他项目的容器；
   * 传 null 表示剥掉标签，模拟升级前创建的 legacy 容器。 */
  markOwner(containerId, owner) {
    const container = this.mustGet(containerId);
    container.ownerLabel = owner;
  }

  /** undefined → runtime owner（创建行为）；null → 无标签；其余 → 覆盖值。 */
  ownerLabelOf(container) {
    if (container.ownerLabel === undefined) return this.owner;
    return container.ownerLabel;
  }

  async ping() {
    /* 替身运行时总是可用 */
  }

  async ensureVolume(name) {
    this.volumes.add(name);
  }

  async volumeExists(name) {
    return this.volumes.has(name);
  }

  async removeVolume(name) {
    this.volumes.delete(name);
    this.removedVolumes.push(name);
  }

  async create(spec) {
    if (this.failNextCreate) {
      const message = this.failNextCreate;
      this.failNextCreate = null;
      throw new Error(message);
    }
    this.seq += 1;
    const id = `fake-${String(this.seq).padStart(4, "0")}`;
    const launchToken = `lt_fake_${id}`;
    const cookieName = `dsh-auth-${sha256(spec.publicHost).slice(0, 10)}`;
    const pageCookie = `${cookieName}=page-${id}`;
    const apiCookies = new Set();
    const container = {
      id,
      spec,
      running: false,
      removed: false,
      tokenReady: false,
      launchToken,
      cookieName,
      pageCookie,
      apiCookies,
      requests: [],
      wsCount: 0,
      server: null,
      endpoint: null,
    };

    function cookieValue(header, name) {
      for (const part of String(header ?? "").split(";")) {
        const index = part.indexOf("=");
        if (index <= 0) continue;
        if (part.slice(0, index).trim() === name) return part.slice(index + 1).trim();
      }
      return null;
    }

    const server = createServer((req, res) => {
      container.requests.push({
        method: req.method ?? "GET",
        url: req.url ?? "/",
        headers: { ...req.headers },
      });
      if (req.headers.host !== spec.publicHost) {
        res.writeHead(421, { "content-type": "text/plain" });
        res.end("misdirected request");
        return;
      }
      if (!container.running || container.removed) {
        res.writeHead(503, { "content-type": "text/plain" });
        res.end("starting");
        return;
      }
      const url = new URL(req.url ?? "/", `http://${spec.publicHost}`);
      const cookie = cookieValue(req.headers.cookie, container.cookieName);
      const isPage = cookie !== null && container.pageCookie.endsWith(`=${cookie}`);
      const isApi = cookie !== null && container.apiCookies.has(cookie);

      if (url.pathname === "/study-experts/catalog" && isPage && this.expertImage) {
        res.writeHead(200, { "content-type": "application/json" });
        res.end(JSON.stringify(["cost-estimator", "planning-designer", "course-designer", "handbook-designer",
          "resource-coordinator", "material-designer", "safety-reviewer"].map(id => ({ id, version: "1.0.0" }))));
        return;
      }
      if (url.pathname === "/connect") {
        if (url.searchParams.get("token") !== launchToken) {
          res.writeHead(401, { "content-type": "text/plain" });
          res.end("unauthorized");
          return;
        }
        if (!this.healthy) {
          res.writeHead(500, { "content-type": "text/plain" });
          res.end("internal error");
          return;
        }
        const apiValue = `api-${id}-${container.apiCookies.size + 1}`;
        container.apiCookies.add(apiValue);
        res.writeHead(302, {
          location: "./api/remote.mux",
          "set-cookie": `${container.cookieName}=${apiValue}; Path=/; HttpOnly; SameSite=Lax`,
        });
        res.end();
        return;
      }

      if (url.pathname === "/events") {
        // SSE：默认 1 秒一条，允许 ?interval=<ms>&count=<n>；不写 content-length。
        const interval = Number(url.searchParams.get("interval") ?? 1000);
        const count = Number(url.searchParams.get("count") ?? 0);
        res.writeHead(200, {
          "content-type": "text/event-stream; charset=utf-8",
          "cache-control": "no-cache",
          connection: "keep-alive",
        });
        res.flushHeaders?.();
        let sent = 0;
        const timer = setInterval(() => {
          sent += 1;
          res.write(`id: ${sent}\ndata: ${JSON.stringify({ instanceId: spec.instanceId, seq: sent, at: Date.now() })}\n\n`);
          if (count > 0 && sent >= count) {
            clearInterval(timer);
            res.end();
          }
        }, Math.max(10, interval));
        timer.unref();
        req.on("close", () => clearInterval(timer));
        return;
      }

      if (url.searchParams.get("token") === launchToken) {
        if (!this.healthy) {
          res.writeHead(500, { "content-type": "text/plain" });
          res.end("internal error");
          return;
        }
        res.writeHead(303, {
          location: "/",
          "set-cookie": `${container.pageCookie}; Path=/; HttpOnly; SameSite=Lax`,
        });
        res.end();
        return;
      }
      if (url.pathname.startsWith("/plugins/") && (isPage || isApi)) {
        // 插件 bundle：?legacy=1 时返回「含旧版 DragHandle 片段」的合成 JS（即在线
        // smooth-drag 补丁会命中的那种字节），否则返回不含该片段的普通 JS。
        // 分块发送、不写 content-length，模拟 cordis 的流式 bundle 响应。
        // 两份负载各带自己的 ETag 并响应 If-None-Match，用于协议级透传回归。
        const legacy = url.searchParams.get("legacy") === "1";
        const body = legacy
          ? buildLegacyBundle()
          : `${PLUGIN_BUNDLE_PREFIX}${PLUGIN_BUNDLE_SUFFIX}`;
        const etag = `"fake-plugin-${legacy ? "legacy" : "plain"}-${Buffer.byteLength(body).toString(36)}"`;
        if (req.method !== "GET" && req.method !== "HEAD") {
          res.writeHead(405, { "content-type": "text/plain" });
          res.end("method not allowed");
          return;
        }
        if (req.headers["if-none-match"] === etag) {
          res.writeHead(304, {
            etag,
            "cache-control": "public, max-age=31536000, immutable",
            "x-plugin-fixture": legacy ? "legacy" : "plain",
          });
          res.end();
          return;
        }
        res.writeHead(200, {
          "content-type": "application/javascript; charset=utf-8",
          etag,
          "cache-control": "public, max-age=31536000, immutable",
          "x-plugin-fixture": legacy ? "legacy" : "plain",
        });
        if (req.method === "HEAD") {
          res.end();
          return;
        }
        const buf = Buffer.from(body, "utf8");
        const half = Math.floor(buf.length / 2);
        res.write(buf.subarray(0, half));
        const timer = setTimeout(() => {
          res.write(buf.subarray(half));
          res.end();
        }, 30);
        timer.unref();
        return;
      }

      if (isPage || isApi) {
        res.writeHead(200, {
          "content-type": "text/html; charset=utf-8",
          "x-fake-instance": spec.instanceId,
          "set-cookie": "fake-upstream-cookie=must-not-leak; Path=/",
        });
        res.end(`<!doctype html><title>研学工作台</title><p>${spec.instanceId}</p>`);
        return;
      }
      res.writeHead(401, { "content-type": "text/plain" });
      res.end("unauthorized");
    });

    server.on("upgrade", (req, socket) => {
      container.requests.push({
        method: "UPGRADE",
        url: req.url ?? "/",
        headers: { ...req.headers },
      });
      if (req.headers.host !== spec.publicHost || !container.running || container.removed) {
        socket.end("HTTP/1.1 421 Misdirected Request\r\nConnection: close\r\n\r\n");
        return;
      }
      const origin = req.headers.origin;
      if (origin) {
        let originHost;
        try {
          originHost = new URL(origin).host;
        } catch {
          originHost = "";
        }
        if (originHost !== spec.publicHost) {
          socket.end("HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n");
          return;
        }
      }
      const cookie = cookieValue(req.headers.cookie, container.cookieName);
      if (!cookie || !container.apiCookies.has(cookie)) {
        socket.end("HTTP/1.1 401 Unauthorized\r\nConnection: close\r\n\r\n");
        return;
      }
      const key = req.headers["sec-websocket-key"];
      if (typeof key !== "string") {
        socket.end("HTTP/1.1 400 Bad Request\r\nConnection: close\r\n\r\n");
        return;
      }
      socket.write(
        `HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${wsAccept(key)}\r\n\r\n`,
      );
      container.wsCount += 1;
      let buffer = Buffer.alloc(0);
      const heartbeat = setInterval(() => {
        if (!socket.destroyed) {
          socket.write(encodeFrame(0x1, `hb:${spec.instanceId}:${Date.now()}`));
        }
      }, 2000);
      heartbeat.unref();
      socket.on("data", (chunk) => {
        buffer = Buffer.concat([buffer, chunk]);
        const { frames, rest } = decodeFrames(buffer);
        buffer = rest;
        for (const frame of frames) {
          if (frame.opcode === 0x9) socket.write(encodeFrame(0xa, frame.payload));
          else if (frame.opcode === 0x1) {
            socket.write(encodeFrame(0x1, `echo:${frame.payload.toString("utf8")}`));
          } else if (frame.opcode === 0x8) {
            socket.end(encodeFrame(0x8, frame.payload));
          }
        }
      });
      socket.on("close", () => clearInterval(heartbeat));
      socket.on("error", () => clearInterval(heartbeat));
    });
    await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
    const address = server.address();
    container.server = server;
    container.endpoint = { host: "127.0.0.1", port: address.port };

    this.containers.set(id, container);
    this.creates.push({ id, spec });
    return { id, endpoint: container.endpoint };
  }

  async start(containerId) {
    const container = this.mustGet(containerId);
    container.running = true;
    const delay = this.startupDelayMs;
    if (delay <= 0) {
      container.tokenReady = true;
    } else {
      const timer = setTimeout(() => {
        container.tokenReady = true;
      }, delay);
      timer.unref();
    }
  }

  async stop(containerId, graceSeconds) {
    void graceSeconds;
    const container = this.containers.get(containerId);
    if (!container) return;
    container.running = false;
    container.tokenReady = false;
  }

  async remove(containerId) {
    const container = this.containers.get(containerId);
    if (!container || container.removed) return;
    container.removed = true;
    container.running = false;
    await new Promise((resolve) => container.server.close(() => resolve()));
  }

  async inspect(containerId) {
    const container = this.containers.get(containerId);
    if (!container || container.removed) return null;
    return {
      id: container.id,
      running: container.running,
      endpoint: container.endpoint,
      imageId: container.spec.image,
      labels: {
        ...container.spec.labels,
        "yx.study-profile": this.expertImage && container.spec.labels?.["yx.study-pilot"] ? "study-experts" : "study-lite",
        "yx.spawner.managed": "true",
        // ownerLabel 初值 undefined → 用 runtime owner（创建时的真实行为）；
        // 显式 null → 无 owner 标签（升级前的 legacy 容器）。
        ...(this.ownerLabelOf(container) ? { "yx.spawner.owner": this.ownerLabelOf(container) } : {}),
        "yx.instance-id": container.spec.instanceId,
        ...(container.spec.tenantId
          ? { "yx.tenant-id": container.spec.tenantId }
          : { "yx.prewarm": "true" }),
      },
    };
  }

  async readFile(containerId, path) {
    if (path !== TOKEN_PATH) return "";
    const container = this.containers.get(containerId);
    if (!container || container.removed || !container.running) return "";
    if (!container.tokenReady) return "";
    return container.launchToken;
  }

  /** 与真实运行时对齐的凭据注入：记录每次写入，供预热认领和续期断言。 */
  async replaceTenantToken(containerId, token) {
    const container = this.containers.get(containerId);
    if (!container || container.removed || !container.running) {
      throw new Error("容器不在运行，无法替换租户凭据");
    }
    container.tenantTokens = container.tenantTokens ?? [];
    container.tenantTokens.push(token);
  }

  async listManaged() {
    const infos = [];
    for (const container of this.containers.values()) {
      if (container.removed) continue;
      infos.push(await this.inspect(container.id));
    }
    return infos;
  }

  /** 测试断言辅助。 */
  mustGet(containerId) {
    const container = this.containers.get(containerId);
    if (!container) throw new Error(`未知容器 ${containerId}`);
    return container;
  }

  activeContainers() {
    return [...this.containers.values()].filter((container) => !container.removed);
  }

  createsForTenant(tenantId) {
    return this.creates.filter((entry) => entry.spec.tenantId === tenantId);
  }

  async shutdown() {
    for (const container of this.containers.values()) {
      if (!container.removed) {
        container.removed = true;
        await new Promise((resolve) => container.server.close(() => resolve()));
      }
    }
  }
}

export { sleep, TOKEN_PATH, PLUGIN_BUNDLE_PREFIX, LEGACY_DRAG_HANDLE_SNIPPET, PLUGIN_BUNDLE_SUFFIX, buildLegacyBundle };
