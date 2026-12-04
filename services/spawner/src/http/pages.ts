/**
 * 登录 / 注册 / 账户页（TASK-3.2）。
 *
 * 约束：
 * - 纯服务端渲染，无 JavaScript；表单 POST 到本域，CSP 禁止脚本；
 * - 所有用户输入输出前转义；
 * - 登录与注册页都展示隐私提示：不上传真实学生信息（对齐 runbook 口径）；
 * - 文案面向研学机构运营人员，不出现「token」「哈希」「数据库」等术语。
 */

import type { SessionUser } from "../auth/sessions.ts";
import type { CreditWalletSummary, LedgerEntryView } from "../credits/service.ts";

export const PRIVACY_NOTICE_SHORT =
  "请勿上传真实学生信息（姓名、身份证号、手机号、家庭住址、照片等）。" +
  "如需演示，请使用虚构信息。";

export const PRIVACY_NOTICE_FULL = [
  "本系统用于研学课程方案与物料制作的内部测试。",
  "一、请勿上传真实学生信息。包括但不限于：学生姓名、身份证号、手机号、家庭住址、家长联系方式、学生照片或视频。需要示例时，请使用虚构信息。",
  "二、你填写的课程内容与生图提示，可能会发送给模型服务商处理。请勿在其中放入任何个人敏感信息。",
  "三、账号信息（用户名、密码摘要、登录时间、登录 IP）保存在本项目服务器，用于登录与安全审计，不用于其他用途。密码只保存不可逆摘要，管理员也无法查看原密码。",
  "四、测试期间的数据可能被管理员清理。如需删除账号及相关数据，请联系管理员。",
  "五、如发现误传了真实学生信息，请立即联系管理员处理。",
].join("\n");

const ERROR_MESSAGES: Record<string, string> = {
  invalid_request: "填写的内容不完整或格式不正确，请检查后重试。",
  invalid_credentials: "账号或密码不正确。",
  rate_limited: "尝试次数过多，请稍后再试。",
  account_disabled: "该账号已被停用，请联系管理员。",
  invite_invalid: "邀请码无效，请确认后重试。",
  invite_expired: "邀请码已过期，请联系管理员重新获取。",
  invite_exhausted: "邀请码已被使用，请联系管理员重新获取。",
  username_taken: "该用户名已被使用，请换一个。",
  password_weak: "密码强度不足，请换一个更长的密码。",
  forbidden: "请求来源不受信任，请刷新页面后重试。",
  payload_too_large: "提交的内容过大。",
};

export function friendlyError(code: string | null | undefined): string | null {
  if (!code) return null;
  return ERROR_MESSAGES[code] ?? "操作没有完成，请稍后再试。";
}

