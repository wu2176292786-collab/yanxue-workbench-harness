/**
 * docker-api-proxy 服务端：正向白名单的 Docker Engine HTTP API 代理。
 *
 * 结构：
 * - node http server 处理普通请求：解析 → 端点白名单 → 字段级校验 →
 *   目标 owner 核验（向真实 daemon 查对象，按规范化 owner 裁决）→ 转发；
 * - upgrade 事件只处理 exec start 的 hijack：校验注册的 execId 与正文后
 *   建立裸 TCP 透传，客户端→daemon 方向字节计数（stdin 限额）；
 * - 日志只写 method/路径形态/裁决码/目标 owner，绝不写正文与 token。
 */

import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import type { Socket } from "node:net";
import { matchesVolume, matchesIdentity } from "./grants.ts";
import type { ProxyConfig } from "./config.ts";
import {
  backendRequest,
  exclusiveMount,
  inspectContainer,
  inspectVolume,
  openDaemonSocket,
  type InspectedObject,
} from "./backend.ts";
import {
  cleanTargetId,
  normalizePath,
  ownerMatches,
  validContainerListQuery,
  validRemoveQuery,
  validRestartQuery,
  validStatsQuery,
  validStopQuery,
  validVolumeRemoveQuery,
  validateContainerCreate,
  validateExecCreate,
  validateExecStart,
  validateVolumeCreate,
} from "./validate.ts";

interface ExecGrant {
  containerId: string;
  kind: "cat" | "token";
  createdAt: number;
  /** start 已消费（单次性）；grant 保留是为了放行 CLI 的 GET /exec/<id>/json 退出码检查。 */
  started: boolean;
}

const EXEC_GRANT_TTL_MS = 10 * 60 * 1000;
const EXEC_GRANT_MAX = 1000;
const HIJACK_MAX_MS = 300_000;

export interface ProxyServerOptions {
  config: ProxyConfig;
  logger?: (line: string) => void;
}

function writeError(res: ServerResponse, status: number, code: string): void {
  if (res.writableEnded) return;
  const body = JSON.stringify({ message: `yx-proxy: ${code}` });
  res.writeHead(status, {
    "Content-Type": "application/json",
    "Content-Length": Buffer.byteLength(body),
    Connection: "close",
  });
  res.end(body);
}

