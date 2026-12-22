/**
 * 插件包校验（上传时在 Spawner 侧做一次；2026-12-18 加固符号链接与解压体积上限）。
 *
 * 包格式沿用 dsh：`npm pack` 生成的 tgz，解包后是 `package/` 目录，
 * package.json 里必须带 `dsh` 字段（bundle 或 manifestVersion）。
 * 安全防护：
 * 1. 直接解析 tar 二进制头部（ustar/pax/GNU）检查所有条目类型与路径，
 *    拒绝符号链接（2）、硬链接（1）与设备/管道节点；
 *    （2026-12-22 修复：不再解析 `tar -tvzf` 文本清单——GNU tar 与 macOS bsdtar
 *    列格式互不兼容且无机器可读输出，文本解析本质上脆弱）；
 * 2. 拒绝绝对路径、任何 `..` 路径穿越段，以及超限条目数（>5000）或总解压大小（>100MB）；
 * 3. 读取 package.json 前校验 `lstatSync(manifestPath)` 必须是普通文件且非符号链接。
 */

import { execFileSync } from "node:child_process";
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";
import { gunzipSync } from "node:zlib";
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
const MAX_ARCHIVE_BYTES = 128 * 1024 * 1024; // 解压后 tar 流的内存上限（条目总大小之外的头部开销余量）
const TAR_BLOCK = 512;

function invalid(message: string): never {
  throw new AppError("invalid_request", { message });
}

function nulTerminated(field: Uint8Array): string {
  const end = field.indexOf(0);
  return Buffer.from(field.subarray(0, end < 0 ? field.length : end)).toString("utf8");
}

// tar 头部数字域：正常是八进制 ASCII；GNU base-256（首字节 0x80）用于大数值。
function parseTarNumber(field: Uint8Array): number {
  if ((field[0]! & 0x80) !== 0) {
    let value = 0n;
    for (const byte of field) value = (value << 8n) | BigInt(byte);
    value &= (1n << 63n) - 1n; // 首字节的 0x80 是 base-256 标记位，不属于数值
    if (value > BigInt(Number.MAX_SAFE_INTEGER)) return Number.MAX_SAFE_INTEGER;
    return Number(value);
  }
  const text = nulTerminated(field).trim();
  if (text === "" || !/^[0-7]+$/.test(text)) invalid("插件包清单格式异常。");
  return parseInt(text, 8);
}

function validateEntryPath(path: string): void {
  if (!path || path.startsWith("/") || path.split("/").some((segment) => segment === "..")) {
    invalid("插件包包含不安全的路径。");
  }
}

// pax 扩展头载荷：<len> <key>=<value>\n 序列（len 含自身长度）。
function parsePaxPayload(payload: Buffer): Map<string, string> {
  const records = new Map<string, string>();
  let pos = 0;
  while (pos < payload.length) {
    const space = payload.indexOf(0x20, pos);
    if (space < 0) invalid("插件包清单格式异常。");
    const length = Number(payload.subarray(pos, space).toString("ascii"));
    if (!Number.isInteger(length) || length < 2 || pos + length > payload.length) invalid("插件包清单格式异常。");
    const record = payload.subarray(space + 1, pos + length - 1).toString("utf8");
    const equals = record.indexOf("=");
    if (equals >= 0) records.set(record.slice(0, equals), record.slice(equals + 1));
    pos += length;
  }
  return records;
}

/**
 * 扫描 tar 二进制头部做安全校验（类型、路径、条目数、解压总大小），
 * 与操作系统 tar 的文本清单格式无关。支持 POSIX ustar 前缀、pax `x` 扩展头
 * （path/size 覆盖，npm pack 的 node-tar 长文件名走这条路）和 GNU 'L' 长名；
 * pax 全局头（'g'）因 GNU tar 与 POSIX 语义不一致，安全起见整体拒绝。
 */
function scanTarEntries(data: Buffer): void {
  let entries = 0;
  let totalBytes = 0;
  let offset = 0;
  let pendingPath: string | undefined;
  let pendingSize: number | undefined;
  for (;;) {
    if (offset + TAR_BLOCK > data.length) invalid("插件包清单格式异常。");
    const header = data.subarray(offset, offset + TAR_BLOCK);
    if (header.every((byte) => byte === 0)) return; // 空块即归档结尾
    entries += 1;
    if (entries > MAX_TAR_ENTRIES) invalid("插件包内文件数量过多。");

    // 校验头校验和（chksum 域按空格参与计算）。
    let sum = 0;
    for (let i = 0; i < TAR_BLOCK; i++) sum += i >= 148 && i < 156 ? 0x20 : header[i]!;
    if (parseTarNumber(header.subarray(148, 156)) !== sum) invalid("插件包清单格式异常。");

    const rawName = nulTerminated(header.subarray(0, 100));
    const prefix = nulTerminated(header.subarray(345, 500));
    const headerName = prefix ? `${prefix}/${rawName}` : rawName;
    const headerSize = parseTarNumber(header.subarray(124, 136));
    const type = header[156]!;
    let payloadSize = headerSize;

    if (type === 0x4c /* 'L' GNU 长名 */ || type === 0x78 /* 'x' pax 扩展头 */) {
      const payload = data.subarray(offset + TAR_BLOCK, offset + TAR_BLOCK + headerSize);
      if (payload.length < headerSize) invalid("插件包清单格式异常。");
      if (type === 0x4c) {
        pendingPath = nulTerminated(payload);
      } else {
        const records = parsePaxPayload(Buffer.from(payload));
        const path = records.get("path");
        if (path !== undefined) pendingPath = path;
        const size = records.get("size");
        if (size !== undefined) {
          if (!/^\d+$/.test(size)) invalid("插件包文件大小异常。");
          pendingSize = Number(size);
        }
      }
    } else if (type === 0x67 /* 'g' pax 全局头 */) {
      invalid("插件包包含不支持的归档格式。");
    } else {
      const isFile = type === 0x30 /* '0' */ || type === 0x00 || type === 0x37; /* '7' */
      const isDirectory = type === 0x35; /* '5' */
      if (!isFile && !isDirectory) invalid("插件包包含不允许的链接或特殊文件类型。");
      validateEntryPath(headerName);
      if (pendingPath !== undefined) validateEntryPath(pendingPath);
      payloadSize = pendingSize ?? headerSize;
      if (!Number.isFinite(payloadSize) || payloadSize < 0) invalid("插件包文件大小异常。");
      pendingPath = undefined;
      pendingSize = undefined;
    }

    totalBytes += payloadSize;
    if (totalBytes > MAX_EXTRACTED_BYTES) invalid("插件包解压后体积超过安全上限。");
    offset += TAR_BLOCK + Math.ceil(payloadSize / TAR_BLOCK) * TAR_BLOCK;
  }
}

function validateAndExtractArchive(archive: string, tarball: Buffer, extractDir: string): PluginPackageInfo {
  // 1) 解压 tar 流并按二进制头部完整校验（类型、路径穿越、条目数与解压总大小）。
  let data: Buffer;
  try {
    data = gunzipSync(tarball, { maxOutputLength: MAX_ARCHIVE_BYTES });
  } catch {
    invalid("插件包不是有效的 .tgz 压缩包。");
  }
  scanTarEntries(data);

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
    return validateAndExtractArchive(archive, tarball, join(workdir, "x"));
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
    const info = validateAndExtractArchive(archive, tarball, extractDir);
    return { ...info, files: collectFiles(extractDir) };
  } finally {
    rmSync(workdir, { recursive: true, force: true });
  }
}
