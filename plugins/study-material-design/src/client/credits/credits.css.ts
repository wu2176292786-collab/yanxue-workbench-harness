/** 积分 UI 样式。紫色系与全站玻璃蓝区隔；所有规则收敛在 stcr- 前缀下。 */
export const CREDITS_CSS = `
[data-st-credits] {
  --stcr-accent:#7b61ff;
  --stcr-accent-deep:#6448e8;
  --stcr-accent-ink:#3d2b8f;
  --stcr-soft:#f1edff;
  --stcr-soft-2:#e9e2ff;
  --stcr-line:#e6e0f7;
  --stcr-text:#1d1d1f;
  --stcr-sub:#6e6e73;
  --stcr-muted:#8e8e93;
  font-family:"PingFang SC","SF Pro SC","HarmonyOS Sans SC","Source Han Sans SC","Microsoft YaHei",system-ui,sans-serif;
  color:var(--stcr-text);
}
[data-st-credits] * { box-sizing:border-box }

/* ── 胶囊 ─────────────────────────────────────────── */
.stcr-wrap { display:inline-flex; align-items:center; gap:6px; flex:none }
.stcr-pill {
  all:unset; display:inline-flex; align-items:center; gap:6px; height:34px; padding:0 11px 0 10px;
  border-radius:99999px; cursor:pointer; white-space:nowrap;
  background:linear-gradient(180deg, #faf8ff, #f1ecff);
  border:1px solid #e4dcfb;
  box-shadow:0 1px 2px rgba(90,72,160,.10), inset 0 1px 0 rgba(255,255,255,.9);
  color:var(--stcr-accent-ink); font-size:14.5px; font-weight:600; letter-spacing:-.1px;
  transition:background .15s, border-color .15s, box-shadow .15s;
}
.stcr-pill:hover { background:linear-gradient(180deg, #f6f2ff, #ebe4ff); border-color:#d7cbfa; box-shadow:0 2px 6px rgba(90,72,160,.14), inset 0 1px 0 rgba(255,255,255,.95) }
.stcr-pill:focus-visible { outline:2px solid rgba(123,97,255,.55); outline-offset:2px }
.stcr-pill.is-muted { color:#8f86ab; background:linear-gradient(180deg, #faf9fd, #f2f0f7); border-color:#e7e3f0 }
.stcr-pill-num { font-variant-numeric:tabular-nums; font-size:15px; font-weight:650 }
.stcr-pill-suffix { font-size:12.5px; font-weight:500; color:#6f5fc0; margin-left:-1px }
.stcr-gem { flex:none; filter:drop-shadow(0 1px 2px rgba(103,72,230,.28)) }
.stcr-info { display:inline-flex; align-items:center; justify-content:center; width:18px; height:18px; margin-left:1px; border-radius:50%; color:#9a8bcd; cursor:pointer; transition:color .15s, background .15s }
.stcr-info:hover,.stcr-info:focus-visible { color:var(--stcr-accent); background:rgba(123,97,255,.10); outline:none }
.stcr-topup {
  all:unset; display:inline-flex; align-items:center; justify-content:center; height:34px; padding:0 17px;
  border-radius:99999px; cursor:pointer; white-space:nowrap;
  color:#fff; font-size:14px; font-weight:600; letter-spacing:.2px;
  background:linear-gradient(180deg, #9077ff 0%, #7b61ff 52%, #6f52f2 100%);
  border:1px solid rgba(255,255,255,.42);
  box-shadow:0 1px 2px rgba(80,55,190,.24), 0 8px 18px -10px rgba(100,72,232,.6), inset 0 1px 0 rgba(255,255,255,.32);
  transition:filter .15s, box-shadow .15s;
}
.stcr-topup:hover { filter:brightness(1.04); box-shadow:0 2px 4px rgba(80,55,190,.26), 0 10px 22px -10px rgba(100,72,232,.65), inset 0 1px 0 rgba(255,255,255,.36) }
.stcr-topup:active { filter:brightness(.97) }
.stcr-topup:focus-visible { outline:2px solid rgba(123,97,255,.5); outline-offset:2px }

/* 输入框底栏：更小、与宿主状态栏同高 */
.stcr-wrap--dock .stcr-pill { height:24px; padding:0 9px; gap:5px; background:rgba(123,97,255,.09); border-color:rgba(123,97,255,.16); box-shadow:none; font-size:12px; font-weight:600; color:#5d48c9 }
.stcr-wrap--dock .stcr-pill:hover { background:rgba(123,97,255,.15) }
.stcr-wrap--dock .stcr-pill-num { font-size:12px; font-weight:600 }

/* ── 面板 ─────────────────────────────────────────── */
[data-st-credits-portal] { position:fixed; inset:0; pointer-events:none; z-index:2147483000 }
.stcr-panel {
  position:fixed; width:340px; max-width:calc(100vw - 24px); pointer-events:auto;
  border-radius:22px; padding:16px 18px 14px;
  background:linear-gradient(180deg, rgba(255,255,255,.985), rgba(253,252,255,.97));
  border:1px solid rgba(255,255,255,.92);
  box-shadow:0 2px 6px rgba(43,33,85,.10), 0 20px 44px -18px rgba(60,45,120,.30), 0 44px 90px -48px rgba(70,50,140,.34), inset 0 1px 0 rgba(255,255,255,.95);
  -webkit-backdrop-filter:blur(24px) saturate(1.35); backdrop-filter:blur(24px) saturate(1.35);
  animation:stcr-pop .14s ease-out;
}
@keyframes stcr-pop { from { opacity:0; transform:translateY(-4px) scale(.985) } to { opacity:1; transform:none } }
.stcr-panel-head { display:flex; align-items:center; gap:8px; min-height:22px; margin-bottom:8px }
.stcr-panel-head b { font-size:13px; font-weight:600; color:#4a4a4f; letter-spacing:.1px }
.stcr-panel-head--sub { margin-bottom:10px }
.stcr-loading { font-size:12px; color:var(--stcr-muted) }
.stcr-back { all:unset; display:inline-flex; align-items:center; justify-content:center; width:26px; height:26px; margin-left:-6px; border-radius:50%; cursor:pointer; color:#6f6f76 }
.stcr-back:hover { background:#f2f0f8; color:#1d1d1f }
.stcr-back:focus-visible { outline:2px solid rgba(123,97,255,.45); outline-offset:1px }

.stcr-balance { display:flex; align-items:center; gap:9px; padding:2px 0 0 }
.stcr-balance-num { font-size:30px; line-height:1.1; font-weight:700; letter-spacing:-.8px; color:#241a52; font-variant-numeric:tabular-nums }
.stcr-balance-num small { font-size:14px; font-weight:600; color:#4a3a8f; margin-left:5px; letter-spacing:0 }
.stcr-balance-num--empty { color:#b9b3cc }
.stcr-balance-sub { margin:6px 0 0; font-size:11.5px; color:var(--stcr-muted); line-height:1.5 }
.stcr-chip-btn {
  all:unset; display:inline-flex; align-items:center; justify-content:center; height:30px; padding:0 15px;
  border-radius:99999px; cursor:pointer; color:#fff; font-size:13px; font-weight:600;
  background:linear-gradient(180deg, #9077ff, #7b61ff 55%, #6f52f2);
  border:1px solid rgba(255,255,255,.42);
  box-shadow:0 1px 2px rgba(80,55,190,.22), 0 8px 16px -10px rgba(100,72,232,.55), inset 0 1px 0 rgba(255,255,255,.3);
}
.stcr-chip-btn:hover { filter:brightness(1.05) }
.stcr-chip-btn:focus-visible { outline:2px solid rgba(123,97,255,.5); outline-offset:2px }

.stcr-rows { margin-top:12px; border-top:1px solid #efeaf9; padding-top:4px }
.stcr-row { display:flex; align-items:center; gap:10px; width:100%; min-height:44px; padding:4px 2px; border:0; background:none; text-align:left; font:inherit; color:inherit }
.stcr-row--link { cursor:pointer; border-radius:12px; padding-left:2px; padding-right:2px; transition:background .13s }
.stcr-row--link:hover { background:#f8f5ff }
.stcr-row--link:focus-visible { outline:2px solid rgba(123,97,255,.4); outline-offset:0 }
.stcr-row-ic { display:inline-flex; align-items:center; justify-content:center; width:32px; height:32px; flex:none; border-radius:10px; background:linear-gradient(180deg,#f7f4ff,#efe9ff); border:1px solid #ece5ff; color:#7b61ff }
.stcr-row-label { flex:1; font-size:14px; font-weight:500; color:#2c2c30 }
.stcr-row-value { font-size:14px; font-weight:600; color:#2c2c30; font-variant-numeric:tabular-nums; white-space:nowrap }
.stcr-row-chev { display:inline-flex; color:#b1a8c8; margin-left:2px }

.stcr-foot-note { margin:10px 0 0; font-size:11.5px; line-height:1.55; color:#8b8794 }
.stcr-foot-links { display:flex; align-items:center; gap:7px; margin-top:10px; padding-top:10px; border-top:1px solid #f0ecfa; font-size:11.5px; color:#9a95a6 }
.stcr-textbtn { all:unset; cursor:pointer; color:#6c5bd0; font-size:11.5px }
.stcr-textbtn:hover { text-decoration:underline }
.stcr-textbtn:focus-visible { outline:2px solid rgba(123,97,255,.4); outline-offset:1px; border-radius:3px }

.stcr-empty { display:flex; flex-direction:column; gap:5px; padding:16px 2px 8px }
.stcr-empty b { font-size:14px; font-weight:600 }
.stcr-empty span { font-size:12px; color:var(--stcr-muted); line-height:1.6 }
.stcr-empty-actions { display:flex; gap:14px; margin-top:6px; align-items:center }
.stcr-linkbtn { all:unset; display:inline-flex; align-items:center; gap:5px; cursor:pointer; color:#6c5bd0; font-size:12.5px; font-weight:600; text-decoration:none }
.stcr-linkbtn:hover { text-decoration:underline }
.stcr-linkbtn:focus-visible { outline:2px solid rgba(123,97,255,.4); outline-offset:2px; border-radius:4px }
.stcr-skel { display:flex; flex-direction:column; gap:8px; padding:14px 0 4px }
.stcr-skel span { display:block; height:12px; border-radius:999px; background:linear-gradient(90deg,#f3f0fa,#ece7f8,#f3f0fa); animation:stcr-shimmer 1.2s infinite linear }
.stcr-skel span:nth-child(2) { width:72% }
.stcr-skel span:nth-child(3) { width:48% }
@keyframes stcr-shimmer { from { background-position:-220px 0 } to { background-position:220px 0 } }

/* 积分明细 */
.stcr-ledger { display:flex; flex-direction:column; margin-top:2px }
.stcr-ledger-row { display:flex; align-items:center; gap:10px; padding:11px 2px; border-bottom:1px solid #f3effa }
.stcr-ledger-row:last-child { border-bottom:0 }
.stcr-ledger-main { flex:1; min-width:0 }
.stcr-ledger-main b { display:-webkit-box; -webkit-box-orient:vertical; -webkit-line-clamp:2; overflow:hidden; font-size:13px; font-weight:550; line-height:1.35; color:#2a2a2e; white-space:normal; word-break:break-word }
.stcr-ledger-main small { display:block; margin-top:3px; font-size:11px; color:#9b96a5; font-variant-numeric:tabular-nums }
.stcr-delta { flex:none; display:inline-flex; align-items:center; justify-content:center; min-width:58px; height:26px; padding:0 9px; border-radius:999px; background:#f3efff; color:#5b3fd6; font-size:12.5px; font-weight:650; font-variant-numeric:tabular-nums }
.stcr-delta.is-pos { background:#eefaf3; color:#1d8a4e }

/* 计费规则 */
.stcr-rules { display:flex; flex-direction:column; gap:2px }
.stcr-rule-lead { display:flex; align-items:center; gap:8px; padding:8px 10px 10px; font-size:15px; font-weight:650; color:#33265f }
.stcr-rule { display:flex; flex-direction:column; gap:3px; padding:10px 2px; border-top:1px solid #f2eefb }
.stcr-rule b { font-size:13px; font-weight:600; color:#2c2c30 }
.stcr-rule span { font-size:13.5px; font-weight:650; color:#5b3fd6 }
.stcr-rule small { font-size:11.5px; line-height:1.6; color:#8e8a98; white-space:pre-line }
.stcr-rule-note { margin:8px 0 2px; padding:9px 10px; border-radius:11px; background:#faf8ff; font-size:11.5px; line-height:1.55; color:#7d778b }

/* ── 工具页定价卡 ─────────────────────────────────── */
.stcr-pricing-card { display:flex; flex-direction:column; gap:12px; padding:18px 20px; border-radius:22px; background:linear-gradient(180deg,#fff,#fcfbff); border:1px solid rgba(255,255,255,.9); box-shadow:0 1px 2px rgba(56,84,130,.10), 0 14px 30px -24px rgba(70,110,170,.30), inset 0 1px 0 rgba(255,255,255,.95) }
.stcr-pricing-head { display:flex; align-items:baseline; justify-content:space-between; gap:10px }
.stcr-pricing-head h4 { margin:0; font-size:16px; font-weight:650; letter-spacing:-.2px }
.stcr-pricing-head span { font-size:11.5px; color:#8e8a98 }
.stcr-tiles { display:grid; grid-template-columns:repeat(3, minmax(0, 1fr)); gap:10px }
.stcr-tile { display:flex; flex-direction:column; gap:3px; padding:14px 12px; border-radius:16px; background:linear-gradient(180deg,#faf8ff,#f4f0ff); border:1px solid #ece6fb }
.stcr-tile-ic { display:inline-flex; align-items:center; justify-content:center; width:38px; height:38px; margin-bottom:5px; border-radius:12px; background:#fff; color:#7b61ff; border:1px solid #ece5ff; box-shadow:0 1px 2px rgba(90,72,160,.08) }
.stcr-tile b { font-size:12.5px; font-weight:550; color:#5a5665 }
.stcr-tile strong { font-size:14.5px; font-weight:650; color:#3d2b8f; letter-spacing:-.1px }
.stcr-tile small { font-size:10.5px; line-height:1.45; color:#938da4; overflow:hidden; text-overflow:ellipsis; white-space:nowrap }
.stcr-pricing-note { margin:0; font-size:11.5px; line-height:1.55; color:#8e8a98 }
@media (max-width: 760px) { .stcr-tiles { grid-template-columns:1fr } }

/* 顶栏空间不足时按容器宽度收窄：只留数字 + 充值，避免把账户区挤出去。
   .st-top 在 shell.css 里是 inline-size 容器。 */
@container (max-width: 900px) {
  .stcr-wrap--top .stcr-info { display:none }
  .stcr-topup { padding:0 14px }
}
@container (max-width: 780px) {
  .stcr-pill { height:32px; padding:0 9px 0 8px; gap:5px }
  .stcr-pill-num { font-size:14px }
  .stcr-topup { height:32px; padding:0 12px; font-size:13px }
}
@container (max-width: 660px) {
  .stcr-wrap--top .stcr-pill-suffix { display:none }
  .stcr-wrap--top .stcr-pill-num { font-size:13px }
  .stcr-pill { height:30px }
  .stcr-topup { height:30px; padding:0 10px; font-size:12.5px }
}
.stcr-redeem-input {
  width: 100%;
  padding: 10px 12px;
  border: 1px solid var(--stcr-line);
  border-radius: 10px;
  font-size: 14px;
  font-family: inherit;
  letter-spacing: 0.4px;
  outline: none;
  background: #fff;
  color: var(--stcr-text);
}
.stcr-redeem-input:focus { border-color: var(--stcr-accent); box-shadow: 0 0 0 3px var(--stcr-soft) }
`
