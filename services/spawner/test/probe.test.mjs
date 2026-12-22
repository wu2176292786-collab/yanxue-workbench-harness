/**
 * 管理台「添加/调整模型」探测能力的单测（不连数据库、不连外网）。
 * 返回上游全部是本机 127.0.0.1 的假服务，通过 allowPrivate 测试用豁免进入；
 * 生产路由不传这个参数，所以内网地址会被拦下（另有专门用例验证）。
 */
import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";

const {
  ProbeError,
  isBlockedIPv4,
  isBlockedIPv6,
  isBlockedAddress,
  parseTarget,
  scrub,
  explainStatus,
  listUpstreamModels,
  testUpstreamModel,
} = await import("../src/platform/probe.ts");
const { PASTE_PARSE_JS } = await import("../src/http/admin-pages.ts");
// 浏览器端粘贴解析器（借鉴 magpie pasteread.js）：直接在 Node 里执行同一段脚本。
const parseSetupPaste = new Function(`${PASTE_PARSE_JS}\nreturn parseSetupPaste;`)();

const KEY = "sk-" + crypto.randomUUID();

function startUpstream(handler) {
  const requests = [];
  const server = createServer((req, res) => {
    const chunks = [];
    req.on("data", (chunk) => chunks.push(chunk));
    req.on("end", () => {
      const raw = Buffer.concat(chunks).toString("utf8");
      const record = {
        method: req.method,
        url: req.url,
        auth: req.headers.authorization || "",
        body: raw ? JSON.parse(raw) : null,
      };
      requests.push(record);
      handler(record, req, res);
    });
  });
  return new Promise((resolve) => {
    server.listen(0, "127.0.0.1", () => {
      const { port } = server.address();
      resolve({
        server,
        requests,
        base: `http://127.0.0.1:${port}/v1`,
        close: () => new Promise((done) => server.close(() => done())),
      });
    });
  });
}

function reply(res, status, payload, headers = {}) {
  res.writeHead(status, { "content-type": "application/json", ...headers });
  res.end(typeof payload === "string" ? payload : JSON.stringify(payload));
}

describe("probe address guard", () => {
  test("blocks loopback, private, link-local/metadata, CGNAT, reserved and mapped addresses", () => {
    const blocked = [
      "127.0.0.1", "127.8.8.8", "10.0.0.1", "172.16.0.1", "172.31.255.254", "192.168.1.1",
      "169.254.169.254", "100.64.0.1", "100.127.0.1", "0.0.0.0", "224.0.0.1", "255.255.255.255",
      "192.0.2.1", "198.18.0.193", "203.0.113.9",
    ];
    for (const address of blocked) {
      assert.equal(isBlockedIPv4(address), true, `${address} should be blocked`);
      assert.equal(isBlockedAddress(address), true, `${address} should be blocked`);
    }
    const allowed = ["8.8.8.8", "1.1.1.1", "100.63.255.255", "100.128.0.1", "172.32.0.1", "172.15.255.255", "47.88.1.1"];
    for (const address of allowed) {
      assert.equal(isBlockedIPv4(address), false, `${address} should be allowed`);
    }
  });

  test("blocks IPv6 loopback, ULA, link-local, multicast, NAT64 and IPv4-mapped private", () => {
    const blocked = [
      "::1", "::", "fc00::1", "fd12:3456::1", "fe80::1", "ff02::1", "64:ff9b::7f00:1",
      "::ffff:127.0.0.1", "::ffff:10.0.0.1", "::ffff:7f00:0001", "2001:db8::1",
    ];
    for (const address of blocked) {
      assert.equal(isBlockedIPv6(address), true, `${address} should be blocked`);
      assert.equal(isBlockedAddress(address), true, `${address} should be blocked`);
    }
    assert.equal(isBlockedIPv6("2001:4860:4860::8888"), false);
    assert.equal(isBlockedIPv6("2606:4700:4700::1111"), false);
    assert.equal(isBlockedAddress("not-an-ip"), true);
  });

  test("parseTarget accepts http(s) and rejects other schemes or embedded credentials", () => {
    assert.equal(parseTarget(" https://api.deepseek.com/v1 ").href, "https://api.deepseek.com/v1");
    assert.throws(() => parseTarget("ftp://example.com/v1"), (e) => e instanceof ProbeError && e.code === "invalid_target");
    assert.throws(() => parseTarget("not a url"), (e) => e instanceof ProbeError && e.code === "invalid_target");
    assert.throws(() => parseTarget("https://user:pass@example.com/v1"), (e) => e instanceof ProbeError && e.code === "invalid_target");
  });

  test("refuses literal private IPs when allowPrivate is not set", async () => {
    for (const apiBase of ["http://127.0.0.1:9/v1", "http://169.254.169.254/latest", "http://[::1]:9/v1"]) {
      await assert.rejects(
        () => listUpstreamModels({ apiBase, apiKey: KEY }),
        (e) => e instanceof ProbeError && e.code === "blocked_target",
        apiBase,
      );
    }
  });

  test("refuses a hostname whose DNS answer is private (DNS rebinding guard at connect time)", async () => {
    const lookup = (hostname, options, callback) => {
      callback(null, [{ address: "10.1.2.3", family: 4 }]);
    };
    await assert.rejects(
      () => listUpstreamModels({ apiBase: "http://api.example.test/v1", apiKey: KEY }, { lookup }),
      (e) => e instanceof ProbeError && e.code === "blocked_target",
    );
  });
});

