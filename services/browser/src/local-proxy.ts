/**
 * 容器内本地代理：给 Chromium 用的「无认证入口 → 带认证上游」转发器。
 *
 * 为什么需要它：headless Chromium 不支持通过 CDP 的 auth challenge 完成代理
 * 认证（实测 ERR_PROXY_AUTH_UNSUPPORTED），也不接受 --proxy-server 里带
 * 用户名密码（实测 ERR_NO_SUPPORTED_PROXIES）。因此 Chromium 连本机
 * 127.0.0.1 上的这个转发器，转发器再给 web-proxy 的 CONNECT 代理补上
 * Proxy-Authorization。
 *
 * 安全边界：
 * - 只监听 127.0.0.1，容器外不可达；
 * - 上游地址与凭据只来自容器环境，不接受客户端指定；
 * - 不做任何缓存/内容记录，审计仍由 web-proxy 完成。
 */
import { createServer, request as httpRequest, type Server } from "node:http";
import type { Duplex } from "node:stream";

export interface LocalProxyOptions {
  upstreamUrl: string;
  user: string;
  pass: string;
}

export interface LocalProxy {
  url: string;
  close: () => Promise<void>;
}

function basicAuth(user: string, pass: string): string {
  return `Basic ${Buffer.from(`${user}:${pass}`, "utf8").toString("base64")}`;
}

function parseUpstream(raw: string): { host: string; port: number } {
  const url = new URL(raw);
  return {
    host: url.hostname,
    port: Number(url.port || (url.protocol === "https:" ? 443 : 80)),
  };
}

/** 把上游 CONNECT 的非 2xx 响应转成客户端可读的状态行。 */
function writeConnectFailure(client: Duplex, status: number, statusText: string): void {
  if (client.destroyed) return;
  client.end(`HTTP/1.1 ${status} ${statusText || "Proxy Error"}\r\n\r\n`);
}

export function startLocalProxy(options: LocalProxyOptions): Promise<LocalProxy> {
  const upstream = parseUpstream(options.upstreamUrl);
  const authorization = basicAuth(options.user, options.pass);

  const server: Server = createServer((req, res) => {
    let target: URL;
    try {
      target = new URL(req.url ?? "");
    } catch {
      res.writeHead(400, { "content-type": "text/plain" });
      res.end("bad proxy request");
      return;
    }
    // https 走 CONNECT；这里只处理明文 http 的绝对地址请求。
    if (target.protocol !== "http:") {
      res.writeHead(400, { "content-type": "text/plain" });
      res.end("unsupported proxy scheme");
      return;
    }

    const headers = { ...req.headers };
    delete headers["proxy-authorization"];
    headers["proxy-authorization"] = authorization;
    // 交给上游代理，由它重新解析目标；不要复用客户端的 keep-alive。
    headers.connection = "close";

    const upstreamReq = httpRequest(
      {
        host: upstream.host,
        port: upstream.port,
        method: req.method,
        path: target.toString(),
        headers,
      },
      (upstreamRes) => {
        res.writeHead(upstreamRes.statusCode ?? 502, upstreamRes.headers);
        upstreamRes.pipe(res);
      },
    );
    upstreamReq.on("error", () => {
      if (!res.headersSent) res.writeHead(502, { "content-type": "text/plain" });
      res.end("proxy upstream error");
    });
    req.pipe(upstreamReq);
  });

  server.on("connect", (req, clientSocket, head) => {
    const authority = req.url ?? "";
    if (!/^[^:\s]+:\d{1,5}$/.test(authority)) {
      writeConnectFailure(clientSocket, 400, "Bad Request");
      return;
    }
    const upstreamReq = httpRequest({
      host: upstream.host,
      port: upstream.port,
      method: "CONNECT",
      path: authority,
      headers: {
        host: authority,
        "proxy-authorization": authorization,
      },
    });

    upstreamReq.on("connect", (upstreamRes, upstreamSocket, upstreamHead) => {
      if (upstreamRes.statusCode !== 200) {
        writeConnectFailure(clientSocket, upstreamRes.statusCode ?? 502, upstreamRes.statusMessage ?? "");
        upstreamSocket.destroy();
        return;
      }
      clientSocket.write("HTTP/1.1 200 Connection Established\r\n\r\n");
      if (upstreamHead.length > 0) clientSocket.write(upstreamHead);
      if (head.length > 0) upstreamSocket.write(head);
      upstreamSocket.pipe(clientSocket);
      clientSocket.pipe(upstreamSocket);
      upstreamSocket.on("error", () => clientSocket.destroy());
      clientSocket.on("error", () => upstreamSocket.destroy());
      upstreamSocket.on("close", () => clientSocket.destroy());
      clientSocket.on("close", () => upstreamSocket.destroy());
    });

    // CONNECT 的非 2xx 由 Node 作为普通 response 返回。
    upstreamReq.on("response", (upstreamRes) => {
      writeConnectFailure(clientSocket, upstreamRes.statusCode ?? 502, upstreamRes.statusMessage ?? "");
      upstreamRes.resume();
    });
    upstreamReq.on("error", () => writeConnectFailure(clientSocket, 502, "Bad Gateway"));
    upstreamReq.end();
  });

  // 记录所有客户端连接，关闭时强制断开，避免隧道把进程挂住。
  const sockets = new Set<Duplex>();
  server.on("connection", (socket) => {
    sockets.add(socket);
    socket.on("close", () => sockets.delete(socket));
  });

  return new Promise<LocalProxy>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      if (address === null || typeof address === "string") {
        reject(new Error("本地代理未能绑定端口"));
        return;
      }
      resolve({
        url: `http://127.0.0.1:${address.port}`,
        close: () =>
          new Promise<void>((done) => {
            for (const socket of sockets) socket.destroy();
            sockets.clear();
            server.close(() => done());
          }),
      });
    });
  });
}
