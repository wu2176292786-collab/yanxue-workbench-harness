import { SKILL_CSS } from './skill-styles.ts'

/**
 * 商机雷达样式：沿用研学实践宝冰蓝 Liquid Glass（交互色 #A8C5EE / #8FB4E8 / #6A9BE0，
 * 实心蓝控件用深色字 #1D1D1F）。玻璃只用于页头、工具栏和主要按钮；业务表格用实色白底。
 * 全部选择器挂在 [data-radar] 下，不影响其他插件。
 */
export const RADAR_CSS = String.raw`
[data-radar], .rd-overlay {
  --rd-bg: #F2F3F6; --rd-panel: #FFFFFF; --rd-text: #1D1D1F; --rd-sub: #6E6E73; --rd-faint: #9AA0AA;
  --rd-line: #E6E9EF; --rd-line-soft: #EEF1F5;
  --rd-blue: #A8C5EE; --rd-blue-strong: #8FB4E8; --rd-blue-deep: #6A9BE0; --rd-blue-soft: #EAF1FB; --rd-blue-text: #3F68A8;
  --rd-red: #D64545; --rd-red-soft: #FDEEEE; --rd-green: #1F8A55; --rd-green-soft: #E8F6EE;
  --rd-orange: #C26A12; --rd-orange-soft: #FFF3E3; --rd-violet: #7154C9; --rd-violet-soft: #F1EDFC;
  --rd-glass: linear-gradient(180deg, rgba(255,255,255,.86), rgba(255,255,255,.62));
  --rd-glass-blue: linear-gradient(180deg, #C6DAF5 0%, #A8C5EE 52%, #9ABCEA 100%);
  --rd-hi: inset 0 1px 0 rgba(255,255,255,.9);
  --rd-shadow: 0 1px 2px rgba(31,52,92,.04), 0 8px 24px rgba(31,52,92,.06);
  color: var(--rd-text); font-size: 14px; line-height: 1.5;
  font-family: "PingFang SC", "SF Pro SC", "HarmonyOS Sans SC", "Microsoft YaHei", system-ui, sans-serif;
}
.rd-overlay * { box-sizing: border-box; }
.rd-overlay button { cursor: pointer; }
.rd-overlay button:disabled { cursor: not-allowed; opacity: .55; }
[data-radar] {
  height: 100%; overflow-y: auto; background:
    radial-gradient(1200px 380px at 70% -120px, rgba(168,197,238,.35), transparent 70%), var(--rd-bg);
}
[data-radar] * { box-sizing: border-box; }
[data-radar] button { font: inherit; color: inherit; cursor: pointer; }
[data-radar] button:disabled { cursor: not-allowed; opacity: .55; }
[data-radar] :focus-visible { outline: 2px solid var(--rd-blue-deep); outline-offset: 2px; }
.rd-page { max-width: 1560px; margin: 0 auto; padding: 22px 26px 40px; display: flex; flex-direction: column; gap: 16px; }

/* 页头 */
.rd-head { display: flex; align-items: center; gap: 16px; }
.rd-logo { width: 60px; height: 60px; border-radius: 18px; display: grid; place-items: center; flex: none;
  background: var(--rd-glass); border: 1px solid rgba(255,255,255,.9); box-shadow: var(--rd-shadow), var(--rd-hi); color: var(--rd-blue-deep); }
.rd-head h1 { margin: 0; font-size: 26px; font-weight: 700; letter-spacing: .02em; }
.rd-head p { margin: 2px 0 0; color: var(--rd-sub); font-size: 14px; }
.rd-head .rd-updated { color: var(--rd-faint); font-size: 12px; margin-left: 10px; }
.rd-spacer { flex: 1; }

/* 页头 Hero：蓝色渐变 + 卫星插画 */
.rd-hero { position: relative; overflow: hidden; border-radius: 24px; padding: 34px 36px 30px; min-height: 132px;
  display: flex; align-items: center;
  background:
    radial-gradient(560px 300px at 82% 30%, rgba(140,190,255,.5), transparent 65%),
    radial-gradient(900px 420px at 30% 120%, rgba(18,42,96,.55), transparent 70%),
    linear-gradient(112deg, #274E92 0%, #3A6BB8 46%, #5B8FD6 78%, #74A5E4 100%);
  box-shadow: 0 14px 36px rgba(39,78,146,.28), inset 0 1px 0 rgba(255,255,255,.18); }
.rd-hero::before, .rd-hero::after { content: ""; position: absolute; border-radius: 50%; border: 1.5px solid rgba(255,255,255,.14); pointer-events: none; }
.rd-hero::before { width: 420px; height: 420px; right: -120px; top: -210px; }
.rd-hero::after { width: 300px; height: 300px; right: 130px; bottom: -220px; border-color: rgba(255,255,255,.1); }
.rd-hero-text { position: relative; z-index: 2; color: #fff; }
.rd-hero-text h1 { margin: 0; font-size: 30px; font-weight: 700; letter-spacing: .04em; color: #fff; text-shadow: 0 2px 10px rgba(18,42,96,.35); }
.rd-hero-text p { margin: 6px 0 0; color: rgba(255,255,255,.82); font-size: 14.5px; letter-spacing: .02em; }
.rd-hero-updated { display: inline-flex; align-items: center; gap: 5px; margin-top: 14px; padding: 4px 12px; border-radius: 999px;
  background: rgba(255,255,255,.14); border: 1px solid rgba(255,255,255,.22); color: rgba(255,255,255,.88); font-size: 12.5px; backdrop-filter: blur(6px); }
.rd-hero-art { position: absolute; right: 100px; bottom: -8px; z-index: 1; opacity: .95; }
.rd-hero-actions { position: absolute; top: 20px; right: 22px; z-index: 3; display: flex; gap: 10px; align-items: center; }
.rd-hero-refresh { width: 38px; height: 38px; border-radius: 50%; display: grid; place-items: center;
  background: rgba(255,255,255,.14); border: 1px solid rgba(255,255,255,.28); color: #fff; backdrop-filter: blur(6px); }
.rd-hero-refresh:hover { background: rgba(255,255,255,.24); }
.rd-hero-create.rd-hero-create { height: 38px; padding: 0 18px; border-radius: 999px; border: 1px solid rgba(10,26,60,.5);
  background: linear-gradient(180deg, #1C3A70, #14294F); color: #fff; font-size: 14px; font-weight: 600;
  display: inline-flex; align-items: center; gap: 6px; box-shadow: 0 6px 16px rgba(10,26,60,.4), inset 0 1px 0 rgba(255,255,255,.16); }
.rd-hero-create.rd-hero-create:hover:not(:disabled) { filter: brightness(1.15); }

/* 按钮 */
.rd-btn { height: 34px; padding: 0 14px; border-radius: 999px; border: 1px solid rgba(214,222,234,.9); background: var(--rd-glass);
  box-shadow: 0 1px 2px rgba(31,52,92,.05), var(--rd-hi); display: inline-flex; align-items: center; gap: 6px; font-size: 13px; font-weight: 500; white-space: nowrap; }
.rd-btn:hover:not(:disabled) { border-color: var(--rd-blue-strong); }
.rd-btn.primary { background: var(--rd-glass-blue); border-color: rgba(143,180,232,.9); color: #1D1D1F; font-weight: 600;
  box-shadow: 0 6px 16px rgba(106,155,224,.28), var(--rd-hi); }
.rd-btn.primary:hover:not(:disabled) { filter: brightness(1.03); }
.rd-btn.big { height: 42px; padding: 0 20px; font-size: 15px; }
.rd-btn.ghost { background: transparent; border-color: transparent; box-shadow: none; color: var(--rd-blue-text); }
.rd-btn.danger { color: var(--rd-red); }
.rd-btn.small { height: 28px; padding: 0 10px; font-size: 12px; }
.rd-btn.primary-ghost { background: var(--rd-glass-blue); border-color: rgba(143,180,232,.9); font-weight: 600; }
.rd-fulltext { white-space: pre-wrap; word-break: break-word; font-family: inherit; font-size: 13px; line-height: 1.8; background: rgba(248,250,253,.8); border: 1px solid rgba(214,222,234,.6); border-radius: 10px; padding: 14px 16px; max-height: 420px; overflow: auto; }
.rd-fullhtml { font-size: 13.5px; line-height: 1.85; background: rgba(248,250,253,.8); border: 1px solid rgba(214,222,234,.6); border-radius: 10px; padding: 14px 16px; max-height: 520px; overflow: auto; word-break: break-word; }
.rd-fullhtml p, .rd-fullhtml div { margin: 0 0 8px; }
.rd-fullhtml h1, .rd-fullhtml h2, .rd-fullhtml h3, .rd-fullhtml h4, .rd-fullhtml h5, .rd-fullhtml h6 { margin: 12px 0 6px; font-size: 14px; font-weight: 700; }
.rd-fullhtml ul, .rd-fullhtml ol { margin: 6px 0; padding-left: 22px; }
.rd-fullhtml table { border-collapse: collapse; margin: 8px 0; font-size: 12.5px; background: #fff; }
.rd-fullhtml th, .rd-fullhtml td { border: 1px solid #C9D3E0; padding: 5px 8px; vertical-align: top; text-align: left; }
.rd-fullhtml th { background: #EAF0F8; font-weight: 600; }
.rd-full h4 { margin: 14px 0 6px; font-size: 13.5px; }
.rd-adopt-hint { border: 1px dashed rgba(143,180,232,.9); border-radius: 10px; padding: 12px 14px; }
.rd-iconbtn { width: 32px; height: 32px; border-radius: 10px; border: 0; background: transparent; display: inline-grid; place-items: center; color: var(--rd-sub); }
.rd-iconbtn:hover { background: var(--rd-blue-soft); color: var(--rd-blue-deep); }
.rd-iconbtn.on { color: var(--rd-blue-deep); }

/* 提示条 */
.rd-banner { display: flex; gap: 10px; align-items: flex-start; padding: 12px 16px; border-radius: 14px; font-size: 13px; line-height: 1.6;
  background: var(--rd-orange-soft); color: #7A4A12; border: 1px solid #F6DDB8; }
.rd-banner.info { background: var(--rd-blue-soft); color: #2D4F82; border-color: #D4E2F6; }
.rd-banner b { font-weight: 600; }

/* 概览卡片 */
.rd-stats { display: grid; grid-template-columns: repeat(4, minmax(0, 1fr)); gap: 14px; }
.rd-stat { display: flex; align-items: center; gap: 14px; padding: 16px 18px; border-radius: 18px; text-align: left;
  background: var(--rd-panel); border: 1px solid var(--rd-line); box-shadow: var(--rd-shadow); }
.rd-stat:hover { border-color: var(--rd-blue-strong); }
.rd-stat[aria-pressed="true"] { border-color: var(--rd-blue-deep); box-shadow: 0 0 0 3px rgba(143,180,232,.25), var(--rd-shadow); }
.rd-stat-ic { width: 46px; height: 46px; border-radius: 14px; display: grid; place-items: center; flex: none; background: var(--rd-blue-soft); color: var(--rd-blue-deep); }
.rd-stat-ic.orange { background: var(--rd-orange-soft); color: var(--rd-orange); }
.rd-stat-ic.red { background: var(--rd-red-soft); color: var(--rd-red); }
.rd-stat span { display: block; color: var(--rd-sub); font-size: 13px; }
.rd-stat b { display: block; font-size: 28px; font-weight: 700; line-height: 1.2; font-variant-numeric: tabular-nums; }
.rd-stat b.red { color: var(--rd-red); }
.rd-stat b.na { font-size: 15px; font-weight: 500; color: var(--rd-faint); padding-top: 8px; }
.rd-stat.tint-blue { background: linear-gradient(160deg, #F2F7FF, #E7F0FD); border-color: #D8E6FA; }
.rd-stat.tint-orange { background: linear-gradient(160deg, #FFF9F1, #FDF1E0); border-color: #F6E3C6; }
.rd-stat.tint-red { background: linear-gradient(160deg, #FFF5F5, #FDEAEA); border-color: #F6D8D8; }
.rd-stat.tint-violet { background: linear-gradient(160deg, #F8F5FE, #F0EAFC); border-color: #E4D9F6; }
.rd-stat-ic.violet { background: var(--rd-violet-soft); color: var(--rd-violet); }
.rd-stat-num { display: flex; align-items: center; gap: 8px; }
.rd-stat-delta { font-style: normal; font-size: 12px; font-weight: 700; color: var(--rd-green); background: var(--rd-green-soft);
  border-radius: 999px; padding: 2px 8px; margin-top: 6px; }

/* 主体两栏 */
.rd-main { display: grid; grid-template-columns: minmax(0, 1fr) 360px; gap: 16px; align-items: start; }
.rd-col { display: flex; flex-direction: column; gap: 16px; min-width: 0; }
.rd-card { background: var(--rd-panel); border: 1px solid var(--rd-line); border-radius: 20px; box-shadow: var(--rd-shadow); }
.rd-card-head { display: flex; align-items: center; gap: 8px; padding: 16px 18px 6px; }
.rd-card-head h2 { margin: 0; font-size: 17px; font-weight: 650; }
.rd-link { border: 0; background: none; padding: 0; color: var(--rd-blue-text); font-size: 13px; display: inline-flex; align-items: center; gap: 2px; }
.rd-link:hover { text-decoration: underline; }

/* 列表页签 + 工具栏 */
.rd-tabs { display: flex; overflow-x: auto; white-space: nowrap; gap: 26px; padding: 6px 20px 0; border-bottom: 1px solid var(--rd-line-soft); }
.rd-tab { border: 0; background: none; padding: 12px 0 11px; font-size: 15px; color: var(--rd-sub); border-bottom: 2.5px solid transparent; margin-bottom: -1px; }
.rd-tab[aria-selected="true"] { color: var(--rd-text); font-weight: 650; border-bottom-color: var(--rd-blue-deep); }
.rd-tab em { font-style: normal; color: var(--rd-faint); font-size: 12px; margin-left: 4px; }
.rd-toolbar { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; padding: 14px 18px 8px; }
.rd-chip { height: 30px; padding: 0 12px; border-radius: 999px; border: 1px solid var(--rd-line); background: #fff; font-size: 12.5px; color: var(--rd-text); display: inline-flex; align-items: center; gap: 6px; }
.rd-chip em { font-style: normal; color: var(--rd-faint); }
.rd-chip[aria-pressed="true"] { background: var(--rd-blue-deep); border-color: var(--rd-blue-deep); color: #fff; font-weight: 600; }
.rd-chip[aria-pressed="true"] em { color: rgba(255,255,255,.85); }
.rd-search { display: inline-flex; align-items: center; gap: 6px; height: 30px; padding: 0 12px; border-radius: 999px; border: 1px solid var(--rd-line); background: #fff; color: var(--rd-faint); min-width: 150px; }
.rd-search input { border: 0; outline: 0; background: transparent; font: inherit; font-size: 13px; color: var(--rd-text); width: 100%; }
.rd-select { height: 30px; padding: 0 28px 0 12px; border-radius: 999px; border: 1px solid var(--rd-line); background: #fff; font: inherit; font-size: 12.5px; color: var(--rd-text); appearance: none;
  background-image: url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='12' height='12' viewBox='0 0 24 24' fill='none' stroke='%236E6E73' stroke-width='2.4' stroke-linecap='round'%3E%3Cpath d='m6 9 6 6 6-6'/%3E%3C/svg%3E");
  background-repeat: no-repeat; background-position: right 10px center; }

/* 表格（实色） */
.rd-table-wrap { padding: 0 8px 8px; overflow-x: auto; }
.rd-table { width: 100%; border-collapse: separate; border-spacing: 0; min-width: 900px; table-layout: fixed; }
.rd-table th:nth-child(1) { width: 23%; }
.rd-table th:nth-child(2) { width: 15%; }
.rd-table th:nth-child(3) { width: 12%; }
.rd-table th:nth-child(4) { width: 15%; }
.rd-table th:nth-child(5) { width: 20%; }
.rd-table th:nth-child(6) { width: 15%; }
.rd-table th { text-align: left; font-weight: 500; font-size: 12.5px; color: var(--rd-sub); padding: 10px 12px; background: #F7F8FB; border-bottom: 1px solid var(--rd-line-soft); white-space: nowrap; }
.rd-table th:first-child { border-top-left-radius: 12px; }
.rd-table th:last-child { border-top-right-radius: 12px; }
.rd-table td { padding: 14px 12px; border-bottom: 1px solid var(--rd-line-soft); vertical-align: middle; font-size: 13px; }
.rd-table tr:last-child td { border-bottom: 0; }
.rd-table tbody tr { cursor: pointer; }
.rd-table tbody tr:hover td { background: #FAFCFF; }
.rd-phones { display: flex; gap: 10px; margin-top: 4px; flex-wrap: wrap; }
.rd-phones a { font-size: 12.5px; font-weight: 600; color: #15803d; text-decoration: none; font-variant-numeric: tabular-nums; }
.rd-phones a:hover { text-decoration: underline; }
.rd-title { font-size: 14.5px; font-weight: 600; line-height: 1.45; margin-top: 5px; color: var(--rd-text); display: -webkit-box; -webkit-line-clamp: 2; -webkit-box-orient: vertical; overflow: hidden; }
.rd-tag { display: inline-flex; align-items: center; height: 20px; padding: 0 7px; border-radius: 6px; font-size: 11.5px; font-weight: 600; white-space: nowrap; }
.rd-tag.red { background: var(--rd-red-soft); color: var(--rd-red); }
.rd-tag.blue { background: var(--rd-blue-soft); color: var(--rd-blue-text); }
.rd-tag.violet { background: var(--rd-violet-soft); color: var(--rd-violet); }
.rd-tag.orange { background: var(--rd-orange-soft); color: var(--rd-orange); }
.rd-tag.green { background: var(--rd-green-soft); color: var(--rd-green); }
.rd-tag.gray { background: #F1F2F5; color: var(--rd-sub); }
.rd-tag.demo { background: #FFF6D6; color: #8A6400; }
.rd-tags { display: flex; gap: 6px; flex-wrap: wrap; align-items: center; }
.rd-meta { display: flex; flex-direction: column; gap: 4px; color: var(--rd-text); }
.rd-meta span { display: inline-flex; align-items: center; gap: 5px; }
.rd-meta svg { color: var(--rd-faint); flex: none; }
.rd-money { font-weight: 600; overflow-wrap: anywhere; font-variant-numeric: tabular-nums; }
.rd-muted { color: var(--rd-faint); font-weight: 400; }
.rd-deadline { white-space: normal; font-variant-numeric: tabular-nums; }
.rd-deadline small { display: block; color: var(--rd-sub); font-size: 12px; }
.rd-deadline b { font-weight: 650; font-variant-numeric: tabular-nums; }
.rd-deadline.urgent b { color: var(--rd-red); }
.rd-deadline.urgent, .rd-deadline.urgent small { color: var(--rd-red); }
.rd-reasons { display: flex; flex-direction: column; gap: 4px; font-size: 12.5px; color: var(--rd-text); }
.rd-reasons span { display: inline-flex; gap: 5px; align-items: flex-start; }
.rd-reasons svg { color: var(--rd-green); flex: none; margin-top: 2px; }
.rd-reasons .warn svg { color: var(--rd-orange); }
.rd-ops { display: flex; align-items: center; justify-content: center; gap: 4px; }
.rd-more { display: flex; justify-content: center; padding: 6px 0 14px; }

.rd-sortrow { padding: 0 18px 4px; display: flex; }

/* 分页 */
.rd-pager { display: flex; align-items: center; gap: 6px; padding: 12px 18px 16px; font-size: 13px; }
.rd-pager > button { min-width: 30px; height: 30px; padding: 0 6px; border-radius: 8px; border: 1px solid var(--rd-line); background: #fff;
  font-size: 13px; color: var(--rd-text); display: inline-grid; place-items: center; font-variant-numeric: tabular-nums; }
.rd-pager > button:hover:not(:disabled) { border-color: var(--rd-blue-strong); }
.rd-pager > button[aria-current="page"] { background: var(--rd-blue-deep); border-color: var(--rd-blue-deep); color: #fff; font-weight: 600; }
.rd-pager-ellipsis { color: var(--rd-faint); padding: 0 2px; }

/* 状态 */
.rd-empty { padding: 42px 24px; text-align: center; color: var(--rd-sub); display: flex; flex-direction: column; align-items: center; gap: 10px; }
.rd-empty h3 { margin: 0; font-size: 16px; color: var(--rd-text); }
.rd-empty p { margin: 0; max-width: 460px; line-height: 1.7; }
.rd-empty .rd-empty-ic { width: 54px; height: 54px; border-radius: 16px; display: grid; place-items: center; background: var(--rd-blue-soft); color: var(--rd-blue-deep); }
.rd-skeleton { height: 14px; border-radius: 6px; background: linear-gradient(90deg, #EEF1F5, #F7F8FB, #EEF1F5); background-size: 200% 100%; animation: rd-shimmer 1.4s infinite; }
@keyframes rd-shimmer { to { background-position: -200% 0; } }
.rd-error { display: flex; align-items: center; gap: 10px; padding: 14px 18px; color: var(--rd-red); font-size: 13px; }

/* 右栏：监测任务 */
.rd-rules { display: flex; flex-direction: column; gap: 10px; padding: 8px 14px 14px; }
.rd-rule { display: flex; gap: 12px; padding: 12px; border-radius: 14px; border: 1px solid var(--rd-line-soft); background: #FBFCFE; position: relative; }
.rd-rule-ic { width: 38px; height: 38px; border-radius: 11px; display: grid; place-items: center; background: var(--rd-blue-soft); color: var(--rd-blue-deep); flex: none; }
.rd-rule-body { min-width: 0; flex: 1; display: flex; flex-direction: column; gap: 3px; }
.rd-rule-body b { font-size: 14px; font-weight: 600; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.rd-rule-body small { color: var(--rd-sub); font-size: 12px; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; display: flex; align-items: center; gap: 4px; }
.rd-rule-body .rd-rule-err { color: var(--rd-orange); white-space: normal; }
.rd-status { font-size: 12px; display: inline-flex; align-items: center; gap: 5px; white-space: nowrap; color: var(--rd-green); font-weight: 500; }
.rd-status::before { content: ""; width: 6px; height: 6px; border-radius: 50%; background: currentColor; }
.rd-status.paused { color: var(--rd-faint); }
.rd-status.running { color: var(--rd-blue-deep); }
.rd-rule-side { display: flex; flex-direction: column; align-items: flex-end; gap: 4px; }

/* 菜单 */
.rd-menu-wrap { position: relative; }
.rd-menu { position: absolute; right: 0; top: 34px; z-index: 30; min-width: 150px; padding: 6px; border-radius: 12px; background: #fff; border: 1px solid var(--rd-line); box-shadow: 0 12px 32px rgba(31,52,92,.16); display: flex; flex-direction: column; }
.rd-menu button { border: 0; background: none; text-align: left; padding: 8px 10px; border-radius: 8px; font-size: 13px; }
.rd-menu button:hover:not(:disabled) { background: var(--rd-blue-soft); }
.rd-menu button.danger { color: var(--rd-red); }

/* 推送 */
.rd-feed { display: flex; flex-direction: column; padding: 4px 8px 10px; }
.rd-feed-item { display: flex; gap: 12px; padding: 10px; border-radius: 12px; border: 0; background: none; text-align: left; width: 100%; }
.rd-feed-item:hover { background: #F7F9FD; }
.rd-feed-ic { width: 34px; height: 34px; border-radius: 10px; display: grid; place-items: center; background: var(--rd-blue-soft); color: var(--rd-blue-deep); flex: none; position: relative; }
.rd-feed-ic.orange { background: var(--rd-orange-soft); color: var(--rd-orange); }
.rd-feed-ic.red { background: var(--rd-red-soft); color: var(--rd-red); }
.rd-feed-item.unread .rd-feed-ic::after { content: ""; position: absolute; top: -2px; right: -2px; width: 8px; height: 8px; border-radius: 50%; background: var(--rd-red); border: 2px solid #fff; }
.rd-feed-body { min-width: 0; flex: 1; }
.rd-feed-body b { display: block; font-size: 13.5px; font-weight: 600; overflow: hidden; text-overflow: ellipsis; display: -webkit-box; -webkit-line-clamp: 2; -webkit-box-orient: vertical; }
.rd-feed-body small { color: var(--rd-sub); font-size: 12px; }
.rd-feed-time { color: var(--rd-faint); font-size: 12px; white-space: nowrap; }

/* 交给 Agent */
.rd-agent { display: flex; align-items: center; gap: 14px; padding: 20px 18px; border-radius: 20px; text-align: left; width: 100%; color: #fff;
  background:
    radial-gradient(240px 160px at 90% -20%, rgba(150,120,255,.4), transparent 70%),
    linear-gradient(130deg, #24468C 0%, #2E4E9E 52%, #4A3E96 100%);
  border: 1px solid rgba(120,150,230,.4); box-shadow: 0 12px 28px rgba(36,70,140,.3), inset 0 1px 0 rgba(255,255,255,.16); }
.rd-agent:hover { filter: brightness(1.08); }
.rd-agent-ic { width: 46px; height: 46px; border-radius: 14px; display: grid; place-items: center; flex: none;
  background: rgba(255,255,255,.16); border: 1px solid rgba(255,255,255,.24); color: #fff; backdrop-filter: blur(4px); }
.rd-agent b { display: block; font-size: 16px; color: #fff; }
.rd-agent small { display: block; color: rgba(255,255,255,.72); font-size: 12.5px; line-height: 1.6; margin-top: 3px; }
.rd-agent-arrow { width: 34px; height: 34px; border-radius: 50%; flex: none; display: grid; place-items: center;
  background: rgba(255,255,255,.92); color: #2E4E9E; box-shadow: 0 4px 10px rgba(10,26,60,.35); }

/* 弹层 */
.rd-overlay { position: fixed; inset: 0; z-index: 1000; background: rgba(20,28,45,.28); display: flex; }
.rd-overlay.center { align-items: center; justify-content: center; padding: 24px; }
.rd-drawer { margin-left: auto; width: min(560px, 100%); height: 100%; background: #fff; box-shadow: -12px 0 40px rgba(20,28,45,.18); display: flex; flex-direction: column; animation: rd-slide .18s ease-out; }
@keyframes rd-slide { from { transform: translateX(24px); opacity: .6; } }
.rd-modal { width: min(720px, 100%); max-height: calc(100vh - 48px); background: #fff; border-radius: 22px; box-shadow: 0 24px 64px rgba(20,28,45,.24); display: flex; flex-direction: column; overflow: hidden; }
.rd-modal.narrow { width: min(560px, 100%); }
.rd-pane-head { display: flex; align-items: flex-start; gap: 10px; padding: 18px 20px 12px; border-bottom: 1px solid var(--rd-line-soft); }
.rd-pane-head h2 { margin: 0; font-size: 18px; line-height: 1.45; font-weight: 650; }
.rd-pane-body { padding: 16px 20px 20px; overflow-y: auto; flex: 1; display: flex; flex-direction: column; gap: 16px; }
.rd-pane-foot { display: flex; flex-wrap: wrap; gap: 8px; justify-content: flex-end; align-items: center; padding: 12px 20px; border-top: 1px solid var(--rd-line-soft); background: #FBFCFE; }
.rd-kv { margin: 0; display: grid; grid-template-columns: 96px minmax(0, 1fr); gap: 10px 12px; font-size: 13.5px; }
.rd-kv dt { color: var(--rd-sub); }
.rd-kv dd { margin: 0; word-break: break-all; }
.rd-section summary { cursor: pointer; color: var(--rd-orange); }
.rd-section h3 { margin: 0 0 8px; font-size: 14px; font-weight: 650; }
.rd-section p { margin: 0; line-height: 1.75; color: #3A3F47; font-size: 13.5px; white-space: pre-wrap; }
.rd-versions { display: flex; flex-direction: column; gap: 6px; font-size: 13px; }
.rd-versions div { display: flex; gap: 10px; }
.rd-versions span { color: var(--rd-sub); min-width: 110px; }

/* 项目联系方式 */
.rd-contacts { border: 1px solid var(--rd-line); border-radius: 14px; background: #f8fafd; padding: 14px; }
.rd-contact-head, .rd-contact-actions { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; }
.rd-contact-head h3 { margin: 0; }
.rd-contact-head .rd-tag { white-space: normal; height: auto; }
.rd-contact-row { display: grid; grid-template-columns: 60px 1fr auto; gap: 10px; align-items: center; padding: 10px 0; font-size: 13px; border-bottom: 1px solid var(--rd-line); }
.rd-contact-row > span, .rd-contact-source { color: var(--rd-sub); }
.rd-contact-row .rd-link { font-variant-numeric: tabular-nums; user-select: text; }
.rd-contact-source { display: block; margin-top: 10px; }
.rd-contact-actions { margin-top: 12px; }
.rd-contact-actions .rd-btn { font-size: 12px; height: 30px; padding: 0 12px; }
@media (max-width: 480px) {
  .rd-contact-row { grid-template-columns: 60px 1fr; }
  .rd-contact-row .rd-link { grid-column: 2; }
}

/* 表单 */
.rd-form { display: flex; flex-direction: column; gap: 16px; }
.rd-field { display: flex; flex-direction: column; gap: 6px; }
.rd-field > label, .rd-field > .rd-label { font-size: 13px; font-weight: 600; color: var(--rd-text); }
.rd-field small { color: var(--rd-sub); font-size: 12px; line-height: 1.6; }
.rd-input { height: 36px; padding: 0 12px; border-radius: 10px; border: 1px solid var(--rd-line); background: #fff; font: inherit; font-size: 13.5px; color: var(--rd-text); width: 100%; }
.rd-input:focus, .rd-taginput:focus-within { outline: none; border-color: var(--rd-blue-strong); box-shadow: 0 0 0 3px rgba(143,180,232,.2); }
.rd-row { display: grid; grid-template-columns: 1fr 1fr; gap: 12px; }
.rd-taginput { min-height: 36px; padding: 4px 6px; border-radius: 10px; border: 1px solid var(--rd-line); background: #fff; display: flex; flex-wrap: wrap; gap: 6px; align-items: center; }
.rd-taginput input { border: 0; outline: 0; flex: 1; min-width: 120px; font: inherit; font-size: 13.5px; height: 26px; padding: 0 4px; }
.rd-pill { display: inline-flex; align-items: center; gap: 4px; height: 26px; padding: 0 6px 0 10px; border-radius: 999px; background: var(--rd-blue-soft); color: #2D4F82; font-size: 12.5px; }
.rd-pill.ex { background: var(--rd-red-soft); color: #9A2F2F; }
.rd-pill button { border: 0; background: none; padding: 0; display: grid; place-items: center; width: 16px; height: 16px; border-radius: 50%; color: inherit; opacity: .7; }
.rd-pill button:hover { opacity: 1; background: rgba(0,0,0,.06); }
.rd-suggest { display: flex; flex-wrap: wrap; gap: 6px; }
.rd-suggest button { height: 24px; padding: 0 9px; border-radius: 999px; border: 1px dashed #C9D6EA; background: #fff; font-size: 12px; color: var(--rd-blue-text); }
.rd-suggest button:hover { border-style: solid; }
.rd-check { display: inline-flex; align-items: center; gap: 6px; font-size: 13px; color: var(--rd-text); }
.rd-seg { display: inline-flex; padding: 3px; border-radius: 999px; background: #F1F3F7; gap: 2px; }
.rd-seg button { border: 0; background: none; height: 28px; padding: 0 14px; border-radius: 999px; font-size: 13px; color: var(--rd-sub); }
.rd-seg button[aria-pressed="true"] { background: #fff; color: var(--rd-text); font-weight: 600; box-shadow: 0 1px 3px rgba(31,52,92,.12); }
.rd-templates { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap: 8px; }
.rd-template { text-align: left; padding: 10px 12px; border-radius: 12px; border: 1px solid var(--rd-line); background: #FBFCFE; }
.rd-template:hover, .rd-template[aria-pressed="true"] { border-color: var(--rd-blue-strong); background: var(--rd-blue-soft); }
.rd-template b { display: block; font-size: 13px; }
.rd-template small { color: var(--rd-sub); font-size: 11.5px; }
.rd-formerr { padding: 10px 12px; border-radius: 10px; background: var(--rd-red-soft); color: #9A2F2F; font-size: 13px; }
.rd-toast { position: fixed; left: 50%; bottom: 32px; transform: translateX(-50%); z-index: 1100; padding: 10px 18px; border-radius: 999px; background: rgba(29,29,31,.9); color: #fff; font-size: 13px; box-shadow: 0 8px 24px rgba(0,0,0,.2); }
.rd-runs { display: flex; flex-direction: column; gap: 8px; }
.rd-run { display: grid; grid-template-columns: 120px 80px 1fr; gap: 10px; padding: 10px 12px; border-radius: 12px; background: #FBFCFE; border: 1px solid var(--rd-line-soft); font-size: 13px; }
.rd-run .ok { color: var(--rd-green); } .rd-run .bad { color: var(--rd-red); } .rd-run .mid { color: var(--rd-orange); }
.rd-foot { text-align: right; color: var(--rd-faint); font-size: 12px; }

/* 窄屏：右栏下移，概览两列 */
@media (max-width: 1180px) {
  .rd-main { grid-template-columns: minmax(0, 1fr); }
  .rd-side { display: grid !important; grid-template-columns: repeat(auto-fit, minmax(300px, 1fr)); }
}
@media (max-width: 760px) {
  .rd-page { padding: 14px 12px 28px; }
  .rd-stats { grid-template-columns: repeat(2, minmax(0, 1fr)); }
  .rd-head h1 { font-size: 22px; }
  .rd-logo { width: 48px; height: 48px; }
  .rd-head p { display: none; }
  .rd-templates, .rd-row { grid-template-columns: 1fr; }
}
` + SKILL_CSS
