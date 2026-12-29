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
import { instanceStatusLabel, ledgerKindLabel, ledgerSourceLabel } from "./labels.ts";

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
  password_weak: "密码不符合要求，请检查长度、是否太常见、是否包含用户名。",
  password_too_short: "密码太短了，请至少输入 6 位。",
  password_too_long: "密码太长了，请控制在 128 位以内。",
  password_too_common: "这个密码太常见了，换一个不容易被猜到的吧。",
  password_contains_username: "密码里不能包含你的用户名，换一个吧。",
  password_repeated: "密码不能是同一个字符重复输入。",
  password_mismatch: "两次输入的密码不一致，请重新输入。",
  username_invalid: "用户名不符合要求：请使用 3–32 位字母、数字、下划线或短横线。",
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

export type PortalThemeName = "default" | "ink";

/**
 * 门户主题：默认玻璃蓝保持原样；`?theme=ink` 或 `X-Portal-Theme: ink`
 * 启用水墨登录 / 账户页，供 ink59 工作台走正式入口，不再改写 HTML。
 */
export class PortalTheme {
  static readonly QUERY = "theme";
  static readonly HEADER = "x-portal-theme";
  static readonly INK = "ink";

  static fromRequest(
    req: { headers: { [key: string]: string | string[] | undefined }; url?: string },
    url?: URL,
  ): PortalThemeName {
    const parsed = url ?? new URL(req.url ?? "/", "http://local");
    if (PortalTheme.isInk(parsed.searchParams.get(PortalTheme.QUERY))) return "ink";
    const raw = req.headers[PortalTheme.HEADER];
    const value = Array.isArray(raw) ? raw[0] : raw;
    if (PortalTheme.isInk(value)) return "ink";
    return "default";
  }

  /** POST 表单里的隐藏字段，查询串或请求头缺失时仍能保住水墨模式。 */
  static fromForm(form: { get(name: string): string | null }): PortalThemeName {
    return PortalTheme.isInk(form.get(PortalTheme.QUERY)) ? "ink" : "default";
  }

  static coerce(...themes: PortalThemeName[]): PortalThemeName {
    return themes.includes("ink") ? "ink" : "default";
  }

  /** 水墨模式下把主题写进入口链接，后续跳转不必再依赖请求头。 */
  static href(path: string, theme: PortalThemeName): string {
    if (theme !== "ink") return path;
    return path.includes("?") ? `${path}&${PortalTheme.QUERY}=${PortalTheme.INK}` : `${path}?${PortalTheme.QUERY}=${PortalTheme.INK}`;
  }

  /**
   * 账号页「进入工作台」：默认仍指向租户实例；水墨模式走 Caddy 的 /ink/，
   * 由 ink59 承接，ink59 不必再改写这段 HTML。
   */
  static readonly INK_ENTER = "/ink/";

  static enterWorkbenchHref(instanceUrl: string, theme: PortalThemeName): string {
    return theme === "ink" ? PortalTheme.INK_ENTER : instanceUrl;
  }

  static isInk(value: string | null | undefined): boolean {
    return typeof value === "string" && value.trim().toLowerCase() === PortalTheme.INK;
  }
}

/**
 * 视觉基座：苹果玻璃拟态（Liquid Glass）。
 *
 * 与管理台 `GLASS_CSS`（admin-pages.ts）同一套 token：玻璃蓝 #a8c5ee、磨砂
 * backdrop-filter、半透明白描边、蓝调多层柔影、24px 圆角。这里只负责认证链路
 * （登录 / 注册 / 隐私 / 账号），不含脚本与业务逻辑。
 */