describe("probe list models", () => {
  test("reads OpenAI-style {data:[{id}]}, sends the key as Bearer, dedupes and sorts", async () => {
    const upstream = await startUpstream((req, _res, res) => {
      if (req.method === "GET" && req.url === "/v1/models") {
        reply(res, 200, { data: [{ id: "glm-4" }, { id: "glm-4-flash" }, { id: "glm-4" }, { id: 123 }] });
        return;
      }
      reply(res, 404, { error: "nope" });
    });
    try {
      const found = await listUpstreamModels({ apiBase: `${upstream.base}/`, apiKey: KEY }, { allowPrivate: true });
      assert.deepEqual(found.models, ["glm-4", "glm-4-flash"]);
      assert.equal(typeof found.durationMs, "number");
      assert.equal(upstream.requests.length, 1);
      assert.equal(upstream.requests[0].auth, `Bearer ${KEY}`);
    } finally {
      await upstream.close();
    }
  });

  test("accepts {models:[...]} shape as well", async () => {
    const upstream = await startUpstream((_req, _res, res) => {
      reply(res, 200, { models: [{ name: "b-model" }, { id: "a-model" }] });
    });
    try {
      const found = await listUpstreamModels({ apiBase: upstream.base, apiKey: KEY }, { allowPrivate: true });
      assert.deepEqual(found.models, ["a-model", "b-model"]);
    } finally {
      await upstream.close();
    }
  });

  test("explains 401 without echoing the key, and masks keys in upstream text", async () => {
    const upstream = await startUpstream((_req, _res, res) => {
      reply(res, 401, { error: { message: `Invalid key ${KEY} provided` } });
    });
    try {
      await assert.rejects(
        () => listUpstreamModels({ apiBase: upstream.base, apiKey: KEY }, { allowPrivate: true }),
        (e) => {
          assert.ok(e instanceof ProbeError);
          assert.equal(e.code, "bad_response");
          assert.match(e.message, /密钥不对/);
          assert.ok(!e.message.includes(KEY), "raw key must not leak");
          assert.match(e.message, /\*\*\*\*/);
          return true;
        },
      );
    } finally {
      await upstream.close();
    }
  });

  test("does not follow redirects (a redirect cannot steer the probe to an internal address)", async () => {
    const upstream = await startUpstream((_req, _res, res) => {
      res.writeHead(302, { location: "http://169.254.169.254/latest/meta-data/" });
      res.end();
    });
    try {
      await assert.rejects(
        () => listUpstreamModels({ apiBase: upstream.base, apiKey: KEY }, { allowPrivate: true }),
        (e) => e instanceof ProbeError && e.code === "bad_response" && /重定向/.test(e.message),
      );
      assert.equal(upstream.requests.length, 1);
    } finally {
      await upstream.close();
    }
  });

  test("non-JSON / non-list bodies get a plain-language answer", async () => {
    const html = await startUpstream((_req, _res, res) => reply(res, 200, "<html>login</html>"));
    try {
      await assert.rejects(
        () => listUpstreamModels({ apiBase: html.base, apiKey: KEY }, { allowPrivate: true }),
        (e) => e instanceof ProbeError && e.code === "bad_response" && /不是模型列表/.test(e.message),
      );
    } finally {
      await html.close();
    }
    const odd = await startUpstream((_req, _res, res) => reply(res, 200, { hello: "world" }));
    try {
      await assert.rejects(
        () => listUpstreamModels({ apiBase: odd.base, apiKey: KEY }, { allowPrivate: true }),
        (e) => e instanceof ProbeError && e.code === "bad_response" && /格式认不出来/.test(e.message),
      );
    } finally {
      await odd.close();
    }
  });

  test("aborts oversized responses and times out slow upstreams", async () => {
    const big = await startUpstream((_req, _res, res) => reply(res, 200, { data: Array.from({ length: 200 }, (_, i) => ({ id: `model-${i}` })) }));
    try {
      await assert.rejects(
        () => listUpstreamModels({ apiBase: big.base, apiKey: KEY }, { allowPrivate: true, maxBodyBytes: 256 }),
        (e) => e instanceof ProbeError && e.code === "too_large",
      );
    } finally {
      await big.close();
    }
    const slow = await startUpstream((_req, _res, res) => {
      setTimeout(() => reply(res, 200, { data: [] }), 800).unref();
    });
    try {
      await assert.rejects(
        () => listUpstreamModels({ apiBase: slow.base, apiKey: KEY }, { allowPrivate: true, timeoutMs: 120 }),
        (e) => e instanceof ProbeError && e.code === "timeout",
      );
    } finally {
      await slow.close();
    }
  });
});

