/**
 * 企业空间样式：沿用研学实践宝冰蓝 Liquid Glass（与 dsh-study-radar 同一套 token：交互色 #A8C5EE / #8FB4E8 / #6A9BE0，
 * 实心蓝控件用深色字 #1D1D1F）。玻璃只用于页头、页签和主要按钮；业务表格和表单用实色白底，保证可读。
 * 全部选择器挂在 [data-ctx] 下，不影响其他插件。
 */
export const CONTEXT_CSS = String.raw`
[data-ctx], .cx-layer {
  --cx-bg: #F2F3F6; --cx-panel: #FFFFFF; --cx-text: #1D1D1F; --cx-sub: #6E6E73; --cx-faint: #9AA0AA;
  --cx-line: #E6E9EF; --cx-line-soft: #EEF1F5;
  --cx-blue: #A8C5EE; --cx-blue-strong: #8FB4E8; --cx-blue-deep: #6A9BE0; --cx-blue-soft: #EAF1FB; --cx-blue-text: #3F68A8;
  --cx-red: #D64545; --cx-red-soft: #FDEEEE; --cx-green: #1F8A55; --cx-green-soft: #E8F6EE;
  --cx-orange: #C26A12; --cx-orange-soft: #FFF3E3; --cx-violet: #7154C9; --cx-violet-soft: #F1EDFC;
  --cx-glass: linear-gradient(180deg, rgba(255,255,255,.86), rgba(255,255,255,.62));
  --cx-glass-blue: linear-gradient(180deg, #C6DAF5 0%, #A8C5EE 52%, #9ABCEA 100%);
  --cx-hi: inset 0 1px 0 rgba(255,255,255,.9);
  --cx-shadow: 0 1px 2px rgba(31,52,92,.04), 0 8px 24px rgba(31,52,92,.06);
}
[data-ctx] {
  height: 100%; overflow-y: auto; background:
    radial-gradient(1200px 380px at 70% -120px, rgba(168,197,238,.35), transparent 70%), var(--cx-bg);
  color: var(--cx-text); font-size: 14px; line-height: 1.5;
  font-family: "PingFang SC", "SF Pro SC", "HarmonyOS Sans SC", "Microsoft YaHei", system-ui, sans-serif;
}
[data-ctx] *, .cx-layer * { box-sizing: border-box; }
[data-ctx] button, .cx-layer button { font: inherit; color: inherit; cursor: pointer; }
[data-ctx] button:disabled, .cx-layer button:disabled { cursor: not-allowed; opacity: .55; }
[data-ctx] :focus-visible, .cx-layer :focus-visible { outline: 2px solid var(--cx-blue-deep); outline-offset: 2px; }
[data-ctx] h1, [data-ctx] h2, [data-ctx] h3, [data-ctx] p, .cx-layer h2, .cx-layer h3, .cx-layer p { margin: 0; }
.cx-page { max-width: 1440px; margin: 0 auto; padding: 22px 26px 40px; display: flex; flex-direction: column; gap: 16px; }
.cx-spacer { flex: 1; }
.cx-muted { color: var(--cx-faint); }
.cx-sub { color: var(--cx-sub); font-size: 12.5px; }

/* 页头 */
.cx-head { display: flex; align-items: center; gap: 16px; }
.cx-logo { width: 56px; height: 56px; border-radius: 18px; display: grid; place-items: center; flex: none;
  background: var(--cx-glass); border: 1px solid rgba(255,255,255,.9); box-shadow: var(--cx-shadow), var(--cx-hi); color: var(--cx-blue-deep); }
.cx-head h1 { font-size: 24px; font-weight: 700; letter-spacing: .02em; }
.cx-head p { margin-top: 2px; color: var(--cx-sub); font-size: 13.5px; }

/* 企业空间标签 */
.cx-tabs { display: grid; grid-template-columns: repeat(4, minmax(0, 1fr)); gap: 14px; }
@media (min-width: 1141px) { .cx-standard-tabs { grid-template-columns: repeat(3, minmax(0, 1fr)); } }
.cx-tab { display: flex; align-items: center; gap: 14px; padding: 14px 18px; border-radius: 18px; text-align: left;
  background: var(--cx-glass); border: 1px solid rgba(214,222,234,.9); box-shadow: var(--cx-shadow), var(--cx-hi); }
.cx-tab:hover { border-color: var(--cx-blue-strong); }
.cx-tab[aria-selected="true"] { background: linear-gradient(160deg, #F2F7FF, #E2EDFC); border-color: var(--cx-blue-deep); box-shadow: 0 0 0 3px rgba(143,180,232,.25), var(--cx-shadow); }
.cx-tab-ic { width: 42px; height: 42px; border-radius: 13px; display: grid; place-items: center; flex: none; background: var(--cx-blue-soft); color: var(--cx-blue-deep); }
.cx-tab b { display: block; font-size: 15.5px; font-weight: 650; }
.cx-tab small { display: block; color: var(--cx-sub); font-size: 12.5px; margin-top: 2px; }
.cx-tab small em { font-style: normal; color: var(--cx-orange); }

/* 按钮 */
.cx-btn { height: 34px; padding: 0 14px; border-radius: 999px; border: 1px solid rgba(214,222,234,.9); background: var(--cx-glass);
  box-shadow: 0 1px 2px rgba(31,52,92,.05), var(--cx-hi); display: inline-flex; align-items: center; gap: 6px; font-size: 13px; font-weight: 500; white-space: nowrap; text-decoration: none; color: var(--cx-text); }
.cx-btn:hover:not(:disabled) { border-color: var(--cx-blue-strong); }
.cx-btn.primary { background: var(--cx-glass-blue); border-color: rgba(143,180,232,.9); color: #1D1D1F; font-weight: 600; box-shadow: 0 6px 16px rgba(106,155,224,.28), var(--cx-hi); }
.cx-btn.primary:hover:not(:disabled) { filter: brightness(1.03); }
.cx-btn.ghost { background: transparent; border-color: transparent; box-shadow: none; color: var(--cx-blue-text); }
.cx-btn.danger { color: var(--cx-red); }
.cx-btn.small { height: 28px; padding: 0 10px; font-size: 12px; }
.cx-iconbtn { width: 30px; height: 30px; border-radius: 9px; border: 0; background: transparent; display: inline-grid; place-items: center; color: var(--cx-sub); }
.cx-iconbtn:hover:not(:disabled) { background: var(--cx-blue-soft); color: var(--cx-blue-deep); }
.cx-link { border: 0; background: none; padding: 0; color: var(--cx-blue-text); font-size: 13px; display: inline-flex; align-items: center; gap: 3px; text-decoration: none; }
.cx-link:hover { text-decoration: underline; }
.cx-link.danger { color: var(--cx-red); }

/* 卡片、工具栏 */
.cx-card { background: var(--cx-panel); border: 1px solid var(--cx-line); border-radius: 20px; box-shadow: var(--cx-shadow); }
.cx-card-head { display: flex; align-items: center; gap: 8px; padding: 16px 18px 8px; flex-wrap: wrap; }
.cx-card-head h2 { font-size: 16.5px; font-weight: 650; }
.cx-card-body { padding: 8px 18px 18px; }
.cx-toolbar { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; padding: 6px 18px 12px; }
.cx-search { display: inline-flex; align-items: center; gap: 6px; height: 32px; padding: 0 12px; border-radius: 999px; border: 1px solid var(--cx-line); background: #fff; color: var(--cx-faint); min-width: 220px; }
.cx-search input { border: 0; outline: 0; background: transparent; font: inherit; font-size: 13px; color: var(--cx-text); width: 100%; }
.cx-select { height: 32px; padding: 0 28px 0 12px; border-radius: 999px; border: 1px solid var(--cx-line); background: #fff; font: inherit; font-size: 12.5px; color: var(--cx-text); appearance: none;
  background-image: url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='12' height='12' viewBox='0 0 24 24' fill='none' stroke='%236E6E73' stroke-width='2.4' stroke-linecap='round'%3E%3Cpath d='m6 9 6 6 6-6'/%3E%3C/svg%3E");
  background-repeat: no-repeat; background-position: right 10px center; }
.cx-chip { height: 28px; padding: 0 11px; border-radius: 999px; border: 1px solid var(--cx-line); background: #fff; font-size: 12.5px; display: inline-flex; align-items: center; gap: 5px; }
.cx-chip em { font-style: normal; color: var(--cx-faint); }
.cx-chip[aria-pressed="true"] { background: var(--cx-blue-deep); border-color: var(--cx-blue-deep); color: #fff; font-weight: 600; }
.cx-chip[aria-pressed="true"] em { color: rgba(255,255,255,.85); }

/* 表格（实色） */
.cx-table-wrap { padding: 0 8px 8px; overflow-x: auto; }
.cx-table { width: 100%; border-collapse: separate; border-spacing: 0; font-size: 13px; }
.cx-table th { text-align: left; font-weight: 500; font-size: 12.5px; color: var(--cx-sub); padding: 10px 12px; background: #F7F8FB; border-bottom: 1px solid var(--cx-line-soft); white-space: nowrap; }
.cx-table th:first-child { border-top-left-radius: 12px; }
.cx-table th:last-child { border-top-right-radius: 12px; }
.cx-table td { padding: 12px; border-bottom: 1px solid var(--cx-line-soft); vertical-align: middle; }
.cx-table tr:last-child td { border-bottom: 0; }
.cx-table.clickable tbody tr { cursor: pointer; }
.cx-table.clickable tbody tr:hover td { background: #FAFCFF; }
.cx-table tr.row-error td { background: #FFF7F7; }
.cx-table tr.row-warn td { background: #FFFBF3; }
.cx-table tr.row-dup td { background: #F6F3FE; }
.cx-table.compact td { padding: 8px 10px; }
.cx-name { font-weight: 600; font-size: 14px; }
.cx-money { font-weight: 600; white-space: nowrap; font-variant-numeric: tabular-nums; }
.cx-tag { display: inline-flex; align-items: center; gap: 3px; height: 21px; padding: 0 7px; border-radius: 6px; font-size: 11.5px; font-weight: 600; white-space: nowrap; }
.cx-tag.red { background: var(--cx-red-soft); color: var(--cx-red); }
.cx-tag.blue { background: var(--cx-blue-soft); color: var(--cx-blue-text); }
.cx-tag.violet { background: var(--cx-violet-soft); color: var(--cx-violet); }
.cx-tag.orange { background: var(--cx-orange-soft); color: var(--cx-orange); }
.cx-tag.green { background: var(--cx-green-soft); color: var(--cx-green); }
.cx-tag.gray { background: #F1F2F5; color: var(--cx-sub); }
.cx-tags { display: flex; gap: 6px; flex-wrap: wrap; align-items: center; }
.cx-issues { display: flex; flex-direction: column; gap: 2px; font-size: 12px; }
.cx-issues .error { color: var(--cx-red); }
.cx-issues .warning { color: var(--cx-orange); }
.cx-pager { display: flex; align-items: center; gap: 8px; padding: 10px 18px 16px; font-size: 13px; color: var(--cx-sub); }

/* 状态 */
.cx-empty { padding: 40px 24px; text-align: center; color: var(--cx-sub); display: flex; flex-direction: column; align-items: center; gap: 10px; }
.cx-empty h3 { font-size: 16px; color: var(--cx-text); }
.cx-empty p { max-width: 480px; line-height: 1.7; }
.cx-empty-ic { width: 52px; height: 52px; border-radius: 16px; display: grid; place-items: center; background: var(--cx-blue-soft); color: var(--cx-blue-deep); }
.cx-empty-actions { display: flex; gap: 8px; flex-wrap: wrap; justify-content: center; margin-top: 4px; }
.cx-skeleton { height: 14px; border-radius: 6px; background: linear-gradient(90deg, #EEF1F5, #F7F8FB, #EEF1F5); background-size: 200% 100%; animation: cx-shimmer 1.4s infinite; }
.cx-skeletons { display: flex; flex-direction: column; gap: 12px; padding: 18px; }
@keyframes cx-shimmer { to { background-position: -200% 0; } }
.cx-alert { display: flex; gap: 10px; align-items: flex-start; padding: 11px 14px; border-radius: 12px; font-size: 13px; line-height: 1.6; background: var(--cx-red-soft); color: #9A2F2F; border: 1px solid #F6D3D3; }
.cx-alert.warn { background: var(--cx-orange-soft); color: #7A4A12; border-color: #F6DDB8; }
.cx-alert.info { background: var(--cx-blue-soft); color: #2D4F82; border-color: #D4E2F6; }
.cx-alert.ok { background: var(--cx-green-soft); color: #1B6B44; border-color: #CBEBD8; }
.cx-alert svg { flex: none; margin-top: 2px; }
.cx-alert .cx-alert-body { flex: 1; }
.cx-alert .cx-btn { margin-left: auto; }

/* 弹层 */
.cx-layer { position: fixed; inset: 0; z-index: 1000; background: rgba(20,28,45,.28); display: flex; color: #1D1D1F; font-size: 14px; line-height: 1.5;
  font-family: "PingFang SC", "SF Pro SC", "HarmonyOS Sans SC", "Microsoft YaHei", system-ui, sans-serif; }
.cx-layer.center { align-items: center; justify-content: center; padding: 24px; }
.cx-drawer { margin-left: auto; width: min(780px, 100%); height: 100%; background: #fff; box-shadow: -12px 0 40px rgba(20,28,45,.18); display: flex; flex-direction: column; animation: cx-slide .18s ease-out; }
@keyframes cx-slide { from { transform: translateX(24px); opacity: .6; } }
.cx-modal { width: min(640px, 100%); max-height: calc(100vh - 48px); background: #fff; border-radius: 22px; box-shadow: 0 24px 64px rgba(20,28,45,.24); display: flex; flex-direction: column; overflow: hidden; }
.cx-modal.wide { width: min(1180px, 100%); }
.cx-modal.narrow { width: min(460px, 100%); }
.cx-pane-head { display: flex; align-items: flex-start; gap: 10px; padding: 18px 20px 12px; border-bottom: 1px solid var(--cx-line-soft); }
.cx-pane-head h2 { font-size: 18px; line-height: 1.45; font-weight: 650; }
.cx-pane-body { padding: 16px 20px 20px; overflow-y: auto; flex: 1; display: flex; flex-direction: column; gap: 16px; }
.cx-pane-foot { display: flex; gap: 8px; justify-content: flex-end; align-items: center; padding: 12px 20px; border-top: 1px solid var(--cx-line-soft); background: #FBFCFE; flex-wrap: wrap; }
.cx-kv { display: grid; grid-template-columns: 96px minmax(0, 1fr); gap: 8px 12px; font-size: 13.5px; }
.cx-kv dt { color: var(--cx-sub); }
.cx-kv dd { margin: 0; word-break: break-word; white-space: pre-wrap; }
.cx-section { display: flex; flex-direction: column; gap: 10px; }
.cx-section-head { display: flex; align-items: center; gap: 8px; }
.cx-section-head h3 { font-size: 15px; font-weight: 650; }

/* 服务卡片 */
.cx-service { border: 1px solid var(--cx-line); border-radius: 16px; background: #FBFCFE; padding: 12px 14px; display: flex; flex-direction: column; gap: 10px; }
.cx-service-head { display: flex; align-items: flex-start; gap: 8px; flex-wrap: wrap; }
.cx-service-head b { font-size: 14.5px; }
.cx-service-meta { color: var(--cx-sub); font-size: 12.5px; display: flex; gap: 10px; flex-wrap: wrap; }
.cx-quote-ops { display: flex; gap: 10px; flex-wrap: wrap; }

/* 行内展开详情（供应商列表：点开看到全部信息，不用进抽屉） */
.cx-checkcol { width: 34px; padding-right: 0 !important; }
.cx-checkcol input { width: 15px; height: 15px; accent-color: var(--cx-accent, #3B6FE0); cursor: pointer; }
.cx-batchbar { display: flex; align-items: center; gap: 8px; margin: 0 12px 8px; padding: 8px 12px; background: #FFF7ED; border: 1px solid #FDE4C4; border-radius: 10px; font-size: 13px; }
.cx-name-expand { display: flex; align-items: center; gap: 4px; }
.cx-name-expand svg { flex: none; color: var(--cx-sub); }
.cx-expand-row td { background: #F8FAFE; padding: 0 12px 14px; cursor: default; }
.cx-expand { display: flex; flex-direction: column; gap: 12px; padding-top: 12px; }
.cx-expand-head { display: flex; align-items: center; gap: 8px; }
.cx-expand-grid { display: grid; grid-template-columns: repeat(auto-fill, minmax(240px, 1fr)); gap: 8px 18px; font-size: 13px; }
.cx-expand-kv { display: flex; flex-direction: column; gap: 2px; min-width: 0; }
.cx-expand-kv > span:last-child { word-break: break-word; white-space: pre-wrap; }
.cx-expand-label { color: var(--cx-sub); font-size: 12px; }
.cx-expand-services { display: flex; flex-direction: column; gap: 8px; }
.cx-expand-services .cx-table { background: #fff; border: 1px solid var(--cx-line-soft); border-radius: 10px; }
.cx-expand-services .cx-table th { background: #FBFCFE; }
.cx-expand-services .cx-table th:first-child { border-top-left-radius: 10px; }
.cx-expand-services .cx-table th:last-child { border-top-right-radius: 10px; }

/* 表单 */
.cx-form { display: flex; flex-direction: column; gap: 14px; }
.cx-grid { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 12px 14px; }
.cx-grid.three { grid-template-columns: repeat(3, minmax(0, 1fr)); }
.cx-field { display: flex; flex-direction: column; gap: 5px; min-width: 0; }
.cx-field.full { grid-column: 1 / -1; }
.cx-field > label, .cx-field > .cx-label { font-size: 12.5px; font-weight: 600; color: var(--cx-text); }
.cx-field > label i { font-style: normal; color: var(--cx-red); margin-left: 2px; }
.cx-field small { color: var(--cx-sub); font-size: 12px; line-height: 1.6; }
.cx-input, .cx-textarea, .cx-field select { height: 36px; padding: 0 12px; border-radius: 10px; border: 1px solid var(--cx-line); background: #fff; font: inherit; font-size: 13.5px; color: var(--cx-text); width: 100%; }
.cx-textarea { height: auto; min-height: 72px; padding: 8px 12px; resize: vertical; line-height: 1.6; }
.cx-input:focus, .cx-textarea:focus, .cx-field select:focus { outline: none; border-color: var(--cx-blue-strong); box-shadow: 0 0 0 3px rgba(143,180,232,.2); }
.cx-input.sm, .cx-table select { height: 30px; font-size: 12.5px; padding: 0 8px; border-radius: 8px; border: 1px solid var(--cx-line); background: #fff; font-family: inherit; }
.cx-checks { display: flex; gap: 12px; flex-wrap: wrap; }
.cx-check { display: inline-flex; align-items: center; gap: 5px; font-size: 13px; }
.cx-fieldset { border: 1px solid var(--cx-line); border-radius: 14px; padding: 12px 14px; display: flex; flex-direction: column; gap: 10px; }
.cx-fieldset legend { padding: 0 6px; font-size: 12.5px; font-weight: 650; color: var(--cx-sub); }
.cx-listrow { display: grid; grid-template-columns: minmax(0, 2fr) minmax(0, 1fr) minmax(0, 1fr) auto; gap: 8px; align-items: center; }
.cx-note { font-size: 12.5px; color: var(--cx-sub); line-height: 1.6; }
.cx-note b { color: var(--cx-text); }

/* 导入向导 */
.cx-steps { display: flex; gap: 8px; align-items: center; font-size: 13px; color: var(--cx-sub); }
.cx-steps span { display: inline-flex; align-items: center; gap: 6px; }
.cx-steps span b { width: 22px; height: 22px; border-radius: 50%; display: inline-grid; place-items: center; font-size: 12px; background: #EEF1F5; color: var(--cx-sub); }
.cx-steps span.on { color: var(--cx-text); font-weight: 600; }
.cx-steps span.on b { background: var(--cx-blue-deep); color: #fff; }
.cx-steps i { width: 24px; height: 1px; background: var(--cx-line); }
.cx-drop { border: 1.5px dashed #C9D6EA; border-radius: 16px; padding: 30px 20px; text-align: center; display: flex; flex-direction: column; gap: 10px; align-items: center; background: #FBFCFE; color: var(--cx-sub); }
.cx-drop.over { border-color: var(--cx-blue-deep); background: var(--cx-blue-soft); }
.cx-summary { display: flex; gap: 10px; flex-wrap: wrap; }
.cx-summary div { padding: 8px 14px; border-radius: 12px; background: #F7F8FB; border: 1px solid var(--cx-line-soft); font-size: 12.5px; color: var(--cx-sub); }
.cx-summary b { display: block; font-size: 18px; color: var(--cx-text); font-variant-numeric: tabular-nums; }
.cx-summary .red b { color: var(--cx-red); } .cx-summary .orange b { color: var(--cx-orange); } .cx-summary .violet b { color: var(--cx-violet); } .cx-summary .green b { color: var(--cx-green); }
.cx-mapping { display: grid; grid-template-columns: repeat(auto-fill, minmax(230px, 1fr)); gap: 8px; }
.cx-mapping label { display: flex; flex-direction: column; gap: 4px; padding: 8px 10px; border-radius: 10px; border: 1px solid var(--cx-line-soft); background: #FBFCFE; font-size: 12.5px; }
.cx-mapping label span { color: var(--cx-sub); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }

/* 参考库 */
.cx-hit { display: flex; flex-direction: column; gap: 4px; padding: 12px 14px; border-radius: 14px; border: 1px solid var(--cx-line-soft); background: #FBFCFE; text-align: left; width: 100%; }
.cx-hit:hover { border-color: var(--cx-blue-strong); }
.cx-hit b { font-size: 14px; }
.cx-hit p { font-size: 13px; color: #3A3F47; line-height: 1.7; }
.cx-hit mark { background: #FFF1B8; color: inherit; border-radius: 3px; padding: 0 1px; }
.cx-hits { display: flex; flex-direction: column; gap: 8px; }
.cx-chunk { border-left: 3px solid var(--cx-blue); padding: 6px 12px; background: #FBFCFE; border-radius: 0 10px 10px 0; }
.cx-chunk.hit { border-left-color: var(--cx-orange); background: #FFFBF3; }
.cx-chunk small { color: var(--cx-sub); font-size: 12px; }
.cx-chunk p { font-size: 13px; line-height: 1.8; white-space: pre-wrap; word-break: break-word; }

/* 企业档案 */
.cx-policy { border: 1px solid var(--cx-line); border-radius: 14px; padding: 12px 14px; display: flex; flex-direction: column; gap: 10px; background: #FBFCFE; }
.cx-policy.hard { border-color: #F2C9C9; background: #FFFAFA; }
.cx-policy-head { display: flex; gap: 8px; align-items: center; flex-wrap: wrap; }
.cx-savebar { position: sticky; bottom: 0; display: flex; gap: 10px; align-items: center; padding: 12px 18px; border-top: 1px solid var(--cx-line-soft); background: rgba(251,252,254,.96); border-radius: 0 0 20px 20px; backdrop-filter: blur(8px); }

.cx-toast { position: fixed; left: 50%; bottom: 32px; transform: translateX(-50%); z-index: 1100; padding: 10px 18px; border-radius: 999px; background: rgba(29,29,31,.9); color: #fff; font-size: 13px; box-shadow: 0 8px 24px rgba(0,0,0,.2); }

/* 学习设置、待核实与个人/共享记录 */
.cx-learning { display: flex; flex-direction: column; gap: 14px; overflow-wrap: anywhere; }
.cx-learning .cx-section-head { flex-wrap: wrap; }
.cx-learning .cx-chip[aria-pressed=true] { color: #1D1D1F; background: var(--cx-blue); }
.cx-learn-row { display: flex; gap: 10px; flex-wrap: wrap; align-items: center; padding: 12px 0; border-bottom: 1px solid var(--cx-line-soft); }
.cx-learn-row:last-child { border-bottom: 0; }
.cx-learn-main { flex: 1 1 230px; min-width: 0; }
.cx-learn-text { white-space: pre-wrap; overflow-wrap: anywhere; line-height: 1.7; }
.cx-learn-ops { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; }
.cx-learn-ops .cx-input { width: auto; max-width: 100%; }
.cx-learning summary { cursor: pointer; }
.cx-learning .cx-card { min-width: 0; }
.cx-learning .cx-kv { margin: 4px 0; }
.cx-recovery { display: flex; align-items: flex-start; gap: 10px; padding: 12px 14px; border-radius: 10px; background: var(--cx-orange-soft); }
.cx-recovery svg { flex: none; color: var(--cx-orange); margin-top: 1px; }
.cx-recovery.recovered { background: var(--cx-green-soft); }
.cx-recovery.recovered svg { color: var(--cx-green); }
[data-ctx] .cx-recovery p { margin-top: 3px; font-size: 13px; }
.cx-incidents { border-block: 1px solid var(--cx-line); padding: 12px 0 6px; }
.cx-incidents details { border-top: 1px solid var(--cx-line-soft); margin-top: 4px; }
.cx-incidents summary { padding: 8px 0; font-size: 13.5px; }
.cx-incidents summary::marker { color: var(--cx-blue-text); }
.cx-incidents ul { padding: 0; margin: 6px 0 12px; background: #f7f9fc; border-radius: 8px; }
.cx-incidents li { display: flex; flex-wrap: wrap; gap: 4px 16px; padding: 8px 12px; font-size: 13px; }
.cx-incidents li + li { border-top: 1px solid var(--cx-line); }
.cx-incidents time { font-variant-numeric: tabular-nums; color: var(--cx-sub); }
.cx-learning .cx-tag { height: auto; min-height: 21px; white-space: normal; }
.cx-learning .cx-note, .cx-layer .cx-learn-text { overflow-wrap: anywhere; }
@media (min-width: 901px) and (max-width: 1140px) {
  .cx-tabs { grid-template-columns: repeat(2, minmax(0, 1fr)); }
}
@media (max-width: 900px) {
  .cx-page { padding: 14px 12px 28px; }
  .cx-tabs { grid-template-columns: 1fr; }
  .cx-grid, .cx-grid.three { grid-template-columns: 1fr; }
  .cx-listrow { grid-template-columns: 1fr 1fr; }
  .cx-head p { display: none; }
}
@media (prefers-reduced-motion: reduce) {
  .cx-drawer, .cx-skeleton { animation: none; }
}

/* 导入：等 Agent 分析 / 自己指定表头行 / 原表前几行 */
.cx-fix { display: flex; align-items: center; gap: 8px; margin-top: 10px; flex-wrap: wrap; }
.cx-notes { margin: 6px 0 0; padding-left: 18px; }
.cx-peek td { max-width: 220px; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.cx-peek td:first-child { max-width: none; color: var(--cx-sub); }
`
