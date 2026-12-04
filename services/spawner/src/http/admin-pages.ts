/**
 * 管理台页面（TASK-3.5 / 运营控制台 v1）。纯服务端渲染、无脚本；视觉沿用
 * plugins/study-material-design 的 Liquid Glass tokens（玻璃卡片 / 柔和玻璃蓝 /
 * 24px 圆角 / 蓝灰分层投影），不引入前端框架。
 *
 * v1 结构：四个板块共用一套导航——
 *   /admin            用户管理（列表/停用/启用/删除）
 *   /admin/invites    邀请码（生成/列表/撤销）
 *   /admin/instances  实例监控（运行中实例/内存/闲置/强制回收）
 *   /admin/usage      用量面板（每用户当日+累计，全局汇总）
 */

import type { SessionUser } from "../auth/sessions.ts";
import type { PlatformModelRow, PlatformPluginRow } from "../platform/types.ts";
import type { AdminInstanceView, AdminInviteView, AdminUserView, UsageTotals } from "../admin/service.ts";
import type { CreatedInvite } from "../auth/invites.ts";
import type { UserUsageRow } from "../admin/stats.ts";
import type {
  AdminCreditWalletView,
  CreditPricingView,
  CreditSettingsView,
  CreditTotals,
  CreatedRedemptionBatch,
  LedgerEntryView,
  ReconcileMismatch,
  RedemptionView,
} from "../credits/service.ts";
import { escapeHtml } from "./pages.ts";

/** 与 study-material-design `[data-study-shell]` 对齐的关键 token。 */
const GLASS_CSS = `
  :root {
    --st-accent:#a8c5ee; --st-accent-strong:#8fb4e8; --st-accent-deep:#6a9be0;
    --st-accent-soft:#eaf1fb; --st-accent-text:#4a6fa5; --st-accent-ink:#1d1d1f;
    --st-glass-fill:linear-gradient(180deg, rgba(255,255,255,.84), rgba(255,255,255,.58));
    --st-glass-fill-soft:linear-gradient(180deg, rgba(255,255,255,.74), rgba(255,255,255,.46));
    --st-glass-edge:rgba(255,255,255,.85); --st-glass-border:rgba(31,45,70,.08);
    --st-glass-hi:inset 0 1px 0 rgba(255,255,255,.92);
    --st-glass-lo:inset 0 -1px 0 rgba(84,116,166,.12);
    --st-shadow-sm:0 1px 2px rgba(56,84,130,.08), 0 8px 20px -14px rgba(70,110,170,.28);
    --st-shadow:0 1px 2px rgba(56,84,130,.12), 0 10px 24px -12px rgba(70,110,170,.26), 0 20px 40px -28px rgba(90,130,190,.36);
    --st-text:#1d1d1f; --st-sub:#6e6e73; --st-line:#e3e6ec; --st-green:#1d8a4e; --st-green-soft:#e9f8ef;
    --st-red:#a3301a; --st-red-soft:#fff3f0;
  }
  * { box-sizing:border-box; }
  body {
    margin:0; min-height:100vh; color:var(--st-text);
    font-family:"PingFang SC","SF Pro SC","HarmonyOS Sans SC","Source Han Sans SC","Microsoft YaHei",system-ui,sans-serif;
    background:
      radial-gradient(120% 60% at 12% 0%, rgba(168,197,238,.34), transparent 62%),
      radial-gradient(90% 50% at 100% 10%, rgba(143,180,232,.18), transparent 60%),
      linear-gradient(180deg,#f8fafd 0%,#eef2f9 58%,#e9eef6 100%);
    background-attachment:fixed;
  }
  .wrap { max-width:1120px; margin:0 auto; padding:28px 22px 56px; }
  header.top { display:flex; align-items:center; justify-content:space-between; gap:16px; margin-bottom:14px; }
  .brand { display:flex; align-items:baseline; gap:10px; }
  .brand b { font-size:21px; letter-spacing:-.4px; }
  .brand span { color:var(--st-sub); font-size:13px; }
  .who { display:flex; align-items:center; gap:12px; color:var(--st-sub); font-size:13px; }
  nav.tabs { display:flex; gap:8px; margin:0 0 18px; flex-wrap:wrap; }
  nav.tabs a {
    padding:8px 16px; border-radius:999px; font-size:13.5px; font-weight:600; text-decoration:none;
    color:var(--st-sub); background:rgba(255,255,255,.5); border:1px solid var(--st-glass-border);
  }
  nav.tabs a.active {
    color:var(--st-accent-ink); background:linear-gradient(180deg,#c6daf5 0%,#a8c5ee 52%,#9abcea 100%);
    border-color:rgba(255,255,255,.62); box-shadow:var(--st-shadow-sm), var(--st-glass-hi);
  }
  .glass {
    background:var(--st-glass-fill); border:1px solid var(--st-glass-edge); border-radius:24px;
    box-shadow:var(--st-shadow), var(--st-glass-hi), var(--st-glass-lo);
    -webkit-backdrop-filter:blur(18px) saturate(1.3); backdrop-filter:blur(18px) saturate(1.3);
  }
  .card { padding:22px; }
  h1 { font-size:23px; letter-spacing:-.5px; margin:0 0 6px; }
  h2 { font-size:16px; letter-spacing:-.2px; margin:0 0 12px; }
  .muted { color:var(--st-sub); font-size:13px; }
  .stats { display:grid; grid-template-columns:repeat(3,1fr); gap:14px; margin:18px 0; }
  .stats.six { grid-template-columns:repeat(3,1fr); }
  .stat { padding:16px 18px; border-radius:20px; }
  .stat b { display:block; font-size:26px; letter-spacing:-.6px; margin-top:4px; }
  .stat b small { font-size:13px; font-weight:500; color:var(--st-sub); letter-spacing:0; }
  .grid { display:grid; grid-template-columns:340px 1fr; gap:18px; align-items:start; }
  label { display:block; font-size:12.5px; font-weight:600; margin:12px 0 5px; color:#3c3c43; }
  input {
    width:100%; padding:10px 12px; font-size:14px; color:var(--st-text);
    border:1px solid var(--st-glass-border); border-radius:11px; background:rgba(255,255,255,.72);
    box-shadow:inset 0 1px 2px rgba(45,65,100,.06);
  }
  input:focus { outline:2px solid rgba(143,180,232,.72); outline-offset:1px; border-color:transparent; }
  button {
    font:inherit; cursor:pointer; border-radius:12px; border:1px solid var(--st-glass-border);
    padding:9px 15px; font-size:13.5px; font-weight:600; color:var(--st-text);
    background:var(--st-glass-fill-soft); box-shadow:var(--st-glass-hi);
  }
  button:hover { border-color:rgba(143,180,232,.55); box-shadow:var(--st-shadow-sm), var(--st-glass-hi); }
  button.primary {
    color:var(--st-accent-ink); border-color:rgba(255,255,255,.62);
    background:linear-gradient(180deg,#c6daf5 0%,#a8c5ee 52%,#9abcea 100%);
  }
  button.danger { color:var(--st-red); background:var(--st-red-soft); border-color:#f3c4b8; }
  button.small { padding:6px 11px; font-size:12.5px; border-radius:10px; }
  .inline { display:inline; }
  .invite-code {
    margin-top:14px; padding:14px; border-radius:14px; background:var(--st-accent-soft);
    border:1px solid rgba(143,180,232,.35); word-break:break-all;
    font-family:ui-monospace,SFMono-Regular,Menlo,monospace; font-size:15px; font-weight:700;
  }
  .flash { margin:0 0 16px; padding:11px 14px; border-radius:12px; font-size:13.5px; }
  .flash.ok { background:var(--st-green-soft); color:var(--st-green); border:1px solid #bfe6cd; }
  .flash.err { background:var(--st-red-soft); color:var(--st-red); border:1px solid #f3c4b8; }
  table { width:100%; border-collapse:separate; border-spacing:0 8px; }
  th { text-align:left; font-size:12px; font-weight:600; color:var(--st-sub); padding:0 12px 2px; white-space:nowrap; }
  td { padding:12px; background:rgba(255,255,255,.62); border-top:1px solid rgba(255,255,255,.8);
       border-bottom:1px solid rgba(31,45,70,.05); font-size:13.5px; vertical-align:middle; }
  tr td:first-child { border-radius:14px 0 0 14px; border-left:1px solid rgba(255,255,255,.8); }
  tr td:last-child { border-radius:0 14px 14px 0; border-right:1px solid rgba(255,255,255,.8); }
  .uname { font-weight:600; }
  .sub { display:block; color:var(--st-sub); font-size:12px; margin-top:2px; }
  .t-time { white-space:nowrap; }
  .num { font-variant-numeric:tabular-nums; white-space:nowrap; }
  .pill { display:inline-block; padding:3px 9px; border-radius:999px; font-size:12px; font-weight:600; white-space:nowrap; }
  .pill.ok { background:var(--st-green-soft); color:var(--st-green); }
  .pill.off { background:#f1f2f5; color:#6e6e73; }
  .pill.mock { background:var(--st-accent-soft); color:var(--st-accent-text); font-weight:500; }
  .pill.warn { background:#fff6e5; color:#8a5a00; }
  .row-actions { display:flex; gap:6px; flex-wrap:wrap; justify-content:flex-end; }
  .warnbox { padding:16px 18px; border-radius:16px; background:var(--st-red-soft); border:1px solid #f3c4b8; color:#7d2a18; font-size:14px; line-height:1.7; }
  .confirm-actions { display:flex; gap:10px; margin-top:18px; }
  a { color:var(--st-accent-deep); }
  a.linkish { display:inline-block; padding:9px 15px; border-radius:12px; text-decoration:none;
    font-size:13.5px; font-weight:600; color:var(--st-text); background:var(--st-glass-fill-soft);
    border:1px solid var(--st-glass-border); box-shadow:var(--st-glass-hi); }
  .table-scroll { overflow-x:auto; }
  @media (max-width:900px) { .grid { grid-template-columns:1fr; } .stats, .stats.six { grid-template-columns:1fr; } }
  @media (max-width:720px) {
    .wrap { padding:18px 14px 40px; }
    table, thead, tbody, tr, td, th { display:block; }
    thead { display:none; }
    tr { margin-bottom:12px; }
    td { border-radius:14px !important; border:1px solid rgba(255,255,255,.8); }
    .row-actions { justify-content:flex-start; }
  }
`;

