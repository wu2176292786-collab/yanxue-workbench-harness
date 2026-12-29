/**
 * Admin users and invites pages.
 */
import type { AdminInviteView, AdminUserView } from "../../admin/service.ts";
import type { CreatedInvite } from "../../auth/invites.ts";
import { escapeHtml } from "../pages.ts";
import { layout, fmtTime, userRows } from "./layout.ts";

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
     <p class="muted">管理平台用户、工作台状态和当日使用情况。</p>
     ${options.flash ? `<div class="flash ${options.flash.kind}">${escapeHtml(options.flash.text)}</div>` : ""}
     <div class="stats">
       <div class="stat glass"><span class="muted">账号总数</span><b>${options.totalUsers}</b></div>
       <div class="stat glass"><span class="muted">运行中的工作台</span><b>${options.liveInstances}</b></div>
     </div>
     <section class="glass card">
       <h2>用户列表</h2>
       <input id="user-search" type="search" placeholder="搜索用户名或称呼" style="max-width:320px;margin-bottom:12px" autocomplete="off">
       <div class="table-scroll">
       <table>
         <thead><tr><th>用户</th><th>角色 / 租户</th><th>账号状态</th><th>工作台状态</th><th>今日花费</th><th>时间</th><th style="text-align:right">操作</th></tr></thead>
         <tbody>${userRows(options.users)}</tbody>
       </table>
       </div>
       <p class="muted" id="user-search-empty" hidden>没有匹配的用户。</p>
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
        ? `<form class="inline" method="post" action="/admin/invites/${encodeURIComponent(view.id)}/revoke"
               data-confirm="撤销后，这个码还没用掉的名额会立即作废；已经注册的老师不受影响。确定撤销？">
             <button class="small danger" type="submit">撤销邀请码</button>
           </form>`
        : `<span class="muted">—</span>`;
      return `<tr data-invite-row data-state="${view.state}">
        <td><span class="uname">${escapeHtml(view.note ?? "无备注")} · 末 4 位 ${escapeHtml(view.codeHint)}</span><span class="sub">${view.usedByUsername ? `最近使用：${escapeHtml(view.usedByUsername)}` : "尚未使用"}</span></td>
        <td><span class="num">${view.usedCount} / ${view.maxUses}</span></td>
        <td>${inviteStatePill(view)}</td>
        <td><span class="sub">可注册 ${Math.max(0, view.maxUses - view.usedCount)} 人</span></td>
        <td><span class="sub t-time">创建 ${fmtTime(view.createdAt)}<br>到期 ${fmtTime(view.expiresAt)}</span></td>
        <td style="text-align:right">${revoke}</td>
      </tr>`;
    })
    .join("");
}

export interface AdminInvitesPageOptions {
  invites: AdminInviteView[];
  invite?: CreatedInvite | null;
  /** 注册地址（例如 https://app.anxinban.art:9500/register），用于生成邀请语句。 */
  registerUrl?: string | null;
  flash?: { kind: "ok" | "err"; text: string } | null;
}

export function renderAdminInvitesPage(options: AdminInvitesPageOptions): string {
  const registerUrl = options.registerUrl ?? "";
  const inviteSentence = options.invite
    ? `你好，请用浏览器打开 ${registerUrl || "注册页"} ，邀请码 ${options.invite.code}，填写用户名和密码即可。注册后点「创建工作台」。`
    : "";
  const shown = options.invites.slice(0, 30);
  return layout(
    "邀请码",
    `<h1>邀请码管理</h1>
     <p class="muted">创建邀请码并追踪使用情况，邀请码只在生成后显示一次。</p>
     ${options.flash ? `<div class="flash ${options.flash.kind}">${escapeHtml(options.flash.text)}</div>` : ""}
     <div class="grid">
       <section class="glass card">
         <h2>创建邀请码</h2>
         <form method="post" action="/admin/invites">
           <label for="note">备注（仅管理员可见）</label>
           <input id="note" name="note" maxlength="120" autocomplete="off">
           <label for="maxUses">可注册人数（每人只能注册一次）</label>
           <input id="maxUses" name="maxUses" type="number" min="1" max="50" value="1">
           <label for="expiresDays">有效期（天）</label>
           <input id="expiresDays" name="expiresDays" type="number" min="1" max="365" value="7">
           <button class="primary" type="submit" style="margin-top:16px;width:100%">生成邀请码</button>
         </form>
         ${options.invite ? `<p class="flash ok" style="margin-top:14px">邀请码已生成，请立即复制并发给老师。</p><div class="invite-code" id="invite-code">${escapeHtml(options.invite.code)}</div>
           <p class="muted" style="margin-top:8px">可让 ${options.invite.maxUses} 位老师注册 · 到期 ${options.invite.expiresAt ? fmtTime(options.invite.expiresAt) : "不限"}</p>
           <p class="sub" style="margin-top:10px">复制下面这段话发给老师：</p>
           <div class="invite-sentence" id="invite-sentence">${escapeHtml(inviteSentence)}</div>
           <div class="row-actions" style="justify-content:flex-start;margin-top:8px">
             <button class="small primary" type="button" data-copy-target="invite-sentence">复制邀请语句</button>
             <button class="small" type="button" data-copy-target="invite-code">只复制邀请码</button>
           </div>` : ""}
       </section>
       <section class="glass card">
         <h2>邀请码列表（最近 ${shown.length} 个）</h2>
         <div class="row-actions" style="justify-content:flex-start;margin-bottom:8px">
           <button class="small primary" type="button" data-invite-filter="all">全部</button>
           <button class="small" type="button" data-invite-filter="active">可使用</button>
           <button class="small" type="button" data-invite-filter="exhausted">已用完</button>
           <button class="small" type="button" data-invite-filter="expired">已过期</button>
           <button class="small" type="button" data-invite-filter="revoked">已撤销</button>
         </div>
         <div class="table-scroll">
         <table>
           <thead><tr><th>备注 · 末 4 位</th><th>已用 / 人数</th><th>状态</th><th>剩余名额</th><th>时间</th><th style="text-align:right">操作</th></tr></thead>
           <tbody>${inviteRows(shown)}</tbody>
         </table>
         </div>
       </section>
     </div>`,
    "invites",
  );
}
