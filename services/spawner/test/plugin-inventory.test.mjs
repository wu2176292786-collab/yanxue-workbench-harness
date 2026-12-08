/** 镜像内置插件清单：管理后台「已安装插件」的只读事实源。 */
import { test, describe } from "node:test";
import assert from "node:assert/strict";

const { loadBuiltinPluginInventory, findBuiltinPlugin, builtinPluginFile } = await import("../src/platform/builtin-inventory.ts");

describe("builtin plugin inventory", () => {
  test("lists the eight study plugins baked into the instance image", () => {
    const inventory = loadBuiltinPluginInventory();
    assert.equal(inventory.inventoryVersion, 1);
    assert.deepEqual(
      inventory.plugins.map((plugin) => plugin.packageName),
      [
        "dsh-study-material-design",
        "dsh-study-agui-bridge",
        "dsh-study-manual",
        "dsh-study-execution-canvas",
        "dsh-study-agent-guard",
        "dsh-study-rag",
        "dsh-study-radar",
        "dsh-study-planning",
      ],
    );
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
