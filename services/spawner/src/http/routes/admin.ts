/**
 * Admin console and account-deletion routes.
 */
import { randomUUID } from "node:crypto";
import type { IncomingMessage, ServerResponse } from "node:http";
import { readFileSync } from "node:fs";
import { AppError, errorBody, isAppError } from "../../errors.ts";
import { learningForm, learningPage } from "../learning-page.ts";
import { writeAudit } from "../../audit.ts";
import * as desk from "../../platform/desk-pilot.ts";
import {
  adminFlash,
  renderAccountDeletedPage,
  renderAdminForbidden,
  renderAdminInstancesPage,
  renderAdminInvitesPage,
  renderAdminModelEditPage,
  renderAdminModelsPage,
  renderAdminRoutesPage,
  renderAdminPage,
  renderAdminBuiltinPluginPage,
  renderAdminPluginsPage,
  renderAdminUploadedPluginPage,
  renderAdminUsagePage,
  renderDeleteConfirmPage,
  renderAdminRadarPage,
} from "../admin-pages.ts";
import {
  assertSameOrigin,
  readBody,
  readForm,
  readJson,
  requestContext,
} from "../request.ts";
import { renderSimplePage } from "../pages.ts";
import { clearSessionCookie } from "../cookies.ts";
import { boundaryFrom, parseMultipart } from "../../platform/multipart.ts";
import { ProbeError, listUpstreamModels, testUpstreamModel } from "../../platform/probe.ts";
import { inspectPluginTarball, inspectPluginTarballDetails } from "../../platform/plugin-package.ts";
import { deskReview, reviewPage } from "../../platform/desk-review.ts";
import { bindRuntime, type HttpRuntime } from "../runtime.ts";