export function escapeHtml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function layout(title: string, body: string): string {
  return `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex, nofollow">
<title>${escapeHtml(title)} · 研学实践宝</title>
<style>
  :root { color-scheme: light; --ink:#1f2328; --muted:#59636e; --line:#d8dee4; --brand:#d9691c; --bg:#f6f4ef; }
  * { box-sizing: border-box; }
  body { margin:0; min-height:100vh; display:flex; flex-direction:column; align-items:center;
         font-family: -apple-system, BlinkMacSystemFont, "PingFang SC", "Microsoft YaHei", sans-serif;
         color:var(--ink); background:var(--bg); }
  header { width:100%; max-width:760px; padding:28px 20px 8px; display:flex; align-items:baseline; gap:10px; }
  header .brand { font-size:20px; font-weight:700; }
  header .sub { color:var(--muted); font-size:13px; }
  main { width:100%; max-width:420px; padding:8px 20px 40px; }
  main.wide { max-width:760px; }
  .card { background:#fff; border:1px solid var(--line); border-radius:14px; padding:24px; box-shadow:0 8px 24px rgba(31,35,40,.06); }
  h1 { font-size:22px; margin:6px 0 6px; }
  p.lead { color:var(--muted); font-size:14px; line-height:1.6; margin:0 0 18px; }
  label { display:block; font-size:13px; font-weight:600; margin:14px 0 6px; }
  input { width:100%; padding:11px 12px; font-size:15px; border:1px solid var(--line); border-radius:9px; background:#fff; }
  input:focus { outline:2px solid rgba(217,105,28,.35); border-color:var(--brand); }
  button { width:100%; margin-top:20px; padding:12px; font-size:15px; font-weight:600; color:#fff;
           background:var(--brand); border:0; border-radius:9px; cursor:pointer; }
  button:hover { filter:brightness(.95); }
  .error { background:#fff3f0; border:1px solid #f3c4b8; color:#a3301a; padding:10px 12px;
           border-radius:9px; font-size:14px; margin:0 0 16px; }
  .notice { margin-top:18px; padding:12px 14px; background:#fbf7ee; border:1px solid #eadfc7;
            border-radius:9px; color:#6b5a35; font-size:13px; line-height:1.65; }
  .notice strong { color:#4d3f22; }
  .foot { margin-top:16px; font-size:13px; color:var(--muted); text-align:center; }
  .foot a, .notice a { color:var(--brand); }
  .meta { display:grid; grid-template-columns:auto 1fr; gap:8px 18px; font-size:14px; margin:16px 0 22px; }
  .meta dt { color:var(--muted); }
  .meta dd { margin:0; font-family: ui-monospace, SFMono-Regular, Menlo, monospace; word-break:break-all; }
  .inline-form { display:inline; }
  .link-button { width:auto; margin:0; padding:9px 16px; font-size:14px; background:#fff; color:var(--ink);
                 border:1px solid var(--line); }
  pre.policy { white-space:pre-wrap; font-family:inherit; font-size:14px; line-height:1.8; margin:0; }
  .credit-grid { display:grid; grid-template-columns:repeat(3,1fr); gap:12px; margin:14px 0 6px; }
  .credit-grid .cell { background:#fbf7ee; border:1px solid #eadfc7; border-radius:10px; padding:12px 14px; }
  .credit-grid .cell span { display:block; color:var(--muted); font-size:12.5px; }
  .credit-grid .cell b { display:block; margin-top:4px; font-size:22px; letter-spacing:-.4px; }
  .credit-table { width:100%; border-collapse:collapse; margin-top:12px; font-size:13px; }
  .credit-table th { text-align:left; color:var(--muted); font-weight:600; padding:6px 8px; border-bottom:1px solid var(--line); }
  .credit-table td { padding:7px 8px; border-bottom:1px solid #eee9df; vertical-align:top; }
  .credit-table .num { text-align:right; font-variant-numeric:tabular-nums; white-space:nowrap; }
  .credit-pos { color:#1d8a4e; }
  .credit-neg { color:#a3301a; }
  .redeem-row { display:flex; gap:8px; margin-top:10px; }
  .redeem-row input { flex:1; }
  .redeem-row button { width:auto; margin-top:0; padding:11px 18px; }
  @media (max-width:480px) { .card { padding:20px 16px; } .credit-grid { grid-template-columns:1fr; } }
</style>
</head>
<body>
<header><span class="brand">研学实践宝</span><span class="sub">邀请制内测</span></header>
${body}
</body>
</html>`;
}

function privacyBlock(): string {
  return `<div class="notice"><strong>隐私提示：</strong>${escapeHtml(PRIVACY_NOTICE_SHORT)}
    <a href="/privacy">查看完整说明</a></div>`;
}

export function renderLoginPage(options: { errorCode?: string | null } = {}): string {
  const error = friendlyError(options.errorCode);
  return layout(
    "登录",
    `<main>
      <div class="card">
        <h1>登录</h1>
        <p class="lead">使用管理员发给你的账号登录。</p>
        ${error ? `<div class="error" role="alert">${escapeHtml(error)}</div>` : ""}
        <form method="post" action="/login" autocomplete="on">
          <label for="username">用户名</label>
          <input id="username" name="username" type="text" required maxlength="32" autocomplete="username" autocapitalize="none" spellcheck="false">
          <label for="password">密码</label>
          <input id="password" name="password" type="password" required maxlength="128" autocomplete="current-password">
          <button type="submit">登录</button>
        </form>
        ${privacyBlock()}
        <p class="foot">还没有账号？请向管理员索取邀请码，然后 <a href="/register">注册</a>。</p>
      </div>
    </main>`,
  );
}

