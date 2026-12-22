/**
 * 管理台「添加模型」的探测能力：用管理员填的地址和密钥，向上游问可用模型、做一次最小连通测试。
 *
 * 安全：这里是服务端按外部输入发请求，天然有 SSRF 风险（spawner 在内网里，能碰到数据库、
 * 网关、云元数据）。所以：
 *   - 只允许 http/https；
 *   - 在「连接那一刻」校验解析出的 IP（自定义 lookup），不是只看域名——防 DNS 重绑定；
 *   - 拒绝回环、内网、链路本地（含 169.254.169.254 云元数据）、保留地址，IPv4/IPv6 都查；
 *   - 不跟随重定向（重定向可以把请求带去内网）；
 *   - 响应体大小和耗时都有上限；
 *   - 密钥只在内存里用：不落盘、不写日志，错误信息里出现的密钥一律抹掉。
 */

import { lookup as dnsLookup } from "node:dns";
import { request as httpRequest } from "node:http";
import { request as httpsRequest } from "node:https";
import { isIP } from "node:net";
import type { LookupFunction } from "node:net";

export type ProbeKind = "text" | "image";

export interface ProbeDeps {
  /** 仅测试用：允许连回环/内网（本地假上游）。生产调用方绝不传。 */
  allowPrivate?: boolean;
  /** 仅测试用：替换 DNS 解析。 */
  lookup?: LookupFunction;
  timeoutMs?: number;
  maxBodyBytes?: number;
}

export type ProbeErrorCode = "invalid_target" | "blocked_target" | "timeout" | "network" | "too_large" | "bad_response";

export class ProbeError extends Error {
  readonly code: ProbeErrorCode;
  constructor(code: ProbeErrorCode, message: string) {
    super(message);
    this.name = "ProbeError";
    this.code = code;
  }
}

const DEFAULT_TIMEOUT_MS = 12_000;
const DEFAULT_MAX_BODY = 1_000_000;

/** IPv4 是否属于不应被管理台探测的地址。 */
export function isBlockedIPv4(address: string): boolean {
  const parts = address.split(".").map(Number);
  if (parts.length !== 4 || parts.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) return true;
  const [a, b] = parts as [number, number, number, number];
  if (a === 0) return true; // 0.0.0.0/8
  if (a === 10) return true; // 私网
  if (a === 127) return true; // 回环
  if (a === 100 && b >= 64 && b <= 127) return true; // 运营商级 NAT
  if (a === 169 && b === 254) return true; // 链路本地，含云元数据 169.254.169.254
  if (a === 172 && b >= 16 && b <= 31) return true; // 私网
  if (a === 192 && b === 0) return true; // 192.0.0.0/24、192.0.2.0/24
  if (a === 192 && b === 168) return true; // 私网
  if (a === 198 && (b === 18 || b === 19)) return true; // 基准测试网段（本机代理的假 IP 也在这）
  if (a === 198 && b === 51) return true; // 文档网段
  if (a === 203 && b === 0) return true; // 文档网段
  if (a >= 224) return true; // 组播与保留
  return false;
}

/** IPv6 是否属于不应被探测的地址；IPv4 映射地址按其 IPv4 判断。 */
export function isBlockedIPv6(address: string): boolean {
  const lower = address.toLowerCase().replace(/^\[|\]$/g, "");
  const mapped = /^::ffff:(\d{1,3}(?:\.\d{1,3}){3})$/.exec(lower);
  if (mapped) return isBlockedIPv4(mapped[1]!);
  const mappedHex = /^::ffff:([0-9a-f]{1,4}):([0-9a-f]{1,4})$/.exec(lower);
  if (mappedHex) {
    const hi = parseInt(mappedHex[1]!, 16);
    const lo = parseInt(mappedHex[2]!, 16);
    return isBlockedIPv4(`${hi >> 8}.${hi & 255}.${lo >> 8}.${lo & 255}`);
  }
  if (lower === "::" || lower === "::1") return true;
  if (/^f[cd]/.test(lower)) return true; // fc00::/7 唯一本地
  if (/^fe[89ab]/.test(lower)) return true; // fe80::/10 链路本地
  if (/^ff/.test(lower)) return true; // 组播
  if (lower.startsWith("64:ff9b:")) return true; // NAT64，可指向任意 IPv4
  if (lower.startsWith("2001:db8")) return true; // 文档网段
  return false;
}

