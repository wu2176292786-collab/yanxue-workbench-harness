/**
 * Radar HTTP surface. Spawner authenticates the browser, then forwards
 * here with the internal token and identity headers. Radar never reads
 * session cookies.
 */

import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { timingSafeEqual } from "node:crypto";
import type { Pool } from "pg";
import { pingDatabase } from "./db.ts";
import { RADAR_BRIDGE_PREFIX, serveRadarBridge } from "./bridge.ts";
import type { SessionUser } from "./identity.ts";
import type { RadarService } from "./service.ts";
import type { RadarProviderHolder } from "./provider-store.ts";
import { writeAudit } from "./audit.ts";
import { AppError, isAppError } from "./errors.ts";

export interface RadarHttpDeps {
  pool: Pool;
  radar: RadarService;
  provider: RadarProviderHolder;
  internalToken: string;
  logger?: (line: string) => void;
}

export class RadarHttp {
  static create(deps: RadarHttpDeps): { server: Server; close(): Promise<void> } {
    const logger = deps.logger ?? ((line) => console.log(line));
    const server = createServer((req, res) => {
      void RadarHttp.handle(deps, req, res, logger);
    });
    return {
      server,
      close: () => new Promise((resolve) => server.close(() => resolve())),
    };
  }

  static authorized(req: IncomingMessage, expected: string): boolean {
    const header = req.headers.authorization ?? "";
    const supplied = header.startsWith("Bearer ") ? header.slice(7) : "";
    const a = Buffer.from(supplied);
    const b = Buffer.from(expected);
    return a.length === b.length && timingSafeEqual(a, b);
  }

  static identity(req: IncomingMessage): SessionUser | null {
    const userId = String(req.headers["x-yx-user-id"] ?? "");
    const tenantId = String(req.headers["x-yx-tenant-id"] ?? "");
    const username = String(req.headers["x-yx-username"] ?? "");
    const role = req.headers["x-yx-role"] === "admin" ? "admin" : "user";
    if (!userId || !tenantId || !username) return null;
    const display = req.headers["x-yx-display-name"];
    return {
      userId,
      tenantId,
      username,
      displayName: typeof display === "string" && display ? display : null,
      role,
    };
  }

  static async handle(
    deps: RadarHttpDeps,
    req: IncomingMessage,
    res: ServerResponse,
    logger: (line: string) => void,
  ): Promise<void> {
    const url = new URL(req.url ?? "/", "http://local");
    const path = url.pathname;
    try {
      if (path === "/healthz" && (req.method ?? "GET") === "GET") {
        const up = await pingDatabase(deps.pool);
        RadarHttp.json(res, up ? 200 : 503, { status: up ? "ok" : "degraded", database: up ? "up" : "down" });
        return;
      }
      if (!RadarHttp.authorized(req, deps.internalToken)) {
        RadarHttp.json(res, 401, { error: "unauthenticated", message: "内部调用未授权。" });
        return;
      }
      if (path.startsWith(RADAR_BRIDGE_PREFIX)) {
        const user = RadarHttp.identity(req);
        if (!user) {
          RadarHttp.json(res, 401, { error: "unauthenticated", message: "缺少调用身份。" });
          return;
        }
        await serveRadarBridge(deps.radar, {
          user,
          ip: String(req.headers["x-yx-client-ip"] ?? ""),
          originVerified: req.headers["x-yx-origin-verified"] === "1",
        }, req, res, logger);
        return;
      }
      if (path === "/internal/admin/summary" && (req.method ?? "GET") === "GET") {
        const user = RadarHttp.identity(req);
        if (!user || user.role !== "admin") {
          RadarHttp.json(res, 403, { error: "forbidden" });
          return;
        }
        const view = await deps.radar.adminSummary().catch(() => null);
        RadarHttp.json(res, 200, { view, provider: deps.provider.status() });
        return;
      }
      const providerAction = /^\/internal\/admin\/provider(?:\/(test|enable|disable))?$/.exec(path);
      if (providerAction && req.method === "POST") {
        const user = RadarHttp.identity(req);
        if (!user || user.role !== "admin") {
          RadarHttp.json(res, 403, { error: "forbidden" });
          return;
        }
        const action = providerAction[1] ?? "save";
        const ip = String(req.headers["x-yx-client-ip"] ?? "");
        if (action === "save") {
          const body = await RadarHttp.readJson(req);
          deps.provider.saveKey(String(body.apiKey ?? ""), user.userId);
          await writeAudit(deps.pool, {
            actorUserId: user.userId,
            actorIp: ip,
            action: "radar.provider_key_saved",
            targetType: "radar_provider",
            targetId: "jianyu",
          });
          RadarHttp.json(res, 200, { ok: true });
          return;
        }
        if (action === "test") {
          const outcome = await deps.provider.test();
          RadarHttp.json(res, 200, outcome);
          return;
        }
        deps.provider.setEnabled(action === "enable", user.userId);
        await writeAudit(deps.pool, {
          actorUserId: user.userId,
          actorIp: ip,
          action: action === "enable" ? "radar.provider_enabled" : "radar.provider_disabled",
          targetType: "radar_provider",
          targetId: "jianyu",
        });
        RadarHttp.json(res, 200, { ok: true });
        return;
      }
      RadarHttp.json(res, 404, { error: "not_found", message: "没有这个操作。" });
    } catch (error) {
      if (isAppError(error) && error.code !== "internal_error") {
        RadarHttp.json(res, error.status, { error: error.code, message: error.message });
        return;
      }
      logger(`radar http 失败 path=${path} kind=${error instanceof Error ? error.name : "unknown"}`);
      RadarHttp.json(res, 503, { error: "radar_unavailable", message: "商机雷达暂时不可用，请稍后重试。" });
    }
  }

  static json(res: ServerResponse, status: number, payload: unknown): void {
    const body = Buffer.from(JSON.stringify(payload), "utf8");
    res.writeHead(status, {
      "content-type": "application/json; charset=utf-8",
      "content-length": String(body.length),
      "cache-control": "no-store",
    });
    res.end(body);
  }

  static async readJson(req: IncomingMessage, limit = 32 * 1024): Promise<Record<string, unknown>> {
    const chunks: Buffer[] = [];
    let size = 0;
    for await (const chunk of req) {
      size += (chunk as Buffer).length;
      if (size > limit) throw new AppError("payload_too_large");
      chunks.push(chunk as Buffer);
    }
    try {
      const parsed = JSON.parse(Buffer.concat(chunks).toString("utf8") || "{}");
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) return parsed as Record<string, unknown>;
    } catch {
      // fallthrough
    }
    throw new AppError("invalid_request", { message: "请求内容不是合法 JSON。" });
  }
}
