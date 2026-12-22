/**
 * P3-1：assertDockerProxyOwner 单测——本地 HTTP 服务模拟代理元信息端点。
 * 错配 / 非 JSON / 500 / 不可达 必须全部 ConfigError fail-fast。
 */
import { test, describe, before, after } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";

const { assertDockerProxyOwner } = await import("../src/docker-proxy-check.ts");
const { ConfigError } = await import("../src/config.ts");

function serve(handler) {
  return new Promise((resolve) => {
    const server = http.createServer(handler);
    server.listen(0, "127.0.0.1", () => resolve({ server, port: server.address().port }));
  });
}

describe("assertDockerProxyOwner（P3-1）", () => {
  const servers = [];
  after(() => {
    for (const s of servers) s.close();
  });

  async function withMeta(status, body) {
    const { server, port } = await serve((req, res) => {
      if (req.url === "/yx-proxy-meta") {
        res.writeHead(status, { "Content-Type": "application/json" });
        res.end(body);
      } else {
        res.writeHead(404);
        res.end();
      }
    });
    servers.push(server);
    return `http://127.0.0.1:${port}`;
  }

  test("owner 一致：放行", async () => {
    const base = await withMeta(200, JSON.stringify({ owner: "yx-cloud", api: "yx-docker-api-proxy/1" }));
    await assertDockerProxyOwner(base, "yx-cloud"); // 不抛即通过
  });

  test("owner 错配：ConfigError", async () => {
    const base = await withMeta(200, JSON.stringify({ owner: "yx-staging" }));
    await assert.rejects(
      () => assertDockerProxyOwner(base, "yx-cloud"),
      (error) => {
        assert.ok(error instanceof ConfigError, `应为 ConfigError，实际 ${error}`);
        assert.match(error.message, /owner 错配/);
        return true;
      },
    );
  });

  test("元信息 500：ConfigError 不可达", async () => {
    const base = await withMeta(500, "oops");
    await assert.rejects(
      () => assertDockerProxyOwner(base, "yx-cloud"),
      (error) => {
        assert.ok(error instanceof ConfigError);
        assert.match(error.message, /不可达/);
        return true;
      },
    );
  });

  test("非 JSON 响应：ConfigError", async () => {
    const base = await withMeta(200, "<html>not a proxy</html>");
    await assert.rejects(
      () => assertDockerProxyOwner(base, "yx-cloud"),
      (error) => {
        assert.ok(error instanceof ConfigError);
        assert.match(error.message, /不是合法 JSON/);
        return true;
      },
    );
  });

  test("owner 字段缺失：ConfigError 错配", async () => {
    const base = await withMeta(200, JSON.stringify({ api: "yx-docker-api-proxy/1" }));
    await assert.rejects(
      () => assertDockerProxyOwner(base, "yx-cloud"),
      (error) => {
        assert.ok(error instanceof ConfigError);
        assert.match(error.message, /owner 错配/);
        return true;
      },
    );
  });

  test("代理不可达（无监听）：ConfigError", async () => {
    // 找一个没被监听的端口。
    const { server, port } = await serve(() => {});
    server.close();
    await new Promise((r) => setTimeout(r, 50));
    await assert.rejects(
      () => assertDockerProxyOwner(`http://127.0.0.1:${port}`, "yx-cloud"),
      (error) => {
        assert.ok(error instanceof ConfigError);
        assert.match(error.message, /不可达/);
        return true;
      },
    );
  });
});
