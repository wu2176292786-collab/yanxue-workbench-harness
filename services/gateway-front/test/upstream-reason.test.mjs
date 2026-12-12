/**
 * 上游 400 的原因要能传到用户看得见的地方（2026-12-11 比例修复）。
 *
 * 回归的毛病：minimax-H3 拒绝超宽尺寸时上游原文是
 *   invalid params, size 1536x496: aspect ratio must be within 1:3 and 3:1 (2013)
 * 到网关这一层只剩「请求内容不完整或格式不对，请检查后重试」——用户既不知道是
 * 哪个比例不行，也不知道该换什么。这里用假上游验证：原因进了 message 和
 * details，且经过脱敏（密钥 / 虚拟钥 / 内部路径 / 链接都不漏）。
 *
 * 不连网、不需要 Redis：生图配额在这里关掉，只测错误信封与访问日志。
 */
import { test, describe, before, after, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const { createGatewayFront } = await import("../src/app.ts");
const {
  classifyInvalidRequest,
  sanitizeUpstreamMessage,
  normalizeUpstreamError,
  errorResponse,
  isErrorCode,
} = await import("../src/errors.ts");

const CONFIG = {
  port: 0,
  upstreamBase: "",
  masterKey: null,
  textModels: ["MiniMax-M3.1-Flash"],
  imageModels: ["minimax-H3", "gpt-image-2.6-flare"],
  usdPerCny: 0.139,
  perUserConcurrency: 4,
  globalConcurrency: 8,
  queueMaxWaitMs: 2000,
  queueCapacity: 50,
  maxBodyBytes: 1024 * 1024,
};

// 诊断报告里记下的上游原文（2026-12-11 实测 1536x496 → 400）。
const H3_ASPECT_BODY = {
  error: {
    message: "invalid params, size 1536x496: aspect ratio must be within 1:3 and 3:1 (2013)",
    type: "bad_request_error",
    param: null,
    code: 2013,
  },
};

let upstream;
let upstreamBase;
let front;
let frontBase;
let handler;
const logLines = [];

function startServer(server) {
  return new Promise((resolve) => server.listen(0, "127.0.0.1", () => resolve(server.address().port)));
}

before(async () => {
  upstream = createServer((req, res) => {
    let raw = "";
    req.on("data", (c) => { raw += c; });
    req.on("end", () => handler(req, res, raw));
  });
  upstreamBase = `http://127.0.0.1:${await startServer(upstream)}`;
  front = createGatewayFront(
    { ...CONFIG, upstreamBase },
    { logger: (line) => { logLines.push(line); } },
  );
  frontBase = `http://127.0.0.1:${await startServer(front.server)}`;
});

after(async () => {
  await front.close();
  await new Promise((resolve) => {
    upstream.close(resolve);
    upstream.closeAllConnections();
  });
});

beforeEach(() => {
  logLines.length = 0;
  handler = (_req, res) => {
    res.writeHead(200, { "content-type": "application/json" });
    res.end(JSON.stringify({ ok: true }));
  };
});

function post(path, payload, headers = {}) {
  return fetch(`${frontBase}${path}`, {
    method: "POST",
    headers: { authorization: "Bearer sk-test-tenant-A", "content-type": "application/json", ...headers },
    body: JSON.stringify(payload),
  });
}

function lastRequestLog() {
  const line = logLines.filter((entry) => entry.includes('"event":"gateway_request"')).at(-1);
  assert.ok(line, "没有 gateway_request 日志");
  return JSON.parse(line);
}

describe("上游 400 透传到用户可见层", () => {
  test("H3 拒绝超宽比例：用户看到的是「该模型不支持这个尺寸/比例：<上游原文>」", async () => {
    handler = (_req, res) => {
      res.writeHead(400, { "content-type": "application/json" });
      res.end(JSON.stringify(H3_ASPECT_BODY));
    };
    const res = await post("/v1/images/generations", { model: "minimax-H3", prompt: "条幅", size: "1536x496" });
    const body = JSON.parse(await res.text());
    assert.equal(res.status, 400);
    assert.equal(res.headers.get("x-yanxue-error-code"), "invalid_request");
    assert.equal(body.error.code, "invalid_request");
    assert.equal(body.error.type, "yanxue_gateway_error");
    assert.equal(
      body.error.message,
      "[YX:invalid_request] 该模型不支持这个尺寸/比例：invalid params, size 1536x496: aspect ratio must be within 1:3 and 3:1 (2013)",
    );
    assert.equal(body.error.details.reason, "unsupported_image_size");
    assert.equal(body.error.details.upstream_message, H3_ASPECT_BODY.error.message);
    assert.equal(body.error.details.action, "edit_and_retry");
  });

  test("面积不合规（area must be between）同样归到尺寸/比例", async () => {
    handler = (_req, res) => {
      res.writeHead(400, { "content-type": "application/json" });
      res.end(JSON.stringify({ error: { message: "invalid params, size 1024x342: area must be between 655360 and 20000000 (2013)", type: "bad_request_error" } }));
    };
    const res = await post("/v1/images/generations", { model: "minimax-H3", prompt: "x", size: "1024x342" });
    const body = JSON.parse(await res.text());
    assert.equal(body.error.details.reason, "unsupported_image_size");
    assert.match(body.error.message, /^\[YX:invalid_request\] 该模型不支持这个尺寸\/比例：/);
    assert.match(body.error.message, /area must be between 655360 and 20000000/);
  });

  test("与尺寸无关的 400：通用文案后面附上游原因，不再只剩一句套话", async () => {
    handler = (_req, res) => {
      res.writeHead(400, { "content-type": "application/json" });
      res.end(JSON.stringify({ error: { message: "Missing required parameter: 'prompt'", type: "invalid_request_error" } }));
    };
    const res = await post("/v1/images/generations", { model: "minimax-H3", size: "1024x1024" });
    const body = JSON.parse(await res.text());
    assert.equal(res.status, 400);
    assert.equal(body.error.details.reason, "invalid_parameters");
    assert.equal(
      body.error.message,
      "[YX:invalid_request] 请求内容不完整或格式不对，请检查后重试（上游原因：Missing required parameter: 'prompt'）",
    );
  });

  test("上游原文里的密钥、虚拟钥、内部路径、链接不会漏给用户", async () => {
    // 下面这些串都是为测试编的假值，形状分别对应：虚拟钥、Bearer 头、32 位以上的
    // 裸串（哈希 / JWT 段）、带凭据的内网地址、镜像内的绝对路径。
    const fakeKey = "sk-fakefakefake123456";
    const fakeBearer = "FAKE-BEARER-TOKEN-abcdef";
    const fakeHash = "0123456789abcdef0123456789abcdef0123456789abcdef";
    const leaky = "invalid params, size 1536x496: aspect ratio must be within 1:3 and 3:1; "
      + `retry with api_key=${fakeKey}, Authorization: Bearer ${fakeBearer} `
      + "at http://10.0.0.7:4000/v1/images/generations (config /data/dsh-home/platform/bundle/cordis.patch.yml) "
      + `hash ${fakeHash}`;
    handler = (_req, res) => {
      res.writeHead(400, { "content-type": "application/json" });
      res.end(JSON.stringify({ error: { message: leaky, type: "bad_request_error" } }));
    };
    const res = await post("/v1/images/generations", { model: "minimax-H3", prompt: "x", size: "1536x496" });
    const text = await res.text();
    const body = JSON.parse(text);
    assert.equal(body.error.details.reason, "unsupported_image_size");
    // 原因还在：
    assert.match(body.error.message, /aspect ratio must be within 1:3 and 3:1/);
    // 敏感内容没了：
    for (const secret of [fakeKey, fakeBearer, fakeHash, "10.0.0.7", "/data/dsh-home", "cordis.patch.yml"]) {
      assert.ok(!text.includes(secret), `响应里漏出了 ${secret}`);
    }
    assert.match(body.error.message, /\[已隐去\]/);
    assert.match(body.error.message, /\[路径\]/);
    assert.match(body.error.message, /\[链接\]/);
  });

  test("我们自己（litellm 钩子）带 [YX:…] 标记的文案不会被再包一层", () => {
    const normalized = normalizeUpstreamError(400, {
      error: { message: "[YX:invalid_request] 请求内容不完整或格式不对，请检查后重试（不支持的调用类型：embeddings）", type: "yanxue_gateway_error" },
    });
    assert.equal(normalized.code, "invalid_request");
    assert.equal(normalized.details.upstream_message, undefined);
    const { body } = errorResponse(normalized, "req_ABCDEFGHIJKLMNOPQRSTUVWXYZ");
    assert.equal(
      JSON.parse(body).error.message,
      "[YX:invalid_request] 请求内容不完整或格式不对，请检查后重试",
    );
  });

  test("非 400 的错误不带 upstream_message（文案保持原样）", () => {
    const normalized = normalizeUpstreamError(500, { error: { message: "boom", type: "internal_server_error" } });
    assert.equal(normalized.code, "upstream_error");
    assert.equal(normalized.details.upstream_message, undefined);
    const { body } = errorResponse(normalized, "req_ABCDEFGHIJKLMNOPQRSTUVWXYZ");
    assert.equal(JSON.parse(body).error.message, "[YX:upstream_error] 模型服务繁忙，请稍后重试");
  });

  test("credits_insufficient 能被识别（原来漏在 ENUM 外，会被误报成 invalid_request）", () => {
    assert.equal(isErrorCode("credits_insufficient"), true);
    const normalized = normalizeUpstreamError(402, {
      error: { message: "[YX:credits_insufficient] 积分余额不足，请充值后继续使用", type: "yanxue_gateway_error" },
    });
    assert.equal(normalized.code, "credits_insufficient");
    assert.equal(normalized.status, 402);
  });
});

describe("脱敏与归类（纯函数）", () => {
  test("换行压成空格，超过 200 字截断并加省略号", () => {
    // 用带空格的词：连续 32 位以上的裸串会被当成密钥遮掉，测不出截断。
    const long = "参数错误 ".repeat(100);
    assert.equal(sanitizeUpstreamMessage("a\r\nb\tc"), "a b c");
    const cut = sanitizeUpstreamMessage(long);
    assert.equal(cut.length, 201);
    assert.ok(cut.endsWith("…"));
    // 500 个连续字母数字会被当成疑似密钥整体遮掉，而不是原样透出。
    assert.equal(sanitizeUpstreamMessage("x".repeat(500)), "[已隐去]");
    assert.equal(sanitizeUpstreamMessage("  "), "");
  });

  test("路径、链接、长串、sk- 密钥、Bearer、key=value 都遮掉，尺寸与比例原文保留", () => {
    const fakeKey = "sk-fakefakefake123456";
    const fakeToken = "fake-token-value-1234567890";
    const out = sanitizeUpstreamMessage(
      `invalid params, size 1536x496: aspect ratio must be within 1:3 and 3:1 (2013) /var/lib/litellm/config.yaml C:\\Users\\x ${fakeKey} Bearer ${fakeToken} token=${fakeToken}`,
    );
    assert.match(out, /size 1536x496: aspect ratio must be within 1:3 and 3:1 \(2013\)/);
    for (const secret of ["config.yaml", "Users", fakeKey, fakeToken]) {
      assert.ok(!out.includes(secret), `漏出了 ${secret}`);
    }
  });

  test("尺寸相关与无关的 400 分得开", () => {
    assert.equal(classifyInvalidRequest("invalid params, size 1536x496: aspect ratio must be within 1:3 and 3:1 (2013)"), "unsupported_image_size");
    assert.equal(classifyInvalidRequest("invalid params, size 1024x342: area must be between 655360 and 20000000 (2013)"), "unsupported_image_size");
    assert.equal(classifyInvalidRequest("unsupported size 4096x4096"), "unsupported_image_size");
    assert.equal(classifyInvalidRequest("宽高比必须在 1:3 到 3:1 之间"), "unsupported_image_size");
    assert.equal(classifyInvalidRequest("Missing required parameter: 'prompt'"), "invalid_parameters");
    assert.equal(classifyInvalidRequest("Your prompt was rejected by our content policy"), "invalid_parameters");
  });
});

describe("访问日志补 model / size / error_code", () => {
  test("成功的生图请求：记下模型与尺寸，没有错误码", async () => {
    handler = (_req, res) => {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ data: [{ b64_json: "aGk=" }] }));
    };
    const res = await post("/v1/images/generations", { model: "minimax-H3", prompt: "x", size: "3072x1024" });
    assert.equal(res.status, 200);
    const log = lastRequestLog();
    assert.equal(log.route, "image_generation");
    assert.equal(log.model, "minimax-H3");
    assert.equal(log.size, "3072x1024");
    assert.equal(log.error_code, null);
  });

  test("被上游拒绝的生图请求：模型、尺寸、错误码都在", async () => {
    handler = (_req, res) => {
      res.writeHead(400, { "content-type": "application/json" });
      res.end(JSON.stringify(H3_ASPECT_BODY));
    };
    await post("/v1/images/generations", { model: "minimax-H3", prompt: "x", size: "1536x496" });
    const log = lastRequestLog();
    assert.equal(log.status, 400);
    assert.equal(log.model, "minimax-H3");
    assert.equal(log.size, "1536x496");
    assert.equal(log.error_code, "invalid_request");
  });

  test("白名单拦截也在日志里留下错误码；请求体和密钥不落盘", async () => {
    await post("/v1/images/generations", { model: "not-a-model", prompt: "不该出现在日志里的提示词", size: "1024x1024" });
    const log = lastRequestLog();
    assert.equal(log.error_code, "model_not_allowed");
    assert.equal(log.model, "not-a-model");
    const line = JSON.stringify(log);
    assert.ok(!line.includes("不该出现在日志里的提示词"));
    assert.ok(!line.includes("sk-test-tenant-A"));
  });

  test("size 只认尺寸形状：乱填的不进日志", async () => {
    handler = (_req, res) => {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ data: [{ b64_json: "aGk=" }] }));
    };
    await post("/v1/images/generations", { model: "minimax-H3", prompt: "x", size: "1024x1024; rm -rf /" });
    assert.equal(lastRequestLog().size, null);
  });
});

