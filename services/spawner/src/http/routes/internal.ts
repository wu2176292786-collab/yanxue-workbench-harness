/**
 * Internal distribution routes used by tenant instances.
 */
import { createReadStream, statSync } from "node:fs";
import { timingSafeEqual } from "node:crypto";
import type { IncomingMessage, ServerResponse } from "node:http";
import { AppError, errorBody } from "../../errors.ts";
import { productionDistribution } from "../../platform/production.ts";
import { readBilling } from "../../platform/desk-billing.ts";
import * as desk from "../../platform/desk-pilot.ts";
import { applySecurityHeaders, readJson } from "../request.ts";
import { bindRuntime, type HttpRuntime } from "../runtime.ts";

export class InternalRoutes {
  static authorized(rt: HttpRuntime, req: IncomingMessage, expected = rt.config.platform.token): boolean {
    if (!expected) return false;
    const header = req.headers.authorization ?? "";
    const supplied = header.startsWith("Bearer ") ? header.slice(7) : "";
    const a = Buffer.from(supplied);
    const b = Buffer.from(expected);
    return a.length === b.length && timingSafeEqual(a, b);
  }

  static async handle(rt: HttpRuntime, req: IncomingMessage, res: ServerResponse, path: string): Promise<boolean> {
    const {
      config, pool, platform, sendJson, requireCredits,
    } = bindRuntime(rt);
    if (!path.startsWith("/internal/")) return false;
    if (path.startsWith("/internal/credits/")) return false;
    const configured = config.instances.deskPilot;
    if (path === "/internal/desk-paid") {
      res.setHeader("cache-control", "no-store");
      if (!configured?.paid || req.method !== "POST" || !InternalRoutes.authorized(rt, req, configured.paid.billing)) {
        sendJson(res, 404, {});
        return true;
      }
      try {
        const body = await readJson(req, 2048);
        sendJson(res, 200, await readBilling(config, pool, configured, body));
      } catch {
        sendJson(res, 503, {});
      }
      return true;
    }
    const pilot = configured && desk.scopedToken(req.headers.authorization, configured) ? configured : null;
    const profile = config.instances.production;
    const production = profile && InternalRoutes.authorized(rt, req, profile.catalogToken) ? profile : null;
    const reader = config.instances.platformConfigToken !== config.platform.token &&
      InternalRoutes.authorized(rt, req, config.instances.platformConfigToken);
    const allowed = production || reader ? req.method === "GET" : pilot
      ? req.method === "GET" && await desk.bound(pool, pilot)
      : InternalRoutes.authorized(rt, req);
    if (!allowed) {
      sendJson(res, 404, errorBody(new AppError("not_found")));
      return true;
    }
    if (!platform) {
      sendJson(res, 503, errorBody(new AppError("service_unavailable")));
      return true;
    }
    const method = req.method ?? "GET";
    if (path === "/internal/instance-pricing" && method === "GET") {
      const { imageModels } = await requireCredits().userPricing();
      sendJson(res, 200, { imageModels }, { "cache-control": "no-store" });
      return true;
    }
    const pluginMatch = /^\/internal\/plugins\/(pp_[0-9a-f]{16})\.tgz$/.exec(path);
    if (production) {
      if (path !== "/internal/instance-config" && !pluginMatch) throw new AppError("not_found");
      const published = platform.readCatalog();
      if (!published) throw new AppError("service_unavailable");
      const result = await productionDistribution(production, published, platform, config.platform.internalBaseUrl, pluginMatch?.[1]);
      if (!pluginMatch) {
        sendJson(res, 200, result.catalog, { "cache-control": "private, no-store" });
      } else {
        if (!result.bytes) throw new AppError("not_found");
        const headers = { "content-type": "application/gzip", "cache-control": "private, no-store", "content-length": String(result.bytes.length) };
        applySecurityHeaders(headers, config);
        res.writeHead(200, headers);
        res.end(result.bytes);
      }
      return true;
    }
    const pilotDownload = pilot && (pluginMatch || path === desk.downloadPath(pilot));
    if (method === "GET" && (path === "/internal/instance-config" || pilotDownload || (reader && pluginMatch))) {
      const catalog = platform.readCatalog() ?? (await platform.materialize());
      const choice = pilot ? desk.candidate(config, pilot, catalog) : null;
      if (pilot && config.instances.platformConfigToken !== config.platform.token && !choice) {
        throw new AppError(pilotDownload ? "not_found" : "service_unavailable");
      }
      const visible = choice?.catalog ?? catalog;
      if (path === "/internal/instance-config") {
        sendJson(res, 200, visible, { "cache-control": "private, no-store" });
        return true;
      }
      if (choice && path === choice.path) {
        const headers = { "content-type": "application/gzip", "cache-control": "private, no-store", "content-length": String(choice.bytes.length) };
        applySecurityHeaders(headers, config);
        res.writeHead(200, headers);
        res.end(choice.bytes);
        return true;
      }
      if (!pluginMatch || !visible.plugins.some(plugin => plugin.url === config.platform.internalBaseUrl + path)) {
        sendJson(res, 404, errorBody(new AppError("not_found")));
        return true;
      }
    }
    if (pluginMatch && method === "GET") {
      const row = await platform.findPlugin(pluginMatch[1]!);
      const file = row ? platform.pluginTarballPath(row.tarball_file) : null;
      if (!row || !file) {
        sendJson(res, 404, errorBody(new AppError("not_found")));
        return true;
      }
      const stat = statSync(file);
      const headers: Record<string, string> = {
        "content-type": "application/gzip",
        "content-length": String(stat.size),
        "content-disposition": `attachment; filename="${row.package_name}-${row.version}.tgz"`,
        "cache-control": "no-store",
      };
      applySecurityHeaders(headers, config);
      res.writeHead(200, headers);
      createReadStream(file).pipe(res);
      return true;
    }
    sendJson(res, 404, errorBody(new AppError("not_found")));
    return true;
  }
}
