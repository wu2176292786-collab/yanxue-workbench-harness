import { createGatewayFront } from "./app.ts";
import { loadFrontConfig } from "./config.ts";

const config = loadFrontConfig();
const front = createGatewayFront(config);

front.server.listen(config.port, "0.0.0.0", () => {
  // No keys, no tenant data in the log line.
  console.log(`gateway-front listening on :${config.port} -> ${config.upstreamBase}`);
});

async function shutdown(code = 0): Promise<void> {
  await front.close().catch(() => undefined);
  process.exit(code);
}

process.on("SIGINT", () => void shutdown(0));
process.on("SIGTERM", () => void shutdown(0));
