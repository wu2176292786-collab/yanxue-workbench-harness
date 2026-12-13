/** 研学外壳样式 — Liquid Glass 视觉：
 *  中性浅灰 #F2F3F6 底、白玻璃卡片、深色正文 #1D1D1F；
 *  全站交互色改为柔和玻璃蓝（pastel #A8C5EE / strong #8FB4E8 / deep #6A9BE0），
 *  实心蓝控件用 #1D1D1F 深色字（对齐设计图 Continue / Cancel）。
 *  按钮与控件带顶部高光、细高光描边和蓝灰分层柔和投影；分段控件为玻璃轨道 + 淡蓝滑块。
 *  挂在 data-study-shell 作用域内，卸载插件即移除。 */
export const SHELL_CSS = `
[data-study-shell] {
  --st-accent:#a8c5ee; --st-accent-strong:#8fb4e8; --st-accent-deep:#6a9be0;
  --st-accent-soft:#eaf1fb; --st-accent-text:#4a6fa5; --st-accent-ink:#1d1d1f; --st-accent-tint:rgba(143,180,232,.18);
  --st-glass-fill:linear-gradient(180deg, rgba(255,255,255,.84), rgba(255,255,255,.58));
  --st-glass-fill-soft:linear-gradient(180deg, rgba(255,255,255,.74), rgba(255,255,255,.46));
  --st-glass-blue:linear-gradient(180deg, #c6daf5 0%, #a8c5ee 52%, #9abcea 100%);
  --st-glass-blue-hover:linear-gradient(180deg, #bcd3f2 0%, #9cbceb 52%, #8fb4e8 100%);
  --st-glass-blue-active:linear-gradient(180deg, #b0caf0 0%, #93b6e8 52%, #86ace4 100%);
  --st-glass-track:linear-gradient(180deg, rgba(231,235,242,.92), rgba(224,229,238,.92));
  --st-glass-edge:rgba(255,255,255,.85); --st-glass-border:rgba(31,45,70,.08);
  --st-glass-hi:inset 0 1px 0 rgba(255,255,255,.92);
  --st-glass-lo:inset 0 -1px 0 rgba(84,116,166,.12);
  --st-shadow-sm:0 1px 2px rgba(56,84,130,.08), 0 8px 20px -14px rgba(70,110,170,.28);
  --st-shadow:0 1px 2px rgba(56,84,130,.12), 0 10px 24px -12px rgba(70,110,170,.26), 0 20px 40px -28px rgba(90,130,190,.36);
  --st-shadow-blue:0 1px 2px rgba(70,105,160,.20), 0 8px 18px -8px rgba(100,140,200,.38), 0 18px 38px -24px rgba(110,150,210,.46);
  --st-inset:inset 0 1px 2px rgba(45,65,100,.09), inset 0 0 0 1px rgba(31,45,70,.045), 0 1px 0 rgba(255,255,255,.75);
  --st-green:#1d8a4e; --st-green-soft:#e9f8ef;
  --st-text:#1d1d1f; --st-sub:#6e6e73; --st-line:#e3e6ec; --st-hair:#d3d8e2; --st-bg:#f2f4f8; --st-card:#fff; --st-radius:24px;
  font-family:"PingFang SC","SF Pro SC","HarmonyOS Sans SC","Source Han Sans SC","Microsoft YaHei",system-ui,sans-serif;
  font-size:17px; line-height:1.5; color:var(--st-text); box-sizing:border-box; -webkit-font-smoothing:antialiased; }
[data-study-shell] *, [data-study-shell] *::before, [data-study-shell] *::after { box-sizing:border-box }
:where([data-study-shell]) button { font:inherit; cursor:pointer }
[data-study-shell] button:disabled { cursor:not-allowed; opacity:.45 }
[data-study-shell] h1,[data-study-shell] h2,[data-study-shell] h3,[data-study-shell] h4 { letter-spacing:-0.37px; line-height:1.15 }
[data-study-shell] :focus-visible { outline:2px solid rgba(143,180,232,.72); outline-offset:2px }

/* 左栏：浅蓝灰渐变上的磨砂玻璃板；导航每项都是独立玻璃胶囊 */
.st-side {
  height:calc(100% - 20px); width:calc(100% - 20px); margin:10px; border-radius:24px;
  background:
    radial-gradient(120% 55% at 20% 0%, rgba(168,197,238,.30), transparent 62%),
    radial-gradient(90% 40% at 100% 100%, rgba(143,180,232,.16), transparent 60%),
    linear-gradient(180deg, #f8fafd 0%, #eef2f9 55%, #e9eef6 100%);
  border:1px solid rgba(255,255,255,.78);
  box-shadow:0 1px 2px rgba(56,84,130,.10), 0 18px 44px -26px rgba(70,110,170,.38), inset 0 1px 0 rgba(255,255,255,.92);
  display:flex; flex-direction:column; padding:18px 14px 14px; overflow:hidden; gap:6px;
  -webkit-backdrop-filter:blur(22px) saturate(1.35); backdrop-filter:blur(22px) saturate(1.35);
}
.st-brand { display:flex; align-items:center; gap:12px; padding:4px 6px 20px; flex:none }
.st-brand-mark { width:46px; height:46px; border-radius:14px; display:grid; place-items:center; flex:none;
  background:var(--st-glass-fill); border:1px solid rgba(255,255,255,.9);
  box-shadow:0 1px 2px rgba(56,84,130,.10), 0 8px 18px -12px rgba(70,110,170,.30), inset 0 1px 0 rgba(255,255,255,.95), inset 0 -1px 0 rgba(84,116,166,.10);
  -webkit-backdrop-filter:blur(16px) saturate(1.3); backdrop-filter:blur(16px) saturate(1.3) }
.st-brand b { display:block; font-size:22px; font-weight:700; letter-spacing:-0.5px }
.st-brand small { display:block; font-size:12.5px; color:var(--st-sub); margin-top:3px; letter-spacing:0 }
.st-nav { all:unset; display:flex; align-items:center; gap:12px; height:44px; padding:0 14px; border-radius:99999px; font-size:15px; font-weight:500; color:var(--st-text); cursor:pointer; flex:none;
  background:var(--st-glass-fill); border:1px solid var(--st-glass-edge);
  box-shadow:var(--st-shadow-sm), var(--st-glass-hi), var(--st-glass-lo);
  -webkit-backdrop-filter:blur(16px) saturate(1.3); backdrop-filter:blur(16px) saturate(1.3);
  transition:background .16s,color .16s,box-shadow .16s,border-color .16s }
.st-nav:hover { background:linear-gradient(180deg, rgba(255,255,255,.96), rgba(244,248,254,.74)); border-color:rgba(143,180,232,.45); box-shadow:var(--st-shadow), var(--st-glass-hi) }
.st-nav[aria-current="page"] {
  background:var(--st-glass-blue); color:var(--st-accent-ink); font-weight:600; border-color:rgba(255,255,255,.62);
  box-shadow:var(--st-shadow-blue), inset 0 1px 0 rgba(255,255,255,.9), inset 0 -1px 0 rgba(106,155,224,.18)
}
.st-nav-sub { background:rgba(255,255,255,.42); border-color:rgba(255,255,255,.62); box-shadow:0 1px 2px rgba(56,84,130,.05), inset 0 1px 0 rgba(255,255,255,.72); font-weight:400 }
.st-nav-sub:hover { background:rgba(255,255,255,.72); border-color:rgba(143,180,232,.4); box-shadow:0 1px 2px rgba(56,84,130,.06), 0 8px 18px -14px rgba(70,110,170,.26), inset 0 1px 0 rgba(255,255,255,.8) }
.st-nav svg { width:19px; height:19px; flex:none }
/* 设置与模型：比主导航更大、更醒目，固定在导航区 */
.st-settings { height:56px; font-size:17px; font-weight:700; gap:13px; padding:0 17px; margin:4px 0 2px; letter-spacing:-0.2px; box-shadow:var(--st-shadow), var(--st-glass-hi), var(--st-glass-lo) }
.st-settings svg { width:24px; height:24px; color:var(--st-accent-text) }
/* 最近对话入口（顶栏 tab 区）与玻璃弹层 */
.st-tab-actions { margin-left:auto; display:flex; align-items:center; gap:8px; flex:none }
.st-newchat-btn { all:unset; display:inline-flex; align-items:center; justify-content:center; gap:7px; height:34px; padding:0 14px; border-radius:99999px; font-size:14px; font-weight:600; color:var(--st-accent-ink); cursor:pointer; flex:none;
  background:linear-gradient(180deg,#C6DAF5 0%,#A8C5EE 55%,#9ABCEA 100%); border:1px solid rgba(255,255,255,.62);
  box-shadow:0 1px 2px rgba(70,105,160,.18), 0 6px 14px -8px rgba(70,110,170,.42), inset 0 1px 0 rgba(255,255,255,.78);
  transition:background .16s,border-color .16s,box-shadow .16s,transform .16s }
.st-newchat-btn:hover { background:linear-gradient(180deg,#CFE0F7 0%,#B4CDF1 55%,#A3C3EC 100%); border-color:rgba(255,255,255,.78); box-shadow:0 1px 2px rgba(70,105,160,.2), 0 8px 18px -8px rgba(70,110,170,.5), inset 0 1px 0 rgba(255,255,255,.85) }
.st-newchat-btn:active { transform:translateY(1px) }
.st-newchat-btn svg { width:15px; height:15px; flex:none }
.st-recent-wrap { position:relative; flex:none }
.st-recent-btn { all:unset; display:inline-flex; align-items:center; gap:8px; height:34px; padding:0 13px; border-radius:99999px; font-size:14px; font-weight:500; color:var(--st-text); cursor:pointer;
  background:var(--st-glass-fill); border:1px solid var(--st-glass-edge);
  box-shadow:var(--st-shadow-sm), var(--st-glass-hi), var(--st-glass-lo);
  -webkit-backdrop-filter:blur(16px) saturate(1.3); backdrop-filter:blur(16px) saturate(1.3);
  transition:background .16s,border-color .16s,box-shadow .16s,color .16s }
.st-recent-btn:hover { border-color:rgba(143,180,232,.55); box-shadow:var(--st-shadow), var(--st-glass-hi) }
.st-recent-btn[aria-expanded="true"] { background:var(--st-accent-soft); border-color:rgba(143,180,232,.52); color:var(--st-accent-text) }
.st-recent-btn svg { width:17px; height:17px; color:var(--st-accent-text); flex:none }
.st-chev { display:grid; place-items:center; color:var(--st-sub); transition:transform .18s var(--ease) }
.st-recent-btn[aria-expanded="true"] .st-chev { transform:rotate(180deg) }
.st-recent-count { min-width:18px; height:18px; padding:0 5px; border-radius:99999px; display:grid; place-items:center; background:var(--st-accent-soft); color:var(--st-accent-text); font-size:11px; font-weight:600; line-height:1 }
.st-recent-pop { position:fixed; top:0; right:0; z-index:9999; box-sizing:border-box; width:352px; max-width:calc(100vw - 48px); padding:8px;
  border-radius:22px; background:linear-gradient(180deg, #FFFFFF 0%, #F8FBFF 100%); border:1px solid var(--st-glass-edge);
  box-shadow:var(--st-shadow-blue), var(--st-glass-hi); -webkit-backdrop-filter:blur(24px) saturate(1.4); backdrop-filter:blur(24px) saturate(1.4);
  animation:st-pop-in .16s var(--ease) }
.st-recent-pop-head { display:flex; align-items:baseline; justify-content:space-between; gap:12px; padding:9px 12px 8px }
.st-recent-pop-head b { font-size:15px; font-weight:600; letter-spacing:-0.2px }
.st-recent-pop-head span { font-size:12px; color:var(--st-sub); white-space:nowrap }
.st-recent-pop-list { display:flex; flex-direction:column; gap:2px; max-height:380px; overflow-y:auto; padding:2px; scrollbar-width:thin; scrollbar-color:rgba(143,180,232,.45) transparent }
.st-recent-pop-list::-webkit-scrollbar { width:6px }
.st-recent-pop-list::-webkit-scrollbar-track { background:transparent }
.st-recent-pop-list::-webkit-scrollbar-thumb { background:rgba(143,180,232,.42); border-radius:99999px }
.st-recent-item { all:unset; display:flex; flex-direction:column; gap:3px; padding:9px 10px; border-radius:14px; cursor:pointer; transition:background .14s,box-shadow .14s }
.st-recent-item:hover { background:rgba(255,255,255,.62) }
.st-recent-item.on { background:var(--st-accent-soft); box-shadow:inset 0 0 0 1px rgba(143,180,232,.35) }
.st-recent-item-main { display:flex; align-items:center; gap:8px; min-width:0 }
.st-recent-item-main b { font-size:14px; font-weight:500; color:var(--st-text); overflow:hidden; text-overflow:ellipsis; white-space:nowrap }
.st-recent-item.on .st-recent-item-main b { color:var(--st-accent-text); font-weight:600 }
.st-recent-item small { font-size:12px; color:var(--st-sub); padding-left:15px }
.st-recent-dot { width:7px; height:7px; border-radius:50%; background:#c7c7cc; flex:none }
.st-recent-dot.run { background:#8fb4e8; box-shadow:0 0 0 3px rgba(143,180,232,.16) }
.st-recent-pop-empty { display:flex; flex-direction:column; align-items:center; gap:6px; padding:30px 20px 26px; text-align:center; color:var(--st-sub) }
.st-recent-pop-empty > svg { width:30px; height:30px; color:#9db6d8; margin-bottom:2px }
.st-recent-pop-empty b { font-size:14px; font-weight:600; color:var(--st-text) }
.st-recent-pop-empty span { font-size:12.5px; line-height:1.5; max-width:230px }
.st-plugsec { flex:none; display:flex; flex-direction:column; gap:4px; margin-top:auto }
.st-sec { font-size:12.5px; font-weight:500; color:var(--st-sub); padding:20px 12px 8px; letter-spacing:.01em }
.st-plugbar { display:flex; align-items:center; gap:10px; margin:4px 0; padding:12px 14px; border:1px solid var(--st-glass-edge); border-radius:20px;
  background:var(--st-glass-fill-soft); box-shadow:var(--st-shadow-sm), var(--st-glass-hi); cursor:pointer; text-align:left; transition:border-color .16s,box-shadow .16s;
  -webkit-backdrop-filter:blur(18px) saturate(1.35); backdrop-filter:blur(18px) saturate(1.35) }
.st-plugbar:hover { border-color:rgba(143,180,232,.55); box-shadow:var(--st-shadow), var(--st-glass-hi) }
.st-plugstack { display:flex; flex:none }
.st-plugstack i { width:28px; height:28px; border-radius:9px; display:grid; place-items:center; font-style:normal; font-size:12px; color:var(--st-accent-text); border:1px solid rgba(255,255,255,.9); margin-left:-8px; box-shadow:0 1px 2px rgba(56,84,130,.10), inset 0 1px 0 rgba(255,255,255,.95) }
.st-plugstack i svg { width:16px; height:16px }
.st-plugstack i:first-child { margin-left:0 }
.st-brand-mark svg { width:30px; height:30px }
.st-plugbar-label { flex:1; min-width:0; font-size:13.5px; font-weight:600; display:flex; flex-direction:column; gap:2px; white-space:nowrap }
.st-plugbar-label small { font-weight:400; font-size:12px; color:var(--st-sub); white-space:nowrap }
.st-plugwrap { display:flex; flex-direction:column }
.st-plug { all:unset; box-sizing:border-box; width:100%; display:flex; align-items:center; gap:10px; height:38px; padding:0 10px 0 20px; font-size:13.5px; color:var(--st-text); cursor:pointer; border-radius:10px; transition:background-color .15s }
.st-plug:hover { background:rgba(29,29,31,.045) }
.st-plug:focus-visible { outline:2px solid var(--st-accent-text); outline-offset:-2px }
.st-plugdetail { margin:2px 10px 8px 20px; padding:10px 12px; border-radius:12px; background:var(--st-glass-fill-soft); border:1px solid var(--st-glass-edge); font-size:12.5px; color:var(--st-text) }
.st-plugdetail p { margin:0 0 8px; line-height:1.6; color:var(--st-text) }
.st-plugdetail dl { margin:0 0 8px; display:flex; flex-direction:column; gap:4px }
.st-plugdetail dl div { display:flex; gap:8px }
.st-plugdetail dt { flex:none; width:34px; color:var(--st-sub) }
.st-plugdetail dd { margin:0; min-width:0; word-break:break-all; color:var(--st-sub) }
.st-plugmanage { all:unset; cursor:pointer; color:var(--st-accent-text); font-size:12.5px; font-weight:600 }
.st-plugmanage:hover { text-decoration:underline }
.st-plug i { width:30px; height:30px; border-radius:9px; display:grid; place-items:center; font-style:normal; font-size:13px; color:var(--st-accent-text); border:1px solid rgba(255,255,255,.9); box-shadow:0 1px 2px rgba(56,84,130,.08), inset 0 1px 0 rgba(255,255,255,.9) }
.st-plug i svg { width:17px; height:17px }
.st-plug span { flex:1; min-width:0; overflow:hidden; text-overflow:ellipsis; white-space:nowrap }
.st-plug em { font-style:normal; font-size:12px; color:var(--st-sub) }
.st-dot { width:7px; height:7px; border-radius:50%; background:var(--st-green); flex:none }
.st-grow { flex:1; min-height:12px }
.st-foot { display:flex; align-items:center; gap:12px; background:var(--st-glass-fill-soft); border:1px solid var(--st-glass-edge); border-radius:20px; padding:14px; font-size:14px; font-weight:600; color:var(--st-text); box-shadow:var(--st-shadow-sm), var(--st-glass-hi) }
.st-foot small { display:block; font-weight:400; color:var(--st-sub); font-size:12px; margin-top:2px }

/* 顶栏 + 页签 */
.st-top { position:relative; z-index:30; container-type:inline-size; display:flex; align-items:center; gap:10px; padding:12px 24px; background:linear-gradient(180deg, rgba(255,255,255,.86), rgba(250,252,255,.72)); -webkit-backdrop-filter:blur(22px) saturate(1.4); backdrop-filter:blur(22px) saturate(1.4) }
.st-iconbtn { all:unset; width:36px; height:36px; display:grid; place-items:center; border-radius:50%; cursor:pointer; color:var(--st-text); transition:background-color .16s }
.st-iconbtn:hover { background:rgba(29,29,31,.05) }
.st-proj { width:32px; height:32px; border-radius:9px; background:var(--st-glass-blue); display:grid; place-items:center; color:var(--st-accent-ink); flex:none;
  border:1px solid rgba(255,255,255,.6); box-shadow:var(--st-shadow-sm), inset 0 1px 0 rgba(255,255,255,.85) }
.st-title { font-size:21px; font-weight:600; letter-spacing:-0.37px; white-space:nowrap; overflow:hidden; text-overflow:ellipsis; min-width:96px; flex:0 1 auto }
.st-projswitch { display:flex; align-items:center; gap:6px; min-width:0; flex:0 1 auto; border:0; background:transparent; padding:4px 8px; margin:-4px -2px; border-radius:10px; color:inherit; cursor:pointer; font:inherit }
.st-projswitch:hover, .st-projswitch[aria-expanded="true"] { background:rgba(120,140,170,.10) }
.st-projswitch .st-chev { display:grid; place-items:center; color:#8a909a; flex:none }
.st-projswitch[aria-expanded="true"] .st-chev { transform:rotate(180deg) }
.st-proj-pop { width:380px; right:auto }
.st-proj-pop-foot { display:block; width:100%; border:0; border-top:1px solid rgba(0,0,0,.06); background:transparent; margin-top:4px; padding:11px 12px; border-radius:0 0 12px 12px; text-align:left; font:inherit; font-size:13px; color:#4a6fa5; cursor:pointer }
.st-proj-pop-foot:hover { background:rgba(120,140,170,.08) }
@container (max-width: 620px) { .st-top .st-lbl { display:none } .st-top .st-btn { padding:0 10px } .st-avatar .st-lbl { display:none } }
/* 顶栏加入积分胶囊后，给账户区和「充值」留出空间：窄容器先收起次要工具。 */
@container (max-width: 900px) { .st-top { gap:8px } .st-top .st-btn.st-opt { display:none } }
@container (max-width: 780px) { .st-top .st-avatar { display:none } }
.st-chip { font-size:13px; padding:3px 10px; border-radius:99999px; background:var(--st-accent-soft); color:var(--st-accent-text); font-weight:600; white-space:nowrap; box-shadow:inset 0 1px 0 rgba(255,255,255,.8) }
.st-chip.done { background:var(--st-green-soft); color:var(--st-green) }
/* 次按钮：白玻璃；主按钮：淡蓝玻璃 + 深字 */
.st-btn { display:inline-flex; align-items:center; gap:6px; height:38px; padding:0 16px; border-radius:99999px; border:1px solid var(--st-glass-edge); background:var(--st-glass-fill); color:var(--st-text); font-size:14.5px; white-space:nowrap;
  box-shadow:var(--st-shadow-sm), var(--st-glass-hi), var(--st-glass-lo); -webkit-backdrop-filter:blur(12px) saturate(1.25); backdrop-filter:blur(12px) saturate(1.25);
  transition:border-color .16s,color .16s,background-color .16s,box-shadow .16s }
.st-btn:hover:not(:disabled) { border-color:rgba(143,180,232,.55); color:var(--st-accent-text); background:linear-gradient(180deg, rgba(255,255,255,.98), rgba(244,248,254,.82)); box-shadow:var(--st-shadow), var(--st-glass-hi) }
.st-btn.primary { background:var(--st-glass-blue); border-color:rgba(255,255,255,.62); color:var(--st-accent-ink); font-weight:600;
  box-shadow:var(--st-shadow-blue), var(--st-glass-hi), inset 0 -1px 0 rgba(106,155,224,.22) }
.st-btn.primary:hover:not(:disabled) { background:var(--st-glass-blue-hover); border-color:rgba(255,255,255,.68); color:var(--st-accent-ink); box-shadow:var(--st-shadow-blue), var(--st-glass-hi) }
.st-btn.primary:active:not(:disabled) { background:var(--st-glass-blue-active); color:var(--st-accent-ink); box-shadow:var(--st-shadow-blue), inset 0 1px 2px rgba(60,95,150,.18) }
.st-avatar { display:flex; align-items:center; gap:8px; font-size:14.5px; white-space:nowrap }
.st-avatar i { width:32px; height:32px; border-radius:50%; background:var(--st-accent-soft); display:grid; place-items:center; font-style:normal; color:var(--st-accent-text); font-weight:700;
  border:1px solid rgba(255,255,255,.7); box-shadow:var(--st-shadow-sm), inset 0 1px 0 rgba(255,255,255,.85) }
/* 会话面板（环境 / 工作目录）：本布局的 end reserve 上限不足面板要求的最小
   348px，宿主的 dock probe 永远是 0 宽，面板永远不会出现。这里把 probe 当作
   1px 有空间（宿主 ResizeObserver 据此判定可 dock），桌面端才强制。 */
@media (min-width: 900px) {
  [data-session-panel-probe] { width:1px !important; height:1px !important }
}
/* 顶栏「会话面板」开关：隐藏时同时收回宿主为面板预留的右侧留白。 */
html.st-session-panel-hidden [data-session-panel] { display:none !important }
html.st-session-panel-hidden [data-conversation-content]:has([data-session-panel-probe][data-session-panel-reserve]) { --dsh-chat-end-reserve:0px }
/* 页签：白色栏 + 玻璃分段轨道 + 淡蓝玻璃滑块 */
.st-tabbar { container-type:inline-size; display:flex; align-items:center; gap:12px; padding:4px 24px 14px; background:linear-gradient(180deg, rgba(255,255,255,.80), rgba(250,252,255,.64)); box-shadow:0 10px 24px -22px rgba(70,110,170,.35); -webkit-backdrop-filter:blur(22px) saturate(1.4); backdrop-filter:blur(22px) saturate(1.4) }
.st-tabbar--dense { padding-left:14px; padding-right:14px; gap:8px }
.st-tabbar--dense .st-tabs { gap:1px }
.st-tabbar--dense .st-tab { padding:0 13px }
.st-tabbar--dense .st-recent-btn { padding:0 10px; gap:6px }
.st-tabbar--dense .st-chev { width:13px }
.st-tabs { display:inline-flex; flex:none; align-items:center; gap:2px; padding:4px; border-radius:99999px; background:var(--st-glass-track);
  border:1px solid rgba(255,255,255,.66); box-shadow:inset 0 1px 2px rgba(45,65,100,.10), 0 1px 0 rgba(255,255,255,.85) }
.st-tab-short { display:none }
.st-tab { all:unset; cursor:pointer; display:inline-flex; align-items:center; white-space:nowrap; height:34px; padding:0 18px; border-radius:99999px; font-size:14.5px; color:var(--st-sub);
  transition:background .16s,color .16s,box-shadow .16s }
.st-tab:hover { color:var(--st-text); background:rgba(255,255,255,.55) }
.st-tab[aria-selected="true"] { color:var(--st-accent-ink); font-weight:600; background:var(--st-glass-blue);
  box-shadow:0 1px 2px rgba(70,105,160,.16), 0 4px 10px -6px rgba(70,105,160,.32), inset 0 1px 0 rgba(255,255,255,.88) }

/* 窄对话栏：短页签 + 图标化新建对话；更窄时最近对话只留图标与数量 */
@container (max-width: 620px) {
  .st-tab-full { display:none }
  .st-tab-short { display:inline }
}
@container (max-width: 430px) {
  .st-newchat-btn { width:36px; padding:0 }
  .st-newchat-btn > span { display:none }
  .st-recent-label { display:none }
  .st-recent-btn { padding:0 9px; gap:5px }
}

/* 右侧生成工作区 */
.st-work { container-type:inline-size; height:100%; width:100%; overflow-y:auto; background:radial-gradient(110% 60% at 100% 0%, rgba(168,197,238,.14), transparent 60%), var(--st-bg); padding:20px; display:flex; flex-direction:column; gap:16px }
.st-card { background:var(--st-glass-fill-soft); border:1px solid var(--st-glass-edge); border-radius:var(--st-radius); padding:20px; box-shadow:var(--st-shadow), var(--st-glass-hi); -webkit-backdrop-filter:blur(20px) saturate(1.35); backdrop-filter:blur(20px) saturate(1.35) }
.st-steps { display:flex; flex-wrap:wrap; align-items:center; gap:4px; background:var(--st-glass-fill-soft); border:1px solid var(--st-glass-edge); border-radius:99999px; padding:6px 8px; flex:none; box-shadow:var(--st-shadow-sm), var(--st-glass-hi) }
.st-step { display:flex; align-items:center; gap:7px; padding:6px 12px; border-radius:99999px; font-size:13.5px; color:var(--st-sub); white-space:nowrap; transition:background .16s,color .16s,box-shadow .16s }
.st-step b { width:22px; height:22px; border-radius:50%; display:grid; place-items:center; font-size:12px; background:rgba(29,29,31,.06); color:var(--st-sub) }
.st-step.done b { background:var(--st-green); color:#fff }
.st-step.done { color:var(--st-text) }
.st-step.active { background:var(--st-glass-blue); color:var(--st-accent-ink); font-weight:600;
  box-shadow:0 1px 2px rgba(70,105,160,.16), 0 4px 10px -6px rgba(70,105,160,.32), inset 0 1px 0 rgba(255,255,255,.88) }
.st-step.active b { background:rgba(255,255,255,.55); color:var(--st-accent-text) }
.st-sep { flex:1 1 8px; min-width:6px; max-width:28px; height:1px; border-top:1px dashed var(--st-hair) }
.st-head { display:flex; align-items:flex-start; gap:14px }
.st-head .ic { width:48px; height:48px; border-radius:14px; background:var(--st-accent-soft); color:var(--st-accent-text); display:grid; place-items:center; flex:none;
  border:1px solid rgba(255,255,255,.7); box-shadow:var(--st-shadow-sm), inset 0 1px 0 rgba(255,255,255,.85) }
.st-head h3 { margin:0; font-size:20px; font-weight:600 }
.st-head p { margin:6px 0 0; font-size:14px; color:var(--st-sub); line-height:1.5 }
.st-cols { display:grid; grid-template-columns:minmax(220px,1fr) minmax(320px,1.6fr); gap:16px; align-items:start }
@container (max-width: 820px) { .st-cols { grid-template-columns:1fr } .st-cols .st-hero { aspect-ratio:16/5 } .st-kv { grid-template-columns:auto 1fr auto 1fr } }
.st-subtabs { display:flex; gap:4px; border-bottom:1px solid var(--st-line); margin:-4px 0 14px }
.st-subtab { all:unset; cursor:pointer; padding:9px 12px; font-size:14px; color:var(--st-sub); border-bottom:2px solid transparent }
.st-subtab[aria-selected="true"] { color:var(--st-text); font-weight:600; border-bottom-color:var(--st-accent-strong) }
.st-hero { width:100%; aspect-ratio:16/7; border-radius:12px; background:#eef1f6; overflow:hidden; display:grid; place-items:center; color:var(--st-sub); font-size:13px }
.st-hero img { width:100%; height:100%; object-fit:cover }
.st-kv { display:grid; grid-template-columns:auto 1fr; gap:12px 14px; margin-top:14px; font-size:15px; align-items:center }
.st-kv span:nth-child(odd) { color:var(--st-sub); display:flex; align-items:center; gap:6px; white-space:nowrap }
.st-swatch { display:inline-flex; gap:6px } .st-swatch i { width:18px; height:18px; border-radius:5px; display:block; border:1px solid rgba(0,0,0,.06) }
.st-link { all:unset; cursor:pointer; color:var(--st-accent-text); font-size:15px; display:block; text-align:center; margin-top:16px }
.st-link:hover { color:var(--st-accent-deep) }
.st-grid { display:grid; grid-template-columns:repeat(auto-fill,minmax(122px,1fr)); gap:12px }
.st-tile { border:1px solid var(--st-glass-edge); border-radius:18px; overflow:hidden; background:var(--st-glass-fill-soft); box-shadow:var(--st-shadow-sm), var(--st-glass-hi) }
.st-tile .img { aspect-ratio:1/1; background:#eef1f6; display:grid; place-items:center; color:var(--st-sub); font-size:13px; position:relative }
.st-tile .img img { width:100%; height:100%; object-fit:contain }
.st-tile .meta { padding:9px 10px; font-size:14px; display:flex; flex-direction:column; gap:2px }
.st-tile .meta b { display:flex; align-items:center; gap:5px; font-weight:600; white-space:nowrap; overflow:hidden; text-overflow:ellipsis }
.st-tile .meta small { color:var(--st-sub); font-size:12.5px }
.st-tile .meta small.run { color:var(--st-accent-text) }
.st-ok { width:16px; height:16px; border-radius:50%; background:var(--st-green); color:#fff; display:inline-grid; place-items:center; font-size:10px; flex:none }
.st-spin { width:14px; height:14px; border-radius:50%; border:2px solid #d8e5f7; border-top-color:var(--st-accent-strong); animation:st-rot .9s linear infinite; flex:none }
@keyframes st-rot { to { transform:rotate(360deg) } }
@media (prefers-reduced-motion: reduce) { .st-spin { animation:none } }
.st-prog { display:flex; align-items:center; gap:12px; background:var(--st-glass-fill-soft); border:1px solid var(--st-glass-edge); border-radius:22px; padding:14px 18px; box-shadow:var(--st-shadow), var(--st-glass-hi) }
.st-prog b { font-size:16px; font-weight:600 } .st-prog p { margin:2px 0 0; font-size:13.5px; color:var(--st-sub) }
.st-bar { height:6px; border-radius:99999px; background:rgba(143,180,232,.24); overflow:hidden; margin-top:8px; box-shadow:inset 0 1px 1px rgba(45,65,100,.10) }
.st-bar i { display:block; height:100%; background:linear-gradient(90deg, #a8c5ee, #8fb4e8); box-shadow:inset 0 1px 0 rgba(255,255,255,.55) }
.st-empty { text-align:center; padding:48px 24px; color:var(--st-sub); font-size:15px; display:flex; flex-direction:column; gap:12px; align-items:center }
.st-empty h4 { margin:0; color:var(--st-text); font-size:20px; font-weight:600 }
.st-err { color:#d70015; font-size:14px }

/* 开关 toggle：玻璃轨道，开=淡蓝轨道 + 白旋钮，关=灰轨道 + 白旋钮 */
.st-switch { position:relative; width:52px; height:31px; padding:0; border-radius:99999px; border:1px solid rgba(31,45,70,.08);
  background:linear-gradient(180deg, #e7e9ee, #dde0e7); box-shadow:inset 0 1px 2px rgba(45,65,100,.12), 0 1px 0 rgba(255,255,255,.8); cursor:pointer; transition:background .18s ease, box-shadow .18s ease }
.st-switch::after { content:""; position:absolute; top:2px; left:2px; width:25px; height:25px; border-radius:50%;
  background:linear-gradient(180deg, #fff, #f3f4f7); box-shadow:0 1px 3px rgba(20,30,50,.28), inset 0 1px 0 #fff; transition:transform .18s cubic-bezier(.2,.8,.2,1) }
.st-switch[aria-checked="true"] { background:linear-gradient(180deg, #dde8f9, #cfe0f6); box-shadow:inset 0 1px 2px rgba(70,105,160,.12), inset 0 0 0 1px rgba(255,255,255,.6), 0 1px 0 rgba(255,255,255,.8) }
.st-switch[aria-checked="true"]::after { transform:translateX(23px); background:linear-gradient(180deg, #bcd3f2, #8fb4e8); box-shadow:0 1px 3px rgba(50,90,150,.35), inset 0 1px 0 rgba(255,255,255,.55) }

/* 对话内业务卡片 */
.st-msgcard { background:var(--st-glass-fill-soft); border:1px solid var(--st-glass-edge); border-radius:22px; padding:18px; margin:10px 0; font-size:15px; color:var(--st-text); box-shadow:var(--st-shadow), var(--st-glass-hi); -webkit-backdrop-filter:blur(18px) saturate(1.3); backdrop-filter:blur(18px) saturate(1.3) }
.st-msgcard h5 { margin:0 0 12px; font-size:17px; font-weight:600; display:flex; align-items:center; gap:8px; letter-spacing:-0.2px }
.st-msgcard h5 .edit { margin-left:auto; font-weight:400; font-size:14px; color:var(--st-accent-text); background:none; border:0 }
.st-summary { display:grid; grid-template-columns:104px 1fr; gap:16px }
.st-summary .cover { width:104px; height:104px; border-radius:12px; background:#eef1f6; overflow:hidden }
.st-summary .cover img { width:100%; height:100%; object-fit:cover }
.st-checklist { display:flex; flex-direction:column; gap:2px }
.st-checkrow { display:flex; align-items:center; gap:10px; padding:8px 4px; border-radius:10px }
.st-checkrow .n { width:22px; height:22px; border-radius:50%; border:1px solid var(--st-glass-edge); background:var(--st-glass-fill); display:grid; place-items:center; font-size:12px; color:var(--st-sub); flex:none; box-shadow:var(--st-glass-hi) }
.st-checkrow .t { flex:1; font-size:17px } .st-checkrow .s { font-size:14px; color:var(--st-sub) }
.st-checkrow .s.ok { color:var(--st-green) } .st-checkrow .s.run { color:var(--st-accent-text) }
.st-subrow { display:flex; align-items:center; gap:8px; padding:4px 4px 4px 36px; font-size:13.5px }
.st-subrow .s { margin-left:auto; color:var(--st-sub) } .st-subrow .s.run { color:var(--st-accent-text) }

/* 会话输入区：发送按钮与整体玻璃蓝统一（主按钮 = 淡蓝玻璃 + 深色图形） */
button[aria-label="发送消息"] {
  background: linear-gradient(180deg, #C6DAF5 0%, #A8C5EE 52%, #9ABCEA 100%) !important;
  color: #1D1D1F !important;
  border: 1px solid rgba(255, 255, 255, .62) !important;
  box-shadow: 0 1px 2px rgba(70, 105, 160, .20), 0 8px 18px -8px rgba(100, 140, 200, .38), inset 0 1px 0 rgba(255, 255, 255, .92) !important;
}
button[aria-label="发送消息"]:disabled {
  opacity: .5;
  background: linear-gradient(180deg, #DCE8FA 0%, #C9DCF6 100%) !important;
  box-shadow: inset 0 1px 0 rgba(255, 255, 255, .85) !important;
}
button[aria-label="发送消息"] svg { color: #1D1D1F }
`