const AUTH_CSS = `
  :root {
    color-scheme: light;
    /* 中性色 */
    --ink:#1d1d1f; --ink-2:#3c3c43; --muted:#6e6e73; --muted-2:#8e8e93;
    --line:#e3e6ec;
    /* 玻璃蓝（与管理台 / 工作台同源） */
    --accent:#a8c5ee; --accent-strong:#8fb4e8; --accent-deep:#6a9be0;
    --accent-soft:#eaf1fb; --accent-text:#4a6fa5; --accent-ink:#1d1d1f;
    --green:#1d8a4e; --green-soft:#e9f8ef;
    --red:#a3301a; --red-soft:#fff3f0; --red-line:#f3c4b8;
    /* 玻璃层 */
    --glass-fill:linear-gradient(180deg, rgba(255,255,255,.84), rgba(255,255,255,.56));
    --glass-fill-soft:linear-gradient(180deg, rgba(255,255,255,.76), rgba(255,255,255,.46));
    --glass-edge:rgba(255,255,255,.88);
    --glass-border:rgba(31,45,70,.08);
    --glass-hi:inset 0 1px 0 rgba(255,255,255,.94);
    --glass-lo:inset 0 -1px 0 rgba(84,116,166,.10);
    /* 蓝调多层投影 */
    --shadow-sm:0 1px 2px rgba(56,84,130,.08), 0 8px 20px -14px rgba(70,110,170,.28);
    --shadow:0 1px 2px rgba(56,84,130,.12), 0 12px 28px -14px rgba(70,110,170,.26), 0 28px 56px -36px rgba(90,130,190,.38);
    --shadow-lift:0 2px 6px rgba(56,84,130,.14), 0 18px 36px -16px rgba(70,110,170,.30), 0 36px 72px -40px rgba(90,130,190,.42);
    /* 形状与动效 */
    --r-sm:10px; --r-md:14px; --r-lg:18px; --r-xl:24px; --r-pill:999px;
    --ease:cubic-bezier(.22,.68,.28,1); --dur:180ms;
    /* 字体：Apple 系统栈优先，中文按 SF Pro SC → 苹方 → 思源/雅黑 回退 */
    --font:-apple-system, BlinkMacSystemFont, "SF Pro Text", "SF Pro Display", "SF Pro SC",
           "PingFang SC", "Helvetica Neue", "HarmonyOS Sans SC", "Source Han Sans SC",
           "Microsoft YaHei", system-ui, sans-serif;
    --mono:ui-monospace, SFMono-Regular, "SF Mono", Menlo, Consolas, monospace;
  }
  * { box-sizing:border-box; }
  html { -webkit-text-size-adjust:100%; }
  body {
    position:relative;
    margin:0; min-height:100vh; display:flex; flex-direction:column; align-items:center;
    color:var(--ink); font-family:var(--font); font-size:15px; line-height:1.6;
    letter-spacing:0; -webkit-font-smoothing:antialiased; -moz-osx-font-smoothing:grayscale;
    text-rendering:optimizeLegibility; font-synthesis:none;
    background-color:#eef3fa;
    background-image:
      radial-gradient(120% 62% at 12% -4%, rgba(168,197,238,.40), transparent 62%),
      radial-gradient(90% 50% at 100% 8%, rgba(143,180,232,.22), transparent 60%),
      radial-gradient(70% 42% at 50% 100%, rgba(196,214,240,.26), transparent 66%),
      linear-gradient(180deg, #f9fbfe 0%, #eef3fa 56%, #e8eef7 100%);
    background-repeat:no-repeat;
    background-size:100% 900px, 100% 800px, 100% 1000px, 100% 100%;
    background-position:0 0, 100% 0, 50% 100%, 0 0;
  }
  /* 卡片后方的柔光斑：让磨砂玻璃的 blur/saturate 有可折射的底色 */
  body::before {
    content:""; position:absolute; top:0; left:0; right:0; height:820px;
    pointer-events:none;
    background:
      radial-gradient(420px 320px at 58% 26%, rgba(143,180,232,.30), transparent 72%),
      radial-gradient(360px 280px at 40% 14%, rgba(168,197,238,.24), transparent 72%);
  }
  header, main { position:relative; z-index:1; }
  header {
    width:100%; padding:32px 22px 12px;
    display:flex; align-items:center; gap:10px;
  }
  header.narrow { max-width:420px; }
  header.wide { max-width:760px; }
  header .brand { font-size:22px; font-weight:600; letter-spacing:-.5px; color:var(--ink); }
  header .sub {
    font-size:11.5px; font-weight:500; letter-spacing:.02em; color:var(--accent-text);
    padding:3px 10px; border-radius:var(--r-pill);
    background:rgba(255,255,255,.55); border:1px solid var(--glass-border);
    box-shadow:var(--glass-hi);
  }
  main { width:100%; max-width:420px; padding:10px 22px 48px; }
  main.wide { max-width:760px; }
  .card {
    position:relative; padding:30px 28px;
    background:var(--glass-fill); border:1px solid var(--glass-edge); border-radius:var(--r-xl);
    box-shadow:var(--shadow), var(--glass-hi), var(--glass-lo);
    -webkit-backdrop-filter:blur(22px) saturate(1.35); backdrop-filter:blur(22px) saturate(1.35);
  }
  h1 { font-size:24px; font-weight:600; line-height:1.25; letter-spacing:-.5px; margin:0 0 8px; }
  p.lead { color:var(--muted); font-size:14px; line-height:1.65; margin:0 0 20px; }
  label {
    display:block; font-size:13px; font-weight:600; letter-spacing:.01em;
    color:var(--ink-2); margin:16px 0 7px;
  }
  input {
    width:100%; padding:12px 14px; font:inherit; font-size:15px; line-height:1.4; color:var(--ink);
    background:rgba(255,255,255,.72); border:1px solid var(--glass-border); border-radius:12px;
    box-shadow:inset 0 1px 2px rgba(45,65,100,.06); -webkit-appearance:none; appearance:none;
    transition:border-color var(--dur) var(--ease), box-shadow var(--dur) var(--ease),
               background var(--dur) var(--ease);
  }
  input::placeholder { color:var(--muted-2); }
  input:hover:not(:focus) { border-color:rgba(143,180,232,.42); }
  input:focus {
    outline:none; background:#fff; border-color:rgba(143,180,232,.9);
    box-shadow:0 0 0 4px rgba(143,180,232,.22), inset 0 1px 2px rgba(45,65,100,.04);
  }
  input:-webkit-autofill {
    -webkit-text-fill-color:var(--ink);
    -webkit-box-shadow:0 0 0 1000px #fff inset;
    caret-color:var(--ink);
  }
  /* ── 按钮：主按钮（玻璃蓝实心）五态 ───────────────────────────── */
  button { font:inherit; }
  .btn {
    position:relative; display:inline-flex; align-items:center; justify-content:center; gap:8px;
    width:100%; margin-top:22px; padding:13px 22px;
    font-size:15px; font-weight:600; letter-spacing:.01em; color:var(--accent-ink);
    background:linear-gradient(180deg, #d4e4f9 0%, #aecaf0 52%, #9bbdea 100%);
    border:1px solid rgba(255,255,255,.62); border-radius:var(--r-pill); cursor:pointer;
    box-shadow:var(--shadow-sm), var(--glass-hi), inset 0 -1px 0 rgba(84,116,166,.18);
    -webkit-tap-highlight-color:transparent;
    transition:transform var(--dur) var(--ease), box-shadow var(--dur) var(--ease),
               filter var(--dur) var(--ease), background var(--dur) var(--ease);
  }
  .btn:hover:not(:disabled):not(.is-loading) {
    transform:translateY(-1px); filter:brightness(1.03);
    box-shadow:var(--shadow), var(--glass-hi), inset 0 -1px 0 rgba(84,116,166,.16);
  }
  .btn:active:not(:disabled):not(.is-loading) {
    transform:translateY(0) scale(.995); filter:brightness(.97);
    box-shadow:var(--shadow-sm), inset 0 2px 6px rgba(45,65,100,.16);
  }
  .btn:focus-visible { outline:3px solid rgba(143,180,232,.55); outline-offset:2px; }
  .btn:disabled {
    opacity:.5; cursor:not-allowed; transform:none; filter:saturate(.6);
    box-shadow:var(--glass-hi);
  }
  .btn.is-loading { color:transparent; pointer-events:none; }
  .btn.is-loading:disabled { opacity:.85; }
  .btn.is-loading::after {
    content:""; position:absolute; width:18px; height:18px; border-radius:50%;
    border:2px solid rgba(29,29,31,.26); border-top-color:var(--ink);
    animation:yx-spin .7s linear infinite;
  }
  @keyframes yx-spin { to { transform:rotate(360deg); } }
  /* 次按钮：玻璃描边 */
  .link-button {
    display:inline-flex; align-items:center; justify-content:center;
    width:auto; margin:0; padding:10px 20px;
    font-size:14px; font-weight:600; color:var(--ink); text-decoration:none; cursor:pointer;
    background:var(--glass-fill-soft); border:1px solid var(--glass-border);
    border-radius:var(--r-pill); box-shadow:var(--glass-hi);
    transition:transform var(--dur) var(--ease), box-shadow var(--dur) var(--ease),
               border-color var(--dur) var(--ease), background var(--dur) var(--ease);
  }
  .link-button:hover {
    transform:translateY(-1px); border-color:rgba(143,180,232,.55);
    background:linear-gradient(180deg, rgba(255,255,255,.92), rgba(234,241,251,.72));
    box-shadow:var(--shadow-sm), var(--glass-hi);
  }
  .link-button:active {
    transform:translateY(0); box-shadow:inset 0 2px 6px rgba(45,65,100,.10);
  }
  .link-button:focus-visible { outline:3px solid rgba(143,180,232,.55); outline-offset:2px; }
  .link-button:disabled { opacity:.5; cursor:not-allowed; transform:none; }
  .btn-auto { width:auto; }
  .btn-compact { width:auto; margin-top:0; padding:11px 20px; }
  /* 危险按钮：克制的红 */
  .btn-danger {
    color:var(--red); background:linear-gradient(180deg, rgba(255,247,244,.95), rgba(255,238,232,.85));
    border:1px solid var(--red-line); border-radius:var(--r-pill); cursor:pointer;
    box-shadow:var(--glass-hi);
    transition:transform var(--dur) var(--ease), box-shadow var(--dur) var(--ease),
               border-color var(--dur) var(--ease), background var(--dur) var(--ease);
  }
  .btn-danger:hover {
    transform:translateY(-1px); border-color:#e9a897;
    background:linear-gradient(180deg, rgba(255,241,236,.98), rgba(255,230,223,.9));
    box-shadow:0 1px 2px rgba(163,48,26,.08), 0 8px 18px -12px rgba(163,48,26,.35), var(--glass-hi);
  }
  .btn-danger:active { transform:translateY(0); box-shadow:inset 0 2px 6px rgba(163,48,26,.12); }
  .btn-danger:focus-visible { outline:3px solid rgba(163,48,26,.35); outline-offset:2px; }
  .btn-danger:disabled { opacity:.5; cursor:not-allowed; transform:none; }
  /* ── 提示条 ─────────────────────────────────────────────────── */
  .error {
    display:flex; gap:9px; align-items:flex-start;
    background:linear-gradient(180deg, rgba(255,246,243,.96), rgba(255,238,232,.86));
    border:1px solid var(--red-line); color:var(--red);
    padding:12px 14px; border-radius:var(--r-md); font-size:13.5px; line-height:1.55;
    margin:0 0 18px; box-shadow:var(--glass-hi), 0 1px 2px rgba(163,48,26,.06);
  }
  .error::before {
    content:"!"; flex:0 0 auto; width:18px; height:18px; margin-top:1px;
    border-radius:50%; background:var(--red); color:#fff;
    font-size:12px; font-weight:700; line-height:18px; text-align:center;
  }
  .notice {
    margin-top:20px; padding:14px 16px; border-radius:var(--r-md);
    background:linear-gradient(180deg, rgba(234,241,251,.92), rgba(234,241,251,.62));
    border:1px solid rgba(143,180,232,.32); color:#3f5370;
    font-size:13px; line-height:1.65; box-shadow:var(--glass-hi);
  }
  .notice strong { color:#2f4a6b; font-weight:600; }
  /* ── 链接 / 页脚 ────────────────────────────────────────────── */
  a { color:var(--accent-deep); text-decoration:none; transition:color var(--dur) var(--ease); }
  a:hover { color:#4f83d4; }
  .foot { margin-top:18px; font-size:13px; line-height:1.7; color:var(--muted); text-align:center; }
  .foot a { color:var(--accent-deep); font-weight:500; }
  .foot a:hover { text-decoration:underline; text-underline-offset:3px; }
  /* ── 账号页信息块 ───────────────────────────────────────────── */
  .meta {
    display:grid; grid-template-columns:auto minmax(0,1fr); gap:9px 18px;
    font-size:14px; margin:18px 0 22px;
  }
  .meta dt { color:var(--muted); font-size:13px; }
  .meta dd {
    margin:0; font-family:var(--mono); font-size:13px; color:var(--ink-2);
    word-break:break-all; overflow-wrap:anywhere;
  }
  .inline-form { display:inline; }
  pre.policy {
    white-space:pre-wrap; font-family:inherit; font-size:14px; line-height:1.85;
    margin:0; color:var(--ink-2);
  }
  .credit-grid { display:grid; grid-template-columns:repeat(3,1fr); gap:12px; margin:16px 0 8px; }
  .credit-grid .cell {
    background:var(--glass-fill-soft); border:1px solid var(--glass-border);
    border-radius:var(--r-lg); padding:14px 16px; box-shadow:var(--glass-hi);
  }
  .credit-grid .cell span { display:block; color:var(--muted); font-size:12.5px; }
  .credit-grid .cell b {
    display:block; margin-top:5px; font-size:24px; font-weight:600;
    letter-spacing:-.6px; font-variant-numeric:tabular-nums;
  }
  .table-scroll { overflow-x:auto; -webkit-overflow-scrolling:touch; }
  .credit-table { width:100%; border-collapse:separate; border-spacing:0 6px; margin-top:14px; font-size:13px; }
  .credit-table th {
    text-align:left; color:var(--muted); font-weight:600; font-size:12px;
    padding:0 10px 2px; white-space:nowrap;
  }
  .credit-table td {
    padding:11px 10px; vertical-align:top; background:rgba(255,255,255,.55);
    border-top:1px solid rgba(255,255,255,.8); border-bottom:1px solid rgba(31,45,70,.05);
  }
  .credit-table tr td:first-child {
    border-radius:12px 0 0 12px; border-left:1px solid rgba(255,255,255,.8);
  }
  .credit-table tr td:last-child {
    border-radius:0 12px 12px 0; border-right:1px solid rgba(255,255,255,.8);
  }
  .credit-table .num { text-align:right; font-variant-numeric:tabular-nums; white-space:nowrap; }
  .credit-pos { color:var(--green); }
  .credit-neg { color:var(--red); }
  .redeem-row { display:flex; gap:8px; margin-top:10px; align-items:center; }
  .redeem-row input { flex:1; min-width:0; }
  @media (max-width:520px) {
    header { padding:24px 18px 10px; }
    main { padding:8px 18px 40px; }
    .card { padding:24px 20px; border-radius:22px; }
    h1 { font-size:22px; }
    /* iOS Safari：输入框字号 <16px 会在聚焦时自动放大页面 */
    input { font-size:16px; }
    .credit-grid { grid-template-columns:1fr; }
    .redeem-row { flex-wrap:wrap; }
    .redeem-row .btn-compact { width:100%; }
  }
  @media (max-width:380px) {
    .card { padding:22px 16px; }
    .credit-table { font-size:12px; }
    .credit-table th, .credit-table td { padding:9px 7px; }
  }
  @media (prefers-reduced-motion: reduce) {
    *, *::before, *::after { transition-duration:.01ms !important; animation-duration:.01ms !important; }
  }

/* ── 账号菜单 / 工作台门户（设计：高频显性、低频收纳、技术隐藏、危险隔离）── */
header{position:relative;z-index:200}
.user-menu{margin-left:auto;position:relative}
.user-menu summary{list-style:none;cursor:pointer;display:flex;align-items:center;gap:8px;padding:6px 10px;border-radius:999px;border:1px solid var(--line,rgba(15,35,66,.12));background:rgba(255,255,255,.6);font-size:13.5px;font-weight:550;color:#1c2b45}
.user-menu summary::-webkit-details-marker{display:none}
.user-menu summary:hover{background:#fff}
.user-menu .avatar{width:24px;height:24px;border-radius:50%;background:#2f6bff;color:#fff;display:flex;align-items:center;justify-content:center;font-size:12px;font-weight:600}
.user-menu[open] summary{background:#fff;box-shadow:0 2px 10px rgba(15,35,66,.08)}
.user-menu .menu-pop{position:absolute;right:0;top:calc(100% + 6px);min-width:180px;background:#fff;border:1px solid rgba(15,35,66,.1);border-radius:12px;box-shadow:0 8px 30px rgba(15,35,66,.12);padding:6px;z-index:50}
.user-menu .menu-pop a,.user-menu .menu-pop button{display:block;width:100%;text-align:left;padding:9px 12px;border-radius:8px;font-size:13.5px;color:#1c2b45;text-decoration:none;border:0;background:none;cursor:pointer}
.user-menu .menu-pop a:hover,.user-menu .menu-pop button:hover{background:#f2f5fa}
.user-menu .menu-pop .menu-sep{height:1px;background:rgba(15,35,66,.08);margin:5px 8px}
.hero-card{background:linear-gradient(135deg,#f7faff 0%,#eef4ff 100%);border:1px solid rgba(47,107,255,.14)}
.hero-card h1{font-size:22px;letter-spacing:-.4px;margin-bottom:4px}
.hero-enter{display:inline-flex;align-items:center;gap:8px;background:#2f6bff;color:#fff;font-size:16px;font-weight:600;padding:13px 30px;border-radius:12px;text-decoration:none;border:0;cursor:pointer;box-shadow:0 4px 14px rgba(47,107,255,.28);transition:transform .12s ease,box-shadow .12s ease}
.hero-enter:hover{transform:translateY(-1px);box-shadow:0 6px 18px rgba(47,107,255,.34)}
.hero-start{background:#2f6bff;color:#fff;font-size:15px;font-weight:600;padding:12px 26px;border-radius:12px;border:0;cursor:pointer;box-shadow:0 4px 14px rgba(47,107,255,.24)}
.status-pill{display:inline-flex;align-items:center;gap:6px;font-size:13px;font-weight:550;padding:4px 12px;border-radius:999px;background:rgba(20,160,90,.1);color:#12805a}
.status-pill.off{background:rgba(15,35,66,.07);color:#5a6b8a}
.credit-split{display:grid;grid-template-columns:1fr 1fr;gap:12px;margin-top:14px}
.credit-split .cell{border:1px solid rgba(15,35,66,.1);border-radius:12px;padding:14px 16px;background:#fff}
.credit-split .cell span{display:block;font-size:12.5px;color:var(--muted);margin-bottom:4px}
.credit-split .cell b{font-size:24px;letter-spacing:-.5px}
.credit-split .cell small{display:block;font-size:12px;color:var(--muted);margin-top:4px}
.danger-zone{margin:26px auto 8px;max-width:760px;text-align:center}
.danger-zone a{font-size:12.5px;color:#9aa7bd;text-decoration:none}
.danger-zone a:hover{color:#a3301a;text-decoration:underline}
`;

