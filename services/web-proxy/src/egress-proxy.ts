/**
 * 浏览器专用出网代理（HTTP CONNECT + 普通 HTTP）。
 *
 * 浏览器容器只接 tenant-net（internal），没有默认路由；它的 Chromium 被
 * 配置成只走本代理（--proxy-server=本服务:8098）。因此：
 *   - 页面导航与所有子资源都必须经过这里；
 *   - 这里对 CONNECT 目标做 DNS 解析与私网/元数据拦截，并连接解析后的 IP，
 *     避免 DNS 重绑定；
 *   - 只有浏览器容器（nftables 白名单）能访问本端口，且还需要 Proxy-Authorization。
 *
 * 只允许 80/443/8080/8443，避免把浏览器变成任意端口的扫描器。
 */
import { timingSafeEqual } from "node:crypto";
import {
  createServer,
  request as httpRequest,
  type IncomingMessage,
  type Server,
  type ServerResponse,
} from "node:http";
import { connect as netConnect, type Socket } from "node:net";

import { assertSafeFetchUrl, BlockedUrlError, resolveSafeHost, type Lookup } from "../../shared/ssrf.ts";
import { AuditLog } from "./audit.ts";

export interface EgressProxyConfig {
  port: number;
  user: string;
  token: string;
  maxUrlLength: number;
  connectTimeoutMs: number;
  idleTimeoutMs: number;
  allowedPorts: number[];
  maxTunnels: number;
  auditPath: string | null;
}

export interface EgressProxyDeps {
  lookup?: Lookup;
  audit?: AuditLog;
  now?: () => number;
  connect?: typeof netConnect;
  request?: typeof httpRequest;
}

export interface EgressProxy {
  server: Server;
  close: () => Promise<void>;
}

function header(req: IncomingMessage, name: string): string | null {
  const value = req.headers[name];
  if (Array.isArray(value)) return value[0] ?? null;
  return value ?? null;
}

function safeEqual(provided: string, expected: string): boolean {
  const a = Buffer.from(provided);
  const b = Buffer.from(expected);
  if (a.length !== b.length) return false;
  return timingSafeEqual(a, b);
}

function checkAuth(req: IncomingMessage, config: EgressProxyConfig): boolean {
  if (!config.token) return false;
  const raw = header(req, "proxy-authorization");
  if (!raw) return false;
  const match = /^Basic\s+(.+)$/i.exec(raw.trim());
  if (!match) return false;
  const decoded = Buffer.from(match[1]!, "base64").toString("utf8");
  const separator = decoded.indexOf(":");
  if (separator < 0) return false;
  const user = decoded.slice(0, separator);
  const password = decoded.slice(separator + 1);
  return user === config.user && safeEqual(password, config.token);
}

function splitConnectTarget(raw: string): { host: string; port: number } {
  // CONNECT 的目标是 host:port；借 URL 解析处理 IPv6 方括号。
  const parsed = new URL(`http://${raw}`);
  const port = parsed.port ? Number(parsed.port) : 443;
  const host = parsed.hostname.replace(/^\[|\]$/g, "");
  return { host, port };
}

function deny(socket: Socket, status: number, reason: string): void {
  try {
    socket.end(`HTTP/1.1 ${status} ${reason}\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`);
  } catch {
    socket.destroy();
  }
}

function denyResponse(res: ServerResponse, status: number, message: string): void {
  if (res.headersSent) {
    res.end();
    return;
  }
  res.writeHead(status, { "content-type": "text/plain; charset=utf-8", "cache-control": "no-store" });
  res.end(message);
}