export function renderRegisterPage(options: { errorCode?: string | null } = {}): string {
  const error = friendlyError(options.errorCode);
  return layout(
    "注册",
    `<main>
      <div class="card">
        <h1>注册</h1>
        <p class="lead">注册需要管理员发放的邀请码。每个邀请码通常只能使用一次。</p>
        ${error ? `<div class="error" role="alert">${escapeHtml(error)}</div>` : ""}
        <form method="post" action="/register" autocomplete="on">
          <label for="inviteCode">邀请码</label>
          <input id="inviteCode" name="inviteCode" type="text" required maxlength="64" autocomplete="off" autocapitalize="characters" spellcheck="false" placeholder="YX-XXXX-XXXX-XXXX">
          <label for="username">用户名</label>
          <input id="username" name="username" type="text" required maxlength="32" autocomplete="username" autocapitalize="none" spellcheck="false">
          <label for="displayName">怎么称呼你（可不填）</label>
          <input id="displayName" name="displayName" type="text" maxlength="64" autocomplete="nickname">
          <label for="password">密码</label>
          <input id="password" name="password" type="password" required maxlength="128" autocomplete="new-password">
          <p class="foot" style="text-align:left;margin-top:8px">至少 10 位，不要使用姓名、生日或常见密码。</p>
          <button type="submit">创建账号</button>
        </form>
        ${privacyBlock()}
        <p class="foot">已有账号？<a href="/login">去登录</a></p>
      </div>
    </main>`,
  );
}

export function renderPrivacyPage(): string {
  return layout(
    "隐私说明",
    `<main class="wide">
      <div class="card">
        <h1>隐私说明</h1>
        <p class="lead">内测阶段的数据使用说明。请在使用前阅读。</p>
        <pre class="policy">${escapeHtml(PRIVACY_NOTICE_FULL)}</pre>
        <p class="foot"><a href="/login">返回登录</a></p>
      </div>
    </main>`,
  );
}

/** 账号页实例区域（运营控制台 v1）：创建/启动/进入工作台。 */
export interface HomeInstanceView {
  /** none=从未创建；否则为实例状态。 */
  status: "none" | string;
  ready: boolean;
  /** 实例对外完整 URL（含端口），仅 ready 时有意义。 */
  url: string | null;
  host: string | null;
}

function instancePanel(instance: HomeInstanceView): string {
  const statusText: Record<string, string> = {
    none: "尚未创建",
    ready: "运行中",
    idle: "运行中",
    stopped: "已停止（数据保留）",
    failed: "上次启动未完成",
    creating: "正在创建",
    booting: "正在启动",
    starting: "正在启动",
    requested: "排队中",
  };
  const statusLabel = statusText[instance.status] ?? instance.status;
  const running = instance.status === "ready" || instance.status === "idle";
  const inProgress = ["creating", "booting", "starting", "requested"].includes(instance.status);

  const enterButton = running && instance.url
    ? `<a href="${escapeHtml(instance.url)}" id="enter-workbench"><button type="button" style="width:auto;margin-top:0;padding:11px 26px">进入工作台</button></a>`
    : "";
  const startButton = running
    ? ""
    : `<button type="button" id="start-instance" style="width:auto;margin-top:0;padding:11px 26px" ${inProgress ? "disabled" : ""}>${instance.status === "none" ? "创建工作台" : "启动工作台"}</button>
       <form class="inline-form" method="post" action="/instance/ensure" id="start-fallback" style="display:none">
         <button type="submit" style="width:auto;margin-top:0;padding:11px 26px">${instance.status === "none" ? "创建工作台" : "启动工作台"}</button>
       </form>`;
  const waiting = `<p class="lead" id="instance-waiting" style="display:${inProgress ? "block" : "none"};margin-top:14px">
      <span id="instance-progress-dot">⏳</span> 工作台正在准备，通常需要几秒钟到一分钟，请不要关闭页面……</p>`;
  const hint = running
    ? `<p class="lead" style="margin-top:14px">工作台正在运行。一段时间不用会自动休眠，数据不会丢失。</p>`
    : instance.status === "none"
      ? `<p class="lead" style="margin-top:14px">你的专属工作台还没创建。点击按钮创建，首次需要几秒钟。</p>`
      : "";

  return `<div class="card" style="margin-bottom:18px">
    <h1 style="font-size:18px">我的工作台</h1>
    <dl class="meta" style="margin-bottom:8px">
      <dt>状态</dt><dd id="instance-status">${escapeHtml(statusLabel)}</dd>
      ${instance.host ? `<dt>地址</dt><dd id="instance-host">${escapeHtml(instance.host)}</dd>` : ""}
    </dl>
    <div style="display:flex;gap:10px;flex-wrap:wrap;align-items:center">
      ${enterButton}${startButton}
    </div>
    ${waiting}${hint}
    <p class="lead" id="instance-error" style="display:none;color:#a3301a;margin-top:14px"></p>
  </div>`;
}

