/** 镜像内置插件清单：管理后台「已安装插件」的只读事实源。 */
import { test, describe } from "node:test";
import { cpSync, mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { tmpdir } from "node:os";
import { createHash } from "node:crypto";
import { buildInventory } from "../scripts/generate-builtin-plugin-inventory.mjs";
import { profileDirs, root, studyPlugins } from "../scripts/study-plugins.mjs";
import assert from "node:assert/strict";

const { loadBuiltinPluginInventory, findBuiltinPlugin, builtinPluginFile } = await import("../src/platform/builtin-inventory.ts");

describe("builtin plugin inventory", () => {
  test("matches the study-lite profile including the context hub", () => {
    const inventory = loadBuiltinPluginInventory();
    assert.equal(inventory.inventoryVersion, 1);
    const profile = JSON.parse(readFileSync(new URL("../../../deploy/profiles/study-lite/package.json", import.meta.url)));
    const names = profile.dsh.profile.bundles.filter(name => name.startsWith("dsh-study-"));
    assert.ok(names.includes("dsh-study-context-hub"));
    assert.deepEqual(inventory.plugins.map(p => p.packageName), names);
    delete profile.dependencies["dsh-study-context-hub"];
    assert.throws(() => studyPlugins(profile), /不一致/);
    assert.ok(inventory.plugins.every((plugin) => plugin.bundledInProfile));
  });

  test("exposes human-readable capability copy and complete text file content", () => {
    const plugin = findBuiltinPlugin("dsh-study-material-design");
    assert.ok(plugin);
    assert.equal(plugin.core, true);
    assert.match(plugin.description, /研学工作台/);
    assert.ok(plugin.capabilities.includes("研学 Agent 预设"));
    const patch = builtinPluginFile(plugin, "cordis.patch.yml");
    assert.ok(patch);
    assert.equal(patch.kind, "text");
    assert.match(patch.content, /preset-study/);
    assert.ok(plugin.files.some((file) => file.path === "src/client/assets/wordmark.png" && file.kind === "binary" && !file.content));
  });

  test("file lookup is exact and rejects traversal-shaped paths", () => {
    const plugin = findBuiltinPlugin("dsh-study-rag");
    assert.ok(plugin);
    assert.equal(builtinPluginFile(plugin, "../study-rag/src/index.ts"), null);
    assert.equal(builtinPluginFile(plugin, "src/../src/index.ts"), null);
    assert.equal(builtinPluginFile(plugin, "/src/index.ts"), null);
    assert.equal(builtinPluginFile(plugin, "src/index.ts")?.path, "src/index.ts");
  });
});

test("inventory covers exported expert packs and crop script without publishing private instructions or developer scripts", t => {
  const out = mkdtempSync(join(tmpdir(), "study-builtin-export-"));
  t.after(() => rmSync(out, { recursive: true, force: true }));
  const put = (file, bytes) => {
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, bytes);
  };
  for (const plugin of profileDirs("study-experts")) {
    const manifest = JSON.parse(readFileSync(join(root, "plugins", plugin, "package.json")));
    for (const file of ["package.json", "cordis.patch.yml", manifest.main, manifest.exports?.["./client"]].filter(Boolean))
      put(join(out, plugin, file), "fixture");
  }
  for (const file of ["packs", "inspect.mjs"]) {
    cpSync(join(root, "plugins/study-experts", file), join(out, "study-experts", file), { recursive: true });
  }
  const experts = buildInventory(out, "study-experts").plugins.find(p => p.packageName === "dsh-study-experts");
  const roles = experts.files.filter(f => f.path.startsWith("packs/") && f.path.endsWith(".md"));
  assert.equal(roles.length, 7);
  assert.ok(roles.every(f => f.kind === "data" && !f.content && f.sha256));
  assert.equal(experts.files.filter(f => f.path.endsWith(".study-plugin/plugin.json")).length, 7);
  assert.equal(experts.files.filter(f => f.path.endsWith("expert.webp")).length, 7);
  assert.ok(experts.files.some(f => f.path === "inspect.mjs"));
  const name = "study-material-design";
  const relative = "scripts/crop-to-ratio.py";
  const bytes = readFileSync(join(root, "plugins", name, relative));
  put(join(out, name, relative), bytes);
  const find = inventory => inventory.plugins.find(p => p.packageName === "dsh-" + name).files;
  const script = find(buildInventory(out)).find(file => file.path === relative);
  assert.equal(script?.sha256, createHash("sha256").update(bytes).digest("hex"));
  assert.ok(!find(buildInventory()).some(file => file.path.startsWith("scripts/")));
});