export type AdminTab = "users" | "invites" | "instances" | "usage" | "credits" | "models" | "plugins" | "none";

function layout(title: string, body: string, tab: AdminTab = "none"): string {
  const tabs: Array<[AdminTab, string, string]> = [
    ["users", "用户", "/admin"],
    ["invites", "邀请码", "/admin/invites"],
    ["instances", "实例", "/admin/instances"],
    ["usage", "用量", "/admin/usage"],
    ["credits", "积分与定价", "/admin/credits"],
    ["models", "模型", "/admin/models"],
    ["plugins", "插件", "/admin/plugins"],
  ];
  const nav = tab === "none" ? "" : `<nav class="tabs">${tabs
    .map(([key, label, href]) => `<a href="${href}" class="${key === tab ? "active" : ""}">${label}</a>`)
    .join("")}</nav>`;
  return `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex, nofollow">
<title>${escapeHtml(title)} · 研学实践宝</title>
<style>${GLASS_CSS}</style>
</head>
<body>
<div class="wrap">
  <header class="top">
    <div class="brand"><b>研学实践宝</b><span>管理台</span></div>
    <div class="who">
      <span>管理员</span>
      <a href="/">返回账号页</a>
      <form class="inline" method="post" action="/logout"><button class="small" type="submit">退出登录</button></form>
    </div>
  </header>
  ${nav}
  ${body}
</div>
</body>
</html>`;
}

function fmtTime(value: Date | null): string {
  if (!value) return "—";
  return value.toISOString().slice(0, 16).replace("T", " ");
}

function fmtBytes(bytes: number | null): string {
  if (bytes === null) return "—";
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 ** 2) return `${(bytes / 1024).toFixed(0)} KiB`;
  if (bytes < 1024 ** 3) return `${(bytes / 1024 ** 2).toFixed(0)} MiB`;
  return `${(bytes / 1024 ** 3).toFixed(2)} GiB`;
}