/**
 * 密码可见性切换的样式：把「眼睛」按钮叠在输入框右侧，沿用玻璃风配色。
 * 只在注入 nonce 脚本的登录 / 注册页生效，不影响其余无脚本页面。
 */
const AUTH_TOGGLE_CSS = `
  .pw-wrap { position:relative; }
  .pw-wrap input { padding-right:46px; }
  .pw-eye {
    position:absolute; right:6px; top:50%; transform:translateY(-50%);
    width:34px; height:34px; padding:0; border:0; border-radius:9px;
    display:inline-flex; align-items:center; justify-content:center;
    background:transparent; box-shadow:none; color:#6e6e73; cursor:pointer;
  }
  .pw-eye:hover { color:#4a6fa5; background:rgba(143,180,232,.14); }
  .pw-eye:focus-visible { outline:2px solid rgba(143,180,232,.72); outline-offset:1px; }
  .pw-eye svg { width:20px; height:20px; display:block; }
  .pw-eye .eye-off { display:none; }
  .pw-eye.is-on .eye-on { display:none; }
  .pw-eye.is-on .eye-off { display:block; }
`;

/**
 * 水墨主题覆盖：只在 `data-theme="ink"` 时生效，默认玻璃蓝页面的 CSS 原文不变。
 * 色板对齐 42832 水墨工作台（纸色底、松绿强调、宋体标题）。
 */
