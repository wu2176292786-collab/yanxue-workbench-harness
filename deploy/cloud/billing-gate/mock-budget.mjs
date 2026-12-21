// 计费门禁的预算服务替身：替代 Spawner 的 /internal/credits/{reserve,settle,release}。
//
// 语义抄自 services/spawner/src/credits/budget.ts 的 HTTP 契约（不是复制它的
// PG 实现——那层逻辑有自己的测试；门禁关心的是「网关链有没有真的调用它」）：
//   - 每个请求必须带正确的 x-yx-budget-token，否则 403；
//   - reserve 幂等（同一 idempotencyKey 返回同一预留）；
//   - reserve 的金额必须 > 0；
//   - settle/release 需要存在的 reservationId。
// 每次调用追加一条 journal 记录，门禁脚本据此断言「预留/结算真的发生了」。

import { createServer } from "node:http";
import { randomUUID } from "node:crypto";

export function createMockBudget(token) {
  const journal = [];
  const reservations = new Map(); // id → record
  const byIdempotency = new Map();

  async function readJson(req) {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    try {
      return JSON.parse(Buffer.concat(chunks).toString("utf8") || "{}");
    } catch {
      return null;
    }
  }

  const server = createServer(async (req, res) => {
    const send = (status, payload) => {
      const data = Buffer.from(JSON.stringify(payload));
      res.writeHead(status, { "content-type": "application/json", "content-length": data.length });
      res.end(data);
    };
    if (req.headers["x-yx-budget-token"] !== token) {
      send(403, { error: { code: "invalid_request", message: "budget token mismatch" } });
      return;
    }
    const body = await readJson(req);
    if (!body) {
      send(400, { error: { code: "invalid_request", message: "bad json" } });
      return;
    }
    const path = new URL(req.url ?? "/", "http://budget.local").pathname;

    if (req.method === "POST" && path === "/internal/credits/reserve") {
      const amount = Number(body.amountCredits);
      const idem = String(body.idempotencyKey ?? "");
      const userId = String(body.userId ?? "");
      if (!(amount > 0) || !idem || !userId) {
        send(422, { error: { code: "insufficient_credits", message: "invalid reserve" } });
        return;
      }
      const existing = byIdempotency.get(idem);
      if (existing) {
        journal.push({ op: "reserve", id: existing.id, idem, userId, amount, duplicate: true, at: Date.now() });
        send(201, { id: existing.id, userId, amountCredits: amount, status: existing.status, expiresAt: existing.expiresAt });
        return;
      }
      const record = {
        id: `res_${randomUUID()}`,
        userId,
        amount,
        status: "active",
        expiresAt: new Date(Date.now() + 120_000).toISOString(),
      };
      reservations.set(record.id, record);
      byIdempotency.set(idem, record);
      journal.push({ op: "reserve", id: record.id, idem, userId, amount, duplicate: false, at: Date.now() });
      send(201, { id: record.id, userId, amountCredits: amount, status: "active", expiresAt: record.expiresAt });
      return;
    }

    if (req.method === "POST" && path === "/internal/credits/settle") {
      const id = String(body.reservationId ?? "");
      const record = reservations.get(id);
      if (!record) {
        send(404, { error: { code: "reservation_not_found", message: "missing" } });
        return;
      }
      const actual = Number(body.actualCredits) || 0;
      record.status = "settled";
      record.actual = actual;
      journal.push({ op: "settle", id, actualCredits: actual, at: Date.now() });
      send(200, { id, userId: record.userId, amountCredits: record.amount, status: "settled", expiresAt: record.expiresAt });
      return;
    }

    if (req.method === "POST" && path === "/internal/credits/release") {
      const id = String(body.reservationId ?? "");
      const record = reservations.get(id);
      if (!record) {
        send(404, { error: { code: "reservation_not_found", message: "missing" } });
        return;
      }
      record.status = "released";
      journal.push({ op: "release", id, at: Date.now() });
      send(200, { id, userId: record.userId, amountCredits: record.amount, status: "released", expiresAt: record.expiresAt });
      return;
    }

    send(404, { error: { code: "invalid_request", message: "not found" } });
  });

  return {
    server,
    journal,
    listen: () => new Promise((resolve) => server.listen(0, "127.0.0.1", () => resolve(`http://127.0.0.1:${server.address().port}`))),
    close: () => new Promise((resolve) => { server.closeAllConnections?.(); server.close(() => resolve()); }),
  };
}