/**
 * dsh-image-gen 外观适配（不 fork 它的包）。
 * 该插件吃 --dsw-alias-* 宿主 token，但内部还有一层 --ig-blue / --inspiration-blue
 * 与若干写死渐变按钮。这里把强调色对齐到玻璃蓝体系，主按钮改为淡蓝玻璃胶囊 + 深色字，
 * 去掉投影与渐变；只作用于 .dsh-ig-*，卸载本插件即移除。
 */
export const IMAGEGEN_CSS = `
/* 插件内部强调色变量：文字/描边用可读的中深蓝，实心控件单独改淡蓝玻璃 */
.dsh-ig-workbench {
  --ig-blue: #4a6fa5;
  --ig-blue-line: rgba(143,180,232,.55);
  font-family: "PingFang SC", "SF Pro SC", "HarmonyOS Sans SC", "Microsoft YaHei", system-ui, sans-serif;
  background: #f2f3f6;
}
.dsh-ig-inspiration {
  --inspiration-blue: #4a6fa5;
  background: #f2f3f6;
}
/* 主操作按钮：淡蓝玻璃胶囊、深色字、顶部高光 + 蓝灰柔和投影 */
.dsh-ig-generate-button { border-radius: 99999px; background: linear-gradient(180deg, #c6daf5 0%, #a8c5ee 52%, #9abcea 100%); color: #1d1d1f; border: 1px solid rgba(255,255,255,.62); box-shadow: 0 1px 2px rgba(70,105,160,.16), 0 6px 14px -6px rgba(100,140,200,.3), inset 0 1px 0 rgba(255,255,255,.9), inset 0 -1px 0 rgba(106,155,224,.22) }
.dsh-ig-generate-button:hover:not(:disabled) { background: linear-gradient(180deg, #bcd3f2 0%, #9cbceb 52%, #8fb4e8 100%); color: #1d1d1f; box-shadow: 0 1px 2px rgba(70,105,160,.16), 0 8px 18px -8px rgba(100,140,200,.34), inset 0 1px 0 rgba(255,255,255,.9) }
.dsh-ig-modal-btn-primary { border-radius: 99999px; background: linear-gradient(180deg, #c6daf5, #a8c5ee 55%, #9abcea); border-color: rgba(255,255,255,.62); color: #1d1d1f; box-shadow: 0 1px 2px rgba(70,105,160,.16), 0 6px 14px -6px rgba(100,140,200,.3), inset 0 1px 0 rgba(255,255,255,.9) }
.dsh-ig-modal-btn-primary:hover:not(:disabled) { background: linear-gradient(180deg, #bcd3f2, #9cbceb 55%, #8fb4e8) }
.dsh-ig-fav-dialog-actions button.is-primary { border-color: rgba(255,255,255,.62); background: linear-gradient(180deg, #c6daf5, #a8c5ee 55%, #9abcea); color: #1d1d1f }
.dsh-ig-save { border-radius: 99999px; background: linear-gradient(180deg, #c6daf5, #a8c5ee 55%, #9abcea); color: #1d1d1f; border-color: rgba(255,255,255,.62); box-shadow: 0 1px 2px rgba(70,105,160,.16), 0 6px 14px -6px rgba(100,140,200,.3), inset 0 1px 0 rgba(255,255,255,.9) }
/* 灵感库主按钮 / 选中 chip */
.dsh-ig-inspiration-actions .dsh-ig-inspiration-use,
.dsh-ig-inspiration-source-chip.is-active,
.dsh-ig-baoyu-btn.is-primary { border-radius: 99999px; background: linear-gradient(180deg, #c6daf5, #a8c5ee 55%, #9abcea); border-color: rgba(255,255,255,.62); color: #1d1d1f; box-shadow: 0 1px 2px rgba(70,105,160,.16), 0 6px 14px -6px rgba(100,140,200,.3), inset 0 1px 0 rgba(255,255,255,.9) }
.dsh-ig-inspiration-actions .dsh-ig-inspiration-use:hover,
.dsh-ig-baoyu-btn.is-primary:hover { background: linear-gradient(180deg, #bcd3f2, #9cbceb 55%, #8fb4e8) }
.dsh-ig-inspiration-actions .dsh-ig-inspiration-use.is-secondary { border-color: rgba(143,180,232,.6); color: #4a6fa5 }
.dsh-ig-inspiration-source-chip:hover, .dsh-ig-baoyu-btn:hover { border-color: rgba(143,180,232,.55); color: #4a6fa5 }
.dsh-ig-inspiration-card:hover, .dsh-ig-inspiration-card.is-selected { border-color: rgba(143,180,232,.62); box-shadow: 0 1px 2px rgba(70,105,160,.10), 0 8px 20px -14px rgba(70,110,170,.22) }
/* GIF 编辑态 */
.dsh-ig-gif-edit-send, .dsh-ig-gif-pin, .dsh-ig-gif-edit-toggle.is-active { background: #8fb4e8; border-color: #8fb4e8; color: #1d1d1f }
.dsh-ig-gif-wrap.is-editing { box-shadow: 0 0 0 3px rgba(143,180,232,.75) }
.dsh-ig-gif-sheet-cell.is-current { outline-color: #8fb4e8 }
/* 选中态浅底：玻璃蓝浅底 */
.dsh-ig-studio-tab-btn.is-active { background: rgba(143,180,232,.14) }
.dsh-ig-rail-tab.is-active { background: rgba(143,180,232,.16); color: #4a6fa5 }
.dsh-ig-rail-tab.is-active svg { color: #4a6fa5 }
.dsh-ig-placeholder-badge { background: rgba(168,197,238,.24); color: #3c5f8e }
.dsh-ig-count-pill.is-active { background: rgba(143,180,232,.16) }
.dsh-ig-model-checks>button.is-selected { background: rgba(143,180,232,.09) }
.dsh-ig-radio-checked { background: rgba(143,180,232,.12) }
.dsh-ig-regenerate-modal-icon { background: rgba(143,180,232,.20); color: #4a6fa5 }
/* 输入框 / 下拉：焦点只用玻璃蓝描边 */
.dsh-ig-studio-select:focus, .dsh-ig-studio-search-input:focus { box-shadow: 0 0 0 2px rgba(143,180,232,.24) }
.dsh-ig-regenerate-modal-textarea:focus, .dsh-ig-regenerate-dialog textarea:focus,
.dsh-ig-regenerate-modal textarea:focus { border-color: #8fb4e8; box-shadow: 0 0 0 3px rgba(143,180,232,.18) }
.dsh-ig-input, .dsh-ig-btn-reset, .dsh-ig-file-button, .dsh-ig-count-pill, .dsh-ig-studio-select, .dsh-ig-studio-search-input { border-radius: 12px }
/* 链接强调色 */
.dsh-ig-link, .dsh-ig-savedto-open { color: #4a6fa5 }

/* 插件里写死的软色底 → 玻璃蓝浅底 */
.dsh-ig-recent-item.is-active { box-shadow: 0 0 0 2px rgba(143,180,232,.26) }
.dsh-ig-mini-btn:hover { background: rgba(143,180,232,.09) }
.dsh-ig-canvas-toolbar button:hover { background: rgba(143,180,232,.08) }
.dsh-ig-canvas-toolbar button.is-active { background: rgba(143,180,232,.12) }
.dsh-ig-canvas-toolbar-center button.is-active { background: rgba(143,180,232,.14); box-shadow: inset 0 0 0 1px rgba(143,180,232,.32) }
.dsh-ig-canvas-hint { border-bottom-color: rgba(143,180,232,.20); background: rgba(143,180,232,.08) }
.dsh-ig-canvas-hint>button:hover { background: rgba(143,180,232,.14) }
.dsh-ig-status-badge:hover { background: rgba(143,180,232,.07) }
.dsh-ig-generation-orbit { background: rgba(143,180,232,.14); box-shadow: 0 0 0 10px rgba(143,180,232,.05) }
.dsh-ig-mode-switch button.is-active { background: rgba(143,180,232,.12); box-shadow: inset 0 0 0 1px rgba(143,180,232,.16) }
.dsh-ig-field textarea:focus { box-shadow: 0 0 0 3px rgba(143,180,232,.14) }
.dsh-ig-compare-box { border-color: rgba(143,180,232,.28); background: #f5f8fd }
.dsh-ig-compare-heading>span { background: rgba(143,180,232,.16) }
.dsh-ig-upload:hover, .dsh-ig-upload.is-dragging { background: rgba(143,180,232,.09) }
.dsh-ig-reference-add:hover { background: rgba(143,180,232,.08) }
.dsh-ig-workspace-filter-label:hover { background: rgba(143,180,232,.07) }
.dsh-ig-canvas-item:hover img { box-shadow: none }
.dsh-ig-canvas-item.is-active img { box-shadow: none; outline: 2px solid rgba(143,180,232,.6) }
.dsh-ig-canvas-item.is-checked img { box-shadow: none; outline: 3px solid #8fb4e8 }
.dsh-ig-save-gallery-btn { border-color: rgba(143,180,232,.4)!important; background: rgba(143,180,232,.10)!important }
.dsh-ig-save-gallery-btn:hover { background: rgba(143,180,232,.18)!important }
.dsh-ig-pill-option-active { background: rgba(143,180,232,.14) }
.dsh-ig-tag-model { background: rgba(143,180,232,.16); color: #3c5f8e }
.dsh-ig-workspace-checkbox { accent-color: #6a9be0 }
.dsh-ig-pill-dot-neutral { background: #86868b }
.dsh-ig-speed-bar .dsh-ig-speed-fill, .dsh-ig-speed-fill,
.dsh-ig-gif-strip-head, .dsh-ig-gif-strip-mark, .dsh-ig-gif-edit-busy-fill { background: #8fb4e8 }
.dsh-ig-provider-head:focus-visible { outline-color: #8fb4e8 }

/* 灵感库页面 */
.dsh-ig-inspiration-refresh:hover:not(:disabled) { background: rgba(143,180,232,.07) }
.dsh-ig-inspiration-toolbar input:focus, .dsh-ig-inspiration-toolbar select:focus { box-shadow: 0 0 0 3px rgba(143,180,232,.14) }
.dsh-ig-inspiration-fav-filter:hover, .dsh-ig-inspiration-catnav-chip:hover:not(:disabled),
.dsh-ig-inspiration-actions button:hover, .dsh-ig-inspiration-source-link:hover,
.dsh-ig-inspiration-source-chip:hover, .dsh-ig-baoyu-chip:hover, .dsh-ig-baoyu-btn:hover { border-color: rgba(143,180,232,.55) }
.dsh-ig-inspiration-retry-btn { background: rgba(143,180,232,.12) }
.dsh-ig-inspiration-retry-btn:hover { background: rgba(143,180,232,.20) }
.dsh-ig-baoyu-chip.is-active { border-color: #8fb4e8; background: rgba(143,180,232,.13) }
.dsh-ig-baoyu-title-input:focus { border-color: rgba(143,180,232,.6) }
.dsh-ig-lightbox-generating-indicator { background: rgba(143,180,232,.24); border-color: rgba(143,180,232,.55) }
.dsh-ig-lightbox-nav:hover { background: #8fb4e8 }
.dsh-ig-batch-btn-download:hover:not(:disabled) { background: rgba(143,180,232,.24)!important; border-color: rgba(143,180,232,.55)!important; color: #1d1d1f!important }

/* 输入区「图像工作台」快捷按钮：内联饱和蓝 → 玻璃蓝 */
.dsh-image-quick-button {
  background: rgba(255,255,255,.72) !important;
  color: #4a6fa5 !important;
  box-shadow: inset 0 0 0 1px rgba(143,180,232,.45), 0 1px 0 rgba(255,255,255,.85) !important;
}
.dsh-image-quick-button:hover { background: rgba(143,180,232,.16) !important }
.dsh-image-quick-button[aria-pressed="true"] {
  background: linear-gradient(180deg, #C6DAF5 0%, #A8C5EE 52%, #9ABCEA 100%) !important;
  color: #1d1d1f !important;
  box-shadow: 0 0 0 1px rgba(255,255,255,.7), 0 4px 10px -6px rgba(100,140,200,.38), inset 0 1px 0 rgba(255,255,255,.9) !important;
}

/* 图像工作台内的 tldraw 工具条：选中态原本是饱和蓝，统一为淡蓝玻璃 + 深色图标 */
.tlui-button__tool[aria-pressed="true"] { color: #1d1d1f !important }
.tlui-button__tool[aria-pressed="true"]::after {
  background: linear-gradient(180deg, #C6DAF5 0%, #A8C5EE 52%, #9ABCEA 100%) !important;
  box-shadow: 0 1px 2px rgba(70,105,160,.20), 0 6px 14px -8px rgba(100,140,200,.38), inset 0 1px 0 rgba(255,255,255,.9) !important;
}
.tlui-button__tool:hover { background: rgba(255,255,255,.55) !important }
`

