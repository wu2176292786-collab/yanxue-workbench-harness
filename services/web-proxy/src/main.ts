/**
 * 内网 web 代理入口。只监听内网端口（tenant-net），不对外发布。
 *
 * 同时启动浏览器专用 CONNECT 代理（默认 8098）：浏览器容器没有默认路由，
 * 它的所有页面流量都必须经过这里出网。
 */

import { createWebProxy } from "./app.ts";
import { loadConfig } from "./config.ts";
import { createEgressProxy, type EgressProxy } from "./egress-proxy.ts";

const config = loadConfig();
const proxy = createWebProxy(config);
let egress: EgressProxy | undefined;

proxy.server.listen(config.port, "0.0.0.0", () => {
  console.log(
    `web-proxy listening on :${config.port} -> ${config.upstreamBase}` +
      ` (token=${config.token ? "set" : "missing"}, upstreamKey=${config.upstreamKey ? "set" : "missing"})`,
  );
});

if (config.browserProxyPort > 0) {
  if (!config.browserProxyToken) {
    console.warn("[web-proxy] 浏览器 CONNECT 代理未启动：YX_BROWSER_PROXY_TOKEN 为空");
  } else {
    egress = createEgressProxy({
      port: config.browserProxyPort,
      user: config.browserProxyUser,
      token: config.browserProxyToken,
      maxUrlLength: config.maxFetchUrlLength,
      connectTimeoutMs: 10_000,
      idleTimeoutMs: 60_000,
      allowedPorts: config.browserAllowedPorts,
      maxTunnels: config.browserMaxTunnels,
      auditPath: config.auditPath,
    });
    egress.server.listen(config.browserProxyPort, "0.0.0.0", () => {
      console.log(`browser CONNECT proxy listening on :${config.browserProxyPort}`);
    });
  }
}

async function shutdown(code = 0): Promise<void> {
  await Promise.allSettled([
    proxy.close(),
    egress ? egress.close() : Promise.resolve(),
  ]);
  process.exit(code);
}

process.on("SIGINT", () => void shutdown(0));
process.on("SIGTERM", () => void shutdown(0));