export function isBlockedAddress(address: string): boolean {
  const family = isIP(address);
  if (family === 4) return isBlockedIPv4(address);
  if (family === 6) return isBlockedIPv6(address);
  return true; // 不是合法 IP，一律拒绝
}

/** 解析并校验渠道地址。返回规范化后的基础地址（去掉末尾斜杠）。 */
export function parseTarget(apiBase: string): URL {
  let url: URL;
  try {
    url = new URL(apiBase.trim());
  } catch {
    throw new ProbeError("invalid_target", "渠道地址格式不对，应该像 https://api.example.com/v1 。");
  }
  if (url.protocol !== "https:" && url.protocol !== "http:") {
    throw new ProbeError("invalid_target", "渠道地址必须以 http:// 或 https:// 开头。");
  }
  if (url.username || url.password) {
    throw new ProbeError("invalid_target", "渠道地址里不要带账号密码，密钥请填在「渠道密钥」里。");
  }
  if (!url.hostname) throw new ProbeError("invalid_target", "渠道地址缺少域名。");
  return url;
}

/** 连接时的 DNS 解析：每一个解析结果都要通过校验，防止「第一次解析公网、第二次解析内网」。 */
function guardedLookup(deps: ProbeDeps): LookupFunction {
  const base: LookupFunction = deps.lookup ?? ((hostname, options, callback) => dnsLookup(hostname, options, callback));
  return (hostname, options, callback) => {
    base(hostname, { ...options, all: true }, ((err: NodeJS.ErrnoException | null, addresses: unknown) => {
      if (err) return callback(err, "", 4);
      const list = (Array.isArray(addresses) ? addresses : []) as Array<{ address: string; family: number }>;
      if (!list.length) return callback(new Error("域名没有解析结果") as NodeJS.ErrnoException, "", 4);
      if (!deps.allowPrivate) {
        const bad = list.find((entry) => isBlockedAddress(entry.address));
        if (bad) {
          const blocked = new Error("blocked_target") as NodeJS.ErrnoException;
          blocked.code = "YX_BLOCKED_TARGET";
          return callback(blocked, "", 4);
        }
      }
      const first = list[0]!;
      if (options && (options as { all?: boolean }).all) {
        return (callback as unknown as (e: null, a: typeof list) => void)(null, list);
      }
      callback(null, first.address, first.family);
    }) as never);
  };
}

export interface RawResponse {
  status: number;
  body: string;
  durationMs: number;
}