describe("probe connection test", () => {
  test("text model: sends one tiny chat request and reports the reply", async () => {
    const upstream = await startUpstream((req, _res, res) => {
      if (req.url === "/v1/chat/completions") {
        reply(res, 200, { choices: [{ finish_reason: "stop", message: { content: "好" } }] });
        return;
      }
      reply(res, 404, { error: "not found" });
    });
    try {
      const result = await testUpstreamModel(
        { apiBase: upstream.base, apiKey: KEY, model: "glm-4-flash", kind: "text" },
        { allowPrivate: true },
      );
      assert.equal(result.ok, true);
      assert.equal(result.calledModel, true);
      assert.match(result.message, /连通正常/);
      assert.match(result.message, /好/);
      assert.equal(upstream.requests.length, 1);
      const sent = upstream.requests[0];
      assert.equal(sent.method, "POST");
      assert.equal(sent.url, "/v1/chat/completions");
      assert.equal(sent.auth, `Bearer ${KEY}`);
      assert.equal(sent.body.model, "glm-4-flash");
      assert.equal(sent.body.max_tokens, 16);
      assert.equal(sent.body.stream, false);
    } finally {
      await upstream.close();
    }
  });

  test("text model: empty reply cut off by length is still a working connection; empty stop is not", async () => {
    let mode = "length";
    const upstream = await startUpstream((_req, _res, res) => {
      reply(res, 200, {
        choices: [{ finish_reason: mode, message: { content: mode === "length" ? "" : "   " } }],
      });
    });
    try {
      const cut = await testUpstreamModel(
        { apiBase: upstream.base, apiKey: KEY, model: "reasoner", kind: "text" },
        { allowPrivate: true },
      );
      assert.equal(cut.ok, true);
      assert.equal(cut.calledModel, true);
      mode = "stop";
      const empty = await testUpstreamModel(
        { apiBase: upstream.base, apiKey: KEY, model: "reasoner", kind: "text" },
        { allowPrivate: true },
      );
      assert.equal(empty.ok, false);
      assert.match(empty.message, /空内容/);
    } finally {
      await upstream.close();
    }
  });

  test("text model: upstream errors become actionable messages (404 hint, 429 hint)", async () => {
    let status = 404;
    const upstream = await startUpstream((_req, _res, res) => {
      reply(res, status, { error: { message: status === 404 ? "model not found" : "rate limit" } });
    });
    try {
      const missing = await testUpstreamModel(
        { apiBase: upstream.base, apiKey: KEY, model: "nope", kind: "text" },
        { allowPrivate: true },
      );
      assert.equal(missing.ok, false);
      assert.match(missing.message, /\/v1/);
      status = 429;
      const limited = await testUpstreamModel(
        { apiBase: upstream.base, apiKey: KEY, model: "busy", kind: "text" },
        { allowPrivate: true },
      );
      assert.equal(limited.ok, false);
      assert.match(limited.message, /限流|额度/);
    } finally {
      await upstream.close();
    }
  });

  test("image model: only checks list membership and never calls chat/generation", async () => {
    let listStatus = 200;
    const upstream = await startUpstream((req, _res, res) => {
      if (req.method === "GET" && req.url === "/v1/models" && listStatus === 200) {
        reply(res, 200, { data: [{ id: "gpt-image-2.6-flare" }, { id: "seedream-4" }] });
        return;
      }
      reply(res, listStatus, { error: { message: "no list endpoint" } });
    });
    try {
      const present = await testUpstreamModel(
        { apiBase: upstream.base, apiKey: KEY, model: "gpt-image-2.6-flare", kind: "image" },
        { allowPrivate: true },
      );
      assert.equal(present.ok, true);
      assert.equal(present.calledModel, false);
      assert.match(present.message, /不会真的出图/);

      const missing = await testUpstreamModel(
        { apiBase: upstream.base, apiKey: KEY, model: "not-there", kind: "image" },
        { allowPrivate: true },
      );
      assert.equal(missing.ok, false);
      assert.match(missing.message, /没有/);

      listStatus = 404;
      const unsupported = await testUpstreamModel(
        { apiBase: upstream.base, apiKey: KEY, model: "seedream-4", kind: "image" },
        { allowPrivate: true },
      );
      assert.equal(unsupported.ok, false);
      assert.match(unsupported.message, /验证不了/);
      const posted = upstream.requests.filter((r) => r.method === "POST" || r.url.includes("chat") || r.url.includes("images"));
      assert.deepEqual(posted, []);
    } finally {
      await upstream.close();
    }
  });

  test("model name is required before any network call", async () => {
    await assert.rejects(
      () => testUpstreamModel({ apiBase: "https://api.example.com/v1", apiKey: KEY, model: "  ", kind: "text" }),
      (e) => e instanceof ProbeError && e.code === "invalid_target",
    );
  });
});