export class AdminRoutes {
  static async handle(rt: HttpRuntime, req: IncomingMessage, res: ServerResponse, path: string, url: URL): Promise<boolean> {
  const {
    config, pool, admin, credits, radar, radarProvider, radarRemote, auth, registerUrl, sendJson, sendText,
    decodePathPart, redirect, sessionToken, requireAdmin, requirePlatform, sendAdminHtml, allowProbe,
    adminUser, requireUser, requireCredits, parsePricingForm, renderCreditsAdmin, parseMoneyField, parseIntField,
  } = bindRuntime(rt);

  
    if (path !== "/admin" && !path.startsWith("/admin/") && path !== "/account/delete") return false;
    const method = req.method ?? "GET";

    // Caddy forward_auth 子请求：只有管理员会话能通过，LiteLLM 原生
    // Dashboard 的整条反向代理（子域）挂在这个门后面。这里只回状态码，
    // 不回任何用户信息，避免经由网关日志泄露账号。
    if (path === "/admin/litellm-auth" && method === "GET") {
      const user = await auth.currentUser(sessionToken(req));
      if (!user || user.role !== "admin") {
        res.writeHead(401, { "cache-control": "no-store", "content-length": "0" });
        res.end();
        return true;
      }
      res.writeHead(204, { "cache-control": "no-store" });
      res.end();
      return true;
    }

    if (path === "/admin" && method === "GET") {
      await adminUser(req);
      const service = requireAdmin();
      const [users, summary] = await Promise.all([service.listUsers(200), service.summary()]);
      const flash = adminFlash(url.searchParams.get("ok") ?? url.searchParams.get("error"));
      sendAdminHtml(res, 200, renderAdminPage({ users, ...summary, flash }));
      return true;
    }

    const learningUser = /^\/admin\/users\/([A-Za-z0-9_-]+)\/learning$/.exec(path)?.[1];
    if (learningUser && (method === 'GET' || method === 'POST')) {
      const actor = await adminUser(req);
      const service = requireAdmin();
      if (method === 'POST') {
        assertSameOrigin(req, config);
        const body = learningForm(learningUser,await readForm(req, config.bodyLimitBytes));
        const receipt = await service.learning(actor,body);
        redirect(res, path + '?receipt=' + encodeURIComponent(String(receipt.requestId)));
        return true;
      }
      const report = url.searchParams.get('report');
      const user = await service.getUser(learningUser);
      if (!user) throw new AppError('not_found');
      if (report === 'metrics' || report === 'expiring') {
        const day = url.searchParams.get('day');
        sendJson(res,200,await service.learning(actor,{action:report,userId:user.id,requestId:randomUUID(),...(day && report==='metrics' ? {day} : {})}));
        return true;
      }
      const status = await service.learning(actor,{action:'status',userId:user.id,requestId:randomUUID()});
      const receiptId = url.searchParams.get('receipt');
      const receipt = receiptId ? await service.learning(actor,{action:'receipt',userId:user.id,receiptId,requestId:randomUUID()}) : null;
      sendAdminHtml(res,200,learningPage(user,status,receipt ? String(receipt.requestId) : null));
      return true;
    }

    if (path === "/admin/invites" && method === "GET") {
      await adminUser(req);
      const service = requireAdmin();
      const invites = await service.listInvites(200);
      const flash = adminFlash(url.searchParams.get("ok") ?? url.searchParams.get("error"));
      sendAdminHtml(res, 200, renderAdminInvitesPage({ invites, flash, registerUrl }));
      return true;
    }

    if (path === "/admin/invites" && method === "POST") {
      const user = await adminUser(req);
      assertSameOrigin(req, config);
      const service = requireAdmin();
      const form = await readForm(req, config.bodyLimitBytes);
      const rawUses = (form.get("maxUses") ?? "").trim();
      const rawDays = (form.get("expiresDays") ?? "").trim();
      try {
        const invite = await service.createInvite(
          user,
          {
            note: form.get("note") ?? null,
            maxUses: rawUses === "" ? 1 : Number(rawUses),
            expiresDays: rawDays === "" ? 7 : Number(rawDays),
          },
          requestContext(req, config).ip,
        );
        const invites = await service.listInvites(200);
        sendAdminHtml(res, 200, renderAdminInvitesPage({ invites, invite, flash: adminFlash("invite"), registerUrl }));
      } catch (error) {
        const code = isAppError(error) ? error.code : "internal_error";
        redirect(res, `/admin/invites?error=${encodeURIComponent(code)}`);
      }
      return true;
    }

    const revokeMatch = /^\/admin\/invites\/([A-Za-z0-9_-]+)\/revoke$/.exec(path);
    if (revokeMatch && method === "POST") {
      const user = await adminUser(req);
      assertSameOrigin(req, config);
      const service = requireAdmin();
      try {
        const outcome = await service.revokeInvite(user, revokeMatch[1]!, requestContext(req, config).ip);
        redirect(res, `/admin/invites?ok=${outcome === "revoked" ? "invite_revoked" : "invite_revoked"}`);
      } catch (error) {
        const code = isAppError(error) ? error.code : "internal_error";
        redirect(res, `/admin/invites?error=${encodeURIComponent(code)}`);
      }
      return true;
    }

    if (path === "/admin/instances" && method === "GET") {
      await adminUser(req);
      const service = requireAdmin();
      const list = await service.listInstances();
      const flash = adminFlash(url.searchParams.get("ok") ?? url.searchParams.get("error"));
      sendAdminHtml(res, 200, renderAdminInstancesPage({ instances: list, flash }));
      return true;
    }

    const reclaimMatch = /^\/admin\/instances\/([A-Za-z0-9_-]+)\/reclaim$/.exec(path);
    if (reclaimMatch && method === "POST") {
      const user = await adminUser(req);
      assertSameOrigin(req, config);
      const service = requireAdmin();
      try {
        const outcome = await service.forceReclaimInstance(user, reclaimMatch[1]!, requestContext(req, config).ip);
        if (outcome === "not_found") {
          redirect(res, "/admin/instances?error=not_found");
        } else if (outcome === "not_live") {
          redirect(res, "/admin/instances?error=not_live");
        } else {
          redirect(res, `/admin/instances?ok=${outcome === "destroyed" ? "prewarm_destroyed" : "reclaimed"}`);
        }
      } catch (error) {
        const code = isAppError(error) ? error.code : "internal_error";
        redirect(res, `/admin/instances?error=${encodeURIComponent(code)}`);
      }
      return true;
    }

    if (path === "/admin/usage" && method === "GET") {
      await adminUser(req);
      const service = requireAdmin();
      // 只接受 YYYY-MM-DD；非法值回落到今天，不把任意字符串带进 SQL。
      const requestedDay = url.searchParams.get("day") ?? "";
      const day = /^\d{4}-\d{2}-\d{2}$/.test(requestedDay) ? requestedDay : undefined;
      const [dashboard, creditSettings] = await Promise.all([
        service.usageDashboard(500, day),
        credits ? credits.settings() : Promise.resolve(null),
      ]);
      const flash = adminFlash(url.searchParams.get("ok") ?? url.searchParams.get("error"));
      sendAdminHtml(res, 200, renderAdminUsagePage({
        rows: dashboard.rows,
        totals: dashboard.totals,
        cnyPerCredit: creditSettings?.cnyPerCredit ?? null,
        litellmUiUrl: config.usage.litellmUiUrl || null,
        flash,
      }));
      return true;
    }

    // ── 模型管理（2026-12-04）─────────────────────────────────────
    if (path === "/admin/models" && method === "GET") {
      await adminUser(req);
      const service = requirePlatform();
      const [models, health, summary] = await Promise.all([
        service.listModels(true),
        service.listModelHealth(),
        // 发布确认要说清会重启多少个在线工作台；读不到就显示通用文案。
        admin ? admin.summary().catch(() => null) : Promise.resolve(null),
      ]);
      sendAdminHtml(res, 200, renderAdminModelsPage({
        models,
        builtinText: service.builtinText(),
        builtinImage: service.builtinImage(),
        liveInstances: summary?.liveInstances ?? null,
        health,
        flash: adminFlash(url.searchParams.get("ok") ?? url.searchParams.get("error")),
      }));
      return true;
    }

    if (path === "/admin/models" && method === "POST") {
      const user = await adminUser(req);
      assertSameOrigin(req, config);
      const service = requirePlatform();
      const form = await readForm(req, config.bodyLimitBytes);
      const kind = form.get("kind") === "image" ? "image" : "text";
      try {
        const displayPrice = parseMoneyField(form.get("displayPrice"));
        await service.addModel({
          modelName: (form.get("modelName") ?? "").trim(),
          kind,
          upstreamModel: (form.get("upstreamModel") ?? "").trim(),
          apiBase: (form.get("apiBase") ?? "").trim(),
          apiKey: (form.get("apiKey") ?? "").trim(),
          displayPriceCny: displayPrice ?? 0,
          inputPriceCny: parseMoneyField(form.get("inputPrice")),
          outputPriceCny: parseMoneyField(form.get("outputPrice")),
          contextWindow: parseIntField(form.get("contextWindow")),
          maxTokens: parseIntField(form.get("maxTokens")),
          supportsImage: kind === "image",
        }, user.userId);
        redirect(res, "/admin/models?ok=model_added");
      } catch (error) {
        const code = isAppError(error)
          ? (error.code === "invalid_request" ? "invalid_model" : error.code)
          : "key_sync_failed";
        redirect(res, `/admin/models?error=${encodeURIComponent(code)}`);
      }
      return true;
    }

    // 添加/调整模型时的探测：按管理员填的地址和密钥，问上游有哪些模型 / 做一次最小连通测试。
    // 只回 JSON；密钥只在本次请求的内存里用，不落盘、不进日志、不回显。
    // 调整已有模型时密钥可以留空：填了 modelId 就用服务器上已保存的那把密钥（不会发回浏览器）。
    if ((path === "/admin/models/probe" || path === "/admin/models/test") && method === "POST") {
      const user = await adminUser(req);
      assertSameOrigin(req, config);
      const service = requirePlatform();
      if (!allowProbe(user.userId)) {
        sendJson(res, 429, { ok: false, message: "探测太频繁了，请等一分钟再试。" }, { "cache-control": "no-store" });
        return true;
      }
      const form = await readForm(req, config.bodyLimitBytes);
      const apiBase = (form.get("apiBase") ?? "").trim();
      const modelId = (form.get("modelId") ?? "").trim();
      let apiKey = (form.get("apiKey") ?? "").trim();
      if (!apiKey && modelId && apiBase) apiKey = (await service.readStoredKey(modelId, apiBase)) ?? "";
      const noStore = { "cache-control": "no-store" };
      if (!apiBase || !apiKey) {
        const message = !apiKey && modelId && apiBase
          ? "地址已更改或没有找到这个模型原来的密钥，请重新填写渠道密钥。"
          : "请先填写接口地址和 API Key（渠道密钥）。";
        sendJson(res, 200, { ok: false, message }, noStore);
        return true;
      }
      try {
        if (path === "/admin/models/probe") {
          const found = await listUpstreamModels({ apiBase, apiKey });
          sendJson(res, 200, { ok: true, models: found.models, durationMs: found.durationMs }, noStore);
        } else {
          const result = await testUpstreamModel({
            apiBase,
            apiKey,
            model: (form.get("upstreamModel") ?? "").trim(),
            kind: form.get("kind") === "image" ? "image" : "text",
          });
          sendJson(res, 200, result, noStore);
        }
      } catch (error) {
        // ProbeError 的文案本身就是写给管理员看的；其余错误不外泄细节（更不能带出密钥）。
        const message = error instanceof ProbeError ? error.message : "探测失败了，请稍后再试。";
        sendJson(res, 200, { ok: false, message, code: error instanceof ProbeError ? error.code : "internal" }, noStore);
      }
      return true;
    }

    // 调整已添加的模型：打开带现有配置的编辑页（密钥不回显）。
    const editModelMatch = /^\/admin\/models\/([^/]+)\/edit$/.exec(path);
    if (editModelMatch && method === "GET") {
      await adminUser(req);
      const service = requirePlatform();
      const model = await service.findModel(decodeURIComponent(editModelMatch[1]!));
      if (!model) {
        redirect(res, "/admin/models?error=not_found");
        return true;
      }
      const summary = admin ? await admin.summary().catch(() => null) : null;
      sendAdminHtml(res, 200, renderAdminModelEditPage({
        model,
        usdPerCny: service.usdPerCny(),
        liveInstances: summary?.liveInstances ?? null,
        flash: adminFlash(url.searchParams.get("error")),
      }));
      return true;
    }

    const updateModelMatch = /^\/admin\/models\/([^/]+)\/update$/.exec(path);
    if (updateModelMatch && method === "POST") {
      const user = await adminUser(req);
      assertSameOrigin(req, config);
      const service = requirePlatform();
      const id = decodeURIComponent(updateModelMatch[1]!);
      const form = await readForm(req, config.bodyLimitBytes);
      const kind = form.get("kind") === "image" ? "image" : "text";
      try {
        await service.updateModel(id, {
          modelName: (form.get("modelName") ?? "").trim(),
          kind,
          upstreamModel: (form.get("upstreamModel") ?? "").trim(),
          apiBase: (form.get("apiBase") ?? "").trim(),
          apiKey: (form.get("apiKey") ?? "").trim(),
          displayPriceCny: parseMoneyField(form.get("displayPrice")) ?? 0,
          inputPriceCny: parseMoneyField(form.get("inputPrice")),
          outputPriceCny: parseMoneyField(form.get("outputPrice")),
          contextWindow: parseIntField(form.get("contextWindow")),
          maxTokens: parseIntField(form.get("maxTokens")),
          supportsImage: kind === "image",
        }, user.userId);
        redirect(res, "/admin/models?ok=model_updated");
      } catch (error) {
        const message = error instanceof Error ? error.message : "";
        const code = isAppError(error)
          ? (error.code === "invalid_request"
              ? (message.includes("正在被路由组") ? "model_in_use" : "invalid_model")
              : error.code)
          : "key_sync_failed";
        redirect(res, `/admin/models/${encodeURIComponent(id)}/edit?error=${encodeURIComponent(code)}`);
      }
      return true;
    }

    // 发布失败（例如同步存量密钥时网关抖动）后的重试入口：模型已入库，
    // 只需重新物化 + 刷新实例 + 对齐密钥。
    if (path === "/admin/models/republish" && method === "POST") {
      await adminUser(req);
      assertSameOrigin(req, config);
      const service = requirePlatform();
      try {
        await service.publish();
        redirect(res, "/admin/models?ok=republished");
      } catch (error) {
        const code = isAppError(error) ? error.code : "key_sync_failed";
        redirect(res, `/admin/models?error=${encodeURIComponent(code)}`);
      }
      return true;
    }

    const deleteModelMatch = /^\/admin\/models\/([^/]+)\/delete$/.exec(path);
    if (deleteModelMatch && method === "POST") {
      await adminUser(req);
      assertSameOrigin(req, config);
      const service = requirePlatform();
      try {
        await service.deleteModel(decodeURIComponent(deleteModelMatch[1]!));
        redirect(res, "/admin/models?ok=model_deleted");
      } catch (error) {
        const message = error instanceof Error ? error.message : "";
        const code = isAppError(error)
          ? (error.code === "invalid_request" && message.includes("正在被路由组") ? "model_in_use" : error.code)
          : "internal_error";
        redirect(res, `/admin/models?error=${encodeURIComponent(code)}`);
      }
      return true;
    }

    // ── 路由组（主备 / 渠道池）与渠道体检（2026-12-18）──────────────
    if (path === "/admin/routes" && method === "GET") {
      await adminUser(req);
      const service = requirePlatform();
      const [groups, models, health, summary] = await Promise.all([
        service.listRouteGroups(),
        service.listModels(true),
        service.listModelHealth(),
        admin ? admin.summary().catch(() => null) : Promise.resolve(null),
      ]);
      let flash = adminFlash(url.searchParams.get("ok") ?? url.searchParams.get("error"));
      if (url.searchParams.get("ok") === "health_checked") {
        const checked = Math.max(0, Math.min(500, Number(url.searchParams.get("checked") ?? "0") || 0));
        const bad = Math.max(0, Math.min(checked, Number(url.searchParams.get("bad") ?? "0") || 0));
        flash = checked === 0
          ? { kind: "ok", text: "体检完成：当前没有已添加的模型需要体检。" }
          : {
              kind: bad > 0 ? "err" : "ok",
              text: `体检完成：检查了 ${checked} 个已添加模型，${checked - bad} 个正常，${bad} 个异常。结果见「模型管理」和路由组成员列表。`,
            };
      }
      sendAdminHtml(res, 200, renderAdminRoutesPage({
        groups,
        models,
        builtinText: service.builtinText(),
        builtinImage: service.builtinImage(),
        health,
        liveInstances: summary?.liveInstances ?? null,
        flash,
      }));
      return true;
    }

    // 表单里同名 checkbox（name=member）可重复出现；每个成员的优先级放在 priority:<模型名> 字段里。
    const readRouteMembers = (form: URLSearchParams): Array<{ modelName: string; priority: number }> =>
      form.getAll("member").map((modelName) => {
        const raw = form.get(`priority:${modelName}`);
        const priority = raw === null || raw.trim() === "" ? Number.NaN : Number(raw);
        return { modelName, priority };
      });
    const routeGroupErrorCode = (error: unknown): string => {
      if (isAppError(error)) {
        if (error.code === "not_found") return "not_found";
        if (error.code === "invalid_request") {
          const text = error instanceof Error ? error.message : "";
          if (text.includes("网关")) return "route_gateway_failed";
          if (text.includes("这个名字")) return "route_name_taken";
          return "invalid_route";
        }
        return error.code;
      }
      return "invalid_route";
    };

    if (path === "/admin/routes" && method === "POST") {
      const user = await adminUser(req);
      assertSameOrigin(req, config);
      const service = requirePlatform();
      const form = await readForm(req, config.bodyLimitBytes);
      try {
        await service.createRouteGroup({ name: (form.get("name") ?? "").trim(), members: readRouteMembers(form) }, user.userId);
        redirect(res, "/admin/routes?ok=route_added");
      } catch (error) {
        redirect(res, `/admin/routes?error=${encodeURIComponent(routeGroupErrorCode(error))}`);
      }
      return true;
    }

    if (path === "/admin/routes/health" && method === "POST") {
      const user = await adminUser(req);
      assertSameOrigin(req, config);
      const service = requirePlatform();
      if (!allowProbe(user.userId)) {
        redirect(res, "/admin/routes?error=too_many_probes");
        return true;
      }
      try {
        const result = await service.checkModelsHealth();
        redirect(res, `/admin/routes?ok=health_checked&checked=${result.checked}&bad=${result.bad}`);
      } catch {
        redirect(res, "/admin/routes?error=service_unavailable");
      }
      return true;
    }

    const updateRouteMatch = /^\/admin\/routes\/([^/]+)\/update$/.exec(path);
    if (updateRouteMatch && method === "POST") {
      await adminUser(req);
      assertSameOrigin(req, config);
      const service = requirePlatform();
      const id = decodeURIComponent(updateRouteMatch[1]!);
      const form = await readForm(req, config.bodyLimitBytes);
      try {
        await service.updateRouteGroup(id, { name: "", members: readRouteMembers(form) });
        redirect(res, "/admin/routes?ok=route_updated");
      } catch (error) {
        redirect(res, `/admin/routes?error=${encodeURIComponent(routeGroupErrorCode(error))}`);
      }
      return true;
    }

    const deleteRouteMatch = /^\/admin\/routes\/([^/]+)\/delete$/.exec(path);
    if (deleteRouteMatch && method === "POST") {
      await adminUser(req);
      assertSameOrigin(req, config);
      const service = requirePlatform();
      try {
        await service.deleteRouteGroup(decodeURIComponent(deleteRouteMatch[1]!));
        redirect(res, "/admin/routes?ok=route_deleted");
      } catch (error) {
        redirect(res, `/admin/routes?error=${encodeURIComponent(routeGroupErrorCode(error))}`);
      }
      return true;
    }

    // ---- 商机服务管理 ----
    if (path === "/admin/radar" && method === "GET") {
      const user = await adminUser(req);
      const remote = radarRemote ? await radarRemote.adminSummary(user).catch(() => ({ view: null, provider: null })) : null;
      const view = remote ? remote.view : radar ? await radar.adminSummary().catch(() => null) : null;
      const providerStatus = remote ? remote.provider : radarProvider?.status() ?? null;
      const flash = adminFlash(url.searchParams.get("ok") ?? url.searchParams.get("error"));
      const detail = url.searchParams.get("msg");
      sendAdminHtml(res, 200, renderAdminRadarPage(view, providerStatus, flash, detail ? detail.slice(0, 600) : null));
      return true;
    }

    // 数据源密钥 / 测试 / 启停：管理员 + 同源；密钥只写不读，审计不含密钥。
    const providerAction = /^\/admin\/radar\/provider(?:\/(test|enable|disable))?$/.exec(path);
    if (providerAction && method === "POST") {
      const user = await adminUser(req);
      assertSameOrigin(req, config);
      if (!radarProvider && !radarRemote) {
        redirect(res, "/admin/radar?error=service_unavailable");
        return true;
      }
      const action = providerAction[1] ?? "save";
      const ip = requestContext(req, config).ip;
      try {
        if (radarRemote) {
          const form = action === "save" ? await readForm(req, config.bodyLimitBytes) : null;
          const outcome = await radarRemote.providerAction(user, action === "save" || action === "test" || action === "enable" || action === "disable" ? action : "save", ip, form?.get("apiKey") ?? "");
          if (action === "save") redirect(res, "/admin/radar?ok=radar_key_saved");
          else if (action === "test") redirect(res, `/admin/radar?${outcome.ok ? "ok=radar_test_ok" : "error=radar_test_failed"}&msg=${encodeURIComponent((outcome.message ?? "").slice(0, 600))}`);
          else redirect(res, `/admin/radar?ok=${action === "enable" ? "radar_enabled" : "radar_disabled"}`);
          return true;
        }
        if (action === "save") {
          const form = await readForm(req, config.bodyLimitBytes);
          radarProvider!.saveKey(form.get("apiKey") ?? "", user.userId);
          await writeAudit(pool, { actorUserId: user.userId, actorIp: ip, action: "radar.provider_key_saved", targetType: "radar_provider", targetId: "jianyu" });
          redirect(res, "/admin/radar?ok=radar_key_saved");
        } else if (action === "test") {
          const outcome = await radarProvider!.test();
          redirect(res, `/admin/radar?${outcome.ok ? "ok=radar_test_ok" : "error=radar_test_failed"}&msg=${encodeURIComponent(outcome.message.slice(0, 600))}`);
        } else {
          radarProvider!.setEnabled(action === "enable", user.userId);
          await writeAudit(pool, { actorUserId: user.userId, actorIp: ip, action: action === "enable" ? "radar.provider_enabled" : "radar.provider_disabled", targetType: "radar_provider", targetId: "jianyu" });
          redirect(res, `/admin/radar?ok=${action === "enable" ? "radar_enabled" : "radar_disabled"}`);
        }
      } catch (error) {
        const message = error instanceof Error ? error.message : "操作失败";
        redirect(res, `/admin/radar?error=radar_provider_failed&msg=${encodeURIComponent(message.slice(0, 200))}`);
      }
      return true;
    }

    // ---- 积分与定价（薄积分层 v1） ----
    if (path === "/admin/credits" && method === "GET") {
      await adminUser(req);
      const flash = adminFlash(url.searchParams.get("ok") ?? url.searchParams.get("error"));
      await renderCreditsAdmin(res, flash);
      return true;
    }

    if (path === "/admin/credits/adjust" && method === "POST") {
      const user = await adminUser(req);
      assertSameOrigin(req, config);
      const form = await readForm(req, config.bodyLimitBytes);
      try {
        await requireCredits().adjust(
          user,
          {
            userId: form.get("userId") ?? "",
            deltaCredits: Number(form.get("deltaCredits") ?? 0),
            reason: form.get("reason") ?? "",
          },
          requestContext(req, config).ip,
        );
        redirect(res, "/admin/credits?ok=credits_adjusted");
      } catch (error) {
        const code = isAppError(error) ? error.code : "internal_error";
        const message = isAppError(error) ? error.message : "";
        const flashCode = /负数/.test(message) ? "credits_negative" : code;
        redirect(res, `/admin/credits?error=${encodeURIComponent(flashCode)}`);
      }
      return true;
    }

    // ── 插件管理（2026-12-04）─────────────────────────────────────
    if (path === "/admin/plugins" && method === "GET") {
      await adminUser(req);
      const service = requirePlatform();
      const center = await service.listPluginCenter();
      sendAdminHtml(res, 200, renderAdminPluginsPage({
        center,
        flash: adminFlash(url.searchParams.get("ok") ?? url.searchParams.get("error")),
      }));
      return true;
    }

    if (path === "/admin/plugins/desk-review") {
      const admin = await adminUser(req);
      const pilot = config.instances.deskPilot;
      if (!pilot?.paid || !await desk.bound(pool, pilot, true)) throw new AppError("forbidden");
      if (method === "GET") {
        sendAdminHtml(res, 200, reviewPage);
        return true;
      }
      if (method !== "POST" || !req.headers.origin) throw new AppError("forbidden");
      assertSameOrigin(req, config);
      const result = await deskReview(config, pilot, admin.userId, await readJson(req, 4096));
      sendJson(res, 200, result, { "cache-control": "private, no-store" });
      return true;
    }

    if (path === "/admin/plugins/desk-pilot" && method === "POST") {
      const user = await adminUser(req);
      assertSameOrigin(req, config);
      requirePlatform();
      const pilot = config.instances.deskPilot;
      const boundary = boundaryFrom(req.headers["content-type"]);
      if (!pilot || !boundary || !req.headers.origin) throw new AppError("forbidden");
      const form = parseMultipart(await readBody(req, 21 * 1024 * 1024), boundary);
      const action = form.fields.get("action");
      if (form.fields.get("instance") !== pilot.instance || form.fields.get("sha256") !== pilot.sha) {
        throw new AppError("invalid_request");
      }
      let data: Buffer | null;
      const file = form.files[0];
      if (action === "stage" && form.files.length === 1 && file?.name === "pilotPackage") {
        if (!(await desk.bound(pool, pilot, true))) throw new AppError("forbidden");
        data = file.data;
      } else if (action === "remove" && form.files.length === 0) {
        data = null;
      } else {
        throw new AppError("invalid_request");
      }
      await desk.stage(config, pilot, data, () => writeAudit(pool, {
        actorUserId: user.userId,
        actorIp: requestContext(req, config).ip,
        action: data ? "plugin.uploaded" : "plugin.disabled",
        targetType: "desk_pilot",
        targetId: pilot.instance,
        metadata: { version: pilot.version, sha256: pilot.sha, globalPublish: false },
      }));
      sendJson(res, 200, { staged: Boolean(data), instance: pilot.instance, sha256: pilot.sha, globalPublish: false });
      return true;
    }

    if (path === "/admin/plugins" && method === "POST") {
      const user = await adminUser(req);
      assertSameOrigin(req, config);
      const service = requirePlatform();
      const boundary = boundaryFrom(req.headers["content-type"]);
      if (!boundary) {
        redirect(res, "/admin/plugins?error=plugin_invalid");
        return true;
      }
      try {
        const body = await readBody(req, 21 * 1024 * 1024);
        const form = parseMultipart(body, boundary);
        const file = form.files.find((part) => part.name === "package");
        if (!file) throw new AppError("invalid_request", { message: "请选择插件包。" });
        const info = inspectPluginTarball(file.data);
        if (desk.reserved(info)) throw new AppError("invalid_request");
        const replacesBuiltin = (form.fields.get("replacesBuiltin") ?? "").trim() || null;
        await service.addPlugin({
          packageName: info.packageName,
          version: info.version,
          tarball: file.data,
          originalFilename: file.filename ?? "package.tgz",
          replacesBuiltin,
        }, user.userId);
        await writeAudit(pool, {
          actorUserId: user.userId,
          actorIp: requestContext(req, config).ip,
          action: replacesBuiltin ? "plugin.builtin_replaced" : "plugin.uploaded",
          targetType: replacesBuiltin ? "builtin_plugin" : "plugin",
          targetId: replacesBuiltin || info.packageName,
          metadata: { packageName: info.packageName, version: info.version },
        });
        redirect(res, replacesBuiltin ? "/admin/plugins?ok=plugin_builtin_replaced" : "/admin/plugins?ok=plugin_added");
      } catch (error) {
        const code = isAppError(error) && error.code !== "invalid_request"
          ? error.code
          : "plugin_invalid";
        redirect(res, `/admin/plugins?error=${encodeURIComponent(code)}`);
      }
      return true;
    }

    // ── 插件内容审查与镜像内置插件控制（2026-12-08）──────────────
    const builtinFileMatch = /^\/admin\/plugins\/builtin\/([^/]+)\/file$/.exec(path);
    if (builtinFileMatch && method === "GET") {
      await adminUser(req);
      const service = requirePlatform();
      const packageName = decodePathPart(builtinFileMatch[1]!);
      const file = service.builtinFile(packageName, url.searchParams.get("path") ?? "");
      if (!file || file.kind !== "text" || file.content === undefined) {
        sendJson(res, 404, errorBody(new AppError("not_found")));
        return true;
      }
      sendText(res, 200, file.content);
      return true;
    }

    const uploadedFileMatch = /^\/admin\/plugins\/uploaded\/(pp_[0-9a-f]{16})\/file$/.exec(path);
    if (uploadedFileMatch && method === "GET") {
      await adminUser(req);
      const service = requirePlatform();
      const row = await service.findPlugin(uploadedFileMatch[1]!);
      const tarball = row ? service.pluginTarballPath(row.tarball_file) : null;
      if (!row || !tarball) {
        sendJson(res, 404, errorBody(new AppError("not_found")));
        return true;
      }
      const details = inspectPluginTarballDetails(readFileSync(tarball));
      const file = details.files.find((item) => item.path === (url.searchParams.get("path") ?? ""));
      if (!file || file.kind !== "text" || file.content === undefined) {
        sendJson(res, 404, errorBody(new AppError("not_found")));
        return true;
      }
      sendText(res, 200, file.content);
      return true;
    }

    const builtinDetailMatch = /^\/admin\/plugins\/builtin\/([^/]+)$/.exec(path);
    if (builtinDetailMatch && method === "GET") {
      await adminUser(req);
      const service = requirePlatform();
      const packageName = decodePathPart(builtinDetailMatch[1]!);
      const center = await service.listPluginCenter();
      const state = center.builtin.find((item) => item.packageName === packageName);
      if (!state) throw new AppError("not_found", { message: "没有找到这个镜像内置插件。" });
      const replacement = state.replacedBy
        ? center.uploaded.find((row) => row.package_name === state.replacedBy) ?? null
        : null;
      sendAdminHtml(res, 200, renderAdminBuiltinPluginPage({
        state,
        replacement,
        flash: adminFlash(url.searchParams.get("ok") ?? url.searchParams.get("error")),
      }));
      return true;
    }

    const uploadedDetailMatch = /^\/admin\/plugins\/uploaded\/(pp_[0-9a-f]{16})$/.exec(path);
    if (uploadedDetailMatch && method === "GET") {
      await adminUser(req);
      const service = requirePlatform();
      const row = await service.findPlugin(uploadedDetailMatch[1]!);
      const tarball = row ? service.pluginTarballPath(row.tarball_file) : null;
      if (!row || !tarball) throw new AppError("not_found", { message: "没有找到这个上传插件。" });
      const details = inspectPluginTarballDetails(readFileSync(tarball));
      sendAdminHtml(res, 200, renderAdminUploadedPluginPage({
        row,
        details,
        flash: adminFlash(url.searchParams.get("ok") ?? url.searchParams.get("error")),
      }));
      return true;
    }

    const builtinReplaceMatch = /^\/admin\/plugins\/builtin\/([^/]+)\/replace$/.exec(path);
    if (builtinReplaceMatch && method === "POST") {
      const user = await adminUser(req);
      assertSameOrigin(req, config);
      const service = requirePlatform();
      const packageName = decodePathPart(builtinReplaceMatch[1]!);
      const detailBase = `/admin/plugins/builtin/${encodeURIComponent(packageName)}`;
      const boundary = boundaryFrom(req.headers["content-type"]);
      if (!boundary) {
        redirect(res, `${detailBase}?error=plugin_invalid`);
        return true;
      }
      try {
        const body = await readBody(req, 21 * 1024 * 1024);
        const form = parseMultipart(body, boundary);
        const file = form.files.find((part) => part.name === "package");
        if (!file) throw new AppError("invalid_request", { message: "请选择插件包。" });
        const info = inspectPluginTarball(file.data);
        if (desk.reserved(info)) throw new AppError("invalid_request");
        await service.addPlugin({
          packageName: info.packageName,
          version: info.version,
          tarball: file.data,
          originalFilename: file.filename ?? "package.tgz",
          replacesBuiltin: packageName,
        }, user.userId);
        await writeAudit(pool, {
          actorUserId: user.userId,
          actorIp: requestContext(req, config).ip,
          action: "plugin.builtin_replaced",
          targetType: "builtin_plugin",
          targetId: packageName,
          metadata: { replacement: info.packageName, version: info.version },
        });
        redirect(res, `${detailBase}?ok=plugin_builtin_replaced`);
      } catch (error) {
        const code = isAppError(error) && error.code !== "invalid_request" ? error.code : "plugin_invalid";
        redirect(res, `${detailBase}?error=${encodeURIComponent(code)}`);
      }
      return true;
    }

    const builtinActionMatch = /^\/admin\/plugins\/builtin\/([^/]+)\/(enable|disable)$/.exec(path);
    if (builtinActionMatch && method === "POST") {
      const user = await adminUser(req);
      assertSameOrigin(req, config);
      const service = requirePlatform();
      const packageName = decodePathPart(builtinActionMatch[1]!);
      const enable = builtinActionMatch[2] === "enable";
      try {
        await service.setBuiltinPluginEnabled(packageName, enable, user.userId);
        await writeAudit(pool, {
          actorUserId: user.userId,
          actorIp: requestContext(req, config).ip,
          action: enable ? "plugin.builtin_enabled" : "plugin.builtin_disabled",
          targetType: "builtin_plugin",
          targetId: packageName,
        });
        redirect(res, `/admin/plugins?ok=${enable ? "plugin_builtin_enabled" : "plugin_builtin_disabled"}`);
      } catch (error) {
        const code = isAppError(error) ? error.code : "internal_error";
        redirect(res, `/admin/plugins?error=${encodeURIComponent(code)}`);
      }
      return true;
    }

    if (path === "/admin/credits/redemptions" && method === "POST") {
      const user = await adminUser(req);
      assertSameOrigin(req, config);
      const form = await readForm(req, config.bodyLimitBytes);
      const rawDays = (form.get("expiresDays") ?? "").trim();
      try {
        const created = await requireCredits().createRedemptionCodes(
          user,
          {
            credits: Number(form.get("credits") ?? 0),
            count: Number(form.get("count") ?? 1),
            note: form.get("note") ?? null,
            expiresDays: rawDays === "" ? null : Number(rawDays),
          },
          requestContext(req, config).ip,
        );
        await renderCreditsAdmin(res, adminFlash("redemption_batch"), created);
      } catch (error) {
        const code = isAppError(error) ? error.code : "internal_error";
        redirect(res, `/admin/credits?error=${encodeURIComponent(code)}`);
      }
      return true;
    }

    const pluginActionMatch = /^\/admin\/plugins\/(pp_[0-9a-f]{16})\/(enable|disable|delete)$/.exec(path);
    if (pluginActionMatch && method === "POST") {
      const user = await adminUser(req);
      assertSameOrigin(req, config);
      const service = requirePlatform();
      const [, pluginId, action] = pluginActionMatch;
      try {
        if (action === "delete") {
          await service.deletePlugin(pluginId!);
          await writeAudit(pool, {
            actorUserId: user.userId,
            actorIp: requestContext(req, config).ip,
            action: "plugin.deleted",
            targetType: "plugin",
            targetId: pluginId!,
          });
          redirect(res, "/admin/plugins?ok=plugin_deleted");
        } else {
          await service.setPluginEnabled(pluginId!, action === "enable");
          await writeAudit(pool, {
            actorUserId: user.userId,
            actorIp: requestContext(req, config).ip,
            action: action === "enable" ? "plugin.enabled" : "plugin.disabled",
            targetType: "plugin",
            targetId: pluginId!,
          });
          redirect(res, `/admin/plugins?ok=${action === "enable" ? "plugin_enabled" : "plugin_disabled"}`);
        }
      } catch (error) {
        const code = isAppError(error) ? error.code : "internal_error";
        redirect(res, `/admin/plugins?error=${encodeURIComponent(code)}`);
      }
      return true;
    }

    const revokeRedemptionMatch = /^\/admin\/credits\/redemptions\/([A-Za-z0-9_-]+)\/revoke$/.exec(path);
    if (revokeRedemptionMatch && method === "POST") {
      const user = await adminUser(req);
      assertSameOrigin(req, config);
      try {
        await requireCredits().revokeRedemption(user, revokeRedemptionMatch[1]!, requestContext(req, config).ip);
        redirect(res, "/admin/credits?ok=redemption_revoked");
      } catch (error) {
        const code = isAppError(error) ? error.code : "internal_error";
        redirect(res, `/admin/credits?error=${encodeURIComponent(code)}`);
      }
      return true;
    }

    if (path === "/admin/credits/pricing" && method === "POST") {
      const user = await adminUser(req);
      assertSameOrigin(req, config);
      const form = await readForm(req, config.bodyLimitBytes);
      try {
        const result = await requireCredits().updatePricing(
          user,
          parsePricingForm(form),
          requestContext(req, config).ip,
        );
        if (result.sync && result.sync.status === "failed") {
          redirect(res, "/admin/credits?error=pricing_sync_failed");
        } else {
          redirect(res, "/admin/credits?ok=pricing_saved");
        }
      } catch (error) {
        const code = isAppError(error) ? error.code : "internal_error";
        redirect(res, `/admin/credits?error=${encodeURIComponent(code)}`);
      }
      return true;
    }

    if (path === "/admin/credits/apply-gateway" && method === "POST") {
      const user = await adminUser(req);
      assertSameOrigin(req, config);
      const form = await readForm(req, config.bodyLimitBytes);
      if (form.get("confirmRestart") !== "on") {
        redirect(res, "/admin/credits?error=invalid_request");
        return true;
      }
      try {
        const result = await requireCredits().applyGatewayConfig(user, requestContext(req, config).ip);
        redirect(res, `/admin/credits?${result.ok ? "ok=gateway_applied" : "error=gateway_failed"}`);
      } catch (error) {
        const code = isAppError(error) ? error.code : "internal_error";
        redirect(res, `/admin/credits?error=${encodeURIComponent(code)}`);
      }
      return true;
    }

    const confirmMatch = /^\/admin\/users\/([A-Za-z0-9_-]+)\/delete$/.exec(path);
    if (confirmMatch && method === "GET") {
      await adminUser(req);
      const service = requireAdmin();
      const target = await service.getUser(confirmMatch[1]!);
      if (!target) {
        sendAdminHtml(res, 404, renderSimplePage("账号不存在", "这个账号已经不存在或已被删除。"));
      } else if (target.role === "admin") {
        sendAdminHtml(res, 403, renderAdminForbidden());
      } else {
        sendAdminHtml(res, 200, renderDeleteConfirmPage({
          target: { id: target.id, username: target.username, displayName: target.displayName },
          self: false,
        }));
      }
      return true;
    }

    const actionMatch = /^\/admin\/users\/([A-Za-z0-9_-]+)\/(disable|enable|delete|promote|demote)$/.exec(path);
    if (actionMatch && method === "POST") {
      const user = await adminUser(req);
      assertSameOrigin(req, config);
      const service = requireAdmin();
      const [, targetId, action] = actionMatch;
      try {
        if (action === "delete") {
          const result = await service.deleteUser(user, targetId!, "admin", requestContext(req, config).ip);
          redirect(res, result.learningPending ? "/admin?ok=deleted_pending" : "/admin?ok=deleted");
        } else if (action === "promote" || action === "demote") {
          await service.setRole(user, targetId!, action === "promote" ? "admin" : "user", requestContext(req, config).ip);
          redirect(res, `/admin?ok=${action === "promote" ? "promoted" : "demoted"}`);
        } else {
          const pending = await service.setDisabled(user, targetId!, action === "disable", requestContext(req, config).ip);
          redirect(res, `/admin?ok=${action === "disable" ? "disabled" : "enabled"}${pending ? "_pending" : ""}`);
        }
      } catch (error) {
        const code = isAppError(error) ? error.code : "internal_error";
        redirect(res, `/admin?error=${encodeURIComponent(code)}`);
      }
      return true;
    }

    if (path === "/account/delete" && method === "GET") {
      const user = await requireUser(req);
      sendAdminHtml(res, 200, renderDeleteConfirmPage({
        target: { id: user.userId, username: user.username, displayName: user.displayName },
        self: true,
      }));
      return true;
    }

    if (path === "/account/delete" && method === "POST") {
      const user = await requireUser(req);
      assertSameOrigin(req, config);
      const service = requireAdmin();
      try {
        const result = await service.deleteUser(user, user.userId, "self", requestContext(req, config).ip);
        sendAdminHtml(res, 200, renderAccountDeletedPage(result.learningPending), { "set-cookie": clearSessionCookie(config) });
      } catch (error) {
        const code = isAppError(error) ? error.code : "internal_error";
        sendAdminHtml(res, code === "forbidden" ? 403 : 503, renderSimplePage(
          "删除没有完成",
          "账号删除可能已开始，请联系管理员核对并继续清理。",
        ));
      }
      return true;
    }

    return false;
  }
}