describe("与 litellm 钩子（python）的那份实现一致", () => {
  const here = dirname(fileURLToPath(import.meta.url));
  const guard = resolve(here, "..", "..", "..", "deploy", "gateway", "hooks", "yanxue_guard.py");
  let python = null;
  try {
    python = execFileSync("python3", ["--version"], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }) ? "python3" : null;
  } catch { python = null; }
  const describeIfPresent = python && existsSync(guard) ? describe : describe.skip;

  // 钩子那份是 python、网关这份是 TS，规则一样但各写各的：这里拿同一批样本
  // 比对，任何一边改了规则另一边没改都会红。镜像里没有 python3 时整组跳过。
  const SAMPLES = [
    "invalid params, size 1536x496: aspect ratio must be within 1:3 and 3:1 (2013)",
    "invalid params, size 1024x342: area must be between 655360 and 20000000 (2013)",
    "Missing required parameter: 'prompt'",
    "unsupported size 4096x4096",
    "宽高比必须在 1:3 到 3:1 之间",
    "Your prompt was rejected by our content policy",
    "参数错误 ".repeat(100),
    "x".repeat(500),
    "a\r\nb\tc",
    "invalid params, size 1536x496: aspect ratio must be within 1:3 and 3:1; retry with api_key=sk-fakefakefake123456, Authorization: Bearer FAKE-BEARER-TOKEN-abcdef at http://10.0.0.7:4000/v1/images/generations (config /data/dsh-home/platform/bundle/cordis.patch.yml) hash 0123456789abcdef0123456789abcdef0123456789abcdef",
    "invalid params, size 1536x496: aspect ratio must be within 1:3 and 3:1 (2013) /var/lib/litellm/config.yaml C:\\Users\\x sk-fakefakefake123456 Bearer fake-token-value-1234567890 token=fake-token-value-1234567890",
  ];

  describeIfPresent("同一批样本 → 同样的脱敏结果与归类", () => {
    test("sanitizeUpstreamMessage / classifyInvalidRequest", () => {
      const script = `
import importlib.util, json, pathlib, sys, types
litellm = types.ModuleType("litellm")
integrations = types.ModuleType("litellm.integrations")
custom_logger = types.ModuleType("litellm.integrations.custom_logger")
proxy = types.ModuleType("litellm.proxy")
proxy_types = types.ModuleType("litellm.proxy._types")
class CustomLogger: pass
class ProxyException(Exception): pass
custom_logger.CustomLogger = CustomLogger
proxy_types.ProxyException = ProxyException
sys.modules.update({"litellm": litellm, "litellm.integrations": integrations, "litellm.integrations.custom_logger": custom_logger, "litellm.proxy": proxy, "litellm.proxy._types": proxy_types})
spec = importlib.util.spec_from_file_location("yanxue_guard", sys.argv[1])
guard = importlib.util.module_from_spec(spec)
spec.loader.exec_module(guard)
samples = json.loads(sys.stdin.read())
print(json.dumps([{"detail": guard._safe_upstream_detail(s), "reason": guard._invalid_request_reason(s)} for s in samples], ensure_ascii=False))
`;
      const out = execFileSync("python3", ["-c", script, guard], { input: JSON.stringify(SAMPLES), encoding: "utf8" });
      const fromPython = JSON.parse(out);
      assert.equal(fromPython.length, SAMPLES.length);
      SAMPLES.forEach((sample, index) => {
        assert.equal(fromPython[index].detail, sanitizeUpstreamMessage(sample), `脱敏结果不一致：${sample.slice(0, 40)}`);
        assert.equal(fromPython[index].reason, classifyInvalidRequest(sample), `归类不一致：${sample.slice(0, 40)}`);
      });
    });
  });
});
