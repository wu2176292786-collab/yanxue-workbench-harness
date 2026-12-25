// Destructive only to this run's random fixtures. Refuse non-local or production contexts.
// No ports or networks. redis:7-alpine is a local fixture with one /data volume.
import { once } from "node:events";
import { request } from "node:http";
import { execFileSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import assert from "node:assert/strict";
import { loadConfig } from "../../services/docker-api-proxy/src/config.ts";
import { createProxyServer } from "../../services/docker-api-proxy/src/server.ts";
import { create } from "../../services/docker-api-proxy/test/grant-request.mjs";

const socket = join(homedir(), ".docker/run/docker.sock");
const docker = (...args) => execFileSync("docker", ["--host", "unix://" + socket, ...args], { encoding: "utf8" }).trim();
assert.equal(process.platform, "darwin");
assert.equal(docker("info", "--format", "{{.Name}}"), "docker-desktop");
const image = docker("image", "inspect", "redis:7-alpine", "--format", "{{.Id}}");
const dir = mkdtempSync(join(tmpdir(), "t02-"));
const owner = "t02-" + randomBytes(8).toString("hex");
const marker = randomBytes(16).toString("hex");
async function withProxy(grant, run) {
  const file = join(dir, "map");
  const endpoint = join(dir, "api.sock");
  writeFileSync(file, JSON.stringify({ owner, volumes: [grant] }), { mode: 0o600 });
  const proxy = createProxyServer({ config: loadConfig({
    YX_PROXY_OWNER: owner, YX_PROXY_LEGACY_OWNER: "none", YX_PROXY_ALLOWED_IMAGES: image,
    YX_PROXY_TENANT_NETWORK: "none", YX_PROXY_RUNTIME: "", YX_PROXY_SOCKET: socket,
    YX_PROXY_VOLUME_GRANTS_FILE: file,
  }), logger: () => {} });
  proxy.listen(endpoint);
  await once(proxy, "listening");
  try {
    await run((expected, path, method = "GET", data) => new Promise((resolve, reject) => {
      const req = request({ socketPath: endpoint, path, method, agent: false }, res => {
        let text = "";
        res.on("data", chunk => { text += chunk; });
        res.once("end", () => {
          if (res.statusCode !== expected) reject(Error(`expected ${expected}, received ${res.statusCode} ${text.slice(0, 140)}`));
          else resolve(text);
        });
      });
      req.on("error", reject);
      req.end(data && JSON.stringify(data));
    }));
  } finally {
    await new Promise(resolve => proxy.close(resolve));
  }
}

async function rehearse(adopted) {
  const instance = "inst_" + randomBytes(8).toString("hex");
  const tenant = "t_" + randomBytes(8).toString("hex");
  const volume = (adopted ? "yx-prewarm-" + instance : "yx-tenant-" + tenant) + "-data";
  const name = "yx-inst-" + instance;
  const inspect = "/volumes/" + volume;
  const mount = "/containers/create?name=" + name;
  const run = ["run", "--rm", "--network", "none", "--user", "redis", "--read-only", "--cap-drop", "ALL", "--pull", "never"];
  const read = () => docker(...run, "-v", volume + ":/data:ro", "--entrypoint", "cat", image, "/data/check");
  assert.equal(docker("volume", "ls", "-q", "--filter", "name=" + volume), "");
  assert.equal(docker("volume", "create", volume), volume);
  let id;
  try {
    const created = docker("volume", "inspect", volume, "--format", "{{.CreatedAt}}");
    const grant = { image, volume, created, instance, tenant, original: null, mode: "use" };
    docker(...run, "-v", volume + ":/data", "--entrypoint", "sh", image, "-c", 'echo "$1" >/data/check', "_", marker);
    const body = create(grant, image, "none", "");
    await withProxy(grant, async check => {
      await check(200, inspect);
      await check(404, inspect, "DELETE");
      id = JSON.parse(await check(201, mount, "POST", body)).Id;
      assert.match(id, /^[a-f0-9]{64}$/);
      const info = JSON.parse(await check(200, "/containers/" + id + "/json"));
      assert.equal(info.Mounts[0].Name, volume);
      assert.equal(info.Mounts[0].Destination, "/data");
      assert.equal(info.HostConfig.ReadonlyRootfs, true);
      await check(403, mount, "POST", body);
    });
    await withProxy({ ...grant, mode: "hold" }, async check => {
      await check(404, inspect);
      await check(404, "/containers/" + id + "/json");
      await check(403, mount, "POST", body);
      await check(403, "/volumes/create", "POST", { Name: volume });
    });
    assert.equal(read(), marker);
    await withProxy(grant, async check => {
      await check(204, "/containers/" + id, "DELETE");
      id = null;
      assert.equal(read(), marker);
    });
    console.log(adopted ? "adopted" : "tenant", "mount/duplicate/revoke/restore/readback ok");
  } finally {
    if (id) docker("rm", id);
    docker("volume", "rm", volume);
  }
}
try {
  await rehearse(false);
  await rehearse(true);
} finally {
  rmSync(dir, { recursive: true, force: true });
}
