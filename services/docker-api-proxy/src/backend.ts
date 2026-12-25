/**
 * 真实 daemon 后端：经 unix socket 与 Docker daemon 通信。
 *
 * 分两层：
 * - requestJson：普通请求（读正文、可换写 body、回传完整响应）；
 * - openRawSocket：exec start 的 hijack 通道——拿到原始 TCP socket 后
 *   由 server.ts 做字节计数与透传。
 */

import { connect, type Socket } from "node:net";

export interface BackendResponse {
  status: number;
  headers: Record<string, string>;
  body: Buffer;
}

export class BackendError extends Error {}

/** 读完整响应（含 chunked 解编码），只用于非流式小响应。 */
export function backendRequest(options: {
  socketPath: string;
  method: string;
  path: string;
  body?: Buffer;
  timeoutMs: number;
  /** 为 true 时返回原始 socket 与已读头（hijack 路径）。 */
}): Promise<BackendResponse> {
  return new Promise((resolve, reject) => {
    const socket = connect({ path: options.socketPath });
    const timer = setTimeout(() => {
      socket.destroy();
      reject(new BackendError("daemon_timeout"));
    }, options.timeoutMs);
    socket.on("error", (error) => {
      clearTimeout(timer);
      reject(new BackendError(`daemon_connect:${(error as NodeJS.ErrnoException).code ?? "unknown"}`));
    });
    socket.on("connect", () => {
      const lines = [
        `${options.method} ${options.path} HTTP/1.1`,
        `Host: docker`,
        `User-Agent: yx-docker-api-proxy`,
        `Accept-Encoding: identity`,
      ];
      if (options.body && options.body.length > 0) {
        lines.push(`Content-Type: application/json`);
        lines.push(`Content-Length: ${options.body.length}`);
      } else {
        lines.push(`Content-Length: 0`);
      }
      lines.push(`Connection: close`, ``, ``);
      socket.write(lines.join("\r\n"));
      if (options.body && options.body.length > 0) socket.write(options.body);
    });

    const chunks: Buffer[] = [];
    socket.on("data", (data) => chunks.push(data));
    socket.on("end", () => {
      clearTimeout(timer);
      const raw = Buffer.concat(chunks);
      const parsed = parseHttpResponse(raw);
      if (!parsed) {
        reject(new BackendError("daemon_bad_response"));
        return;
      }
      resolve(parsed);
    });
    socket.on("error", () => {
      /* 连接期错误上面已处理；end 之后的 error 忽略 */
    });
  });
}

/** 解析完整 HTTP 响应（connection:close 语义），支持 Content-Length 与 chunked。 */
export function parseHttpResponse(raw: Buffer): BackendResponse | null {
  const idx = raw.indexOf("\r\n\r\n");
  if (idx < 0) return null;
  const head = raw.slice(0, idx).toString("latin1");
  const lines = head.split("\r\n");
  const statusLine = lines[0] ?? "";
  const statusMatch = /^HTTP\/1\.\d (\d{3})/.exec(statusLine);
  if (!statusMatch) return null;
  const status = Number(statusMatch[1]);
  const headers: Record<string, string> = {};
  for (const line of lines.slice(1)) {
    const colon = line.indexOf(":");
    if (colon <= 0) continue;
    headers[line.slice(0, colon).trim().toLowerCase()] = line.slice(colon + 1).trim();
  }
  let body: Buffer = raw.slice(idx + 4);
  if ((headers["transfer-encoding"] ?? "").toLowerCase() === "chunked") {
    body = dechunk(body) as Buffer;
  } else if (headers["content-length"]) {
    const len = Number(headers["content-length"]);
    if (Number.isInteger(len) && body.length >= len) body = body.slice(0, len) as Buffer;
  }
  return { status, headers, body: body as Buffer };
}

function dechunk(input: Buffer): Buffer {
  const out: Buffer[] = [];
  let offset = 0;
  while (offset < input.length) {
    const eol = input.indexOf("\r\n", offset);
    if (eol < 0) break;
    const sizeText = input.slice(offset, eol).toString("latin1").split(";")[0]!.trim();
    const size = parseInt(sizeText, 16);
    if (!Number.isFinite(size) || size < 0) break;
    if (size === 0) break;
    const start = eol + 2;
    if (start + size > input.length) break;
    out.push(input.slice(start, start + size));
    offset = start + size + 2;
  }
  return Buffer.concat(out) as Buffer<ArrayBuffer>;
}

