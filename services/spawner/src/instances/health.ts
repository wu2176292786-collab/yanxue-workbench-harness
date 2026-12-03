/**
 * 实例健康检查（契约 1 §7 / TASK-3.3）。
 *
 * 三层，不触发模型调用：
 *   Liveness   GET /（无凭据，Host=公开 authority）        期望 401
 *   Readiness  GET /?token=<launch token>                  期望 303 + Set-Cookie
 *              GET /（带页面 Cookie，同一 Host）            期望 200 text/html
 *
 * token 优先从 entrypoint 写的 secret 文件读取（D3）：
 *   /data/dsh-home/run/launch-token（0400）
 * token 只保存在内存/运行时状态，绝不进入日志或数据库。
 */

import { request as httpRequest } from "node:http";
import type { ContainerEndpoint, ContainerRuntime } from "./runtime.ts";

export interface HttpResponse {
  status: number;
  headers: Record<string, string | string[] | undefined>;
  body: string;
}

export class InstanceHealthError extends Error {
  readonly code: "liveness_failed" | "token_missing" | "exchange_failed" | "page_failed" | "timeout";
  constructor(code: InstanceHealthError["code"], message: string) {
    super(message);
    this.name = "InstanceHealthError";
    this.code = code;
  }
}

export function httpGet(
  endpoint: ContainerEndpoint,
  path: string,
  options: { hostHeader?: string; cookie?: string; timeoutMs?: number } = {},
): Promise<HttpResponse> {
  return new Promise((resolve, reject) => {
    const headers: Record<string, string> = {};
    if (options.hostHeader) headers.host = options.hostHeader;
    if (options.cookie) headers.cookie = options.cookie;
    const req = httpRequest(
      {
        host: endpoint.host,
        port: endpoint.port,
        path,
        method: "GET",
        headers,
      },
      (res) => {
        const chunks: Buffer[] = [];
        let size = 0;
        res.on("data", (chunk: Buffer) => {
          size += chunk.length;
          if (size <= 256 * 1024) chunks.push(chunk);
        });
        res.on("end", () => {
          resolve({
            status: res.statusCode ?? 0,
            headers: res.headers,
            body: Buffer.concat(chunks).toString("utf8"),
          });
        });
      },
    );
    const timeoutMs = options.timeoutMs ?? 1_000;
    req.setTimeout(timeoutMs, () => {
      req.destroy(new Error(`HTTP 超时（${timeoutMs}ms）`));
    });
    req.on("error", reject);
    req.end();
  });
}

function firstSetCookie(headers: HttpResponse["headers"]): string | null {
  const raw = headers["set-cookie"];
  const first = Array.isArray(raw) ? raw[0] : raw;
  if (!first) return null;
  return first.split(";")[0] ?? null;
}

export async function checkLiveness(endpoint: ContainerEndpoint, host: string): Promise<void> {
  let response: HttpResponse;
  try {
    response = await httpGet(endpoint, "/", { hostHeader: host, timeoutMs: 1_000 });
  } catch (error) {
    throw new InstanceHealthError("liveness_failed", `连接失败：${error instanceof Error ? error.message : String(error)}`);
  }
  if (response.status !== 401) {
    throw new InstanceHealthError("liveness_failed", `GET / 期望 401，实际 ${response.status}`);
  }
}

export async function establishPageSession(
  endpoint: ContainerEndpoint,
  host: string,
  launchToken: string,
): Promise<{ pageCookie: string }> {
  const exchanged = await httpGet(
    endpoint,
    `/?token=${encodeURIComponent(launchToken)}`,
    { hostHeader: host, timeoutMs: 2_000 },
  );
  if (exchanged.status !== 303) {
    throw new InstanceHealthError("exchange_failed", `token 交换期望 303，实际 ${exchanged.status}`);
  }
  const cookie = firstSetCookie(exchanged.headers);
  if (!cookie) {
    throw new InstanceHealthError("exchange_failed", "token 交换未返回 Set-Cookie");
  }
  return { pageCookie: cookie };
}

