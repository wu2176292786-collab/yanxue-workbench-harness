/**
 * Shared HTTP runtime for Spawner route modules.
 * Helpers keep the original response, cookie, and auth semantics.
 */

import { randomBytes, timingSafeEqual } from "node:crypto";
import type { IncomingMessage, ServerResponse } from "node:http";
import type { Pool } from "pg";
import type { SpawnerConfig } from "../config.ts";
import { AppError } from "../errors.ts";
import { createSafeLogger } from "../../../shared/log-redact.ts";
import { AuthService } from "../auth/service.ts";
import type { SessionUser } from "../auth/sessions.ts";
import type { InstanceManager } from "../instances/manager.ts";
import type { InstanceProxy } from "../proxy/instance-proxy.ts";
import type { AdminService } from "../admin/service.ts";
import type { PlatformService } from "../platform/service.ts";
import type { CreditsService, PricingUpdateInput } from "../credits/service.ts";
import type { CreditBudgetService } from "../credits/budget.ts";
import type { RadarService } from "../radar/service.ts";
import type { RadarProviderHolder } from "../radar/provider-store.ts";
import type { RadarRemote } from "../radar-remote.ts";
import { renderAdminCreditsPage } from "./admin-pages.ts";
import { parseCookies, sessionCookie } from "./cookies.ts";
import { ADMIN_CSP, applySecurityHeaders, HTML_CSP } from "./request.ts";
import { PortalTheme, type PortalThemeName } from "./pages.ts";
import type { AppDeps } from "./app.ts";

export type Handler = (req: IncomingMessage, res: ServerResponse) => Promise<void>;

export class HttpRuntime {
  readonly config: SpawnerConfig;
  readonly pool: Pool;
  readonly instances: InstanceManager | null;
  readonly proxy: InstanceProxy | null;
  readonly admin: AdminService | null;
  readonly platform: PlatformService | null;
  readonly credits: CreditsService | null;
  readonly budget: CreditBudgetService | null;
  readonly radar: RadarService | null;
  readonly radarProvider: RadarProviderHolder | null;
  readonly radarRemote: RadarRemote | null;
  readonly auth: AuthService;
  readonly logger: ReturnType<typeof createSafeLogger>;
  readonly routes = new Map<string, Handler>();
  readonly registerUrl: string | null;
  readonly probeHits = new Map<string, number[]>();

  constructor(deps: AppDeps) {
    this.config = deps.config;
    this.pool = deps.pool;
    this.instances = deps.instances ?? null;
    this.proxy = deps.proxy ?? null;
    this.admin = deps.admin ?? null;
    this.platform = deps.platform ?? null;
    this.credits = deps.credits ?? null;
    this.budget = deps.budget ?? null;
    this.radar = deps.radar ?? null;
    this.radarProvider = deps.radarProvider ?? null;
    this.radarRemote = deps.radarRemote ?? null;
    this.auth = deps.auth ?? new AuthService(deps.pool, deps.config);
    this.logger = createSafeLogger(deps.logger ?? ((line) => console.log(line)));
    this.registerUrl = deps.config.publicBaseUrl
      ? `${deps.config.publicBaseUrl.replace(/\/+$/, "")}/register`
      : null;
  }

  route(method: string, path: string, handler: Handler): void {
    this.routes.set(`${method} ${path}`, handler);
  }

  newNonce(): string {
    return randomBytes(16).toString("hex");
  }

  sendHtml(res: ServerResponse, status: number, html: string, extraHeaders: Record<string, string> = {}): void {
    const headers: Record<string, string> = {
      "content-type": "text/html; charset=utf-8",
      "content-security-policy": HTML_CSP,
      ...extraHeaders,
    };
    applySecurityHeaders(headers, this.config);
    res.writeHead(status, headers);
    res.end(html);
  }

  sendJson(res: ServerResponse, status: number, payload: unknown, extraHeaders: Record<string, string> = {}): void {
    const body = JSON.stringify(payload);
    const headers: Record<string, string> = {
      "content-type": "application/json; charset=utf-8",
      "content-length": String(Buffer.byteLength(body)),
      ...extraHeaders,
    };
    applySecurityHeaders(headers, this.config);
    res.writeHead(status, headers);
    res.end(body);
  }

  sendText(res: ServerResponse, status: number, text: string): void {
    const headers: Record<string, string> = {
      "content-type": "text/plain; charset=utf-8",
      "cache-control": "no-store",
      "content-length": String(Buffer.byteLength(text)),
    };
    applySecurityHeaders(headers, this.config);
    res.writeHead(status, headers);
    res.end(text);
  }

  decodePathPart(value: string): string {
    try {
      return decodeURIComponent(value);
    } catch {
      return value;
    }
  }

