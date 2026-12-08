/**
 * 插件包校验（上传时在 Spawner 侧做一次）。
 *
 * 包格式沿用 dsh：`npm pack` 生成的 tgz，解包后是 `package/` 目录，
 * package.json 里必须带 `dsh` 字段（bundle 或 manifestVersion）。
 * 这里只做「是不是合法插件包」与路径穿越检查；插件能力由 dsh 沙箱约束。
 */

import { execFileSync } from "node:child_process";
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";
import { AppError } from "../errors.ts";

export interface PluginPackageInfo {
  packageName: string;
  version: string;
}

export interface PluginPackageFile {
  path: string;
  size: number;
  kind: "text" | "binary" | "data";
  content?: string;
}

export interface PluginPackageDetails extends PluginPackageInfo {
  files: PluginPackageFile[];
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

const TEXT_EXTENSIONS = new Set([
  ".ts", ".tsx", ".js", ".mjs", ".cjs", ".json", ".yml", ".yaml", ".md", ".css",
  ".html", ".py", ".txt", ".xml", ".svg", ".csv", ".toml", ".ini", ".sql",
]);
const BINARY_EXTENSIONS = new Set([
  ".png", ".jpg", ".jpeg", ".webp", ".gif", ".ico", ".pdf", ".zip", ".gz", ".tgz",
  ".woff", ".woff2", ".ttf", ".otf", ".mp3", ".mp4", ".pyc",
]);

function extension(path: string): string {
  const index = path.lastIndexOf(".");
  return index >= 0 ? path.slice(index).toLowerCase() : "";
}

function fileKind(path: string): PluginPackageFile["kind"] {
  const ext = extension(path);
  if (BINARY_EXTENSIONS.has(ext)) return "binary";
  if (TEXT_EXTENSIONS.has(ext)) return "text";
  return "data";
}

function stripPackageRoot(path: string): string {
  return path === "package" ? "" : path.startsWith("package/") ? path.slice("package/".length) : path;
}

function collectFiles(root: string): PluginPackageFile[] {
  const output: PluginPackageFile[] = [];
  function visit(dir: string): void {
    for (const entry of readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
      const absolute = join(dir, entry.name);
      if (entry.isDirectory()) {
        visit(absolute);
        continue;
      }
      // 管理员上传的包最终本来就会在实例里执行，但详情查看器仍不跟随符号链接，
      // 避免审查视图被指向包外文件。
      if (!entry.isFile() || lstatSync(absolute).isSymbolicLink()) continue;
      const raw = relative(root, absolute).split("\\").join("/");
      const path = stripPackageRoot(raw);
      if (!path) continue;
      const data = readFileSync(absolute);
      const kind = fileKind(path);
      output.push({
        path,
        size: data.length,
        kind,
        ...(kind === "text" ? { content: data.toString("utf8") } : {}),
      });
    }
  }
  visit(root);
  return output;
}

/** 管理后台审查用：在 inspectPluginTarball 同款安全校验后，列出包内文件与文本内容。 */
export function inspectPluginTarballDetails(tarball: Buffer): PluginPackageDetails {
  const workdir = mkdtempSync(join(tmpdir(), "yx-plugin-details-"));
  const archive = join(workdir, "package.tgz");
  try {
    writeFileSync(archive, tarball, { mode: 0o600 });
    const listing = execFileSync("tar", ["-tzf", archive], { encoding: "utf8", timeout: 20_000 });
    const entries = listing.split("\n").map((line) => line.trim()).filter(Boolean);
    if (entries.length === 0) invalid("插件包是空的。");
    for (const entry of entries) {
      if (entry.startsWith("/") || entry.split("/").some((segment) => segment === "..")) {
        invalid("插件包包含不安全的路径。");
      }
    }
    const extractDir = join(workdir, "x");
    mkdirSync(extractDir, { recursive: true });
    try {
      execFileSync("tar", ["-xzf", archive, "-C", extractDir, "--no-same-owner", "--no-same-permissions"], {
        timeout: 30_000,
      });
    } catch {
      invalid("插件包解压失败。");
    }
    const info = inspectPluginTarball(tarball);
    return { ...info, files: collectFiles(extractDir) };
  } finally {
    rmSync(workdir, { recursive: true, force: true });
  }
}
