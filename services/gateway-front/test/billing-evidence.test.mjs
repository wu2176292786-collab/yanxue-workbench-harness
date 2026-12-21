/**
 * 计费证据门禁的配套测试：钉死「计量静默缺失」的事故形态。
 *
 * 这套测试不驱动模型，只证明三件事：
 * 1. 裸接线（不配积分流、不配配额开关）是 validate 放行的合法配置，
 *    而生图请求照常 200——这正是 deploy/cloud/billing-gate 要拦的事故：
 *    平台替用户白付上游费用。配置层没有任何东西阻止它发生。
 * 2. 积分流名写错时事件照常发出，只是落在没有人消费的流里——
 *    「计量存在但记账消失」同样静默。
 * 3. compose 里 gateway-front 与 spawner 的流名契约一致
 *    （spawner 默认值的字面量也钉在这里）。
 *
 * 端到端的「每条路径预留+结算证据齐全」断言在 deploy/cloud/billing-gate/
 * （mock 上游 + 真实 Redis + 真实配额 Lua），这里只锁配置与接线层面的形态。
 */
import { test, describe, before, after } from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const { createGatewayFront } = await import("../src/app.ts");
const { loadFrontConfig } = await import("../src/config.ts");

const API_KEY = "sk-test-billing-evidence"; // 测试夹具，不是凭据

function startServer(server) {
  return new Promise((resolve) => server.listen(0, "127.0.0.1", () => resolve(server.address().port)));
}

describe("billing evidence: unmetered accident shapes", () => {
  let upstream;
  let upstreamBase;

  before(async () => {
    upstream = createServer((req, res) => {
      let raw = "";
      req.on("data", (chunk) => { raw += chunk; });
      req.on("end", () => {
        let n = 1;
        try { n = Number(JSON.parse(raw).n) || 1; } catch { /* default */ }
        res.writeHead(200, { "content-type": "application/json" });
        res.end(JSON.stringify({
          created: 1,
          data: Array.from({ length: n }, () => ({ b64_json: "aGVsbG8=" })),
        }));
      });
    });
    upstreamBase = `http://127.0.0.1:${await startServer(upstream)}`;
  });

  after(async () => {
    await new Promise((resolve) => {
      upstream.close(resolve);
      upstream.closeAllConnections();
    });
  });

  test("bare wiring passes validation with metering impossible: no credit events configured", () => {
    // 只配 Redis 和上游：不配 YX_CREDITS_IMAGE_STREAM、不配 YX_IMAGE_QUOTA_ENABLED。
    const config = loadFrontConfig({
      YX_REDIS_URL: "redis://127.0.0.1:6379/15",
      YX_LITELLM_URL: upstreamBase,
    });
    assert.equal(config.creditEvents, null, "裸接线没有任何记账出口——validate 不拦");
    assert.ok(config.quota, "配额层仍在（只数张数，永远变不成积分）");
  });

  test("YX_CREDITS_EVENTS_ENABLED=0 kills metering even when the stream name is set", () => {
    const config = loadFrontConfig({
      YX_REDIS_URL: "redis://127.0.0.1:6379/15",
      YX_LITELLM_URL: upstreamBase,
      YX_CREDITS_IMAGE_STREAM: "yx:credits:image",
      YX_CREDITS_EVENTS_ENABLED: "0",
    });
    assert.equal(config.creditEvents, null);
  });

  test("a bare-wired gateway serves image generation with HTTP 200 and nothing can be billed", async () => {
    const config = loadFrontConfig({
      YX_REDIS_URL: "redis://127.0.0.1:6379/15",
      YX_LITELLM_URL: upstreamBase,
    });
    // 注入假配额存储，避免依赖真实 Redis；事故形态不受影响：
    // 配额照常 reserved→committed，但 config.creditEvents 为 null，
    // 应用层没有任何记账出口可以接线。
    const records = new Map();
    config.quota.store = {
      async reserve({ userKeyHash, day, idempotencyKey, count, limit }) {
        records.set(`${day}|${userKeyHash}|${idempotencyKey}`, { state: "reserved", reserved: count });
        return { status: "reserved", reservation: { userKeyHash, idempotencyKey, day, reserved: count }, used: count, limit, remaining: limit };
      },
      async settle({ userKeyHash, day, idempotencyKey, actual, limit }) {
        const record = records.get(`${day}|${userKeyHash}|${idempotencyKey}`);
        if (!record || record.state !== "reserved") return { applied: false, used: 0, limit, remaining: limit, actual: 0 };
        record.state = "committed";
        record.actual = actual;
        return { applied: true, used: actual, limit, remaining: limit, actual };
      },
      async release() { return { applied: true, used: 0, limit: 0, remaining: 0 }; },
      async markUnknown() { return false; },
    };
    const front = createGatewayFront(config, { logger: () => {} });
    const base = `http://127.0.0.1:${await startServer(front.server)}`;
    try {
      const res = await fetch(`${base}/v1/images/generations`, {
        method: "POST",
        headers: { authorization: `Bearer ${API_KEY}`, "content-type": "application/json" },
        body: JSON.stringify({ model: "gpt-image-2.6-flare", prompt: "a cube", n: 2 }),
      });
      assert.equal(res.status, 200, "请求照常成功——事故形态：通行但不计费");
      await res.text();
      await new Promise((resolve) => setTimeout(resolve, 100));
      const committed = [...records.values()].filter((r) => r.state === "committed");
      assert.equal(committed.length, 1, "配额结算发生了，但这个配置下没有任何地方能把结算变成积分");
    } finally {
      await front.close();
    }
  });
});

