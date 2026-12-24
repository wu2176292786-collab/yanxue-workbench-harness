/**
 * 剑鱼标讯 AI 开放平台（MCP over HTTP，JSON-RPC 2.0）。
 *
 * 地址 https://jyaiopen.jianyu360.cn/mcp，密钥以 `JianYu-Api-Key` 请求头发送。
 * 工具清单（2026-12-07 实测 tools/list）：
 *   usage_balance / usage_daily / usage_calllog —— 免费
 *   search_bidding / get_bidding_detail        —— 每次调用消耗剑鱼币
 * 密钥只在本进程内存与服务端 0600 文件里；任何日志、错误信息、管理页都不回显。
 */

import { ProviderError } from "./provider.ts";

export const JIANYU_MCP_URL = "https://jyaiopen.jianyu360.cn/mcp";

export interface McpToolResult {
  /** 工具返回的文本块拼接（剑鱼返回的是给模型读的文本 / JSON 字符串）。 */
  text: string;
  isError: boolean;
  structured: unknown;
}

let rpcId = 0;

/** 一次 JSON-RPC 调用；HTTP 与协议错误统一映射成 ProviderError，不把响应体原文写进错误。 */
export async function mcpCall(
  apiKey: string,
  method: string,
  params: Record<string, unknown>,
  options: { url?: string; signal?: AbortSignal; fetchImpl?: typeof fetch } = {},
): Promise<unknown> {
  const doFetch = options.fetchImpl ?? fetch;
  let response: Response;
  try {
    response = await doFetch(options.url ?? JIANYU_MCP_URL, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        accept: "application/json, text/event-stream",
        "JianYu-Api-Key": apiKey,
      },
      body: JSON.stringify({ jsonrpc: "2.0", id: ++rpcId, method, params }),
      signal: options.signal ?? AbortSignal.timeout(20_000),
    });
  } catch (error) {
    const timeout = error instanceof Error && (error.name === "TimeoutError" || error.name === "AbortError");
    throw new ProviderError(timeout ? "timeout" : "network", timeout ? "剑鱼接口超时" : "连接剑鱼接口失败");
  }
  if (response.status === 401 || response.status === 403) throw new ProviderError("auth", "剑鱼密钥无效或无权限");
  if (response.status === 429) {
    const retry = Number(response.headers.get("retry-after"));
    throw new ProviderError("rate_limited", "剑鱼接口限流", Number.isFinite(retry) && retry > 0 ? retry * 1000 : null);
  }
  if (!response.ok) throw new ProviderError(response.status >= 500 ? "network" : "format", `剑鱼接口返回 HTTP ${response.status}`);
  const raw = await response.text();
  const json = parseRpcBody(raw);
  if (!json || typeof json !== "object") throw new ProviderError("format", "剑鱼接口返回格式无法解析");
  const envelope = json as { result?: unknown; error?: { code?: number; message?: string } };
  if (envelope.error) throw classifyMessage(String(envelope.error.message ?? ""), "format");
  return envelope.result;
}

/** 响应可能是 application/json，也可能是 text/event-stream（取最后一个 data: 帧）。 */
export function parseRpcBody(raw: string): unknown {
  const trimmed = raw.trim();
  if (trimmed.startsWith("{")) {
    try { return JSON.parse(trimmed); } catch { return null; }
  }
  const frames = trimmed.split(/\n/).filter((line) => line.startsWith("data:")).map((line) => line.slice(5).trim());
  for (let i = frames.length - 1; i >= 0; i -= 1) {
    try { return JSON.parse(frames[i]!); } catch { /* 下一帧 */ }
  }
  return null;
}

/** 根据工具返回的中文提示判断错误类型（余额不足、密钥无效、限流）。 */
export function classifyMessage(message: string, fallback: "format" | "network" = "format"): ProviderError {
  if (/余额不足|剑鱼币不足|充值/.test(message)) return new ProviderError("insufficient_balance", "剑鱼币余额不足");
  if (/密钥|API\s*Key|apikey|鉴权|认证|未授权|无效的?key|token/i.test(message)) return new ProviderError("auth", "剑鱼密钥无效或无权限");
  if (/频繁|限流|超过.*限制|too many/i.test(message)) return new ProviderError("rate_limited", "剑鱼接口限流");
  return new ProviderError(fallback, "剑鱼接口返回错误");
}

export async function callTool(
  apiKey: string,
  name: string,
  args: Record<string, unknown>,
  options: { url?: string; signal?: AbortSignal; fetchImpl?: typeof fetch } = {},
): Promise<McpToolResult> {
  const result = await mcpCall(apiKey, "tools/call", { name, arguments: args }, options) as {
    content?: Array<{ type?: string; text?: string }>;
    isError?: boolean;
    structuredContent?: unknown;
  } | null;
  const text = (result?.content ?? []).filter((c) => c.type === "text" && typeof c.text === "string").map((c) => c.text).join("\n");
  const out = { text, isError: result?.isError === true, structured: result?.structuredContent ?? null };
  if (out.isError) throw classifyMessage(text);
  return out;
}

/** 免费：余额与今日消耗。返回工具原文（给管理员看），不含密钥。 */
export async function jianyuBalance(apiKey: string, options: { url?: string; fetchImpl?: typeof fetch } = {}): Promise<string> {
  const result = await callTool(apiKey, "usage_balance", {}, options);
  return (result.structured ? JSON.stringify(result.structured) : result.text).slice(0, 2000);
}