  redirect(res: ServerResponse, location: string, extraHeaders: Record<string, string> = {}): void {
    const headers: Record<string, string> = { location, ...extraHeaders };
    applySecurityHeaders(headers, this.config);
    res.writeHead(303, headers);
    res.end();
  }

  requestTheme(req: IncomingMessage, url?: URL): PortalThemeName {
    return PortalTheme.fromRequest(req, url ?? new URL(req.url ?? "/", "http://local"));
  }

  themeRedirect(
    req: IncomingMessage,
    res: ServerResponse,
    location: string,
    extraHeaders: Record<string, string> = {},
    theme: PortalThemeName = this.requestTheme(req),
  ): void {
    this.redirect(res, PortalTheme.href(location, theme), extraHeaders);
  }

  withCookie(user: SessionUser | null, token: string | null, maxAge: number): Record<string, string> {
    if (!user || !token) return {};
    return { "set-cookie": sessionCookie(this.config, token, maxAge) };
  }

  sessionToken(req: IncomingMessage): string | null {
    const cookies = parseCookies(req.headers.cookie);
    return cookies[this.config.cookieName] ?? null;
  }

  retryAfterHeader(error: AppError): Record<string, string> {
    const seconds = error.details["retryAfterSeconds"];
    if (typeof seconds === "number" && Number.isFinite(seconds)) {
      return { "retry-after": String(Math.max(1, Math.ceil(seconds))) };
    }
    return {};
  }

  requireAdmin(): AdminService {
    if (!this.admin) {
      throw new AppError("service_unavailable", { message: "管理台尚未启用，请检查部署配置。" });
    }
    return this.admin;
  }

  requirePlatform(): PlatformService {
    if (!this.platform) {
      throw new AppError("service_unavailable", { message: "当前部署没有接入模型网关，暂不能管理模型。" });
    }
    return this.platform;
  }

  sendAdminHtml(res: ServerResponse, status: number, html: string, extra: Record<string, string> = {}): void {
    this.sendHtml(res, status, html, {
      "cache-control": "no-store",
      "content-security-policy": ADMIN_CSP,
      ...extra,
    });
  }

  allowProbe(userId: string, now = Date.now()): boolean {
    const recent = (this.probeHits.get(userId) ?? []).filter((t) => now - t < 60_000);
    if (recent.length >= 20) {
      this.probeHits.set(userId, recent);
      return false;
    }
    recent.push(now);
    this.probeHits.set(userId, recent);
    return true;
  }

  async adminUser(req: IncomingMessage): Promise<SessionUser> {
    const user = await this.requireUser(req);
    if (user.role !== "admin") throw new AppError("forbidden");
    return user;
  }

  async requireUser(req: IncomingMessage): Promise<SessionUser> {
    const user = await this.auth.currentUser(this.sessionToken(req));
    if (!user) throw new AppError("unauthenticated");
    return user;
  }

  requireCredits(): CreditsService {
    if (!this.credits) {
      throw new AppError("service_unavailable", { message: "积分功能尚未启用，请检查部署配置。" });
    }
    return this.credits;
  }

  requireBudget(): CreditBudgetService {
    if (!this.budget) throw new AppError("service_unavailable", { message: "预算控制尚未启用。" });
    return this.budget;
  }

  checkBudgetToken(req: IncomingMessage): void {
    const expected = process.env.YX_BUDGET_TOKEN;
    const raw = req.headers["x-yx-budget-token"];
    if (!expected || typeof raw !== "string") throw new AppError("forbidden");
    const a = Buffer.from(raw, "utf8");
    const b = Buffer.from(expected, "utf8");
    if (a.length !== b.length || !timingSafeEqual(a, b)) throw new AppError("forbidden");
  }

  parsePricingForm(form: URLSearchParams): PricingUpdateInput {
    const textModels: PricingUpdateInput["textModels"] = [];
    const imageModels: PricingUpdateInput["imageModels"] = [];
    for (const key of form.keys()) {
      const textMatch = /^text_model_(\d+)$/.exec(key);
      if (textMatch) {
        const suffix = textMatch[1]!;
        const model = form.get(`text_model_${suffix}`)?.trim() ?? "";
        if (!model) continue;
        textModels.push({
          model,
          costInputCnyPerMtok: Number(form.get(`text_cost_input_${suffix}`) ?? 0),
          costOutputCnyPerMtok: Number(form.get(`text_cost_output_${suffix}`) ?? 0),
        });
        continue;
      }
      const imageMatch = /^image_model_(\d+)$/.exec(key);
      if (imageMatch) {
        const suffix = imageMatch[1]!;
        const model = form.get(`image_model_${suffix}`)?.trim() ?? "";
        if (!model) continue;
        imageModels.push({
          model,
          costImageCny: Number(form.get(`image_cost_${suffix}`) ?? 0),
          imageCredits: Number(form.get(`image_credits_${suffix}`) ?? 0),
        });
      }
    }
    return {
      confirmDualWrite: form.get("confirmDualWrite") === "on",
      syncLitellm: form.get("syncLitellm") === "on",
      settings: {
        cnyPerCredit: Number(form.get("cnyPerCredit") ?? 0),
        textMarkup: Number(form.get("textMarkup") ?? 0),
        dailyFreeCredits: Number(form.get("dailyFreeCredits") ?? 0),
      },
      textModels,
      imageModels,
    };
  }

