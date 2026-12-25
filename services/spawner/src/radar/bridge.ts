/**
 * 实例子域的商机雷达桥 `/__yx/radar/*`（与积分桥同一做法）。
 *
 * 浏览器在工作台同源调用；Spawner 在解析实例之前用平台会话应答，请求不进容器。
 * 实例零配置、不持有控制面凭据。写操作要求 JSON 体 + 同源 Origin。
 */

import type { IncomingMessage, ServerResponse } from "node:http";
import type { SessionUser } from "../auth/sessions.ts";
import { AppError, isAppError } from "../errors.ts";
import { parseListQuery, type RadarService } from "./service.ts";

export const RADAR_BRIDGE_PREFIX = "/__yx/radar/";

function writeJson(res: ServerResponse, status: number, payload: unknown): void {
  const body = Buffer.from(JSON.stringify(payload), "utf8");
  res.writeHead(status, {
    "content-type": "application/json; charset=utf-8",
    "content-length": String(body.length),
    "cache-control": "no-store",
    "x-content-type-options": "nosniff",
    "referrer-policy": "same-origin",
  });
  res.end(body);
}

async function readJson(req: IncomingMessage, limit = 32 * 1024): Promise<Record<string, unknown>> {
  if (!String(req.headers["content-type"] ?? "").toLowerCase().startsWith("application/json")) {
    throw new AppError("unsupported_media_type");
  }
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

const ID = "([A-Za-z0-9_:.-]{1,160})";

export interface RadarBridgeContext {
  user: SessionUser;
  ip: string;
  /** 写操作需要的同源证明：Origin 存在且等于当前 authority。 */
  originVerified: boolean;
}

export async function serveRadarBridge(
  service: RadarService | null,
  ctx: RadarBridgeContext,
  req: IncomingMessage,
  res: ServerResponse,
  logger: (line: string) => void,
): Promise<void> {
  const url = new URL(req.url ?? "/", "http://local");
  // 公告编号里有冒号，浏览器会编码成 %3A；先解码再匹配路由，否则 采用 / 完整内容 这类
  // 带编号的路由匹配不上，落到最后的 404（界面上显示成「服务暂不可用」）。
  let path: string;
  try {
    path = decodeURIComponent(url.pathname.slice(RADAR_BRIDGE_PREFIX.length));
  } catch {
    return writeJson(res, 404, { error: "not_found", message: "没有这个操作。" });
  }
  const method = req.method ?? "GET";
  if (!service) return writeJson(res, 503, { error: "radar_unavailable", message: "商机雷达服务暂不可用。" });
  try {
    if (method === "GET") {
      if (path === "overview") return writeJson(res, 200, await service.overview(ctx.user));
      if (path === "templates") return writeJson(res, 200, service.templates());
      if (path === "opportunities") return writeJson(res, 200, await service.listOpportunities(ctx.user, parseListQuery(url.searchParams)));
      if (path === "rules") return writeJson(res, 200, await service.listRules(ctx.user));
      if (path === "runs") return writeJson(res, 200, await service.listRuns(ctx.user, url.searchParams.get("ruleId"), Number(url.searchParams.get("limit") ?? 20)));
      if (path === "notifications") return writeJson(res, 200, await service.listNotifications(ctx.user, Number(url.searchParams.get("limit") ?? 20)));
      const detailGet = new RegExp(`^notices/${ID}/detail$`).exec(path);
      if (detailGet) return writeJson(res, 200, await service.getNoticeDetail(ctx.user, detailGet[1]!));
      const notice = /^notices\/([^/]+)$/.exec(path);
      if (notice) {
        let id = "";
        try { id = decodeURIComponent(notice[1]!); } catch { /* 非法编码按 404 */ }
        if (!new RegExp(`^${ID}$`).test(id)) return writeJson(res, 404, { error: "not_found", message: "这条商机不存在。" });
        return writeJson(res, 200, await service.getNotice(ctx.user, id));
      }
      return writeJson(res, 404, { error: "not_found", message: "没有这个操作。" });
    }
    if (method !== "POST") return writeJson(res, 405, { error: "method_not_allowed" });
    if (!ctx.originVerified) return writeJson(res, 403, { error: "forbidden", message: "请求来源不被允许。" });
    const body = await readJson(req);
    if (path === "skill/search") return writeJson(res, 200, await service.publicScan.search(ctx.user.userId, body));
    if (path === "skill/verify") return writeJson(res, 200, await service.publicScan.verify(ctx.user.userId, body));
    if (path === "rules") return writeJson(res, 200, { rule: await service.createRule(ctx.user, body, ctx.ip) });
    if (path === "followup") return writeJson(res, 200, await service.setFollowup(ctx.user, body));
    if (path === "notifications/read") return writeJson(res, 200, await service.markRead(ctx.user, body));
    const contacts = new RegExp(`^notices/${ID}/contacts$`).exec(path);
    if (contacts) return writeJson(res, 200, await service.contactCheck(ctx.user, contacts[1]!, body));
    if (path === "notices/enrich-backfill") return writeJson(res, 200, await service.backfillEnrichment(ctx.user));
    const enrich = new RegExp(`^notices/${ID}/enrich-contacts$`).exec(path);
    if (enrich) return writeJson(res, 200, await service.enrichNoticeContacts(ctx.user, enrich[1]!));
    const restore = new RegExp(`^notices/${ID}/restore$`).exec(path);
    if (restore) return writeJson(res, 200, await service.restoreOpportunity(ctx.user, restore[1]!, ctx.ip));
    const dismiss = new RegExp(`^notices/${ID}/dismiss$`).exec(path);
    if (dismiss) return writeJson(res, 200, await service.dismissOpportunity(ctx.user, dismiss[1]!, ctx.ip));
    const adopt = new RegExp(`^notices/${ID}/adopt$`).exec(path);
    if (adopt) return writeJson(res, 200, await service.adoptNotice(ctx.user, adopt[1]!, body.expectedVersion));
    const rule = new RegExp(`^rules/${ID}(?:/(pause|resume|run|delete))?$`).exec(path);
    if (rule) {
      const ruleId = rule[1]!;
      if (!rule[2]) return writeJson(res, 200, { rule: await service.updateRule(ctx.user, ruleId, body, ctx.ip) });
      if (rule[2] === "pause") return writeJson(res, 200, { rule: await service.setEnabled(ctx.user, ruleId, false, ctx.ip) });
      if (rule[2] === "resume") return writeJson(res, 200, { rule: await service.setEnabled(ctx.user, ruleId, true, ctx.ip) });
      if (rule[2] === "delete") return writeJson(res, 200, await service.deleteRule(ctx.user, ruleId, ctx.ip));
      const { runId } = await service.runOnce(ctx.user, ruleId, ctx.ip);
      return writeJson(res, 202, { runId, status: "running" });
    }
    return writeJson(res, 404, { error: "not_found", message: "没有这个操作。" });
  } catch (error) {
    if (isAppError(error) && error.code !== "internal_error") {
      return writeJson(res, error.status, { error: error.code, message: error.message });
    }
    logger(`商机雷达桥失败 path=${path} kind=${error instanceof Error ? error.name : "unknown"} ${error instanceof Error ? error.message.slice(0, 200) : ""}`);
    return writeJson(res, 503, { error: "radar_unavailable", message: "商机雷达暂时不可用，请稍后重试。" });
  }
}
