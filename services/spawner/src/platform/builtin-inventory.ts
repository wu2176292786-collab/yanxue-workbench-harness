/**
 * 镜像内置插件清单（2026-12-08）。
 *
 * 这份 JSON 由 services/spawner/scripts/generate-builtin-plugin-inventory.mjs
 * 从仓库插件源码确定性生成，并随 Spawner 镜像打包。它让管理后台能够回答
 * 「当前实例镜像里到底安装了哪些研学插件、各自包含什么内容」，不需要
 * 依赖正在运行的用户实例，也不把实例文件系统变成控制面数据来源。
 */

import { createRequire } from "node:module";
import { readFileSync } from "node:fs";

export interface BuiltinPluginFile {
  path: string;
  size: number;
  kind: "text" | "binary" | "data";
  sha256: string;
  /** kind=text 时有完整 UTF-8 内容；二进制/未知文件只列元数据。 */
  content?: string;
}

export interface BuiltinPluginInventoryEntry {
  packageName: string;
  version: string;
  sourceDir: string;
  /** 面向管理员的功能说明（中文策展文案）。 */
  description: string;
  /** package.json 原始 description；没有则为空串。 */
  manifestDescription: string;
  capabilities: string[];
  core: boolean;
  bundledInProfile: boolean;
  entrypoints: {
    host: string | null;
    client: string | null;
    patch: string | null;
  };
  files: BuiltinPluginFile[];
}

export interface BuiltinPluginInventory {
  inventoryVersion: number;
  profile: string;
  plugins: BuiltinPluginInventoryEntry[];
}

let cached: BuiltinPluginInventory | null = null;

export function loadBuiltinPluginInventory(): BuiltinPluginInventory {
  if (cached) return cached;
  const url = new URL("./builtin-plugin-inventory.json", import.meta.url);
  const parsed: BuiltinPluginInventory = process.env.YX_BAKED_INVENTORY === "1"
    ? JSON.parse(readFileSync(url, "utf8"))
    : createRequire(import.meta.url)("../../scripts/generate-builtin-plugin-inventory.mjs").buildInventory();
  if (!Array.isArray(parsed.plugins)) throw new Error("内置插件清单格式不正确");
  cached = parsed;
  return parsed;
}

export function findBuiltinPlugin(packageName: string): BuiltinPluginInventoryEntry | null {
  return loadBuiltinPluginInventory().plugins.find((plugin) => plugin.packageName === packageName) ?? null;
}

/** 精确读取清单内文件；路径必须已经是清单里的相对路径，杜绝任何形式的穿越。 */
export function builtinPluginFile(
  plugin: BuiltinPluginInventoryEntry,
  path: string,
): BuiltinPluginFile | null {
  if (!path || path.startsWith("/") || path.includes("\\") || path.split("/").includes("..")) return null;
  return plugin.files.find((file) => file.path === path) ?? null;
}
