/**
 * 用量面板生图列：Redis 指纹归属回归测试（不连真实网关/数据库）。
 *
 * 背景（2026-12-04 修复）：生图计数此前只按 user_key_hashes 归属。存量实例
 * 是 v1 之前创建的，没有这行记录，导致网关明明在 Redis 里记了张数，面板却
 * 显示「不可用」。生产网关里 LiteLLM key token == sha256(明文 key)，与
 * gateway-front 写 Redis 的指纹相同，所以把 instances.gateway_key_id
 * （keyTokens）也当作指纹来源。
 *
 * 用最小 RESP 服务器模拟 Redis 的两次 MGET，不启动真实 Redis。
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:net";

/** 读一个 RESP 命令（数组 + bulk string），不完整返回 null。 */
function parseCommand(buffer) {
  let offset = buffer.indexOf("\r\n");
  if (offset < 0) return null;
  const header = buffer.subarray(0, offset).toString("utf8");
  if (!header.startsWith("*")) return null;
  const count = Number(header.slice(1));
  offset += 2;
  const args = [];
  for (let index = 0; index < count; index += 1) {
    const lineEnd = buffer.indexOf("\r\n", offset);
    if (lineEnd < 0) return null;
    const length = Number(buffer.subarray(offset, lineEnd).toString("utf8").slice(1));
    const start = lineEnd + 2;
    const end = start + length;
    if (buffer.length < end + 2) return null;
    args.push(buffer.subarray(start, end).toString("utf8"));
    offset = end + 2;
  }
  return { args, next: offset };
}

function encodeArray(values) {
  const parts = [`*${values.length}\r\n`];
  for (const value of values) {
    if (value === null) parts.push("$-1\r\n");
    else parts.push(`$${Buffer.byteLength(String(value))}\r\n${value}\r\n`);
  }
  return Buffer.from(parts.join(""), "utf8");
}

/**
 * 最小 RESP 服务器：按请求的 key 返回配置的张数。
 * counts[keyHash] = { day, total }，未知 key 回 null。
 */
function createFakeRedis(counts) {
  const server = createServer((socket) => {
    let buffer = Buffer.alloc(0);
    socket.on("data", (chunk) => {
      buffer = Buffer.concat([buffer, chunk]);
      for (;;) {
        const command = parseCommand(buffer);
        if (!command) break;
        buffer = buffer.subarray(command.next);
        assert.equal(command.args[0], "MGET");
        const reply = command.args.slice(1).map((key) => {
          const hash = key.split(":").reverse().find((part) => counts[part]);
          if (!hash) return null;
          const value = key.includes(":total:") ? counts[hash].total : counts[hash].day;
          return String(value);
        });
        socket.write(encodeArray(reply));
      }
    });
  });
  return new Promise((resolve) => {
    server.listen(0, "127.0.0.1", () => resolve({ server, port: server.address().port }));
  });
}

test("生图计数按 key token 与明文指纹的并集归属", async () => {
  const legacyHash = "a".repeat(64); // 只有 instances.gateway_key_id，没有 user_key_hashes 行
  const registeredHash = "b".repeat(64); // user_key_hashes 已登记
  const redis = await createFakeRedis({
    [legacyHash]: { day: 3, total: 7 },
    [registeredHash]: { day: 1, total: 2 },
  });
  try {
    const { GatewayUsageStatsReader } = await import("../src/admin/stats.ts");
    const reader = new GatewayUsageStatsReader({
      redisUrl: `redis://127.0.0.1:${redis.port}`,
      redisPrefix: "yx:imgq",
      usdPerCny: 0.139,
    });
    try {
      const result = await reader.batch({
        keyTokens: new Map([["u_legacy", [legacyHash]]]),
        keyHashes: new Map([["u_registered", [registeredHash]]]),
        imageModels: [],
      });

      const legacy = result.get("u_legacy");
      assert.ok(legacy, "只有 key token 的用户也必须出现在统计里");
      assert.equal(legacy.todayImages, 3, "存量实例的当日记数必须归属到用户");
      assert.equal(legacy.totalImages, 7);

      const registered = result.get("u_registered");
      assert.equal(registered.todayImages, 1);
      assert.equal(registered.totalImages, 2);
    } finally {
      await reader.close();
    }
  } finally {
    await new Promise((resolve) => redis.server.close(resolve));
  }
});

test("Redis 不可用时生图列保持 null（不冒充 0）", async () => {
  const { GatewayUsageStatsReader } = await import("../src/admin/stats.ts");
  const reader = new GatewayUsageStatsReader({
    redisUrl: "redis://127.0.0.1:1",
    redisPrefix: "yx:imgq",
    usdPerCny: 0.139,
  });
  try {
    const result = await reader.batch({
      keyTokens: new Map([["u1", ["c".repeat(64)]]]),
      keyHashes: new Map(),
      imageModels: [],
    });
    const row = result.get("u1");
    assert.equal(row.todayImages, null);
    assert.equal(row.totalImages, null);
  } finally {
    await reader.close();
  }
});