/** hijack 通道：连接 daemon 并交由调用方全权读写（调用方负责 write 请求）。 */
export function openDaemonSocket(socketPath: string): Promise<Socket> {
  return new Promise((resolve, reject) => {
    const socket = connect({ path: socketPath });
    const timer = setTimeout(() => {
      socket.destroy();
      reject(new BackendError("daemon_timeout"));
    }, 15_000);
    socket.on("error", (error) => {
      clearTimeout(timer);
      reject(new BackendError(`daemon_connect:${(error as NodeJS.ErrnoException).code ?? "unknown"}`));
    });
    socket.on("connect", () => {
      clearTimeout(timer);
      resolve(socket);
    });
  });
}

/** inspect 目标对象：返回标签与核心字段；不存在返回 null。 */
export interface InspectedObject {
  labels: Record<string, string>;
  id: string;
  name: string;
  running: boolean;
  image: string;
  mounts: Array<{ Type?: string; Name?: string; Destination?: string; RW?: boolean }>;
}

export async function inspectContainer(
  socketPath: string,
  target: string,
  timeoutMs: number,
): Promise<InspectedObject | null> {
  const response = await backendRequest({
    socketPath,
    method: "GET",
    path: `/containers/${encodeURIComponent(target)}/json`,
    timeoutMs,
  });
  if (response.status === 404) return null;
  if (response.status !== 200) throw new BackendError(`inspect_status_${response.status}`);
  let parsed: {
    Id?: string;
    Name?: string;
    Config?: { Labels?: Record<string, string> };
    State?: { Running?: boolean };
    Image?: string;
    Mounts?: InspectedObject["mounts"];
  };
  try {
    parsed = JSON.parse(response.body.toString("utf8"));
  } catch {
    throw new BackendError("inspect_bad_json");
  }
  return {
    labels: parsed.Config?.Labels ?? {},
    id: parsed.Id ?? "",
    name: (parsed.Name ?? "").replace(/^\//, ""),
    running: parsed.State?.Running === true,
    image: parsed.Image ?? "",
    mounts: parsed.Mounts ?? [],
  };
}

export interface InspectedVolume {
  labels: Record<string, string>;
  name: string;
  local: boolean;
  created?: string;
}

export async function inspectVolume(
  socketPath: string,
  name: string,
  timeoutMs: number,
): Promise<InspectedVolume | null> {
  const response = await backendRequest({
    socketPath,
    method: "GET",
    path: `/volumes/${encodeURIComponent(name)}`,
    timeoutMs,
  });
  if (response.status === 404) return null;
  if (response.status !== 200) throw new BackendError(`inspect_volume_status_${response.status}`);
  let parsed: { Name?: string; Labels?: Record<string, string>; CreatedAt?: string; Driver?: string; Scope?: string; Options?: unknown };
  try {
    parsed = JSON.parse(response.body.toString("utf8"));
  } catch {
    throw new BackendError("inspect_volume_bad_json");
  }
  return {
    labels: parsed.Labels ?? {}, name: parsed.Name ?? "", created: parsed.CreatedAt,
    local: parsed.Driver === "local" && parsed.Scope === "local" && parsed.Options == null,
  };
}

// Internal-only. Include stopped containers and mounts outside the managed set.
export async function exclusiveMount(socketPath: string, volume: string, timeoutMs: number, id?: string): Promise<boolean> {
  const filters = encodeURIComponent(JSON.stringify({ volume: [volume] }));
  const response = await backendRequest({
    socketPath, method: "GET", path: "/containers/json?all=1&filters=" + filters, timeoutMs,
  });
  if (response.status !== 200) return false;
  const list = JSON.parse(response.body.toString("utf8"));
  return Array.isArray(list) && (id ? list.length === 1 && list[0]?.Id === id : list.length === 0);
}
