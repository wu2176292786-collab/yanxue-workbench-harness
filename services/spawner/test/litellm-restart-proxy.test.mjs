/**
 * P3-2：dockerRestartViaProxy 单测——本地 HTTP 服务验证 URL/方法/状态码语义。
 */
import { test, describe, after } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";

const { dockerRestartViaProxy } = await import("../src/credits/litellm-config.ts");

function serve(handler) {
  return new Promise((resolve) => {
    const server = http.createServer(handler);
    server.listen(0, "127.0.0.1", () => resolve({ server, port: server.address().port }));
  });
}

describe("dockerRestartViaProxy（P3-2）", () => {
  const servers = [];
  after(() => {
    for (const s of servers) s.close();
  });

  async function harness(respond) {
    const hits = [];
    const { server, port } = await serve((req, res) => {
      hits.push({ method: req.method, url: req.url });
      respond(req, res);
    });
    servers.push(server);
    return { hits, base: `http://127.0.0.1:${port}` };
  }

  test("204：放行，URL/方法/query 正确", async () => {
    const { hits, base } = await harness((_req, res) => {
      res.writeHead(204);
      res.end();
    });
    await dockerRestartViaProxy("yx-cloud-litellm-1", base);
    assert.equal(hits.length, 1);
    assert.equal(hits[0].method, "POST");
    assert.equal(hits[0].url, "/containers/yx-cloud-litellm-1/restart?t=10");
  });

  test("200：同样视为成功", async () => {
    const { base } = await harness((_req, res) => {
      res.writeHead(200);
      res.end("{}");
    });
    await dockerRestartViaProxy("yx-cloud-litellm-1", base);
  });

  test("容器名特殊字符被 encode", async () => {
    const { hits, base } = await harness((_req, res) => {
      res.writeHead(204);
      res.end();
    });
    await dockerRestartViaProxy("name with space/slash", base);
    assert.equal(hits[0].url, "/containers/name%20with%20space%2Fslash/restart?t=10");
  });

  test("403（代理拒绝目标）：reject 带状态码", async () => {
    const { base } = await harness((_req, res) => {
      res.writeHead(403);
      res.end('{"message":"denied"}');
    });
    await assert.rejects(
      () => dockerRestartViaProxy("evil", base),
      /HTTP 403/,
    );
  });

  test("500：reject", async () => {
    const { base } = await harness((_req, res) => {
      res.writeHead(500);
      res.end();
    });
    await assert.rejects(() => dockerRestartViaProxy("yx-cloud-litellm-1", base), /HTTP 500/);
  });

  test("连接拒绝：reject", async () => {
    const { server, port } = await serve(() => {});
    server.close();
    await new Promise((r) => setTimeout(r, 50));
    await assert.rejects(() => dockerRestartViaProxy("yx-cloud-litellm-1", `http://127.0.0.1:${port}`));
  });

  test("服务端中途断开（响应前 RST）：reject", async () => {
    const { base } = await harness((_req, res) => {
      res.socket.destroy(); // 不写响应直接断开
    });
    await assert.rejects(() => dockerRestartViaProxy("yx-cloud-litellm-1", base));
  });
});