const INK_AUTH_CSS = `
  html[data-theme="ink"] {
    --ink:#20382e; --ink-2:#234338; --muted:#54675e; --muted-2:#647268;
    --line:#dddccc;
    --accent:#c7deca; --accent-strong:#afcdb2; --accent-deep:#20563f;
    --accent-soft:#eef2e7; --accent-text:#205741; --accent-ink:#fffef5;
    --green:#166343; --green-soft:#e4eee0;
    --red:#aa3720; --red-soft:#fff6f3; --red-line:#e2c4b8;
    --glass-fill:linear-gradient(180deg, rgba(255,254,249,.96), rgba(255,253,246,.88));
    --glass-fill-soft:linear-gradient(180deg, rgba(255,254,249,.92), rgba(246,243,235,.78));
    --glass-edge:rgba(255,254,249,.92);
    --glass-border:rgba(32,56,46,.12);
    --glass-hi:inset 0 1px 0 rgba(255,255,255,.9);
    --glass-lo:inset 0 -1px 0 rgba(32,56,46,.08);
    --shadow-sm:0 1px 2px rgba(32,56,46,.08), 0 8px 20px -14px rgba(32,56,46,.22);
    --shadow:0 1px 2px rgba(32,56,46,.10), 0 12px 28px -14px rgba(32,56,46,.20), 0 28px 56px -36px rgba(32,56,46,.28);
    --shadow-lift:0 2px 6px rgba(32,56,46,.12), 0 18px 36px -16px rgba(32,56,46,.24), 0 36px 72px -40px rgba(32,56,46,.32);
    --font:"Songti SC","Noto Serif CJK SC","Source Han Serif SC","STSong",serif;
  }
  html[data-theme="ink"] body {
    background-color:#f6f3eb;
    background-image:linear-gradient(180deg, #fbf8f0 0%, #f6f3eb 56%, #efe8d8 100%);
  }
  html[data-theme="ink"] body::before { background:none; }
  html[data-theme="ink"] header .brand,
  html[data-theme="ink"] h1 { font-family:var(--font); }
  html[data-theme="ink"] .btn {
    color:var(--accent-ink);
    background:linear-gradient(180deg, #2a6a50 0%, #20563f 52%, #184434 100%);
    border-color:rgba(255,254,245,.28);
  }
  html[data-theme="ink"] .hero-enter,
  html[data-theme="ink"] .hero-start { background:#20563f; box-shadow:0 4px 14px rgba(32,86,63,.28); }
  html[data-theme="ink"] .hero-card { background:linear-gradient(135deg,#fffef9 0%,#eef2e7 100%); border-color:rgba(32,86,63,.16); }
  html[data-theme="ink"] .user-menu .avatar { background:#20563f; }
  html[data-theme="ink"] a, html[data-theme="ink"] .foot a { color:#16563c; }
  html[data-theme="ink"] a:hover { color:#123c2e; }
  html[data-theme="ink"] .notice {
    background:linear-gradient(180deg, rgba(238,242,231,.96), rgba(238,242,231,.72));
    border-color:rgba(32,86,63,.22); color:#234338;
  }
  html[data-theme="ink"] .notice strong { color:#20563f; }
  html[data-theme="ink"] header .sub {
    color:#205741; background:rgba(255,254,249,.72); border-color:rgba(32,56,46,.12);
  }
`;

