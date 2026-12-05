/**
 * 内网 web 代理单元测试：协议兼容、认证、SSRF、审计、限流。
 *
 * 全部流量都指向本机假上游，不访问公网、不调用付费接口。
 */
import { test, describe, before, after } from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const { createWebProxy } = await import("../src/app.ts");
const { AuditLog } = await import("../src/audit.ts");

const TOKEN = "test-platform-token";

function baseConfig(overrides = {}) {
  return {
    port: 0,
    token: TOKEN,
    upstreamBase: "http://upstream.invalid",
    upstreamKey: "upstream-secret",
    searchTimeoutMs: 3_000,
    fetchTimeoutMs: 3_000,
    maxCount: 20,
    maxSearchQueryChars: 512,
    maxFetchUrlLength: 2_048,
    maxBodyBytes: 32 * 1_024,
    maxUpstreamBytes: 5 * 1_024 * 1_024,
    rpmPerClient: 1_000,
    globalConcurrency: 8,
    auditPath: null,
    browserEnabled: false,
    browserBase: "http://browser.invalid",
    browserToken: "",
    browserProxyPort: 0,
    browserProxyUser: "yx",
    browserProxyToken: "",
    browserConcurrency: 2,
    browserTimeoutMs: 3_000,
    browserFallbackMinChars: 300,
    browserMaxTextChars: 200_000,
    browserAllowedPorts: [80, 443],
    browserMaxTunnels: 8,
    ...overrides,
  };
}

function listen(server) {
  return new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
}

async function startFakeUpstream() {
  const calls = [];
  let searchStatus = 200;
  const server = createServer((req, res) => {
    let raw = "";
    req.on("data", (chunk) => { raw += chunk; });
    req.on("end", () => {
      const body = raw ? JSON.parse(raw) : {};
      calls.push({ url: req.url, body, auth: req.headers.authorization });
      res.setHeader("content-type", "application/json");
      if (req.url === "/search") {
        if (searchStatus !== 200) {
          res.statusCode = searchStatus;
          res.end(JSON.stringify({ error: { message: "upstream failed" } }));
          return;
        }
        res.end(JSON.stringify({
          results: [
            {
              url: "https://example.com/a",
              title: "示例 A",
              snippet: "片段 A",
              summary: "摘要 A",
              date: "2026-12-01T00:00:00+00:00",
              site_icon: "ignored",
            },
            { url: "https://example.com/b", title: "示例 B", snippet: "", date: null },
            { title: "没有 url，应丢弃" },
          ],
        }));
        return;
      }
      if (req.url === "/fetch") {
        res.end(JSON.stringify({ content: `# fetched ${body.url}` }));
        return;
      }
      res.statusCode = 404;
      res.end("{}");
    });
  });
  await listen(server);
  const { port } = server.address();
  return {
    base: `http://127.0.0.1:${port}`,
    calls,
    setSearchStatus: (status) => { searchStatus = status; },
    close: () => new Promise((resolve) => server.close(resolve)),
  };
}

async function startProxy(upstream, overrides = {}, deps = {}) {
  const proxy = createWebProxy(baseConfig({ upstreamBase: upstream.base, ...overrides }), deps);
  await listen(proxy.server);
  const { port } = proxy.server.address();
  return { proxy, base: `http://127.0.0.1:${port}` };
}

async function call(base, path, { token = TOKEN, body, headers = {} } = {}) {
  const response = await fetch(`${base}${path}`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      ...(token === null ? {} : { authorization: `Bearer ${token}` }),
      ...headers,
    },
    body: JSON.stringify(body ?? {}),
  });
  const text = await response.text();
  return { status: response.status, json: text ? JSON.parse(text) : null, text };
}

