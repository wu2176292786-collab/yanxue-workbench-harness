/**
 * 插件包校验（上传时在 Spawner 侧做一次）。
 *
 * 包格式沿用 dsh：`npm pack` 生成的 tgz，解包后是 `package/` 目录，
 * package.json 里必须带 `dsh` 字段（bundle 或 manifestVersion）。
 * 这里只做「是不是合法插件包」与路径穿越检查；插件能力由 dsh 沙箱约束。
 */

import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { AppError } from "../errors.ts";

export interface PluginPackageInfo {
  packageName: string;
  version: string;
}

function invalid(message: string): never {
  throw new AppError("invalid_request", { message });
}

export function inspectPluginTarball(tarball: Buffer): PluginPackageInfo {
  const workdir = mkdtempSync(join(tmpdir(), "yx-plugin-"));
  const archive = join(workdir, "package.tgz");
  try {
    writeFileSync(archive, tarball, { mode: 0o600 });

    // 1) 路径穿越检查：拒绝绝对路径与任何 `..` 段。
    let listing: string;
    try {
      listing = execFileSync("tar", ["-tzf", archive], { encoding: "utf8", timeout: 20_000 });
    } catch {
      invalid("插件包不是有效的 .tgz 压缩包。");
    }
    const entries = listing.split("\n").map((line) => line.trim()).filter(Boolean);
    if (entries.length === 0) invalid("插件包是空的。");
    for (const entry of entries) {
      if (entry.startsWith("/") || entry.split("/").some((segment) => segment === "..")) {
        invalid("插件包包含不安全的路径。");
      }
    }

    // 2) 解包到临时目录，读取 package/package.json（npm pack 固定布局）。
    const extractDir = join(workdir, "x");
    mkdirSync(extractDir, { recursive: true });
    try {
      execFileSync("tar", ["-xzf", archive, "-C", extractDir, "--no-same-owner", "--no-same-permissions"], {
        timeout: 30_000,
      });
    } catch {
      invalid("插件包解压失败。");
    }
    const candidates = [join(extractDir, "package", "package.json"), join(extractDir, "package.json")];
    const manifestPath = candidates.find((path) => existsSync(path));
    if (!manifestPath) invalid("插件包里没有 package.json。");
    let manifest: Record<string, unknown>;
    try {
      manifest = JSON.parse(readFileSync(manifestPath, "utf8")) as Record<string, unknown>;
    } catch {
      invalid("插件包的 package.json 不是合法 JSON。");
    }
    const packageName = typeof manifest.name === "string" ? manifest.name : "";
    const version = typeof manifest.version === "string" ? manifest.version : "";
    if (!packageName || !version) invalid("插件包的 package.json 缺少 name 或 version。");
    const dsh = manifest.dsh;
    if (!dsh || typeof dsh !== "object") {
      invalid("这不是 dsh 插件包：package.json 缺少 dsh 字段。");
    }
    return { packageName, version };
  } finally {
    rmSync(workdir, { recursive: true, force: true });
  }
}
