/**
 * 抓取目标的加固 SSRF 防护（2026-12-18 安全加固）。
 *
 * 规则：
 * - 只允许 http/https，不允许 URL 内嵌账号密码，长度受限；
 * - 拒绝 localhost / *.localhost / *.local / *.internal / metadata 等主机名；
 * - 封禁全部 RFC1918/CGNAT/环回/链路本地/云元数据/容器租户网段（172.32.40.0/24）与 YX_SSRF_BLOCKED_CIDRS；
 * - 统一解析 IPv6 为 8 组 16 位整数，彻底封堵 ::ffff:7f00:1 / ::ffff:a9fe:a9fe / ::ffff:ac20:2802
 *   等十六进制或点分 IPv4 映射地址、IPv4 兼容、IPv4 翻译、NAT64、6to4、Teredo、Discard 等绕过；
 * - 域名先解析（A/AAAA），任一结果为私网即拒绝；解析失败按失败关闭处理。
 */

import { promises as dns } from "node:dns";
import { isIP } from "node:net";

export class BlockedUrlError extends Error {
  readonly code: string;

  constructor(code: string, message: string) {
    super(message);
    this.name = "BlockedUrlError";
    this.code = code;
  }
}

const BLOCKED_HOSTNAMES = new Set([
  "localhost",
  "instance-data",
  "metadata",
  "metadata.google.internal",
  "metadata.google.internal.",
  "metadata.goog",
  "metadata.tencentyun.com",
  "kubernetes.default",
  "kubernetes.default.svc",
]);

function blockedSuffix(hostname: string): boolean {
  return hostname === "localhost" ||
    hostname.endsWith(".localhost") ||
    hostname.endsWith(".local") ||
    hostname.endsWith(".internal") ||
    hostname.endsWith(".home.arpa") ||
    hostname === "local";
}

function ipv4ToUint32(a: number, b: number, c: number, d: number): number {
  return (((a << 24) | (b << 16) | (c << 8) | d) >>> 0);
}

interface CidrRule {
  network: number;
  mask: number;
}

function parseExtraCidrs(raw: string | undefined): CidrRule[] {
  if (!raw) return [];
  const rules: CidrRule[] = [];
  for (const token of raw.split(",")) {
    const t = token.trim();
    const m = /^(\d+)\.(\d+)\.(\d+)\.(\d+)\/(\d+)$/.exec(t);
    if (!m) continue;
    const octs = [Number(m[1]), Number(m[2]), Number(m[3]), Number(m[4])];
    const prefix = Number(m[5]);
    if (octs.some((x) => !Number.isInteger(x) || x < 0 || x > 255)) continue;
    if (!Number.isInteger(prefix) || prefix < 0 || prefix > 32) continue;
    const mask = prefix === 0 ? 0 : ((0xffffffff << (32 - prefix)) >>> 0);
    const network = (ipv4ToUint32(octs[0]!, octs[1]!, octs[2]!, octs[3]!) & mask) >>> 0;
    rules.push({ network, mask });
  }
  return rules;
}

let cachedCidrEnv: string | undefined;
let cachedCidrRules: CidrRule[] = [];

function extraCidrRules(): CidrRule[] {
  const cur = process.env.YX_SSRF_BLOCKED_CIDRS;
  if (cur !== cachedCidrEnv) {
    cachedCidrEnv = cur;
    cachedCidrRules = parseExtraCidrs(cur);
  }
  return cachedCidrRules;
}

export function isPrivateIpv4(address: string): boolean {
  const parts = address.split(".").map((part) => Number(part));
  if (parts.length !== 4 || parts.some((part) => !Number.isInteger(part) || part < 0 || part > 255)) {
    return true;
  }
  const [a, b, c, d] = parts as [number, number, number, number];
  if (a === 0 || a === 10 || a === 127) return true;
  if (a === 100 && b >= 64 && b <= 127) return true; // 100.64.0.0/10 CGNAT
  if (a === 169 && b === 254) return true; // 链路本地 / 云元数据
  if (a === 172 && b >= 16 && b <= 31) return true;
  if (a === 172 && b === 32 && c === 40) return true; // yx-tenant-net 容器内网
  if (a === 192 && b === 168) return true;
  if (a === 192 && b === 0 && (c === 0 || c === 2)) return true; // 192.0.0.0/24, 192.0.2.0/24
  if (a === 198 && (b === 18 || b === 19)) return true; // 198.18.0.0/15 基准测试
  if (a === 198 && b === 51 && c === 100) return true; // 198.51.100.0/24
  if (a === 203 && b === 0 && c === 113) return true; // 203.0.113.0/24
  if (a >= 224) return true; // 组播 + 保留
  if (a === 255 && b === 255 && c === 255 && d === 255) return true;

  const extra = extraCidrRules();
  if (extra.length > 0) {
    const ipNum = ipv4ToUint32(a, b, c, d);
    for (const rule of extra) {
      if (((ipNum & rule.mask) >>> 0) === rule.network) return true;
    }
  }
  return false;
}

