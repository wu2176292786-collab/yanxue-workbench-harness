/** 镜像内置插件清单：管理后台「已安装插件」的只读事实源。 */
import { test, describe } from "node:test";
import { readFileSync } from "node:fs";
import { studyPlugins } from "../scripts/study-plugins.mjs";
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