export function createEgressProxy(config: EgressProxyConfig, deps: EgressProxyDeps = {}): EgressProxy {
  const lookup = deps.lookup;
  const audit = deps.audit ?? new AuditLog(config.auditPath);
  const now = deps.now ?? Date.now;
  const connect = deps.connect ?? netConnect;
  const request = deps.request ?? httpRequest;
  let tunnels = 0;

  function writeAudit(record: {
    client: string;
    host: string;
    port: number;
    status: number;
    ms: number;
    bytes?: number;
    errorCode?: string;
  }): void {
    audit.write({
      ts: new Date(now()).toISOString(),
      client: record.client,
      op: "browser-proxy",
      url: `${record.host}:${record.port}`,
      status: record.status,
      ms: record.ms,
      ...(record.bytes === undefined ? {} : { bytes: record.bytes }),
      ...(record.errorCode === undefined ? {} : { errorCode: record.errorCode }),
    });
  }

  async function handleConnect(req: IncomingMessage, clientSocket: Socket, head: Buffer): Promise<void> {
    const startedAt = now();
    const client = req.socket.remoteAddress ?? "unknown";
    let host = "unknown";
    let port = 0;
    let status = 502;
    let errorCode: string | undefined;
    let audited = false;
    const auditOnce = (finalStatus: number, code?: string): void => {
      if (audited) return;
      audited = true;
      writeAudit({
        client,
        host,
        port,
        status: finalStatus,
        ms: Math.max(0, now() - startedAt),
        ...(code ? { errorCode: code } : {}),
      });
    };

    try {
      if (!checkAuth(req, config)) {
        status = 407;
        errorCode = "proxy_auth_required";
        deny(clientSocket, 407, "Proxy Authentication Required");
        auditOnce(status, errorCode);
        return;
      }
      const target = splitConnectTarget(req.url ?? "");
      host = target.host;
      port = target.port;
      if (!config.allowedPorts.includes(port)) {
        status = 403;
        errorCode = "port_not_allowed";
        deny(clientSocket, 403, "Forbidden");
        auditOnce(status, errorCode);
        return;
      }
      if (tunnels >= config.maxTunnels) {
        status = 503;
        errorCode = "too_many_tunnels";
        deny(clientSocket, 503, "Service Unavailable");
        auditOnce(status, errorCode);
        return;
      }

      let resolved: { address: string; family: number };
      try {
        resolved = await resolveSafeHost(host, lookup);
      } catch (error) {
        if (error instanceof BlockedUrlError) {
          status = 403;
          errorCode = error.code;
          deny(clientSocket, 403, "Forbidden");
          auditOnce(status, errorCode);
          return;
        }
        throw error;
      }

      const upstream = connect({
        host: resolved.address,
        port,
        timeout: config.connectTimeoutMs,
      });
      tunnels += 1;
      let closed = false;
      const finish = (finalStatus: number, code?: string): void => {
        if (closed) return;
        closed = true;
        tunnels = Math.max(0, tunnels - 1);
        auditOnce(finalStatus, code);
      };

      upstream.once("connect", () => {
        status = 200;
        clientSocket.write("HTTP/1.1 200 Connection Established\r\n\r\n");
        if (head.length > 0) upstream.write(head);
        upstream.pipe(clientSocket);
        clientSocket.pipe(upstream);
      });
      upstream.once("error", () => {
        status = 502;
        errorCode = "upstream_unreachable";
        deny(clientSocket, 502, "Bad Gateway");
        finish(502, errorCode);
      });
      upstream.once("close", () => {
        clientSocket.destroy();
        finish(status, errorCode);
      });
      clientSocket.once("error", () => {
        upstream.destroy();
        finish(status, errorCode);
      });
      clientSocket.once("close", () => {
        upstream.destroy();
        finish(status, errorCode);
      });

      clientSocket.setTimeout(config.idleTimeoutMs, () => {
        errorCode = "idle_timeout";
        upstream.destroy();
        clientSocket.destroy();
        finish(status, errorCode);
      });
      upstream.setTimeout(config.idleTimeoutMs, () => {
        errorCode = "idle_timeout";
        upstream.destroy();
        clientSocket.destroy();
        finish(status, errorCode);
      });
    } catch (error) {
      console.error(`[browser-proxy] CONNECT 失败：${error instanceof Error ? error.message : String(error)}`);
      status = 502;
      errorCode = "proxy_error";
      deny(clientSocket, 502, "Bad Gateway");
      auditOnce(status, errorCode);
    }
  }

  async function handleHttp(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const startedAt = now();
    const client = req.socket.remoteAddress ?? "unknown";
    let host = "unknown";
    let port = 0;
    let status = 502;
    let errorCode: string | undefined;
    try {
      if (!checkAuth(req, config)) {
        status = 407;
        errorCode = "proxy_auth_required";
        res.writeHead(407, { "proxy-authenticate": 'Basic realm="yx-browser"' });
        res.end();
        return;
      }
      let url: URL;
      try {
        url = await assertSafeFetchUrl(req.url ?? "", config.maxUrlLength, lookup);
      } catch (error) {
        status = 403;
        errorCode = error instanceof BlockedUrlError ? error.code : "blocked_url";
        denyResponse(res, 403, "Forbidden");
        return;
      }
      host = url.hostname.replace(/^\[|\]$/g, "");
      port = Number(url.port || (url.protocol === "https:" ? 443 : 80));
      if (!config.allowedPorts.includes(port)) {
        status = 403;
        errorCode = "port_not_allowed";
        denyResponse(res, 403, "Forbidden");
        return;
      }
      let resolved: { address: string; family: number };
      try {
        resolved = await resolveSafeHost(host, lookup);
      } catch (error) {
        status = 403;
        errorCode = error instanceof BlockedUrlError ? error.code : "blocked_url";
        denyResponse(res, 403, "Forbidden");
        return;
      }

      const upstream = request({
        host: resolved.address,
        port,
        method: req.method,
        path: `${url.pathname}${url.search}`,
        headers: { ...req.headers, host: url.host },
        timeout: config.connectTimeoutMs,
      }, (upstreamRes) => {
        status = upstreamRes.statusCode ?? 502;
        res.writeHead(status, upstreamRes.headers);
        upstreamRes.pipe(res);
      });
      upstream.once("error", () => {
        status = 502;
        errorCode = "upstream_unreachable";
        denyResponse(res, 502, "Bad Gateway");
      });
      req.pipe(upstream);
    } catch (error) {
      console.error(`[browser-proxy] HTTP 失败：${error instanceof Error ? error.message : String(error)}`);
      status = 502;
      errorCode = "proxy_error";
      denyResponse(res, 502, "Bad Gateway");
    } finally {
      const record = (): void => {
        writeAudit({ client, host, port, status, ms: Math.max(0, now() - startedAt), ...(errorCode ? { errorCode } : {}) });
      };
      if (res.writableEnded) record();
      else res.once("close", record);
    }
  }

  const server = createServer((req, res) => {
    void handleHttp(req, res);
  });
  server.on("connect", (req, socket, head) => {
    void handleConnect(req, socket as Socket, head);
  });
  server.on("clientError", (_error, socket) => {
    if (socket.writable) socket.end("HTTP/1.1 400 Bad Request\r\n\r\n");
  });

  return {
    server,
    close: () => new Promise<void>((resolve) => {
      server.close(() => resolve());
    }),
  };
}