/**
 * 为一条 WebSocket 连接申请独立的 API Cookie（契约 §8.2 第 3 步）。
 * 必须显式 `interactions=answer`，否则研学 UI 的确认事件会被上游拒绝。
 * 每次调用都会创建新的 API Peer；一个 Cookie 只能配一条 Socket。
 */
export async function establishApiSession(
  endpoint: ContainerEndpoint,
  host: string,
  launchToken: string,
): Promise<{ apiCookie: string }> {
  const exchanged = await httpGet(
    endpoint,
    `/connect?token=${encodeURIComponent(launchToken)}&interactions=answer`,
    { hostHeader: host, timeoutMs: 3_000 },
  );
  if (exchanged.status !== 302 && exchanged.status !== 303) {
    throw new InstanceHealthError("exchange_failed", `API Cookie 交换期望 302，实际 ${exchanged.status}`);
  }
  const cookie = firstSetCookie(exchanged.headers);
  if (!cookie) {
    throw new InstanceHealthError("exchange_failed", "API Cookie 交换未返回 Set-Cookie");
  }
  return { apiCookie: cookie };
}

export async function checkReadyPage(
  endpoint: ContainerEndpoint,
  host: string,
  pageCookie: string,
): Promise<string> {
  const page = await httpGet(endpoint, "/", {
    hostHeader: host,
    cookie: pageCookie,
    timeoutMs: 2_000,
  });
  const type = String(page.headers["content-type"] ?? "");
  if (page.status !== 200 || !type.includes("text/html")) {
    throw new InstanceHealthError("page_failed", `GET / 期望 200 text/html，实际 ${page.status} ${type}`);
  }
  return page.body;
}

export interface ReadySession {
  launchToken: string;
  pageCookie: string;
  endpoint: ContainerEndpoint;
}

export interface WaitForReadyOptions {
  runtime: Pick<ContainerRuntime, "readFile">;
  containerId: string;
  endpoint: ContainerEndpoint;
  host: string;
  timeoutMs: number;
  pollMs: number;
  tokenPath: string;
  now?: () => number;
  sleep?: (ms: number) => Promise<void>;
}

/**
 * 轮询直到三层探针全部通过。超时抛出 InstanceHealthError('timeout')，
 * 错误中只有状态码与耗时，不含 token。
 */
export async function waitForReady(options: WaitForReadyOptions): Promise<ReadySession> {
  const now = options.now ?? (() => Date.now());
  const sleep = options.sleep ?? ((ms: number) => new Promise((resolve) => setTimeout(resolve, ms)));
  const deadline = now() + options.timeoutMs;
  let lastError: InstanceHealthError | null = null;
  let sawToken = false;

  while (now() < deadline) {
    const token = await options.runtime.readFile(options.containerId, options.tokenPath);
    if (token) {
      sawToken = true;
      try {
        await checkLiveness(options.endpoint, options.host);
        const { pageCookie } = await establishPageSession(options.endpoint, options.host, token);
        await checkReadyPage(options.endpoint, options.host, pageCookie);
        return { launchToken: token, pageCookie, endpoint: options.endpoint };
      } catch (error) {
        lastError =
          error instanceof InstanceHealthError
            ? error
            : new InstanceHealthError("liveness_failed", String(error));
      }
    }
    await sleep(options.pollMs);
  }

  if (!sawToken) {
    throw new InstanceHealthError(
      "token_missing",
      `启动超时（${options.timeoutMs}ms）：未读到 launch-token secret 文件`,
    );
  }
  throw new InstanceHealthError(
    "timeout",
    `启动超时（${options.timeoutMs}ms）：最后一次探测 ${
      lastError ? `${lastError.code} ${lastError.message}` : "unknown"
    }`,
  );
}
