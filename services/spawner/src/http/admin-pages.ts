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

import type { PlatformModelHealthRow, PlatformModelRow, PlatformPluginRow, RouteGroupRow } from "../platform/types.ts";
import type { PluginCenterView } from "../platform/service.ts";
import type { PluginPackageDetails } from "../platform/plugin-package.ts";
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
import {
  instanceStatusLabel,
  ledgerKindLabel,
  ledgerSourceLabel,
  SYNC_STATUS_LABELS,
  USER_STATUS_LABELS,
} from "./labels.ts";

/** 与 study-material-design `[data-study-shell]` 对齐的关键 token。 */
const ADMIN_CSS = `
  :root {
    --admin-bg:#F7F8FA; --admin-surface:#FFFFFF; --admin-surface-muted:#F9FAFB;
    --admin-text:#18181B; --admin-text-2:#3F4652; --admin-muted:#717784; --admin-placeholder:#9AA1AC;
    --admin-border:#E4E7EC; --admin-border-strong:#D3D8E0;
    --admin-primary:#2563EB; --admin-primary-hover:#1D4ED8; --admin-primary-soft:#EEF3FF;
    --admin-success:#16834D; --admin-success-soft:#EAF7EF;
    --admin-warning:#B7791F; --admin-warning-soft:#FFF7E6;
    --admin-danger:#C9362B; --admin-danger-soft:#FFF0EF;
    --admin-info:#526A96;
    --admin-radius-sm:6px; --admin-radius-md:8px; --admin-radius-pill:999px;
    --admin-space-1:4px; --admin-space-2:8px; --admin-space-3:12px; --admin-space-4:16px; --admin-space-5:24px; --admin-space-6:32px;
    --admin-font-sans:Inter,-apple-system,BlinkMacSystemFont,"PingFang SC","Microsoft YaHei",sans-serif;
    --admin-fs-xs:12px; --admin-fs-sm:13px; --admin-fs-md:14px; --admin-fs-lg:18px; --admin-fs-xl:24px; --admin-fs-2xl:30px;
    --admin-shadow:0 1px 2px rgba(16,24,40,.04);
    --admin-motion:160ms ease;
  }
  * { box-sizing:border-box; }
  body {
    margin:0; min-height:100vh; color:var(--admin-text);
    font-family:var(--admin-font-sans); font-size:var(--admin-fs-md);
    background:var(--admin-bg);
  }
  /* ── shell：左侧固定导航 + 主区（2026-12-07 重排布，规格 docs/admin-redesign-spec.md） ── */
  .admin-shell { display:flex; min-height:100vh; }
  .admin-sidebar {
    width:232px; flex:0 0 232px; position:sticky; top:0; height:100vh; overflow-y:auto;
    background:var(--admin-surface); border-right:1px solid var(--admin-border);
    display:flex; flex-direction:column; padding:20px 12px 16px;
  }
  .brand { display:flex; align-items:center; gap:10px; padding:0 10px 18px; border-bottom:1px solid var(--admin-border); }
  .brand-badge {
    width:28px; height:28px; border-radius:8px; background:var(--admin-text); color:#fff;
    display:flex; align-items:center; justify-content:center; font-size:14px; font-weight:700;
  }
  .brand b { display:block; font-size:14px; letter-spacing:-.2px; }
  .brand span { display:block; color:var(--admin-muted); font-size:var(--admin-fs-xs); margin-top:1px; }
  .admin-nav { flex:1; padding:12px 0; }
  .nav-group { margin-bottom:20px; }
  .nav-group-title { font-size:11px; color:#8A919C; padding:0 10px 6px; letter-spacing:.4px; }
  .nav-group a {
    display:flex; align-items:center; height:36px; padding:0 10px 0 12px; margin:1px 0;
    font-size:var(--admin-fs-sm); color:var(--admin-text-2); text-decoration:none;
    border-radius:var(--admin-radius-sm); border-left:2px solid transparent;
    transition:background var(--admin-motion), color var(--admin-motion);
  }
  .nav-group a:hover { background:var(--admin-surface-muted); color:var(--admin-text); }
  .nav-group a.active {
    background:var(--admin-primary-soft); color:#2457A6; font-weight:600; border-left-color:#356AE6;
  }
  .admin-account { border-top:1px solid var(--admin-border); padding:12px 10px 0; font-size:var(--admin-fs-xs); color:var(--admin-muted); }
  .admin-account .who-name { font-size:var(--admin-fs-sm); color:var(--admin-text-2); font-weight:600; margin-bottom:6px; }
  .admin-account a { color:var(--admin-primary); text-decoration:none; display:inline-block; margin-right:10px; }
  .admin-account button { padding:4px 10px; font-size:var(--admin-fs-xs); }
  .admin-main { flex:1; min-width:0; display:flex; flex-direction:column; }
  .admin-topbar {
    height:56px; flex:0 0 56px; display:flex; align-items:center; padding:0 32px;
    background:var(--admin-surface); border-bottom:1px solid var(--admin-border);
    font-size:var(--admin-fs-sm); color:var(--admin-muted); position:sticky; top:0; z-index:10;
  }
  .admin-content { padding:32px; max-width:1440px; width:100%; margin:0 auto; }
  /* ── 内容控件 ── */
  .wrap { max-width:none; margin:0; padding:0; }
  h1 { font-size:var(--admin-fs-xl); letter-spacing:-.4px; margin:0 0 6px; }
  h2 { font-size:var(--admin-fs-lg); letter-spacing:-.2px; margin:0 0 12px; }
  .muted { color:var(--admin-muted); font-size:var(--admin-fs-sm); }
  .glass {
    background:var(--admin-surface); border:1px solid var(--admin-border);
    border-radius:var(--admin-radius-md); box-shadow:var(--admin-shadow);
  }
  .card { padding:20px; margin-bottom:20px; }
  .stats { display:grid; grid-template-columns:repeat(3,1fr); gap:14px; margin:18px 0; }
  .stats.six { grid-template-columns:repeat(3,1fr); }
  .stat { padding:14px 16px; border-radius:var(--admin-radius-md); }
  .stat b { display:block; font-size:var(--admin-fs-2xl); letter-spacing:-.6px; margin-top:4px; font-variant-numeric:tabular-nums; }
  .stat b small { font-size:var(--admin-fs-sm); font-weight:500; color:var(--admin-muted); letter-spacing:0; }
  .grid { display:grid; grid-template-columns:360px 1fr; gap:18px; align-items:start; }
  label { display:block; font-size:var(--admin-fs-sm); font-weight:600; margin:12px 0 5px; color:var(--admin-text-2); }
  input, select {
    width:100%; height:36px; padding:0 12px; font-size:var(--admin-fs-md); color:var(--admin-text);
    border:1px solid var(--admin-border-strong); border-radius:var(--admin-radius-sm); background:var(--admin-surface);
    font-family:inherit;
  }
  input:focus, select:focus { outline:none; border-color:var(--admin-primary); box-shadow:0 0 0 2px var(--admin-primary-soft); }
  button {
    font:inherit; cursor:pointer; border-radius:var(--admin-radius-sm); border:1px solid var(--admin-border-strong);
    height:34px; padding:0 12px; font-size:var(--admin-fs-sm); font-weight:600; color:var(--admin-text-2);
    background:var(--admin-surface); transition:background var(--admin-motion), border-color var(--admin-motion);
  }
  button:hover { background:var(--admin-surface-muted); border-color:var(--admin-placeholder); }
  button.primary { color:#fff; background:var(--admin-primary); border-color:var(--admin-primary); }
  button.primary:hover { background:var(--admin-primary-hover); border-color:var(--admin-primary-hover); }
  button.danger { color:var(--admin-danger); background:var(--admin-danger-soft); border-color:#F2C4BE; }
  button.small { height:28px; padding:0 10px; font-size:var(--admin-fs-xs); }
  .inline { display:inline; }
  .redbanner {
    margin:0 0 18px; padding:18px 20px; border-radius:var(--admin-radius-md);
    background:var(--admin-success-soft); border:1px solid #BFE6CD;
  }
  .redbanner-title { font-size:16px; font-weight:700; color:var(--admin-success); margin-bottom:10px; }
  .redbanner-codes {
    white-space:pre-wrap; word-break:break-all; line-height:1.9;
    font-family:ui-monospace,SFMono-Regular,Menlo,monospace; font-size:15px; font-weight:700;
    user-select:all; cursor:text;
  }
  .redbanner-meta { margin-top:10px; font-size:var(--admin-fs-xs); color:var(--admin-muted); }
  .redcode {
    font-family:ui-monospace,SFMono-Regular,Menlo,monospace; font-size:var(--admin-fs-xs); font-weight:600;
    user-select:all; cursor:text;
  }
  .invite-code {
    margin-top:14px; padding:14px; border-radius:var(--admin-radius-sm); background:var(--admin-primary-soft);
    border:1px solid #C7D8F5; word-break:break-all;
    font-family:ui-monospace,SFMono-Regular,Menlo,monospace; font-size:15px; font-weight:700;
  }
  .invite-sentence {
    margin-top:6px; padding:12px 14px; border-radius:var(--admin-radius-sm); background:var(--admin-surface-muted);
    border:1px solid var(--admin-border); font-size:var(--admin-fs-sm); line-height:1.7; color:var(--admin-text);
    word-break:break-all;
  }
  details summary { cursor:pointer; color:var(--admin-muted); font-size:var(--admin-fs-sm); }
  details[open] > summary { margin-bottom:8px; }
  .flash { margin:0 0 16px; padding:11px 14px; border-radius:var(--admin-radius-sm); font-size:var(--admin-fs-sm); }
  .flash.ok { background:var(--admin-success-soft); color:var(--admin-success); border:1px solid #BFE6CD; }
  .flash.err { background:var(--admin-danger-soft); color:var(--admin-danger); border:1px solid #F2C4BE; }
  .table-scroll { overflow-x:auto; }
  table { width:100%; border-collapse:collapse; }
  th {
    text-align:left; font-size:var(--admin-fs-xs); font-weight:600; color:var(--admin-muted);
    padding:8px 12px; white-space:nowrap; background:var(--admin-surface-muted);
    border-bottom:1px solid var(--admin-border);
  }
  th:first-child { border-radius:var(--admin-radius-sm) 0 0 0; }
  th:last-child { border-radius:0 var(--admin-radius-sm) 0 0; }
  td {
    padding:13px 12px; font-size:var(--admin-fs-sm); vertical-align:middle; color:var(--admin-text-2);
    border-bottom:1px solid var(--admin-border);
  }
  .uname { font-weight:600; color:var(--admin-text); }
  .sub { display:block; color:var(--admin-muted); font-size:var(--admin-fs-xs); margin-top:2px; }
  .t-time { white-space:nowrap; }
  .num { font-variant-numeric:tabular-nums; white-space:nowrap; }
  .pill { display:inline-block; padding:3px 9px; border-radius:var(--admin-radius-pill); font-size:var(--admin-fs-xs); font-weight:600; white-space:nowrap; }
  .pill.ok { background:var(--admin-success-soft); color:var(--admin-success); }
  .pill.off { background:#F1F2F5; color:var(--admin-muted); }
  .pill.mock { background:var(--admin-primary-soft); color:var(--admin-info); font-weight:500; }
  .pill.warn { background:var(--admin-warning-soft); color:var(--admin-warning); }
  .pill.err { background:#FDECEC; color:#C62828; }
  .row-actions { display:flex; gap:6px; flex-wrap:wrap; justify-content:flex-end; align-items:center; }
  details.row-menu { position:relative; display:inline-block; }
  details.row-menu summary {
    list-style:none; cursor:pointer; height:28px; padding:0 10px; display:inline-flex; align-items:center;
    font-size:var(--admin-fs-xs); font-weight:600; color:var(--admin-text-2);
    border:1px solid var(--admin-border-strong); border-radius:var(--admin-radius-sm); background:var(--admin-surface);
  }
  details.row-menu summary::-webkit-details-marker { display:none; }
  details.row-menu[open] summary { background:var(--admin-surface-muted); }
  details.row-menu .menu {
    position:absolute; right:0; top:32px; z-index:20; min-width:150px;
    background:var(--admin-surface); border:1px solid var(--admin-border); border-radius:var(--admin-radius-sm);
    box-shadow:0 4px 16px rgba(16,24,40,.10); padding:6px; display:flex; flex-direction:column; gap:4px;
  }
  details.row-menu .menu button, details.row-menu .menu a button { width:100%; text-align:left; }
  /* 日期选择周条：保留双行结构，视觉换中性 token。 */
  .day-strip { display:flex; gap:8px; flex-wrap:wrap; margin:4px 0 14px; }
  .day-chip {
    display:flex; flex-direction:column; align-items:center; justify-content:center;
    min-width:72px; min-height:58px; padding:8px 14px; border-radius:var(--admin-radius-sm);
    text-decoration:none; color:var(--admin-text);
    background:var(--admin-surface); border:1px solid var(--admin-border);
    transition:border-color var(--admin-motion), background var(--admin-motion);
  }
  .day-chip:hover { border-color:var(--admin-placeholder); }
  .day-chip .wd { font-size:var(--admin-fs-md); font-weight:700; line-height:1.3; }
  .day-chip .dt { font-size:var(--admin-fs-xs); color:var(--admin-muted); margin-top:2px; font-variant-numeric:tabular-nums; }
  .day-chip.on { color:#fff; background:var(--admin-primary); border-color:var(--admin-primary); }
  .day-chip.on .dt { color:rgba(255,255,255,.8); }
  .day-chip.today:not(.on) .wd { color:var(--admin-primary); }
  .warnbox { padding:16px 18px; border-radius:var(--admin-radius-md); background:var(--admin-danger-soft); border:1px solid #F2C4BE; color:#7d2a18; font-size:var(--admin-fs-md); line-height:1.7; }
  .confirm-actions { display:flex; gap:10px; margin-top:18px; }
  a { color:var(--admin-primary); }
  a.linkish { display:inline-block; padding:0 12px; height:34px; line-height:34px; border-radius:var(--admin-radius-sm); text-decoration:none;
    font-size:var(--admin-fs-sm); font-weight:600; color:var(--admin-text-2); background:var(--admin-surface);
    border:1px solid var(--admin-border-strong); }
  .mono, code { font-family:ui-monospace,SFMono-Regular,Menlo,monospace; }
  .plugin-desc { max-width:520px; line-height:1.55; }
  .plugin-files { font-size:var(--admin-fs-xs); }
  .plugin-files td { padding:8px 10px; }
  .codeblock {
    max-height:420px; overflow:auto; margin:10px 0 0; padding:12px;
    border-radius:var(--admin-radius-sm); background:#111827; color:#E5E7EB;
    font-family:ui-monospace,SFMono-Regular,Menlo,monospace; font-size:12px; line-height:1.55;
    white-space:pre-wrap; word-break:break-word;
  }
  .detail-grid { display:grid; grid-template-columns:minmax(280px,380px) 1fr; gap:20px; align-items:start; }
  .kv { display:grid; grid-template-columns:92px 1fr; gap:8px 12px; font-size:var(--admin-fs-sm); }
  .kv dt { color:var(--admin-muted); }
  .kv dd { margin:0; color:var(--admin-text-2); word-break:break-all; }
  /* ── 添加/调整模型：服务商 → 接口地址 → 密钥 → 获取可用模型 → 测试连接 ── */
  .probe-row { display:flex; gap:8px; flex-wrap:wrap; align-items:center; margin-top:14px; }
  .probe-status { font-size:var(--admin-fs-xs); line-height:1.6; margin-top:8px; min-height:18px; color:var(--admin-muted); word-break:break-word; }
  .probe-status.ok { color:var(--admin-success); }
  .probe-status.err { color:var(--admin-danger); }
  .probe-status.busy { color:var(--admin-info); }
  .pick-box { margin-top:10px; padding:12px; border:1px solid var(--admin-border); border-radius:var(--admin-radius-sm); background:var(--admin-surface-muted); }
  .pick-head { display:flex; justify-content:space-between; align-items:baseline; gap:10px; flex-wrap:wrap; }
  .pick-head .sub { margin-top:0; }
  .model-filter { margin-top:8px; }
  .mchips { display:flex; flex-wrap:wrap; gap:6px; max-height:260px; overflow:auto; margin-top:8px; }
  .mchip {
    display:inline-flex; align-items:center; gap:6px; max-width:100%; padding:4px 10px;
    border:1px solid var(--admin-border); border-radius:var(--admin-radius-pill);
    background:var(--admin-surface); color:var(--admin-text-2); cursor:pointer;
    font-family:ui-monospace,SFMono-Regular,Menlo,monospace; font-size:12px; line-height:1.5;
  }
  .mchip:hover { border-color:var(--admin-primary); }
  .mchip.on { border-color:var(--admin-primary); background:var(--admin-primary); color:#fff; }
  .mchip .tdot { flex:none; width:7px; height:7px; border-radius:50%; background:var(--admin-muted); opacity:.35; }
  .mchip[data-test-state="busy"] .tdot { background:var(--admin-info); opacity:1; }
  .mchip[data-test-state="ok"] .tdot { background:var(--admin-success); opacity:1; }
  .mchip[data-test-state="bad"] .tdot { background:var(--admin-danger); opacity:1; }
  .mchip.on .tdot { background:#fff; opacity:.7; }
  .field-head { display:flex; justify-content:space-between; align-items:center; gap:8px; flex-wrap:wrap; margin:12px 0 5px; }
  .field-head label { margin:0; }
  .field-tools { display:inline-flex; gap:6px; align-items:center; }
  .btnlink {
    display:inline-flex; align-items:center; height:28px; padding:0 10px; border-radius:var(--admin-radius-sm);
    border:1px solid var(--admin-border-strong); background:var(--admin-surface); cursor:pointer;
    font-size:var(--admin-fs-xs); font-weight:600; color:var(--admin-text-2); text-decoration:none; white-space:nowrap;
  }
  .btnlink:hover { background:var(--admin-surface-muted); border-color:var(--admin-placeholder); }
  .btnlink[hidden] { display:none; }
  @keyframes rowflash { from { background:var(--admin-success-soft); } to { background:transparent; } }
  tr.row-new { animation:rowflash 1.8s ease-out; }
  button:disabled { opacity:.6; cursor:default; }
  /* ── 响应式：900px 以下侧栏变顶部横向区 ── */
  @media (max-width:900px) {
    .admin-shell { flex-direction:column; }
    .admin-sidebar {
      width:100%; flex:none; position:static; height:auto; border-right:none;
      border-bottom:1px solid var(--admin-border); padding:12px 12px 8px;
    }
    .brand { padding:0 4px 10px; }
    .admin-nav { display:flex; gap:18px; overflow-x:auto; padding:8px 0; }
    .nav-group { margin-bottom:0; flex:0 0 auto; }
    .nav-group-title { padding:0 4px 4px; }
    .nav-group a { display:inline-flex; border-left:none; border-bottom:2px solid transparent; border-radius:0; padding:0 4px; height:30px; white-space:nowrap; }
    .nav-group a.active { border-bottom-color:#356AE6; background:transparent; }
    .admin-account { border-top:none; padding:6px 4px 0; }
    .admin-content { padding:16px; }
    .admin-topbar { padding:0 16px; }
    .grid { grid-template-columns:1fr; }
    .stats, .stats.six { grid-template-columns:1fr; }
    .detail-grid { grid-template-columns:1fr; }
  }
  @media (max-width:720px) {
    .day-strip { gap:6px; }
    .day-chip { min-width:calc(25% - 5px); flex:1 0 auto; padding:8px 6px; }
    .row-actions { justify-content:flex-start; }
  }
`;