describe("web-proxy", () => {
  let upstream;
  let proxy;
  let auditDir;

  before(async () => {
    upstream = await startFakeUpstream();
    auditDir = mkdtempSync(join(tmpdir(), "yx-web-proxy-"));
    proxy = await startProxy(upstream, { auditPath: join(auditDir, "audit.jsonl") });
  });

  after(async () => {
    await proxy.proxy.close();
    await upstream.close();
    rmSync(auditDir, { recursive: true, force: true });
  });

  test("healthz 不需要认证且不泄露密钥", async () => {
    const response = await fetch(`${proxy.base}/healthz`);
    const body = await response.json();
    assert.equal(response.status, 200);
    assert.equal(body.ok, true);
    assert.equal(body.upstreamConfigured, true);
    assert.equal(JSON.stringify(body).includes("upstream-secret"), false);
  });

  test("缺少或错误的平台令牌返回 401", async () => {
    const missing = await call(proxy.base, "/v1/tools/search", { token: null, body: { query: "x" } });
    assert.equal(missing.status, 401);
    const wrong = await call(proxy.base, "/v1/tools/search", { token: "nope", body: { query: "x" } });
    assert.equal(wrong.status, 401);
  });

  test("x-api-key 也可认证", async () => {
    const response = await fetch(`${proxy.base}/v1/tools/search`, {
      method: "POST",
      headers: { "content-type": "application/json", "x-api-key": TOKEN },
      body: JSON.stringify({ query: "研学" }),
    });
    assert.equal(response.status, 200);
  });

  test("搜索：转发 query/count/ori_question，清洗响应字段", async () => {
    const result = await call(proxy.base, "/v1/tools/search", {
      body: { query: "北京研学", count: 2, ori_question: "帮我查北京研学" },
    });
    assert.equal(result.status, 200);
    assert.equal(result.json.results.length, 2);
    assert.deepEqual(result.json.results[0], {
      url: "https://example.com/a",
      title: "示例 A",
      snippet: "片段 A",
      summary: "摘要 A",
      date: "2026-12-01T00:00:00+00:00",
    });
    assert.equal("site_icon" in result.json.results[0], false);
    const last = upstream.calls.at(-1);
    assert.equal(last.url, "/search");
    assert.equal(last.auth, "Bearer upstream-secret");
    assert.deepEqual(last.body, {
      query: "北京研学",
      count: 2,
      need_content: false,
      ori_question: "帮我查北京研学",
    });
  });

  test("搜索：count 被夹到上限，空搜索词 400", async () => {
    await call(proxy.base, "/v1/tools/search", { body: { query: "x", count: 999 } });
    assert.equal(upstream.calls.at(-1).body.count, 20);
    const empty = await call(proxy.base, "/v1/tools/search", { body: { query: "   " } });
    assert.equal(empty.status, 400);
  });

  test("抓取：公网 IP 字面量放行并转发；内网/元数据/环回被拦截", async () => {
    const ok = await call(proxy.base, "/v1/tools/fetch", { body: { url: "http://93.184.216.34/page" } });
    assert.equal(ok.status, 200);
    assert.equal(ok.json.content, "# fetched http://93.184.216.34/page");
    assert.equal(upstream.calls.at(-1).url, "/fetch");

    for (const blocked of [
      "http://127.0.0.1/",
      "http://localhost/",
      "http://169.254.169.254/latest/meta-data/",
      "http://10.0.0.1/",
      "http://192.168.1.1/",
      "http://[::1]/",
      "http://2130706433/",
      "file:///etc/password",
      "http://user:password@example.com/",
    ]) {
      const result = await call(proxy.base, "/v1/tools/fetch", { body: { url: blocked } });
      assert.equal(result.status, 400, `应拦截 ${blocked}`);
      assert.equal(result.json.error.code.startsWith("blocked") || result.json.error.code === "invalid_url", true);
    }
  });

  test("抓取：域名解析到私网时拒绝", async () => {
    const local = await startProxy(upstream, {}, {
      lookup: async () => [{ address: "10.1.2.3", family: 4 }],
    });
    const result = await call(local.base, "/v1/tools/fetch", { body: { url: "http://evil.example/" } });
    assert.equal(result.status, 400);
    assert.equal(result.json.error.code, "blocked_url");
    await local.proxy.close();
  });

  test("Anthropic Messages + web_search 兼容协议", async () => {
    const result = await call(proxy.base, "/v1/messages", {
      body: {
        model: "minimax-code/MiniMax-M3.1-Flash",
        max_tokens: 512,
        messages: [{
          role: "user",
          content: [{ type: "text", text: "Perform a web search for the query: 故宫开放时间" }],
        }],
        tools: [{ type: "web_search_20250305", name: "web_search", max_uses: 3 }],
      },
    });
    assert.equal(result.status, 200);
    const blocks = result.json.content;
    const tools = blocks.find((block) => block.type === "web_search_tool_result");
    assert.ok(tools);
    assert.equal(tools.content.length, 2);
    assert.equal(tools.content[0].type, "web_search_result");
    assert.equal(tools.content[0].url, "https://example.com/a");
    const text = blocks.find((block) => block.type === "text");
    assert.ok(text.citations.length >= 1);
    assert.equal(text.citations[0].url, "https://example.com/a");
  });

  test("上游失败归一化为 502，不泄露上游密钥", async () => {
    upstream.setSearchStatus(500);
    try {
      const result = await call(proxy.base, "/v1/tools/search", { body: { query: "x" } });
      assert.equal(result.status, 502);
      assert.equal(result.text.includes("upstream-secret"), false);
      assert.equal(result.json.error.code, "upstream_error");
    } finally {
      upstream.setSearchStatus(200);
    }
  });

  test("未配置上游密钥时返回 503", async () => {
    const noKey = await startProxy(upstream, { upstreamKey: "" });
    const result = await call(noKey.base, "/v1/tools/search", { body: { query: "x" } });
    assert.equal(result.status, 503);
    assert.equal(result.json.error.code, "upstream_not_configured");
    await noKey.proxy.close();
  });

  test("按来源 IP 限流", async () => {
    const limited = await startProxy(upstream, { rpmPerClient: 1 });
    const first = await call(limited.base, "/v1/tools/search", { body: { query: "a" } });
    const second = await call(limited.base, "/v1/tools/search", { body: { query: "b" } });
    assert.equal(first.status, 200);
    assert.equal(second.status, 429);
    assert.equal(second.json.error.code, "rate_limited");
    await limited.proxy.close();
  });

  test("显式 engine=browser 直接走浏览器并返回正文/标题", async () => {
    const calls = [];
    const browserProxy = await startProxy(upstream, {
      browserEnabled: true,
      browserToken: "browser-token",
    }, {
      browse: async (url, options) => {
        calls.push({ url, options });
        return { content: "浏览器渲染后的正文", title: "渲染标题", finalUrl: url, engine: "browser" };
      },
    });
    try {
      const result = await call(browserProxy.base, "/v1/tools/fetch", {
        body: { url: "https://93.184.216.34/js-page", engine: "browser" },
      });
      assert.equal(result.status, 200);
      assert.equal(result.json.engine, "browser");
      assert.equal(result.json.content, "浏览器渲染后的正文");
      assert.equal(result.json.title, "渲染标题");
      assert.equal(calls.length, 1);
      assert.equal(calls[0].url, "https://93.184.216.34/js-page");
    } finally {
      await browserProxy.proxy.close();
    }
  });

  test("auto：轻量抓取内容过薄时自动降级到浏览器", async () => {
    const calls = [];
    const browserProxy = await startProxy(upstream, {
      browserEnabled: true,
      browserToken: "browser-token",
      browserFallbackMinChars: 50,
    }, {
      browse: async (url) => {
        calls.push(url);
        return { content: "浏览器补全的长正文".repeat(20), title: "JS 页面", finalUrl: url, engine: "browser" };
      },
    });
    try {
      const result = await call(browserProxy.base, "/v1/tools/fetch", {
        body: { url: "https://93.184.216.34/thin" },
      });
      assert.equal(result.status, 200);
      assert.equal(result.json.engine, "browser");
      assert.equal(result.json.fallback, true);
      assert.equal(calls.length, 1);
    } finally {
      await browserProxy.proxy.close();
    }
  });

  test("auto：轻量抓取内容足够时不启动浏览器", async () => {
    let browserCalls = 0;
    const browserProxy = await startProxy(upstream, {
      browserEnabled: true,
      browserToken: "browser-token",
      browserFallbackMinChars: 1,
    }, {
      browse: async (url) => {
        browserCalls += 1;
        return { content: "不应调用", finalUrl: url, engine: "browser" };
      },
    });
    try {
      const result = await call(browserProxy.base, "/v1/tools/fetch", {
        body: { url: "https://93.184.216.34/page" },
      });
      assert.equal(result.status, 200);
      assert.equal(result.json.engine, "deepseek");
      assert.equal(result.json.content, "# fetched https://93.184.216.34/page");
      assert.equal(browserCalls, 0);
    } finally {
      await browserProxy.proxy.close();
    }
  });

  test("显式 /v1/tools/browse 也做 SSRF 拦截", async () => {
    const browserProxy = await startProxy(upstream, {
      browserEnabled: true,
      browserToken: "browser-token",
    }, {
      browse: async (url) => ({ content: "不应调用", finalUrl: url, engine: "browser" }),
    });
    try {
      const result = await call(browserProxy.base, "/v1/tools/browse", {
        body: { url: "http://169.254.169.254/latest/meta-data/" },
      });
      assert.equal(result.status, 400);
      assert.equal(result.json.error.code, "blocked_url");
    } finally {
      await browserProxy.proxy.close();
    }
  });

  test("审计日志只记录来源/操作/搜索词/URL/状态，不含响应正文与令牌", async () => {
    const lines = readFileSync(join(auditDir, "audit.jsonl"), "utf8").trim().split("\n").map(JSON.parse);
    assert.ok(lines.length >= 3);
    const searchLine = lines.find((line) => line.op === "search" && line.query === "北京研学");
    assert.equal(searchLine.client.startsWith("127.0.0.1"), true);
    assert.equal(typeof searchLine.status, "number");
    for (const line of lines) {
      assert.equal(JSON.stringify(line).includes(TOKEN), false);
      assert.equal(JSON.stringify(line).includes("upstream-secret"), false);
      assert.equal("content" in line, false);
      assert.equal("snippet" in line, false);
    }
  });
});

