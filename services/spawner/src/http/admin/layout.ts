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

import type { AdminUserView } from "../../admin/service.ts";
import { escapeHtml } from "../pages.ts";
import { instanceStatusLabel, USER_STATUS_LABELS } from "../labels.ts";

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
export function adminNavigation(activeTab: AdminTab): string {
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

export function fmtTime(value: Date | null): string {
  if (!value) return "—";
  return value.toISOString().slice(0, 16).replace("T", " ");
}

export function fmtBytes(bytes: number | null): string {
  if (bytes === null) return "—";
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 ** 2) return `${(bytes / 1024).toFixed(0)} KiB`;
  if (bytes < 1024 ** 3) return `${(bytes / 1024 ** 2).toFixed(0)} MiB`;
  return `${(bytes / 1024 ** 3).toFixed(2)} GiB`;
}

export function fmtIdle(ms: number): string {
  const minutes = Math.floor(ms / 60_000);
  if (minutes < 1) return "刚刚活跃";
  if (minutes < 60) return `${minutes} 分钟`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours} 小时 ${minutes % 60} 分`;
  return `${Math.floor(hours / 24)} 天 ${hours % 24} 小时`;
}

export function fmtInt(value: number | null): string {
  if (value === null) return `<span class="pill warn">不可用</span>`;
  return `<span class="num">${value.toLocaleString("en-US")}</span>`;
}

export function fmtCny(value: number | null, mock: boolean): string {
  if (value === null) return `<span class="pill warn">不可用</span>`;
  const tag = mock ? ` <span class="pill mock">示例</span>` : "";
  return `<span class="num">¥${value.toFixed(2)}</span>${tag}`;
}

export function usageCell(view: AdminUserView): string {
  if (view.stats && view.stats.todaySpendCny !== null) {
    return fmtCny(view.stats.todaySpendCny, view.usage.source === "mock");
  }
  const usage = view.usage;
  if (usage.spendCny === null) return `<span class="pill warn">不可用</span>`;
  const tag = usage.source === "mock" ? ` <span class="pill mock">示例</span>` : "";
  return `¥${usage.spendCny.toFixed(2)}${tag}`;
}

export function instanceCell(view: AdminUserView): string {
  if (!view.instanceStatus) return `<span class="muted">未创建工作台</span>`;
  const running = view.instanceStatus === "ready" || view.instanceStatus === "idle";
  return `<span class="pill ${running ? "ok" : "off"}" title="${escapeHtml(view.instanceStatus)}">${escapeHtml(instanceStatusLabel(view.instanceStatus))}</span>`;
}

export function userRows(users: AdminUserView[]): string {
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
