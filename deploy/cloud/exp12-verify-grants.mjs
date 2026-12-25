// Offline replay only. The proxy connects to a private fixture socket. No Docker connection.
// Input is the private inventory from exp11-volumes.py. Never log exceptions or input.
import { once } from "node:events";
import { createServer, request } from "node:http";
import { writeFileSync, unlinkSync } from "node:fs";
import { join } from "node:path";
import { loadConfig } from "../../services/docker-api-proxy/src/config.ts";
import { createProxyServer } from "../../services/docker-api-proxy/src/server.ts";
import { create } from "../../services/docker-api-proxy/test/grant-request.mjs";

async function verify(dir, { manifest, images, network, volumes, containers }) {
  const socket = join(dir, "fixture.sock");
  const file = join(dir, "grants");
  const endpoint = join(dir, "proxy.sock");
  const mounted = name => containers.filter(c => c.Mounts.some(m => m.Name === name));
  let writes = 0;
  const fixture = createServer((req, res) => {
    const url = new URL(req.url, "http://fixture");
    if (req.method !== "GET") {
      writes++;
      res.writeHead(req.method === "POST" && url.pathname === "/containers/create" ? 201 : 403).end();
      return;
    }
    const [, type, id] = url.pathname.split("/");
    const data = type === "volumes" ? volumes[id] : id === "json"
      ? mounted(JSON.parse(url.searchParams.get("filters")).volume[0])
      : containers.find(c => c.Id === id);
    res.writeHead(data ? 200 : 404).end(JSON.stringify(data));
  });
  fixture.listen(socket);
  await once(fixture, "listening");
  try {
    for (const revoke of [false, true]) {
      const grants = manifest.volumes.map(g => revoke ? { ...g, mode: "hold" } : g);
      writeFileSync(file, JSON.stringify({ ...manifest, volumes: grants }), { mode: 0o600, flag: "wx" });
      const config = loadConfig({
        YX_PROXY_OWNER: manifest.owner, YX_PROXY_LEGACY_OWNER: "exp10-unowned",
        YX_PROXY_ALLOWED_IMAGES: images, YX_PROXY_TENANT_NETWORK: network,
        YX_PROXY_VOLUME_GRANTS_FILE: file, YX_PROXY_SOCKET: socket,
      });
      unlinkSync(file);
      const proxy = createProxyServer({ config, logger: () => {} });
      proxy.listen(endpoint);
      await once(proxy, "listening");
      const check = (status, path, method = "GET", body) => new Promise((resolve, reject) => {
        const req = request({ socketPath: endpoint, path, method, agent: false }, res => {
          res.resume();
          res.once("end", () => res.statusCode === status ? resolve() : reject(Error()));
        });
        req.on("error", reject);
        req.end(body && JSON.stringify(body));
      });
      try {
        for (const g of grants) {
          const allowed = g.mode === "use";
          const before = writes;
          const url = "/volumes/" + g.volume;
          await check(allowed ? 200 : 404, url);
          await check(404, url, "DELETE");
          await check(403, "/volumes/create", "POST", { Name: g.volume });
          if (g.original) await check(allowed ? 200 : 404, "/containers/" + g.original + "/json");
          const mount = allowed && !g.original;
          for (const image of config.allowedImages) {
            await check(mount && image === g.image ? 201 : 403, "/containers/create?name=yx-inst-" + g.instance,
              "POST", create({ ...g, tenant: g.tenant ?? "unclaimed" }, image, network));
          }
          if (writes !== before + Number(mount)) throw Error();
        }
      } finally {
        await new Promise(resolve => proxy.close(resolve));
      }
    }
  } finally {
    fixture.close();
  }
}

try {
  let input = "";
  for await (const chunk of process.stdin) input += chunk;
  await verify(process.argv[2], JSON.parse(input));
} catch {
  process.exit(1);
}
