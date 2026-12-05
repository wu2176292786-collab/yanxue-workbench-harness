/**
 * 内网 web 代理入口。只监听内网端口（tenant-net），不对外发布。
 */

import { createWebProxy } from "./app.ts";
import { loadConfig } from "./config.ts";

const config = loadConfig();
const proxy = createWebProxy(config);

proxy.server.listen(config.port, "0.0.0.0", () => {
  console.log(
    `web-proxy listening on :${config.port} -> ${config.upstreamBase}` +
      ` (token=${config.token ? "set" : "missing"}, upstreamKey=${config.upstreamKey ? "set" : "missing"})`,
  );
});

async function shutdown(code = 0): Promise<void> {
  await proxy.close().catch(() => undefined);
  process.exit(code);
}

process.on("SIGINT", () => void shutdown(0));
process.on("SIGTERM", () => void shutdown(0));
