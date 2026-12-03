/**
 * TASK-3.3 测试替身：模拟 Docker 容器运行时 + 实例内的 Harness HTTP 服务。
 *
 * 每个「容器」是一个真实的 node:http 服务（127.0.0.1 随机端口），按契约 v0.2
 * 实现三层探针：
 *   GET /                      无凭据        → 401
 *   GET /?token=<launch token>                → 303 + Set-Cookie
 *   GET /（带页面 Cookie）                     → 200 text/html
 * 并校验 Host 必须是该实例的公开 authority（随机子域名）。
 *
 * 容器未 start 前一律 503，start 后按 startupDelayMs 生成 token 文件，用于
 * 覆盖「token 尚未出现」的轮询路径。不访问网络、不产生费用。
 */

import { createServer } from "node:http";

const TOKEN_PATH = "/data/dsh-home/run/launch-token";

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export class FakeRuntime {
  constructor(options = {}) {
    this.startupDelayMs = options.startupDelayMs ?? 0;
    this.healthy = options.healthy ?? true;
    this.containers = new Map();
    this.volumes = new Set();
    this.removedVolumes = [];
    this.creates = [];
    this.seq = 0;
    this.failNextCreate = null;
  }

  async ping() {
    /* 替身运行时总是可用 */
  }

  async ensureVolume(name) {
    this.volumes.add(name);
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
    const pageCookie = `yx_page=${id}`;
    const container = {
      id,
      spec,
      running: false,
      removed: false,
      tokenReady: false,
      launchToken,
      pageCookie,
      server: null,
      endpoint: null,
    };

    const server = createServer((req, res) => {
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
      const cookies = String(req.headers.cookie ?? "");
      const hasCookie = cookies.split(";").map((item) => item.trim()).includes(container.pageCookie);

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
      if (hasCookie) {
        res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
        res.end(`<!doctype html><title>研学工作台</title><p>${spec.instanceId}</p>`);
        return;
      }
      res.writeHead(401, { "content-type": "text/plain" });
      res.end("unauthorized");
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
      labels: {
        "yx.spawner.managed": "true",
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

export { sleep, TOKEN_PATH };
