import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, statSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { KeyRegistry, keyFileName } from "../src/registry.ts";

function fresh() {
  const dir = mkdtempSync(join(tmpdir(), "hr-registry-"));
  return { dir, keysDir: join(dir, "keys"), registryFile: join(dir, "registry", "handbook-public-keys.json") };
}

test("首次渲染为 (tenant, instance) 生成 Ed25519 密钥并写入注册表（SPKI PEM）", async () => {
  const { dir, keysDir, registryFile } = fresh();
  const registry = new KeyRegistry(keysDir, registryFile);
  const first = await registry.privateKeyFor("t_aaa", "inst_1");
  assert.equal(first.created, true);
  const second = await registry.privateKeyFor("t_aaa", "inst_1");
  assert.equal(second.created, false);
  assert.equal(second.privateKeyPem, first.privateKeyPem);

  const json = JSON.parse(readFileSync(registryFile, "utf8"));
  assert.equal(typeof json.t_aaa.inst_1, "string");
  assert.match(json.t_aaa.inst_1, /-----BEGIN PUBLIC KEY-----/);
  // 私钥 0600
  assert.equal(statSync(join(keysDir, keyFileName("t_aaa", "inst_1"))).mode & 0o777, 0o600);
  rmSync(dir, { recursive: true, force: true });
});

test("并发首次生成同一实例不产生两把密钥、注册表不截断", async () => {
  const { dir, keysDir, registryFile } = fresh();
  const registry = new KeyRegistry(keysDir, registryFile);
  const results = await Promise.all(Array.from({ length: 8 }, () => registry.privateKeyFor("t_aaa", "inst_race")));
  const unique = new Set(results.map((r) => r.privateKeyPem));
  assert.equal(unique.size, 1);
  const json = JSON.parse(readFileSync(registryFile, "utf8"));
  assert.equal(Object.keys(json.t_aaa).length, 1);

  // 多实例并发：每个都应在注册表里
  await Promise.all(["inst_a", "inst_b", "inst_c", "inst_d"].map((id) => registry.privateKeyFor("t_aaa", id)));
  const after = JSON.parse(readFileSync(registryFile, "utf8"));
  for (const id of ["inst_a", "inst_b", "inst_c", "inst_d"]) assert.equal(typeof after.t_aaa[id], "string");
  rmSync(dir, { recursive: true, force: true });
});

test("吊销：从注册表移除并删私钥，返回是否确实存在", async () => {
  const { dir, keysDir, registryFile } = fresh();
  const registry = new KeyRegistry(keysDir, registryFile);
  await registry.privateKeyFor("t_aaa", "inst_1");
  await registry.privateKeyFor("t_aaa", "inst_2");
  assert.equal(await registry.revoke("t_aaa", "inst_1"), true);
  const json = JSON.parse(readFileSync(registryFile, "utf8"));
  assert.equal(json.t_aaa.inst_1, undefined);
  assert.equal(typeof json.t_aaa.inst_2, "string");
  assert.equal(existsSync(join(keysDir, keyFileName("t_aaa", "inst_1"))), false);
  assert.equal(await registry.revoke("t_aaa", "inst_1"), false);
  // 最后一个实例被吊销后租户键也清掉
  await registry.revoke("t_aaa", "inst_2");
  const empty = JSON.parse(readFileSync(registryFile, "utf8"));
  assert.equal(empty.t_aaa, undefined);
  rmSync(dir, { recursive: true, force: true });
});

test("注册表丢失条目时按已有私钥补回公钥（keys 卷恢复场景）", async () => {
  const { dir, keysDir, registryFile } = fresh();
  const registry = new KeyRegistry(keysDir, registryFile);
  const first = await registry.privateKeyFor("t_aaa", "inst_1");
  rmSync(registryFile, { force: true });
  const again = await registry.privateKeyFor("t_aaa", "inst_1");
  assert.equal(again.created, false);
  assert.equal(again.privateKeyPem, first.privateKeyPem);
  const json = JSON.parse(readFileSync(registryFile, "utf8"));
  assert.equal(typeof json.t_aaa.inst_1, "string");
  rmSync(dir, { recursive: true, force: true });
});

test("非法 tenantId/instanceId 拒绝（防路径穿越）", async () => {
  const { dir, keysDir, registryFile } = fresh();
  const registry = new KeyRegistry(keysDir, registryFile);
  await assert.rejects(() => registry.privateKeyFor("../etc", "inst_1"));
  await assert.rejects(() => registry.privateKeyFor("t_aaa", "../../x"));
  await assert.rejects(() => registry.revoke("t_aaa", "a/b"));
  rmSync(dir, { recursive: true, force: true });
});
