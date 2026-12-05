/**
 * 浏览器服务单元测试：鉴权、SSRF、审计、正文上限。
 *
 * 全部使用注入的假 runner，不启动 Chromium、不访问公网。
 */
import { test, describe, before, after } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const { createBrowserApp } = await import("../src/app.ts");
const { BrowserAuditLog } = await import("../src/audit.ts");

const TOKEN = "browser-test-token";

function config(overrides = {}) {
  return {
    port: 0,
    token: TOKEN,
    chromiumPath: "/usr/bin/chromium",
    proxyUrl: "http://127.0.0.1:8098",
    proxyUser: "yx",
    proxyPass: "proxy-pass",
    timeoutMs: 30_000,
    concurrency: 2,
    maxQueue: 4,
    queueWaitMs: 1_000,
    maxTextChars: 200_000,
    waitMs: 0,
    auditPath: null,
    ...overrides,
  };
}

function fakeRunner(result = {}) {
  const calls = [];
  return {
    calls,
    active: 0,
    concurrency: 2,
    async browse(url, options) {
      calls.push({ url, options });
      return {
        title: "示例标题",
        finalUrl: url,
        content: "正文".repeat(300),
        engine: "chromium",
        ms: 12,
        ...result,
      };
    },
  };
}

async function start(configOverrides = {}, runner = fakeRunner(), audit = null) {
  const app = createBrowserApp(config(configOverrides), { runner, ...(audit ? { audit } : {}) });
  await new Promise((resolve) => app.server.listen(0, "127.0.0.1", resolve));
  const { port } = app.server.address();
  return { app, runner, base: `http://127.0.0.1:${port}` };
}

async function call(base, path, { token = TOKEN, body } = {}) {
  const response = await fetch(`${base}${path}`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      ...(token === null ? {} : { authorization: `Bearer ${token}` }),
    },
    body: JSON.stringify(body ?? {}),
  });
  const text = await response.text();
  return { status: response.status, json: text ? JSON.parse(text) : null };
}

describe("yx-browser", () => {
  test("healthz 不需要认证，不泄露令牌", async () => {
    const { app, base } = await start();
    try {
      const response = await fetch(`${base}/healthz`);
      const body = await response.json();
      assert.equal(response.status, 200);
      assert.equal(body.ok, true);
      assert.equal(body.service, "yx-browser");
      assert.equal(body.tokenConfigured, true);
      assert.equal(JSON.stringify(body).includes(TOKEN), false);
    } finally {
      await app.close();
    }
  });

  test("缺少或错误令牌返回 401", async () => {
    const { app, base } = await start();
    try {
      assert.equal((await call(base, "/browse", { token: null, body: { url: "https://93.184.216.34/" } })).status, 401);
      assert.equal((await call(base, "/browse", { token: "nope", body: { url: "https://93.184.216.34/" } })).status, 401);
    } finally {
      await app.close();
    }
  });

  test("内网/元数据/环回地址在启动浏览器前被拦截", async () => {
    const { app, base, runner } = await start();
    try {
      for (const url of [
        "http://127.0.0.1/",
        "http://localhost/",
        "http://169.254.169.254/latest/meta-data/",
        "http://10.0.0.1/",
        "http://192.168.1.1/",
        "http://[::1]/",
        "file:///etc/password",
      ]) {
        const result = await call(base, "/browse", { body: { url } });
        assert.equal(result.status, 400, `应拦截 ${url}`);
        assert.equal(result.json.error.code.startsWith("blocked") || result.json.error.code === "invalid_url", true);
      }
      assert.equal(runner.calls.length, 0);
    } finally {
      await app.close();
    }
  });

  test("成功打开返回正文/标题/最终地址，并写审计（不含正文）", async () => {
    const dir = mkdtempSync(join(tmpdir(), "yx-browser-audit-"));
    const audit = new BrowserAuditLog(join(dir, "audit.jsonl"));
    const { app, base, runner } = await start({}, fakeRunner(), audit);
    try {
      const result = await call(base, "/browse", {
        body: { url: "https://93.184.216.34/page", timeoutMs: 12_000, waitMs: 0, maxChars: 1_000 },
      });
      assert.equal(result.status, 200);
      assert.equal(result.json.engine, "browser");
      assert.equal(result.json.title, "示例标题");
      assert.equal(result.json.finalUrl, "https://93.184.216.34/page");
      assert.equal(result.json.content.length, 600);
      assert.equal(runner.calls.length, 1);
      assert.equal(runner.calls[0].options.timeoutMs, 12_000);
      assert.equal(runner.calls[0].options.maxChars, 1_000);

      const line = JSON.parse(readFileSync(join(dir, "audit.jsonl"), "utf8").trim());
      assert.equal(line.op, "browse");
      assert.equal(line.status, 200);
      assert.equal(line.url, "https://93.184.216.34/page");
      assert.equal(line.bytes > 0, true);
      assert.equal("content" in line, false);
      assert.equal(JSON.stringify(line).includes(TOKEN), false);
    } finally {
      await app.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("浏览器失败映射为结构化错误", async () => {
    const failing = {
      active: 0,
      concurrency: 2,
      async browse() {
        const { BrowserError } = await import("../src/browser.ts");
        throw new BrowserError(504, "browser_timeout", "页面加载超时");
      },
    };
    const { app, base } = await start({}, failing);
    try {
      const result = await call(base, "/browse", { body: { url: "https://93.184.216.34/" } });
      assert.equal(result.status, 504);
      assert.equal(result.json.error.code, "browser_timeout");
    } finally {
      await app.close();
    }
  });
});