function parseIpv6Groups(address: string): number[] | null {
  let input = address.toLowerCase().trim();
  const zoneIdx = input.indexOf("%");
  if (zoneIdx >= 0) input = input.slice(0, zoneIdx);

  // 尾部点分 IPv4 统一转成两组 16-bit hex（覆盖 ::ffff:127.0.0.1 / ::127.0.0.1 / 64:ff9b::10.0.0.1）
  const lastColon = input.lastIndexOf(":");
  if (lastColon >= 0) {
    const tail = input.slice(lastColon + 1);
    if (/^\d+\.\d+\.\d+\.\d+$/.test(tail)) {
      const octs = tail.split(".").map((n) => Number(n));
      if (octs.length !== 4 || octs.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) return null;
      const hi = ((octs[0]! << 8) | octs[1]!).toString(16);
      const lo = ((octs[2]! << 8) | octs[3]!).toString(16);
      input = `${input.slice(0, lastColon + 1)}${hi}:${lo}`;
    }
  }

  let rawGroups: string[];
  const dbl = input.indexOf("::");
  if (dbl >= 0) {
    if (input.indexOf("::", dbl + 2) >= 0) return null; // 多个 :: 非法
    const head = input.slice(0, dbl);
    const tail = input.slice(dbl + 2);
    const headParts = head ? head.split(":") : [];
    const tailParts = tail ? tail.split(":") : [];
    const missing = 8 - headParts.length - tailParts.length;
    if (missing < 0) return null;
    rawGroups = [...headParts, ...Array<string>(missing).fill("0"), ...tailParts];
  } else {
    rawGroups = input.split(":");
  }

  if (rawGroups.length !== 8) return null;
  const nums: number[] = [];
  for (const g of rawGroups) {
    if (!/^[0-9a-f]{1,4}$/.test(g)) return null;
    nums.push(Number.parseInt(g, 16));
  }
  return nums;
}

function groupsToIpv4(hi: number, lo: number): string {
  return `${(hi >> 8) & 0xff}.${hi & 0xff}.${(lo >> 8) & 0xff}.${lo & 0xff}`;
}

export function isPrivateIpv6(address: string): boolean {
  const g = parseIpv6Groups(address);
  if (!g) return true;

  const [g0, g1, g2, g3, g4, g5, g6, g7] = g as [number, number, number, number, number, number, number, number];
  const allZero0to4 = g0 === 0 && g1 === 0 && g2 === 0 && g3 === 0 && g4 === 0;

  if (allZero0to4 && g5 === 0 && g6 === 0 && g7 === 0) return true; // ::
  if (allZero0to4 && g5 === 0 && g6 === 0 && g7 === 1) return true; // ::1

  // IPv4-mapped (::ffff:0:0/96) — 同时覆盖十六进制 ::ffff:7f00:1 与点分 ::ffff:127.0.0.1
  if (allZero0to4 && g5 === 0xffff) {
    return isPrivateIpv4(groupsToIpv4(g6, g7));
  }
  // IPv4-compatible (::/96，已弃用但内核可能接受)
  if (allZero0to4 && g5 === 0) {
    return isPrivateIpv4(groupsToIpv4(g6, g7));
  }
  // IPv4-translated (::ffff:0:0:0/96)
  if (g0 === 0 && g1 === 0 && g2 === 0 && g3 === 0 && g4 === 0xffff && g5 === 0) {
    return isPrivateIpv4(groupsToIpv4(g6, g7));
  }
  // NAT64 well-known (64:ff9b::/96) & local-use (64:ff9b:1::/48)
  if (g0 === 0x0064 && g1 === 0xff9b && g2 === 0 && g3 === 0 && g4 === 0 && g5 === 0) {
    return isPrivateIpv4(groupsToIpv4(g6, g7));
  }
  if (g0 === 0x0064 && g1 === 0xff9b && g2 === 0x0001) return true;
  // 6to4 (2002::/16)：g1/g2 嵌入 IPv4
  if (g0 === 0x2002) {
    return isPrivateIpv4(groupsToIpv4(g1, g2));
  }
  // Teredo (2001:0000::/32)
  if (g0 === 0x2001 && g1 === 0x0000) return true;
  // Discard-Only (0100::/64)
  if (g0 === 0x0100 && g1 === 0 && g2 === 0 && g3 === 0) return true;

  if ((g0 & 0xfe00) === 0xfc00) return true; // fc00::/7 唯一本地
  if ((g0 & 0xffc0) === 0xfe80) return true; // fe80::/10 链路本地
  if ((g0 & 0xffc0) === 0xfec0) return true; // fec0::/10 site-local（已弃用）
  if ((g0 & 0xff00) === 0xff00) return true; // ff00::/8 组播
  if (g0 === 0x2001 && g1 === 0x0db8) return true; // 2001:db8::/32 文档段
  return false;
}

export function isPrivateAddress(address: string): boolean {
  const family = isIP(address);
  if (family === 4) return isPrivateIpv4(address);
  if (family === 6) return isPrivateIpv6(address);
  return true;
}