describe("P1-2 验证墙收尾", () => {
  async function startWallUpstream(content) {
    const calls = [];
    const server = createServer((req, res) => {
      let raw = "";
      req.on("data", (chunk) => { raw += chunk; });
      req.on("end", () => {
        calls.push({ url: req.url, body: raw ? JSON.parse(raw) : {} });
        res.setHeader("content-type", "application/json");
        res.end(JSON.stringify({ content }));
      });
    });
    await listen(server);
    const { port } = server.address();
    return {
      base: `http://127.0.0.1:${port}`,
      calls,
      close: () => new Promise((resolve) => server.close(resolve)),
    };
  }

  const WALL = "环境异常\n\n当前环境异常，完成验证后即可继续访问。\n\n去验证";

  test("轻量抓取拿到验证页时返回 422，不再当正文", async () => {
    const wall = await startWallUpstream(WALL);
    const proxy = await startProxy(wall, { browserEnabled: false });
    try {
      const result = await call(proxy.base, "/v1/tools/fetch", {
        body: { url: "https://93.184.216.34/wall", engine: "http" },
      });
      assert.equal(result.status, 422);
      assert.equal(result.json.error.code, "verification_wall");
      assert.equal(result.json.error.retryable, false);
      assert.match(result.json.error.message, /换一个来源|粘贴/);
    } finally {
      await proxy.proxy.close();
      await wall.close();
    }
  });

  test("同一链接重复抓取被工具层直接挡回，不再打上游", async () => {
    const wall = await startWallUpstream(WALL);
    const proxy = await startProxy(wall, { browserEnabled: false });
    try {
      const body = { url: "https://93.184.216.34/wall-repeat", engine: "http" };
      const first = await call(proxy.base, "/v1/tools/fetch", { body });
      assert.equal(first.status, 422);
      const second = await call(proxy.base, "/v1/tools/fetch", { body });
      assert.equal(second.status, 422);
      assert.equal(second.json.error.code, "verification_wall");
      assert.equal(wall.calls.length, 1, "第二次请求不应再调用上游");
    } finally {
      await proxy.proxy.close();
      await wall.close();
    }
  });

  test("镜像站把原链接藏在路径或 query 里，也按同一个墙拦截", async () => {
    const wall = await startWallUpstream(WALL);
    const proxy = await startProxy(wall, { browserEnabled: false });
    try {
      const direct = await call(proxy.base, "/v1/tools/fetch", {
        body: { url: "https://93.184.216.34/mirror-target", engine: "http" },
      });
      assert.equal(direct.status, 422);
      // r.jina.ai 形态：目标链接在路径里。
      const pathMirror = await call(proxy.base, "/v1/tools/fetch", {
        body: { url: "https://93.184.216.34/https://93.184.216.34/mirror-target", engine: "http" },
      });
      assert.equal(pathMirror.status, 422);
      assert.equal(pathMirror.json.error.code, "verification_wall");
      // urlreader 形态：目标链接编码在 query 里。
      const queryMirror = await call(proxy.base, "/v1/tools/fetch", {
        body: {
          url: "https://93.184.216.34/?url=https%3A%2F%2F93.184.216.34%2Fmirror-target",
          engine: "http",
        },
      });
      // 第三次撞墙触发暂停自动抓取的硬上限。
      assert.equal(queryMirror.status, 429);
      assert.equal(queryMirror.json.error.code, "verification_wall_budget");
      assert.equal(wall.calls.length, 1, "镜像请求不应再打上游");
    } finally {
      await proxy.proxy.close();
      await wall.close();
    }
  });

  test("浏览器也返回验证页时同样收尾；连续三次撞墙后暂停自动抓取", async () => {
    const wall = await startWallUpstream(WALL);
    const proxy = await startProxy(wall, {
      browserEnabled: true,
      browserToken: "browser-token",
    }, {
      browse: async (url) => ({ content: WALL, title: "Weixin Official Accounts Platform", finalUrl: url, engine: "browser" }),
    });
    try {
      for (const path of ["a", "b"]) {
        const result = await call(proxy.base, "/v1/tools/fetch", {
          body: { url: `https://93.184.216.34/${path}`, engine: "browser" },
        });
        assert.equal(result.status, 422);
        assert.equal(result.json.error.code, "verification_wall");
      }
      const third = await call(proxy.base, "/v1/tools/fetch", {
        body: { url: "https://93.184.216.34/c", engine: "browser" },
      });
      assert.equal(third.status, 429);
      assert.equal(third.json.error.code, "verification_wall_budget");
      assert.equal(third.json.error.retryable, false);
    } finally {
      await proxy.proxy.close();
      await wall.close();
    }
  });

  test("极短且无标题、或标题就是 Verify 的页面也按验证墙收尾", async () => {
    const wall = await startWallUpstream("placeholder");
    const proxy = await startProxy(wall, {
      browserEnabled: true,
      browserToken: "browser-token",
    }, {
      browse: async (url) => url.endsWith("/short")
        ? { content: "请稍后", title: "", finalUrl: url, engine: "browser" }
        : { content: "Verify", title: "Verify", finalUrl: url, engine: "browser" },
    });
    try {
      const short = await call(proxy.base, "/v1/tools/fetch", {
        body: { url: "https://93.184.216.34/short", engine: "browser" },
      });
      assert.equal(short.status, 422);
      assert.equal(short.json.error.code, "verification_wall");
      const verify = await call(proxy.base, "/v1/tools/fetch", {
        body: { url: "https://93.184.216.34/verify", engine: "browser" },
      });
      assert.equal(verify.status, 422);
      assert.equal(verify.json.error.code, "verification_wall");
    } finally {
      await proxy.proxy.close();
      await wall.close();
    }
  });

  test("正文里只是提到验证码的长文章不误判", async () => {
    const article = `# 账号安全指南\n\n${"登录时可能需要输入验证码，这是正常的安全措施。".repeat(60)}`;
    const safe = await startWallUpstream(article);
    const proxy = await startProxy(safe, { browserEnabled: false });
    try {
      const result = await call(proxy.base, "/v1/tools/fetch", {
        body: { url: "https://93.184.216.34/article", engine: "http" },
      });
      assert.equal(result.status, 200);
    } finally {
      await proxy.proxy.close();
      await safe.close();
    }
  });
});

describe("AuditLog", () => {
  test("截断超长 query 与 url", () => {
    const dir = mkdtempSync(join(tmpdir(), "yx-audit-"));
    try {
      const path = join(dir, "audit.jsonl");
      const log = new AuditLog(path);
      log.write({
        ts: "2026-12-05T00:00:00.000Z",
        client: "1.2.3.4",
        op: "search",
        query: "q".repeat(600),
        url: "https://example.com/" + "a".repeat(3_000),
        status: 200,
        ms: 5,
      });
      const line = JSON.parse(readFileSync(path, "utf8").trim());
      assert.equal(line.query.length, 512);
      assert.equal(line.url.length, 2_048);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