/** 发一次请求；不跟随重定向，限制耗时与响应大小。 */
export function send(
  target: URL,
  init: { method: "GET" | "POST"; path: string; apiKey: string; body?: unknown },
  deps: ProbeDeps = {},
): Promise<RawResponse> {
  const started = Date.now();
  const timeoutMs = deps.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const maxBody = deps.maxBodyBytes ?? DEFAULT_MAX_BODY;
  const requester = target.protocol === "https:" ? httpsRequest : httpRequest;
  const basePath = target.pathname.replace(/\/+$/, "");
  const payload = init.body === undefined ? undefined : JSON.stringify(init.body);

  // 字面 IP 不经过 DNS，lookup 不会被调用，所以要先在这里直接校验。
  if (isIP(target.hostname.replace(/^\[|\]$/g, "")) && !deps.allowPrivate && isBlockedAddress(target.hostname.replace(/^\[|\]$/g, ""))) {
    return Promise.reject(new ProbeError("blocked_target", "这个地址指向内网或本机，出于安全考虑不能探测。请填写厂商的公网地址。"));
  }

  return new Promise<RawResponse>((resolve, reject) => {
    let settled = false;
    const finish = (fn: () => void) => {
      if (settled) return;
      settled = true;
      fn();
    };
    const req = requester(
      {
        protocol: target.protocol,
        hostname: target.hostname.replace(/^\[|\]$/g, ""),
        port: target.port || undefined,
        path: `${basePath}${init.path}${target.search}`,
        method: init.method,
        lookup: guardedLookup(deps),
        timeout: timeoutMs,
        headers: {
          authorization: `Bearer ${init.apiKey}`,
          accept: "application/json",
          "user-agent": "yanxue-admin-probe/1",
          ...(payload === undefined ? {} : { "content-type": "application/json", "content-length": Buffer.byteLength(payload) }),
        },
      },
      (res) => {
        const chunks: Buffer[] = [];
        let size = 0;
        res.on("data", (chunk: Buffer) => {
          size += chunk.length;
          if (size > maxBody) {
            req.destroy();
            finish(() => reject(new ProbeError("too_large", "上游返回的内容太大，已中止。")));
            return;
          }
          chunks.push(chunk);
        });
        res.on("end", () =>
          finish(() => resolve({ status: res.statusCode ?? 0, body: Buffer.concat(chunks).toString("utf8"), durationMs: Date.now() - started })),
        );
        res.on("error", () => finish(() => reject(new ProbeError("network", "读取上游响应时中断了。"))));
      },
    );
    req.on("timeout", () => {
      req.destroy();
      finish(() => reject(new ProbeError("timeout", `上游在 ${Math.round(timeoutMs / 1000)} 秒内没有响应。`)));
    });
    req.on("error", (error: NodeJS.ErrnoException) => {
      if (error.code === "YX_BLOCKED_TARGET" || error.message === "blocked_target") {
        finish(() => reject(new ProbeError("blocked_target", "这个地址解析到了内网或本机，出于安全考虑不能探测。请填写厂商的公网地址。")));
        return;
      }
      const reason = error.code === "ENOTFOUND" ? "域名解析不到，请检查地址拼写。"
        : error.code === "ECONNREFUSED" ? "对方拒绝了连接。"
        : error.code === "CERT_HAS_EXPIRED" || /certificate|SSL|TLS/i.test(error.message) ? "对方的 HTTPS 证书有问题。"
        : "连不上上游，请检查地址和网络。";
      finish(() => reject(new ProbeError("network", reason)));
    });
    if (payload !== undefined) req.write(payload);
    req.end();
  });
}

/** 把任何可能出现的密钥从文本里抹掉，并截断。 */
export function scrub(text: string, apiKey: string, limit = 240): string {
  let out = text;
  if (apiKey.length >= 6) out = out.split(apiKey).join("****");
  out = out.replace(/\b(sk|key|tok|Bearer)[-_ ]?[A-Za-z0-9._-]{16,}/g, "$1-****");
  return out.replace(/\s+/g, " ").trim().slice(0, limit);
}

/** 上游错误原文 → 管理员能看懂的一句话（同时保留一小段脱敏后的原因）。 */
export function explainStatus(status: number, body: string, apiKey: string): string {
  let reason = "";
  try {
    const parsed = JSON.parse(body) as { error?: { message?: string } | string; message?: string; base_resp?: { status_msg?: string } };
    const err = parsed.error;
    reason = typeof err === "string" ? err : (err?.message ?? parsed.message ?? parsed.base_resp?.status_msg ?? "");
  } catch {
    reason = body;
  }
  reason = scrub(reason, apiKey);
  const head =
    status === 401 || status === 403 ? "密钥不对，或这个密钥没有权限。"
    : status === 404 ? "上游没有这个接口或这个模型，请检查地址是否带了 /v1，以及模型名。"
    : status === 429 ? "上游限流或额度用完了。"
    : status === 400 || status === 422 ? "上游拒绝了这次请求，多半是模型名或参数不对。"
    : status >= 500 ? "上游服务自己出错了，稍后再试。"
    : `上游返回了状态码 ${status}。`;
  return reason ? `${head}上游原话：${reason}` : head;
}