/**
 * 右栏工作区的实际渲染者是 study-execution-canvas（同一 sidebar.right.pane.tab key 高优先级覆盖）。
 * 为了保持「研学壳」全站视觉一致，本插件注入一份作用域在 .xc-root 的外观覆盖：
 * 中性浅灰底 / 白玻璃卡片 / 玻璃蓝交互色 / 胶囊按钮 / 淡蓝玻璃高光。不改对方源码。
 */
export const EXECUTION_CANVAS_CSS = `
/* 双类名提高特异性：画布插件自己的样式表在本表之后注入，单类名会被其覆盖。 */
.xc-root.xc-root {
  --xc-bg:#f2f3f6; --xc-surface:#ffffff; --xc-line:rgba(31,45,70,.08); --xc-line-2:rgba(31,45,70,.14);
  --xc-ink:#1d1d1f; --xc-ink-2:#6e6e73; --xc-ink-3:#86868b;
  --xc-brand:#8fb4e8; --xc-brand-2:#6a9be0; --xc-brand-soft:#eaf1fb;
  --xc-ok:#1d8a4e; --xc-ok-soft:#e9f8ef; --xc-warn:#a86300; --xc-warn-soft:#eaf1fb; --xc-bad:#d70015; --xc-bad-soft:#fdecec;
  --xc-idle:#c7c7cc; --xc-radius:22px; --xc-shadow:0 1px 2px rgba(56,84,130,.10), 0 14px 34px -24px rgba(70,110,170,.34);
  background:radial-gradient(110% 60% at 100% 0%, rgba(168,197,238,.14), transparent 60%), #f2f4f8; color:#1d1d1f; font-size:14px; line-height:1.5; padding:16px 18px 24px; gap:14px;
  font-family:"PingFang SC","SF Pro SC","HarmonyOS Sans SC","Microsoft YaHei",system-ui,sans-serif;
}
.xc-root [class] { letter-spacing:0 }
.xc-root .xc-card, .xc-root .xc-glass { border-radius:22px; background:linear-gradient(180deg, rgba(255,255,255,.84), rgba(255,255,255,.60)); border-color:rgba(255,255,255,.85); box-shadow:0 1px 2px rgba(56,84,130,.10), 0 14px 34px -24px rgba(70,110,170,.34), inset 0 1px 0 rgba(255,255,255,.95); backdrop-filter:blur(20px) saturate(1.35); -webkit-backdrop-filter:blur(20px) saturate(1.35) }
.xc-root .xc-h { font-size:15px; font-weight:600; letter-spacing:-0.2px }
.xc-root .xc-btn { height:34px; padding:0 14px; border-radius:99999px; border-color:rgba(255,255,255,.85); background:linear-gradient(180deg, rgba(255,255,255,.92), rgba(255,255,255,.70)); font-size:14px; color:#1d1d1f; box-shadow:0 1px 2px rgba(45,65,100,.06), inset 0 1px 0 rgba(255,255,255,.92) }
.xc-root .xc-btn:not(:disabled):hover { background:linear-gradient(180deg, #fff, #f4f8fe); border-color:rgba(143,180,232,.55); color:#4a6fa5; box-shadow:0 1px 2px rgba(45,65,100,.08), 0 6px 16px -10px rgba(45,65,100,.20), inset 0 1px 0 rgba(255,255,255,.92) }
.xc-root .xc-btn.primary { background:linear-gradient(180deg, #c6daf5 0%, #a8c5ee 52%, #9abcea 100%); border-color:rgba(255,255,255,.62); color:#1d1d1f; box-shadow:0 1px 2px rgba(70,105,160,.16), 0 6px 14px -6px rgba(100,140,200,.30), inset 0 1px 0 rgba(255,255,255,.9) }
.xc-root .xc-btn.primary:not(:disabled):hover { background:linear-gradient(180deg, #bcd3f2 0%, #9cbceb 52%, #8fb4e8 100%); color:#1d1d1f }
.xc-root .xc-toolbar-title b { font-size:17px; font-weight:600; letter-spacing:-0.37px }
.xc-root .xc-toolbar-title span { font-size:13px }
.xc-root .xc-menu { box-shadow:0 1px 2px rgba(45,65,100,.06), 0 16px 36px -20px rgba(45,65,100,.32); border:1px solid rgba(255,255,255,.85); background:#fff }
.xc-root .xc-menu button:hover, .xc-root .xc-menu a:hover { background:#f2f3f6 }
.xc-root .xc-step[data-s="running"], .xc-root .xc-step[data-s="retrying"] { background:linear-gradient(180deg, #c6daf5 0%, #a8c5ee 52%, #9abcea 100%); color:#1d1d1f; box-shadow:0 1px 2px rgba(70,105,160,.16), 0 4px 10px -6px rgba(70,105,160,.32), inset 0 1px 0 rgba(255,255,255,.88) }
.xc-root .xc-step[data-s="waiting_human"] { background:#eaf1fb; color:#3c5f8e }
.xc-root.xc-root .xc-step[data-s="waiting_human"] i { background:rgba(143,180,232,.38); color:#3c5f8e }
.xc-root.xc-root .xc-step[data-s="blocked"] i { background:#e7eaf0; color:#86868b }
.xc-root .xc-step[data-s="cancelled"] { background:#ececef }
.xc-root .xc-step[data-s="running"] i, .xc-root .xc-step[data-s="retrying"] i { background:rgba(255,255,255,.55); color:#4a6fa5 }
.xc-root .xc-tab { font-size:14px }
.xc-root .xc-tab[aria-selected="true"] { font-weight:600 }
.xc-root .xc-node { border-radius:16px; box-shadow:0 1px 2px rgba(56,84,130,.08), 0 8px 20px -16px rgba(70,110,170,.24), inset 0 1px 0 rgba(255,255,255,.9); background:linear-gradient(180deg, rgba(255,255,255,.92), rgba(255,255,255,.76)) }
.xc-root .xc-node[data-s="pending"] { background:#fafbfd }
.xc-root .xc-node[data-s="waiting"] { background:#fff }
.xc-root .xc-node[data-s="failed"] { background:#fff }
.xc-root .xc-node[data-selected="true"] { box-shadow:0 0 0 2px rgba(143,180,232,.4), 0 8px 20px -12px rgba(70,110,170,.26); outline:none }
.xc-root .xc-node.agent { background:#fff; border-color:rgba(143,180,232,.45) }
.xc-root .xc-node[data-s="running"], .xc-root .xc-node[data-s="retrying"] { animation:none; border-color:#a8c5ee }
.xc-root .xc-tile { background:linear-gradient(180deg, #f2f7fe, #dfeaf9) !important; background-image:linear-gradient(180deg, #f2f7fe, #dfeaf9) !important; color:#4a6fa5 !important; border-radius:11px; border:1px solid rgba(255,255,255,.9); box-shadow:0 1px 2px rgba(56,84,130,.10), inset 0 1px 0 rgba(255,255,255,.95) }
.xc-root .xc-tile::after { display:none }
.xc-root .xc-tile svg { filter:none }
.xc-root .xc-tool { background:linear-gradient(180deg, rgba(255,255,255,.90), rgba(255,255,255,.70)); border-color:rgba(255,255,255,.85); box-shadow:0 1px 2px rgba(56,84,130,.08), 0 10px 26px -20px rgba(70,110,170,.28), inset 0 1px 0 rgba(255,255,255,.95); border-radius:20px; transition:border-color .18s, box-shadow .18s }
.xc-root .xc-tool[data-s="idle"] { background:#fafbfd; box-shadow:none }
.xc-root .xc-tool:hover { transform:none; box-shadow:0 1px 2px rgba(45,65,100,.06), 0 10px 24px -16px rgba(45,65,100,.26), inset 0 1px 0 rgba(255,255,255,.9); border-color:rgba(143,180,232,.55) }
.xc-root .xc-tool[data-selected="true"] { box-shadow:0 0 0 2px rgba(143,180,232,.4); outline:none }
.xc-root .xc-tool b { font-size:14px; font-weight:600 }
/* 执行画布里的装饰性人物/图标底板：原实现按 hue 注入橙黄径向渐变，统一为玻璃蓝 */
.xc-root .xc-fig-back { background:radial-gradient(120% 120% at 30% 20%, rgba(168,197,238,.32), rgba(143,180,232,.10) 70%) !important }
.xc-root .xc-fig-floor { display:none }
.xc-root .xc-fig-back { background:#f2f3f6; box-shadow:none }
.xc-root .xc-fig-glyph { filter:none }
.xc-root .xc-tl-item[data-current="true"] { background:#eaf1fb }
.xc-root .xc-tl-item:hover { background:#f2f3f6 }
.xc-root .xc-drawer { box-shadow:none; border-left:1px solid rgba(31,45,70,.08) }
.xc-root .xc-stage { background:#f2f3f6 }
.xc-root .xc-frame { box-shadow:none }
.xc-root .xc-preview { background:#f2f3f6 }
.xc-root .xc-pill[data-s="running"], .xc-root .xc-pill[data-s="retrying"] { background:#eaf1fb; color:#3c5f8e }
.xc-root .xc-subtabs .xc-chip[aria-pressed="true"] { background:linear-gradient(180deg, #c6daf5, #a8c5ee 55%, #9abcea); border-color:rgba(255,255,255,.62); color:#1d1d1f; box-shadow:inset 0 1px 0 rgba(255,255,255,.88) }
.xc-root .xc-input { border-radius:99999px; background:rgba(255,255,255,.72); box-shadow:inset 0 1px 2px rgba(45,65,100,.09), inset 0 0 0 1px rgba(31,45,70,.045) }
.xc-root .xc-edge-flow { stroke:#8fb4e8 !important }
.xc-root .xc-edge-label { background:rgba(143,180,232,.16); color:#3c5f8e; border-color:rgba(143,180,232,.35) }
.xc-root .xc-badge { background:rgba(143,180,232,.18); color:#3c5f8e }
.xc-root[data-maximized] { background:#f2f3f6 }
.xc-root .insp-hero { background:#eaf1fb; border-color:rgba(255,255,255,.8); box-shadow:0 1px 2px rgba(45,65,100,.05), inset 0 1px 0 rgba(255,255,255,.9) }
.xc-root .insp-hero h3 { color:#1d1d1f; font-weight:600; letter-spacing:-0.37px }
.xc-root .insp-hero p { color:#6e6e73 }
.xc-root .insp-hero-art { filter:none }
.xc-root .insp-source { background:#fff; border-color:rgba(255,255,255,.85); box-shadow:0 1px 2px rgba(45,65,100,.05), inset 0 1px 0 rgba(255,255,255,.9) }
.xc-root .insp-source:hover { transform:none; border-color:rgba(143,180,232,.55) }
.xc-root .insp-source[data-on="true"] { box-shadow:0 0 0 2px rgba(143,180,232,.3); border-color:#a8c5ee; outline:none }
.xc-root .insp-source-icon { background:#f2f3f6; box-shadow:none }
.xc-root .insp-search { border-color:rgba(255,255,255,.85); border-radius:99999px; background:rgba(255,255,255,.72); box-shadow:inset 0 1px 2px rgba(45,65,100,.09) }
.xc-root .insp-card { border-color:rgba(255,255,255,.85); box-shadow:0 1px 2px rgba(45,65,100,.05), 0 6px 16px -14px rgba(45,65,100,.18); background:#fff }
.xc-root .insp-card:hover { transform:none; box-shadow:0 1px 2px rgba(45,65,100,.06), 0 10px 24px -16px rgba(45,65,100,.26); border-color:rgba(143,180,232,.55) }
.xc-root .insp-card:hover .insp-thumb img { transform:none }
.xc-root .insp-detail { background:#fff; box-shadow:none; border-left:1px solid rgba(31,45,70,.08) }
.xc-root .insp-detail-imgwrap { box-shadow:none }
.xc-root .insp-swatch { box-shadow:none }
.xc-root .insp-use { border-radius:99999px; background:#eaf1fb; color:#3c5f8e }
.xc-root .insp-heart[data-on="true"] { color:#d70015 }
.st-brand-mark img { width: 34px; height: 34px; object-fit: contain;
  /* 官方标志原色含橙，按 P8 规约去橙改蓝灰：灰阶后做轻微蓝调 */
  filter: grayscale(1) sepia(1) hue-rotate(176deg) saturate(.62) brightness(1.02) }
.st-brand-text { display: flex; flex-direction: column; gap: 3px; min-width: 0 }
.st-brand-word { height: 22px; width: auto; object-fit: contain; mix-blend-mode: multiply; filter: grayscale(1) contrast(1.06) }
.st-brand-text small { color: var(--st-sub); font-size: 12px; letter-spacing: 0 }
.st-avatar--menu { position: relative }
.st-avatar-btn { display: flex; align-items: center; gap: 7px; background: none; border: 0; cursor: pointer; padding: 3px 6px; border-radius: 9px; font: inherit; color: inherit }
.st-avatar-btn:hover { background: rgba(30,60,120,.07) }
.st-avatar-btn i { width: 26px; height: 26px; border-radius: 8px; background: linear-gradient(160deg,#3b7dff,#6aa1ff); color: #fff; display: flex; align-items: center; justify-content: center; font-style: normal; font-size: 13px; font-weight: 600 }
.st-avatar-pop { position: absolute; right: 0; top: calc(100% + 8px); min-width: 208px; background: #fff; border: 1px solid rgba(20,40,80,.09); border-radius: 14px; box-shadow: 0 10px 34px rgba(20,40,80,.16); padding: 6px; z-index: 320; display: flex; flex-direction: column }
.st-avatar-head { display: flex; align-items: center; gap: 9px; padding: 9px 10px 10px }
.st-avatar-head i { width: 32px; height: 32px; border-radius: 9px; background: linear-gradient(160deg,#3b7dff,#6aa1ff); color: #fff; display: flex; align-items: center; justify-content: center; font-style: normal; font-weight: 600 }
.st-avatar-head b { display: block; font-size: 13.5px }
.st-avatar-head small { display: block; font-size: 11.5px; color: #8a97ad }
.st-avatar-pop button[role="menuitem"] { display: flex; justify-content: space-between; align-items: center; width: 100%; text-align: left; padding: 9px 10px; border: 0; background: none; border-radius: 9px; font-size: 13.5px; color: #22304a; cursor: pointer }
.st-avatar-pop button[role="menuitem"]:hover { background: #f2f6fc }
.st-avatar-pop button[role="menuitem"] em { font-style: normal; font-size: 12px; color: #7b61ff; font-weight: 600 }
.st-avatar-pop button[role="menuitem"].danger { color: #c0362c }
.st-avatar-sep { height: 1px; background: rgba(20,40,80,.08); margin: 4px 8px }
`

/** 框架概念泄漏遮挡：「工作区/环境」选择器对运营人员是纯黑话（dsh 框架的执行目录概念）。
 *  注意：宿主 uiWorkspace 服务本身必须保留——外壳的打开/新建会话都依赖它，
 *  这里只用 CSS 藏掉触发入口，服务与数据层不受影响。
 *  选择器用 aria-label 语义钩子（比哈希类名抗框架升级），中英文 locale 都列出；
 *  第二组规则用 :has() 把按钮所在的整行容器一并收掉，避免留下空白条。 */
export const FRAMEWORK_LEAK_CSS = `
button[aria-label="选择工作区"],
button[aria-label="Select workspace"],
button[aria-label="Choose workspace"] { display:none !important }
div:has(> button[aria-label="选择工作区"]),
div:has(> button[aria-label="Select workspace"]),
div:has(> button[aria-label="Choose workspace"]) { display:none !important }
`
