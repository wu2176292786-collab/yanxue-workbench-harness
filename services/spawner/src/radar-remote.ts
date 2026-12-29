/**
 * Spawner-side client for the standalone radar service.
 * Browser URLs stay on Spawner; this module forwards authenticated calls.
 */

import type { IncomingMessage, ServerResponse } from "node:http";
import type { SessionUser } from "./auth/sessions.ts";
import type { RadarService } from "./radar/service.ts";
import type { ProviderStatus } from "./radar/provider-store.ts";

export interface RadarRemoteOptions {
  baseUrl: string;
  token: string;
}

export class RadarRemote {
  readonly baseUrl: string;
  readonly token: string;

  constructor(options: RadarRemoteOptions) {
    this.baseUrl = options.baseUrl.replace(/\/+$/, "");
    this.token = options.token;
  }

  static fromEnv(env: NodeJS.ProcessEnv = process.env): RadarRemote | null {
    const baseUrl = env.YX_RADAR_SERVICE_URL?.trim() ?? "";
    const token = env.YX_RADAR_INTERNAL_TOKEN?.trim() ?? "";
    if (!baseUrl) return null;
    return new RadarRemote({ baseUrl, token });
  }

  headers(user: SessionUser, extra: Record<string, string> = {}): Record<string, string> {
    return {
      authorization: `Bearer ${this.token}`,
      "x-yx-user-id": user.userId,
      "x-yx-tenant-id": user.tenantId,
      "x-yx-username": user.username,
      "x-yx-role": user.role,
      ...(user.displayName ? { "x-yx-display-name": user.displayName } : {}),
      ...extra,
    };
  }

  async forwardBridge(
    user: SessionUser,
    req: IncomingMessage,
    res: ServerResponse,
    opts: { ip: string; originVerified: boolean },
  ): Promise<void> {
    const url = new URL(req.url ?? "/", "http://local");
    const target = `${this.baseUrl}${url.pathname}${url.search}`;
    const chunks: Buffer[] = [];
    for await (const chunk of req) chunks.push(chunk as Buffer);
    const body = Buffer.concat(chunks);
    const headers = this.headers(user, {
      "x-yx-client-ip": opts.ip,
      "x-yx-origin-verified": opts.originVerified ? "1" : "0",
    });
    const contentType = req.headers["content-type"];
    if (typeof contentType === "string") headers["content-type"] = contentType;
    const upstream = await fetch(target, {
      method: req.method ?? "GET",
      headers,
      body: body.length ? body : undefined,
    });
    const payload = Buffer.from(await upstream.arrayBuffer());
    res.writeHead(upstream.status, {
      "content-type": upstream.headers.get("content-type") ?? "application/json; charset=utf-8",
      "content-length": String(payload.length),
      "cache-control": "no-store",
      "x-content-type-options": "nosniff",
      "referrer-policy": "same-origin",
    });
    res.end(payload);
  }

  async adminSummary(user: SessionUser): Promise<{ view: Awaited<ReturnType<RadarService["adminSummary"]>> | null; provider: ProviderStatus | null }> {
    const upstream = await fetch(`${this.baseUrl}/internal/admin/summary`, {
      headers: this.headers(user),
    });
    if (!upstream.ok) return { view: null, provider: null };
    return await upstream.json() as { view: Awaited<ReturnType<RadarService["adminSummary"]>> | null; provider: ProviderStatus | null };
  }

  async providerAction(
    user: SessionUser,
    action: "save" | "test" | "enable" | "disable",
    ip: string,
    apiKey?: string,
  ): Promise<{ ok: boolean; message?: string }> {
    const path = action === "save" ? "/internal/admin/provider" : `/internal/admin/provider/${action}`;
    const upstream = await fetch(`${this.baseUrl}${path}`, {
      method: "POST",
      headers: this.headers(user, {
        "content-type": "application/json",
        "x-yx-client-ip": ip,
      }),
      body: JSON.stringify(action === "save" ? { apiKey: apiKey ?? "" } : {}),
    });
    const payload = await upstream.json().catch(() => ({})) as { ok?: boolean; message?: string };
    if (action === "test") return { ok: Boolean(payload.ok), message: payload.message };
    if (!upstream.ok) throw new Error(payload.message ?? "操作失败");
    return { ok: true };
  }
}