export type AdminTab = "users" | "invites" | "instances" | "usage" | "credits" | "models" | "routes" | "plugins" | "radar" | "none";

/**
 * 管理台的少量内联交互（复制邀请语句、危险动作确认、列表筛选、改价预览、模型探测）。
 * 都是纯静态字符串，不含任何用户输入插值；CSP 由 ADMIN_CSP 放行内联脚本。
 */
/**
 * 从粘贴的文字里认出「一个接口配置」的浏览器端解析器（借鉴 magpie 的 pasteread.js：curlOf / envOf / plainOf）。
 * 能读：curl 示例命令、export/set/.env 形式的环境变量行、「Base URL + Key」两行文字、单独一个接口地址。
 * 返回 { from, apiBase, apiKey, model, protocol, placeholder } 或 null（null 表示不是配置，交给浏览器正常粘贴）。
 * 导出仅为单测能直接加载它；运行时拼进 ADMIN_SCRIPT。
 */
export const PASTE_PARSE_JS = `
function pasteClean(text) {
  return String(text || "")
    .replace(/[\\u200b-\\u200d\\u2060\\ufeff]/g, "")
    .replace(/[\\u00a0\\u2000-\\u200a\\u202f\\u3000]/g, " ")
    .replace(/\\uff1d/g, "=").replace(/\\uff1a/g, ":")
    .replace(/[\\u201c\\u201d\\u201e]/g, '"').replace(/[\\u2018\\u2019]/g, "'")
    .trim();
}
function pasteStandIn(v) {
  return !v || /^(\\$|%|<|\\{\\{|\\[|your[_-]?|api[_-]?key|x{6,}|\\.\\.\\.)/i.test(v);
}
function pasteSplitWords(s) {
  var words = [], w = null, i = 0;
  while (i < s.length) {
    var c = s[i];
    if (/\\s/.test(c)) { if (w !== null) { words.push(w); w = null; } i++; continue; }
    if (w === null) w = "";
    if (c === "'") {
      var j = i + 1;
      for (;;) {
        var k = s.indexOf("'", j);
        if (k < 0) { w += s.slice(j); i = s.length; break; }
        w += s.slice(j, k); i = k + 1; break;
      }
    } else if (c === '"') {
      for (i++; i < s.length && s[i] !== '"'; i++) {
        if (s[i] === "\\\\" && /["\\\\$]/.test(s[i + 1] || "")) i++;
        w += s[i] || "";
      }
      i++;
    } else if (c === "\\\\") { w += s[i + 1] || ""; i += 2; }
    else { w += c; i++; }
  }
  if (w !== null) words.push(w);
  return words;
}
function pasteUrlBase(raw) {
  var m = /^(https?:\\/\\/[^?#\\s]*?)\\/{0,}(\\/chat\\/completions|\\/responses|\\/messages)?\\/*(?:[?#].*)?$/i.exec(String(raw || "").trim());
  if (!m) return null;
  var protocol = "openai";
  if (m[2] && m[2].toLowerCase() !== "/chat/completions") protocol = m[2].toLowerCase().replace("/", "");
  return { apiBase: m[1].replace(/\\/+$/, ""), protocol: protocol };
}
function pasteCurl(text) {
  var s = pasteClean(text);
  var head = /^curl(?:\\.exe)?(?=\\s)/i.exec(s);
  if (!head) return null;
  s = s.slice(head[0].length).replace(/(?:\\\\|\\^|\\x60)[ \\t]*\\r?\\n/g, " ");
  var words = pasteSplitWords(s);
  var valued = /^(-[HdXuoAeFbcmT]|--(header|data|data-raw|data-binary|data-ascii|data-urlencode|json|request|url|user|output|user-agent|referer|form|cookie|max-time|connect-timeout|proxy|upload-file|retry))$/;
  var url = "", body = "", headers = [];
  for (var i = 0; i < words.length; i++) {
    var x = words[i], opt = x, val = null;
    if (/^-H./.test(x)) { opt = "-H"; val = x.slice(2); }
    else if (/^-d./.test(x)) { opt = "-d"; val = x.slice(2); }
    else if (valued.test(x)) val = words[++i] || "";
    else if (x.charAt(0) === "-") continue;
    else { if (!url) url = x; continue; }
    if (opt === "-H" || opt === "--header") headers.push(val);
    else if (opt === "--url") url = val;
    else if (/^(-d|--data(-raw|-binary|-ascii)?|--json)$/.test(opt) && val.charAt(0) !== "@") body = val;
  }
  var out = { from: "curl", apiBase: "", apiKey: "", model: "", protocol: "openai", placeholder: "" };
  if (url) {
    var u = pasteUrlBase(url);
    if (u) { out.apiBase = u.apiBase; out.protocol = u.protocol; }
  }
  for (var h = 0; h < headers.length; h++) {
    var hm = /^\\s*(authorization|x-api-key|api-key)\\s*:\\s*(.*?)\\s*$/i.exec(headers[h]);
    if (!hm) continue;
    var hv = hm[1].toLowerCase() === "authorization" ? hm[2].replace(/^bearer\\s+/i, "") : hm[2];
    if (!hv) continue;
    if (pasteStandIn(hv)) out.placeholder = hv; else out.apiKey = hv;
    break;
  }
  var bodies = [body, body.replace(/\\\\"/g, '"')];
  for (var b = 0; b < bodies.length; b++) {
    try {
      var j = JSON.parse(bodies[b]);
      if (j && typeof j.model === "string" && j.model.trim()) { out.model = j.model.trim(); break; }
    } catch (e) { /* 请求体不是 JSON，忽略 */ }
  }
  return out;
}
function pasteEnv(text) {
  var s = pasteClean(text);
  if (s.length > 12000) return null;
  var out = { from: "text", apiBase: "", apiKey: "", model: "", protocol: "openai", placeholder: "" };
  var found = false;
  var um = /https?:\\/\\/[^\\s"'<>\\uff0c\\u3002\\uff1b\\u3001]+/i.exec(s);
  if (um) {
    var u = pasteUrlBase(um[0].replace(/[),.;:\\uff09]+$/g, ""));
    if (u) { out.apiBase = u.apiBase; out.protocol = u.protocol; found = true; }
  }
  var re = /(?:^|[\\s;&])(?:(?:export|set|setx|env)\\s+|\\$env:)?["']?([A-Za-z_][A-Za-z0-9_]*)["']?\\s*=\\s*("[^"]*"|'[^']*'|[^\\s;&]+)/g;
  var m;
  while ((m = re.exec(s))) {
    var name = m[1], val = m[2].replace(/^(["'])([\\s\\S]*)\\1$/, "$2").trim();
    if (!val) continue;
    if (/^https?:\\/\\//i.test(val) && /(BASE_URL|API_BASE|API_BASE_URL|API_URL|ENDPOINT|HOST|URL|BASE)$/i.test(name)) {
      var ub = pasteUrlBase(val);
      if (ub && !out.apiBase) { out.apiBase = ub.apiBase; out.protocol = ub.protocol; found = true; }
    } else if (/(API_KEY|KEY|TOKEN|SECRET)$/i.test(name) && !/MODEL/i.test(name) && val.length >= 8) {
      if (pasteStandIn(val)) out.placeholder = out.placeholder || val;
      else if (!out.apiKey) { out.apiKey = val; found = true; }
    } else if (/MODEL$/i.test(name) && !out.model) {
      out.model = val; found = true;
    }
  }
  if (!out.apiKey && !out.placeholder && um) {
    var rest = s.slice(0, um.index) + " " + s.slice(um.index + um[0].length);
    var lm = /(?:api[\\s_-]*key|key|token|secret|\\u5bc6\\u94a5|\\u4ee4\\u724c)\\s*[:\\uff1a=]?\\s*["']?([A-Za-z0-9][A-Za-z0-9._\\-]{11,})/i.exec(rest);
    if (lm) {
      if (pasteStandIn(lm[1])) out.placeholder = lm[1];
      else { out.apiKey = lm[1]; found = true; }
    } else {
      var ws = rest.split(/[\\s"',\\uff0c;\\uff1b|]+/);
      for (var w = 0; w < ws.length; w++) {
        var x = ws[w].replace(/^[^\\w]+|[^\\w=]+$/g, "");
        if (/^(sk|ak|pk|rk|cr|ms|tp|fk|key)[-_]/i.test(x) && x.length >= 12) {
          if (pasteStandIn(x)) out.placeholder = x; else { out.apiKey = x; found = true; }
          break;
        }
      }
    }
  }
  if (!out.model) {
    var direct = /\\bmodel\\s*[:=]\\s*["']?([A-Za-z0-9][A-Za-z0-9._:\\/@-]{1,120})["']?/i.exec(s);
    if (direct) { out.model = direct[1]; found = true; }
  }
  if (!found || (!out.apiBase && !out.apiKey)) return null;
  return out;
}
function parseSetupPaste(text) {
  var raw = String(text || "");
  if (!raw.trim()) return null;
  var curl = pasteCurl(raw);
  if (curl) {
    if (!curl.apiBase && !curl.apiKey) return null;
    return curl;
  }
  return pasteEnv(raw);
}
`;