/**
 * 密码可见性切换脚本（CSP nonce 放行）：只做 type 在 password / text 之间
 * 的切换，不改表单值、不发请求；默认保持隐藏态。
 */
const AUTH_TOGGLE_JS = `(function () {
  var eyes = document.querySelectorAll("button.pw-eye");
  for (var i = 0; i < eyes.length; i += 1) {
    eyes[i].addEventListener("click", function () {
      var field = document.getElementById(this.getAttribute("data-target"));
      if (!field) return;
      var show = field.type === "password";
      field.type = show ? "text" : "password";
      this.setAttribute("aria-pressed", show ? "true" : "false");
      this.setAttribute("aria-label", show ? "隐藏密码" : "显示密码");
      this.setAttribute("title", show ? "隐藏密码" : "显示密码");
      this.classList.toggle("is-on", show);
      field.focus();
    });
  }
})();`;

/** 密码框右侧的「眼睛」按钮；targetId 指向同一表单里的密码输入框。 */
function passwordEyeButton(targetId: string): string {
  return `<button type="button" class="pw-eye" data-target="${escapeHtml(targetId)}" aria-label="显示密码" aria-pressed="false" title="显示密码">
          <svg class="eye-on" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M2 12s3.6-6 10-6 10 6 10 6-3.6 6-10 6S2 12 2 12Z"/><circle cx="12" cy="12" r="2.6"/></svg>
          <svg class="eye-off" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3 3l18 18"/><path d="M10.6 6.2A10.9 10.9 0 0 1 12 6c6.4 0 10 6 10 6a17.6 17.6 0 0 1-3.2 3.8"/><path d="M6.3 7.4C3.8 8.9 2 12 2 12s3.6 6 10 6c1.4 0 2.7-.3 3.9-.7"/><path d="M9.9 9.9a3 3 0 0 0 4.2 4.2"/></svg>
        </button>`;
}

