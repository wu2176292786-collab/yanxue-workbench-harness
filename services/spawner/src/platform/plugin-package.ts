/**
 * 插件包校验（上传时在 Spawner 侧做一次；2026-12-18 加固符号链接与解压体积上限）。
 *
 * 包格式沿用 dsh：`npm pack` 生成的 tgz，解包后是 `package/` 目录，
 * package.json 里必须带 `dsh` 字段（bundle 或 manifestVersion）。
 * 安全防护：
 * 1. 通过 `tar -tvzf` 检查所有条目类型，拒绝符号链接（l）、硬链接（h）与设备/管道节点；
 * 2. 拒绝绝对路径、任何 `..` 路径穿越段，以及超限条目数（>5000）或总解压大小（>100MB）；
 * 3. 读取 package.json 前校验 `lstatSync(manifestPath)` 必须是普通文件且非符号链接。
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

const MAX_TAR_ENTRIES = 5_000;
const MAX_EXTRACTED_BYTES = 100 * 1024 * 1024; // 100 MB 防止压缩炸弹

function invalid(message: string): never {
  throw new AppError("invalid_request", { message });
}

function validateAndExtractArchive(archive: string, extractDir: string): PluginPackageInfo {
  // 1) 完整校验 tar 清单（类型、路径穿越、条目数与解压总大小）。
  let verboseListing: string;
  try {
    verboseListing = execFileSync("tar", ["--numeric-owner", "-tvzf", archive], {
      env: { ...process.env, LC_ALL: "C" },
      encoding: "utf8",
      timeout: 20_000,
      maxBuffer: 16 * 1024 * 1024,
    });
  } catch {
    invalid("插件包不是有效的 .tgz 压缩包。");
  }

  const lines = verboseListing.split("\n").map((line) => line.trim()).filter(Boolean);
  if (lines.length === 0) invalid("插件包是空的。");
  if (lines.length > MAX_TAR_ENTRIES) invalid("插件包内文件数量过多。");

  let totalBytes = 0;
  for (const line of lines) {
    const typeChar = line[0] ?? "";
    if (typeChar !== "-" && typeChar !== "d") {
      invalid("插件包包含不允许的链接或特殊文件类型。");
    }
    // GNU tar prints uid/gid and an ISO date. BSD tar prints link count, uid, gid and a month name.
    // Require a complete metadata prefix before reading the size or the remaining path.
    const m = /^[-d]\S+\s+\d+\/\d+\s+(\d+)\s+\d{4}-\d{2}-\d{2}\s+\d{2}:\d{2}\s+(.+)$/.exec(line)
      ?? /^[-d]\S+\s+\d+\s+\d+\s+\d+\s+(\d+)\s+[A-Z][a-z]{2}\s+\d{1,2}\s+(?:\d{2}:\d{2}|\d{4})\s+(.+)$/.exec(line);
    if (!m) invalid("插件包清单格式异常。");
    const size = Number(m[1]);
    const entry = m[2]!.trim();
    if (!Number.isFinite(size) || size < 0) invalid("插件包文件大小异常。");
    totalBytes += size;
    if (totalBytes > MAX_EXTRACTED_BYTES) invalid("插件包解压后体积超过安全上限。");
    if (!entry || entry.startsWith("/") || entry.split("/").some((segment) => segment === "..")) {
      invalid("插件包包含不安全的路径。");
    }
  }

  // 2) 安全解包到临时目录并校验 package.json。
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
  const st = lstatSync(manifestPath);
  if (!st.isFile() || st.isSymbolicLink()) {
    invalid("插件包的 package.json 必须是普通文件。");
  }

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
}

export function inspectPluginTarball(tarball: Buffer): PluginPackageInfo {
  const workdir = mkdtempSync(join(tmpdir(), "yx-plugin-"));
  const archive = join(workdir, "package.tgz");
  try {
    writeFileSync(archive, tarball, { mode: 0o600 });
    return validateAndExtractArchive(archive, join(workdir, "x"));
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
      if (entry.isSymbolicLink() || lstatSync(absolute).isSymbolicLink()) continue;
      if (entry.isDirectory()) {
        visit(absolute);
        continue;
      }
      if (!entry.isFile()) continue;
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

/** 管理后台审查用：在统一安全校验后，列出包内文件与文本内容。 */
export function inspectPluginTarballDetails(tarball: Buffer): PluginPackageDetails {
  const workdir = mkdtempSync(join(tmpdir(), "yx-plugin-details-"));
  const archive = join(workdir, "package.tgz");
  try {
    writeFileSync(archive, tarball, { mode: 0o600 });
    const extractDir = join(workdir, "x");
    const info = validateAndExtractArchive(archive, extractDir);
    return { ...info, files: collectFiles(extractDir) };
  } finally {
    rmSync(workdir, { recursive: true, force: true });
  }
}