const ADMIN_SCRIPT = `<script>
(function () {
  function copyText(text, button) {
    function done() {
      if (!button) return;
      var old = button.textContent;
      button.textContent = "已复制";
      setTimeout(function () { button.textContent = old; }, 1600);
    }
    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(text).then(done, function () { fallback(text, done); });
    } else {
      fallback(text, done);
    }
  }
  function fallback(text, done) {
    var area = document.createElement("textarea");
    area.value = text;
    area.setAttribute("readonly", "");
    area.style.position = "fixed";
    area.style.opacity = "0";
    document.body.appendChild(area);
    area.select();
    try { document.execCommand("copy"); done(); } catch (e) { /* 让用户手动选择 */ }
    document.body.removeChild(area);
  }
  document.addEventListener("click", function (event) {
    var target = event.target;
    if (!(target instanceof Element)) return;
    var copy = target.closest("[data-copy-target]");
    if (copy) {
      var id = copy.getAttribute("data-copy-target");
      var source = id ? document.getElementById(id) : null;
      if (source) {
        event.preventDefault();
        copyText(source.textContent || source.value || "", copy);
      }
      return;
    }
    var filter = target.closest("[data-invite-filter]");
    if (filter) {
      event.preventDefault();
      var state = filter.getAttribute("data-invite-filter") || "all";
      document.querySelectorAll("[data-invite-row]").forEach(function (row) {
        row.hidden = state !== "all" && row.getAttribute("data-state") !== state;
      });
      document.querySelectorAll("[data-invite-filter]").forEach(function (button) {
        button.classList.toggle("primary", button === filter);
      });
    }
  });
  document.addEventListener("submit", function (event) {
    var form = event.target;
    if (!(form instanceof HTMLFormElement)) return;
    var message = form.getAttribute("data-confirm");
    if (message && !window.confirm(message)) event.preventDefault();
  });
  /* 必填项折叠在 <details> 里时，浏览器无法把焦点移到错误的字段；
     收到 invalid 事件先把所在的折叠区展开，避免「点了保存没反应」。 */
  document.addEventListener("invalid", function (event) {
    var target = event.target;
    if (!(target instanceof Element)) return;
    var details = target.closest("details");
    if (details) details.open = true;
  }, true);

  /* 改价预览：成本输入变化时，用当前的「1 积分 = ¥」与加价倍率算出用户要付多少。 */
  function trimMoney(value) {
    return String(value).replace(/\\.00$/, "");
  }
  function refreshPricing() {
    var cnyPerCredit = Number((document.getElementById("cnyPerCredit") || {}).value || 0);
    var markup = Number((document.getElementById("textMarkup") || {}).value || 0);
    document.querySelectorAll("[data-price-row]").forEach(function (row) {
      var costIn = Number((row.querySelector("[data-cost-input]") || {}).value || 0);
      var costOut = Number((row.querySelector("[data-cost-output]") || {}).value || 0);
      var inCell = row.querySelector("[data-preview-input]");
      var outCell = row.querySelector("[data-preview-output]");
      if (inCell && cnyPerCredit > 0) inCell.textContent = trimMoney((costIn * markup / cnyPerCredit).toFixed(2));
      if (outCell && cnyPerCredit > 0) outCell.textContent = trimMoney((costOut * markup / cnyPerCredit).toFixed(2));
    });
    document.querySelectorAll("[data-image-row]").forEach(function (row) {
      var credits = Number((row.querySelector("[data-image-credits]") || {}).value || 0);
      var cost = Number((row.querySelector("[data-image-cost]") || {}).value || 0);
      var userYuan = row.querySelector("[data-image-user-yuan]");
      var costYuan = row.querySelector("[data-image-cost-yuan]");
      if (userYuan && cnyPerCredit > 0) userYuan.textContent = "¥" + (credits * cnyPerCredit).toFixed(2);
      if (costYuan) costYuan.textContent = "¥" + cost.toFixed(4).replace(/0+$/, "").replace(/\\.$/, "");
    });
  }
  document.addEventListener("input", function (event) {
    var target = event.target;
    if (!(target instanceof Element)) return;
    if (target.matches("[data-cost-input],[data-cost-output],[data-image-credits],[data-image-cost],#cnyPerCredit,#textMarkup")) refreshPricing();
    /* 用户列表客户端搜索：只过滤当前已渲染行（规格 §4.1，不宣称服务端全量搜索）。 */
    if (target.id === "user-search") {
      var keyword = target.value.trim().toLowerCase();
      var visible = 0;
      document.querySelectorAll("[data-user-row]").forEach(function (row) {
        var hay = ((row.querySelector("[data-user-search]") || {}).getAttribute ? row.querySelector("[data-user-search]").getAttribute("data-user-search") : "") || "";
        var hit = !keyword || hay.toLowerCase().indexOf(keyword) !== -1;
        row.hidden = !hit;
        if (hit) visible += 1;
      });
      var empty = document.getElementById("user-search-empty");
      if (empty) empty.hidden = visible !== 0;
    }
  });

  /* ── 添加/调整模型：选服务商 → 填密钥 → 获取可用模型 → 测试连接 ──
     密钥只在本次请求里发给同源后端，不写入页面、不存浏览器存储。
     交互参照 magpie（yetone/magpie）的添加渠道表单：预设只问密钥、可粘贴 curl 自动填、
     获取模型仅查询不保存、模型列表可筛选点选、每个模型一枚测试状态点。 */
  ${PASTE_PARSE_JS}
  function setProbeStatus(box, kind, text) {
    var status = box.querySelector("[data-probe-status]");
    if (!status) return;
    status.className = "probe-status" + (kind ? " " + kind : "");
    status.textContent = text || "";
  }
  function sanitizeModelName(value) {
    return String(value || "").replace(/[^A-Za-z0-9._:-]+/g, "-").replace(/^[^A-Za-z0-9]+/, "").slice(0, 64);
  }
  function clearPickBox(box) {
    var pickBox = box.querySelector("[data-model-pick-box]");
    if (pickBox) pickBox.hidden = true;
    var chips = box.querySelector("[data-model-chips]");
    if (chips) {
      while (chips.firstChild) chips.removeChild(chips.firstChild);
    }
    var filter = box.querySelector("[data-model-filter]");
    if (filter) { filter.value = ""; filter.hidden = true; }
    var count = box.querySelector("[data-model-count]");
    if (count) count.textContent = "";
    var more = box.querySelector("[data-model-more]");
    if (more) { more.hidden = true; more.textContent = ""; }
    box._probeModels = [];
    box._testStates = {};
  }
  function syncVendorMeta(box) {
    var select = box.querySelector("[data-vendor]");
    var opt = select && select.options ? select.options[select.selectedIndex] : null;
    var url = opt ? opt.getAttribute("data-keys-url") || "" : "";
    var link = box.querySelector("[data-keys-link]");
    if (!link) return;
    if (url) { link.href = url; link.hidden = false; }
    else { link.removeAttribute("href"); link.hidden = true; }
  }
  function syncVendorFromBase(box) {
    var baseEl = box.querySelector("[data-apibase]");
    var select = box.querySelector("[data-vendor]");
    if (!baseEl || !select) return;
    var normalized = String(baseEl.value || "").trim().replace(/\\/+$/, "");
    var match = "custom";
    for (var i = 0; i < select.options.length; i++) {
      var option = select.options[i];
      if (option.getAttribute("data-base") === normalized) { match = option.value; break; }
    }
    select.value = match;
    syncVendorMeta(box);
  }
  /* 模型列表画成可点选的标签（单选用途：平台里一行模型只对应一个上游模型）。
     数量多时提供筛选框，最多画 120 个，其余提示用关键词缩小范围。 */
  function renderModelChips(box) {
    var chips = box.querySelector("[data-model-chips]");
    if (!chips) return;
    var list = Array.isArray(box._probeModels) ? box._probeModels : [];
    var states = box._testStates || {};
    var upstreamEl = box.querySelector("[data-upstream]");
    var selected = upstreamEl ? String(upstreamEl.value || "").trim() : "";
    var filterEl = box.querySelector("[data-model-filter]");
    var keyword = filterEl ? String(filterEl.value || "").trim().toLowerCase() : "";
    var matched = keyword ? list.filter(function (id) { return id.toLowerCase().indexOf(keyword) !== -1; }) : list;
    var shown = matched.slice(0, 120);
    while (chips.firstChild) chips.removeChild(chips.firstChild);
    if (!shown.length) {
      var none = document.createElement("span");
      none.className = "sub";
      none.textContent = keyword ? "没有匹配「" + keyword + "」的模型，换个关键词试试。" : "没有可选的模型。";
      chips.appendChild(none);
    }
    shown.forEach(function (id) {
      var chip = document.createElement("button");
      chip.type = "button";
      chip.className = "mchip" + (id === selected ? " on" : "");
      chip.setAttribute("data-model-chip", "");
      chip.setAttribute("data-pick-id", id);
      chip.setAttribute("role", "option");
      chip.setAttribute("aria-selected", id === selected ? "true" : "false");
      chip.title = id + "（点一下填入）";
      var dot = document.createElement("span");
      dot.className = "tdot";
      chip.appendChild(dot);
      chip.appendChild(document.createTextNode(id));
      if (states[id]) chip.setAttribute("data-test-state", states[id]);
      chips.appendChild(chip);
    });
    var count = box.querySelector("[data-model-count]");
    if (count) count.textContent = keyword ? "符合 " + matched.length + " 个 / 共 " + list.length + " 个" : "共 " + list.length + " 个";
    var more = box.querySelector("[data-model-more]");
    if (more) {
      if (matched.length > shown.length) {
        more.hidden = false;
        more.textContent = "还有 " + (matched.length - shown.length) + " 个没显示，输入关键词可以缩小范围。";
      } else { more.hidden = true; more.textContent = ""; }
    }
  }
  function postProbe(url, params) {
    return fetch(url, {
      method: "POST",
      credentials: "same-origin",
      headers: { "content-type": "application/x-www-form-urlencoded;charset=UTF-8", "accept": "application/json" },
      body: params.toString()
    }).then(function (response) {
      return response.json().then(function (data) { return data; }, function () {
        return { ok: false, message: response.status === 429 ? "探测太频繁了，请等一分钟再试。" : "服务器返回了看不懂的内容，请稍后再试。" };
      });
    }, function () {
      return { ok: false, message: "请求没有发出去，请检查网络后再试。" };
    });
  }
  document.addEventListener("change", function (event) {
    var target = event.target;
    if (!(target instanceof Element)) return;
    if (target.matches("[data-vendor]")) {
      var box = target.closest("[data-model-flow]");
      if (!box) return;
      var option = target.options ? target.options[target.selectedIndex] : null;
      var base = option ? option.getAttribute("data-base") || "" : "";
      var apiBaseInput = box.querySelector("[data-apibase]");
      if (base && apiBaseInput) apiBaseInput.value = base;
      if (!base && apiBaseInput) apiBaseInput.focus();
      clearPickBox(box);
      setProbeStatus(box, "", "");
      syncVendorMeta(box);
      return;
    }
    if (target.matches("[data-kind]")) {
      var flowKind = target.closest("[data-model-flow]");
      if (!flowKind) return;
      var textOnly = flowKind.querySelectorAll("[data-text-pricing]");
      for (var i = 0; i < textOnly.length; i++) textOnly[i].hidden = target.value === "image";
      return;
    }
  });
  document.addEventListener("input", function (event) {
    var target = event.target;
    if (!(target instanceof Element)) return;
    if (target.matches("[data-model-filter]")) {
      var filterBox = target.closest("[data-model-flow]");
      if (filterBox) renderModelChips(filterBox);
      return;
    }
    if (target.matches("[data-apibase],[data-apikey]")) {
      var box = target.closest("[data-model-flow]");
      if (!box) return;
      clearPickBox(box);
      setProbeStatus(box, "", "");
      if (target.matches("[data-apibase]")) syncVendorFromBase(box);
    }
  });
  /* 把服务商的 curl 示例、环境变量行或「地址 + Key」两行文字粘进接口地址/API Key 框时，
     自动拆开填到对应字段（借鉴 magpie 的 curlOf / envOf / plainOf）。 */
  document.addEventListener("paste", function (event) {
    var target = event.target;
    if (!(target instanceof Element)) return;
    if (!target.matches("[data-apibase],[data-apikey]")) return;
    var data = event.clipboardData || window.clipboardData;
    var text = data ? data.getData("text") : "";
    var parsed = parseSetupPaste(text);
    if (!parsed) return;
    var box = target.closest("[data-model-flow]");
    if (!box) return;
    event.preventDefault();
    var took = [];
    if (parsed.apiBase) {
      var baseEl = box.querySelector("[data-apibase]");
      if (baseEl) { baseEl.value = parsed.apiBase; took.push("接口地址"); }
    }
    if (parsed.apiKey) {
      var keyEl = box.querySelector("[data-apikey]");
      if (keyEl) { keyEl.value = parsed.apiKey; took.push("API Key"); }
    }
    if (parsed.model) {
      var upEl = box.querySelector("[data-upstream]");
      if (upEl && !String(upEl.value || "").trim()) { upEl.value = parsed.model; took.push("模型 " + parsed.model); }
      var nmEl = box.querySelector("[data-modelname]");
      if (nmEl && !String(nmEl.value || "").trim()) nmEl.value = sanitizeModelName(parsed.model);
    }
    syncVendorFromBase(box);
    clearPickBox(box);
    var bad = parsed.protocol && parsed.protocol !== "openai";
    var message = took.length ? "已从粘贴的内容里读出并填好：" + took.join(" · ") + "。" : "粘贴的内容里没有可直接填入的字段。";
    if (bad) message += "注意：这段示例不是 OpenAI 对话接口（本平台只接 OpenAI 兼容的 /chat/completions），请核对接口地址。";
    if (parsed.placeholder) message += "示例里的密钥是占位符，请换成你自己的 API Key。";
    setProbeStatus(box, bad ? "err" : "ok", message);
  });
  document.addEventListener("click", function (event) {
    var target = event.target;
    if (!(target instanceof Element)) return;
    var eyeBtn = target.closest("[data-key-eye]");
    if (eyeBtn) {
      var eyeBox = eyeBtn.closest("[data-model-flow]");
      var keyInput = eyeBox ? eyeBox.querySelector("[data-apikey]") : null;
      if (keyInput) {
        var showing = keyInput.type === "text";
        keyInput.type = showing ? "pass" + "word" : "text";
        eyeBtn.textContent = showing ? "显示" : "隐藏";
        eyeBtn.setAttribute("aria-pressed", showing ? "false" : "true");
        eyeBtn.setAttribute("title", showing ? "显示刚填的密钥" : "隐藏密钥");
        keyInput.focus();
      }
      return;
    }
    var chip = target.closest("[data-model-chip]");
    if (chip) {
      var chipBox = chip.closest("[data-model-flow]");
      if (!chipBox) return;
      var picked = chip.getAttribute("data-pick-id") || "";
      if (!picked) return;
      var upField = chipBox.querySelector("[data-upstream]");
      if (upField) upField.value = picked;
      var nameField = chipBox.querySelector("[data-modelname]");
      if (nameField && !String(nameField.value || "").trim()) nameField.value = sanitizeModelName(picked);
      renderModelChips(chipBox);
      return;
    }
    var modelsBtn = target.closest("[data-probe-models]");
    var testBtn = target.closest("[data-probe-test]");
    if (!modelsBtn && !testBtn) return;
    var box = target.closest("[data-model-flow]");
    if (!box) return;
    function field(selector) {
      var el = box.querySelector(selector);
      return el ? String(el.value || "").trim() : "";
    }
    var apiBase = field("[data-apibase]");
    var apiKey = field("[data-apikey]");
    var upstreamValue = field("[data-upstream]");
    var kindValue = field("[data-kind]") === "image" ? "image" : "text";
    var modelId = box.getAttribute("data-model-id") || "";
    if (!apiBase) { setProbeStatus(box, "err", "请先填写接口地址（选服务商会自动填好）。"); return; }
    if (!apiKey && !modelId) { setProbeStatus(box, "err", "请先粘贴 API Key（渠道密钥）。"); return; }
    var params = new URLSearchParams();
    params.set("apiBase", apiBase);
    params.set("apiKey", apiKey);
    if (modelId) params.set("modelId", modelId);
    if (modelsBtn) {
      modelsBtn.disabled = true;
      setProbeStatus(box, "busy", "正在向服务商查询可用模型（只查询，不会保存）…");
      postProbe("/admin/models/probe", params).then(function (data) {
        modelsBtn.disabled = false;
        if (!data || !data.ok) {
          clearPickBox(box);
          setProbeStatus(box, "err", (data && data.message) || "获取失败，请稍后再试。");
          return;
        }
        var list = Array.isArray(data.models) ? data.models : [];
        var pickBox = box.querySelector("[data-model-pick-box]");
        var filterEl = box.querySelector("[data-model-filter]");
        if (!pickBox) return;
        box._probeModels = list;
        box._testStates = {};
        if (!list.length) {
          clearPickBox(box);
          setProbeStatus(box, "err", "密钥有效，但上游没有返回任何模型。请在「渠道里的模型名」里手动填写。");
          return;
        }
        if (filterEl) { filterEl.value = ""; filterEl.hidden = list.length <= 24; }
        pickBox.hidden = false;
        renderModelChips(box);
        var seconds = data.durationMs ? "，耗时 " + (data.durationMs / 1000).toFixed(1) + " 秒" : "";
        if (upstreamValue) {
          if (list.indexOf(upstreamValue) !== -1) {
            setProbeStatus(box, "ok", "找到 " + list.length + " 个可用模型" + seconds + "。当前填写的「" + upstreamValue + "」还在列表里，已选中。");
          } else {
            setProbeStatus(box, "err", "找到 " + list.length + " 个可用模型" + seconds + "。注意：当前填写的「" + upstreamValue + "」不在列表里，可能已下线或改名，请重新选一个。");
          }
          return;
        }
        setProbeStatus(box, "ok", "找到 " + list.length + " 个可用模型" + seconds + "。点一个模型名就会填入，列表只用于挑选，不会自动保存。");
      });
      return;
    }
    if (!upstreamValue) { setProbeStatus(box, "err", "请先点「获取可用模型」选一个模型，或在「渠道里的模型名」里手动填写。"); return; }
    params.set("upstreamModel", upstreamValue);
    params.set("kind", kindValue);
    testBtn.disabled = true;
    var testStates = box._testStates || (box._testStates = {});
    testStates[upstreamValue] = "busy";
    renderModelChips(box);
    setProbeStatus(box, "busy", "正在用「" + upstreamValue + "」连接上游测试…");
    postProbe("/admin/models/test", params).then(function (data) {
      testBtn.disabled = false;
      if (!data) {
        testStates[upstreamValue] = "bad";
        renderModelChips(box);
        setProbeStatus(box, "err", "测试没有返回结果，请稍后再试。");
        return;
      }
      testStates[upstreamValue] = data.ok ? "ok" : "bad";
      renderModelChips(box);
      var seconds = data.durationMs ? "（" + (data.durationMs / 1000).toFixed(1) + " 秒）" : "";
      setProbeStatus(box, data.ok ? "ok" : "err", (data.message || (data.ok ? "连接正常。" : "连接失败。")) + (data.ok ? seconds : ""));
    });
  });
  document.querySelectorAll("[data-model-flow]").forEach(syncVendorMeta);
  refreshPricing();
})();
</script>`;

/** 左侧分组导航（规格 §2.1）：三组七页，顺序固定。 */
function adminNavigation(activeTab: AdminTab): string {
  const groups: Array<[string, Array<[AdminTab, string, string]>]> = [
    ["运营管理", [
      ["users", "用户管理", "/admin"],
      ["invites", "邀请码管理", "/admin/invites"],
    ]],
    ["财务与用量", [
      ["credits", "积分与定价", "/admin/credits"],
      ["usage", "用量与成本", "/admin/usage"],
    ]],
    ["Agent 基础设施", [
      ["instances", "工作台实例", "/admin/instances"],
      ["models", "模型管理", "/admin/models"],
      ["routes", "路由组（主备）", "/admin/routes"],
      ["plugins", "插件管理", "/admin/plugins"],
      ["radar", "商机服务管理", "/admin/radar"],
    ]],
  ];
  return groups
    .map(([title, items]) => `<div class="nav-group">
      <div class="nav-group-title">${escapeHtml(title)}</div>
      ${items.map(([key, label, href]) => `<a href="${href}" class="${key === activeTab ? "active" : ""}">${escapeHtml(label)}</a>`).join("")}
    </div>`)
    .join("");
}