/** WHATWG URL 的 IPv6 hostname 带方括号；判段前先去掉。 */
function bareHostname(url: URL): string {
  const hostname = url.hostname.toLowerCase().replace(/\.$/, "");
  return hostname.startsWith("[") && hostname.endsWith("]")
    ? hostname.slice(1, -1)
    : hostname;
}

function shapeCheck(raw: string, maxLength: number): URL {
  if (typeof raw !== "string" || raw.length === 0) {
    throw new BlockedUrlError("invalid_url", "地址为空");
  }
  if (raw.length > maxLength) {
    throw new BlockedUrlError("invalid_url", "地址过长");
  }
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new BlockedUrlError("invalid_url", "地址格式不正确");
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") {
    throw new BlockedUrlError("blocked_url", "只允许 http/https 地址");
  }
  if (url.username || url.password) {
    throw new BlockedUrlError("blocked_url", "地址不能包含账号密码");
  }
  const hostname = bareHostname(url);
  if (!hostname) throw new BlockedUrlError("invalid_url", "地址缺少主机名");
  if (BLOCKED_HOSTNAMES.has(hostname) || blockedSuffix(hostname)) {
    throw new BlockedUrlError("blocked_url", "该地址属于本机/内网保留域名");
  }
  return url;
}

export type Lookup = (hostname: string) => Promise<Array<{ address: string; family: number }>>;

const defaultLookup: Lookup = async (hostname) => {
  const result = await dns.lookup(hostname, { all: true, verbatim: true });
  return result.map((item) => ({ address: item.address, family: item.family }));
};

function withTimeout<T>(promise: Promise<T>, ms: number, label: string): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new BlockedUrlError("dns_timeout", `${label}超时`)), ms);
    timer.unref?.();
    promise.then(
      (value) => {
        clearTimeout(timer);
        resolve(value);
      },
      (error) => {
        clearTimeout(timer);
        reject(error);
      },
    );
  });
}

/**
 * 只做地址形状与 IP 字面量检查，不做 DNS 解析。
 */
export function assertSafeFetchShape(raw: string, maxLength: number): URL {
  const url = shapeCheck(raw, maxLength);
  const hostname = bareHostname(url);
  if (isIP(hostname) && isPrivateAddress(hostname)) {
    throw new BlockedUrlError("blocked_url", "该地址属于内网/保留地址");
  }
  return url;
}

/**
 * 校验一个抓取目标。域名会做 DNS 解析，任一解析结果为私网即拒绝。
 */
export async function assertSafeFetchUrl(
  raw: string,
  maxLength: number,
  lookup: Lookup = defaultLookup,
): Promise<URL> {
  const url = shapeCheck(raw, maxLength);
  const hostname = bareHostname(url);
  if (isIP(hostname)) {
    if (isPrivateAddress(hostname)) {
      throw new BlockedUrlError("blocked_url", "该地址属于内网/保留地址");
    }
    return url;
  }

  let records: Array<{ address: string; family: number }>;
  try {
    records = await withTimeout(lookup(hostname), 2_000, "域名解析");
  } catch (error) {
    if (error instanceof BlockedUrlError) throw error;
    throw new BlockedUrlError("unresolvable_host", "域名无法解析");
  }
  if (records.length === 0) throw new BlockedUrlError("unresolvable_host", "域名无法解析");
  for (const record of records) {
    if (isPrivateAddress(record.address)) {
      throw new BlockedUrlError("blocked_url", "该域名解析到内网/保留地址");
    }
  }
  return url;
}


/**
 * 解析一个允许访问的主机，返回一个可连接的地址。
 *
 * CONNECT 代理需要在建立隧道前拿到目标 IP（先解析再连接，避免二次解析造成
 * DNS 重绑定）。规则与 assertSafeFetchUrl 相同：保留主机名拒绝、任一解析
 * 结果为私网即拒绝、解析失败按失败关闭。
 */
export async function resolveSafeHost(
  hostname: string,
  lookup: Lookup = defaultLookup,
): Promise<{ address: string; family: number }> {
  const host = hostname.toLowerCase().replace(/\.$/, "");
  if (!host) throw new BlockedUrlError("invalid_url", "地址缺少主机名");
  const family = isIP(host);
  if (family !== 0) {
    if (isPrivateAddress(host)) {
      throw new BlockedUrlError("blocked_url", "该地址属于内网/保留地址");
    }
    return { address: host, family };
  }
  if (BLOCKED_HOSTNAMES.has(host) || blockedSuffix(host)) {
    throw new BlockedUrlError("blocked_url", "该地址属于本机/内网保留域名");
  }

  let records: Array<{ address: string; family: number }>;
  try {
    records = await withTimeout(lookup(host), 2_000, "域名解析");
  } catch (error) {
    if (error instanceof BlockedUrlError) throw error;
    throw new BlockedUrlError("unresolvable_host", "域名无法解析");
  }
  if (records.length === 0) throw new BlockedUrlError("unresolvable_host", "域名无法解析");
  for (const record of records) {
    if (isPrivateAddress(record.address)) {
      throw new BlockedUrlError("blocked_url", "该域名解析到内网/保留地址");
    }
  }
  return records[0]!;
}