function layout(
  title: string,
  body: string,
  wide = false,
  nonce: string | null = null,
  headerRight = "",
  theme: PortalThemeName = "default",
): string {
  const toggle = nonce
    ? `<style>${AUTH_TOGGLE_CSS}</style>
<script nonce="${escapeHtml(nonce)}">${AUTH_TOGGLE_JS}</script>`
    : "";
  const ink = theme === "ink";
  return `<!doctype html>
<html lang="zh-CN"${ink ? ` data-theme="ink"` : ""}>
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex, nofollow">
<meta name="theme-color" content="${ink ? "#f6f3eb" : "#eef3fa"}">
<title>${escapeHtml(title)} · 研学实践宝</title>
<style>${AUTH_CSS}${ink ? INK_AUTH_CSS : ""}</style>
</head>
<body>
<header class="${wide ? "wide" : "narrow"}"><span class="brand">研学实践宝</span><span class="sub">邀请制内测</span>${headerRight}</header>
${body}
${toggle}
</body>
</html>`;
}

function privacyBlock(theme: PortalThemeName = "default"): string {
  return `<div class="notice"><strong>隐私提示：</strong>${escapeHtml(PRIVACY_NOTICE_SHORT)}
    <a href="${PortalTheme.href("/privacy", theme)}">查看完整说明</a></div>`;
}

export function renderLoginPage(
  options: { errorCode?: string | null; nonce?: string | null; theme?: PortalThemeName } = {},
): string {
  const error = friendlyError(options.errorCode);
  const theme = options.theme ?? "default";
  return layout(
    "登录",
    `<main>
      <div class="card">
        <h1>登录</h1>
        <p class="lead">使用管理员发给你的账号登录。</p>
        ${error ? `<div class="error" role="alert">${escapeHtml(error)}</div>` : ""}
        <form method="post" action="${PortalTheme.href("/login", theme)}" autocomplete="on">
          ${theme === "ink" ? `<input type="hidden" name="theme" value="ink">` : ""}
          <label for="username">用户名</label>
          <input id="username" name="username" type="text" required maxlength="32" autocomplete="username" autocapitalize="none" spellcheck="false">
          <label for="password">密码</label>
          <div class="pw-wrap">
            <input id="password" name="password" type="password" required maxlength="128" autocomplete="current-password">
            ${passwordEyeButton("password")}
          </div>
          <button class="btn" type="submit">登录</button>
        </form>
        <p class="foot" style="text-align:left;margin-top:10px">忘记密码？请联系管理员重置（内测期不开放自助找回）。</p>
        ${privacyBlock(theme)}
        <p class="foot">还没有账号？请向管理员索取邀请码，然后 <a href="${PortalTheme.href("/register", theme)}">注册</a>。</p>
      </div>
    </main>`,
    false,
    options.nonce ?? null,
    "",
    theme,
  );
}

export function renderRegisterPage(
  options: { errorCode?: string | null; nonce?: string | null; theme?: PortalThemeName } = {},
): string {
  const error = friendlyError(options.errorCode);
  const theme = options.theme ?? "default";
  return layout(
    "注册",
    `<main>
      <div class="card">
        <h1>注册</h1>
        <p class="lead">注册需要管理员发放的邀请码。每个邀请码通常只能使用一次。</p>
        ${error ? `<div class="error" role="alert">${escapeHtml(error)}</div>` : ""}
        <form method="post" action="${PortalTheme.href("/register", theme)}" autocomplete="on">
          <label for="inviteCode">邀请码</label>
          <input id="inviteCode" name="inviteCode" type="text" required maxlength="64" autocomplete="off" autocapitalize="characters" spellcheck="false" placeholder="YX-XXXX-XXXX-XXXX">
          <label for="username">用户名</label>
          <input id="username" name="username" type="text" required maxlength="32" autocomplete="username" autocapitalize="none" spellcheck="false" placeholder="3–32 位字母、数字、下划线或短横线">
          <label for="displayName">怎么称呼你（可不填）</label>
          <input id="displayName" name="displayName" type="text" maxlength="64" autocomplete="nickname">
          <label for="password">密码</label>
          <div class="pw-wrap">
            <input id="password" name="password" type="password" required minlength="6" maxlength="128" autocomplete="new-password">
            ${passwordEyeButton("password")}
          </div>
          <label for="passwordConfirm">再输一次密码</label>
          <div class="pw-wrap">
            <input id="passwordConfirm" name="passwordConfirm" type="password" required minlength="6" maxlength="128" autocomplete="new-password">
            ${passwordEyeButton("passwordConfirm")}
          </div>
          <p class="foot" style="text-align:left;margin-top:8px">密码至少 6 位，别用 123456 这类一眼能猜到的，也别包含自己的用户名。内测期没有自助找回，请确认后再提交。</p>
          <button class="btn" type="submit">创建账号</button>
        </form>
        ${privacyBlock(theme)}
        <p class="foot">已有账号？<a href="${PortalTheme.href("/login", theme)}">去登录</a></p>
      </div>
    </main>`,
    false,
    options.nonce ?? null,
    "",
    theme,
  );
}

