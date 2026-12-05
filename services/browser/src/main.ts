/**
 * 内网浏览器服务入口。只监听 tenant-net，不对外发布，也没有默认路由。
 */
import { createBrowserApp } from "./app.ts";
import { loadConfig } from "./config.ts";
import { startLocalProxy, type LocalProxy } from "./local-proxy.ts";

let config = loadConfig();
let localProxy: LocalProxy | undefined;

// headless Chromium 不支持代理认证，先起一个本机转发器补 Proxy-Authorization。
if (config.proxyUrl && config.proxyUser && config.proxyPass) {
  localProxy = await startLocalProxy({
    upstreamUrl: config.proxyUrl,
    user: config.proxyUser,
    pass: config.proxyPass,
  });
  config = { ...config, proxyUrl: localProxy.url };
}

const app = createBrowserApp(config);

app.server.listen(config.port, "0.0.0.0", () => {
  console.log(
    `yx-browser listening on :${config.port}` +
      ` (token=${config.token ? "set" : "missing"}, proxy=${localProxy ? `${localProxy.url} -> ${process.env.YX_BROWSER_PROXY_URL ?? ""}` : config.proxyUrl ?? "none"}, chromium=${config.chromiumPath})`,
  );
});

async function shutdown(code = 0): Promise<void> {
  await app.close().catch(() => undefined);
  await localProxy?.close().catch(() => undefined);
  process.exit(code);
}

process.on("SIGINT", () => void shutdown(0));
process.on("SIGTERM", () => void shutdown(0));