function fmtIdle(ms: number): string {
  const minutes = Math.floor(ms / 60_000);
  if (minutes < 1) return "刚刚活跃";
  if (minutes < 60) return `${minutes} 分钟`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours} 小时 ${minutes % 60} 分`;
  return `${Math.floor(hours / 24)} 天 ${hours % 24} 小时`;
}

function fmtInt(value: number | null): string {
  if (value === null) return `<span class="pill warn">不可用</span>`;
  return `<span class="num">${value.toLocaleString("en-US")}</span>`;
}

function fmtCny(value: number | null, mock: boolean): string {
  if (value === null) return `<span class="pill warn">不可用</span>`;
  const tag = mock ? ` <span class="pill mock">示例</span>` : "";
  return `<span class="num">¥${value.toFixed(2)}</span>${tag}`;
}

function usageCell(view: AdminUserView): string {
  if (view.stats && view.stats.todaySpendCny !== null) {
    return fmtCny(view.stats.todaySpendCny, view.usage.source === "mock");
  }
  const usage = view.usage;
  if (usage.spendCny === null) return `<span class="pill warn">不可用</span>`;
  const tag = usage.source === "mock" ? ` <span class="pill mock">示例</span>` : "";
  return `¥${usage.spendCny.toFixed(2)}${tag}`;
}

function instanceCell(view: AdminUserView): string {
  if (!view.instanceStatus) return `<span class="muted">未创建</span>`;
  const running = view.instanceStatus === "ready" || view.instanceStatus === "idle";
  return `<span class="pill ${running ? "ok" : "off"}">${escapeHtml(view.instanceStatus)}</span>`;
}

function userRows(users: AdminUserView[]): string {
  return users
    .map((view) => {
      const isAdmin = view.role === "admin";
      const actions = isAdmin
        ? `<span class="muted">管理员账号</span>`
        : `<div class="row-actions">
             <form class="inline" method="post" action="/admin/users/${encodeURIComponent(view.id)}/${view.status === "active" ? "disable" : "enable"}">
               <button class="small" type="submit">${view.status === "active" ? "停用" : "恢复"}</button>
             </form>
             <a href="/admin/users/${encodeURIComponent(view.id)}/delete"><button class="small danger" type="button">删除数据</button></a>
           </div>`;
      return `<tr>
        <td><span class="uname">${escapeHtml(view.username)}</span><span class="sub">${escapeHtml(view.displayName ?? "未填写称呼")}</span></td>
        <td><span class="pill ${isAdmin ? "warn" : "off"}">${isAdmin ? "管理员" : "用户"}</span><span class="sub">${escapeHtml(view.tenantId ?? "—")}</span></td>
        <td><span class="pill ${view.status === "active" ? "ok" : "off"}">${view.status === "active" ? "启用" : "已停用"}</span></td>
        <td>${instanceCell(view)}</td>
        <td>${usageCell(view)}</td>
        <td><span class="sub t-time">注册 ${fmtTime(view.createdAt)}<br>最近登录 ${fmtTime(view.lastLoginAt)}</span></td>
        <td>${actions}</td>
      </tr>`;
    })
    .join("");
}

export interface AdminPageOptions {
  users: AdminUserView[];
  flash?: { kind: "ok" | "err"; text: string } | null;
  totalUsers: number;
  liveInstances: number;
}

/** /admin 用户管理主页。 */
export function renderAdminPage(options: AdminPageOptions): string {
  return layout(
    "管理台",
    `<h1>用户管理</h1>
     <p class="muted">账号、实例状态与当日花费。停用立即踢下线并停止实例；删除会移除数据卷、吊销密钥并保留脱敏审计。</p>
     ${options.flash ? `<div class="flash ${options.flash.kind}">${escapeHtml(options.flash.text)}</div>` : ""}
     <div class="stats">
       <div class="stat glass"><span class="muted">账号总数</span><b>${options.totalUsers}</b></div>
       <div class="stat glass"><span class="muted">运行中的实例</span><b>${options.liveInstances}</b></div>
       <div class="stat glass"><span class="muted">邀请码与用量</span><b><small><a href="/admin/invites">邀请码</a> · <a href="/admin/usage">用量面板</a></small></b></div>
     </div>
     <section class="glass card">
       <h2>用户列表</h2>
       <div class="table-scroll">
       <table>
         <thead><tr><th>用户</th><th>角色 / 租户</th><th>账号</th><th>实例</th><th>今日花费</th><th>时间</th><th style="text-align:right">操作</th></tr></thead>
         <tbody>${userRows(options.users)}</tbody>
       </table>
       </div>
     </section>`,
    "users",
  );
}

// ── 邀请码 ──────────────────────────────────────────────────────

function inviteStatePill(view: AdminInviteView): string {
  const map: Record<AdminInviteView["state"], [string, string]> = {
    active: ["ok", "可使用"],
    exhausted: ["off", "已用完"],
    expired: ["off", "已过期"],
    revoked: ["off", "已撤销"],
  };
  const [kind, label] = map[view.state];
  return `<span class="pill ${kind}">${label}</span>`;
}

function inviteRows(invites: AdminInviteView[]): string {
  if (invites.length === 0) {
    return `<tr><td colspan="6"><span class="muted">还没有生成过邀请码。</span></td></tr>`;
  }
  return invites
    .map((view) => {
      const revoke = view.state === "active"
        ? `<form class="inline" method="post" action="/admin/invites/${encodeURIComponent(view.id)}/revoke">
             <button class="small danger" type="submit">撤销</button>
           </form>`
        : `<span class="muted">—</span>`;
      return `<tr>
        <td><span class="uname">尾号 ${escapeHtml(view.codeHint)}</span><span class="sub">${escapeHtml(view.note ?? "无备注")}</span></td>
        <td><span class="num">${view.usedCount} / ${view.maxUses}</span></td>
        <td>${inviteStatePill(view)}</td>
        <td><span class="sub">${view.usedByUsername ? `最近使用：${escapeHtml(view.usedByUsername)}` : "尚未使用"}</span></td>
        <td><span class="sub t-time">创建 ${fmtTime(view.createdAt)}<br>到期 ${fmtTime(view.expiresAt)}</span></td>
        <td style="text-align:right">${revoke}</td>
      </tr>`;
    })
    .join("");
}

export interface AdminInvitesPageOptions {
  invites: AdminInviteView[];
  invite?: CreatedInvite | null;
  flash?: { kind: "ok" | "err"; text: string } | null;
}

export function renderAdminInvitesPage(options: AdminInvitesPageOptions): string {
  return layout(
    "邀请码",
    `<h1>邀请码</h1>
     <p class="muted">邀请码只在生成后显示一次，请立刻记录。撤销立即生效，已用掉的名额不受影响。</p>
     ${options.flash ? `<div class="flash ${options.flash.kind}">${escapeHtml(options.flash.text)}</div>` : ""}
     <div class="grid">
       <section class="glass card">
         <h2>生成邀请码</h2>
         <p class="muted">留空备注不会写入审计。</p>
         <form method="post" action="/admin/invites">
           <label for="note">备注（仅自己看，可不填）</label>
           <input id="note" name="note" maxlength="120" autocomplete="off">
           <label for="maxUses">可用次数</label>
           <input id="maxUses" name="maxUses" type="number" min="1" max="50" value="1">
           <label for="expiresDays">有效期（天）</label>
           <input id="expiresDays" name="expiresDays" type="number" min="1" max="365" value="7">
           <button class="primary" type="submit" style="margin-top:16px;width:100%">生成</button>
         </form>
         ${options.invite ? `<div class="invite-code">${escapeHtml(options.invite.code)}</div>
           <p class="muted" style="margin-top:8px">可用 ${options.invite.maxUses} 次 · 到期 ${options.invite.expiresAt ? fmtTime(options.invite.expiresAt) : "不限"}</p>` : ""}
       </section>
       <section class="glass card">
         <h2>邀请码列表</h2>
         <div class="table-scroll">
         <table>
           <thead><tr><th>邀请码</th><th>已用/次数</th><th>状态</th><th>使用</th><th>时间</th><th style="text-align:right">操作</th></tr></thead>
           <tbody>${inviteRows(options.invites)}</tbody>
         </table>
         </div>
       </section>
     </div>`,
    "invites",
  );
}

// ── 实例监控 ────────────────────────────────────────────────────

function instanceRows(instances: AdminInstanceView[]): string {
  if (instances.length === 0) {
    return `<tr><td colspan="7"><span class="muted">当前没有运行中的实例。</span></td></tr>`;
  }
  return instances
    .map((view) => {
      const who = view.prewarm
        ? `<span class="pill mock">预热池</span>`
        : `<span class="uname">${escapeHtml(view.username ?? "未知用户")}</span><span class="sub">${escapeHtml(view.tenantId ?? "")}</span>`;
      const running = view.status === "ready" || view.status === "idle";
      return `<tr>
        <td>${who}</td>
        <td><span class="pill ${running ? "ok" : "off"}">${escapeHtml(view.status)}</span><span class="sub">${escapeHtml(view.host ?? "")}</span></td>
        <td><span class="sub t-time">${fmtTime(view.createdAt)}</span></td>
        <td><span class="num">${fmtIdle(view.idleMs)}</span>${view.activeConnections > 0 ? `<span class="sub">${view.activeConnections} 个活跃连接</span>` : ""}</td>
        <td><span class="num">${fmtBytes(view.memoryBytes)}</span></td>
        <td><span class="sub">${escapeHtml(view.id)}</span></td>
        <td style="text-align:right">
          <form class="inline" method="post" action="/admin/instances/${encodeURIComponent(view.id)}/reclaim">
            <button class="small danger" type="submit">${view.prewarm ? "销毁" : "强制回收"}</button>
          </form>
        </td>
      </tr>`;
    })
    .join("");
}

export function renderAdminInstancesPage(options: {
  instances: AdminInstanceView[];
  flash?: { kind: "ok" | "err"; text: string } | null;
}): string {
  return layout(
    "实例监控",
    `<h1>实例监控</h1>
     <p class="muted">运行中的工作台实例。强制回收立即停止实例并释放内存，用户数据保留——下次访问自动重启。预热池实例销毁后自动补齐。</p>
     ${options.flash ? `<div class="flash ${options.flash.kind}">${escapeHtml(options.flash.text)}</div>` : ""}
     <section class="glass card">
       <h2>运行中的实例（${options.instances.length}）</h2>
       <div class="table-scroll">
       <table>
         <thead><tr><th>用户</th><th>状态 / 地址</th><th>创建时间</th><th>闲置时长</th><th>内存占用</th><th>实例编号</th><th style="text-align:right">操作</th></tr></thead>
         <tbody>${instanceRows(options.instances)}</tbody>
       </table>
       </div>
     </section>`,
    "instances",
  );
}

// ── 用量面板 ────────────────────────────────────────────────────

function usageStat(row: UserUsageRow | null, key: keyof UserUsageRow, mock: boolean): string {
  if (!row || row[key] === null) return `<span class="pill warn">不可用</span>`;
  const value = row[key]!;
  if (key === "todaySpendCny" || key === "totalSpendCny") return fmtCny(value, mock);
  return fmtInt(value);
}

function usageRows(rows: AdminUserView[], mock: boolean): string {
  return rows
    .map((view) => `<tr>
      <td><span class="uname">${escapeHtml(view.username)}</span><span class="sub">${escapeHtml(view.displayName ?? "")}</span></td>
      <td>${usageStat(view.stats, "todaySpendCny", mock)}</td>
      <td>${usageStat(view.stats, "todayTokens", mock)}</td>
      <td>${usageStat(view.stats, "todayImages", mock)}</td>
      <td>${usageStat(view.stats, "totalSpendCny", mock)}</td>
      <td>${usageStat(view.stats, "totalTokens", mock)}</td>
      <td>${usageStat(view.stats, "totalImages", mock)}</td>
    </tr>`)
    .join("");
}

export function renderAdminUsagePage(options: {
  rows: AdminUserView[];
  totals: UsageTotals;
  /** LiteLLM 原生 Dashboard 的地址（管理员会话门后）；空则不展示入口。 */
  litellmUiUrl?: string | null;
  flash?: { kind: "ok" | "err"; text: string } | null;
}): string {
  const totals = options.totals;
  const mock = totals.mock;
  const partialNote = totals.partial
    ? `<p class="muted">标记「不可用」的列是该数据源读不到（未配置或连接失败），不是 0；汇总是可用部分的如实相加。</p>`
    : "";
  const mockNote = mock
    ? `<p class="muted">当前是 mock 网关模式，数字为按账号派生的确定性示例值（标「示例」），不是真实账单。</p>`
    : "";
  const uiLink = options.litellmUiUrl
    ? `<p><a href="${escapeHtml(options.litellmUiUrl)}" target="_blank" rel="noopener noreferrer"><button class="small" type="button">打开模型网关 Dashboard ↗</button></a>
       <span class="muted" style="margin-left:10px">模型接入、密钥、消耗曲线与延迟（需管理员登录，另有一次模型网关自身登录）。</span></p>`
    : "";
  return layout(
    "用量面板",
    `<h1>用量面板</h1>
     <p class="muted">文本 token 来自 LiteLLM 账本，生图张数来自生图配额计数；当日按北京时间自然日切分。花费按固定汇率折算人民币。</p>
     ${uiLink}
     ${mockNote}${partialNote}
     ${options.flash ? `<div class="flash ${options.flash.kind}">${escapeHtml(options.flash.text)}</div>` : ""}
     <div class="stats six">
       <div class="stat glass"><span class="muted">今日花费合计</span><b>${totals.todaySpendCny === null ? "—" : `¥${totals.todaySpendCny.toFixed(2)}`}</b></div>
       <div class="stat glass"><span class="muted">今日文本 token</span><b>${totals.todayTokens === null ? "—" : totals.todayTokens.toLocaleString("en-US")}</b></div>
       <div class="stat glass"><span class="muted">今日生图张数</span><b>${totals.todayImages === null ? "—" : totals.todayImages}</b></div>
       <div class="stat glass"><span class="muted">累计花费</span><b>${totals.totalSpendCny === null ? "—" : `¥${totals.totalSpendCny.toFixed(2)}`}</b></div>
       <div class="stat glass"><span class="muted">累计文本 token</span><b>${totals.totalTokens === null ? "—" : totals.totalTokens.toLocaleString("en-US")}</b></div>
       <div class="stat glass"><span class="muted">累计生图张数</span><b>${totals.totalImages === null ? "—" : totals.totalImages}</b></div>
     </div>
     <section class="glass card">
       <h2>每用户用量</h2>
       <div class="table-scroll">
       <table>
         <thead><tr><th>用户</th><th>今日花费</th><th>今日 token</th><th>今日生图</th><th>累计花费</th><th>累计 token</th><th>累计生图</th></tr></thead>
         <tbody>${usageRows(options.rows, mock)}</tbody>
       </table>
       </div>
     </section>`,
    "usage",
  );
}

// ── 模型管理（2026-12-04） ───────────────────────────────────────

export function renderAdminModelsPage(options: {
  models: PlatformModelRow[];
  builtinText: string[];
  builtinImage: string[];
  /** 最近一次发布/刷新实例的结果，如实展示。 */
  publishNote?: string | null;
  flash?: { kind: "ok" | "err"; text: string } | null;
}): string {
  const builtins = [
    ...options.builtinText.map((id) => ({ id, kind: "文本" })),
    ...options.builtinImage.map((id) => ({ id, kind: "生图" })),
  ]
    .map(
      (row) => `<tr>
        <td><span class="uname">${escapeHtml(row.id)}</span></td>
        <td><span class="pill off">${row.kind}</span></td>
        <td><span class="pill ok">内置</span></td>
        <td><span class="muted">镜像网关配置（deploy/gateway/litellm-config.yaml）</span></td>
        <td></td>
      </tr>`,
    )
    .join("");

  const added = options.models
    .map(
      (row) => `<tr>
        <td><span class="uname">${escapeHtml(row.model_name)}</span><span class="sub">上游 ${escapeHtml(row.upstream_model)}</span></td>
        <td><span class="pill ${row.kind === "image" ? "warn" : "off"}">${row.kind === "image" ? "生图" : "文本"}</span></td>
        <td><span class="pill ${row.enabled ? "ok" : "off"}">${row.enabled ? "已启用" : "已停用"}</span></td>
        <td><span class="sub">¥${row.display_price_cny}${row.display_price_unit === "per_image" ? " / 张" : " / 百万 token"}</span><span class="sub">${escapeHtml(row.api_base)}</span></td>
        <td><div class="row-actions">
          <form class="inline" method="post" action="/admin/models/${encodeURIComponent(row.id)}/delete">
            <button class="small danger" type="submit">删除</button>
          </form>
        </div></td>
      </tr>`,
    )
    .join("");

  return layout(
    "模型管理",
    `<h1>模型管理</h1>
     <p class="muted">在这里添加的模型会写进模型网关（无需重启），并同步到所有用户工作台的模型下拉框。用户不能自己配置模型。密钥只保存在服务器 /etc/yx 下的 0400 文件里，不进数据库明文、不进浏览器。</p>
     ${options.flash ? `<div class="flash ${options.flash.kind}">${escapeHtml(options.flash.text)}</div>` : ""}
     ${options.publishNote ? `<div class="flash ok">${escapeHtml(options.publishNote)}</div>` : ""}
     <div class="grid">
       <section class="glass card">
         <h2>添加模型</h2>
         <form method="post" action="/admin/models">
           <label for="modelName">模型名（用户看到的名字）</label>
           <input id="modelName" name="modelName" required placeholder="例如 yx-gpt-4o-mini">
           <label for="kind">类型</label>
           <select id="kind" name="kind" style="width:100%;padding:10px 12px;border-radius:11px;border:1px solid var(--st-glass-border);background:rgba(255,255,255,.72)">
             <option value="text">文本（对话）</option>
             <option value="image">生图</option>
           </select>
           <label for="upstreamModel">上游模型名（渠道实际模型，留空等于模型名）</label>
           <input id="upstreamModel" name="upstreamModel" placeholder="例如 gpt-4o-mini">
           <label for="apiBase">渠道地址 baseURL</label>
           <input id="apiBase" name="apiBase" required placeholder="https://api.example.com/v1">
           <label for="apiKey">渠道密钥（只写入服务器 0400 文件）</label>
           <input id="apiKey" name="apiKey" type="password" required autocomplete="new-password">
           <label for="displayPrice">单价（文本：元/百万 token，取输入输出同价；生图：元/张）</label>
           <input id="displayPrice" name="displayPrice" required inputmode="decimal" placeholder="例如 1.00">
           <label for="inputPrice">文本输入单价（元/百万 token，可选，填了覆盖上面的同价）</label>
           <input id="inputPrice" name="inputPrice" inputmode="decimal" placeholder="可选">
           <label for="outputPrice">文本输出单价（元/百万 token，可选）</label>
           <input id="outputPrice" name="outputPrice" inputmode="decimal" placeholder="可选">
           <label for="contextWindow">上下文窗口（token，可选）</label>
           <input id="contextWindow" name="contextWindow" inputmode="numeric" placeholder="默认 128000">
           <label for="maxTokens">最大输出（token，可选）</label>
           <input id="maxTokens" name="maxTokens" inputmode="numeric" placeholder="默认 8192">
           <p class="muted">保存后会立即写入模型网关，并滚动重启当前在线的工作台实例，让新模型出现在所有用户的下拉框里。</p>
           <button class="primary" type="submit">添加并发布</button>
         </form>
       </section>
       <section class="glass card">
         <h2>全部模型</h2>
         <form method="post" action="/admin/models/republish" style="margin:0 0 10px">
           <button class="small" type="submit">重新发布配置（重试同步密钥与实例）</button>
         </form>
         <div class="table-scroll">
         <table>
           <thead><tr><th>模型</th><th>类型</th><th>来源</th><th>说明</th><th style="text-align:right">操作</th></tr></thead>
           <tbody>${builtins}${added}</tbody>
         </table>
         </div>
       </section>
     </div>`,
    "models",
  );
}

// ── 插件管理（2026-12-04） ───────────────────────────────────────

export function renderAdminPluginsPage(options: {
  plugins: PlatformPluginRow[];
  flash?: { kind: "ok" | "err"; text: string } | null;
  publishNote?: string | null;
}): string {
  const rows = options.plugins
    .map(
      (row) => `<tr>
        <td><span class="uname">${escapeHtml(row.package_name)}</span><span class="sub">${escapeHtml(row.version)}</span></td>
        <td><span class="pill ${row.enabled ? "ok" : "off"}">${row.enabled ? "已启用" : "已停用"}</span></td>
        <td><span class="sub t-time">${fmtTime(row.created_at)}</span></td>
        <td><div class="row-actions">
          <form class="inline" method="post" action="/admin/plugins/${encodeURIComponent(row.id)}/${row.enabled ? "disable" : "enable"}">
            <button class="small" type="submit">${row.enabled ? "停用" : "启用"}</button>
          </form>
          <form class="inline" method="post" action="/admin/plugins/${encodeURIComponent(row.id)}/delete">
            <button class="small danger" type="submit">删除</button>
          </form>
        </div></td>
      </tr>`,
    )
    .join("");
  return layout(
    "插件管理",
    `<h1>插件管理</h1>
     <p class="muted">插件包沿用 dsh 插件体系（<code>npm pack</code> 生成的 .tgz，包内 package.json 需带 dsh.bundle）。上传并启用后会分发到所有用户实例，用户不能自己安装或卸载插件。</p>
     ${options.flash ? `<div class="flash ${options.flash.kind}">${escapeHtml(options.flash.text)}</div>` : ""}
     ${options.publishNote ? `<div class="flash ok">${escapeHtml(options.publishNote)}</div>` : ""}
     <div class="grid">
       <section class="glass card">
         <h2>上传插件</h2>
         <form method="post" action="/admin/plugins" enctype="multipart/form-data">
           <label for="package">插件包（.tgz）</label>
           <input id="package" name="package" type="file" accept=".tgz,.tar.gz,application/gzip" required>
           <p class="muted">包名与版本从包内 package.json 读取；同名插件请先删除旧版本。单个包不超过 20 MB。</p>
           <button class="primary" type="submit">上传并发布</button>
         </form>
       </section>
       <section class="glass card">
         <h2>已上传插件（${options.plugins.length}）</h2>
         ${options.plugins.length === 0 ? `<p class="muted">还没有上传插件。</p>` : `<div class="table-scroll"><table>
           <thead><tr><th>插件</th><th>状态</th><th>上传时间</th><th style="text-align:right">操作</th></tr></thead>
           <tbody>${rows}</tbody>
         </table></div>`}
       </section>
     </div>`,
    "plugins",
  );
}

// ── 积分与定价（薄积分层 v1） ───────────────────────────────────

function fmtCredits(value: number): string {
  const rounded = Math.round(value * 100) / 100;
  return Number.isInteger(rounded) ? String(rounded) : rounded.toFixed(2).replace(/0+$/, "").replace(/\.$/, "");
}

function fmtCnyExact(value: number): string {
  return `¥${value.toFixed(4).replace(/0+$/, "").replace(/\.$/, "")}`;
}

function syncBadge(settings: CreditSettingsView): string {
  const map: Record<string, [string, string]> = {
    not_configured: ["off", "未配置双写"],
    staged: ["warn", "待写入"],
    written: ["warn", "已写入磁盘，待重启生效"],
    applied: ["ok", "网关已应用"],
    failed: ["off", "同步失败"],
  };
  const [kind, label] = map[settings.litellmSyncStatus] ?? ["off", settings.litellmSyncStatus];
  return `<span class="pill ${kind}">${escapeHtml(label)}</span>`;
}

function walletTable(wallets: AdminCreditWalletView[]): string {
  if (wallets.length === 0) {
    return `<tr><td colspan="7"><span class="muted">还没有用户钱包（每日任务会自动创建）。</span></td></tr>`;
  }
  return wallets
    .map((wallet) => `<tr>
      <td><span class="uname">${escapeHtml(wallet.username ?? "已删除用户")}</span><span class="sub">${escapeHtml(wallet.displayName ?? "")}</span></td>
      <td class="num">${fmtCredits(wallet.availableCredits)}</td>
      <td class="num">${fmtCredits(wallet.balanceCredits)}</td>
      <td class="num">${fmtCredits(wallet.freeRemaining)}</td>
      <td class="num">${wallet.arrearsCredits > 0 ? `<span class="pill warn">欠费 ${fmtCredits(wallet.arrearsCredits)}</span>` : "0"}</td>
      <td class="num">${fmtCredits(wallet.todayConsumedCredits)}</td>
      <td class="num">${fmtCnyExact(wallet.todayCostCny)}</td>
    </tr>`)
    .join("");
}

function adminLedgerRows(entries: LedgerEntryView[]): string {
  if (entries.length === 0) return `<tr><td colspan="8"><span class="muted">还没有流水。</span></td></tr>`;
  return entries
    .map((entry) => `<tr>
      <td><span class="sub t-time">${fmtTime(entry.createdAt)}</span></td>
      <td>${escapeHtml(entry.kind)}<span class="sub">${escapeHtml(entry.source)}</span></td>
      <td class="num">${fmtCredits(entry.priceCredits)}</td>
      <td class="num">${fmtCnyExact(entry.costCny ?? 0)}</td>
      <td class="num">${fmtCredits(entry.freeCredits)}</td>
      <td class="num">${fmtCredits(entry.paidCredits)}</td>
      <td class="num">${entry.uncoveredCredits > 0 ? `<span class="pill warn">${fmtCredits(entry.uncoveredCredits)}</span>` : "0"}</td>
      <td><span class="sub">${escapeHtml(entry.model ?? "—")}${entry.imageCount ? ` · ${entry.imageCount} 张` : ""}${entry.inputTokens || entry.outputTokens ? ` · ${(entry.inputTokens ?? 0) + (entry.outputTokens ?? 0)} tok` : ""}</span></td>
    </tr>`)
    .join("");
}

function redemptionRows(rows: RedemptionView[]): string {
  if (rows.length === 0) return `<tr><td colspan="6"><span class="muted">还没有兑换码。</span></td></tr>`;
  return rows
    .map((row) => {
      const stateMap: Record<RedemptionView["state"], [string, string]> = {
        active: ["ok", "可使用"],
        redeemed: ["off", "已兑换"],
        revoked: ["off", "已撤销"],
        expired: ["off", "已过期"],
      };
      const [kind, label] = stateMap[row.state];
      const revoke = row.state === "active"
        ? `<form class="inline" method="post" action="/admin/credits/redemptions/${encodeURIComponent(row.id)}/revoke"><button class="small danger" type="submit">撤销</button></form>`
        : `<span class="muted">—</span>`;
      return `<tr>
        <td><span class="uname">尾号 ${escapeHtml(row.codeHint)}</span><span class="sub">${escapeHtml(row.note ?? "无备注")}</span></td>
        <td class="num">${fmtCredits(row.credits)}</td>
        <td><span class="pill ${kind}">${label}</span></td>
        <td><span class="sub">${row.redeemedByUsername ? escapeHtml(row.redeemedByUsername) : "—"}</span></td>
        <td><span class="sub t-time">创建 ${fmtTime(row.createdAt)}<br>到期 ${fmtTime(row.expiresAt)}</span></td>
        <td style="text-align:right">${revoke}</td>
      </tr>`;
    })
    .join("");
}

function pricingInputs(rows: CreditPricingView[]): string {
  const textRows = rows.filter((row) => row.kind === "text");
  const imageRows = rows.filter((row) => row.kind === "image");
  return `<div class="table-scroll">
    <table>
      <thead><tr><th>文本模型</th><th>上游成本 ¥/M 输入</th><th>上游成本 ¥/M 输出</th><th>用户价 积分/M 输入</th><th>用户价 积分/M 输出</th></tr></thead>
      <tbody>${textRows.map((row, index) => `<tr>
        <td><span class="uname">${escapeHtml(row.model)}</span><input type="hidden" name="text_model_${index}" value="${escapeHtml(row.model)}"></td>
        <td><input name="text_cost_input_${index}" type="number" min="0" step="0.0001" value="${row.costInputCnyPerMtok ?? 0}" style="min-width:120px"></td>
        <td><input name="text_cost_output_${index}" type="number" min="0" step="0.0001" value="${row.costOutputCnyPerMtok ?? 0}" style="min-width:120px"></td>
        <td class="num">${fmtCredits(row.inputCreditsPerMtok ?? 0)}</td>
        <td class="num">${fmtCredits(row.outputCreditsPerMtok ?? 0)}</td>
      </tr>`).join("")}</tbody>
    </table>
  </div>
  <h2 style="margin-top:20px">生图定价</h2>
  <div class="table-scroll">
    <table>
      <thead><tr><th>生图模型</th><th>单张成本 ¥</th><th>单张售价（积分）</th></tr></thead>
      <tbody>${imageRows.map((row, index) => `<tr>
        <td><span class="uname">${escapeHtml(row.model)}</span><input type="hidden" name="image_model_${index}" value="${escapeHtml(row.model)}"></td>
        <td><input name="image_cost_${index}" type="number" min="0" step="0.0001" value="${row.costImageCny ?? 0}" style="min-width:120px"></td>
        <td><input name="image_credits_${index}" type="number" min="0.0001" step="0.1" value="${row.imageCredits ?? 10}" style="min-width:120px"></td>
      </tr>`).join("")}</tbody>
    </table>
  </div>`;
}

export function renderAdminCreditsPage(options: {
  settings: CreditSettingsView;
  totals: CreditTotals;
  wallets: AdminCreditWalletView[];
  recentLedger: LedgerEntryView[];
  redemptions: RedemptionView[];
  mismatches: ReconcileMismatch[];
  pricing: CreditPricingView[];
  created?: CreatedRedemptionBatch | null;
  canRestartGateway: boolean;
  flash?: { kind: "ok" | "err"; text: string } | null;
}): string {
  const s = options.settings;
  const mismatchNote = options.mismatches.length > 0
    ? `<div class="warnbox" style="margin-bottom:16px">对账不一致 ${options.mismatches.length} 个钱包：余额与流水之和不相等，或免费额度等式不成立。流水不可改，请先排查再人工调整；详情见服务端日志。</div>`
    : "";
  const restartForm = options.canRestartGateway
    ? `<form method="post" action="/admin/credits/apply-gateway" style="margin-top:10px">
         <label style="display:flex;gap:8px;align-items:center;font-weight:500">
           <input type="checkbox" name="confirmRestart" value="on" required style="width:auto">
           我已了解：重启模型网关会造成约 10–20 秒不可用
         </label>
         <button class="danger" type="submit" style="margin-top:10px">重启网关使成本配置生效</button>
       </form>`
    : `<p class="muted" style="margin-top:8px">未配置网关容器，双写只更新积分库；成本配置需运维在云上应用。</p>`;
  return layout(
    "积分与定价",
    `<h1>积分与定价</h1>
     <p class="muted">1 积分 = ¥${fmtCredits(s.cnyPerCredit)}；文本用户价 = 上游成本 × ${fmtCredits(s.textMarkup)} 折积分；生图按张固定价。流水只增不改，余额不足记欠费、不会出现负余额。</p>
     ${options.flash ? `<div class="flash ${options.flash.kind}">${escapeHtml(options.flash.text)}</div>` : ""}
     ${mismatchNote}
     <div class="stats six">
       <div class="stat glass"><span class="muted">今日用户价合计</span><b>${fmtCredits(options.totals.todayPriceCredits)} <small>积分</small></b></div>
       <div class="stat glass"><span class="muted">今日上游成本</span><b>${fmtCnyExact(options.totals.todayCostCny)}</b></div>
       <div class="stat glass"><span class="muted">今日欠费</span><b>${fmtCredits(options.totals.todayUncoveredCredits)} <small>积分</small></b></div>
       <div class="stat glass"><span class="muted">累计用户价</span><b>${fmtCredits(options.totals.totalPriceCredits)} <small>积分</small></b></div>
       <div class="stat glass"><span class="muted">累计上游成本</span><b>${fmtCnyExact(options.totals.totalCostCny)}</b></div>
       <div class="stat glass"><span class="muted">累计消费事件</span><b>${options.totals.consumeEventsTotal}</b></div>
     </div>

     <div class="grid">
       <section class="glass card">
         <h2>余额调整（带审计）</h2>
         <p class="muted">正数加分、负数扣分；扣到负数会被拒绝。原因会写入审计。</p>
         <form method="post" action="/admin/credits/adjust">
           <label for="userId">用户</label>
           <select id="userId" name="userId" style="width:100%;padding:10px;border-radius:11px;border:1px solid var(--st-glass-border);background:rgba(255,255,255,.72)">
             ${options.wallets.map((wallet) => `<option value="${escapeHtml(wallet.userId)}">${escapeHtml(wallet.username ?? wallet.userId)}（可用 ${fmtCredits(wallet.availableCredits)}）</option>`).join("")}
           </select>
           <label for="deltaCredits">调整积分</label>
           <input id="deltaCredits" name="deltaCredits" type="number" step="0.01" required placeholder="例如 100 或 -50">
           <label for="reason">原因</label>
           <input id="reason" name="reason" maxlength="200" required placeholder="例如：内测补偿 / 退款">
           <button class="primary" type="submit" style="margin-top:16px;width:100%">提交调整</button>
         </form>
       </section>
       <section class="glass card">
         <h2>生成兑换码</h2>
         <p class="muted">兑换码只在生成后显示一次，请立刻复制。每个码只能使用一次。</p>
         <form method="post" action="/admin/credits/redemptions">
           <label for="redeemCredits">每个码的积分</label>
           <input id="redeemCredits" name="credits" type="number" min="0.01" step="0.01" value="50" required>
           <label for="redeemCount">数量（1–50）</label>
           <input id="redeemCount" name="count" type="number" min="1" max="50" value="1" required>
           <label for="redeemNote">备注（仅自己看）</label>
           <input id="redeemNote" name="note" maxlength="120" autocomplete="off">
           <label for="redeemDays">有效期（天，留空不限）</label>
           <input id="redeemDays" name="expiresDays" type="number" min="1" max="365">
           <button class="primary" type="submit" style="margin-top:16px;width:100%">生成</button>
         </form>
         ${options.created ? `<div class="invite-code">${options.created.codes.map((code) => escapeHtml(code)).join("<br>")}</div>
           <p class="muted" style="margin-top:8px">共 ${options.created.count} 个 · 每个 ${fmtCredits(options.created.credits)} 积分</p>` : ""}
       </section>
     </div>

     <section class="glass card" style="margin-top:18px">
       <h2>倍率与定价表</h2>
       <p class="muted">保存会同时更新积分库和 LiteLLM 成本配置（云上 YAML）。双写不是原子的：若文件写入失败，状态会显示「同步失败」，请按提示人工处理。</p>
       <p>网关成本配置状态：${syncBadge(s)}${s.litellmSyncDetail ? `<span class="muted" style="margin-left:8px">${escapeHtml(s.litellmSyncDetail)}</span>` : ""}</p>
       ${restartForm}
       <form method="post" action="/admin/credits/pricing" style="margin-top:16px">
         <div class="grid" style="grid-template-columns:repeat(3,1fr);gap:14px">
           <div><label for="cnyPerCredit">1 积分 = ¥</label><input id="cnyPerCredit" name="cnyPerCredit" type="number" min="0.0001" step="0.0001" value="${s.cnyPerCredit}" required></div>
           <div><label for="textMarkup">文本加价倍率</label><input id="textMarkup" name="textMarkup" type="number" min="1" step="0.01" value="${s.textMarkup}" required></div>
           <div><label for="dailyFreeCredits">每日免费积分</label><input id="dailyFreeCredits" name="dailyFreeCredits" type="number" min="0" step="0.01" value="${s.dailyFreeCredits}" required></div>
         </div>
         <div style="margin-top:18px">${pricingInputs(options.pricing)}</div>
         <label style="display:flex;gap:8px;align-items:center;font-weight:500;margin-top:16px">
           <input type="checkbox" name="syncLitellm" value="on" checked style="width:auto"> 同时写入 LiteLLM 成本配置（推荐）
         </label>
         <label style="display:flex;gap:8px;align-items:flex-start;font-weight:600;margin-top:12px;color:#7d2a18">
           <input type="checkbox" name="confirmDualWrite" value="on" required style="width:auto;margin-top:3px">
           <span>我已了解双写一致性风险：积分库会立即生效；LiteLLM 配置需重启网关才生效，两步之间可能出现短暂的价格不一致。</span>
         </label>
         <button class="primary" type="submit" style="margin-top:16px">保存定价</button>
       </form>
     </section>

     <section class="glass card" style="margin-top:18px">
       <h2>用户钱包（${options.wallets.length}）</h2>
       <div class="table-scroll"><table>
         <thead><tr><th>用户</th><th>可用积分</th><th>付费余额</th><th>免费剩余</th><th>欠费</th><th>今日消耗</th><th>今日成本</th></tr></thead>
         <tbody>${walletTable(options.wallets)}</tbody>
       </table></div>
     </section>

     <section class="glass card" style="margin-top:18px">
       <h2>兑换码（最近 100 个）</h2>
       <div class="table-scroll"><table>
         <thead><tr><th>兑换码</th><th>积分</th><th>状态</th><th>兑换人</th><th>时间</th><th style="text-align:right">操作</th></tr></thead>
         <tbody>${redemptionRows(options.redemptions)}</tbody>
       </table></div>
     </section>

     <section class="glass card" style="margin-top:18px">
       <h2>最近流水（成本 / 售价分离）</h2>
       <div class="table-scroll"><table>
         <thead><tr><th>时间</th><th>类型</th><th>用户价</th><th>成本</th><th>免费</th><th>付费</th><th>欠费</th><th>明细</th></tr></thead>
         <tbody>${adminLedgerRows(options.recentLedger)}</tbody>
       </table></div>
     </section>`,
    "credits",
  );
}

// ── 删除确认与错误页（TASK-3.5/3.6 既有） ─────────────────────────

export function renderDeleteConfirmPage(options: {
  target: { id: string; username: string; displayName: string | null };
  self: boolean;
}): string {
  const action = options.self
    ? "/account/delete"
    : `/admin/users/${encodeURIComponent(options.target.id)}/delete`;
  return layout(
    "删除数据",
    `<div class="glass card" style="max-width:620px;margin:40px auto">
      <h1>删除账号与数据</h1>
      <p class="muted">你正在删除 <strong>${escapeHtml(options.target.username)}</strong>${options.target.displayName ? `（${escapeHtml(options.target.displayName)}）` : ""} 的账号与数据。</p>
      <div class="warnbox">
        删除后不可恢复：工作台实例、全部数据卷、虚拟密钥与会话都会被清除；
        审计记录会保留，但只包含动作与计数，不含用户名、昵称、租户编号或 IP。
      </div>
      <form method="post" action="${action}">
        <div class="confirm-actions">
          <button class="danger" type="submit">确认删除</button>
          <a class="linkish" href="${options.self ? "/" : "/admin"}">取消</a>
        </div>
      </form>
    </div>`,
  );
}

export function renderAdminForbidden(): string {
  return layout(
    "无权访问",
    `<div class="glass card" style="max-width:520px;margin:48px auto;text-align:center">
      <h1>只有管理员可以打开管理台</h1>
      <p class="muted">当前账号没有管理权限。如需协助，请联系管理员。</p>
      <p><a href="/">返回我的账号</a></p>
    </div>`,
  );
}

export function renderAccountDeletedPage(): string {
  return layout(
    "账号已删除",
    `<div class="glass card" style="max-width:520px;margin:48px auto;text-align:center">
      <h1>账号与数据已删除</h1>
      <p class="muted">数据卷与密钥已清除，审计记录已脱敏保留。如需再次使用，请向管理员索取新的邀请码。</p>
      <p><a href="/login">返回登录</a></p>
    </div>`,
  );
}

export function adminFlash(code: string | null): { kind: "ok" | "err"; text: string } | null {
  if (!code) return null;
  const ok: Record<string, string> = {
    invite: "邀请码已生成，请立刻记录。",
    invite_revoked: "邀请码已撤销，不能再用于注册。",
    disabled: "账号已停用，现有会话已失效。",
    enabled: "账号已恢复使用。",
    deleted: "账号与数据已删除，审计记录已脱敏保留。",
    reclaimed: "实例已强制回收，用户数据保留，下次访问自动重启。",
    prewarm_destroyed: "预热实例已销毁，预热池会自动补齐。",
    model_added: "模型已添加并发布：模型网关已生效，在线实例正在刷新。",
    model_deleted: "模型已删除并发布。",
    plugin_added: "插件已上传并发布。",
    plugin_enabled: "插件已启用并发布。",
    plugin_disabled: "插件已停用并发布。",
    plugin_deleted: "插件已删除并发布。",
    republished: "配置已重新发布：目录、密钥与在线实例均已刷新。",
    credits_adjusted: "余额调整已记账并写入审计。",
    redemption_batch: "兑换码已生成，请立刻复制；页面刷新后不再显示明文。",
    redemption_revoked: "兑换码已撤销。",
    pricing_saved: "定价已保存到积分库；LiteLLM 配置状态见页面顶部。",
    gateway_applied: "网关已重启并通过健康检查，成本配置已生效。",
  };
  const err: Record<string, string> = {
    invalid_request: "填写的内容不符合要求，请检查后重试。",
    forbidden: "没有权限执行这个操作。",
    not_found: "对象不存在或已被删除。",
    not_live: "实例当前不在运行状态，无需回收。",
    service_unavailable: "操作没有完成，数据仍保留；请稍后重试。",
    platform_disabled: "当前部署没有接入模型网关，暂不能管理模型。",
    invalid_model: "模型信息不符合要求，或写入模型网关失败；请检查名称、地址、密钥与价格后重试。",
    plugin_invalid: "插件包不合法：需要 npm pack 生成的 .tgz，且包内 package.json 带 dsh 字段。",
    key_sync_failed: "配置已保存，但同步现有用户密钥时网关没有响应；请点「重新发布配置」重试。",
    credits_negative: "调整后余额不能为负数。",
    gateway_failed: "网关重启未通过健康检查，请人工确认。",
    pricing_sync_failed: "积分库已保存，但 LiteLLM 成本配置写入失败；请查看同步状态。",
  };
  if (ok[code]) return { kind: "ok", text: ok[code]! };
  if (err[code]) return { kind: "err", text: err[code]! };
  return null;
}