/** 端点裁决日志：不写正文、token、env。 */
export function createProxyServer(options: ProxyServerOptions): Server {
  const { config } = options;
  const reserved = (name: string) => config.volumeGrants?.find(g =>
    g.volume === name || name === `yx-prewarm-${g.instance}-data` || (g.tenant && name === `yx-tenant-${g.tenant}-data`));
  const log = options.logger ?? ((line: string) => console.log(line));
  const execGrants = new Map<string, ExecGrant>();

  const audit = (method: string, path: string, verdict: string, extra = ""): void => {
    log(`[proxy] ${method} ${path} verdict=${verdict}${extra ? ` ${extra}` : ""}`);
  };

  // 过期 grant 清扫（低频、不阻碍退出）。
  const sweeper = setInterval(() => {
    const now = Date.now();
    for (const [id, grant] of execGrants) {
      if (now - grant.createdAt > EXEC_GRANT_TTL_MS) execGrants.delete(id);
    }
  }, 60_000);
  sweeper.unref();

  /** 目标容器裁决：按真实对象核 owner，返回不可变 ID 或 null（拒绝/隐藏）。 */
  async function resolveContainer(
    target: string,
  ): Promise<{ info: InspectedObject; immutableId: string } | null> {
    const info = await inspectContainer(config.socketPath, target, config.upstreamTimeoutMs);
    if (!info) return null;
    const grant = config.volumeGrants?.find(g =>
      g.original === info.id || g.instance === info.labels["yx.instance-id"] ||
      info.mounts.some(m => m.Name === g.volume));
    if (grant) {
      const previous = grant.original === info.id && !("yx.spawner.owner" in info.labels);
      const mount = info.mounts[0];
      const rebuilt = info.labels["yx.spawner.owner"] === config.owner && info.labels["yx.spawner.historical"] === "true";
      if ((!previous && !rebuilt) ||
          !matchesIdentity(grant, info.labels, previous) || info.image !== grant.image || !config.allowedImages.includes(info.image) ||
          info.name !== `yx-inst-${grant.instance}` || info.mounts.length !== 1 || !mount ||
          mount.Type !== "volume" || mount.Name !== grant.volume || mount.Destination !== "/data" || !mount.RW) return null;
      const volume = await inspectVolume(config.socketPath, grant.volume, config.upstreamTimeoutMs);
      if (!volume || !matchesVolume(grant, volume) ||
          !await exclusiveMount(config.socketPath, grant.volume, config.upstreamTimeoutMs, info.id)) return null;
    } else if (!ownerMatches(info.labels, config) || "yx.spawner.historical" in info.labels) return null;
    // 短 ID 前缀校验：防止把短 hex 前缀解析到非预期对象。
    if (/^[0-9a-f]{12,63}$/.test(target) && !info.id.startsWith(target)) return null;
    return { info, immutableId: info.id };
  }

  async function forward(
    res: ServerResponse,
    method: string,
    upstreamPath: string,
    body?: Buffer,
  ): Promise<void> {
    try {
      const response = await backendRequest({
        socketPath: config.socketPath,
        method,
        path: upstreamPath,
        ...(body !== undefined ? { body } : {}),
        timeoutMs: config.upstreamTimeoutMs,
      });
      const headers: Record<string, string> = {
        "Content-Type": response.headers["content-type"] ?? "application/json",
        "Content-Length": String(response.body.length),
      };
      if (response.headers["api-version"]) headers["Api-Version"] = response.headers["api-version"];
      res.writeHead(response.status, headers);
      res.end(response.body);
    } catch (error) {
      audit(method, upstreamPath.split("?")[0] ?? "", "upstream_error");
      writeError(res, 502, `upstream_${error instanceof Error ? error.message.slice(0, 40) : "error"}`);
    }
  }

  async function readBody(req: IncomingMessage, limit: number): Promise<Buffer | null> {
    const chunks: Buffer[] = [];
    let total = 0;
    for await (const chunk of req) {
      total += (chunk as Buffer).length;
      if (total > limit) return null;
      chunks.push(chunk as Buffer);
    }
    return Buffer.concat(chunks);
  }

  async function handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const method = req.method ?? "";
    const rawUrl = req.url ?? "";
    const normalized = normalizePath(rawUrl);
    if (!normalized) {
      audit(method, "<malformed>", "reject_path");
      writeError(res, 400, "path_malformed");
      return;
    }
    const { path, query } = normalized;
    // 日志路径形态化：目标 ID 不落地（虽然它们不含密钥，保持最小日志面）。
    const logPath = path.replace(/\/[0-9a-fA-Z][0-9a-zA-Z_.-]{8,127}(?=\/|$)/g, "/<id>");

    // 代理自身元信息（不接触 daemon）：spawner 启动校验 owner 一致性用。
    if (method === "GET" && path === "/yx-proxy-meta") {
      const body = JSON.stringify({ owner: config.owner, api: "yx-docker-api-proxy/1" });
      res.writeHead(200, { "Content-Type": "application/json", "Content-Length": Buffer.byteLength(body) });
      res.end(body);
      return;
    }

    if ((method === "HEAD" || method === "GET") && path === "/_ping") {
      audit(method, path, "allow_ping");
      await forward(res, method, path);
      return;
    }
    if (method === "GET" && path === "/version") {
      audit(method, path, "allow_version");
      await forward(res, method, path);
      return;
    }

    // ── 受管容器清单（唯一受支持的列表查询；响应按规范化 owner 过滤改写） ──
    if (method === "GET" && path === "/containers/json") {
      if (!validContainerListQuery(query)) {
        audit(method, path, "reject_list_query");
        writeError(res, 403, "list_query_not_allowed");
        return;
      }
      try {
        const response = await backendRequest({
          socketPath: config.socketPath,
          method,
          // 版本前缀/查询原样转发（校验已按规范化路径通过）。
          path: rawUrl,
          timeoutMs: config.upstreamTimeoutMs,
        });
        if (response.status !== 200) {
          res.writeHead(response.status, { "Content-Length": response.body.length });
          res.end(response.body);
          return;
        }
        let items: Array<{ Id?: string; Labels?: Record<string, string> }>;
        try {
          items = JSON.parse(response.body.toString("utf8"));
        } catch {
          writeError(res, 502, "upstream_bad_json");
          return;
        }
        if (!Array.isArray(items)) {
          writeError(res, 502, "upstream_bad_json");
          return;
        }
        const visible = [];
        for (const item of items) {
          if (config.volumeGrants) {
            if (item.Id && /^[a-f0-9]{64}$/.test(item.Id) && await resolveContainer(item.Id)) visible.push(item);
          } else if (ownerMatches(item.Labels, config) && !item.Labels?.["yx.spawner.historical"]) {
            visible.push(item);
          }
        }
        const body = Buffer.from(JSON.stringify(visible), "utf8");
        audit(method, path, "allow_list", `visible=${visible.length}/${items.length}`);
        res.writeHead(200, { "Content-Type": "application/json", "Content-Length": body.length });
        res.end(body);
      } catch {
        writeError(res, 502, "upstream_error");
      }
      return;
    }

    // ── containers/create ──
    if (method === "POST" && path === "/containers/create") {
      const name = query.get("name");
      const bodyRaw = await readBody(req, config.bodyBytesMax);
      if (bodyRaw === null) {
        audit(method, logPath, "reject_body_size");
        writeError(res, 413, "body_too_large");
        return;
      }
      let parsed: unknown;
      try {
        parsed = bodyRaw.length > 0 ? JSON.parse(bodyRaw.toString("utf8")) : null;
      } catch {
        audit(method, logPath, "reject_body_json");
        writeError(res, 400, "body_not_json");
        return;
      }
      const verdict = validateContainerCreate(parsed, name, config);
      if (!verdict.ok) {
        audit(method, logPath, `reject_${verdict.code}`);
        writeError(res, 403, verdict.code ?? "create_rejected");
        return;
      }
      // Docker would implicitly create a missing volume, or reuse an existing
      // foreign one. The validated request contains exactly one /data bind.
      const create = verdict.body as { Image: string; Env?: string[]; Labels: Record<string,string>; HostConfig: { Binds: [string] } };
      const volumeName = create.HostConfig.Binds[0].split(":")[0]!;
      const volume = await inspectVolume(config.socketPath, volumeName, config.upstreamTimeoutMs);
      const binding = volume?.labels["yx.adopted-tenant-id"];
      const grant = reserved(volumeName) ?? config.volumeGrants?.find(g =>
        g.instance === create.Labels["yx.instance-id"] ||
        g.tenant === (create.Labels["yx.tenant-id"] ?? create.Labels["yx.adopted-tenant-id"]));
      const allowed = volume && volume.name === volumeName && (grant
        ? create.Image === grant.image && matchesVolume(grant, volume) && matchesIdentity(grant, create.Labels) &&
          create.Env?.includes(`YX_TENANT_ID=${grant.tenant}`) && create.Env.includes(`YX_INSTANCE_ID=${grant.instance}`) &&
          await exclusiveMount(config.socketPath, volumeName, config.upstreamTimeoutMs)
        : ownerMatches(volume.labels, config) &&
          (binding === undefined || (binding && binding === create.Labels["yx.adopted-tenant-id"])));
      if (!allowed) {
        audit(method, logPath, "reject_mount_owner");
        writeError(res, 403, "mount_unavailable");
        return;
      }
      if (grant) create.Labels["yx.spawner.historical"] = "true";
      const rewritten = Buffer.from(JSON.stringify(verdict.body), "utf8");
      audit(method, logPath, "allow_create");
      await forward(res, method, `/containers/create?name=${encodeURIComponent(name ?? "")}`, rewritten);
      return;
    }

    // ── volumes ──
    const volumeMatch = /^\/volumes(?:\/([^/]+))?$/.exec(path);
    if (volumeMatch) {
      const target = volumeMatch[1];
      if (method === "POST" && path === "/volumes/create") {
        const bodyRaw = await readBody(req, 16_384);
        if (bodyRaw === null) {
          writeError(res, 413, "body_too_large");
          return;
        }
        let parsed: unknown;
        try {
          parsed = JSON.parse(bodyRaw.toString("utf8"));
        } catch {
          writeError(res, 400, "body_not_json");
          return;
        }
        const verdict = validateVolumeCreate(parsed, config);
        if (!verdict.ok) {
          audit(method, path, `reject_${verdict.code}`);
          writeError(res, 403, verdict.code ?? "volume_rejected");
          return;
        }
        const name = (verdict.body as { Name: string }).Name;
        const existing = await inspectVolume(config.socketPath, name, config.upstreamTimeoutMs);
        if (reserved(name) || (existing && (existing.name !== name || !ownerMatches(existing.labels, config)))) {
          audit(method, path, "reject_volume_collision");
          writeError(res, 403, "volume_unavailable");
          return;
        }
        audit(method, path, "allow_volume_create");
        await forward(res, method, "/volumes/create", Buffer.from(JSON.stringify(verdict.body), "utf8"));
        return;
      }
      if (!target || !cleanTargetId(target)) {
        audit(method, path, "reject_volume_target");
        writeError(res, 403, "volume_target_invalid");
        return;
      }
      if (method === "GET") {
        const volume = await inspectVolume(config.socketPath, target, config.upstreamTimeoutMs);
        const grant = reserved(target);
        if (!volume || !(grant ? matchesVolume(grant, volume) : ownerMatches(volume.labels, config))) {
          audit(method, logPath, "hide_volume");
          writeError(res, 404, "volume_not_found");
          return;
        }
        audit(method, logPath, "allow_volume_inspect");
        await forward(res, method, `/volumes/${encodeURIComponent(target)}`);
        return;
      }
      if (method === "DELETE") {
        if (!validVolumeRemoveQuery(query)) {
          audit(method, logPath, "reject_volume_rm_query");
          writeError(res, 403, "volume_rm_query");
          return;
        }
        const volume = await inspectVolume(config.socketPath, target, config.upstreamTimeoutMs);
        if (reserved(target) || !volume || !ownerMatches(volume.labels, config)) {
          audit(method, logPath, "reject_volume_rm_owner");
          writeError(res, 404, "volume_not_found");
          return;
        }
        audit(method, logPath, "allow_volume_rm");
        await forward(res, method, `/volumes/${encodeURIComponent(target)}${query.size ? `?${query.toString()}` : ""}`);
        return;
      }
      audit(method, path, "reject_volume_method");
      writeError(res, 403, "volume_method");
      return;
    }

    // ── /containers/{id}/... ──
    const containerMatch = /^\/containers\/([^/]+)(\/(start|stop|restart|json|stats|exec))?$/.exec(path);
    if (containerMatch) {
      const targetRaw = containerMatch[1]!;
      const sub = containerMatch[3] ?? "";
      const target = cleanTargetId(targetRaw);
      if (!target) {
        audit(method, logPath, "reject_target");
        writeError(res, 403, "target_invalid");
        return;
      }

      // LiteLLM 唯一固定重启许可（不经一般 owner 标签开口子）：
      // 目标名精确等于服务端固定配置，且对象携带匹配 compose project 标签。
      if (method === "POST" && sub === "restart") {
        if (!config.litellmContainer || target !== config.litellmContainer) {
          audit(method, logPath, "reject_restart_target");
          writeError(res, 403, "restart_not_permitted");
          return;
        }
        if (!validRestartQuery(query)) {
          audit(method, logPath, "reject_restart_query");
          writeError(res, 403, "restart_query");
          return;
        }
        let info: InspectedObject | null = null;
        try {
          info = await inspectContainer(config.socketPath, target, config.upstreamTimeoutMs);
        } catch {
          writeError(res, 502, "upstream_error");
          return;
        }
        if (
          !info ||
          info.name !== config.litellmContainer ||
          info.labels["com.docker.compose.project"] !== config.litellmProject
        ) {
          audit(method, logPath, "reject_restart_project");
          writeError(res, 403, "restart_project_mismatch");
          return;
        }
        audit(method, logPath, "allow_litellm_restart");
        const qs = query.size ? `?${query.toString()}` : "";
        await forward(res, method, `/containers/${encodeURIComponent(info.id)}/restart${qs}`);
        return;
      }

      // exec create：owner + argv 校验，成功响应里登记 execId。
      if (method === "POST" && sub === "exec") {
        const resolved = await resolveContainer(target).catch(() => null);
        if (!resolved) {
          audit(method, logPath, "reject_exec_owner");
          writeError(res, 403, "exec_owner");
          return;
        }
        if (!resolved.info.running) {
          audit(method, logPath, "reject_exec_not_running");
          writeError(res, 409, "exec_not_running");
          return;
        }
        const bodyRaw = await readBody(req, config.bodyBytesMax);
        if (bodyRaw === null) {
          writeError(res, 413, "body_too_large");
          return;
        }
        let parsed: unknown;
        try {
          parsed = JSON.parse(bodyRaw.toString("utf8"));
        } catch {
          writeError(res, 400, "body_not_json");
          return;
        }
        const verdict = validateExecCreate(parsed);
        if (!verdict.ok) {
          audit(method, logPath, `reject_${verdict.code}`);
          writeError(res, 403, verdict.code ?? "exec_rejected");
          return;
        }
        let response;
        try {
          response = await backendRequest({
            socketPath: config.socketPath,
            method,
            path: `/containers/${encodeURIComponent(resolved.immutableId)}/exec`,
            body: bodyRaw,
            timeoutMs: config.upstreamTimeoutMs,
          });
        } catch {
          writeError(res, 502, "upstream_error");
          return;
        }
        if (response.status === 201) {
          try {
            const created = JSON.parse(response.body.toString("utf8")) as { Id?: string };
            if (created.Id && /^[0-9a-f]{64}$/.test(created.Id)) {
              if (execGrants.size >= EXEC_GRANT_MAX) {
                audit(method, logPath, "reject_exec_grants_full");
                writeError(res, 503, "exec_grants_full");
                return;
              }
              const cmd = (parsed as { Cmd?: string[] }).Cmd ?? [];
              execGrants.set(created.Id, {
                containerId: resolved.immutableId,
                kind: cmd[0] === "cat" ? "cat" : "token",
                createdAt: Date.now(),
                started: false,
              });
            }
          } catch {
            /* 响应登记失败则该 exec 不可用——宁可废掉一次合法 exec 也不放开未登记 start */
          }
        }
        audit(method, logPath, "allow_exec_create");
        res.writeHead(response.status, {
          "Content-Type": "application/json",
          "Content-Length": response.body.length,
        });
        res.end(response.body);
        return;
      }

      // 其余容器操作：owner 核验后按不可变 ID 转发。
      if (
        (method === "GET" && (sub === "json" || sub === "stats")) ||
        (method === "POST" && (sub === "start" || sub === "stop")) ||
        (method === "DELETE" && sub === "")
      ) {
        if (sub === "stats" && !validStatsQuery(query)) {
          audit(method, logPath, "reject_stats_query");
          writeError(res, 403, "stats_query");
          return;
        }
        if (sub === "stop" && !validStopQuery(query)) {
          audit(method, logPath, "reject_stop_query");
          writeError(res, 403, "stop_query");
          return;
        }
        if (method === "DELETE" && !validRemoveQuery(query)) {
          audit(method, logPath, "reject_rm_query");
          writeError(res, 403, "rm_query");
          return;
        }
        if ((method === "GET" || method === "POST") && ["json", "start"].includes(sub) && query.size > 0) {
          audit(method, logPath, "reject_query");
          writeError(res, 403, "query_not_allowed");
          return;
        }
        const resolved = await resolveContainer(target).catch(() => null);
        if (!resolved) {
          // 跨 owner 对象对外隐藏（不泄露存在性）；本 owner 缺失也是 404。
          audit(method, logPath, "hide_container");
          writeError(res, 404, "container_not_found");
          return;
        }
        const qs = query.size ? `?${query.toString()}` : "";
        const upstream = sub === ""
          ? `/containers/${encodeURIComponent(resolved.immutableId)}${qs}`
          : `/containers/${encodeURIComponent(resolved.immutableId)}/${sub}${qs}`;
        audit(method, logPath, `allow_${sub || "rm"}`);
        await forward(res, method, upstream);
        return;
      }

      audit(method, logPath, "reject_container_op");
      writeError(res, 403, "container_op_not_allowed");
      return;
    }

    // ── GET /exec/<id>/json：CLI 在 exec 结束后查退出码 ──
    // 只放行本代理登记的 execId（TTL 内）。未登记的隐藏（403 语义同
    // unregistered：不确认任意 execId 的存在性）。exec 配置本身无密
    // （命令是两种固定 argv 之一），放行面是只读元数据。
    const execJsonMatch = /^\/exec\/([^/]+)\/json$/.exec(path);
    if (execJsonMatch && method === "GET") {
      const execId = execJsonMatch[1]!;
      if (!/^[0-9a-f]{64}$/.test(execId) || !execGrants.has(execId)) {
        audit(method, logPath, "reject_execjson_unregistered");
        writeError(res, 403, "execjson_unregistered");
        return;
      }
      audit(method, logPath, "allow_execjson");
      await forward(res, method, `/exec/${execId}/json`);
      return;
    }

    // ── exec start（非 upgrade 形态）：登记过的 execId 才可启动 ──
    const execStartMatch = /^\/exec\/([^/]+)\/start$/.exec(path);
    if (execStartMatch && method === "POST") {
      const execId = execStartMatch[1]!;
      const startGrant = /^[0-9a-f]{64}$/.test(execId) ? execGrants.get(execId) : undefined;
      if (!startGrant || startGrant.started) {
        audit(method, logPath, "reject_execstart_unregistered");
        writeError(res, 403, "execstart_unregistered");
        return;
      }
      const bodyRaw = await readBody(req, 4_096);
      if (bodyRaw === null) {
        writeError(res, 413, "body_too_large");
        return;
      }
      let parsed: unknown;
      try {
        parsed = JSON.parse(bodyRaw.toString("utf8"));
      } catch {
        writeError(res, 400, "body_not_json");
        return;
      }
      const verdict = validateExecStart(parsed);
      if (!verdict.ok) {
        audit(method, logPath, `reject_${verdict.code}`);
        writeError(res, 403, verdict.code ?? "execstart_rejected");
        return;
      }
      startGrant.started = true;
      audit(method, logPath, "allow_execstart");
      await forward(res, method, `/exec/${execId}/start`, Buffer.from(JSON.stringify({ Detach: false, Tty: false }), "utf8"));
      return;
    }

    audit(method, logPath, "reject_endpoint");
    writeError(res, 403, "endpoint_not_allowed");
  }

  const server = createServer((req, res) => {
    // 传输层硬约束：只接受 content-length 成帧的 JSON 请求（CLI 形状）。
    const te = req.headers["transfer-encoding"];
    if (te && te.toLowerCase() !== "identity") {
      writeError(res, 400, "transfer_encoding");
      req.socket.destroy();
      return;
    }
    void handle(req, res).catch(() => {
      writeError(res, 500, "internal");
    });
  });

  // ── exec start 的 hijack 通道（upgrade 事件）──
  server.on("upgrade", (req: IncomingMessage, socket: Socket, head: Buffer) => {
    void (async () => {
      const fail = (code: string): void => {
        audit(req.method ?? "", "<upgrade>", `reject_${code}`);
        try {
          socket.write(`HTTP/1.1 403 Forbidden\r\nContent-Type: application/json\r\nConnection: close\r\n\r\n{"message":"yx-proxy: ${code}"}`);
        } catch { /* socket 可能已死 */ }
        socket.destroy();
      };

      const normalized = normalizePath(req.url ?? "");
      if (!normalized) return fail("path_malformed");
      const match = /^\/exec\/([^/]+)\/start$/.exec(normalized.path);
      if (!match || req.method !== "POST") return fail("upgrade_endpoint");
      const execId = match[1]!;
      const grant = /^[0-9a-f]{64}$/.test(execId) ? execGrants.get(execId) : undefined;
      if (!grant || grant.started) return fail("execstart_unregistered");

      // upgrade 请求的正文（{"Detach":false,"Tty":false}）由 CLI 随头发送：
      // head 里可能已有部分/全部，剩余从 socket 读。content-length 必须小。
      const contentLength = Number(req.headers["content-length"] ?? "0");
      if (!Number.isInteger(contentLength) || contentLength < 2 || contentLength > 512) {
        return fail("execstart_body_size");
      }
      try {
        const bodyChunks: Buffer[] = [head];
        let have = head.length;
        while (have < contentLength) {
          const chunk = await new Promise<Buffer | null>((resolve) => {
            const onData = (data: Buffer): void => {
              cleanup();
              resolve(data);
            };
            const onClose = (): void => {
              cleanup();
              resolve(null);
            };
            const cleanup = (): void => {
              socket.off("data", onData);
              socket.off("close", onClose);
            };
            socket.on("data", onData);
            socket.on("close", onClose);
          });
          if (chunk === null) return fail("execstart_body_eof");
          bodyChunks.push(chunk);
          have += chunk.length;
          if (have > contentLength + 65_536) return fail("execstart_body_size");
        }
        const combined = Buffer.concat(bodyChunks);
        const body = combined.slice(0, contentLength);
        // 注意：超出 contentLength 的字节是 exec stdin 的开端——保留喂给 daemon。
        const stdinPrefix = combined.slice(contentLength);
        let parsed: unknown;
        try {
          parsed = JSON.parse(body.toString("utf8"));
        } catch {
          return fail("execstart_body_json");
        }
        const verdict = validateExecStart(parsed);
        if (!verdict.ok) return fail(verdict.code ?? "execstart_rejected");

        // grant 在接触 daemon 前消费：无论升级成败，同一 execId 不能二次
        // start（防复用）。非 101 失败路径同样视为已消费。
        grant.started = true;
        audit("POST", "/exec/<id>/start", "allow_hijack", `kind=${grant.kind}`);

        let daemon: Socket;
        try {
          daemon = await openDaemonSocket(config.socketPath);
        } catch {
          return fail("upstream_connect");
        }
        const requestLines = [
          `POST /exec/${execId}/start HTTP/1.1`,
          `Host: docker`,
          `User-Agent: yx-docker-api-proxy`,
          `Content-Type: application/json`,
          `Content-Length: ${Buffer.byteLength(JSON.stringify({ Detach: false, Tty: false }))}`,
          `Connection: Upgrade`,
          `Upgrade: tcp`,
          ``,
          ``,
        ];
        daemon.write(requestLines.join("\r\n"));
        daemon.write(JSON.stringify({ Detach: false, Tty: false }));

        // ── 101 闸门（PR #40 二轮评审 P1-1）────────────────────────────
        // 攻击面：daemon 对失败升级返回普通 HTTP 错误（如容器已停止 → 404）
        // 且 keep-alive 不关闭。若此时已把客户端字节透传过去，正文体之后的
        // 走私字节会被 daemon 当作下一条管线化 HTTP 请求执行（可创建特权
        // 容器 = 宿主 root）。因此：
        //   1. 先读 daemon 响应状态行，确认 101 才进入裸透传；
        //   2. 确认前到达的客户端字节只缓冲（受 stdin 限额），绝不写向 daemon；
        //   3. 非 101：把 daemon 的响应回传客户端后双侧立即销毁，
        //      缓冲字节永远不到达 daemon。
        const hardTimer = setTimeout(() => {
          socket.destroy();
          daemon.destroy();
        }, HIJACK_MAX_MS);
        hardTimer.unref();
        let open = true;
        const closeBoth = (): void => {
          if (!open) return;
          open = false;
          clearTimeout(hardTimer);
          socket.destroy();
          daemon.destroy();
        };
        socket.on("close", closeBoth);
        daemon.on("close", closeBoth);
        socket.on("error", closeBoth);
        daemon.on("error", closeBoth);

        // 确认窗口内的客户端字节缓冲（stdinPrefix 是 body 之后已在内存的部分）。
        let stdinBytes = 0;
        let overflowed = false;
        const pendingStdin: Buffer[] = [];
        const bufferStdin = (data: Buffer): void => {
          stdinBytes += data.length;
          if (stdinBytes > config.execStdinBytesMax) {
            overflowed = true;
            return;
          }
          pendingStdin.push(data);
        };
        if (stdinPrefix.length > 0) bufferStdin(stdinPrefix);
        socket.on("data", bufferStdin);
        let clientEndedEarly = false;
        socket.on("end", () => {
          clientEndedEarly = true;
        });

        const readChunk = (): Promise<Buffer | null> =>
          new Promise((resolve) => {
            const onData = (data: Buffer): void => {
              cleanup();
              resolve(data);
            };
            const onClose = (): void => {
              cleanup();
              resolve(null);
            };
            const cleanup = (): void => {
              daemon.off("data", onData);
              daemon.off("close", onClose);
            };
            daemon.on("data", onData);
            daemon.on("close", onClose);
          });

        // 读 daemon 响应头（到 \r\n\r\n，上限 16KB）。
        let headBuf = Buffer.alloc(0);
        let headEnd = -1;
        while (headEnd < 0 && headBuf.length <= 16_384) {
          const chunk = await readChunk();
          if (chunk === null) {
            // daemon 未响应即关闭：缓冲的客户端字节未转发，直接关闭双侧。
            closeBoth();
            return;
          }
          headBuf = Buffer.concat([headBuf, chunk]);
          headEnd = headBuf.indexOf("\r\n\r\n");
        }
        if (headEnd < 0) {
          closeBoth();
          return;
        }
        socket.off("data", bufferStdin);
        const headBytes = headBuf.slice(0, headEnd + 4);
        const afterHead = headBuf.slice(headEnd + 4);
        const headText = headBuf.slice(0, headEnd).toString("latin1");
        const statusLine = headText.split("\r\n", 1)[0] ?? "";
        const upgraded = /^HTTP\/1\.[01] 101\b/.test(statusLine);

        if (overflowed) {
          audit("POST", "/exec/<id>/start", "reject_stdin_overflow");
          closeBoth();
          return;
        }

        if (!upgraded) {
          // 非 101：回传 daemon 响应（按 Content-Length 读完正文，上限 64KB；
          // 无 Content-Length 或读取中断就回传已收部分），随后双侧销毁。
          // 客户端缓冲字节此时销毁，永远不到达 daemon。
          audit("POST", "/exec/<id>/start", "reject_upstream_no101", statusLine.slice(0, 64));
          let respLen = -1;
          for (const line of headText.split("\r\n").slice(1)) {
            const m = /^content-length\s*:\s*(\d+)\s*$/i.exec(line);
            if (m) {
              respLen = Number(m[1]);
              break;
            }
          }
          const pieces: Buffer[] = [headBytes, afterHead];
          let relayed = afterHead.length;
          while (respLen > 0 && relayed < Math.min(respLen, 65_536)) {
            const chunk = await readChunk();
            if (chunk === null) break;
            pieces.push(chunk);
            relayed += chunk.length;
          }
          for (const piece of pieces) socket.write(piece);
          socket.end();
          daemon.destroy();
          return;
        }

        // 101 确认：回传 101 响应头（CLI 在等它），flush 缓冲 stdin，
        // 进入双向裸透传。daemon→client 无限制（输出），client→daemon
        // 字节计数（stdin 限额，含确认窗口内已计的部分）。
        socket.write(headBytes);
        if (afterHead.length > 0) socket.write(afterHead);
        for (const piece of pendingStdin) daemon.write(piece);
        pendingStdin.length = 0;
        if (clientEndedEarly) {
          daemon.end();
        }

        socket.on("data", (data) => {
          stdinBytes += data.length;
          if (stdinBytes > config.execStdinBytesMax) {
            audit("POST", "/exec/<id>/start", "reject_stdin_overflow");
            closeBoth();
            return;
          }
          if (!daemon.write(data)) daemon.once("drain", () => undefined);
        });
        // stdin EOF 半关闭传播（实证坑：缺这个 token 脚本永远阻塞在
        // readFileSync(0)）：CLI 侧 stdin 关闭时 socket 发 FIN（'end' 事件），
        // 必须把它转成写向 daemon 的 FIN（daemon.end()）——容器内 stdin
        // 才收得到 EOF。绝不能 destroy：daemon→client 方向的输出还没完。
        socket.on("end", () => {
          daemon.end();
        });
        daemon.on("data", (data) => {
          if (!socket.write(data)) socket.once("drain", () => undefined);
        });
        // daemon 侧输出完结（exec 退出）→ 优雅关闭 client 写侧，
        // 让缓冲的输出冲刷完（直接 destroy 会丢未冲刷字节）。
        daemon.on("end", () => {
          socket.end();
        });
      } catch {
        fail("internal");
      }
    })();
  });

  return server;
}
