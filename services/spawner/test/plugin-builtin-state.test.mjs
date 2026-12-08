/** 内置插件启停/替换语义：决定 catalog 里哪些镜像 bundle 要在实例启动时摘除。 */
import { test, describe } from "node:test";
import assert from "node:assert/strict";

const { computeBuiltinPluginStates } = await import("../src/platform/builtin-state.ts");
const { loadBuiltinPluginInventory } = await import("../src/platform/builtin-inventory.ts");

function uploaded(packageName, replacesBuiltin, enabled = true) {
  return {
    id: "pp_0123456789abcdef",
    package_name: packageName,
    version: "1.0.0",
    tarball_file: "pp_0123456789abcdef.tgz",
    enabled,
    created_by: null,
    created_at: new Date(0),
    replaces_builtin: replacesBuiltin,
  };
}

function stateFor(states, packageName) {
  return states.find((state) => state.packageName === packageName);
}

describe("builtin plugin state computation", () => {
  const inventory = loadBuiltinPluginInventory().plugins;

  test("no rows means every inventoried plugin is active and nothing is disabled", () => {
    const states = computeBuiltinPluginStates({ inventory, uploaded: [], overrides: [] });
    assert.equal(states.length, inventory.length);
    assert.ok(states.every((state) => state.status === "active"));
    assert.ok(states.every((state) => state.disabledInInstances === false));
  });

  test("an override disables a builtin plugin in instance profile assembly", () => {
    const states = computeBuiltinPluginStates({
      inventory,
      uploaded: [],
      overrides: [{ package_name: "dsh-study-radar", enabled: false, updated_by: null, updated_at: new Date(0) }],
    });
    assert.equal(stateFor(states, "dsh-study-radar").status, "disabled");
    assert.equal(stateFor(states, "dsh-study-radar").disabledInInstances, true);
    assert.equal(stateFor(states, "dsh-study-rag").disabledInInstances, false);
  });

  test("same-name replacement overrides the baked dependency but keeps the bundle active", () => {
    const states = computeBuiltinPluginStates({
      inventory,
      uploaded: [uploaded("dsh-study-rag", "dsh-study-rag")],
      overrides: [],
    });
    const state = stateFor(states, "dsh-study-rag");
    assert.equal(state.status, "replaced");
    assert.equal(state.replacedBy, "dsh-study-rag");
    assert.equal(state.disabledInInstances, false);
  });

  test("different-name replacement removes the old bundle", () => {
    const states = computeBuiltinPluginStates({
      inventory,
      uploaded: [uploaded("dsh-rag-next", "dsh-study-rag")],
      overrides: [],
    });
    const state = stateFor(states, "dsh-study-rag");
    assert.equal(state.status, "replaced");
    assert.equal(state.replacedBy, "dsh-rag-next");
    assert.equal(state.disabledInInstances, true);
  });

  test("a disabled replacement must not silently resurrect the baked original", () => {
    const states = computeBuiltinPluginStates({
      inventory,
      uploaded: [uploaded("dsh-study-rag", "dsh-study-rag", false)],
      overrides: [],
    });
    const state = stateFor(states, "dsh-study-rag");
    assert.equal(state.status, "replaced");
    assert.equal(state.replacementEnabled, false);
    assert.equal(state.disabledInInstances, true);
  });
});