test("stream key typo: events are emitted into a stream nobody consumes", {
  skip: !process.env.YX_TEST_REDIS_URL && "requires isolated YX_TEST_REDIS_URL",
}, async (t) => {
  const { RedisClient } = await import("../../image-quota/src/index.ts");
  const typoStream = `yx:credits:image-typo-${crypto.randomUUID().slice(0, 8)}`;
  const realStream = "yx:credits:image";
  const key = crypto.randomUUID();
  const upstream = createServer((req, res) => {
    res.writeHead(200, { "content-type": "application/json" });
    res.end(JSON.stringify({ created: 1, data: [{ b64_json: "aGVsbG8=" }] }));
  });
  const upstreamBase = `http://127.0.0.1:${await startServer(upstream)}`;
  const config = loadFrontConfig({
    YX_REDIS_URL: process.env.YX_TEST_REDIS_URL,
    YX_LITELLM_URL: upstreamBase,
    YX_IMAGE_QUOTA_ENABLED: "0",
    YX_CREDITS_IMAGE_STREAM: typoStream,
  });
  assert.ok(config.creditEvents, "流名配了——配置层看起来一切正常");
  const front = createGatewayFront(config, { logger: () => {} });
  const redis = new RedisClient({ url: process.env.YX_TEST_REDIS_URL });
  const base = `http://127.0.0.1:${await startServer(front.server)}`;
  t.after(async () => {
    await front.close();
    // 只删自己造的 typo 流。规范流 yx:credits:image 本测试一个字节都没写过，
    // 绝不能 DEL——指向共享/生产 Redis 时会把未消费的计费事件整键清掉。
    await redis.command(["DEL", typoStream]);
    await redis.close();
    await new Promise((resolve) => { upstream.close(resolve); upstream.closeAllConnections(); });
  });

  // 真实流在共享的开发 Redis 里可能已有历史事件；用前后增量判断。
  const realLenBefore = Number(await redis.command(["XLEN", realStream])) || 0;

  const res = await fetch(`${base}/v1/images/generations`, {
    method: "POST",
    headers: {
      authorization: `Bearer ${key}`,
      "content-type": "application/json",
      "idempotency-key": "typo_demo_0001",
    },
    body: JSON.stringify({ model: "gpt-image-2.6-flare", prompt: "a cube", n: 1 }),
  });
  assert.equal(res.status, 200, "请求照常成功");
  await res.text();

  // 结算在响应路径上同步完成；给 Lua 里的 XADD 一点落地时间再读。
  const deadline = Date.now() + 2000;
  let typoEvents = [];
  while (Date.now() < deadline) {
    typoEvents = await redis.command(["XRANGE", typoStream, "-", "+"]);
    if (typoEvents.length > 0) break;
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  assert.equal(typoEvents.length, 1, "记账事件照常发出——只是落在了错流里");
  const realLenAfter = Number(await redis.command(["XLEN", realStream])) || 0;
  assert.equal(realLenAfter, realLenBefore, "spawner 消费的那条流里一条新事件都没有：计费静默消失");
});

test("compose contract: gateway-front and spawner share one stream name", () => {
  // 跨服务契约只存在于 compose 文件里；任何一侧改名，另一侧静默消费空气。
  // 这里用纯文本扫，不引 yaml 依赖——键行格式简单且稳定。
  const composePath = fileURLToPath(new URL("../../../deploy/cloud/docker-compose.yml", import.meta.url));
  const text = readFileSync(composePath, "utf8");
  const matches = [...text.matchAll(/^\s+YX_CREDITS_IMAGE_STREAM:\s*(\S+)\s*$/gm)].map((m) => m[1]);
  assert.ok(matches.length >= 2, `compose 里至少要有 gateway-front 与 spawner 两处流名配置，实得 ${matches.length}`);
  assert.ok(
    matches.every((value) => value === matches[0]),
    `所有 YX_CREDITS_IMAGE_STREAM 必须一致，实得 ${JSON.stringify(matches)}`,
  );
  // spawner 侧代码默认值（services/spawner/src/config.ts）的字面量也钉在这里：
  // compose 与代码默认漂移时，总有一侧消费不到事件。
  assert.equal(matches[0], "yx:credits:image", "流名必须等于 spawner 代码默认值 yx:credits:image");
});
