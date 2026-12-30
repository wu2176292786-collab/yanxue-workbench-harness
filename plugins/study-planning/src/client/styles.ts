/** 策划工作台样式：冰蓝 Liquid Glass，表格用实色高对比。全部以 .sp- 为前缀，不影响宿主界面。 */
export const STUDIO_CSS = `
/* Only the DockKit strip that is showing our tab. Host owns all sizing and controls. */
[data-dockkit-strip]:has([aria-selected=true] .sp-tab-title) {
  background: #f5f8fc; box-shadow: inset 0 -1px rgba(45,66,100,.08);
  & [data-dockkit-tab] { border-radius: 8px; transition: background .18s, box-shadow .18s; }
  & [aria-selected=true]:has(.sp-tab-title) { background: #ffffffbf; color: #172033; box-shadow: inset 0 1px white,0 1px 4px #20324916; }
}
.sp-root {
  --sp-bg:#F2F5FA; --sp-card:#FFF; --sp-sel:#e4efff; --sp-text:#172033; --sp-muted:#64748B; --sp-subtle:#8490A3;
  --sp-accent:#007AFF; --sp-link:#035fc8; --sp-line:#273f621a; --sp-green:#248A52; --sp-green-soft:#e5f6ed;
  --sp-orange:#B97812; --sp-orange-soft:#fff4de; --sp-red:#D70015; --sp-red-soft:#fff0f1;
  --sp-r:14px; --sp-pad:clamp(16px,3.2%,28px); --sp-ease:cubic-bezier(.22,.7,.24,1);
  --sp-depth:inset 0 1px 0 #ffffffed,0 1px 3px #1429420a,0 6px 18px #14294206;
  container: planning / inline-size; height:100%; display:flex; flex-direction:column; min-height:0; min-width:0;
  background:var(--sp-bg); color:var(--sp-text); font:13.5px/1.55 -apple-system,BlinkMacSystemFont,"PingFang SC",Inter,sans-serif;
}
.sp-root *, .sp-root *::before, .sp-root *::after { box-sizing:border-box }
.sp-root :is(h2,h3,h4,p) { margin:0 }
:where(.sp-root) :is(button,input,select,textarea) { font:inherit; color:inherit }
.sp-root :is(button,a,summary) { transition:color .18s, background-color .18s, box-shadow .18s, transform .16s var(--sp-ease) }
.sp-root :is(button:not(:disabled),a.sp-btn):active { transform:scale(.98) }
.sp-grow { flex:1 }
.sp-muted, .sp-root small { color:var(--sp-muted) }
.sp-root small { font-size:12px; font-weight:400 }
.sp-truncate { min-width:0; white-space:nowrap; overflow:hidden; text-overflow:ellipsis }
.sp-root .sp-link { display:inline-flex; gap:4px; align-items:center; color:var(--sp-link); font-weight:500 }
.sp-head,.sp-foot { flex:none; background:#fbfcfe; position:relative; z-index:1 }
.sp-head { padding:14px var(--sp-pad) 10px; border-bottom:1px solid var(--sp-line) }
.sp-head-top,.sp-line { display:flex; gap:8px; align-items:center }
.sp-head-main { flex:1; min-width:0 }
.sp-head-main h2,.sp-root .sp-project { display:block; max-width:100%; font-size:16px; font-weight:600; white-space:nowrap; overflow:hidden; text-overflow:ellipsis }
.sp-root .sp-project { border:0; padding:0; cursor:pointer; background:transparent }
.sp-head-main p { color:var(--sp-muted); font-size:12px; margin-top:2px }
.sp-save,.sp-clear,.sp-stop { display:inline-flex; align-items:center; gap:5px; font-size:12px }
.sp-save { white-space:nowrap; color:var(--sp-muted) }
.sp-save.ok,.sp-clear,.sp-root .sp-chip.green { color:#167244 }
.sp-save.bad,.sp-stop { color:var(--sp-red) }
.sp-warn,.sp-root .sp-chip.orange { color:#925800 }
.sp-stages { display:grid; grid-template-columns:repeat(6,minmax(60px,1fr)); padding:4px 0; margin:8px auto -2px; overflow-x:auto; scrollbar-width:thin }
.sp-stage { position:relative; min-width:0; display:grid; justify-items:center; gap:4px; padding:4px 0; border:0; background:none; cursor:pointer }
.sp-stage:not(:last-child)::after { content:''; position:absolute; left:calc(50% + 16px); width:calc(100% - 32px); top:15px; height:1px; background:#d9e1ed }
.sp-stage-no { display:grid; place-items:center; width:23px; height:23px; font:600 12px/1 -apple-system,Inter,sans-serif; border-radius:50%; color:var(--sp-muted); background:#ecf0f6 }
.sp-stage.done .sp-stage-no { background:var(--sp-green-soft); color:var(--sp-green) }
.sp-stage.done::after { background:#b7dcca }
.sp-stage.in_progress .sp-stage-no { color:var(--sp-link); box-shadow:inset 0 0 0 1.5px var(--sp-accent); background:#edf5ff }
.sp-stage.stale .sp-stage-no { color:#925800; background:var(--sp-orange-soft) }
.sp-stage.awaiting_confirm .sp-stage-no { background:white; box-shadow:inset 0 0 0 1px #b9c5d5 }
.sp-stage:focus-visible { outline-offset:-2px !important; border-radius:10px }
.sp-stage-name { white-space:nowrap; font-size:13px; color:#465569; padding:2px 8px; border-radius:8px; transition:background .18s,color .18s }
.sp-stage:hover .sp-stage-name { background:#eaf0f8 }
.sp-stage.active .sp-stage-name { color:var(--sp-link); background:#e3efff; box-shadow:var(--sp-depth),inset 0 0 0 1px #007aff29; font-weight:600 }
.sp-live { display:flex; align-items:center; gap:6px; padding:6px var(--sp-pad); font-size:12px; color:var(--sp-link) }
.sp-live svg { animation:sp-pulse 1.4s ease-in-out infinite alternate }
@keyframes sp-pulse { to { opacity:.45; transform:scale(.9) } }
.sp-notice { display:flex; align-items:center; gap:8px; padding:6px var(--sp-pad); font-size:12.5px; color:#274d7a; background:#e7f1ff; max-height:20%; overflow:auto; flex:none }
.sp-notice span { flex:1; min-width:0; overflow-wrap:anywhere }
.sp-notice svg { flex:none }
.sp-notice.warn { background:var(--sp-orange-soft); color:#7a4610 }
.sp-notice.error { background:var(--sp-red-soft); color:#972334 }
.sp-link { border:0; background:none; padding:0; cursor:pointer; white-space:nowrap; text-decoration:none }
.sp-link:hover { text-decoration:underline }
/* 主体 */
.sp-body { flex: 1; min-height: 0; overflow-y: auto; overscroll-behavior:contain; padding: 16px var(--sp-pad); }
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
.sp-btn { display: inline-flex; align-items: center; justify-content: center; gap: 5px; height: 32px; padding: 0 13px; border-radius: 10px; cursor: pointer; white-space: nowrap; text-decoration: none;
  background: linear-gradient(180deg, #FFFFFF, #F4F7FB); border: 1px solid rgba(160,180,206,.7); color: var(--sp-text); font-size: 13px; box-shadow: 0 1px 0 rgba(255,255,255,.9) inset, 0 1px 2px rgba(32,50,73,.06); }
.sp-btn:hover:not(:disabled) { border-color: rgba(73,124,184,.7); }
.sp-btn:disabled { opacity: .5; cursor: not-allowed; }
.sp-btn.primary { background: linear-gradient(180deg, #D6E6FA, #BBD5F5); border-color: rgba(73,124,184,.6); color: #1F4E86; font-weight: 700; }
.sp-btn.ghost { background: transparent; border-color: transparent; box-shadow: none; color: var(--sp-accent); align-self: flex-start; }
.sp-btn.danger { color: var(--sp-red); }
.sp-btn.small { height: 27px; padding: 0 10px; font-size: 12px; }
.sp-root :is(button, a, input, select, summary, textarea, tr[tabindex]):focus-visible { outline: 2px solid var(--sp-accent); outline-offset: 2px; }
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
/* 交通路线：站点行与编号 */
.sp-transport { border-top: 1px solid rgba(160,180,206,.3); padding-top: 8px; margin-bottom: 4px; }
.sp-transport h4 small { font-weight: 400; color: var(--sp-muted); font-size: 12px; margin-left: 6px; }
.sp-transport-stop { display: flex; gap: 8px; align-items: center; margin-bottom: 8px; }
.sp-transport-stop .sp-input { flex: 1; min-width: 0; }
.sp-transport-no { flex: none; width: 34px; font-size: 11.5px; color: var(--sp-muted); font-weight: 600; text-align: center; background: #EDF2F9; border-radius: 6px; padding: 4px 0; }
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
.sp-facts { margin: 8px 0; padding: 8px 10px; border-radius: 10px; background: #F6F8FB; border: 1px dashed rgba(91,107,127,.35); }
.sp-facts > small, .sp-facts > summary { color: #5B6B7F; font-size: 12px; }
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
.sp-review { list-style: none; margin: 0; padding: 0; }
.sp-review li { padding: 9px 0; border-top: 1px solid rgba(160,180,206,.3); }
.sp-review li > div { display: flex; gap: 6px; align-items: center; flex-wrap: wrap; margin-bottom: 3px; }
.sp-review li p { font-size: 13px; }
/* 交付：系统判定和教学意见共用清单，但各有自己的状态。 */

.sp-body > section,.sp-activity,.sp-head-top,.sp-stages { width:100%; max-width:1000px; margin-inline:auto }
.sp-body section.sp-delivery { gap:16px; overflow-wrap:anywhere }
.sp-delivery h3 { font-size:22px; font-weight:650; letter-spacing:-.025em }
.sp-delivery h4,.sp-check-copy b { font-size:15px; font-weight:600 }
.sp-verdict>.sp-line,.sp-files>.sp-line,.sp-detail>.sp-line { justify-content:space-between; flex-wrap:wrap }
.sp-verdict .sp-line>span { font-weight:600; font-size:13px }
.sp-counts { display:flex; align-items:center; margin:8px 0 4px; color:#48566b; font-size:13px; flex-wrap:wrap; gap:4px 0 }
.sp-counts span { display:flex; align-items:baseline; gap:6px; white-space:nowrap }
.sp-counts span+span::before { content:''; width:1px; height:12px; background:var(--sp-line); margin:0 8px 0 14px }
.sp-counts b { font:600 16px/1.45 -apple-system,Inter,sans-serif; font-variant-numeric:tabular-nums }
.sp-checklist,.sp-exports { background:var(--sp-card); border-radius:var(--sp-r); border:1px solid var(--sp-line); box-shadow:var(--sp-depth) }
.sp-check+.sp-check,.sp-exports>li+li,.sp-activity li { border-top:1px solid var(--sp-line) }
.sp-check-heading { position:relative; display:flex; align-items:center; gap:12px; padding:12px 44px 12px 16px }
.sp-disclosure { border-radius:8px; display:flex; align-items:center; gap:12px; min-width:0; flex:1; text-align:left; border:0; background:none; padding:0; cursor:pointer }
.sp-symbol { flex:none; display:grid; place-items:center; border-radius:11px; width:36px; height:36px; background:var(--sp-bg); color:var(--sp-muted) }
.sp-symbol svg { width:20px; height:20px }
.sp-symbol.green { color:var(--sp-green); background:var(--sp-green-soft) }
.sp-symbol.blue { color:var(--sp-link); background:#ebf4ff }
.sp-symbol.red { color:var(--sp-red); background:var(--sp-red-soft) }
.sp-symbol.orange { color:var(--sp-orange); background:var(--sp-orange-soft) }
.sp-check-copy { display:grid; gap:3px; flex:1; min-width:0 }
.sp-check-copy .sp-line { flex-wrap:wrap; gap:4px 8px }
.sp-check-copy small { font-weight:600; font-variant-numeric:tabular-nums }
.sp-check-copy b,.sp-disclosure>.sp-warn { white-space:nowrap }
.sp-check-copy>span+span,.sp-detail,.sp-disclosure>.sp-warn { font-size:13px }
.sp-check-copy>span+span { color:var(--sp-muted); text-wrap:pretty }
.sp-disclosure>svg,.sp-activity summary>svg:last-child { flex:none; color:var(--sp-muted); transition:transform .22s var(--sp-ease) }
@container planning (width > 600px) {
  .sp-disclosure>svg { position:absolute; top:calc(50% - 8px); right:16px }
  .sp-root .sp-check-heading .sp-disclosure:active { transform:none }
}
.sp-disclosure[aria-expanded=true]>svg { transform:rotate(180deg) }
.sp-disclosure:hover b,.sp-activity summary:hover b { color:var(--sp-link) }
.sp-check-heading .sp-btn { flex:none; height:30px; color:var(--sp-link); border-color:#007aff36; background:#f5f9ff }
.sp-reveal { display:grid; grid-template-rows:0fr; transition:grid-template-rows .24s var(--sp-ease) }
.sp-reveal:not([inert]) { grid-template-rows:1fr }
.sp-reveal>div { overflow:hidden; min-height:0 }
.sp-detail { margin:0 16px 12px 64px; padding:12px 0 4px; border-top:1px solid var(--sp-line) }
.sp-detail>.sp-line { margin:8px 0 }
.sp-issues,.sp-exports,.sp-activity ol { list-style:none; margin:0; padding:0 }
.sp-issues li { display:flex; gap:8px; align-items:flex-start; padding:5px 0 }
.sp-issues li span { flex:1 }
.sp-issues li svg { flex:none; margin-top:3px; color:var(--sp-orange) }
.sp-issues li.blocker svg { color:var(--sp-red) }
.sp-files>.sp-line { margin-bottom:8px }
.sp-exports { padding:0 16px; margin-bottom:6px }
.sp-exports>li { display:flex; flex-wrap:wrap; gap:12px; align-items:center; padding:8px 0; font-size:13px }
.sp-exports>li>svg { width:18px; color:var(--sp-muted) }
.sp-exports>li>span { flex:1 1 165px; display:grid; min-width:0 }
.sp-exports>li>span b { font-weight:550 }
.sp-file-preview { flex-basis:100%; min-width:0 }
.sp-activity { color:var(--sp-muted); font-size:12px; border-bottom:1px solid var(--sp-line); margin-bottom:10px }
.sp-activity summary,.sp-activity li { display:flex; align-items:center; gap:8px; padding:8px 0; overflow-wrap:anywhere }
.sp-activity summary { cursor:pointer; list-style:none }
.sp-activity summary::-webkit-details-marker { display:none }
.sp-activity summary b,.sp-activity small,.sp-activity svg { flex:none }
.sp-activity span { flex:1; min-width:0 }
.sp-activity[open] summary span { visibility:hidden }
.sp-activity ol { max-height:min(24vh,180px); overflow:auto; overscroll-behavior:contain }
.sp-activity[open] ol { animation:sp-enter .18s var(--sp-ease) }
@keyframes sp-enter { from { opacity:0; transform:translateY(4px) } }
.sp-root .sp-why { color:var(--sp-red) }
.sp-activity summary>svg:last-child { transform:rotate(180deg) }
.sp-activity[open] summary>svg:last-child { transform:none }
.sp-foot { padding:0 var(--sp-pad) 12px; box-shadow:0 -1px 0 var(--sp-line),0 -6px 22px #23385d06,inset 0 1px white }
.sp-foot-actions { display:flex; align-items:center; gap:8px; max-width:1000px; margin:auto; flex-wrap:wrap }
.sp-foot-actions .sp-btn { height:36px; padding:0 16px }
.sp-foot-actions .sp-btn.primary { background:#066ae0; color:white; border-color:#0064db; font-weight:600; box-shadow:inset 0 1px #ffffff4d,0 2px 6px #007aff26 }
.sp-foot-actions .sp-btn.primary:hover:not(:disabled) { background:#035eca }
.sp-foot-actions .sp-btn.primary:disabled { opacity:1; color:#637086; background:#e5eaf1; border-color:transparent; box-shadow:none }
@supports (backdrop-filter:blur(1px)) {
  .sp-head,.sp-foot,[data-dockkit-strip]:has([aria-selected=true] .sp-tab-title) {
    background:linear-gradient(165deg,#ffffffec,#f5f9ffe0 75%,#edf4ffcd); backdrop-filter:blur(20px) saturate(145%)
  }
  .sp-stage.active .sp-stage-name { backdrop-filter:blur(16px); background:linear-gradient(#ffffffce,#dcecffb8) }
}
.sp-flash { animation:sp-flash 1.8s var(--sp-ease); border-radius:12px; scroll-margin-block:12px }
@keyframes sp-flash { 0%,25% { background-color:#cfe7ff } }
@container planning (max-width:600px) {
  .sp-check-heading { padding:12px; display:block }
  .sp-check-heading .sp-btn { margin:8px 0 0 44px }
  .sp-disclosure { gap:8px; width:100% }
  .sp-detail { margin-left:12px }
  .sp-stage-name { font-size:12px; padding-inline:5px }
  .sp-counts { font-size:12px }
  .sp-counts span { gap:4px }
  .sp-counts span+span::before { margin:0 4px 0 10px }
  .sp-save.ok span { display:none }
  .sp-foot-actions .sp-btn { padding:0 10px }
}
@container planning (max-width:440px) {
  .sp-foot-actions .sp-why { order:-1; flex-basis:100% }
  .sp-counts { display:grid; grid-template-columns:1fr 1fr }
  .sp-counts span+span::before { display:none }
  .sp-stages { grid-template-columns:repeat(3,1fr) }
  .sp-stage:nth-child(3)::after { display:none }
  .sp-head-top { flex-wrap:wrap }
  .sp-head-main { flex-basis:100% }
  .sp-issues li,.sp-activity li { flex-wrap:wrap }
  .sp-symbol { width:28px; height:28px }
  .sp-check-heading .sp-btn { margin-left:36px }
}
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
  .sp-stat strong { font-size: 18px; }
  .sp-item { grid-template-columns: minmax(0, 1fr) auto; }
  .sp-item-time { grid-column: 1 / -1; }
  .sp-section-head { flex-direction: column; }
  .sp-artifact { flex-direction: column; }
  .sp-row-actions { justify-content: flex-start; }
}
@container (max-width: 420px) {
  .sp-stats { grid-template-columns: minmax(0, 1fr); }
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
.sp-hub { animation:sp-enter .18s var(--sp-ease, ease-out); width: 100%; max-width: 640px; display: flex; flex-direction: column; min-height: 0; border-radius: 18px; background: linear-gradient(180deg, #FFFFFF, #F7FAFE);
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
/* M3 下一步行动中心 */
.sp-actions { width:100%; max-width:1000px; margin:0 auto 10px; display:flex; flex-direction:column; gap:10px; padding:0 var(--sp-pad); }
.sp-layer-strip { display:grid; grid-template-columns:repeat(3, minmax(0,1fr)); gap:10px; }
.sp-layer { background:#fff; border:1px solid var(--sp-line); border-radius:14px; padding:10px 12px; display:flex; flex-direction:column; gap:4px; }
.sp-layer-head { display:flex; align-items:center; justify-content:space-between; gap:8px; font-size:13px; }
.sp-layer-progress { font-size:12px; color:var(--sp-muted); }
.sp-layer-missing { font-size:12px; color:#7A4610; margin:0; }
.sp-layer-error .sp-layer-head b { color:var(--sp-red); }
.sp-action-group { background:#fff; border:1px solid var(--sp-line); border-radius:14px; overflow:hidden; }
.sp-action-group > summary { display:flex; align-items:center; gap:8px; padding:10px 12px; cursor:pointer; font-size:13.5px; }
.sp-action-group > ul { list-style:none; margin:0; padding:0 12px 10px; }
.sp-action { display:flex; gap:10px; padding:10px 0; border-top:1px solid var(--sp-line); flex-wrap:wrap; }
.sp-action-strong { border-left:3px solid var(--sp-red); padding-left:10px; }
.sp-action-main { flex:1; min-width:240px; display:flex; flex-direction:column; gap:4px; }
.sp-action-title { display:flex; align-items:center; gap:6px; flex-wrap:wrap; font-size:13.5px; }
.sp-action-detail { margin:0; font-size:12.5px; color:var(--sp-muted); }
.sp-action-impacts { display:flex; gap:6px; flex-wrap:wrap; }
.sp-action-actions { display:flex; gap:6px; flex-wrap:wrap; align-items:flex-start; }
.sp-action-group.error > summary b { color:var(--sp-red); }
.sp-action-group.warn > summary b { color:#7A4610; }
.sp-action-group.info > summary b { color:#5B6B7F; }
.sp-action-group.green > summary b { color:#167244; }
.sp-diff { margin-top:8px; padding:10px 12px; border:1px solid var(--sp-line); border-radius:14px; background:#fff; display:flex; flex-direction:column; gap:8px; }
.sp-diff-head { display:flex; align-items:center; justify-content:space-between; gap:8px; font-size:13px; }
.sp-diff-table { width:100%; border-collapse:collapse; font-size:12.5px; }
.sp-diff-table th, .sp-diff-table td { text-align:left; padding:5px 8px; border-top:1px solid var(--sp-line); vertical-align:top; }
.sp-diff-table th { color:var(--sp-muted); font-weight:600; }
@media (max-width: 720px) { .sp-layer-strip { grid-template-columns:1fr; } }
@media (prefers-reduced-motion: reduce) {
  .sp-hub, [data-dockkit-strip]:has(.sp-tab-title) [data-dockkit-tab], .sp-root *, .sp-root *::before, .sp-root *::after { transition: none !important; animation: none !important; }
}
`