describe("paste-in setup parser (borrowed from magpie pasteread.js)", () => {
  test("reads a curl command: base URL with endpoint stripped, Bearer key, and model from the JSON body", () => {
    const curl = [
      "curl https://api.deepseek.com/chat/completions \\",
      "  -H 'Content-Type: application/json' \\",
      "  -H \"Authorization: Bearer " + KEY + "\" \\",
      "  -d '{\"model\":\"deepseek-chat\",\"messages\":[{\"role\":\"user\",\"content\":\"hi\"}]}'",
    ].join("\n");
    const out = parseSetupPaste(curl);
    assert.equal(out.from, "curl");
    assert.equal(out.apiBase, "https://api.deepseek.com");
    assert.equal(out.apiKey, KEY);
    assert.equal(out.model, "deepseek-chat");
    assert.equal(out.protocol, "openai");
  });

  test("reads x-api-key, --url, --data-raw and keeps a /v1 base", () => {
    const curl = "curl --request POST --url https://api.siliconflow.cn/v1/chat/completions --header 'x-api-key: " + KEY + "' --data-raw '{\"model\":\"Qwen/Qwen3-8B\"}'";
    const out = parseSetupPaste(curl);
    assert.equal(out.apiBase, "https://api.siliconflow.cn/v1");
    assert.equal(out.apiKey, KEY);
    assert.equal(out.model, "Qwen/Qwen3-8B");
  });

  test("flags non-OpenAI protocol examples (Anthropic messages / responses) so the page can warn", () => {
    const anthropic = parseSetupPaste("curl https://api.anthropic.com/v1/messages -H 'x-api-key: " + KEY + "' -d '{\"model\":\"claude-x\"}'");
    assert.equal(anthropic.apiBase, "https://api.anthropic.com/v1");
    assert.equal(anthropic.protocol, "messages");
    assert.equal(anthropic.apiKey, KEY);
    const responses = parseSetupPaste("curl https://api.openai.com/v1/responses -H 'Authorization: Bearer " + KEY + "' -d '{\"model\":\"gpt-x\"}'");
    assert.equal(responses.apiBase, "https://api.openai.com/v1");
    assert.equal(responses.protocol, "responses");
  });

  test("placeholder keys are not treated as a real key", () => {
    const out = parseSetupPaste("curl https://api.example.com/v1/chat/completions -H 'Authorization: Bearer $OPENAI_API_KEY' -d '{\"model\":\"m\"}'");
    assert.equal(out.apiKey, "");
    assert.equal(out.placeholder, "$OPENAI_API_KEY");
    assert.equal(out.apiBase, "https://api.example.com/v1");
  });

  test("reads env lines (export / set / .env style) and plain Base URL + Key text", () => {
    const env = parseSetupPaste("export OPENAI_BASE_URL=https://api.example.com/v1\nexport OPENAI_API_KEY=" + KEY + "\nexport OPENAI_MODEL=demo-chat");
    assert.equal(env.from, "text");
    assert.equal(env.apiBase, "https://api.example.com/v1");
    assert.equal(env.apiKey, KEY);
    assert.equal(env.model, "demo-chat");

    const plain = parseSetupPaste("接口地址：https://api.example.com/v1\nAPI Key: " + KEY);
    assert.equal(plain.apiBase, "https://api.example.com/v1");
    assert.equal(plain.apiKey, KEY);
  });

  test("a pasted full endpoint or base URL alone is normalized without inventing a key", () => {
    const full = parseSetupPaste("https://api.example.com/v1/chat/completions");
    assert.equal(full.apiBase, "https://api.example.com/v1");
    assert.equal(full.apiKey, "");
    assert.equal(parseSetupPaste("https://api.example.com/v1/").apiBase, "https://api.example.com/v1");
  });

  test("plain text, a bare key, or empty text is left to the browser's normal paste", () => {
    assert.equal(parseSetupPaste("sk-only-a-key-1234567890"), null, "a bare key pastes into the key field natively");
    assert.equal(parseSetupPaste("hello world"), null);
    assert.equal(parseSetupPaste(""), null);
    assert.equal(parseSetupPaste("curl --help"), null, "curl without a target or key is not a setup");
  });
});

describe("probe text helpers", () => {
  test("scrub removes the configured key and generic token shapes, trims length", () => {
    assert.equal(scrub(`bad key ${KEY} here`, KEY), "bad key **** here");
    assert.match(scrub("Authorization: Bearer abcdefghijklmnopqrstuvwxyz012345", KEY), /\*\*\*\*/);
    assert.ok(!scrub("x".repeat(500), KEY).includes("x".repeat(300)));
    assert.equal(scrub("  many   spaces\n\tand lines  ", KEY), "many spaces and lines");
  });

  test("explainStatus maps common status codes to plain language", () => {
    assert.match(explainStatus(401, "{}", KEY), /密钥不对/);
    assert.match(explainStatus(403, "{}", KEY), /密钥不对/);
    assert.match(explainStatus(404, "{}", KEY), /\/v1/);
    assert.match(explainStatus(429, "{}", KEY), /限流|额度/);
    assert.match(explainStatus(500, "oops", KEY), /上游服务自己出错/);
    assert.match(explainStatus(418, "teapot", KEY), /418/);
  });
});