/** 搜索上游可用模型：GET {base}/models，兼容 OpenAI 风格的 {data:[{id}]} 与 {models:[...]}。 */
export async function listUpstreamModels(
  input: { apiBase: string; apiKey: string },
  deps: ProbeDeps = {},
): Promise<{ models: string[]; durationMs: number }> {
  const target = parseTarget(input.apiBase);
  const res = await send(target, { method: "GET", path: "/models", apiKey: input.apiKey }, deps);
  if (res.status >= 300 && res.status < 400) {
    throw new ProbeError("bad_response", "上游把请求重定向走了，地址可能写错了（比如缺 /v1 或写成了 http）。");
  }
  if (res.status !== 200) throw new ProbeError("bad_response", explainStatus(res.status, res.body, input.apiKey));
  let parsed: unknown;
  try {
    parsed = JSON.parse(res.body);
  } catch {
    throw new ProbeError("bad_response", "上游返回的不是模型列表（不是 JSON）。这个厂商可能不提供「列出模型」接口，请手填模型名。");
  }
  const raw = (parsed as { data?: unknown; models?: unknown }).data ?? (parsed as { models?: unknown }).models;
  if (!Array.isArray(raw)) {
    throw new ProbeError("bad_response", "上游返回的格式认不出来。这个厂商可能不提供「列出模型」接口，请手填模型名。");
  }
  const ids = raw
    .map((item) => (typeof item === "string" ? item : (item as { id?: unknown; name?: unknown })?.id ?? (item as { name?: unknown })?.name))
    .filter((id): id is string => typeof id === "string" && id.length > 0 && id.length <= 128);
  const unique = [...new Set(ids)].sort((a, b) => a.localeCompare(b));
  return { models: unique.slice(0, 500), durationMs: res.durationMs };
}

export interface TestResult {
  ok: boolean;
  message: string;
  durationMs: number;
  /** 本次是否真的调用了模型（生图不调用，避免花钱）。 */
  calledModel: boolean;
}

/**
 * 测试连接。
 *   文本：发一次最小的对话（max_tokens 很小），真正验证「密钥 + 模型名 + 地址」整条路。
 *   生图：不出图（要花钱）。只验证密钥有效、且模型名在上游列表里；列表接口不可用时如实说明验证不了。
 */
export async function testUpstreamModel(
  input: { apiBase: string; apiKey: string; model: string; kind: ProbeKind },
  deps: ProbeDeps = {},
): Promise<TestResult> {
  const model = input.model.trim();
  if (!model) throw new ProbeError("invalid_target", "请先填写或选择上游模型名。");
  const target = parseTarget(input.apiBase);

  if (input.kind === "image") {
    try {
      const { models, durationMs } = await listUpstreamModels(input, deps);
      if (models.includes(model)) return { ok: true, message: "密钥有效，上游列表里有这个模型。生图不会真的出图，所以没有测试出图本身。", durationMs, calledModel: false };
      return { ok: false, message: `密钥有效，但上游模型列表里没有「${scrub(model, input.apiKey, 80)}」。请从「获取可用模型」里选，或核对拼写。`, durationMs, calledModel: false };
    } catch (error) {
      if (error instanceof ProbeError && (error.code === "bad_response")) {
        return { ok: false, message: `验证不了：${error.message}生图不会真的出图，所以只能靠模型列表来核对。`, durationMs: 0, calledModel: false };
      }
      throw error;
    }
  }

  const res = await send(
    target,
    {
      method: "POST",
      path: "/chat/completions",
      apiKey: input.apiKey,
      body: { model, messages: [{ role: "user", content: "回复一个字：好" }], max_tokens: 16, stream: false },
    },
    deps,
  );
  if (res.status >= 300 && res.status < 400) {
    return { ok: false, message: "上游把请求重定向走了，地址可能写错了（比如缺 /v1 或写成了 http）。", durationMs: res.durationMs, calledModel: false };
  }
  if (res.status !== 200) return { ok: false, message: explainStatus(res.status, res.body, input.apiKey), durationMs: res.durationMs, calledModel: true };
  let reply = "";
  let finish = "";
  try {
    const parsed = JSON.parse(res.body) as { choices?: Array<{ finish_reason?: string; message?: { content?: string } }> };
    const choice = parsed.choices?.[0];
    reply = choice?.message?.content?.trim() ?? "";
    finish = choice?.finish_reason ?? "";
  } catch {
    return { ok: false, message: "上游返回的不是对话结果（不是 JSON）。这个地址可能不是对话接口。", durationMs: res.durationMs, calledModel: true };
  }
  if (!reply && finish !== "length") {
    return { ok: false, message: "连通了，但上游返回了空内容。这个模型可能不是对话模型，或需要特殊参数。", durationMs: res.durationMs, calledModel: true };
  }
  return {
    ok: true,
    message: reply ? `连通正常，模型回复：「${scrub(reply, input.apiKey, 40)}」。` : "连通正常（模型先推理，回复被很小的上限截断了，属正常）。",
    durationMs: res.durationMs,
    calledModel: true,
  };
}