export function renderPrivacyPage(theme: PortalThemeName = "default"): string {
  return layout(
    "隐私说明",
    `<main class="wide">
      <div class="card">
        <h1>隐私说明</h1>
        <p class="lead">内测阶段的数据使用说明。请在使用前阅读。</p>
        <pre class="policy">${escapeHtml(PRIVACY_NOTICE_FULL)}</pre>
        <p class="foot"><a href="${PortalTheme.href("/login", theme)}">返回登录</a></p>
      </div>
    </main>`,
    true,
    null,
    "",
    theme,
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

function instancePanel(instance: HomeInstanceView, theme: PortalThemeName = "default"): string {
  const status = instance.status || "none";
  const statusLabel = instanceStatusLabel(status);
  const running = status === "ready" || status === "idle";
  const inProgress = ["creating", "booting", "starting", "requested", "stopping"].includes(status);
  const canStart = status === "none" || status === "stopped" || status === "failed";
  const startLabel = status === "none" ? "创建工作台" : status === "failed" ? "重试启动" : "启动工作台";

  const enterButton = running && instance.url
    ? `<a href="${escapeHtml(PortalTheme.enterWorkbenchHref(instance.url, theme))}" id="enter-workbench" style="text-decoration:none"><button class="hero-enter" type="button">进入工作台 →</button></a>`
    : "";
  // 表单本身就是无脚本兜底：没有 JavaScript 时直接 POST /instance/ensure；
  // 有脚本时拦截提交显示等待态，不会把按钮永久禁用。
  const startButton = canStart
    ? `<form class="inline-form" method="post" action="${PortalTheme.href("/instance/ensure", theme)}" id="start-form">
         <button class="hero-start" type="submit" id="start-instance">${startLabel}</button>
       </form>`
    : "";
  const waiting = `<p class="lead" id="instance-waiting" style="display:${inProgress ? "block" : "none"};margin-top:14px">
      <span id="instance-progress-dot">⏳</span> 正在搭建你的工作台，通常需要 5–30 秒；可以先去泡杯茶，页面会自动刷新。</p>`;
  const hint = running
    ? `<p class="lead" style="margin-top:14px">工作台正在运行。点「进入工作台」开始做物料。</p>`
    : status === "none"
      ? `<p class="lead" style="margin-top:14px">你的专属工作台还没创建。点「创建工作台」，约 10 秒。</p>`
      : status === "failed"
        ? `<p class="lead" style="margin-top:14px">上次启动没有完成。可以再试一次；如果多次失败，把这一屏发给管理员。</p>`
        : status === "stopped"
          ? `<p class="lead" style="margin-top:14px">工作台已休眠，文件和数据都还在。点「启动工作台」唤醒。</p>`
          : "";

  const statusPill = `<span class="status-pill${running ? "" : " off"}" id="instance-status" data-status="${escapeHtml(status)}" title="${escapeHtml(status)}">${running ? "●" : "○"} ${escapeHtml(statusLabel)}</span>`;
  return `<div class="card hero-card" style="margin-bottom:18px">
    <div style="display:flex;justify-content:space-between;align-items:flex-start;gap:12px;flex-wrap:wrap">
      <h1>我的 AI 工作台</h1>
      ${statusPill}
    </div>
    ${hint}
    <div style="display:flex;gap:10px;flex-wrap:wrap;align-items:center;margin-top:14px">
      ${enterButton}${startButton}
    </div>
    ${waiting}
    <p class="lead" id="instance-error" style="display:none;color:#a3301a;margin-top:14px"></p>
    ${instance.host ? `<details style="margin-top:14px"><summary style="font-size:12.5px;color:var(--muted);cursor:pointer">技术信息（排查问题时给管理员）</summary><p style="margin:8px 0 0"><span id="instance-host" style="font-family:var(--mono);font-size:12.5px;color:var(--muted)">${escapeHtml(instance.host)}</span></p></details>` : `<span id="instance-host" style="display:none"></span>`}
  </div>`;
}

/** 内联脚本轮询同源实例 API；该页面使用放宽的 ACCOUNT_CSP。 */
const HOME_SCRIPT = `<script>
(function () {
  var statusEl = document.getElementById("instance-status");
  var form = document.getElementById("start-form");
  var waiting = document.getElementById("instance-waiting");
  var errorEl = document.getElementById("instance-error");
  var status = statusEl ? (statusEl.getAttribute("data-status") || "") : "";
  var inProgress = ["creating", "booting", "starting", "requested", "stopping"].indexOf(status) >= 0;

  function showError(text) {
    if (!errorEl) return;
    errorEl.textContent = text;
    errorEl.style.display = "block";
    if (waiting) waiting.style.display = "none";
  }
  function showWaiting() {
    if (waiting) waiting.style.display = "block";
    if (errorEl) errorEl.style.display = "none";
  }
  function poll() {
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
          } else if (inst && inst.status === "failed") {
            clearInterval(timer);
            showError("启动没有成功。刷新页面可以重试；如果多次失败，把这一屏发给管理员。");
          } else if (attempts > 90) {
            clearInterval(timer);
            showError("等了比较久还没好。刷新页面重试；如果一直这样，把这一屏发给管理员。");
          }
        })
        .catch(function () { /* 网络抖动，下一轮重试 */ });
    }, 2000);
  }

  if (form) {
    form.addEventListener("submit", function () {
      // 不阻止提交：POST 完成会自动回到本页；这里只给即时反馈。
      // 也不禁用按钮，失败时用户可以直接再点一次。
      showWaiting();
    });
  }
  // 只有服务端状态确实是「进行中」才轮询；不再用界面文字正则猜状态。
  if (inProgress) poll();
})();
</script>`;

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
      const label = ledgerKindLabel(entry.kind);
      const source = ledgerSourceLabel(entry.source);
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
    <h1 style="font-size:19px;letter-spacing:-.3px">我的积分</h1>
    <p class="lead" style="margin:4px 0 0">积分用于文本对话与生图。</p>
    ${flash ? `<div class="error" style="margin-top:12px" role="alert">${escapeHtml(flash)}</div>` : ""}
    <div class="credit-split">
      <div class="cell"><span>今日免费额度剩余</span><b>${fmtCredit(summary.freeRemaining)}</b><small>每天 00:00 补满 ${fmtCredit(summary.dailyFreeCredits)}，当天有效；北京时间 ${escapeHtml(fmtCreditTime(new Date(summary.resetAt)))} 重置</small></div>
      <div class="cell"><span>付费余额</span><b>${fmtCredit(summary.balanceCredits)}</b><small>免费额度用完后才扣这里，永久有效${summary.arrearsCredits > 0 ? `；<b style="font-size:12px;color:#a3301a">欠费 ${fmtCredit(summary.arrearsCredits)}，请兑换补充</b>` : ""}</small></div>
    </div>
    <p class="lead" style="margin:8px 0 0">今日已用 ${fmtCredit(summary.todayConsumedCredits)} 积分。</p>
    <p class="lead" style="margin:10px 0 0;font-size:13px">有兑换码？进入工作台后点右上角积分旁的「充值」即可兑换，无需回到这里。</p>
    <div class="table-scroll">
      <table class="credit-table">
        <thead><tr><th>记录</th><th>类型</th><th class="num">积分变化</th><th class="num">免费 / 付费</th></tr></thead>
        <tbody>${creditLedgerRows(entries)}</tbody>
      </table>
    </div>
  </div>`;
}

export function renderHomePage(
  user: SessionUser,
  instance: HomeInstanceView,
  credits?: { summary: CreditWalletSummary; entries: LedgerEntryView[]; flash?: string | null } | null,
  theme: PortalThemeName = "default",
): string {
  const name = user.displayName || user.username;
  const menu = `<details class="user-menu">
    <summary><span class="avatar">${escapeHtml(name.slice(0, 1).toUpperCase())}</span>${escapeHtml(name)}</summary>
    <div class="menu-pop">
      ${user.role === "admin" ? `<a href="/admin">平台管理后台</a><div class="menu-sep"></div>` : ""}
      <a href="${PortalTheme.href("/privacy", theme)}">隐私说明</a>
      <form class="inline-form" method="post" action="${PortalTheme.href("/logout", theme)}" style="margin:0">
        <button type="submit">退出登录</button>
      </form>
    </div>
  </details>`;
  return layout(
    "我的工作台",
    `<main class="wide">
      <p style="margin:2px 0 14px;font-size:20px;font-weight:600;letter-spacing:-.3px">你好，${escapeHtml(name)}</p>
      ${instancePanel(instance, theme)}
      ${credits ? creditPanel(credits.summary, credits.entries, credits.flash ?? null) : ""}
      <details style="max-width:760px;margin-bottom:14px">
        <summary style="font-size:12.5px;color:var(--muted);cursor:pointer">账号与安全</summary>
        <div class="card" style="margin-top:8px">
          <dl class="meta">
            <dt>用户名</dt><dd>${escapeHtml(user.username)}</dd>
            <dt>账号角色</dt><dd>${user.role === "admin" ? "管理员" : "普通用户"}</dd>
          </dl>
          <p class="lead" style="margin:0">密码由管理员维护；忘记密码请联系管理员重置（内测期不开放自助找回）。</p>
          <details style="margin-top:10px">
            <summary style="font-size:12.5px;color:var(--muted);cursor:pointer">机构编号（排查问题时给管理员）</summary>
            <p class="meta" style="margin:8px 0 0"><dd id="tenant-id" style="font-family:var(--mono);font-size:12.5px;color:var(--muted)">${escapeHtml(user.tenantId)}</dd></p>
          </details>
        </div>
      </details>
      <div class="notice" style="max-width:760px">
        <strong>隐私提示：</strong>${escapeHtml(PRIVACY_NOTICE_SHORT)}
        <a href="${PortalTheme.href("/privacy", theme)}">查看完整说明</a>
      </div>
      <div class="danger-zone">
        <a href="${PortalTheme.href("/account/delete", theme)}">删除我的账号与数据（不可恢复）</a>
      </div>
    </main>
    ${HOME_SCRIPT}`,
    true,
    null,
    menu,
    theme,
  );
}

export function renderSimplePage(title: string, message: string, theme: PortalThemeName = "default"): string {
  return layout(
    title,
    `<main><div class="card"><h1>${escapeHtml(title)}</h1>
      <p class="lead">${escapeHtml(message)}</p>
      <p class="foot"><a href="${PortalTheme.href("/login", theme)}">返回登录</a></p></div></main>`,
    false,
    null,
    "",
    theme,
  );
}