  async renderCreditsAdmin(res: ServerResponse, flash: { kind: "ok" | "err"; text: string } | null, created?: import("../credits/service.ts").CreatedRedemptionBatch | null): Promise<void> {
    const service = this.requireCredits();
    const [overview, pricing] = await Promise.all([service.adminOverview(200), service.pricingRows()]);
    this.sendAdminHtml(res, 200, renderAdminCreditsPage({
      settings: overview.settings,
      totals: overview.totals,
      wallets: overview.wallets,
      recentLedger: overview.recentLedger,
      redemptions: overview.redemptions,
      mismatches: overview.mismatches,
      pricing,
      created: created ?? null,
      canRestartGateway: Boolean(service.config.litellmContainer),
      flash,
    }));
  }

  requireInstances(): InstanceManager {
    if (!this.instances) {
      throw new AppError("service_unavailable", { message: "实例服务尚未启用，请检查部署配置。" });
    }
    return this.instances;
  }

  static parseMoneyField(raw: string | null | undefined): number | undefined {
    const value = (raw ?? "").trim();
    if (!value) return undefined;
    const parsed = Number(value);
    if (!Number.isFinite(parsed) || parsed < 0) {
      throw new AppError("invalid_request", { message: "单价必须是非负数字。" });
    }
    return parsed;
  }

  static parseIntField(raw: string | null | undefined): number | undefined {
    const value = (raw ?? "").trim();
    if (!value) return undefined;
    const parsed = Number(value);
    if (!Number.isInteger(parsed) || parsed <= 0) {
      throw new AppError("invalid_request", { message: "上下文窗口/最大输出必须是正整数。" });
    }
    return parsed;
  }

  static publicUser(user: SessionUser): {
    id: string;
    tenantId: string;
    username: string;
    displayName: string | null;
    role: "user" | "admin";
  } {
    return {
      id: user.userId,
      tenantId: user.tenantId,
      username: user.username,
      displayName: user.displayName,
      role: user.role,
    };
  }
}

export function bindRuntime(rt: HttpRuntime) {
  return {
    config: rt.config,
    pool: rt.pool,
    instances: rt.instances,
    proxy: rt.proxy,
    admin: rt.admin,
    platform: rt.platform,
    credits: rt.credits,
    budget: rt.budget,
    radar: rt.radar,
    radarProvider: rt.radarProvider,
    radarRemote: rt.radarRemote,
    auth: rt.auth,
    logger: rt.logger,
    registerUrl: rt.registerUrl,
    route: rt.route.bind(rt),
    newNonce: rt.newNonce.bind(rt),
    sendHtml: rt.sendHtml.bind(rt),
    sendJson: rt.sendJson.bind(rt),
    sendText: rt.sendText.bind(rt),
    decodePathPart: rt.decodePathPart.bind(rt),
    redirect: rt.redirect.bind(rt),
    requestTheme: rt.requestTheme.bind(rt),
    themeRedirect: rt.themeRedirect.bind(rt),
    withCookie: rt.withCookie.bind(rt),
    sessionToken: rt.sessionToken.bind(rt),
    retryAfterHeader: rt.retryAfterHeader.bind(rt),
    requireAdmin: rt.requireAdmin.bind(rt),
    requirePlatform: rt.requirePlatform.bind(rt),
    sendAdminHtml: rt.sendAdminHtml.bind(rt),
    allowProbe: rt.allowProbe.bind(rt),
    adminUser: rt.adminUser.bind(rt),
    requireUser: rt.requireUser.bind(rt),
    requireCredits: rt.requireCredits.bind(rt),
    requireBudget: rt.requireBudget.bind(rt),
    checkBudgetToken: rt.checkBudgetToken.bind(rt),
    parsePricingForm: rt.parsePricingForm.bind(rt),
    renderCreditsAdmin: rt.renderCreditsAdmin.bind(rt),
    requireInstances: rt.requireInstances.bind(rt),
    parseMoneyField: HttpRuntime.parseMoneyField,
    parseIntField: HttpRuntime.parseIntField,
    publicUser: HttpRuntime.publicUser,
  };
}
