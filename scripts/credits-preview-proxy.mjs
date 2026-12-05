/**
 * 本地预览代理：在 Harness（3180）前面模拟控制面的积分桥，
 * 用来在没有 Spawner/Postgres 的开发机上检查积分 UI 的真实渲染。
 *
 * 用法：node scripts/credits-preview-proxy.mjs   # 打开 http://127.0.0.1:3181
 *
 * 只是开发工具：不参与部署、不写生产数据；返回的是演示数值，
 * 真实环境由 services/spawner 的积分桥应答。
 */
import http from "node:http";
import net from "node:net";

const UPSTREAM_PORT = Number(process.env.YX_PREVIEW_UPSTREAM_PORT ?? 3180);
const PORT = Number(process.env.YX_PREVIEW_PORT ?? 3181);

const day = new Date(Date.now() + 8 * 3600_000).toISOString().slice(0, 10);
const nowIso = new Date().toISOString();

const summary = {
  balanceCredits: 38.5,
  freeRemaining: 0,
  freeDay: day,
  arrearsCredits: 0,
  availableCredits: 38.5,
  dailyFreeCredits: 50,
  todayConsumedCredits: 11.5,
  todayFreeUsedCredits: 11,
  todayCostCny: 1.15,
  monthConsumedCredits: 86,
  resetAt: `${day}T16:00:00.000Z`,
};

const entries = [
  { id: "6", kind: "consume", source: "image_count", amountCredits: -10, priceCredits: 10, freeCredits: 0, paidCredits: 10, uncoveredCredits: 0, model: "gpt-image-2.6-sunburst", inputTokens: null, outputTokens: null, imageCount: 1, day, createdAt: nowIso },
  { id: "5", kind: "consume", source: "text_token", amountCredits: -0.4, priceCredits: 0.4, freeCredits: 0.4, paidCredits: 0, uncoveredCredits: 0, model: "MiniMax-M3.1-Flash", inputTokens: 18900, outputTokens: 14300, imageCount: null, day, createdAt: new Date(Date.now() - 32 * 60_000).toISOString() },
  { id: "4", kind: "consume", source: "text_token", amountCredits: -0.3, priceCredits: 0.3, freeCredits: 0.3, paidCredits: 0, uncoveredCredits: 0, model: "MiniMax-M3.1-Flash", inputTokens: 14200, outputTokens: 10800, imageCount: null, day, createdAt: new Date(Date.now() - 95 * 60_000).toISOString() },
  { id: "3", kind: "consume", source: "image_count", amountCredits: -0.5, priceCredits: 0.5, freeCredits: 0.5, paidCredits: 0, uncoveredCredits: 0, model: "gpt-image-2.6-sunburst", inputTokens: null, outputTokens: null, imageCount: 1, day, createdAt: new Date(Date.now() - 3 * 3600_000).toISOString() },
  { id: "2", kind: "grant_free", source: "daily", amountCredits: 0, priceCredits: 0, freeCredits: 50, paidCredits: 0, uncoveredCredits: 0, model: null, inputTokens: null, outputTokens: null, imageCount: null, day, createdAt: new Date(Date.now() - 9 * 3600_000).toISOString() },
  { id: "1", kind: "grant_paid", source: "redemption", amountCredits: 50, priceCredits: 0, freeCredits: 0, paidCredits: 0, uncoveredCredits: 0, model: null, inputTokens: null, outputTokens: null, imageCount: null, day, createdAt: new Date(Date.now() - 26 * 3600_000).toISOString() },
];

const pricing = {
  cnyPerCredit: 0.1,
  dailyFreeCredits: 50,
  imageModels: [{ model: "gpt-image-2.6-sunburst", creditsPerImage: 10 }],
  textModels: [
    { model: "MiniMax-M3.1-Flash", inputCreditsPerMtok: 12, outputCreditsPerMtok: 12 },
    { model: "MiniMax-M3", inputCreditsPerMtok: 60, outputCreditsPerMtok: 120 },
  ],
};

function sendJson(res, status, payload) {
  const body = Buffer.from(JSON.stringify(payload), "utf8");
  res.writeHead(status, {
    "content-type": "application/json; charset=utf-8",
    "content-length": String(body.length),
    "cache-control": "no-store",
  });
  res.end(body);
}

const server = http.createServer((req, res) => {
  const url = new URL(req.url ?? "/", "http://local");
  if (url.pathname === "/__yx/credits/summary") {
    return sendJson(res, 200, { summary, links: { accountUrl: "https://app.anxinban.art:9500/" } });
  }
  if (url.pathname === "/__yx/credits/transactions") {
    const limit = Math.max(1, Math.min(100, Number(url.searchParams.get("limit") ?? 20) || 20));
    return sendJson(res, 200, { entries: entries.slice(0, limit) });
  }
  if (url.pathname === "/__yx/credits/pricing") {
    return sendJson(res, 200, { pricing });
  }
  // Harness 会校验 Host/Referer 一致；浏览器看到的是 3181，转发前改回上游 authority。
  const headers = { ...req.headers, host: `127.0.0.1:${UPSTREAM_PORT}` };
  for (const name of ["referer", "origin"]) {
    if (typeof headers[name] === "string") {
      headers[name] = headers[name].replaceAll(`127.0.0.1:${PORT}`, `127.0.0.1:${UPSTREAM_PORT}`);
    }
  }
  const proxied = http.request(
    {
      host: "127.0.0.1",
      port: UPSTREAM_PORT,
      path: req.url,
      method: req.method,
      headers,
    },
    upstream => {
      res.writeHead(upstream.statusCode ?? 502, upstream.headers);
      upstream.pipe(res);
    },
  );
  proxied.on("error", () => {
    if (!res.headersSent) res.writeHead(502, { "content-type": "text/plain; charset=utf-8" });
    res.end("Harness 未启动？先运行 ./start-harness.sh");
  });
  req.pipe(proxied);
});

server.on("upgrade", (req, socket, head) => {
  const upstream = net.connect(UPSTREAM_PORT, "127.0.0.1", () => {
    const lines = [`${req.method} ${req.url} HTTP/1.1`];
    for (const [name, value] of Object.entries(req.headers)) {
      if (value === undefined) continue;
      const text = Array.isArray(value) ? value.join(", ") : value;
      const rewritten = name === "host"
        ? `127.0.0.1:${UPSTREAM_PORT}`
        : name === "referer" || name === "origin"
          ? text.replaceAll(`127.0.0.1:${PORT}`, `127.0.0.1:${UPSTREAM_PORT}`)
          : text;
      lines.push(`${name}: ${rewritten}`);
    }
    upstream.write(`${lines.join("\r\n")}\r\n\r\n`);
    if (head?.length) upstream.write(head);
    socket.pipe(upstream);
    upstream.pipe(socket);
  });
  upstream.on("error", () => socket.destroy());
  socket.on("error", () => upstream.destroy());
});

server.listen(PORT, "127.0.0.1", () => {
  console.log(`[credits-preview] http://127.0.0.1:${PORT} -> harness :${UPSTREAM_PORT}（积分接口为演示数据）`);
});
