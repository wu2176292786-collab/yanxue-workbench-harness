/**
 * 内置插件状态合成（2026-12-08）。
 *
 * 镜像清单是事实源，数据库只保存「管理员覆盖」：停用标记与上传包的替换关系。
 * 这里把两者合成实例启动时要执行的语义，尤其是同名替换的一个关键约束：
 * 替代包被停用时不能让镜像里的旧版悄悄复活。
 */

import type { BuiltinPluginInventoryEntry } from "./builtin-inventory.ts";
import type { PlatformBuiltinPluginOverrideRow, PlatformPluginRow } from "./types.ts";

export interface BuiltinPluginState {
  packageName: string;
  version: string;
  status: "active" | "disabled" | "replaced";
  enabled: boolean;
  disabledInInstances: boolean;
  replacedBy: string | null;
  replacementEnabled: boolean | null;
  inventory: BuiltinPluginInventoryEntry;
  override: PlatformBuiltinPluginOverrideRow | null;
}

export function computeBuiltinPluginStates(input: {
  inventory: BuiltinPluginInventoryEntry[];
  uploaded: PlatformPluginRow[];
  overrides: PlatformBuiltinPluginOverrideRow[];
}): BuiltinPluginState[] {
  const overrides = new Map(input.overrides.map((row) => [row.package_name, row]));
  return input.inventory.map((entry) => {
    const override = overrides.get(entry.packageName) ?? null;
    const replacement = input.uploaded.find((row) => row.replaces_builtin === entry.packageName) ?? null;
    const explicitlyDisabled = override?.enabled === false;
    let disabledInInstances = explicitlyDisabled;
    if (replacement) {
      // 同名替换依赖 entrypoint 把 node_modules 链接改到平台包；替代包停用时
      // 必须摘除 bundle，否则镜像里的旧版会在下一次启动无声恢复。异名替换
      // 则无论替代包启停，旧 bundle 都不能再加载。
      disabledInInstances = disabledInInstances || replacement.package_name !== entry.packageName || !replacement.enabled;
    }
    const status = explicitlyDisabled ? "disabled" : replacement ? "replaced" : "active";
    return {
      packageName: entry.packageName,
      version: entry.version,
      status,
      enabled: !disabledInInstances,
      disabledInInstances,
      replacedBy: replacement?.package_name ?? null,
      replacementEnabled: replacement?.enabled ?? null,
      inventory: entry,
      override,
    };
  });
}
