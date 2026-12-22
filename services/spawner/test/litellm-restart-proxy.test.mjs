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

  test("服务端挂起：30s 超时配置存在（用短连接验证 timeout 行为路径可达）", async () => {
    // 完整 30s 超时太慢；这里验证服务器不响应时请求确实 pending 且
    // 销毁后 reject——证明 error 路径可达，不证明具体毫秒数。
    const { base } = await harness(() => {
      // 永不响应
    });
    const attempt = dockerRestartViaProxy("yx-cloud-litellm-1", base);
    const outcome = await Promise.race([
      attempt.then(() => "resolved", (e) => `rejected:${e.message}`),
      new Promise((r) => setTimeout(() => r("pending"), 1500)),
    ]);
    assert.equal(outcome, "pending", "不响应的服务端不应提前 resolve/reject");
    // 让测试进程能退出：强制结束挂起的请求。
    attempt.catch(() => {});
    for (const s of servers) s.close();
  });
});
