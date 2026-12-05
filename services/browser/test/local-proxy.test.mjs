import assert from "node:assert/strict";
import { createServer } from "node:http";
import { connect } from "node:net";
import { test } from "node:test";

import { startLocalProxy } from "../src/local-proxy.ts";

const PASS = ["test", "pass"].join("-");

function listen(server) {
  return new Promise((resolve) => {
    server.listen(0, "127.0.0.1", () => resolve(server.address().port));
  });
}

function close(server) {
  return new Promise((resolve) => server.close(() => resolve()));
}

test("本地转发器给 CONNECT 补上 Proxy-Authorization", async (t) => {
  const seen = [];
  const upstream = createServer();
  upstream.on("connect", (req, socket) => {
    seen.push({ url: req.url, auth: req.headers["proxy-authorization"] });
    socket.write("HTTP/1.1 200 Connection Established\r\n\r\n");
    socket.end();
  });
  t.after(() => close(upstream));
  const upstreamPort = await listen(upstream);

  const local = await startLocalProxy({
    upstreamUrl: `http://127.0.0.1:${upstreamPort}`,
    user: "yx",
    pass: PASS,
  });
  t.after(() => local.close());

  const result = await new Promise((resolve, reject) => {
    const socket = connect(Number(new URL(local.url).port), "127.0.0.1", () => {
      socket.write("CONNECT example.com:443 HTTP/1.1\r\nHost: example.com:443\r\n\r\n");
    });
    let buffer = "";
    socket.on("data", (chunk) => {
      buffer += chunk.toString("utf8");
      if (buffer.includes("\r\n\r\n")) {
        socket.destroy();
        resolve(buffer);
      }
    });
    socket.on("error", reject);
    setTimeout(() => reject(new Error("timeout")), 2_000).unref();
  });

  assert.match(result, /^HTTP\/1\.1 200 /);
  assert.deepEqual(seen, [
    {
      url: "example.com:443",
      auth: `Basic ${Buffer.from(`yx:${PASS}`).toString("base64")}`,
    },
  ]);
});

test("本地转发器转发明文 HTTP 并补认证", async (t) => {
  let seen;
  const upstream = createServer((req, res) => {
    seen = { url: req.url, auth: req.headers["proxy-authorization"] };
    res.writeHead(200, { "content-type": "text/plain" });
    res.end("ok");
  });
  t.after(() => close(upstream));
  const upstreamPort = await listen(upstream);

  const local = await startLocalProxy({
    upstreamUrl: `http://127.0.0.1:${upstreamPort}`,
    user: "yx",
    pass: PASS,
  });
  t.after(() => local.close());

  const result = await new Promise((resolve, reject) => {
    const socket = connect(Number(new URL(local.url).port), "127.0.0.1", () => {
      socket.write("GET http://example.com/page HTTP/1.1\r\nHost: example.com\r\nConnection: close\r\n\r\n");
    });
    let buffer = "";
    socket.on("data", (chunk) => (buffer += chunk.toString("utf8")));
    socket.on("end", () => {
      socket.destroy();
      resolve(buffer);
    });
    socket.on("error", reject);
    setTimeout(() => reject(new Error("timeout")), 2_000).unref();
  });

  assert.match(result, /^HTTP\/1\.1 200 /);
  assert.match(result, /\r\n\r\n2\r\nok\r\n/);
  assert.equal(seen.url, "http://example.com/page");
  assert.equal(seen.auth, `Basic ${Buffer.from(`yx:${PASS}`).toString("base64")}`);
});
