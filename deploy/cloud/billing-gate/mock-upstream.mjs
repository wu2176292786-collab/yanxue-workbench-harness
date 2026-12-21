// 计费门禁的上游提供者替身（mock provider）。零费用：它不起任何真实模型。
//
// 生产链是 网关前端 → LiteLLM → 收费上游；本替身扮演最末端的收费上游，
// 形状对齐 docs/deploy/mock-openai-upstream.py，但图片直接内联 b64_json——
// 生产上游正是这样返回的，而 mock-openai-upstream.py 返回的是不可解析的
// mock.local URL（compose 全链路里网关下载不到它，见该文件注释）。
//
// 支持「闸门」：每个路由可注册一个 hold，请求到齐后挂起，等门禁脚本放行——
// 用来在「已预留、未结算」的中间态断言预留记录。

import { createServer } from "node:http";
import { crc32, deflateSync } from "node:zlib";

export function buildPng(width, height) {
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 2; // color type RGB
  const chunk = (name, value) => {
    const label = Buffer.from(name);
    const size = Buffer.alloc(4);
    size.writeUInt32BE(value.length);
    const sum = Buffer.alloc(4);
    sum.writeUInt32BE(crc32(Buffer.concat([label, value])));
    return Buffer.concat([size, label, value, sum]);
  };
  const stride = width * 3 + 1;
  const raw = Buffer.alloc(stride * height); // filter byte 0 per row → verifier passes
  return Buffer.concat([
    Buffer.from("89504e470d0a1a0a", "hex"),
    chunk("IHDR", ihdr),
    chunk("IDAT", deflateSync(raw)),
    chunk("IEND", Buffer.alloc(0)),
  ]);
}

const CHAT_USAGE = { prompt_tokens: 3, completion_tokens: 1, total_tokens: 4 };
const IMAGE_USAGE = {
  input_tokens: 12,
  input_tokens_details: { image_tokens: 0, text_tokens: 12 },
  output_tokens: 100,
  total_tokens: 112,
};

function parseMultipart(contentType, body) {
  const match = /boundary=([^;]+)/.exec(contentType);
  if (!match) return { fields: new Map() };
  const boundary = `--${match[1].trim().replace(/^"|"$/g, "")}`;
  const sep = Buffer.from(boundary);
  const fields = new Map();
  let cursor = 0;
  for (;;) {
    const at = body.indexOf(sep, cursor);
    if (at < 0) break;
    const next = body.indexOf(sep, at + sep.length);
    const slice = body.subarray(at + sep.length, next < 0 ? body.length : next);
    cursor = next < 0 ? body.length : next;
    const headEnd = slice.indexOf("\r\n\r\n");
    if (headEnd < 0) continue;
    const head = slice.subarray(0, headEnd).toString("latin1");
    let content = slice.subarray(headEnd + 4);
    if (content.length >= 2 && content[content.length - 2] === 13) content = content.subarray(0, content.length - 2);
    const nameMatch = /name="([^"]+)"/.exec(head);
    if (nameMatch) fields.set(nameMatch[1], content);
  }
  return { fields };
}

export function createMockUpstream() {
  const hits = [];
  const holds = new Map(); // route tag → {waiters: [release fn], armed: bool, pending: count}
  const pngCache = new Map();
  const pngFor = (w, h) => {
    const key = `${w}x${h}`;
    if (!pngCache.has(key)) pngCache.set(key, buildPng(w, h));
    return pngCache.get(key);
  };

  function armHold(tag) {
    if (!holds.has(tag)) holds.set(tag, { waiters: [], armed: true, pending: 0 });
    holds.get(tag).armed = true;
  }
  function releaseHold(tag) {
    const hold = holds.get(tag);
    if (!hold) return;
    hold.armed = false;
    for (const release of hold.waiters.splice(0)) release();
  }
  function hitCount() {
    return hits.length;
  }
  function hitsSince(count) {
    return hits.slice(count);
  }

  async function gate(tag) {
    const hold = holds.get(tag);
    if (!hold || !hold.armed) return;
    await new Promise((resolve) => hold.waiters.push(resolve));
  }

  const server = createServer(async (req, res) => {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const body = Buffer.concat(chunks);
    const url = new URL(req.url ?? "/", "http://mock.local");
    const path = url.pathname;
    const send = (status, payload) => {
      const data = Buffer.from(JSON.stringify(payload));
      res.writeHead(status, { "content-type": "application/json", "content-length": data.length });
      res.end(data);
    };

    if (req.method === "GET" && path === "/health") {
      send(200, { ok: true });
      return;
    }
    if (req.method !== "POST") {
      send(404, { error: { message: "not found" } });
      return;
    }

    if (path === "/v1/chat/completions" || path === "/v1/messages") {
      let model = null;
      try { model = JSON.parse(body.toString("utf8")).model ?? null; } catch { /* ignore */ }
      hits.push({ path, model, at: Date.now() });
      await gate("text");
      send(200, {
        id: "mock-chat-gate",
        object: "chat.completion",
        created: Math.floor(Date.now() / 1000),
        model,
        choices: [{ index: 0, message: { role: "assistant", content: "mock-ok" }, finish_reason: "stop" }],
        usage: CHAT_USAGE,
      });
      return;
    }

    if (path === "/v1/images/generations") {
      let parsed = {};
      try { parsed = JSON.parse(body.toString("utf8")); } catch { /* ignore */ }
      const size = typeof parsed.size === "string" && /^\d{3,5}x\d{3,5}$/.test(parsed.size) ? parsed.size : "1024x1024";
      const isA5 = size === "1024x1536" || size === "1536x1024";
      const n = Number.isInteger(parsed.n) && parsed.n >= 1 ? Math.min(parsed.n, 4) : 1;
      const [w, h] = size.split("x").map(Number);
      const b64 = pngFor(w, h).toString("base64");
      hits.push({ path, model: parsed.model ?? null, n, size, at: Date.now() });
      await gate(isA5 ? "a5" : "image");
      send(200, {
        created: Math.floor(Date.now() / 1000),
        data: Array.from({ length: n }, () => ({ b64_json: b64 })),
        usage: IMAGE_USAGE,
      });
      return;
    }

    if (path === "/v1/images/edits") {
      const { fields } = parseMultipart(req.headers["content-type"] ?? "", body);
      const model = fields.get("model")?.toString("utf8") ?? null;
      const b64 = pngFor(1280, 720).toString("base64"); // PPT 16:9
      hits.push({ path, model, at: Date.now() });
      await gate("ppt");
      send(200, {
        created: Math.floor(Date.now() / 1000),
        data: [{ b64_json: b64 }],
        usage: IMAGE_USAGE,
      });
      return;
    }

    send(404, { error: { message: "not found", path } });
  });

  return {
    server,
    armHold,
    releaseHold,
    hitCount,
    hitsSince,
    listen: () => new Promise((resolve) => server.listen(0, "127.0.0.1", () => resolve(`http://127.0.0.1:${server.address().port}`))),
    close: () => new Promise((resolve) => { server.closeAllConnections?.(); server.close(() => resolve()); }),
  };
}
