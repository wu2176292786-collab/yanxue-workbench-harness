/** 策划工作台样式：冰蓝 Liquid Glass，表格用实色高对比。全部以 .sp- 为前缀，不影响宿主界面。 */
export const STUDIO_CSS = `
.sp-root { --sp-bg: #EDF2F9; --sp-card: #FFFFFF; --sp-sel: #C8DDF7; --sp-text: #203249; --sp-muted: #687D95; --sp-accent: #497CB8;
  --sp-line: rgba(160,180,206,.45); --sp-green: #2F7A4C; --sp-green-soft: #DDEFE3; --sp-orange: #A8621A; --sp-orange-soft: #FBEBD7; --sp-red: #B43A3A; --sp-red-soft: #FBE4E2;
  container-type: inline-size; height: 100%; display: flex; flex-direction: column; min-height: 0; background: var(--sp-bg); color: var(--sp-text);
  font: 13.5px/1.55 -apple-system, BlinkMacSystemFont, "SF Pro Text", "PingFang SC", "HarmonyOS Sans SC", "Microsoft YaHei", sans-serif; }
.sp-root *, .sp-root *::before, .sp-root *::after { box-sizing: border-box; }
.sp-root h2, .sp-root h3, .sp-root h4, .sp-root p { margin: 0; }
.sp-root button, .sp-root input, .sp-root select, .sp-root textarea { font: inherit; color: inherit; }
.sp-grow { flex: 1; }
.sp-muted { color: var(--sp-muted); }
.sp-root small { color: var(--sp-muted); font-size: 12px; font-weight: 400; }

/* 头部 */
.sp-head { margin: 12px 12px 0; padding: 14px 14px 12px; border-radius: 18px; background: linear-gradient(180deg, rgba(255,255,255,.92), rgba(246,250,255,.82));
  border: 1px solid var(--sp-line); box-shadow: 0 1px 0 rgba(255,255,255,.9) inset, 0 6px 18px rgba(73,124,184,.08); backdrop-filter: blur(14px); }
.sp-head-top { display: flex; align-items: center; gap: 12px; }
.sp-mark { flex: none; width: 42px; height: 42px; border-radius: 12px; display: grid; place-items: center; font-size: 18px; font-weight: 700; color: var(--sp-accent);
  background: linear-gradient(160deg, #E4EEFB, #C8DDF7); border: 1px solid rgba(143,180,232,.7); }
.sp-head-main { flex: 1; min-width: 0; }
.sp-head-main h2 { font-size: 17px; font-weight: 700; letter-spacing: .01em; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.sp-head-main p { color: var(--sp-muted); font-size: 12.5px; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.sp-project { max-width: 100%; font-size: 16px; font-weight: 700; border: 0; background: transparent; padding: 0 18px 0 0; cursor: pointer; border-radius: 6px; }
.sp-save { flex: none; display: inline-flex; align-items: center; gap: 4px; font-size: 12px; color: var(--sp-muted); white-space: nowrap; }
.sp-save.ok { color: var(--sp-green); }
.sp-save.bad { color: var(--sp-red); }

/* 六阶段导航：窄栏横向滚动 */
.sp-stages { display: flex; gap: 8px; margin-top: 12px; overflow-x: auto; padding-bottom: 2px; scrollbar-width: thin; }
.sp-stage { flex: 1 0 auto; min-width: 104px; display: grid; grid-template-columns: auto 1fr; column-gap: 6px; align-items: baseline; text-align: left; padding: 7px 12px; border-radius: 12px; cursor: pointer;
  background: #F1F4F9; border: 1px solid rgba(160,180,206,.4); color: var(--sp-muted); transition: background .15s, border-color .15s, box-shadow .15s; }
.sp-stage-no { font-size: 11.5px; font-variant-numeric: tabular-nums; opacity: .8; }
.sp-stage-name { font-weight: 600; font-size: 13px; white-space: nowrap; }
.sp-stage-status { grid-column: 1 / -1; font-size: 11px; opacity: .85; }
.sp-stage.done { background: var(--sp-green-soft); border-color: rgba(47,122,76,.28); color: var(--sp-green); }
.sp-stage.awaiting_confirm, .sp-stage.in_progress { background: #F4F8FE; border-color: rgba(143,180,232,.6); color: var(--sp-accent); }
.sp-stage.stale { background: var(--sp-orange-soft); border-color: rgba(168,98,26,.3); color: var(--sp-orange); }
.sp-stage.active { background: var(--sp-sel); border-color: rgba(73,124,184,.75); color: #1F4E86; box-shadow: 0 0 0 2px rgba(73,124,184,.18); }
.sp-stage.active.done { background: #CDE9D6; color: var(--sp-green); border-color: rgba(47,122,76,.55); box-shadow: 0 0 0 2px rgba(47,122,76,.16); }
.sp-stage.active.stale { background: #F7DDBB; color: var(--sp-orange); border-color: rgba(168,98,26,.55); box-shadow: 0 0 0 2px rgba(168,98,26,.16); }
.sp-stage:hover { border-color: rgba(73,124,184,.6); }

/* 提示条 */
.sp-notice { margin: 10px 12px 0; padding: 9px 12px; border-radius: 12px; display: flex; gap: 8px; align-items: flex-start; font-size: 13px; background: #F4F8FE; border: 1px solid rgba(143,180,232,.55); }
.sp-notice span { flex: 1; }
.sp-notice svg { flex: none; margin-top: 2px; }
.sp-notice.warn { background: var(--sp-orange-soft); border-color: rgba(168,98,26,.3); color: #7A4610; }
.sp-notice.error { background: var(--sp-red-soft); border-color: rgba(180,58,58,.3); color: #8A2B2B; }
.sp-link { border: 0; background: none; padding: 0; color: var(--sp-accent); cursor: pointer; font-weight: 600; white-space: nowrap; text-decoration: none; }
.sp-link:hover { text-decoration: underline; }

/* 主体 */
.sp-body { flex: 1; min-height: 0; overflow-y: auto; padding: 14px 12px 16px; }
.sp-body section { display: flex; flex-direction: column; gap: 12px; }
.sp-section-head { display: flex; gap: 12px; align-items: flex-start; justify-content: space-between; padding: 0 4px; }
.sp-section-head h3 { font-size: 17px; font-weight: 700; }
.sp-section-head p { color: var(--sp-muted); font-size: 12.5px; margin-top: 2px; }
.sp-section-right { flex: none; }
.sp-card { background: var(--sp-card); border: 1px solid var(--sp-line); border-radius: 16px; padding: 14px; box-shadow: 0 2px 10px rgba(32,50,73,.04); }
.sp-card > h4, .sp-day-head h4 { font-size: 14px; font-weight: 700; }
.sp-card > h4 { margin-bottom: 10px; }
.sp-card h4 small { margin-left: 6px; }
.sp-sub { margin-top: 14px !important; }
.sp-callout { display: flex; gap: 10px; align-items: center; justify-content: space-between; padding: 9px 12px; border-radius: 12px; background: #F4F8FE; border: 1px solid rgba(143,180,232,.5); font-size: 13px; }
.sp-callout.warn { background: var(--sp-orange-soft); border-color: rgba(168,98,26,.3); color: #7A4610; }
.sp-foot-note { margin-top: 10px !important; font-size: 12px; }

/* 按钮与输入 */
.sp-btn { display: inline-flex; align-items: center; justify-content: center; gap: 5px; height: 32px; padding: 0 13px; border-radius: 999px; cursor: pointer; white-space: nowrap; text-decoration: none;
  background: linear-gradient(180deg, #FFFFFF, #F4F7FB); border: 1px solid rgba(160,180,206,.7); color: var(--sp-text); font-size: 13px; box-shadow: 0 1px 0 rgba(255,255,255,.9) inset, 0 1px 2px rgba(32,50,73,.06); }
.sp-btn:hover:not(:disabled) { border-color: rgba(73,124,184,.7); }
.sp-btn:disabled { opacity: .5; cursor: not-allowed; }
.sp-btn.primary { background: linear-gradient(180deg, #D6E6FA, #BBD5F5); border-color: rgba(73,124,184,.6); color: #1F4E86; font-weight: 700; }
.sp-btn.ghost { background: transparent; border-color: transparent; box-shadow: none; color: var(--sp-accent); align-self: flex-start; }
.sp-btn.danger { color: var(--sp-red); }
.sp-btn.small { height: 27px; padding: 0 10px; font-size: 12px; }
.sp-root :is(button, a, input, select, textarea, tr[tabindex]):focus-visible { outline: 2px solid var(--sp-accent); outline-offset: 2px; }
.sp-input { width: 100%; min-height: 34px; padding: 6px 10px; border-radius: 10px; border: 1px solid rgba(160,180,206,.75); background: #FBFCFE; }
.sp-input:focus { border-color: var(--sp-accent); background: #FFFFFF; outline: none; box-shadow: 0 0 0 3px rgba(73,124,184,.15); }
.sp-input[aria-invalid="true"] { border-color: var(--sp-red); }
textarea.sp-input { resize: vertical; }

/* 标签 */
.sp-chip { display: inline-flex; align-items: center; height: 20px; padding: 0 8px; border-radius: 999px; font-size: 11.5px; font-weight: 600; white-space: nowrap; max-width: 100%; overflow: hidden; text-overflow: ellipsis; background: #EEF1F6; color: var(--sp-muted); }
.sp-chip.blue { background: #E2EDFB; color: #2F629F; }
.sp-chip.green { background: var(--sp-green-soft); color: var(--sp-green); }
.sp-chip.orange { background: var(--sp-orange-soft); color: var(--sp-orange); }
.sp-chip.red { background: var(--sp-red-soft); color: var(--sp-red); }

/* 需求表单 */
.sp-fields { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 12px 14px; }
.sp-field { display: flex; flex-direction: column; gap: 4px; min-width: 0; }
.sp-field.wide { grid-column: 1 / -1; }
.sp-field label { font-size: 12.5px; color: var(--sp-muted); font-weight: 600; }
.sp-field label em, .sp-form-field em { color: var(--sp-accent); font-style: normal; }
.sp-field-meta { display: flex; gap: 6px; align-items: center; flex-wrap: wrap; min-width: 0; }
.sp-field-error, .sp-form-error { color: var(--sp-red) !important; font-size: 12px; }
.sp-status { display: inline-flex; align-items: center; gap: 3px; height: 20px; padding: 0 8px; border-radius: 999px; font-size: 11.5px; font-weight: 600; cursor: pointer; border: 1px dashed rgba(168,98,26,.5); background: var(--sp-orange-soft); color: var(--sp-orange); }
.sp-status.ok { border: 1px solid transparent; background: var(--sp-green-soft); color: var(--sp-green); }
.sp-status:disabled { opacity: .6; cursor: default; }

/* 行内编辑表单 */
.sp-form { margin: 8px 0; padding: 12px; border-radius: 14px; background: #F6F9FD; border: 1px solid rgba(143,180,232,.55); text-align: left; }
.sp-form-title { font-weight: 700; margin-bottom: 8px; }
.sp-form-grid { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 10px 12px; }
.sp-form-field { display: flex; flex-direction: column; gap: 3px; min-width: 0; }
.sp-form-field.wide { grid-column: 1 / -1; }
.sp-form-field > span { font-size: 12px; color: var(--sp-muted); font-weight: 600; }
.sp-form-actions { display: flex; gap: 8px; margin-top: 10px; align-items: center; }

/* 学生 A5：复用策划工作台表单。窄栏预览按上下两页阅读。 */
.sp-a5, .sp-a5-fields { display: grid; gap: 12px; min-width: 0; overflow-wrap: anywhere; }
.sp-a5-fields { border: 0; padding: 0; margin: 0; }
.sp-a5 summary { cursor: pointer; color: var(--sp-accent); }
.sp-a5 .sp-row-actions, .sp-a5-files, .sp-a5-courses { display: flex; flex-wrap: wrap; gap: 7px; }
.sp-a5-courses .sp-btn { white-space: normal; height: auto; min-height: 32px; padding: 5px 10px; max-width: 100%; }
.sp-a5-courses [aria-pressed=true] { border-color: var(--sp-accent); }
.sp-a5-paper { display: grid; grid-template-columns: repeat(2,minmax(0,1fr)); background: #E1E2D5; gap: 2px; border-radius: 12px; overflow: hidden; border: 1px solid #E1E2D5; }
.sp-a5-paper > div { padding: 15px; display: flex; gap: 12px; flex-direction: column; color: #1D483F; background: #FFFEF9; }
.sp-a5-paper ol { padding-inline-start: 1.5em; margin: 0; }
.sp-a5-safety { background: #FFF0D9; color: #804B17; border-radius: 7px; padding: 8px; }
.sp-a5-rule { height: 34px; background: repeating-linear-gradient(transparent 0 16px,#CFDAD3 16px 17px); }
.sp-a5-sketch { border-radius: 6px; padding: 9px; color: #58716A; border: 1px dashed #BACAC2; min-height: 64px; flex: 1; }
@container (max-width: 520px) { .sp-a5-paper { grid-template-columns: minmax(0,1fr); } }

/* 课程时间轴 */
.sp-day-head { display: flex; align-items: center; justify-content: space-between; gap: 10px; margin-bottom: 8px; }
.sp-day.over { border-color: rgba(180,58,58,.4); }
.sp-timeline { list-style: none; margin: 0; padding: 0; display: flex; flex-direction: column; gap: 8px; }
.sp-item { display: grid; grid-template-columns: 96px minmax(0, 1fr) auto; gap: 10px; align-items: start; padding: 10px 12px; border-radius: 12px; background: #F8FAFD; border: 1px solid rgba(160,180,206,.4); }
.sp-item.bad { border-color: rgba(180,58,58,.45); background: #FFF8F7; }
.sp-item-time { display: inline-flex; align-items: center; gap: 4px; font-variant-numeric: tabular-nums; font-weight: 600; color: var(--sp-accent); font-size: 12.5px; padding-top: 1px; }
.sp-item-title { display: flex; gap: 6px; align-items: center; flex-wrap: wrap; }
.sp-item-main p { font-size: 12.5px; margin-top: 3px; display: flex; gap: 6px; align-items: baseline; }
.sp-item-main p.sp-muted { align-items: center; gap: 3px; }
.sp-k { flex: none; color: var(--sp-muted); font-size: 11.5px; font-weight: 600; }
.sp-issue-notes { list-style: none; margin: 5px 0 0; padding: 0; font-size: 12px; font-weight: 400; }
.sp-issue-notes li { color: var(--sp-orange); }
.sp-issue-notes li.blocker { color: var(--sp-red); }

/* 预算三卡与资源卡 */
.sp-stats { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap: 10px; }
.sp-stat { display: flex; flex-direction: column; gap: 2px; padding: 12px 14px; border-radius: 16px; background: linear-gradient(180deg, #EAF2FD, #E1ECFB); border: 1px solid rgba(143,180,232,.55); min-width: 0; }
.sp-stat > span { font-size: 12.5px; color: var(--sp-muted); }
.sp-stat strong { font-size: 22px; font-weight: 700; color: #3B6CA6; font-variant-numeric: tabular-nums; letter-spacing: -.01em; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.sp-stat.warn { background: linear-gradient(180deg, #FDF3E4, #FBEBD7); border-color: rgba(168,98,26,.3); }
.sp-stat.warn strong { color: var(--sp-orange); }
.sp-stat.bad { background: linear-gradient(180deg, #FDECEA, #FBE4E2); border-color: rgba(180,58,58,.3); }
.sp-stat.bad strong { color: var(--sp-red); }
.sp-rescards { display: grid; grid-template-columns: repeat(4, minmax(0, 1fr)); gap: 8px; }
.sp-rescard { display: flex; align-items: center; justify-content: space-between; gap: 6px; padding: 10px 12px; border-radius: 14px; text-align: left; cursor: pointer; background: var(--sp-card); border: 1px solid var(--sp-line); color: var(--sp-accent); min-width: 0; }
.sp-rescard span { display: flex; flex-direction: column; min-width: 0; }
.sp-rescard b { color: var(--sp-text); font-size: 13.5px; }
.sp-rescard small { white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.sp-rescard.open { background: #EEF5FE; border-color: rgba(73,124,184,.65); }
.sp-rescard.bad { border-color: rgba(180,58,58,.45); }
.sp-resrow { display: flex; gap: 10px; align-items: flex-start; justify-content: space-between; padding: 9px 0; border-top: 1px solid rgba(160,180,206,.3); }
.sp-resrow p { font-size: 12.5px; }
.sp-row-actions { display: flex; gap: 6px; flex-wrap: wrap; justify-content: flex-end; flex: none; }

/* 预算表：实色、高对比、独立横向滚动 */
.sp-table-wrap { overflow-x: auto; border-radius: 10px; border: 1px solid rgba(160,180,206,.45); }
.sp-table { width: 100%; min-width: 460px; border-collapse: collapse; background: #FFFFFF; font-size: 13px; }
.sp-table th { background: #E6EDF7; color: #3F566F; font-weight: 700; font-size: 12.5px; text-align: left; padding: 8px 10px; white-space: nowrap; }
.sp-table td { padding: 8px 10px; border-top: 1px solid #E3E9F1; vertical-align: top; color: var(--sp-text); }
.sp-table td small { display: block; }
.sp-table td.num small { display: inline; }
.sp-table .num { text-align: right; font-variant-numeric: tabular-nums; white-space: nowrap; }
.sp-table tr.sp-click { cursor: pointer; }
.sp-table tr.sp-click:hover td { background: #F5F9FE; }
.sp-table tfoot td { background: #F3F6FB; font-weight: 600; }
.sp-edit-row td { padding: 4px 8px; background: #FBFCFE; }

/* 成果 */
.sp-artifact { display: flex; gap: 10px; align-items: flex-start; justify-content: space-between; padding: 10px 0; border-top: 1px solid rgba(160,180,206,.3); }
.sp-artifact-main { min-width: 0; }
.sp-artifact-meta { display: flex; gap: 6px; flex-wrap: wrap; align-items: center; margin-top: 4px; font-size: 12px; }
.sp-stale-reason { color: var(--sp-orange); font-size: 12.5px; margin-top: 4px !important; }

/* 方案分模块编辑 */
.sp-modules { display: flex; flex-direction: column; gap: 8px; }
.sp-module { background: var(--sp-card); border: 1px solid var(--sp-line); border-radius: 14px; padding: 10px 12px; }
.sp-module.empty { background: rgba(255,255,255,.55); border-style: dashed; }
.sp-module.stale { border-color: rgba(168,98,26,.45); }
.sp-module.editing { border-color: rgba(73,124,184,.7); box-shadow: 0 0 0 3px rgba(73,124,184,.12); }
.sp-module-head { display: flex; align-items: center; gap: 6px; flex-wrap: wrap; }
.sp-module-toggle { display: inline-flex; align-items: center; gap: 4px; border: 0; background: none; padding: 2px 4px 2px 0; cursor: pointer; font-size: 14px; border-radius: 6px; }
.sp-module-excerpt { color: var(--sp-muted); font-size: 12.5px; margin-top: 6px !important; cursor: pointer; display: -webkit-box; -webkit-line-clamp: 2; -webkit-box-orient: vertical; overflow: hidden; }
.sp-module-stale { display: flex; gap: 8px; align-items: center; justify-content: space-between; margin-top: 8px; padding: 7px 10px; border-radius: 10px; background: var(--sp-orange-soft); color: #7A4610; font-size: 12.5px; }
.sp-module-actions { display: flex; gap: 6px; align-items: center; flex-wrap: wrap; margin-top: 8px; font-size: 12px; }
.sp-editor { min-height: 260px; margin-top: 8px; font-family: ui-monospace, "SF Mono", Menlo, monospace; font-size: 12.5px; line-height: 1.6; }
.sp-md { margin-top: 8px; padding: 10px 14px; border-radius: 10px; background: #FBFCFE; border: 1px solid rgba(160,180,206,.35); overflow-x: auto; font-size: 13.5px; line-height: 1.7; }
.sp-md > :first-child { margin-top: 0; }
.sp-md > :last-child { margin-bottom: 0; }
.sp-md h1, .sp-md h2, .sp-md h3, .sp-md h4 { margin: 14px 0 6px; font-weight: 700; }
.sp-md h1 { font-size: 16px; } .sp-md h2 { font-size: 15px; } .sp-md h3 { font-size: 14px; } .sp-md h4 { font-size: 13.5px; }
.sp-md p { margin: 6px 0; }
.sp-md ul, .sp-md ol { margin: 6px 0; padding-left: 22px; }
.sp-md blockquote { margin: 8px 0; padding: 4px 12px; border-left: 3px solid rgba(73,124,184,.5); color: var(--sp-muted); }
.sp-md table { border-collapse: collapse; margin: 8px 0; font-size: 12.5px; min-width: 100%; }
.sp-md th { background: #E6EDF7; color: #3F566F; text-align: left; white-space: nowrap; }
.sp-md th, .sp-md td { border: 1px solid #D5DEEA; padding: 5px 8px; vertical-align: top; }
.sp-md a { color: var(--sp-accent); }
.sp-md code { background: #EEF2F8; padding: 1px 4px; border-radius: 4px; font-size: 12px; }

/* 教学质量审查意见 */
.sp-review-summary { font-size: 13.5px; margin-bottom: 8px !important; }
.sp-review { list-style: none; margin: 0; padding: 0; }
.sp-review li { padding: 9px 0; border-top: 1px solid rgba(160,180,206,.3); }
.sp-review li > div { display: flex; gap: 6px; align-items: center; flex-wrap: wrap; margin-bottom: 3px; }
.sp-review li p { font-size: 13px; }
.sp-review-stale { opacity: .82; }
.sp-gate.advisory { border-color: rgba(73,124,184,.5); background: #F4F8FE; color: var(--sp-accent); }

/* 质检 */
.sp-gates { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap: 10px; }
.sp-gate { display: flex; gap: 8px; align-items: flex-start; padding: 12px; border-radius: 14px; background: var(--sp-card); border: 1px solid var(--sp-line); flex-wrap: wrap; }
.sp-gate > div { flex: 1; min-width: 0; display: flex; flex-direction: column; }
.sp-gate.pass { border-color: rgba(47,122,76,.35); background: #F4FAF6; color: var(--sp-green); }
.sp-gate.fail { border-color: rgba(180,58,58,.35); background: #FFF7F6; color: var(--sp-red); }
.sp-gate.skipped { border-style: dashed; color: var(--sp-muted); }
.sp-gate b { color: var(--sp-text); }
.sp-issues, .sp-exports { list-style: none; margin: 0; padding: 0; }
.sp-issues li { display: flex; gap: 8px; align-items: flex-start; padding: 8px 0; border-top: 1px solid rgba(160,180,206,.3); }
.sp-issues li:first-child, .sp-exports li:first-child { border-top: 0; }
.sp-issues li span { flex: 1; }
.sp-issues li svg { flex: none; margin-top: 3px; }
.sp-issues li.blocker svg { color: var(--sp-red); }
.sp-issues li.warning svg { color: var(--sp-orange); }
.sp-exports li { display: flex; gap: 10px; align-items: center; justify-content: space-between; padding: 9px 0; border-top: 1px solid rgba(160,180,206,.3); }
.sp-exports li span { display: flex; flex-direction: column; min-width: 0; }

/* 底部 */
.sp-foot { margin: 0 12px 12px; display: flex; flex-direction: column; gap: 8px; }
.sp-activity { display: flex; gap: 10px; align-items: baseline; padding: 8px 12px; border-radius: 12px; background: rgba(255,255,255,.7); border: 1px solid rgba(143,180,232,.45); font-size: 12.5px; color: var(--sp-accent); overflow: hidden; }
.sp-activity b { flex: none; }
.sp-activity span { white-space: nowrap; overflow: hidden; text-overflow: ellipsis; min-width: 0; }
.sp-activity span + span { color: var(--sp-muted); }
.sp-foot-actions { display: flex; gap: 8px; align-items: center; }
.sp-foot-actions .sp-btn { height: 36px; padding: 0 16px; }

/* 空状态与骨架 */
.sp-empty { margin: auto; padding: 28px 20px; text-align: center; max-width: 420px; display: flex; flex-direction: column; gap: 8px; align-items: center; color: var(--sp-muted); }
.sp-empty h4 { color: var(--sp-text); font-size: 15px; }
.sp-skeleton { padding: 12px; display: flex; flex-direction: column; gap: 12px; }
.sp-skeleton div { border-radius: 16px; background: linear-gradient(90deg, #E3EAF4 25%, #EEF3FA 50%, #E3EAF4 75%); background-size: 200% 100%; animation: sp-shimmer 1.4s linear infinite; }
@keyframes sp-shimmer { to { background-position: -200% 0; } }

/* 窄右栏 */
@container (max-width: 560px) {
  .sp-fields, .sp-form-grid { grid-template-columns: minmax(0, 1fr); }
  .sp-rescards { grid-template-columns: repeat(2, minmax(0, 1fr)); }
  .sp-gates { grid-template-columns: minmax(0, 1fr); }
  .sp-stat strong { font-size: 18px; }
  .sp-item { grid-template-columns: minmax(0, 1fr) auto; }
  .sp-item-time { grid-column: 1 / -1; }
  .sp-section-head { flex-direction: column; }
  .sp-artifact { flex-direction: column; }
  .sp-row-actions { justify-content: flex-start; }
}
@container (max-width: 420px) {
  .sp-stats { grid-template-columns: minmax(0, 1fr); }
  .sp-save { display: none; }
  .sp-foot-actions .sp-btn { padding: 0 11px; }
}
/* 企业供应商库：成本表标记 + 选择弹层（弹层限定在工作台面板内） */
.sp-table tr.sp-unpriced td:first-child { box-shadow: inset 3px 0 0 var(--sp-orange); }
.sp-unpriced-text { color: var(--sp-orange); font-weight: 600; }
.sp-hub-line { display: flex; flex-wrap: wrap; align-items: center; gap: 4px 8px; margin-top: 5px; cursor: default; }
.sp-hub-line-meta { display: inline-flex; align-items: center; gap: 6px; min-width: 0; flex-wrap: wrap; }
.sp-hub-line-meta small { display: inline !important; }
.sp-hub-alert { font-size: 12px; font-weight: 600; }
.sp-hub-alert.orange { color: var(--sp-orange); }
.sp-hub-alert.red { color: var(--sp-red); }
.sp-hub-alert.gray { color: var(--sp-muted); font-weight: 500; }
.sp-hub-added { margin: 0 0 8px; padding: 7px 10px; border-radius: 10px; background: var(--sp-green-soft); color: var(--sp-green); font-size: 12.5px; }
.sp-hub-note { margin: 0 0 8px; font-size: 12.5px; }
.sp-icon-btn { flex: none; width: 30px; height: 30px; display: grid; place-items: center; border-radius: 9px; border: 1px solid transparent; background: transparent; cursor: pointer; color: var(--sp-muted); }
.sp-icon-btn:hover { background: #EEF3FA; color: var(--sp-text); border-color: var(--sp-line); }
.sp-hub-overlay { position: fixed; inset: 0; z-index: 40; display: flex; align-items: stretch; justify-content: center; padding: 14px 10px; background: rgba(32,50,73,.28); backdrop-filter: blur(3px); }
.sp-hub { width: 100%; max-width: 640px; display: flex; flex-direction: column; min-height: 0; border-radius: 18px; background: linear-gradient(180deg, #FFFFFF, #F7FAFE);
  border: 1px solid rgba(255,255,255,.9); box-shadow: 0 1px 0 rgba(255,255,255,.95) inset, 0 18px 48px rgba(32,50,73,.22); outline: none; }
.sp-hub-head { display: flex; align-items: center; gap: 8px; padding: 12px 12px 10px 16px; border-bottom: 1px solid var(--sp-line); }
.sp-hub-head h3 { flex: 1; min-width: 0; font-size: 15px; font-weight: 700; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.sp-hub-body { flex: 1; min-height: 0; overflow-y: auto; padding: 12px 14px; display: flex; flex-direction: column; gap: 10px; }
.sp-hub-filters { display: flex; gap: 8px; flex-wrap: wrap; }
.sp-hub-filters select { flex: 0 1 160px; }
.sp-hub-search { flex: 1 1 200px; position: relative; display: flex; align-items: center; }
.sp-hub-search svg { position: absolute; left: 10px; color: var(--sp-muted); pointer-events: none; }
.sp-hub-search .sp-input { padding-left: 30px; }
.sp-hub-msg { font-size: 13px; color: var(--sp-muted); }
.sp-hub-msg.warn { padding: 8px 10px; border-radius: 10px; background: var(--sp-orange-soft); color: #7A4610; }
.sp-hub-list { list-style: none; margin: 0; padding: 0; display: flex; flex-direction: column; gap: 6px; }
.sp-hub-supplier { width: 100%; display: flex; align-items: center; gap: 10px; text-align: left; padding: 9px 12px; border-radius: 12px; cursor: pointer; background: #FFFFFF; border: 1px solid var(--sp-line); transition: border-color .15s, box-shadow .15s; }
.sp-hub-supplier:hover, .sp-hub-supplier:focus-visible { border-color: rgba(73,124,184,.7); box-shadow: 0 0 0 3px rgba(73,124,184,.12); outline: none; }
.sp-hub-supplier-main { flex: 1; min-width: 0; display: flex; flex-direction: column; }
.sp-hub-supplier-main b { font-size: 13.5px; }
.sp-hub-flags { flex: none; display: inline-flex; gap: 4px; flex-wrap: wrap; justify-content: flex-end; }
.sp-hub-info p { font-size: 13px; }
.sp-hub-info p + p { margin-top: 2px; }
.sp-body section.sp-hub-service { display: block; }
.sp-hub-service { padding: 10px 12px; border-radius: 12px; background: #FFFFFF; border: 1px solid var(--sp-line); }
.sp-hub-service-head { display: flex; flex-direction: column; margin-bottom: 6px; }
.sp-hub-quotes { display: flex; flex-direction: column; gap: 4px; }
.sp-hub-quote { display: flex; align-items: flex-start; gap: 8px; padding: 7px 9px; border-radius: 10px; cursor: pointer; border: 1px solid transparent; background: #F6F9FD; }
.sp-hub-quote:hover { border-color: rgba(143,180,232,.7); }
.sp-hub-quote.on { background: var(--sp-sel); border-color: rgba(73,124,184,.7); }
.sp-hub-quote.disabled { opacity: .55; cursor: not-allowed; }
.sp-hub-quote input { margin-top: 3px; accent-color: var(--sp-accent); }
.sp-hub-quote-main { flex: 1; min-width: 0; display: flex; flex-direction: column; }
.sp-hub-price { font-weight: 700; color: var(--sp-text); font-variant-numeric: tabular-nums; }
.sp-hub-price.none { color: var(--sp-orange); }
.sp-hub-form { border-top: 1px solid var(--sp-line); padding: 10px 14px 12px; display: flex; flex-direction: column; gap: 8px; background: rgba(237,242,249,.6); border-radius: 0 0 18px 18px; }
.sp-hub-form-row { display: flex; align-items: flex-end; gap: 10px; flex-wrap: wrap; }
.sp-hub-form-row .sp-form-field { flex: 0 1 180px; }
.sp-hub-form-row .sp-btn small { margin-left: 2px; font-size: 11.5px; }
.sp-hub-form .sp-form-actions { flex-wrap: wrap; }
@media (prefers-reduced-motion: reduce) {
  .sp-root *, .sp-root *::before, .sp-root *::after { transition: none !important; animation: none !important; }
}
`
