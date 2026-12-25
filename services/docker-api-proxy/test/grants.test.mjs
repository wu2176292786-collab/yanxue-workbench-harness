import { create } from "./grant-request.mjs";
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createServer } from "node:http";
import { once } from "node:events";
import { loadConfig } from "../src/config.ts";
import { createProxyServer } from "../src/server.ts";

const owner = "isolated";
const instance = "inst_0123456789abcdef";
const tenant = "t1";
const image = "sha256:" + "e".repeat(64);
const original = "a".repeat(64);
const volume = "yx-tenant-t1-data";
const created = "2026-12-25T01:02:03Z";
const pilotImage = "sha256:" + "b".repeat(64);
const both = { YX_PROXY_ALLOWED_IMAGES: image + " " + pilotImage };
const entry = { image, volume, created, instance, tenant, original: null, mode: "use" };

async function setup(t) {
  const dir = mkdtempSync(join(tmpdir(), "grant-"));
  const file = join(dir, "volumes");
  const socket = join(dir, "daemon.sock");
  const state = { volume: { Name: volume, CreatedAt: created, Scope: "local", Driver: "local" }, mounts: [], writes: [] };
  const daemon = createServer(async (req, res) => {
    const path = req.url.split("?")[0];
    function reply(data) {
      res.statusCode = data ? 200 : 404;
      res.end(JSON.stringify(data));
    }
    if (req.method !== "GET") {
      state.writes.push(req.url);
      res.writeHead(201).end();
    } else if (path === "/volumes/" + state.volume?.Name) reply(state.volume);
    else if (path === "/containers/json") reply(state.mounts);
    else if (path === "/containers/" + state.container?.Id + "/json") reply(state.container);
    else reply(null);
  });
  daemon.listen(socket);
  await once(daemon, "listening");
  t.after(() => { daemon.close(); rmSync(dir, { recursive: true, force: true }); });
  state.start = async (volumes, extra = {}) => {
    writeFileSync(file, JSON.stringify({ owner, volumes }), { mode: 0o600 });
    const config = loadConfig({
      YX_PROXY_OWNER: owner, YX_PROXY_LEGACY_OWNER: "none", YX_PROXY_TENANT_NETWORK: "internal",
      YX_PROXY_ALLOWED_IMAGES: image, YX_PROXY_VOLUME_GRANTS_FILE: file, YX_PROXY_SOCKET: socket, ...extra,
    });
    const proxy = createProxyServer({ config, logger: () => {} });
    proxy.listen(0, "127.0.0.1");
    await once(proxy, "listening");
    t.after(() => proxy.close());
    return (path, method = "GET", data) => fetch("http://127.0.0.1:" + proxy.address().port + path, {
      method, body: JSON.stringify(data),
    });
  };
  return state;
}

test("逐卷授权只允许查看原卷，撤销保留卷名并阻止补空卷", async t => {
  const s = await setup(t);
  const api = await s.start([entry]);
  const url = "/volumes/" + volume;
  assert.equal((await api(url)).status, 200);
  assert.equal((await api(url, "DELETE")).status, 404);
  s.volume.CreatedAt = "2026-12-26T00:00:00Z";
  assert.equal((await api(url)).status, 404);
  s.volume.CreatedAt = created;
  const revoked = await s.start([{ ...entry, mode: "hold" }]);
  assert.equal((await revoked(url)).status, 404);
  s.volume = null;
  for (const request of [api, revoked]) {
    assert.equal((await request("/volumes/create", "POST", { Name: volume })).status, 403);
  }
  assert.deepEqual(s.writes, []);
});

test("绑定清单拒绝跨主体、重复、无租户授权及全局旧归属", async t => {
  const s = await setup(t);
  for (const grants of [[{...entry, image: undefined}], [{...entry, image: "yx-harness:latest"}],
    [{...entry, image: pilotImage}], [entry, entry], [{ ...entry, tenant: "t2" }], [{ ...entry, tenant: null }],
    [{ ...entry, volume: "yx-prewarm-inst_ffffffffffffffff-data" }],
    [{ ...entry, original: "partial-id" }], [entry, { ...entry, volume: "yx-prewarm-" + instance + "-data" }]]) {
    await assert.rejects(s.start(grants), /授权/);
  }
  await assert.rejects(s.start([entry], { YX_PROXY_LEGACY_OWNER: owner }), /授权/);
});

test("同一允许名单内，普通卷与试点卷也不能互换镜像", async t => {
  const s = await setup(t);
  for (const [bound, other] of [[image, pilotImage], [pilotImage, image]]) {
    const api = await s.start([{ ...entry, image: bound }], both);
    const submit = pin => api("/containers/create?name=yx-inst-" + instance, "POST", create(entry, pin));
    assert.equal((await submit(other)).status, 403);
    assert.equal((await submit(bound)).status, 201);
  }
  assert.equal(s.writes.length, 2);
});

test("两类停机卷允许原实例重挂，拒绝认领人变更、另起实例及重复挂载", async t => {
  const s = await setup(t);
  for (const v of [volume, "yx-prewarm-" + instance + "-data"]) {
    s.volume.Name = v;
    const g = { ...entry, volume: v };
    const api = await s.start([g]);
    const submit = candidate => api("/containers/create?name=yx-inst-" + candidate.instance, "POST", create(candidate, image));
    const res = await submit(g); assert.equal(res.status, 201, await res.text());
    const before = s.writes.length;
    assert.equal((await submit({ ...g, instance: "inst_fedcba9876543210" })).status, 403);
    assert.equal((await submit({ ...g, tenant: "other" })).status, 403);
    s.mounts = [{ Id: original }];
    assert.equal((await submit(g)).status, 403);
    s.mounts = [];
    assert.equal(s.writes.length, before);
  }
});

test("只有已核定的原容器或受管重建容器可见，错误挂载、无授权和重复挂载不可操作", async t => {
  const s = await setup(t);
  const grant = { ...entry, original };
  const api = await s.start([grant], both);
  const revoke = await s.start([{ ...grant, mode: "hold" }]);
  const endpoint = "/containers/" + original;
  const list = '/containers/json?all=1&filters=' + encodeURIComponent('{"label":{"yx.spawner.managed=true":true}}');
  const labels = create(grant, image).Labels;
  s.container = { Id: original, Name: "/yx-inst-" + instance, Image: image,
    Config: { Labels: labels }, Mounts: [{ Type: "volume", Name: volume, Destination: "/data", RW: true }] };
  s.mounts = [{ Id: original, Labels: labels }];
  assert.equal((await api(endpoint + "/json")).status, 200);
  assert.equal((await (await api(list)).json()).length, 1);
  const denied = async request => {
    assert.equal((await request(endpoint + "/start", "POST")).status, 404);
    assert.equal((await (await request(list)).json()).length, 0);
  };
  await denied(revoke);
  s.container.Image = pilotImage;
  await denied(api);
  s.container.Image = image;
  s.mounts.push({ Id: "f".repeat(64) });
  await denied(api);
  s.mounts.pop();
  s.container.Mounts[0].Destination = "/tmp";
  await denied(api);
  s.container.Mounts[0].Destination = "/data";
  const noOriginal = await s.start([entry]);
  await denied(noOriginal);
  labels["yx.spawner.owner"] = owner;
  await denied(noOriginal);
  labels["yx.spawner.historical"] = "true";
  assert.equal((await noOriginal(endpoint + "/json")).status, 200);
  await denied(revoke);
  s.container.Image = pilotImage;
  await denied(api);
  assert.deepEqual(s.writes, []);
});