export function layout(
  title: string,
  body: string,
  tab: AdminTab = "none",
  section = "平台管理",
  chrome: "admin" | "account" = "admin",
): string {
  const sidebar = `<aside class="admin-sidebar">
    <div class="brand">
      <div class="brand-badge">研</div>
      <div><b>研学实践宝</b><span>${escapeHtml(section)}控制台</span></div>
    </div>
    <nav class="admin-nav">${tab === "none" ? "" : adminNavigation(tab)}</nav>
    <div class="admin-account">
      <div class="who-name">${chrome === "admin" ? "管理员" : "我的账号"}</div>
      <a href="/">${chrome === "admin" ? "返回账号页" : "返回我的账号"}</a>
      <form class="inline" method="post" action="/logout"><button type="submit">退出登录</button></form>
    </div>
  </aside>`;
  return `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex, nofollow">
<title>${escapeHtml(title)} · 研学实践宝</title>
<style>${ADMIN_CSS}</style>
</head>
<body>
<div class="admin-shell">
  ${sidebar}
  <div class="admin-main">
    <header class="admin-topbar">平台管理 / ${escapeHtml(title)}</header>
    <div class="admin-content">
      ${body}
    </div>
  </div>
</div>
${ADMIN_SCRIPT}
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
  if (!view.instanceStatus) return `<span class="muted">未创建工作台</span>`;
  const running = view.instanceStatus === "ready" || view.instanceStatus === "idle";
  return `<span class="pill ${running ? "ok" : "off"}" title="${escapeHtml(view.instanceStatus)}">${escapeHtml(instanceStatusLabel(view.instanceStatus))}</span>`;
}

function userRows(users: AdminUserView[]): string {
  return users
    .map((view) => {
      const isAdmin = view.role === "admin";
      const actions = isAdmin
        ? `<details class="row-menu">
             <summary>更多操作</summary>
             <div class="menu">
               <a href="/admin/users/${encodeURIComponent(view.id)}/learning"><button class="small" type="button">企业学习试点</button></a>
               <form class="inline" method="post" action="/admin/users/${encodeURIComponent(view.id)}/demote"
                     data-confirm="取消管理员后，该账号将不能再打开管理后台。确定取消？">
                 <button class="small" type="submit">取消管理员</button>
               </form>
             </div>
           </details>`
        : `<details class="row-menu">
             <summary>更多操作</summary>
             <div class="menu">
               <a href="/admin/users/${encodeURIComponent(view.id)}/learning"><button class="small" type="button">企业学习试点</button></a>
               <form class="inline" method="post" action="/admin/users/${encodeURIComponent(view.id)}/promote"
                     data-confirm="设为管理员后，该账号可以打开管理后台，拥有和你相同的全部管理权力（包括调整积分、停用账号）。确定设置？">
                 <button class="small" type="submit">设为管理员</button>
               </form>
               <form class="inline" method="post" action="/admin/users/${encodeURIComponent(view.id)}/${view.status === "active" ? "disable" : "enable"}"
                     data-confirm="${view.status === "active" ? "停用后该账号会立即被踢下线，工作台也会停止（数据保留）。确定停用？" : "恢复后该账号可以重新登录。确定恢复？"}">
                 <button class="small" type="submit">${view.status === "active" ? "停用账号" : "恢复账号"}</button>
               </form>
               <a href="/admin/users/${encodeURIComponent(view.id)}/delete"><button class="small danger" type="button">删除数据</button></a>
             </div>
           </details>`;
      return `<tr data-user-row>
        <td data-user-search="${escapeHtml(view.username)} ${escapeHtml(view.displayName ?? "")}"><span class="uname">${escapeHtml(view.username)}</span><span class="sub">${escapeHtml(view.displayName ?? "未填写称呼")}</span></td>
        <td><span class="pill ${isAdmin ? "warn" : "off"}">${isAdmin ? "管理员" : "用户"}</span></td>
        <td><span class="pill ${view.status === "active" ? "ok" : "off"}">${escapeHtml(USER_STATUS_LABELS[view.status] ?? view.status)}</span></td>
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

// ── 实例监控 ────────────────────────────────────────────────────

function instanceRows(instances: AdminInstanceView[]): string {
  if (instances.length === 0) {
    return `<tr><td colspan="7"><span class="muted">当前没有运行中的实例。</span></td></tr>`;
  }
  return instances
    .map((view) => {
      const who = view.prewarm
        ? `<span class="pill mock">平台备用工作台</span>`
        : `<span class="uname">${escapeHtml(view.username ?? "未知用户")}</span><span class="sub">${escapeHtml(view.tenantId ?? "")}</span>`;
      const running = view.status === "ready" || view.status === "idle";
      return `<tr>
        <td>${who}</td>
        <td><span class="pill ${running ? "ok" : "off"}" title="${escapeHtml(view.status)}">${escapeHtml(instanceStatusLabel(view.status))}</span><span class="sub">${escapeHtml(view.host ?? "")}</span></td>
        <td><span class="sub t-time">${fmtTime(view.createdAt)}</span></td>
        <td><span class="num">${fmtIdle(view.idleMs)}</span>${view.activeConnections > 0 ? `<span class="sub">${view.activeConnections} 个活跃连接</span>` : ""}</td>
        <td><span class="num">${fmtBytes(view.memoryBytes)}</span></td>
        <td><span class="sub">${escapeHtml(view.id)}</span></td>
        <td style="text-align:right">
          <form class="inline" method="post" action="/admin/instances/${encodeURIComponent(view.id)}/reclaim"
                data-confirm="${view.prewarm ? "移除这个平台备用实例后系统会自动补回来。确定移除？" : "立即停止这个工作台（文件和数据保留，下次访问自动重启）。确定停止？"}">
            <button class="small danger" type="submit">${view.prewarm ? "移除备用工作台" : "停止工作台（数据保留）"}</button>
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
    `<h1>工作台实例</h1>
     <p class="muted">查看正在运行的工作台。停止后会释放内存，文件和数据保留，老师下次访问时自动重启。</p>
     ${options.flash ? `<div class="flash ${options.flash.kind}">${escapeHtml(options.flash.text)}</div>` : ""}
     <section class="glass card">
       <h2>运行中的工作台（${options.instances.length}）</h2>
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
  if (!row || row[key] === null || row[key] === undefined) return `<span class="pill warn">不可用</span>`;
  const value = row[key]! as number;
  if (key.endsWith("SpendCny")) return fmtCny(value, mock);
  if (key.endsWith("Credits")) return `<span class="num">${fmtCredits(value)}</span>`;
  return fmtInt(value);
}

function usageRows(rows: AdminUserView[], mock: boolean): string {
  return rows
    .map((view) => `<tr>
      <td><span class="uname">${escapeHtml(view.username)}</span><span class="sub">${escapeHtml(view.displayName ?? "")}</span></td>
      <td>${usageStat(view.stats, "todayPriceCredits", mock)}</td>
      <td>${usageStat(view.stats, "todaySpendCny", mock)}</td>
      <td>${usageStat(view.stats, "todayEvents", mock)}</td>
      <td>${usageStat(view.stats, "todayTokens", mock)}</td>
      <td>${usageStat(view.stats, "todayImages", mock)}</td>
      <td>${usageStat(view.stats, "totalPriceCredits", mock)}</td>
    </tr>`)
    .join("");
}

export function renderAdminUsagePage(options: {
  rows: AdminUserView[];
  totals: UsageTotals;
  /** 1 积分折合人民币，用于把「今日消耗积分」换算成老板能读的钱。 */
  cnyPerCredit?: number | null;
  /** LiteLLM 原生 Dashboard 的地址（管理员会话门后）；空则不展示入口。 */
  litellmUiUrl?: string | null;
  flash?: { kind: "ok" | "err"; text: string } | null;
}): string {
  const totals = options.totals;
  const mock = totals.mock;
  const day = totals.day;
  const cnyPerCredit = options.cnyPerCredit ?? null;
  const approxYuan = totals.todayPriceCredits === null || cnyPerCredit === null
    ? null
    : totals.todayPriceCredits * cnyPerCredit;
  const sourceNote = totals.source === "ledger"
    ? `<p class="muted">本页与「积分与定价」同源：每次文本对话 / 生图记账时就写下了用户和自然日，不依赖会轮换的网关密钥。模型网关后台可能还包含技术测试流量，只作为原始旁证。</p>`
    : totals.source === "unavailable"
      ? `<p class="muted">积分账本暂时读不到（连接失败或尚未迁移）。这不是「今天没花钱」，请稍后刷新或查看「积分与定价」。</p>`
      : `<p class="muted">当前按模型网关账本统计；密钥轮换后历史归属可能不完整，建议启用积分账本口径。</p>`;
  const partialNote = totals.partial
    ? `<p class="muted">标记「不可用」的列是该数据源读不到（未配置或连接失败），不是 0；汇总是可用部分的如实相加。</p>`
    : "";
  const mockNote = mock
    ? `<p class="muted">当前是 mock 网关模式，数字为按账号派生的确定性示例值（标「示例」），不是真实账单。</p>`
    : "";
  // LiteLLM 根地址会落到英文 Swagger；真正的后台在 /ui/。
  const uiUrl = options.litellmUiUrl
    ? options.litellmUiUrl.replace(/\/+$/, "") + "/ui/"
    : null;
  const uiLink = uiUrl
    ? `<p><a href="${escapeHtml(uiUrl)}" target="_blank" rel="noopener noreferrer"><button class="small" type="button">查看模型网关后台（技术页面）↗</button></a>
       <span class="muted" style="margin-left:10px">该页面使用美元且统计口径不同，本页中文数据为运营口径。</span></p>`
    : "";
  // 周条：星期几为主读数（今天/昨天直译），日期为辅；选中态交给 CSS，不再用「所选」文字。
  const weekdays = ["周日", "周一", "周二", "周三", "周四", "周五", "周六"];
  const todayKey = new Date(Date.now() + 8 * 3600_000).toISOString().slice(0, 10);
  const yesterdayKey = new Date(Date.now() + 8 * 3600_000 - 24 * 3600_000).toISOString().slice(0, 10);
  const dayLinks = totals.days
    .map((d) => {
      const wd = d === todayKey ? "今天" : d === yesterdayKey ? "昨天" : weekdays[new Date(`${d}T00:00:00+08:00`).getDay()];
      return `<a class="day-chip${d === day ? " on" : ""}${d === todayKey ? " today" : ""}" href="/admin/usage?day=${encodeURIComponent(d)}"><span class="wd">${wd}</span><span class="dt">${d.slice(5)}</span></a>`;
    })
    .join("");
  const card = (label: string, value: string, hint = "") =>
    `<div class="stat glass"><span class="muted">${label}</span><b>${value}</b>${hint ? `<span class="sub">${hint}</span>` : ""}</div>`;
  return layout(
    "用量面板",
    `<h1>用量与成本</h1>
     <p class="muted">按北京时间查看老师的积分消耗、平台成本和使用次数。</p>
     ${sourceNote}
     ${uiLink}
     ${mockNote}${partialNote}
     ${options.flash ? `<div class="flash ${options.flash.kind}">${escapeHtml(options.flash.text)}</div>` : ""}
     <div class="day-strip" role="group" aria-label="选择日期">${dayLinks}</div>
     <div class="stats six">
       ${card("当日消耗（积分）", totals.todayPriceCredits === null ? "—" : fmtCredits(totals.todayPriceCredits),
         approxYuan === null ? "" : `约 ¥${approxYuan.toFixed(2)}`)}
       ${card("当日平台成本", totals.todaySpendCny === null ? "—" : fmtCnyExact(totals.todaySpendCny), "上游实际支出")}
       ${card("当日对话次数", totals.todayEvents === null ? "—" : totals.todayEvents.toLocaleString("en-US"), "文本 + 生图记账条数")}
       ${card("当日文本 token", totals.todayTokens === null ? "—" : totals.todayTokens.toLocaleString("en-US"))}
       ${card("当日生图张数", totals.todayImages === null ? "—" : String(totals.todayImages))}
       ${card("累计消耗（积分）", totals.totalPriceCredits === null ? "—" : fmtCredits(totals.totalPriceCredits))}
     </div>
     <section class="glass card">
       <h2>每位老师的用量（${escapeHtml(day)}）</h2>
       <div class="table-scroll">
       <table>
         <thead><tr><th>用户</th><th>当日消耗（积分）</th><th>当日成本</th><th>当日次数</th><th>当日 token</th><th>当日生图</th><th>累计消耗（积分）</th></tr></thead>
         <tbody>${usageRows(options.rows, mock)}</tbody>
       </table>
       </div>
     </section>`,
    "usage",
  );
}

// ── 模型管理（2026-12-04；2026-12-18 加入服务商预设、获取可用模型、测试连接、调整模型） ──

/** 常用服务商预设（均为 OpenAI 兼容接口，与网关 addModel 的 openai/ 前缀匹配）。地址仅是缺省值，可随时改。 */
export type VendorPresetGroup = "cn" | "relay" | "global";

export interface VendorPreset {
  id: string;
  label: string;
  apiBase: string;
  group: VendorPresetGroup;
  /** 服务商后台的 API Key 页面（取自 magpie internal/provider/presets.go 的 KeysURL，去掉其推广参数）。 */
  keysUrl?: string;
  /** 套餐 / 区域备注。 */
  note?: string;
}

/**
 * 常用服务商预设：数据直接对照开源项目 magpie（github.com/yetone/magpie，MIT）
 * 的 internal/provider/presets.go（main 分支，2026-12）。地址均是 OpenAI 兼容入口（与网关 addModel 的
 * openai/ 前缀匹配），选预设只填接口地址，密钥仍需管理员自己到服务商后台获取。
 * 同一家厂商的「按量付费 / 套餐」地址不同（magpie 里是 Region），这里拆成独立选项。
 */
export const VENDOR_PRESETS: VendorPreset[] = [
  { id: "deepseek", label: "DeepSeek 深度求索", apiBase: "https://api.deepseek.com/v1", group: "cn", keysUrl: "https://platform.deepseek.com/api_keys" },
  { id: "moonshot-cn", label: "月之暗面 Kimi（国内站）", apiBase: "https://api.moonshot.cn/v1", group: "cn", keysUrl: "https://platform.kimi.com/console/api-keys" },
  { id: "minimax-cn", label: "MiniMax（国内站）", apiBase: "https://api.minimaxi.com/v1", group: "cn", keysUrl: "https://platform.minimaxi.com/user-center/basic-information/interface-key" },
  { id: "zhipu", label: "智谱 BigModel（GLM 按量付费）", apiBase: "https://open.bigmodel.cn/api/paas/v4", group: "cn", keysUrl: "https://open.bigmodel.cn/usercenter/proj-mgmt/apikeys" },
  { id: "zhipu-coding", label: "智谱 BigModel（GLM Coding Plan 套餐）", apiBase: "https://open.bigmodel.cn/api/coding/paas/v4", group: "cn", keysUrl: "https://open.bigmodel.cn/usercenter/proj-mgmt/apikeys", note: "套餐专用地址" },
  { id: "dashscope", label: "阿里云百炼（通义千问）", apiBase: "https://dashscope.aliyuncs.com/compatible-mode/v1", group: "cn", keysUrl: "https://bailian.console.aliyun.com/?tab=model#/api-key" },
  { id: "volcengine", label: "火山方舟（按量付费）", apiBase: "https://ark.cn-beijing.volces.com/api/v3", group: "cn", keysUrl: "https://ark.volcengine.com/region:cn-beijing/apikey" },
  { id: "volcengine-coding", label: "火山方舟（Coding Plan 套餐）", apiBase: "https://ark.cn-beijing.volces.com/api/coding/v3", group: "cn", keysUrl: "https://ark.volcengine.com/region:cn-beijing/apikey", note: "套餐专用地址" },
  { id: "volcengine-agent", label: "火山方舟（Agent Plan 套餐）", apiBase: "https://ark.cn-beijing.volces.com/api/plan/v3", group: "cn", keysUrl: "https://ark.volcengine.com/region:cn-beijing/apikey", note: "套餐专用地址" },
  { id: "stepfun", label: "阶跃星辰 StepFun", apiBase: "https://api.stepfun.com/v1", group: "cn", keysUrl: "https://platform.stepfun.com/interface-key" },
  { id: "tencent", label: "腾讯云 TokenHub（按量付费）", apiBase: "https://tokenhub.tencentmaas.com/v1", group: "cn", keysUrl: "https://console.cloud.tencent.com/tokenhub/apikey" },
  { id: "qianfan", label: "百度千帆（按量付费）", apiBase: "https://qianfan.baidubce.com/v2", group: "cn", keysUrl: "https://console.bce.baidu.com/iam/#/iam/apikey/list" },
  { id: "siliconflow", label: "硅基流动 SiliconFlow（国内站）", apiBase: "https://api.siliconflow.cn/v1", group: "relay", keysUrl: "https://cloud.siliconflow.cn/account/ak" },
  { id: "siliconflow-intl", label: "硅基流动 SiliconFlow（国际站）", apiBase: "https://api.siliconflow.com/v1", group: "relay", keysUrl: "https://cloud.siliconflow.com/account/ak", note: "国际站另注册账号、余额按美元计" },
  { id: "openrouter", label: "OpenRouter（聚合渠道）", apiBase: "https://openrouter.ai/api/v1", group: "relay", keysUrl: "https://openrouter.ai/keys" },
  { id: "openai", label: "OpenAI", apiBase: "https://api.openai.com/v1", group: "global", keysUrl: "https://platform.openai.com/api-keys" },
  { id: "gemini", label: "Google Gemini（OpenAI 兼容）", apiBase: "https://generativelanguage.googleapis.com/v1beta/openai", group: "global", keysUrl: "https://aistudio.google.com/apikey", note: "Gemini Developer API" },
  { id: "moonshot", label: "月之暗面 Kimi（国际站）", apiBase: "https://api.moonshot.ai/v1", group: "global", keysUrl: "https://platform.kimi.ai/console/api-keys" },
  { id: "minimax", label: "MiniMax（国际站）", apiBase: "https://api.minimax.io/v1", group: "global", keysUrl: "https://platform.minimax.io/user-center/basic-information/interface-key" },
];

export const VENDOR_GROUP_LABELS: Record<VendorPresetGroup, string> = {
  cn: "国内服务商（厂商直连）",
  relay: "聚合 / 中转渠道（一个密钥用多家模型）",
  global: "海外服务商",
};

interface ModelFormValues {
  modelName: string;
  kind: "text" | "image";
  apiBase: string;
  upstreamModel: string;
  displayPrice: string;
  inputPrice: string;
  outputPrice: string;
  contextWindow: string;
  maxTokens: string;
}

const EMPTY_MODEL_FORM: ModelFormValues = {
  modelName: "",
  kind: "text",
  apiBase: "",
  upstreamModel: "",
  displayPrice: "",
  inputPrice: "",
  outputPrice: "",
  contextWindow: "",
  maxTokens: "",
};

function vendorOptions(apiBase: string): string {
  const normalized = apiBase.trim().replace(/\/+$/, "");
  const matched = VENDOR_PRESETS.find((preset) => preset.apiBase === normalized);
  const custom = `<option value="custom" data-base=""${matched ? "" : " selected"}>自定义（OpenAI 兼容接口，手动填地址）</option>`;
  const groups: VendorPresetGroup[] = ["cn", "relay", "global"];
  const grouped = groups
    .map((group) => {
      const items = VENDOR_PRESETS.filter((preset) => preset.group === group)
        .map((preset) => {
          // 属性顺序保持 value → data-base → selected → data-keys-url（测试与脚本都按这个读）。
          const selected = matched?.id === preset.id ? " selected" : "";
          const keys = preset.keysUrl ? ` data-keys-url="${escapeHtml(preset.keysUrl)}"` : "";
          const title = preset.note ? ` title="${escapeHtml(preset.note)}"` : "";
          return `<option value="${escapeHtml(preset.id)}" data-base="${escapeHtml(preset.apiBase)}"${selected}${keys}${title}>${escapeHtml(preset.label)}</option>`;
        })
        .join("");
      return `<optgroup label="${escapeHtml(VENDOR_GROUP_LABELS[group])}">${items}</optgroup>`;
    })
    .join("");
  return custom + grouped;
}

/**
 * 「添加模型」与「调整模型」共用的表单：服务商 → 接口地址 → 密钥 → 获取可用模型 → 测试连接 → 保存。
 * 字段名与 POST /admin/models、POST /admin/models/:id/update 的解析一一对应。
 */
function renderModelForm(opts: { mode: "add" | "edit"; modelId?: string; values: ModelFormValues; publishConfirm: string }): string {
  const v = opts.values;
  const isEdit = opts.mode === "edit";
  const idAttr = opts.modelId ? ` data-model-id="${escapeHtml(opts.modelId)}"` : "";
  const action = isEdit ? `/admin/models/${encodeURIComponent(opts.modelId ?? "")}/update` : "/admin/models";
  const keyPlaceholder = isEdit
    ? "原地址可留空，换地址请填写新密钥"
    : "粘贴服务商给你的密钥（通常以 sk- 开头）；保存后不再显示";
  const textPricingHidden = v.kind === "image" ? " hidden" : "";
  return `<form method="post" action="${action}" data-confirm="${escapeHtml(opts.publishConfirm)}">
    <div class="model-flow" data-model-flow${idAttr}>
      <label for="vendor">服务商</label>
      <select id="vendor" data-vendor>${vendorOptions(v.apiBase)}</select>
      <p class="muted">选服务商会自动填好接口地址；列表里没有就选「自定义」直接填。同一家厂商的「按量付费」和「套餐」地址不同，按你买的选。</p>

      <label for="apiBase">接口地址（URL）</label>
      <input id="apiBase" name="apiBase" required value="${escapeHtml(v.apiBase)}" placeholder="https://api.example.com/v1" data-apibase autocomplete="off">
      <p class="muted">通常以 /v1 结尾。填错时「获取可用模型」会提示原因。</p>

      <div class="field-head">
        <label for="apiKey">API Key（渠道密钥）</label>
        <span class="field-tools">
          <a class="btnlink" data-keys-link target="_blank" rel="noopener noreferrer" hidden>去服务商后台获取密钥 ↗</a>
          <button type="button" class="btnlink" data-key-eye aria-pressed="false" title="显示刚填的密钥">显示</button>
        </span>
      </div>
      <input id="apiKey" name="apiKey" type="password"${isEdit ? "" : " required"} autocomplete="new-password" placeholder="${escapeHtml(keyPlaceholder)}" data-apikey>
      <p class="muted">密钥只保存在服务器上，不进数据库明文，也不会再显示在页面上。支持把服务商的 curl 示例命令、环境变量行或「接口地址 + Key」两行文字，直接粘贴到接口地址或 API Key 输入框里，会自动拆开填好。</p>

      <div class="probe-row">
        <button type="button" data-probe-models>获取可用模型</button>
        <button type="button" data-probe-test>测试连接</button>
      </div>
      <p class="muted">「获取可用模型」只是拿上面的地址和密钥向服务商查询列表，不会保存任何设置；点一下模型名就填入「渠道里的模型名」。</p>
      <div class="probe-status" data-probe-status role="status" aria-live="polite"></div>
      <div class="pick-box" data-model-pick-box hidden>
        <div class="pick-head">
          <label for="modelFilter" style="margin:0">从服务商返回的模型里选一个</label>
          <span class="sub" data-model-count></span>
        </div>
        <input id="modelFilter" class="model-filter" type="search" data-model-filter placeholder="输入关键词筛选模型，例如 deepseek" autocomplete="off" hidden>
        <div class="mchips" data-model-chips role="listbox" aria-label="服务商可用模型"></div>
        <p class="sub" data-model-more hidden></p>
      </div>

      <label for="upstreamModel">渠道里的模型名</label>
      <input id="upstreamModel" name="upstreamModel" value="${escapeHtml(v.upstreamModel)}" placeholder="先点「获取可用模型」再选，或手动填写，例如 deepseek-chat" data-upstream autocomplete="off">
      <p class="muted">这是发给服务商的模型标识，会原样传给上游。</p>

      <label for="modelName">老师看到的名字（模型名）</label>
      <input id="modelName" name="modelName" required value="${escapeHtml(v.modelName)}" placeholder="例如 deepseek-chat" data-modelname autocomplete="off">
      <p class="muted">选了模型会自动填好，可以改成好记的名字。只能用字母、数字、点、下划线、冒号、连字符，不超过 64 个字符。</p>

      <label for="kind">模型用途</label>
      <select id="kind" name="kind" data-kind>
        <option value="text"${v.kind !== "image" ? " selected" : ""}>文字对话（写方案、改文案）</option>
        <option value="image"${v.kind === "image" ? " selected" : ""}>生图（做海报、插图）</option>
      </select>

      <label for="displayPrice">显示价格（人民币）</label>
      <input id="displayPrice" name="displayPrice" required inputmode="decimal" value="${escapeHtml(v.displayPrice)}" placeholder="文字：元/百万字；生图：元/张">

      <details style="margin-top:14px"${isEdit ? " open" : ""}>
        <summary>更多设置（分开的输入/输出单价、上下文长度，可不填）</summary>
        <div data-text-pricing${textPricingHidden}>
          <label for="inputPrice">文字输入单价（元/百万字）</label>
          <input id="inputPrice" name="inputPrice" inputmode="decimal" value="${escapeHtml(v.inputPrice)}" placeholder="留空等于上面的统一单价">
          <label for="outputPrice">文字输出单价（元/百万字）</label>
          <input id="outputPrice" name="outputPrice" inputmode="decimal" value="${escapeHtml(v.outputPrice)}" placeholder="留空等于上面的统一单价">
        </div>
        <label for="contextWindow">一次能读多少字（token，可选）</label>
        <input id="contextWindow" name="contextWindow" inputmode="numeric" value="${escapeHtml(v.contextWindow)}" placeholder="默认 128000">
        <label for="maxTokens">一次最多写多少字（token，可选）</label>
        <input id="maxTokens" name="maxTokens" inputmode="numeric" value="${escapeHtml(v.maxTokens)}" placeholder="默认 8192">
      </details>
      <p class="muted">「测试连接」会用上面的地址、密钥和模型名向服务商真实发一次请求：文字模型会发一句很短的话（产生极少量费用），生图模型只核对模型列表、不会出图。</p>
      <button class="primary" type="submit">${isEdit ? "保存修改并发布" : "添加并发布模型"}</button>
    </div>
  </form>`;
}

function publishConfirmText(live: number | null | undefined, edit = false): string {
  const lead = edit ? "保存后会重建网关里的模型配置" : "发布后会把模型写进模型网关";
  if (live === null || live === undefined) {
    return `${lead}，空闲工作台将滚动重启，使用中的工作台在下次重启时更新。继续？`;
  }
  return `${lead}，当前在线 ${live} 个工作台。空闲工作台将滚动重启，使用中的工作台在下次重启时更新。继续？`;
}

export function renderAdminModelsPage(options: {
  models: PlatformModelRow[];
  builtinText: string[];
  builtinImage: string[];
  /** 当前在线的工作台数量；发布时仅重启空闲实例，确认框要说清影响面。 */
  liveInstances?: number | null;
  /** 最近一次发布/刷新实例的结果，如实展示。 */
  publishNote?: string | null;
  /** 各模型最近一次体检结果（按 model_name 对应）；未体检的不显示。 */
  health?: PlatformModelHealthRow[];
  flash?: { kind: "ok" | "err"; text: string } | null;
}): string {
  const healthByName = new Map((options.health ?? []).map((row) => [row.model_name, row]));
  const builtins = [
    ...options.builtinText.map((id) => ({ id, kind: "文本" })),
    ...options.builtinImage.map((id) => ({ id, kind: "生图" })),
  ]
    .map(
      (row) => `<tr>
        <td><span class="uname">${escapeHtml(row.id)}</span></td>
        <td><span class="pill off">${row.kind}</span></td>
        <td><span class="pill ok">内置</span></td>
        <td><span class="muted">由部署配置提供</span></td>
        <td></td>
      </tr>`,
    )
    .join("");

  // 借鉴 magpie 添加成功后的「把新行亮出来」：列表末尾刚添加的那一行闪一下底色。
  const flashNew = options.flash?.kind === "ok" && options.flash.text.includes("已添加");
  const added = options.models
    .map(
      (row, index) => `<tr${flashNew && index === options.models.length - 1 ? ' class="row-new"' : ""}>
        <td><span class="uname">${escapeHtml(row.model_name)}</span><span class="sub">上游 ${escapeHtml(row.upstream_model)}</span></td>
        <td><span class="pill ${row.kind === "image" ? "warn" : "off"}">${row.kind === "image" ? "生图" : "文本"}</span></td>
        <td><span class="pill ${row.enabled ? "ok" : "off"}">${row.enabled ? "已启用" : "已停用"}</span></td>
        <td><span class="sub">¥${row.display_price_cny}${row.display_price_unit === "per_image" ? " / 张" : " / 百万字"}</span>
            <details><summary>连接信息（技术）</summary><span class="sub">${escapeHtml(row.api_base)}</span></details>
            ${healthByName.get(row.model_name) ? `<span class="sub">上次体检：${healthByName.get(row.model_name)!.status === "ok" ? `<span class="pill ok">正常</span>` : `<span class="pill err">异常</span>`} ${fmtTime(healthByName.get(row.model_name)!.checked_at instanceof Date ? healthByName.get(row.model_name)!.checked_at : new Date(healthByName.get(row.model_name)!.checked_at))}</span>` : ""}</td>
        <td><div class="row-actions">
          <a class="btnlink" href="/admin/models/${encodeURIComponent(row.id)}/edit">调整</a>
          <form class="inline" method="post" action="/admin/models/${encodeURIComponent(row.id)}/delete"
                data-confirm="删除后老师的工作台里将不再出现「${escapeHtml(row.model_name)}」。已经开始的对话不受影响。继续删除？">
            <button class="small danger" type="submit">删除模型</button>
          </form>
        </div></td>
      </tr>`,
    )
    .join("");

  const publishConfirm = publishConfirmText(options.liveInstances);
  return layout(
    "模型管理",
    `<h1>模型管理</h1>
     <p class="muted">配置老师可以使用的文字和生图模型。选服务商、粘贴密钥，就能获取模型列表并测试连接。</p>
     ${options.flash ? `<div class="flash ${options.flash.kind}">${escapeHtml(options.flash.text)}</div>` : ""}
     ${options.publishNote ? `<div class="flash ok">${escapeHtml(options.publishNote)}</div>` : ""}
     <div class="grid">
       <section class="glass card">
         <h2>添加模型</h2>
         ${renderModelForm({ mode: "add", values: EMPTY_MODEL_FORM, publishConfirm })}
       </section>
       <section class="glass card">
         <h2>已配置模型</h2>
         <form method="post" action="/admin/models/republish" style="margin:0 0 10px"
               data-confirm="${escapeHtml(publishConfirm)}">
           <button class="small" type="submit">重新发布配置</button>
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

/** 调整已添加的模型（改地址/密钥/上游模型名/价格/上限）。密钥不回显，留空即不改。 */
export function renderAdminModelEditPage(options: {
  model: PlatformModelRow;
  /** 人民币 → 成本的换算系数，用来把已存成本还原成页面上的元/百万字。 */
  usdPerCny: number;
  liveInstances?: number | null;
  flash?: { kind: "ok" | "err"; text: string } | null;
}): string {
  const row = options.model;
  const kind: "text" | "image" = row.kind === "image" ? "image" : "text";
  const rate = options.usdPerCny;
  const toCnyPerMillion = (costPerToken: number): string => {
    if (!(rate > 0) || !Number.isFinite(costPerToken)) return "";
    return String(Number(((costPerToken * 1_000_000) / rate).toFixed(6)));
  };
  const values: ModelFormValues = {
    modelName: row.model_name,
    kind,
    apiBase: row.api_base,
    upstreamModel: row.upstream_model,
    displayPrice: String(row.display_price_cny),
    inputPrice: kind === "text" ? toCnyPerMillion(Number(row.input_cost_per_token)) : "",
    outputPrice: kind === "text" ? toCnyPerMillion(Number(row.output_cost_per_token)) : "",
    contextWindow: String(row.context_window),
    maxTokens: String(row.max_tokens),
  };
  const publishConfirm = publishConfirmText(options.liveInstances, true);
  return layout(
    "调整模型",
    `<h1>调整模型：${escapeHtml(row.model_name)}</h1>
     <p class="muted"><a href="/admin/models">← 返回模型管理</a></p>
     ${options.flash ? `<div class="flash ${options.flash.kind}">${escapeHtml(options.flash.text)}</div>` : ""}
     <div class="grid">
       <section class="glass card">
         <h2>修改配置</h2>
         <p class="muted">改完地址、密钥或模型名后，先点「测试连接」确认能用，再保存。</p>
         ${renderModelForm({ mode: "edit", modelId: row.id, values, publishConfirm })}
       </section>
       <section class="glass card">
         <h2>这个模型现在的情况</h2>
         <dl class="kv">
           <dt>展示名</dt><dd>${escapeHtml(row.model_name)}</dd>
           <dt>用途</dt><dd>${kind === "image" ? "生图" : "文字对话"}</dd>
           <dt>接口地址</dt><dd>${escapeHtml(row.api_base)}</dd>
           <dt>上游模型</dt><dd>${escapeHtml(row.upstream_model)}</dd>
           <dt>密钥</dt><dd>已保存（不回显），原地址留空表示不改，更换地址请重新填写</dd>
           <dt>添加时间</dt><dd>${fmtTime(row.created_at instanceof Date ? row.created_at : new Date(row.created_at))}</dd>
         </dl>
         <p class="muted" style="margin-top:14px">保存会重建网关里的模型配置并发布；已经开始的对话不受影响。要删除这个模型，请回到模型管理列表操作。</p>
       </section>
     </div>`,
    "models",
  );
}

// ── 路由组（主备 / 渠道池）与渠道体检（2026-12-18） ─────────────

function routeHealthCell(row: PlatformModelHealthRow | undefined): string {
  if (!row) return `<span class="pill off">未体检</span>`;
  const at = fmtTime(row.checked_at instanceof Date ? row.checked_at : new Date(row.checked_at));
  const msg = row.message ? row.message.slice(0, 120) : "";
  if (row.status === "ok") {
    return `<span class="pill ok">正常</span><span class="sub">${at}${row.latency_ms !== null ? ` · ${row.latency_ms} 毫秒` : ""}</span>`;
  }
  return `<span class="pill err" title="${escapeHtml(msg)}">异常</span><span class="sub">${at}${row.consecutive_failures > 1 ? ` · 连续 ${row.consecutive_failures} 次` : ""}</span><span class="sub">${escapeHtml(msg)}</span>`;
}

function routePublishConfirmText(live: number | null | undefined): string {
  const lead = "保存后会把路由组写进模型网关";
  if (live === null || live === undefined) {
    return `${lead}，空闲工作台将滚动重启，使用中的工作台在下次重启时更新。继续？`;
  }
  return `${lead}，当前在线 ${live} 个工作台。空闲工作台将滚动重启，使用中的工作台在下次重启时更新。继续？`;
}

export function renderAdminRoutesPage(options: {
  groups: RouteGroupRow[];
  models: PlatformModelRow[];
  builtinText: string[];
  builtinImage: string[];
  health: PlatformModelHealthRow[];
  liveInstances?: number | null;
  flash?: { kind: "ok" | "err"; text: string } | null;
}): string {
  const healthByName = new Map(options.health.map((row) => [row.model_name, row]));
  const addedText = options.models.filter((m) => m.enabled && m.kind === "text");
  const candidates: Array<{ name: string; source: "内置" | "已添加"; health?: PlatformModelHealthRow }> = [
    ...options.builtinText.map((name) => ({ name, source: "内置" as const, health: undefined })),
    ...addedText.map((m) => ({ name: m.model_name, source: "已添加" as const, health: healthByName.get(m.model_name) })),
  ];
  const publishConfirm = routePublishConfirmText(options.liveInstances);

  const pickRow = (
    c: { name: string; source: "内置" | "已添加"; health?: PlatformModelHealthRow },
    prefix: string,
    index: number,
    checked: boolean,
    priority: number,
  ): string => `<tr>
      <td><input type="checkbox" id="${prefix}-${index}" name="member" value="${escapeHtml(c.name)}"${checked ? " checked" : ""}></td>
      <td><label for="${prefix}-${index}"><span class="uname">${escapeHtml(c.name)}</span></label><span class="sub">${c.source}</span></td>
      <td>${c.source === "内置" ? `<span class="pill off">由部署配置提供</span>` : routeHealthCell(c.health)}</td>
      <td><input type="number" name="priority:${escapeHtml(c.name)}" min="1" max="999" step="1" value="${priority}" required style="width:88px" aria-label="${escapeHtml(c.name)} 的优先级"></td>
    </tr>`;

  const candidateHead = `<thead><tr><th>选用</th><th>文字模型</th><th>上次体检</th><th>优先级（1 先试）</th></tr></thead>`;

  const addForm = candidates.length >= 2
    ? `<form method="post" action="/admin/routes" data-confirm="${escapeHtml(publishConfirm)}">
        <label for="routeName">路由组名称（老师看到的模型名）</label>
        <input id="routeName" name="name" required autocomplete="off" placeholder="例如 deepseek-主备" pattern="[A-Za-z0-9][A-Za-z0-9._:-]{0,63}" title="字母、数字、点、下划线、冒号、连字符，不超过 64 个字符">
        <p class="muted">只能用字母、数字、点、下划线、冒号、连字符，不超过 64 个字符；不能和已有模型或其他路由组重名。</p>
        <p class="muted">在下面的列表里勾选至少两个文字模型，并给每个成员填一个优先级：数字越小越先被使用；相同的数字会分摊请求。</p>
        <div class="table-scroll"><table>${candidateHead}<tbody>${candidates.map((c, i) => pickRow(c, "add", i, false, 1)).join("")}</tbody></table></div>
        <button class="primary" type="submit" style="margin-top:12px">保存并发布</button>
      </form>`
    : `<p class="muted">目前可用的文字模型不到两个，还不能创建路由组。请先到 <a href="/admin/models">模型管理</a> 添加至少一个文字模型（内置的只有 ${candidates.length} 个可用）。</p>`;

  const groups = options.groups.length === 0
    ? `<section class="glass card"><p class="muted" style="margin:0">还没有路由组。在上面勾选两个以上文字模型，就能建一个「主力 + 备用」的路由组。</p></section>`
    : options.groups.map((group, gi) => {
        const memberByName = new Map(group.members.map((m) => [m.model_name, m]));
        const rows = group.members.map((member, mi) => {
          const h = healthByName.get(member.model_name);
          const first = mi === 0;
          // 相同优先级的成员是分摊请求，不是「第几个尝试」：别把并列写成先后顺序。
          const samePriority = group.members.filter((m) => Number(m.priority) === Number(member.priority)).length;
          const pillClass = samePriority > 1 ? "mock" : first ? "ok" : "off";
          const orderLabel = samePriority > 1
            ? `优先级 ${member.priority} · 同优先级分摊`
            : `优先级 ${member.priority}${first ? " · 先试" : ""}`;
          const orderSub = samePriority > 1 ? `${samePriority} 个成员分摊请求` : `第 ${mi + 1} 个尝试`;
          return `<tr>
            <td><span class="pill ${pillClass}">${orderLabel}</span><span class="sub">${orderSub}</span></td>
            <td><span class="uname">${escapeHtml(member.model_name)}</span><span class="sub">${member.platform_model_id ? "已添加" : "内置"}</span></td>
            <td>${member.platform_model_id ? routeHealthCell(h) : `<span class="pill off">由部署配置提供</span>`}</td>
          </tr>`;
        }).join("");
        const editRows = candidates.map((c, i) => {
          const current = memberByName.get(c.name);
          return pickRow(c, `edit-${gi}`, i, Boolean(current), current ? current.priority : 1);
        }).join("");
        return `<section class="glass card">
          <div class="field-head" style="margin-top:0">
            <h2 style="margin:0">${escapeHtml(group.name)}</h2>
            <span class="pill mock">老师看到的模型名就是它</span>
          </div>
          <p class="muted">老师选「${escapeHtml(group.name)}」时，网关按下面的顺序使用成员：前一个报错或不可用，就自动换下一个；相同优先级的成员分摊请求（可用来放同一模型的多把密钥）。</p>
          <div class="table-scroll"><table><thead><tr><th>尝试顺序</th><th>成员模型</th><th>上次体检</th></tr></thead><tbody>${rows}</tbody></table></div>
          <details style="margin-top:12px">
            <summary>调整成员与优先级</summary>
            <form method="post" action="/admin/routes/${encodeURIComponent(group.id)}/update" data-confirm="${escapeHtml(publishConfirm)}">
              <p class="muted">勾选要保留或加入的成员，并改好优先级；取消勾选的成员会被移出这个路由组（模型本身不会被删除）。组名不能改。</p>
              <div class="table-scroll"><table>${candidateHead}<tbody>${editRows}</tbody></table></div>
              <button class="primary" type="submit">保存修改并发布</button>
            </form>
          </details>
          <form class="inline" method="post" action="/admin/routes/${encodeURIComponent(group.id)}/delete" style="margin-top:10px"
                data-confirm="删除后老师将不能再选择「${escapeHtml(group.name)}」；成员模型本身不受影响。继续删除？">
            <button class="small danger" type="submit">删除这个路由组</button>
          </form>
        </section>`;
      }).join("");

  return layout(
    "路由组（主备）",
    `<h1>路由组（主备与渠道池）</h1>
     <p class="muted">把两个或更多文字模型编成一个组，组名会作为一个新的模型出现在老师的选择列表里。调用时先走优先级数字最小的成员；它报错或不可用时，网关会自动换下一个。优先级相同的成员分摊请求，相当于同一个模型的多把密钥轮换。</p>
     <p class="muted">说明：目前只支持文字模型（生图失败自动重试可能重复扣费，所以不参与自动切换）。成员模型本身仍然可以单独使用；路由组删除或调整成员都不会删除成员模型。</p>
     ${options.flash ? `<div class="flash ${options.flash.kind}">${escapeHtml(options.flash.text)}</div>` : ""}
     <section class="glass card">
       <h2>新建路由组</h2>
       ${addForm}
     </section>
     <section class="glass card">
       <h2>渠道体检</h2>
       <p class="muted">体检会用每个已添加模型自己的地址与密钥，向服务商发一次极短的真实请求：文字模型会真的说一句话（产生极少量费用），生图模型只核对模型列表、不出图。内置模型由部署配置提供，这里不体检。</p>
       <form method="post" action="/admin/routes/health"
             data-confirm="体检会向每个已添加的模型发一次极短的请求（文字模型会产生极少量费用，生图不出图）。继续？">
         <button class="small" type="submit">给已添加模型体检</button>
       </form>
       <p class="sub" style="margin-top:10px">体检只代表点按钮那一刻能不能连通，不会定时自动执行；实际调用失败时由模型网关自动切换到下一个成员，并短暂冷却出错的成员。</p>
     </section>
     <h2 style="margin:20px 0 12px">已有路由组</h2>
     ${groups}`,
    "routes",
  );
}

// ── 插件管理（2026-12-04；已安装插件总览 2026-12-08） ─────────────

type PluginCenterBuiltinState = PluginCenterView["builtin"][number];
type PluginReviewFile = { path: string; size: number; kind: "text" | "binary" | "data"; content?: string };

function builtinStatus(state: PluginCenterBuiltinState): string {
  if (state.status === "disabled") return `<span class="pill off">已下线</span>`;
  if (state.status === "replaced") {
    const suffix = state.replacementEnabled === false ? " · 替代包已停用" : "";
    return `<span class="pill warn">已被替换${suffix}</span>`;
  }
  return `<span class="pill ok">运行中</span>`;
}

function uploadedStatus(row: PlatformPluginRow): string {
  return `<span class="pill ${row.enabled ? "ok" : "off"}">${row.enabled ? "已启用" : "已停用"}</span>`;
}

function fileRows(files: PluginReviewFile[], baseHref: string): string {
  return files.map((file) => {
    const href = `${baseHref}/file?path=${encodeURIComponent(file.path)}`;
    const name = file.kind === "text"
      ? `<a class="mono" href="${href}" target="_blank" rel="noopener noreferrer">${escapeHtml(file.path)}</a>`
      : `<span class="mono">${escapeHtml(file.path)}</span>`;
    const kind = file.kind === "text" ? "文本" : file.kind === "binary" ? "二进制" : "数据";
    return `<tr><td>${name}</td><td>${kind}</td><td class="num">${fmtBytes(file.size)}</td></tr>`;
  }).join("");
}

function keyDocumentBlocks(files: PluginReviewFile[]): string {
  const wanted = ["package.json", "cordis.patch.yml", "README.md"];
  return wanted.map((path) => {
    const file = files.find((item) => item.path === path && item.kind === "text" && item.content !== undefined);
    if (!file) return "";
    return `<details ${path !== "README.md" ? "open" : ""}><summary>${escapeHtml(path)}</summary><pre class="codeblock">${escapeHtml(file.content ?? "")}</pre></details>`;
  }).join("");
}

export function renderAdminPluginsPage(options: {
  center: PluginCenterView;
  flash?: { kind: "ok" | "err"; text: string } | null;
  publishNote?: string | null;
}): string {
  const activeBuiltin = options.center.builtin.filter((state) => !state.disabledInInstances).length;
  const replacementCount = options.center.builtin.filter((state) => state.replacedBy).length;
  const builtinRows = options.center.builtin.map((state) => {
    const plugin = state.inventory;
    const detailHref = `/admin/plugins/builtin/${encodeURIComponent(state.packageName)}`;
    const disabled = state.override?.enabled === false;
    const action = disabled
      ? `<form class="inline" method="post" action="/admin/plugins/builtin/${encodeURIComponent(state.packageName)}/enable"
          data-confirm="恢复后所有在线工作台会随发布重新获得这个功能。确定恢复？">
          <button class="small" type="submit">恢复插件</button>
        </form>`
      : `<form class="inline" method="post" action="/admin/plugins/builtin/${encodeURIComponent(state.packageName)}/disable"
          data-confirm="删除内置插件的平台语义是下线：发布后所有工作台都会失去这个功能；源码仍留在镜像中，之后可恢复。确定下线？">
          <button class="small danger" type="submit">下线插件</button>
        </form>`;
    return `<tr>
      <td><a href="${detailHref}" class="uname">${escapeHtml(state.packageName)}</a><span class="sub">${escapeHtml(state.version)} · 镜像内置</span></td>
      <td><div class="plugin-desc">${escapeHtml(plugin.description)}</div>${plugin.core ? `<span class="pill mock">核心界面</span>` : ""}</td>
      <td>${builtinStatus(state)}${state.replacedBy ? `<span class="sub">替代包：${escapeHtml(state.replacedBy)}</span>` : ""}</td>
      <td><div class="row-actions"><a href="${detailHref}"><button class="small" type="button">查看内容</button></a>${action}</div></td>
    </tr>`;
  }).join("");

  const uploadedRows = options.center.uploaded.map((row) => {
    const detailHref = `/admin/plugins/uploaded/${encodeURIComponent(row.id)}`;
    return `<tr>
      <td><a href="${detailHref}" class="uname">${escapeHtml(row.package_name)}</a><span class="sub">${escapeHtml(row.version)} · 后台上传${row.replaces_builtin ? ` · 替换 ${escapeHtml(row.replaces_builtin)}` : ""}</span></td>
      <td><span class="sub">上传时间：</span><span class="sub t-time">${fmtTime(row.created_at)}</span></td>
      <td>${uploadedStatus(row)}</td>
      <td><div class="row-actions">
        <a href="${detailHref}"><button class="small" type="button">查看内容</button></a>
        <form class="inline" method="post" action="/admin/plugins/${encodeURIComponent(row.id)}/${row.enabled ? "disable" : "enable"}"
              data-confirm="${row.enabled ? "停用后所有老师的工作台会立即失去这个功能。确定停用？" : "启用后这个功能会分发到所有在线工作台。确定启用？"}">
          <button class="small" type="submit">${row.enabled ? "停用插件" : "启用插件"}</button>
        </form>
        <form class="inline" method="post" action="/admin/plugins/${encodeURIComponent(row.id)}/delete"
              data-confirm="${row.replaces_builtin ? "删除这个替代包后，镜像内置版本会在下一次发布恢复。确定删除？" : "删除插件包后无法恢复，已启用的话会先从所有工作台移除。确定删除？"}">
          <button class="small danger" type="submit">删除插件</button>
        </form>
      </div></td>
    </tr>`;
  }).join("");

  const replaceOptions = options.center.builtin.map((state) =>
    `<option value="${escapeHtml(state.packageName)}">替换：${escapeHtml(state.packageName)}</option>`,
  ).join("");

  return layout(
    "插件管理",
    `<h1>插件管理</h1>
     <p class="muted">这里统一查看所有工作台上安装的插件：镜像内置插件与后台上传插件。删除或替换都是一次平台发布，会让在线工作台滚动重建；不会直接在运行中的容器里改文件。</p>
     <p class="muted" style="margin-top:-6px;font-size:12px">基础运行组件（@deepseek-ai/dsh-base、dsh-web-app）与上游生图组件 dsh-image-gen 属于工作台底座，不提供下线/替换；本页管理的是 8 个研学业务插件。</p>
     ${options.flash ? `<div class="flash ${options.flash.kind}">${escapeHtml(options.flash.text)}</div>` : ""}
     ${options.publishNote ? `<div class="flash ok">${escapeHtml(options.publishNote)}</div>` : ""}
     <div class="stats">
       <div class="stat"><div class="num">${options.center.builtin.length}</div><div class="muted">镜像内置插件</div></div>
       <div class="stat"><div class="num">${activeBuiltin}</div><div class="muted">内置插件运行中</div></div>
       <div class="stat"><div class="num">${options.center.uploaded.length} / ${replacementCount}</div><div class="muted">后台上传 / 替代关系</div></div>
     </div>
     <section class="glass card">
       <h2>已安装插件（${options.center.builtin.length + options.center.uploaded.length}）</h2>
       <div class="table-scroll"><table>
         <thead><tr><th>插件</th><th>功能</th><th>状态</th><th style="text-align:right">操作</th></tr></thead>
         <tbody>${builtinRows}${uploadedRows}</tbody>
       </table></div>
     </section>
     <section class="glass card">
       <h2>上传插件</h2>
       <form method="post" action="/admin/plugins" enctype="multipart/form-data"
             data-confirm="上传并启用后，所有在线工作台会收到这个功能。确认继续？">
         <label for="package">插件包（.tgz）</label>
         <input id="package" name="package" type="file" accept=".tgz,.tar.gz,application/gzip" required>
         <label for="replacesBuiltin">安装方式</label>
         <select id="replacesBuiltin" name="replacesBuiltin">
           <option value="">作为新插件安装</option>
           ${replaceOptions}
         </select>
         <p class="muted">单个包不超过 20 MB。选择「替换」后，上传包会作为该内置插件的新版本发布；同名包直接覆盖运行链接，异名包会同时下线旧内置插件。每次上传都是一次全平台发布。</p>
         <details><summary>插件包格式（技术细节）</summary>
           <p class="muted">由 <code>npm pack</code> 生成，包内 package.json 需带 dsh.bundle 字段。</p>
         </details>
         <button class="primary" type="submit">上传并发布插件</button>
       </form>
     </section>`,
    "plugins",
  );
}

export function renderAdminBuiltinPluginPage(options: {
  state: PluginCenterBuiltinState;
  replacement: PlatformPluginRow | null;
  flash?: { kind: "ok" | "err"; text: string } | null;
}): string {
  const { state } = options;
  const plugin = state.inventory;
  const baseHref = `/admin/plugins/builtin/${encodeURIComponent(state.packageName)}`;
  const disabled = state.override?.enabled === false;
  const toggle = disabled
    ? `<form method="post" action="${baseHref}/enable" data-confirm="恢复后所有在线工作台会随发布重新获得这个功能。确定恢复？"><button class="small" type="submit">恢复插件</button></form>`
    : `<form method="post" action="${baseHref}/disable" data-confirm="下线后所有工作台会失去这个功能；源码仍留在镜像中，之后可恢复。确定下线？"><button class="small danger" type="submit">下线插件</button></form>`;
  const replacementNote = state.replacedBy
    ? `<div class="flash ${state.replacementEnabled === false ? "err" : "ok"}">当前由上传包 <span class="mono">${escapeHtml(state.replacedBy)}</span> 替换。${state.replacementEnabled === false ? "替代包已停用，因此这个功能现在不会运行。" : "镜像内旧版本不再作为运行版本。"}</div>`
    : "";
  return layout(
    `插件：${state.packageName}`,
    `<p><a href="/admin/plugins">← 返回插件管理</a></p>
     <h1>${escapeHtml(state.packageName)}</h1>
     <p class="muted">${escapeHtml(plugin.description)}</p>
     ${options.flash ? `<div class="flash ${options.flash.kind}">${escapeHtml(options.flash.text)}</div>` : ""}
     ${replacementNote}
     <div class="detail-grid">
       <section class="glass card">
         <h2>安装状态</h2>
         <dl class="kv">
           <dt>来源</dt><dd>实例镜像内置（${escapeHtml(plugin.sourceDir)}）</dd>
           <dt>版本</dt><dd class="mono">${escapeHtml(state.version)}</dd>
           <dt>状态</dt><dd>${builtinStatus(state)}</dd>
           <dt>入口</dt><dd class="mono">${escapeHtml(plugin.entrypoints.host ?? "—")}</dd>
           <dt>界面入口</dt><dd class="mono">${escapeHtml(plugin.entrypoints.client ?? "—")}</dd>
           <dt>文件数</dt><dd class="num">${plugin.files.length}</dd>
         </dl>
         <h2 style="margin-top:18px">功能</h2>
         <ul>${plugin.capabilities.map((item) => `<li>${escapeHtml(item)}</li>`).join("")}</ul>
         <div class="row-actions" style="justify-content:flex-start;margin-top:14px">${toggle}</div>
       </section>
       <section class="glass card">
         <h2>替换插件</h2>
         <p class="muted">上传同名包会直接替代内置运行版本；上传异名包会作为新插件运行，同时下线这个内置插件。发布会滚动重建在线工作台。</p>
         <form method="post" action="${baseHref}/replace" enctype="multipart/form-data"
               data-confirm="替换插件会影响所有工作台。确认上传并发布？">
           <input name="package" type="file" accept=".tgz,.tar.gz,application/gzip" required>
           <button class="primary" type="submit">上传替代版本并发布</button>
         </form>
         ${options.replacement ? `<p class="muted">当前替代包：<a href="/admin/plugins/uploaded/${encodeURIComponent(options.replacement.id)}">${escapeHtml(options.replacement.package_name)} ${escapeHtml(options.replacement.version)}</a></p>` : ""}
       </section>
     </div>
     <section class="glass card">
       <h2>关键内容</h2>
       ${keyDocumentBlocks(plugin.files)}
     </section>
     <section class="glass card">
       <h2>插件自身文件（${plugin.files.length}）</h2>
       <p class="muted">文本文件可点开查看完整内容；包含 lib/ 运行时产物，不含 node_modules 依赖。二进制资源只显示文件名、类型、大小和哈希，不在浏览器里展开。</p>
       <div class="table-scroll"><table class="plugin-files">
         <thead><tr><th>文件</th><th>类型</th><th>大小</th></tr></thead>
         <tbody>${fileRows(plugin.files, baseHref)}</tbody>
       </table></div>
     </section>`,
    "plugins",
  );
}

export function renderAdminUploadedPluginPage(options: {
  row: PlatformPluginRow;
  details: PluginPackageDetails;
  flash?: { kind: "ok" | "err"; text: string } | null;
}): string {
  const { row, details } = options;
  const baseHref = `/admin/plugins/uploaded/${encodeURIComponent(row.id)}`;
  return layout(
    `插件：${row.package_name}`,
    `<p><a href="/admin/plugins">← 返回插件管理</a></p>
     <h1>${escapeHtml(row.package_name)}</h1>
     <p class="muted">后台上传插件包。${row.replaces_builtin ? `用于替换镜像内置插件 ${escapeHtml(row.replaces_builtin)}。` : "作为新插件分发到全部工作台。"}</p>
     ${options.flash ? `<div class="flash ${options.flash.kind}">${escapeHtml(options.flash.text)}</div>` : ""}
     <div class="detail-grid">
       <section class="glass card">
         <h2>安装状态</h2>
         <dl class="kv">
           <dt>来源</dt><dd>后台上传</dd>
           <dt>版本</dt><dd class="mono">${escapeHtml(row.version)}</dd>
           <dt>状态</dt><dd>${uploadedStatus(row)}</dd>
           <dt>上传时间</dt><dd>${fmtTime(row.created_at)}</dd>
           <dt>替换对象</dt><dd>${row.replaces_builtin ? `<span class="mono">${escapeHtml(row.replaces_builtin)}</span>` : "—"}</dd>
           <dt>文件数</dt><dd class="num">${details.files.length}</dd>
         </dl>
         <div class="row-actions" style="justify-content:flex-start;margin-top:14px">
           <form method="post" action="/admin/plugins/${encodeURIComponent(row.id)}/${row.enabled ? "disable" : "enable"}"
                 data-confirm="${row.enabled ? "停用后所有老师的工作台会立即失去这个功能。确定停用？" : "启用后这个功能会分发到所有在线工作台。确定启用？"}">
             <button class="small" type="submit">${row.enabled ? "停用插件" : "启用插件"}</button>
           </form>
           <form method="post" action="/admin/plugins/${encodeURIComponent(row.id)}/delete"
                 data-confirm="${row.replaces_builtin ? "删除这个替代包后，镜像内置版本会在下一次发布恢复。确定删除？" : "删除插件包后无法恢复。确定删除？"}">
             <button class="small danger" type="submit">删除插件</button>
           </form>
         </div>
       </section>
       <section class="glass card">
         <h2>关键内容</h2>
         ${keyDocumentBlocks(details.files)}
       </section>
     </div>
     <section class="glass card">
       <h2>插件自身文件（${details.files.length}）</h2>
       <div class="table-scroll"><table class="plugin-files">
         <thead><tr><th>文件</th><th>类型</th><th>大小</th></tr></thead>
         <tbody>${fileRows(details.files, baseHref)}</tbody>
       </table></div>
     </section>`,
    "plugins",
  );
}

// ── 商机服务管理（Study-Radar §12） ────────────────────────────

const RUN_STATUS: Record<string, [string, string]> = {
  succeeded: ["ok", "成功"],
  partial: ["warn", "部分完成"],
  failed: ["err", "失败"],
  skipped: ["off", "跳过"],
  running: ["warn", "执行中"],
};

export interface AdminRadarView {
  provider: { id: string; label: string; configured: boolean; demo: boolean };
  schedulerEnabled: boolean;
  lastSuccessAt: Date | null;
  pendingCursors: number;
  limits: { tickMs: number; maxRulesPerUser: number; minIntervalHours: number; manualRunsPerDay: number; platformDailyCallLimit: number; platformDailyCoinLimit: number; maxPagesPerRun: number; minFetchGapMinutes: number };
  rules: number; enabledRules: number; owners: number; notices: number;
  coinsToday: number; coinRates: { search: number; detail: number };
  callsToday: number; runsToday: number; failedToday: number; notificationsToday: number; running: number;
  recentRuns: Array<Record<string, any>>;
}

export interface AdminRadarProviderView {
  kind: "jianyu" | "fixture" | "none";
  hasKey: boolean;
  keyHint: string | null;
  enabled: boolean;
  adapterReady: boolean;
  updatedAt: string | null;
  lastTest: { at: string; ok: boolean; message: string } | null;
}

function radarProviderSection(p: AdminRadarProviderView | null, detail: string | null): string {
  if (!p) return "";
  if (p.kind === "fixture") return `<section class="glass card"><h2>数据源配置</h2><p class="muted">当前为演示数据源（YX_RADAR_PROVIDER=fixture，仅限非生产环境）。</p></section>`;
  const state = !p.hasKey ? `<span class="pill warn">未填写密钥</span>`
    : p.enabled ? `<span class="pill ok">监测已启用</span>` : `<span class="pill off">已保存密钥 · 未启用</span>`;
  const test = p.lastTest
    ? `<span class="pill ${p.lastTest.ok ? "ok" : "err"}">${p.lastTest.ok ? "连接正常" : "连接失败"}</span> <span class="sub t-time">${escapeHtml(p.lastTest.at.slice(0, 16).replace("T", " "))} UTC</span>`
    : `<span class="muted">未测试</span>`;
  return `<section class="glass card">
    <h2>数据源配置 · 剑鱼标讯 AI 开放平台</h2>
    <p class="muted">密钥在 <a href="https://www.jianyu360.cn/page_workDesktop/work-bench/app/big/ai/platform/console" target="_blank" rel="noopener noreferrer">剑鱼 AI 开放平台控制台</a> 获取。保存后只显示尾号；存放在服务端平台配置目录（0600），不进浏览器、不进工作台实例、不写日志。</p>
    ${detail ? `<div class="flash ${p.lastTest?.ok ? "ok" : "err"}" style="white-space:pre-wrap">${escapeHtml(detail)}</div>` : ""}
    <div class="table-scroll"><table><tbody>
      <tr><td>状态</td><td>${state}</td></tr>
      <tr><td>密钥</td><td>${p.hasKey ? `已配置 <span class="num">${escapeHtml(p.keyHint ?? "")}</span>` : "—"}</td></tr>
      <tr><td>连接测试（免费，查询剑鱼币余额）</td><td>${test}</td></tr>
      <tr><td>检索适配器</td><td>${p.adapterReady ? `<span class="pill ok">已联调</span>` : `<span class="pill warn">待联调</span> <span class="sub">需用真实密钥确认返回格式后才可启用付费检索</span>`}</td></tr>
    </tbody></table></div>
    <form method="post" action="/admin/radar/provider" style="margin-top:12px" data-confirm="保存新密钥后监测会回到「未启用」，需要重新测试连接。确定保存？">
      <label for="apiKey">${p.hasKey ? "更换密钥" : "剑鱼 API Key"}</label>
      <input id="apiKey" name="apiKey" type="password" autocomplete="off" spellcheck="false" required minlength="8" maxlength="512" placeholder="粘贴剑鱼 AI 开放平台的 API Key" style="max-width:460px">
      <button class="primary" type="submit">保存密钥</button>
    </form>
    <div class="row-actions" style="justify-content:flex-start;margin-top:10px">
      <form class="inline" method="post" action="/admin/radar/provider/test"><button class="small" type="submit" ${p.hasKey ? "" : "disabled"}>测试连接（免费）</button></form>
      ${p.enabled
        ? `<form class="inline" method="post" action="/admin/radar/provider/disable" data-confirm="停用后所有监测任务会以「数据源未配置」跳过，不再消耗剑鱼币。确定停用？"><button class="small danger" type="submit">停用监测</button></form>`
        : `<form class="inline" method="post" action="/admin/radar/provider/enable" data-confirm="启用后所有用户的监测任务会按周期调用剑鱼检索，每次调用消耗剑鱼币（受平台每日调用次数和预算约束）。确定启用？"><button class="small" type="submit" ${p.hasKey && p.adapterReady && p.lastTest?.ok ? "" : "disabled"}>启用监测（开始计费）</button></form>`}
    </div>
  </section>`;
}

export function renderAdminRadarPage(
  view: AdminRadarView | null,
  providerConfig: AdminRadarProviderView | null = null,
  flash: { kind: "ok" | "err"; text: string } | null = null,
  detail: string | null = null,
): string {
  if (!view) {
    return layout("商机服务管理", `<h1>商机服务管理</h1><div class="flash err">商机雷达服务当前未启用或数据库不可用。</div>`, "radar");
  }
  const provider = view.provider.configured
    ? `<span class="pill ${view.provider.demo ? "mock" : "ok"}">${escapeHtml(view.provider.label)}${view.provider.demo ? "（演示数据）" : ""}</span>`
    : `<span class="pill warn">未配置</span>`;
  const runs = view.recentRuns.map((r) => {
    const [cls, label] = RUN_STATUS[r.status] ?? ["off", String(r.status)];
    return `<tr>
      <td><span class="uname">${escapeHtml(String(r.name ?? ""))}</span><span class="sub">${escapeHtml(String(r.username ?? "已删除用户"))} · ${r.trigger === "manual" ? "手动" : "定时"}</span></td>
      <td><span class="pill ${cls}">${label}</span></td>
      <td><span class="num">${Number(r.api_calls ?? 0)}</span> / <span class="num">${Number(r.fetched ?? 0)}</span> / <span class="num">${Number(r.new_matches ?? 0)}</span></td>
      <td><span class="sub">${escapeHtml(String(r.error_summary ?? "—"))}</span></td>
      <td><span class="sub t-time">${fmtTime(r.started_at ?? null)}</span></td>
    </tr>`;
  }).join("");
  const l = view.limits;
  return layout(
    "商机服务管理",
    `<h1>商机服务管理</h1>
     <p class="muted">商机雷达的平台后台：招投标数据源、定时监测调度、调用量与失败任务。监测在控制面运行，与老师的工作台是否在线无关。</p>
     ${flash ? `<div class="flash ${flash.kind}">${escapeHtml(flash.text)}</div>` : ""}
     ${view.provider.configured ? "" : `<div class="flash err">招投标数据源尚未启用：监测任务会照常排期，但每次执行都会以「数据源未配置」跳过，不产生费用，也不会生成任何公告。</div>`}
     <div class="stats">
       <div class="stat glass"><span class="muted">数据源</span><b style="font-size:16px">${provider}</b></div>
       <div class="stat glass"><span class="muted">调度器</span><b style="font-size:16px"><span class="pill ${view.schedulerEnabled ? "ok" : "off"}">${view.schedulerEnabled ? "运行中" : "已停用"}</span></b></div>
       <div class="stat glass"><span class="muted">最后成功同步</span><b style="font-size:16px">${view.lastSuccessAt ? fmtTime(view.lastSuccessAt) : "暂无"}</b></div>
       <div class="stat glass"><span class="muted">今日数据源调用</span><b>${view.callsToday}<small class="muted" style="font-size:13px"> / ${l.platformDailyCallLimit}</small></b></div>
     </div>
     <div class="stats">
       <div class="stat glass"><span class="muted">监测规则（启用 / 全部）</span><b>${view.enabledRules} / ${view.rules}</b></div>
       <div class="stat glass"><span class="muted">使用用户</span><b>${view.owners}</b></div>
       <div class="stat glass"><span class="muted">公告库</span><b>${view.notices}</b></div>
       <div class="stat glass"><span class="muted">今日执行 / 失败</span><b>${view.runsToday} / ${view.failedToday}</b></div>
       <div class="stat glass"><span class="muted">今日站内推送</span><b>${view.notificationsToday}</b></div>
       <div class="stat glass"><span class="muted">执行中 / 续抓游标</span><b>${view.running} / ${view.pendingCursors}</b></div>
     </div>
     ${radarProviderSection(providerConfig, detail)}
     <section class="glass card">
       <h2>平台与租户额度</h2>
       <div class="table-scroll"><table>
         <tbody>
           <tr><td>每位用户最多监测任务</td><td><span class="num">${l.maxRulesPerUser}</span> 条</td></tr>
           <tr><td>最快执行频率</td><td>每 <span class="num">${l.minIntervalHours}</span> 小时</td></tr>
           <tr><td>每位用户每日手动执行</td><td><span class="num">${l.manualRunsPerDay}</span> 次</td></tr>
           <tr><td>平台每日数据源调用上限</td><td><span class="num">${l.platformDailyCallLimit}</span> 次</td></tr>
           <tr><td>今日预估成本 / 每日预算</td><td><span class="num">${view.coinsToday} / ${l.platformDailyCoinLimit} 剑鱼币</span><span class="sub">检索每页 ${view.coinRates.search} 币，详情每次 ${view.coinRates.detail} 币。按北京时间重置。失败和重试计入预算，缓存命中不消耗预算。实际扣费以供应商账单为准。</span></td></tr>
           <tr><td>单次执行最多抓取页数</td><td><span class="num">${l.maxPagesPerRun}</span> 页（超出部分下次续抓）</td></tr>
           <tr><td>相同查询的最小抓取间隔</td><td><span class="num">${l.minFetchGapMinutes}</span> 分钟（多条相同条件规则共享一次请求）</td></tr>
         </tbody>
       </table></div>
       <p class="muted">新查询需同时满足调用次数和预算限制。两项额度均由 Spawner 环境变量 <code>YX_RADAR_*</code> 配置。数据源密钥只存在服务端，本页不回显。</p>
     </section>
     <section class="glass card">
       <h2>最近执行记录（30）</h2>
       ${view.recentRuns.length === 0 ? `<p class="muted">还没有执行记录。</p>` : `<div class="table-scroll"><table>
         <thead><tr><th>监测任务</th><th>结果</th><th>调用 / 抓取 / 新命中</th><th>说明</th><th>开始时间（UTC）</th></tr></thead>
         <tbody>${runs}</tbody>
       </table></div>`}
     </section>`,
    "radar",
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
  const kindMap: Record<string, string> = {
    not_configured: "off",
    staged: "warn",
    written: "warn",
    applied: "ok",
    failed: "off",
  };
  const kind = kindMap[settings.litellmSyncStatus] ?? "off";
  const label = SYNC_STATUS_LABELS[settings.litellmSyncStatus] ?? settings.litellmSyncStatus;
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
      <td>${escapeHtml(ledgerKindLabel(entry.kind))}<span class="sub">${escapeHtml(ledgerSourceLabel(entry.source))}</span></td>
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
        ? `<form class="inline" method="post" action="/admin/credits/redemptions/${encodeURIComponent(row.id)}/revoke" data-confirm="撤销后该兑换码不能再使用。确定撤销？"><button class="small danger" type="submit">撤销兑换码</button></form>`
        : `<span class="muted">—</span>`;
      return `<tr>
        <td>${row.codePlain
          ? `<code class="redcode">${escapeHtml(row.codePlain)}</code>`
          : `<span class="uname">尾号 ${escapeHtml(row.codeHint)}</span>`}<span class="sub">${escapeHtml(row.note ?? "无备注")}</span></td>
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
  return `<h2>文字：每百万字收多少积分</h2>
  <p class="muted">左边填技术同事给的成本，右边「用户付」会立刻变。用户价 = 成本 × 加价倍率 ÷ 1 积分折合的钱。</p>
  <div class="table-scroll">
    <table>
      <thead><tr><th>模型</th><th>成本：每百万字输入（¥，问技术）</th><th>成本：每百万字输出（¥，问技术）</th><th>用户付：输入（积分/百万字）</th><th>用户付：输出（积分/百万字）</th></tr></thead>
      <tbody>${textRows.map((row, index) => `<tr data-price-row>
        <td><span class="uname">${escapeHtml(row.model)}</span><input type="hidden" name="text_model_${index}" value="${escapeHtml(row.model)}"></td>
        <td><input data-cost-input name="text_cost_input_${index}" type="number" min="0" step="0.0001" value="${row.costInputCnyPerMtok ?? 0}" style="min-width:120px"></td>
        <td><input data-cost-output name="text_cost_output_${index}" type="number" min="0" step="0.0001" value="${row.costOutputCnyPerMtok ?? 0}" style="min-width:120px"></td>
        <td class="num"><b data-preview-input>${fmtCredits(row.inputCreditsPerMtok ?? 0)}</b></td>
        <td class="num"><b data-preview-output>${fmtCredits(row.outputCreditsPerMtok ?? 0)}</b></td>
      </tr>`).join("")}</tbody>
    </table>
  </div>
  <h2 style="margin-top:20px">生图：每张收多少积分</h2>
  <p class="muted">「用户付」按 1 积分折合的钱自动换算成人民币，方便当场判断一张海报收多少。</p>
  <div class="table-scroll">
    <table>
      <thead><tr><th>模型</th><th>成本：单张（¥，问技术）</th><th>用户付：单张（积分）</th><th>用户实付</th></tr></thead>
      <tbody>${imageRows.map((row, index) => `<tr data-image-row>
        <td><span class="uname">${escapeHtml(row.model)}</span><input type="hidden" name="image_model_${index}" value="${escapeHtml(row.model)}"></td>
        <td><input data-image-cost name="image_cost_${index}" type="number" min="0" step="0.0001" value="${row.costImageCny ?? 0}" style="min-width:120px">
            <span class="sub">成本 <b data-image-cost-yuan>¥${(row.costImageCny ?? 0).toFixed(4).replace(/0+$/, "").replace(/\.$/, "")}</b></span></td>
        <td><input data-image-credits name="image_credits_${index}" type="number" min="0.0001" step="0.1" value="${row.imageCredits ?? 10}" style="min-width:120px"></td>
        <td class="num"><b data-image-user-yuan>—</b></td>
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
    ? `<div class="warnbox" style="margin-bottom:16px">发现 ${options.mismatches.length} 个钱包对账不一致。流水不可修改，请先排查原因，再进行人工调整。</div>`
    : "";
  const firstImage = options.pricing.find((row) => row.kind === "image");
  const firstText = options.pricing.find((row) => row.kind === "text");
  const imageCredits = firstImage?.imageCredits ?? null;
  const textInputCredits = firstText?.inputCreditsPerMtok ?? null;
  const imageUserYuan = imageCredits === null ? null : imageCredits * s.cnyPerCredit;
  const restartForm = options.canRestartGateway
    ? `<form method="post" action="/admin/credits/apply-gateway" style="margin-top:10px"
             data-confirm="应用期间模型网关会重启约 10–20 秒，老师可能看到一两次连接中断。确认现在应用？">
         <label style="display:flex;gap:8px;align-items:center;font-weight:500">
           <input type="checkbox" name="confirmRestart" value="on" required style="width:auto">
           我知道应用期间老师可能中断一两次
         </label>
         <button class="danger" type="submit" style="margin-top:10px">应用到模型网关（约 10–20 秒）</button>
       </form>`
    : `<p class="muted" style="margin-top:8px">当前部署没有可自动重启的网关容器；成本配置需运维在云上应用。</p>`;
  const card = (label: string, value: string, hint = "") =>
    `<div class="stat glass"><span class="muted">${label}</span><b>${value}</b>${hint ? `<span class="sub">${hint}</span>` : ""}</div>`;
  return layout(
    "积分与定价",
    `<h1>积分与定价</h1>
     <p class="muted">这一页决定老师用一次要付多少积分。改动会记进流水，老师端「我的积分」按同一本账显示。流水只增不改，余额不足记欠费、不会出现负余额。</p>
     ${options.flash ? `<div class="flash ${options.flash.kind}">${escapeHtml(options.flash.text)}</div>` : ""}
     ${options.created ? `<div class="redbanner"><div class="redbanner-title">兑换码已生成——请立即复制发给用户</div><div class="redbanner-codes">${options.created.codes.map((code) => escapeHtml(code)).join("\n")}</div><div class="redbanner-meta">共 ${options.created.count} 个 · 每个 ${fmtCredits(options.created.credits)} 积分 · 完整码同时已存入下方列表，之后可随时回来查看</div></div>` : ""}
     ${mismatchNote}
     <div class="stats six">
       ${card("每日免费", `${fmtCredits(s.dailyFreeCredits)} 积分`, `约 ¥${(s.dailyFreeCredits * s.cnyPerCredit).toFixed(2)}，每天自动发放`)}
       ${card("1 积分折合成本", `¥${fmtCredits(s.cnyPerCredit)}`, "用户充值的计价基础")}
       ${card("生图每张", imageCredits === null ? "未配置" : `${fmtCredits(imageCredits)} 积分`,
         imageCredits === null ? "先在下方定价表添加" : `用户约 ¥${(imageUserYuan ?? 0).toFixed(2)} · 上游 ${fmtCnyExact(firstImage?.costImageCny ?? 0)}`)}
       ${card("文字每百万字", textInputCredits === null ? "未配置" : `${fmtCredits(textInputCredits)} 积分`,
         firstText ? `${escapeHtml(firstText.model)} · 输出 ${fmtCredits(firstText.outputCreditsPerMtok ?? 0)} 积分` : "先在下方定价表添加")}
       ${card("今日已收", `${fmtCredits(options.totals.todayPriceCredits)} 积分`, `上游成本 ${fmtCnyExact(options.totals.todayCostCny)}`)}
       ${card("今日欠费", `${fmtCredits(options.totals.todayUncoveredCredits)} 积分`, options.totals.todayUncoveredCredits > 0 ? "余额不足仍在用的部分" : "没有欠费")}
     </div>

     <section class="glass card" style="margin-top:18px">
       <h2>改价格</h2>
       <p class="muted">改完点「保存价格」，老师下一句话就按新价扣积分；已经发生的消费不改。只有需要更新网关自己的成本显示时，才动下面的「技术同事」区。</p>
       <form method="post" action="/admin/credits/pricing">
         <input type="hidden" name="confirmDualWrite" value="on">
         <div class="grid" style="grid-template-columns:repeat(3,1fr);gap:14px">
           <div><label for="cnyPerCredit">1 积分折合成本（¥）</label><input id="cnyPerCredit" name="cnyPerCredit" type="number" min="0.0001" step="0.0001" value="${s.cnyPerCredit}" required></div>
           <div><label for="textMarkup">文字加价倍率</label><input id="textMarkup" name="textMarkup" type="number" min="1" step="0.01" value="${s.textMarkup}" required></div>
           <div><label for="dailyFreeCredits">每日免费积分</label><input id="dailyFreeCredits" name="dailyFreeCredits" type="number" min="0" step="0.01" value="${s.dailyFreeCredits}" required></div>
         </div>
         <div style="margin-top:18px">${pricingInputs(options.pricing)}</div>
         <details style="margin-top:16px">
           <summary>技术同事：同时写入模型网关的成本配置（可选）</summary>
           <p class="muted">勾选后保存时会把成本写进网关的 YAML；写完还需要在下面点「应用到模型网关」才会生效。不勾选只改积分库，老师端的扣费不受影响。</p>
           <label style="display:flex;gap:8px;align-items:center;font-weight:500">
             <input type="checkbox" name="syncLitellm" value="on" style="width:auto"> 保存时同时写入网关成本配置
           </label>
           <p class="muted">网关成本配置状态：${syncBadge(s)}${s.litellmSyncDetail ? `<span class="muted" style="margin-left:8px">${escapeHtml(s.litellmSyncDetail)}</span>` : ""}</p>
           ${restartForm}
         </details>
         <button class="primary" type="submit" style="margin-top:16px">保存价格</button>
       </form>
     </section>

     <section class="glass card" style="margin-top:18px">
       <h2>累计与今日</h2>
       <div class="stats six">
         <div class="stat glass"><span class="muted">今日用户价合计</span><b>${fmtCredits(options.totals.todayPriceCredits)} <small>积分</small></b></div>
         <div class="stat glass"><span class="muted">今日上游成本</span><b>${fmtCnyExact(options.totals.todayCostCny)}</b></div>
         <div class="stat glass"><span class="muted">累计用户价</span><b>${fmtCredits(options.totals.totalPriceCredits)} <small>积分</small></b></div>
         <div class="stat glass"><span class="muted">累计上游成本</span><b>${fmtCnyExact(options.totals.totalCostCny)}</b></div>
         <div class="stat glass"><span class="muted">累计消费事件</span><b>${options.totals.consumeEventsTotal}</b></div>
         <div class="stat glass"><span class="muted">今日欠费</span><b>${fmtCredits(options.totals.todayUncoveredCredits)} <small>积分</small></b></div>
       </div>
     </section>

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
         <p class="muted">生成后完整码会显示在页面顶部，也会留在下方列表里。每个码只能使用一次。</p>
         <form method="post" action="/admin/credits/redemptions">
           <label for="redeemCredits">每个码的积分</label>
           <input id="redeemCredits" name="credits" type="number" min="0.01" step="0.01" value="50" required>
           <label for="redeemCount">数量（1–50）</label>
           <input id="redeemCount" name="count" type="number" min="1" max="50" value="1" required>
           <label for="redeemNote">备注（仅管理员可见）</label>
           <input id="redeemNote" name="note" maxlength="120" autocomplete="off">
           <label for="redeemDays">有效期（天，留空表示不限）</label>
           <input id="redeemDays" name="expiresDays" type="number" min="1" max="365">
           <button class="primary" type="submit" style="margin-top:16px;width:100%">生成兑换码</button>
         </form>

       </section>
     </div>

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
    options.self ? "删除我的账号" : "删除账号与数据",
    `<div class="glass card" style="max-width:620px;margin:40px auto">
      <h1>${options.self ? "删除我的账号" : "删除账号与数据"}</h1>
      <p class="muted">${options.self
        ? "你正在删除自己的账号，以及工作台里的全部文件和记录。"
        : `你正在删除 <strong>${escapeHtml(options.target.username)}</strong>${options.target.displayName ? `（${escapeHtml(options.target.displayName)}）` : ""} 的账号与数据。`}</p>
      <div class="warnbox">
        删除后，工作台、文件、账号都会消失，不能恢复。个人学习数据由学习服务单独清理，企业共享资料保留。清理完成前保留必要的任务标识，完成后仅保留脱敏审计。
      </div>
      <form method="post" action="${action}" data-confirm="删除会立即执行且不能恢复。确认现在删除？">
        <label style="display:flex;gap:8px;align-items:flex-start;font-weight:600;margin:12px 0;color:#7d2a18">
          <input type="checkbox" required style="width:auto;margin-top:3px">
          <span>我知道这是立即永久删除，不能恢复。</span>
        </label>
        <div class="confirm-actions">
          <button class="danger" type="submit">${options.self ? "立即永久删除" : "确认删除"}</button>
          <a class="linkish" href="${options.self ? "/" : "/admin"}">取消</a>
        </div>
      </form>
    </div>`,
    "none",
    options.self ? "" : "管理台",
    options.self ? "account" : "admin",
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
    "none",
    "",
    "account",
  );
}

export function renderAccountDeletedPage(learningPending = false): string {
  return layout(
    "账号已删除",
    `<div class="glass card" style="max-width:520px;margin:48px auto;text-align:center">
      <h1>工作台账号与数据已删除</h1>
      <p>${learningPending ? "学习数据清理待重试，请联系管理员核对进度。" : "学习服务已确认个人退出。"}企业共享资料不随个人注销删除。</p>
      <p class="muted">数据卷与密钥已清除，审计记录已脱敏保留。如需再次使用，请向管理员索取新的邀请码。</p>
      <p><a href="/login">返回登录</a></p>
    </div>`,
    "none",
    "",
    "account",
  );
}

export function adminFlash(code: string | null): { kind: "ok" | "err"; text: string } | null {
  if (!code) return null;
  const ok: Record<string, string> = {
    invite: "邀请码已生成，请立刻记录。",
    invite_revoked: "邀请码已撤销，不能再用于注册。",
    disabled: "账号已停用，现有会话已失效。",
    disabled_pending: "账号已停用，现有会话已失效。学习服务停用待重试。",
    enabled: "账号已恢复使用。",
    enabled_pending: "账号已恢复登录，学习服务恢复待重试。",
    deleted: "账号与工作台数据已删除，审计记录已脱敏保留。",
    deleted_pending: "账号和工作台数据已删除，学习服务退出清理待重试。",
    promoted: "已设为管理员，该账号现在可以打开管理后台。",
    demoted: "已取消管理员，该账号不能再打开管理后台。",
    reclaimed: "实例已强制回收，用户数据保留，下次访问自动重启。",
    prewarm_destroyed: "预热实例已销毁，预热池会自动补齐。",
    model_added: "模型已添加并发布：密钥白名单即时生效；使用中的实例在其下次重启时完全生效，不会被打断。",
    model_deleted: "模型已删除并发布：密钥白名单即时生效；使用中的实例在其下次重启时完全生效。",
    model_updated: "模型已调整并发布，使用中的实例在下次重启时完全生效。",
    route_added: "路由组已创建并发布：使用中的工作台在下次重启后可选择此组。",
    route_updated: "路由组已调整并发布：成员与优先级已生效。",
    route_deleted: "路由组已删除并发布；成员模型本身不受影响，仍可单独使用。",
    plugin_added: "插件已上传并发布。",
    plugin_enabled: "插件已启用并发布。",
    plugin_disabled: "插件已停用并发布。",
    plugin_deleted: "插件已删除并发布。",
    plugin_builtin_disabled: "内置插件已下线并发布；空闲工作台已滚动重建，使用中的工作台在其下次重启时更新。",
    plugin_builtin_enabled: "内置插件已恢复并发布；空闲工作台已滚动重建，使用中的工作台在其下次重启时更新。",
    plugin_builtin_replaced: "替代插件已上传并发布；空闲工作台已滚动重建，使用中的工作台在其下次重启时更新，不会被打断。",
    republished: "配置已重新发布：目录与密钥已刷新；使用中的实例在其下次重启时更新，不会被打断。",
    credits_adjusted: "余额调整已记账并写入审计。",
    redemption_batch: "兑换码已生成。",
    redemption_revoked: "兑换码已撤销。",
    pricing_saved: "已保存。新的文字价格从下一句话开始；生图价格从下一张开始。已经发生的消费不变。",
    gateway_applied: "已应用到模型网关并通过健康检查；网关自己的成本显示从下一笔开始按新配置。",
    radar_key_saved: "剑鱼密钥已保存（只显示尾号）。请点「测试连接」确认可用。",
    radar_test_ok: "连接成功，以下是剑鱼返回的余额信息。",
    radar_enabled: "已启用：监测任务将按周期调用剑鱼检索。",
    radar_disabled: "已停用：监测任务不再调用剑鱼，不再消耗剑鱼币。",
  };
  const err: Record<string, string> = {
    invalid_request: "填写的内容不符合要求，请检查后重试。",
    forbidden: "没有权限执行这个操作。",
    not_found: "对象不存在或已被删除。",
    not_live: "实例当前不在运行状态，无需回收。",
    service_unavailable: "操作没有完成，数据仍保留；请稍后重试。",
    platform_disabled: "当前部署没有接入模型网关，暂不能管理模型。",
    invalid_model: "模型信息不符合要求，或写入模型网关失败；请检查名称、地址、密钥与价格后重试。",
    model_in_use: "这个模型正在被路由组使用，请先到「路由组（主备）」里把它移除，再删除或改用途。",
    invalid_route: "路由组没有保存：至少要选两个不同的文字模型，优先级填 1–999 的整数，组名不能和已有模型或其他路由组重名。",
    route_name_taken: "这个组名已经被已有模型或其他路由组使用了，请换一个名字。",
    route_gateway_failed: "写入模型网关没有成功：当前网关可能不支持路由组，或组名与网关里的模型冲突。请确认网关已升级，或换一个组名再试。",
    too_many_probes: "操作太频繁了，请等一分钟再试。",
    plugin_invalid: "插件包不合法：需要 npm pack 生成的 .tgz，且包内 package.json 带 dsh 字段。",
    key_sync_failed: "配置已保存，但同步现有用户密钥时网关没有响应；请点「重新发布配置」重试。",
    credits_negative: "调整后余额不能为负数。",
    gateway_failed: "网关重启未通过健康检查，请人工确认。",
    pricing_sync_failed: "积分库已保存，但 LiteLLM 成本配置写入失败；请查看同步状态。",
    radar_test_failed: "连接测试失败。",
    radar_provider_failed: "操作没有完成。",
  };
  if (ok[code]) return { kind: "ok", text: ok[code]! };
  if (err[code]) return { kind: "err", text: err[code]! };
  return null;
}
