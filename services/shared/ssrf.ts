/**
 * 抓取目标的基础 SSRF 防护。
 *
 * Fetch API 由上游服务器执行，理论上到不了本机内网；这里仍然先做一遍
 * 目标域名/IP 检查，避免把明显的内网、环回、链路本地、云元数据地址交给
 * 上游，也防止未来切到本地抓取时忘记补防护。
 *
 * 规则：
 * - 只允许 http/https，不允许 URL 内嵌账号密码，长度受限；
 * - 拒绝 localhost / *.localhost / *.local / *.internal / metadata 等主机名；
 * - IP 字面量按私网段判断；域名先解析（A/AAAA），任一结果为私网即拒绝；
 * - 解析失败按失败关闭处理（避免 DNS 重绑定式绕过）。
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
  if (a === 192 && b === 168) return true;
  if (a === 192 && b === 0 && (c === 0 || c === 2)) return true; // 192.0.0.0/24, 192.0.2.0/24
  if (a === 198 && (b === 18 || b === 19)) return true; // 198.18.0.0/15 基准测试
  if (a === 198 && b === 51 && c === 100) return true; // 198.51.100.0/24
  if (a === 203 && b === 0 && c === 113) return true; // 203.0.113.0/24
  if (a >= 224) return true; // 组播 + 保留
  if (a === 255 && b === 255 && c === 255 && d === 255) return true;
  return false;
}

function expandIpv6(address: string): string[] {
  let input = address.toLowerCase();
  if (input.includes("%")) input = input.slice(0, input.indexOf("%"));
  if (input.includes("::")) {
    const [head, tail] = input.split("::");
    const headParts = head ? head.split(":") : [];
    const tailParts = tail ? tail.split(":") : [];
    const missing = Math.max(0, 8 - headParts.length - tailParts.length);
    return [...headParts, ...Array(missing).fill("0"), ...tailParts];
  }
  return input.split(":");
}

export function isPrivateIpv6(address: string): boolean {
  const parts = expandIpv6(address);
  if (parts.length !== 8) return true;
  // IPv4-mapped / IPv4-compatible：::ffff:a.b.c.d 或 ::a.b.c.d
  const last = parts[7] ?? "";
  if (/^\d+\.\d+\.\d+\.\d+$/.test(last)) {
    return isPrivateIpv4(last);
  }
  const first = Number.parseInt(parts[0] || "0", 16);
  const second = Number.parseInt(parts[1] || "0", 16);
  if (parts.every((part) => part === "0")) return true; // ::
  if (parts.slice(0, 7).every((part) => part === "0") && parts[7] === "1") return true; // ::1
  if ((first & 0xfe00) === 0xfc00) return true; // fc00::/7 唯一本地
  if ((first & 0xffc0) === 0xfe80) return true; // fe80::/10 链路本地
  if ((first & 0xff00) === 0xff00) return true; // 组播
  if (first === 0x2001 && second === 0x0db8) return true; // 文档段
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
 *
 * 用于没有默认路由、Docker 内嵌 DNS 不可用的容器（浏览器服务）：域名是否
 * 解析到私网由真正出网的 CONNECT 代理在解析后判定，避免浏览器容器因为
 * 无法解析域名而把正常请求全部失败关闭。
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
 * @param raw 用户/插件传入的 URL
 * @param maxLength 最大 URL 长度
 * @param lookup 测试注入点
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