/** 内联脚本轮询同源实例 API；该页面使用放宽的 ACCOUNT_CSP。 */
const HOME_SCRIPT = `<script>
(function () {
  var startBtn = document.getElementById("start-instance");
  var fallback = document.getElementById("start-fallback");
  var waiting = document.getElementById("instance-waiting");
  var statusEl = document.getElementById("instance-status");
  var errorEl = document.getElementById("instance-error");
  var polling = false;

  function showError(text) {
    if (errorEl) { errorEl.textContent = text; errorEl.style.display = "block"; }
  }
  function setBusy() {
    if (waiting) waiting.style.display = "block";
    if (startBtn) startBtn.disabled = true;
  }
  function refreshSoon() {
    setTimeout(function () { window.location.reload(); }, 1500);
  }
  function poll() {
    if (polling) return;
    polling = true;
    setBusy();
    var attempts = 0;
    var timer = setInterval(function () {
      attempts += 1;
      fetch("/api/instances/me", { credentials: "same-origin" })
        .then(function (res) { return res.json(); })
        .then(function (body) {
          var inst = body && body.instance;
          if (inst && (inst.status === "ready" || inst.status === "idle")) {
            clearInterval(timer);
            window.location.reload();
          } else if (attempts > 60) {
            clearInterval(timer);
            showError("等待超时，请刷新页面重试。");
            polling = false;
          }
        })
        .catch(function () { /* 网络抖动，下一轮重试 */ });
    }, 2000);
  }

  if (startBtn) {
    startBtn.addEventListener("click", function () {
      showError("");
      setBusy();
      fetch("/api/instances/ensure", {
        method: "POST",
        credentials: "same-origin",
        headers: { "content-type": "application/json" },
        body: "{}",
      })
        .then(function (res) {
          if (!res.ok) throw new Error("ensure failed");
          return res.json();
        })
        .then(function () { window.location.reload(); })
        .catch(function () {
          showError("启动没有完成，正在继续等待；若长时间没有反应请刷新页面。");
          poll();
        });
    });
  }
  var initialStatus = statusEl ? statusEl.textContent : "";
  if (/排队|创建|启动/.test(initialStatus)) poll();
})();
</script>`;

const KIND_LABELS: Record<string, string> = {
  consume: "消耗",
  grant_free: "每日免费额度",
  grant_paid: "兑换到账",
  adjust: "管理员调整",
  refund: "退款",
  expire: "额度过期",
};

const SOURCE_LABELS: Record<string, string> = {
  text_token: "文本对话",
  image_count: "生图",
  daily: "每日额度",
  redemption: "兑换码",
  admin: "管理员",
  refund: "退款",
  reconcile: "对账",
};

function fmtCredit(value: number): string {
  const rounded = Math.round(value * 100) / 100;
  return Number.isInteger(rounded) ? String(rounded) : rounded.toFixed(2).replace(/0+$/, "").replace(/\.$/, "");
}

function fmtCreditTime(value: Date): string {
  const shifted = new Date(value.getTime() + 8 * 3600_000);
  return shifted.toISOString().slice(5, 16).replace("T", " ");
}

function creditLedgerRows(entries: LedgerEntryView[]): string {
  if (entries.length === 0) {
    return `<tr><td colspan="4" style="color:var(--muted)">还没有消耗记录。</td></tr>`;
  }
  return entries
    .map((entry) => {
      const label = KIND_LABELS[entry.kind] ?? entry.kind;
      const source = SOURCE_LABELS[entry.source] ?? entry.source;
      const detailParts = [source];
      if (entry.model) detailParts.push(entry.model);
      if (entry.imageCount) detailParts.push(`${entry.imageCount} 张`);
      if (entry.inputTokens || entry.outputTokens) {
        detailParts.push(`${(entry.inputTokens ?? 0) + (entry.outputTokens ?? 0)} tokens`);
      }
      // 消费显示用户价（正数带负号）；发放/调整显示实际入账（付费余额增量）。
      const delta = entry.kind === "consume"
        ? -entry.priceCredits
        : entry.kind === "grant_free"
          ? entry.freeCredits
          : entry.amountCredits;
      const cls = delta >= 0 ? "credit-pos" : "credit-neg";
      const sign = delta > 0 ? "+" : "";
      return `<tr>
        <td><span>${escapeHtml(label)}</span><span style="display:block;color:var(--muted);font-size:11.5px">${escapeHtml(fmtCreditTime(entry.createdAt))}</span></td>
        <td>${escapeHtml(detailParts.join(" · "))}</td>
        <td class="num ${cls}">${sign}${fmtCredit(delta)}</td>
        <td class="num">${entry.kind === "consume" ? `${fmtCredit(entry.freeCredits)} / ${fmtCredit(entry.paidCredits)}` : ""}</td>
      </tr>`;
    })
    .join("");
}

