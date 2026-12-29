/**
 * Public, auth, credits, and instance route registration.
 */
import { pingDatabase } from "../../db.ts";
import { AppError, isAppError } from "../../errors.ts";
import { BudgetError } from "../../credits/budget.ts";
import type { SessionUser } from "../../auth/sessions.ts";
import {
  ACCOUNT_CSP,
  assertSameOrigin,
  authCsp,
  readForm,
  readJson,
  requestContext,
} from "../request.ts";
import {
  PortalTheme,
  renderHomePage,
  renderLoginPage,
  renderPrivacyPage,
  renderRegisterPage,
} from "../pages.ts";
import { clearSessionCookie } from "../cookies.ts";
import { bindRuntime, type HttpRuntime } from "../runtime.ts";

export class PublicRoutes {
  static register(rt: HttpRuntime): void {
  const {
    config, pool, instances, credits, auth, route, newNonce, sendHtml, sendJson,
    requestTheme, themeRedirect,
    withCookie, sessionToken, requireAdmin, adminUser, requireUser, requireCredits, requireBudget,
    checkBudgetToken, requireInstances, publicUser,
  } = bindRuntime(rt);

  // ---- 健康检查 ----
  route("GET", "/healthz", async (_req, res) => {
    const databaseUp = await pingDatabase(pool);
    sendJson(res, databaseUp ? 200 : 503, {
      status: databaseUp ? "ok" : "degraded",
      database: databaseUp ? "up" : "down",
    });
  });

  // ---- 页面 ----
  route("GET", "/login", async (req, res) => {
    const url = new URL(req.url ?? "/login", "http://local");
    const theme = requestTheme(req, url);
    const user = await auth.currentUser(sessionToken(req));
    if (user) return themeRedirect(req, res, "/");
    const nonce = newNonce();
    sendHtml(res, 200, renderLoginPage({ errorCode: url.searchParams.get("error"), nonce, theme }), {
      "content-security-policy": authCsp(nonce),
    });
  });

  route("GET", "/register", async (req, res) => {
    const url = new URL(req.url ?? "/register", "http://local");
    const theme = requestTheme(req, url);
    const user = await auth.currentUser(sessionToken(req));
    if (user) return themeRedirect(req, res, "/");
    const nonce = newNonce();
    sendHtml(res, 200, renderRegisterPage({ errorCode: url.searchParams.get("error"), nonce, theme }), {
      "content-security-policy": authCsp(nonce),
    });
  });

  route("GET", "/privacy", async (req, res) => {
    sendHtml(res, 200, renderPrivacyPage(requestTheme(req)));
  });

  async function homeInstanceView(user: SessionUser): Promise<import("../pages.ts").HomeInstanceView> {
    if (!instances) return { status: "none", ready: false, url: null, host: null };
    const instance = await instances.getInstance(user.userId);
    if (!instance) return { status: "none", ready: false, url: null, host: null };
    const running = instance.status === "ready" || instance.status === "idle";
    const scheme = config.publicBaseUrl.startsWith("https://") ? "https" : "http";
    const url = running && instance.host
      ? `${scheme}://${instances.publicAuthority(instance.host)}`
      : null;
    return { status: instance.status, ready: running, url, host: instance.host };
  }

  route("GET", "/", async (req, res) => {
    const user = await auth.currentUser(sessionToken(req));
    if (!user) return themeRedirect(req, res, "/login");
    const view = await homeInstanceView(user);
    const url = new URL(req.url ?? "/", "http://local");
    const theme = requestTheme(req, url);
    let creditsView: { summary: import("../../credits/service.ts").CreditWalletSummary; entries: import("../../credits/service.ts").LedgerEntryView[]; flash: string | null } | null = null;
    if (credits?.enabled) {
      const summary = await credits.summary(user.userId);
      const entries = await credits.ledger(user.userId, 10);
      const ok = url.searchParams.get("credits_ok");
      const error = url.searchParams.get("credits_error");
      const flash = ok === "redeemed"
        ? "兑换成功，积分已到账。"
        : error === "redeem_failed"
          ? "兑换码无效、已使用或已过期。"
          : error === "invalid_request"
            ? "兑换码格式不正确，请检查后重试。"
            : null;
      creditsView = { summary, entries, flash };
    }
    // 账号页是唯一允许内联脚本的页面（等待/加载态轮询同源 API），
    // 用放宽的 ACCOUNT_CSP；其余页面仍是严格无脚本 CSP。
    sendHtml(res, 200, renderHomePage(user, view, creditsView, theme), { "content-security-policy": ACCOUNT_CSP });
  });

  // 无 JavaScript 兜底：账号页兑换码表单直接 POST。
  route("POST", "/credits/redeem", async (req, res) => {
    assertSameOrigin(req, config);
    const user = await requireUser(req);
    let form: URLSearchParams;
    try {
      form = await readForm(req, config.bodyLimitBytes);
    } catch {
      return themeRedirect(req, res, "/?credits_error=invalid_request");
    }
    try {
      await requireCredits().redeem(user, form.get("code") ?? "", requestContext(req, config).ip);
      themeRedirect(req, res, "/?credits_ok=redeemed");
    } catch (error) {
      const code = isAppError(error) ? error.code : "redeem_failed";
      themeRedirect(req, res, `/?credits_error=${encodeURIComponent(code === "invalid_request" ? "redeem_failed" : code)}`);
    }
  });

  // 无 JavaScript 环境下的表单兜底：同步创建/复用实例后回到账号页。
  route("POST", "/instance/ensure", async (req, res) => {
    assertSameOrigin(req, config);
    const user = await requireUser(req);
    await requireInstances().ensureInstance({ userId: user.userId, tenantId: user.tenantId });
    themeRedirect(req, res, "/");
  });

  // ---- 表单流程 ----
  route("POST", "/login", async (req, res) => {
    assertSameOrigin(req, config);
    const requested = requestTheme(req);
    let form: URLSearchParams;
    try {
      form = await readForm(req, config.bodyLimitBytes);
    } catch (error) {
      const code = isAppError(error) ? error.code : "invalid_request";
      return themeRedirect(req, res, `/login?error=${encodeURIComponent(code)}`, {}, requested);
    }
    const theme = PortalTheme.coerce(requested, PortalTheme.fromForm(form));
    try {
      const session = await auth.login(
        {
          username: form.get("username") ?? "",
          password: form.get("password") ?? "",
        },
        requestContext(req, config),
      );
      themeRedirect(req, res, "/", withCookie(session.user, session.token, config.sessionTtlSeconds), theme);
    } catch (error) {
      const appError = isAppError(error) ? error : error instanceof BudgetError
        ? new AppError(error.code === "insufficient_credits" ? "budget_insufficient" : "reservation_not_found")
        : new AppError("internal_error");
      themeRedirect(req, res, `/login?error=${encodeURIComponent(appError.code)}`, {}, theme);
    }
  });

  route("POST", "/register", async (req, res) => {
    assertSameOrigin(req, config);
    let form: URLSearchParams;
    try {
      form = await readForm(req, config.bodyLimitBytes);
    } catch (error) {
      const code = isAppError(error) ? error.code : "invalid_request";
      return themeRedirect(req, res, `/register?error=${encodeURIComponent(code)}`);
    }
    try {
      const password = form.get("password") ?? "";
      if ((form.get("passwordConfirm") ?? "") !== password) {
        return themeRedirect(req, res, `/register?error=${encodeURIComponent("password_mismatch")}`);
      }
      const session = await auth.register(
        {
          inviteCode: form.get("inviteCode") ?? "",
          username: form.get("username") ?? "",
          password: password,
          displayName: form.get("displayName") ?? undefined,
        },
        requestContext(req, config),
      );
      themeRedirect(req, res, "/", withCookie(session.user, session.token, config.sessionTtlSeconds));
    } catch (error) {
      const appError = isAppError(error) ? error : new AppError("internal_error");
      themeRedirect(req, res, `/register?error=${encodeURIComponent(appError.code)}`);
    }
  });

  route("POST", "/logout", async (req, res) => {
    assertSameOrigin(req, config);
    await auth.logout(sessionToken(req), requestContext(req, config));
    themeRedirect(req, res, "/login", { "set-cookie": clearSessionCookie(config) });
  });

  // ---- JSON API ----
  route("POST", "/api/admin/learning", async (req, res) => {
    const actor = await adminUser(req);
    assertSameOrigin(req, config);
    sendJson(res, 200, await requireAdmin().learning(actor, await readJson(req, config.bodyLimitBytes)));
  });

  route("GET", "/api/admin/learning/tasks", async (req, res) => {
    const actor = await adminUser(req);
    sendJson(res, 200, await requireAdmin().learningTasks(actor));
  });

  route("POST", "/api/admin/learning/tasks/retry", async (req, res) => {
    const actor = await adminUser(req);
    assertSameOrigin(req, config);
    const { requestId } = await readJson(req, config.bodyLimitBytes);
    const result = await requireAdmin().retryLearningTask(actor, requestId);
    sendJson(res, result.status === "completed" ? 200 : 202, result);
  });

  route("GET", "/api/auth/me", async (req, res) => {
    const user = await requireUser(req);
    sendJson(res, 200, { user: publicUser(user) });
  });

  route("POST", "/api/auth/login", async (req, res) => {
    assertSameOrigin(req, config);
    const body = await readJson(req, config.bodyLimitBytes);
    const session = await auth.login(
      {
        username: typeof body.username === "string" ? body.username : "",
        password: typeof body.password === "string" ? body.password : "",
      },
      requestContext(req, config),
    );
    sendJson(
      res,
      200,
      { user: publicUser(session.user), expiresAt: session.expiresAt.toISOString() },
      withCookie(session.user, session.token, config.sessionTtlSeconds),
    );
  });

  route("POST", "/api/auth/register", async (req, res) => {
    assertSameOrigin(req, config);
    const body = await readJson(req, config.bodyLimitBytes);
    const session = await auth.register(
      {
        inviteCode: typeof body.inviteCode === "string" ? body.inviteCode : "",
        username: typeof body.username === "string" ? body.username : "",
        password: typeof body.password === "string" ? body.password : "",
        displayName: typeof body.displayName === "string" ? body.displayName : undefined,
      },
      requestContext(req, config),
    );
    sendJson(
      res,
      201,
      { user: publicUser(session.user), expiresAt: session.expiresAt.toISOString() },
      withCookie(session.user, session.token, config.sessionTtlSeconds),
    );
  });

  route("POST", "/api/auth/logout", async (req, res) => {
    assertSameOrigin(req, config);
    await auth.logout(sessionToken(req), requestContext(req, config));
    sendJson(res, 200, { ok: true }, { "set-cookie": clearSessionCookie(config) });
  });

  // ---- 积分只读 API（我的消耗） ----
  route("GET", "/api/credits/me", async (req, res) => {
    const user = await requireUser(req);
    const summary = await requireCredits().summary(user.userId);
    sendJson(res, 200, { summary });
  });

  route("POST", "/internal/credits/reserve", async (req, res) => {
    checkBudgetToken(req); const body = await readJson(req, config.bodyLimitBytes);
    const result = await requireBudget().reserve({ userId: String(body.userId ?? ""), tenantId: String(body.tenantId ?? ""), amountCredits: Number(body.amountCredits), idempotencyKey: String(body.idempotencyKey ?? "") });
    sendJson(res, 201, result);
  });
  route("POST", "/internal/credits/settle", async (req, res) => {
    checkBudgetToken(req); const body = await readJson(req, config.bodyLimitBytes);
    sendJson(res, 200, await requireBudget().settle(String(body.reservationId ?? ""), Number(body.actualCredits)));
  });
  route("POST", "/internal/credits/release", async (req, res) => {
    checkBudgetToken(req); const body = await readJson(req, config.bodyLimitBytes);
    sendJson(res, 200, await requireBudget().release(String(body.reservationId ?? "")));
  });

  route("GET", "/api/credits/transactions", async (req, res) => {
    const user = await requireUser(req);
    const url = new URL(req.url ?? "/", "http://local");
    const limit = Number(url.searchParams.get("limit") ?? 50);
    const entries = await requireCredits().ledger(user.userId, Number.isFinite(limit) ? limit : 50);
    sendJson(res, 200, { entries });
  });

  route("POST", "/api/credits/redeem", async (req, res) => {
    assertSameOrigin(req, config);
    const user = await requireUser(req);
    const body = await readJson(req, config.bodyLimitBytes);
    const outcome = await requireCredits().redeem(
      user,
      typeof body.code === "string" ? body.code : "",
      requestContext(req, config).ip,
    );
    sendJson(res, 200, { credits: outcome.credits, summary: outcome.summary });
  });

  // ---- 实例生命周期（TASK-3.3） ----
  route("GET", "/api/instances/me", async (req, res) => {
    const user = await requireUser(req);
    const instance = await requireInstances().getInstance(user.userId);
    sendJson(res, 200, { instance });
  });

  route("POST", "/api/instances/ensure", async (req, res) => {
    assertSameOrigin(req, config);
    const user = await requireUser(req);
    const outcome = await requireInstances().ensureInstance({
      userId: user.userId,
      tenantId: user.tenantId,
    });
    sendJson(res, 200, outcome);
  });

  route("POST", "/api/instances/stop", async (req, res) => {
    assertSameOrigin(req, config);
    const user = await requireUser(req);
    const instance = await requireInstances().stopInstance(user.userId, "user_requested");
    sendJson(res, 200, { instance });
  });

  route("POST", "/api/instances/destroy", async (req, res) => {
    assertSameOrigin(req, config);
    const user = await requireUser(req);
    const destroyed = await requireInstances().destroyInstance(user.userId);
    sendJson(res, 200, { destroyed });
  });

  route("GET", "/api/instances/stats", async (req, res) => {
    const user = await requireUser(req);
    if (user.role !== "admin") throw new AppError("forbidden");
    const stats = await requireInstances().stats();
    sendJson(res, 200, stats);
  });

  }
}