function creditPanel(
  summary: CreditWalletSummary,
  entries: LedgerEntryView[],
  flash: string | null,
): string {
  return `<div class="card" style="margin-bottom:18px">
    <h1 style="font-size:18px">我的消耗</h1>
    <p class="lead" style="margin:4px 0 0">积分用于文本对话与生图。每天 00:00 免费额度补满 ${fmtCredit(summary.dailyFreeCredits)} 积分，当天有效；免费额度用完后扣付费余额。</p>
    ${flash ? `<div class="error" style="margin-top:12px" role="alert">${escapeHtml(flash)}</div>` : ""}
    <div class="credit-grid">
      <div class="cell"><span>可用积分</span><b>${fmtCredit(summary.availableCredits)}</b></div>
      <div class="cell"><span>今日已用</span><b>${fmtCredit(summary.todayConsumedCredits)}</b></div>
      <div class="cell"><span>今日免费额度剩余</span><b>${fmtCredit(summary.freeRemaining)}</b></div>
    </div>
    <p class="lead" style="margin:8px 0 0">
      付费余额 ${fmtCredit(summary.balanceCredits)} 积分${summary.arrearsCredits > 0 ? `；欠费 ${fmtCredit(summary.arrearsCredits)} 积分，请补充后继续使用` : ""}。
      额度将在北京时间 ${escapeHtml(fmtCreditTime(new Date(summary.resetAt)))} 重置。
    </p>
    <form method="post" action="/credits/redeem" style="margin-top:12px">
      <label for="redeemCode">兑换码</label>
      <div class="redeem-row">
        <input id="redeemCode" name="code" maxlength="64" autocomplete="off" autocapitalize="characters" placeholder="YXP-XXXX-XXXX-XXXX-XXXX">
        <button type="submit">兑换</button>
      </div>
    </form>
    <table class="credit-table">
      <thead><tr><th>记录</th><th>类型</th><th class="num">积分变化</th><th class="num">免费 / 付费</th></tr></thead>
      <tbody>${creditLedgerRows(entries)}</tbody>
    </table>
  </div>`;
}

export function renderHomePage(
  user: SessionUser,
  instance: HomeInstanceView,
  credits?: { summary: CreditWalletSummary; entries: LedgerEntryView[]; flash?: string | null } | null,
): string {
  return layout(
    "我的账号",
    `<main class="wide">
      <div class="card" style="margin-bottom:18px">
        <h1>你好，${escapeHtml(user.displayName || user.username)}</h1>
        <dl class="meta">
          <dt>用户名</dt><dd>${escapeHtml(user.username)}</dd>
          <dt>租户编号</dt><dd>${escapeHtml(user.tenantId)}</dd>
          <dt>账号角色</dt><dd>${user.role === "admin" ? "管理员" : "普通用户"}</dd>
        </dl>
        <div style="display:flex;gap:10px;flex-wrap:wrap;align-items:center">
          ${user.role === "admin" ? `<a href="/admin"><button class="link-button" type="button">打开管理台</button></a>` : ""}
          <form class="inline-form" method="post" action="/logout">
            <button class="link-button" type="submit">退出登录</button>
          </form>
          <a href="/account/delete" style="font-size:13px;color:var(--muted)">申请删除账号与数据</a>
        </div>
      </div>
      ${instancePanel(instance)}
      ${credits ? creditPanel(credits.summary, credits.entries, credits.flash ?? null) : ""}
      <div class="notice" style="max-width:760px">
        <strong>隐私提示：</strong>${escapeHtml(PRIVACY_NOTICE_SHORT)}
        <a href="/privacy">查看完整说明</a>
      </div>
    </main>
    ${HOME_SCRIPT}`,
  );
}

export function renderSimplePage(title: string, message: string): string {
  return layout(
    title,
    `<main><div class="card"><h1>${escapeHtml(title)}</h1>
      <p class="lead">${escapeHtml(message)}</p>
      <p class="foot"><a href="/login">返回登录</a></p></div></main>`,
  );
}
