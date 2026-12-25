import { STUDIO_FRAME_CSS } from './studioFrame.css.ts'
import { BATCH_CSS } from './batch.css.ts'
/** 图像工作台里物料库与物料面板的样式。物料设计台的布局仅作用于主区。 */
export const MATERIAL_STUDIO_CSS = `
.st-material-desk{display:flex;flex-direction:column;width:100%;height:100%;min-width:0;min-height:0;overflow:hidden}
.st-material-desk>.dsh-ig-gallery-page{flex:1;min-height:0}
.st-desk-unavailable{margin:auto;padding:32px;text-align:center}
.st-desk-unavailable button{border:0;border-radius:8px;padding:10px 18px;background:#235bdd;color:white;cursor:pointer}
.yx-quality{width:min(900px,92vw);max-height:90vh;border:0;border-radius:18px;padding:0;background:white;color:#1e293b;box-shadow:0 22px 80px #11264133;font:14px/1.55 -apple-system,BlinkMacSystemFont,"PingFang SC",sans-serif}
.yx-quality::backdrop{background:#14223970}
.yx-quality header,.yx-quality footer,.yx-quality-tools{display:flex;align-items:center;gap:9px;flex-wrap:wrap}
.yx-quality header,.yx-quality footer{padding:16px 24px;justify-content:space-between;border-block:1px solid #edf0f4}
.yx-quality main{padding:18px 24px}
.yx-quality h2,.yx-quality figure{margin:0}
.yx-quality p{color:#526177;margin:12px 0}
.yx-quality [role=alert]{color:#b42318}
.yx-quality small,.yx-quality figcaption{color:#526177;font-size:13px}
.yx-quality :is(button,a){display:inline-flex;border-radius:9px;background:#fff;border:1px solid #d8e1eb;padding:8px 13px;color:inherit;font:inherit;cursor:pointer;text-decoration:none}
.yx-quality button[aria-pressed=true]{background:#edf6ff;color:#115eb1;border-color:#a5caff}
.yx-quality [data-primary],.yx-quality a{background:#195ec4;color:white;border-color:#195ec4;margin-left:auto}
.yx-quality button:disabled{opacity:.48;cursor:default}
.yx-quality .yx-quality-pair{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:14px;margin:16px 0}
.yx-quality figcaption{margin:0 0 6px}
.yx-quality figure>div{display:grid;place-items:center;background:#f4f6f9;height:245px;border-radius:10px;overflow:auto;font-size:12px;color:#64748b}
.yx-quality img{display:block;width:100%;max-height:240px;object-fit:contain}
.yx-quality .zoom figure>div{display:block}
.yx-quality .zoom img{max-height:none;max-width:none;width:250%}
.yx-quality figure{margin-bottom:12px}
@media(max-width:600px){.yx-quality .yx-quality-pair{grid-template-columns:1fr}.yx-quality figure>div{height:160px}.yx-quality img{max-height:160px}}
/* 布局：物料库作为工作台网格的第一列 */
.dsh-ig-workbench-grid:has(> .yx-ms-library){grid-template-columns:212px minmax(150px,200px) minmax(0,1fr) minmax(286px,340px)}
.dsh-ig-workbench-grid.is-sidebar-collapsed:has(> .yx-ms-library){grid-template-columns:212px minmax(0,1fr) minmax(286px,340px)}
.dsh-ig-workbench-grid.is-generate-collapsed:has(> .yx-ms-library){grid-template-columns:212px minmax(150px,200px) minmax(0,1fr)}
.dsh-ig-workbench-grid.is-sidebar-collapsed.is-generate-collapsed:has(> .yx-ms-library){grid-template-columns:212px minmax(0,1fr)}
.dsh-ig-workbench-grid:has(> .yx-ms-library.is-collapsed){grid-template-columns:46px minmax(150px,200px) minmax(0,1fr) minmax(286px,340px)}
.dsh-ig-workbench-grid.is-sidebar-collapsed:has(> .yx-ms-library.is-collapsed){grid-template-columns:46px minmax(0,1fr) minmax(286px,340px)}
.dsh-ig-workbench-grid.is-generate-collapsed:has(> .yx-ms-library.is-collapsed){grid-template-columns:46px minmax(150px,200px) minmax(0,1fr)}
.dsh-ig-workbench-grid.is-sidebar-collapsed.is-generate-collapsed:has(> .yx-ms-library.is-collapsed){grid-template-columns:46px minmax(0,1fr)}
.dsh-ig-page-in-sidebar .dsh-ig-workbench-grid:has(> .yx-ms-library:not(.is-collapsed)){grid-template-columns:168px minmax(0,1fr) minmax(206px,264px)}
.dsh-ig-page-in-sidebar .dsh-ig-workbench-grid.is-generate-collapsed:has(> .yx-ms-library:not(.is-collapsed)){grid-template-columns:168px minmax(0,1fr)}
@media(max-width:900px){.yx-ms-library{max-height:260px}}

.yx-ms-library{min-width:0;min-height:0;display:flex;flex-direction:column;gap:8px;padding:10px 8px;border-right:1px solid var(--ig-line,#E3E6EC);background:var(--ig-bg-panel,#fff);overflow:hidden;font-size:13px}
.yx-ms-library.is-collapsed{align-items:center;gap:4px;padding:8px 4px;overflow-y:auto}
.yx-ms-library-head{display:flex;align-items:center;justify-content:space-between;padding:0 4px}
.yx-ms-icon-btn{width:26px;height:26px;display:grid;place-items:center;border:0;border-radius:7px;background:none;color:inherit;opacity:.65;cursor:pointer}
.yx-ms-icon-btn:hover{background:rgba(120,140,170,.14);opacity:1}
.yx-ms-search{display:flex;align-items:center;gap:6px;height:30px;padding:0 9px;border:1px solid var(--ig-line,#E3E6EC);border-radius:9px;opacity:.9}
.yx-ms-search input{flex:1;min-width:0;border:0;outline:0;background:none;font:inherit;font-size:12px;color:inherit}
.yx-ms-search:focus-within{border-color:#8FB4E8;box-shadow:0 0 0 3px rgba(143,180,232,.25)}
.yx-ms-library-scroll{flex:1 1 0;min-height:0;overflow-y:auto;display:flex;flex-direction:column;gap:6px}
.yx-ms-group{display:flex;flex-direction:column;gap:1px}
.yx-ms-group-head{display:flex;align-items:center;gap:4px;padding:5px 4px;border:0;background:none;color:inherit;font:inherit;font-size:12px;font-weight:600;opacity:.7;cursor:pointer;text-align:left}
.yx-ms-item{display:flex;align-items:center;gap:8px;padding:6px 8px 6px 18px;border:0;border-radius:8px;background:none;color:inherit;font:inherit;font-size:13px;cursor:pointer;text-align:left}
.yx-ms-item:hover{background:rgba(120,140,170,.12)}
.yx-ms-sheet{display:flex;flex-direction:column;gap:2px;margin:0 0 8px;padding:6px 4px 8px;border-bottom:1px solid var(--ig-line,#E3E6EC)}
.yx-ms-sheet-head{display:flex;align-items:center;justify-content:space-between;gap:6px;padding:0 4px 4px;font-size:12px}
.yx-ms-sheet-head small{font-weight:400;opacity:.6}
/* 物料栏很窄（真实工作台里约 110px）时，确认和删除按钮换到下一行，名称和状态不被挤没。 */
.yx-press-state{flex:1 0 100%;display:grid;gap:4px;min-width:0;padding:6px 8px;box-sizing:border-box;font-size:12px;line-height:1.5;background:rgba(100,140,170,.08);border-radius:8px;overflow-wrap:anywhere}
.yx-press-state div{display:flex;flex-wrap:wrap;gap:8px}
.yx-press-state strong,.yx-press-state [role=alert]{color:#a44906}
.yx-press-order{margin:12px 0;padding:12px;border:1px solid #ccd8e4;border-radius:10px}
.yx-banner-flow{display:grid;gap:8px;padding:12px;border:1px solid currentColor;border-radius:10px;margin:12px 0}
.yx-banner-flow input[type=file]{display:block;width:100%;margin-top:6px;font:inherit}
.yx-banner-flow p{margin:0;line-height:1.6}
.yx-dual{margin:12px 0;padding:12px;background:rgba(29,111,128,.06);border:1px solid rgba(29,111,128,.28);border-radius:8px}
.yx-dual .yx-b-primary{margin-top:10px}
.yx-dual[open] summary{margin-bottom:8px}
.yx-dual summary{cursor:pointer;font-weight:600}
.yx-dual img{margin:12px 0;width:100%;display:block;object-fit:cover;max-height:none;border-radius:3px}
.yx-dual label{display:block;margin:10px 0;font-size:13px;line-height:1.6}
.yx-dual input[type=range]{display:block;width:100%;margin:6px 0}
.yx-dual input[type=checkbox]{margin-right:6px}
.yx-press-order select{margin-right:12px;font:inherit}
.yx-ms-sheet-row{display:flex;flex-wrap:wrap;align-items:center;gap:2px;border-radius:8px}
.yx-ms-sheet-actions{display:flex;align-items:center;gap:2px;margin-left:auto}
.yx-ms-sheet-run{display:flex;flex-wrap:wrap;align-items:center;justify-content:space-between;gap:4px;margin:0 4px 4px;padding:5px 7px;border-radius:8px;background:#EAF1FB;color:#35588F;font-size:11.5px;line-height:1.5}
.yx-ms-sheet-check{color:#5B6B82;cursor:help}
.yx-ms-sheet-check[data-level=warn]{color:#B4541A}
.yx-ms-sheet-title{max-width:100%;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;opacity:.7}
.yx-ms-sheet-row:hover{background:rgba(120,140,170,.12)}
.yx-ms-sheet-row.is-active{background:#EAF1FB}
.yx-ms-sheet-open{flex:1 1 96px;min-width:96px;display:flex;align-items:center;gap:6px;padding:6px 4px 6px 8px;border:0;background:none;color:inherit;font:inherit;font-size:13px;cursor:pointer;text-align:left}
.yx-ms-sheet-open:disabled{cursor:default;opacity:.6}
.yx-ms-sheet-text{flex:1;min-width:0;display:flex;flex-direction:column;align-items:flex-start;gap:2px}
.yx-ms-sheet-text .yx-ms-item-name{flex:none;max-width:100%}
.yx-ms-sheet-text small{opacity:.6}
.yx-ms-chip{flex:none;max-width:100%;overflow:hidden;text-overflow:ellipsis;padding:1px 6px;border-radius:999px;font-style:normal;font-size:11px;line-height:1.6;background:rgba(120,140,170,.16);white-space:nowrap}
.yx-ms-chip[data-tone="warn"]{background:#FFF3D6;color:#8A5A00}
.yx-ms-chip[data-tone="go"]{background:#EAF1FB;color:#35588F}
.yx-ms-chip[data-tone="ok"]{background:#E3F4E8;color:#1F6B3A}
.yx-ms-sheet-status{display:flex;align-items:center;justify-content:space-between;gap:8px;margin:0;font-size:12px;opacity:.85}
.yx-ms-item.is-active{background:#EAF1FB;color:#35588F;font-weight:600}
.yx-ms-item-icon{width:20px;text-align:center;font-size:15px;line-height:1}
.yx-ms-mini{width:30px;height:30px;flex:0 0 auto;display:grid;place-items:center;border:0;border-radius:8px;background:none;font-size:15px;cursor:pointer;color:inherit}
.yx-ms-mini:hover{background:rgba(120,140,170,.12)}
.yx-ms-mini.is-active{background:#EAF1FB;outline:1px solid #A8C5EE}
.yx-ms-empty{padding:8px;font-size:12px;opacity:.7}
.yx-ms-custom{display:flex;align-items:center;gap:9px;padding:8px;border:1px solid var(--ig-line,#E3E6EC);border-radius:11px;background:none;color:inherit;font:inherit;cursor:pointer;text-align:left}
.yx-ms-custom:hover,.yx-ms-custom.is-active{border-color:#8FB4E8;background:#F4F8FE}
.yx-ms-custom-plus{width:30px;height:30px;flex:0 0 auto;display:grid;place-items:center;border-radius:8px;background:#EAF1FB;color:#35588F}
.yx-ms-custom b{display:block;font-size:13px}
.yx-ms-custom small{display:block;font-size:11px;opacity:.65}

/* 右侧面板：选了物料时用我们的表单，原来的表单收起；自定义创建时反过来 */
.yx-ms-panel[data-mode="material"]{flex:1 1 0;min-height:0;display:flex;flex-direction:column;font-size:13px}
.yx-ms-panel[data-mode="material"] ~ .dsh-ig-generator-form{display:none}
.yx-ms-panel[data-mode="custom"]{padding:10px 15px 0}
.yx-ms-custom-note{margin:0;padding:8px 10px;border-radius:9px;background:rgba(120,140,170,.1);font-size:12px;line-height:1.5}
.yx-ms-panel-scroll{flex:1 1 0;min-height:0;overflow-y:auto;padding:12px 15px;display:flex;flex-direction:column;gap:16px}
.yx-ms-panel section{display:flex;flex-direction:column;gap:8px}
.yx-ms-panel h4{margin:0;font-size:13px;font-weight:700}
.yx-ms-panel h4 small{font-weight:400;opacity:.6;margin-left:4px}
.yx-ms-section-head{display:flex;align-items:center;justify-content:space-between}
.yx-ms-type{display:flex;align-items:center;gap:8px;padding:8px 10px;border:1px solid var(--ig-line,#E3E6EC);border-radius:10px}
.yx-ms-type small{margin-left:auto;padding:2px 7px;border-radius:999px;background:#EAF1FB;color:#35588F;font-size:11px}
.yx-ms-hint{margin:0;font-size:11.5px;line-height:1.55;opacity:.72}
.yx-ms-warn{margin:0;padding:7px 9px;border-radius:9px;background:#FFF4E5;color:#8A4B0B;font-size:11.5px;line-height:1.55}
.yx-ms-tabs{display:flex;gap:14px;border-bottom:1px solid var(--ig-line,#E3E6EC)}
.yx-ms-tabs button{padding:5px 0;border:0;border-bottom:2px solid transparent;background:none;color:inherit;font:inherit;font-size:12.5px;opacity:.65;cursor:pointer}
.yx-ms-tabs button[aria-selected="true"]{opacity:1;font-weight:600;color:#35588F;border-bottom-color:#6A9BE0}
.yx-ms-sizes{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:6px}
.yx-ms-sizes button{min-height:30px;padding:4px 6px;border:1px solid var(--ig-line,#E3E6EC);border-radius:8px;background:none;color:inherit;font:inherit;font-size:12px;cursor:pointer}
.yx-ms-sizes button:hover{border-color:#A8C5EE}
.yx-ms-sizes button.is-active{border-color:#6A9BE0;background:#EAF1FB;color:#35588F;font-weight:600}
.yx-ms-custom-size{display:flex;align-items:center;gap:6px}
.yx-ms-custom-size input{width:0;flex:1}
.yx-ms-custom-size input,.yx-ms-custom-size select,.yx-ms-field input,.yx-ms-field select,.yx-ms-field textarea{height:32px;padding:0 9px;border:1px solid var(--ig-line,#E3E6EC);border-radius:8px;background:var(--ig-bg,#fff);color:inherit;font:inherit;font-size:12.5px;outline:0;box-sizing:border-box}
.yx-ms-field textarea{height:auto;padding:7px 9px;resize:vertical;line-height:1.5}
.yx-ms-custom-size input:focus,.yx-ms-custom-size select:focus,.yx-ms-field input:focus,.yx-ms-field select:focus,.yx-ms-field textarea:focus{border-color:#8FB4E8;box-shadow:0 0 0 3px rgba(143,180,232,.25)}
.yx-ms-field{display:flex;flex-direction:column;gap:4px}
.yx-ms-field>span{display:flex;align-items:center;font-size:12px;opacity:.85}
.yx-ms-field>span i{color:#D70015;font-style:normal}
.yx-ms-field>span em{margin-left:auto;font-style:normal;font-weight:400;font-size:11px;color:var(--yx-muted,var(--ig-fg-2))}
.yx-ms-preview{display:flex;flex-direction:column;gap:5px}
.yx-ms-preview-box{height:64px;display:flex;align-items:center;justify-content:center;padding:6px;border-radius:9px;background:repeating-conic-gradient(rgba(120,140,170,.10) 0 25%,transparent 0 50%) 0 0/12px 12px}
.yx-ms-preview-box>div{max-width:100%;max-height:100%;border:1.5px solid #6A9BE0;border-radius:3px;background:rgba(234,241,251,.9)}
.yx-ms-preview p{margin:0;display:flex;align-items:center;gap:5px;font-size:11.5px;opacity:.75}
.yx-ms-link{align-self:flex-start;padding:0;border:0;background:none;color:#3F6CB0;font:inherit;font-size:12px;cursor:pointer}
.yx-ms-link:hover{text-decoration:underline}
.yx-ms-link:disabled{opacity:.45;cursor:not-allowed;text-decoration:none}
.yx-ms-advanced{display:flex;align-items:center;justify-content:space-between;height:34px;padding:0 10px;border:1px solid var(--ig-line,#E3E6EC);border-radius:9px;background:none;color:inherit;font:inherit;font-size:12.5px;cursor:pointer}
.yx-ms-specs{margin:0;display:grid;grid-template-columns:auto 1fr;gap:4px 12px;font-size:12px}
.yx-ms-specs dt{opacity:.65}
.yx-ms-specs dd{margin:0}
.yx-ms-prompt{margin:0;padding:9px;max-height:52vh;min-height:120px;overflow-y:auto;overflow-x:hidden;border-radius:8px;background:rgba(120,140,170,.1);font-size:11px;line-height:1.55;white-space:pre-wrap;word-break:break-word;overscroll-behavior:contain}
.yx-ms-prompt-bar{display:flex;align-items:center;gap:8px}
.yx-ms-copy{margin-left:auto;padding:2px 9px;border:1px solid var(--ig-line,#E3E6EC);border-radius:7px;background:none;color:inherit;font:inherit;font-size:11.5px;cursor:pointer}
.yx-ms-copy:hover{background:rgba(120,140,170,.12)}
.yx-ms-copy.is-done{color:#1a7f37;border-color:#1a7f37}
.yx-ms-footer{flex:0 0 auto;padding:10px 15px 12px;border-top:1px solid var(--ig-line,#E3E6EC);display:flex;flex-direction:column;gap:6px}
.yx-ms-generate{min-height:42px;display:flex;align-items:center;justify-content:center;gap:7px;border:0;border-radius:10px;background:linear-gradient(135deg,#4F7FE8,#6B5FE0);color:#fff;font:inherit;font-size:14px;font-weight:600;cursor:pointer}
.yx-ms-generate:disabled{opacity:.45;cursor:not-allowed}
.yx-ms-blocked{margin:0;font-size:12px;color:#8A4B0B}
.yx-ms-error{margin:0;padding:7px 9px;border-radius:8px;background:#FDECEC;color:#A4000F;font-size:12px;line-height:1.5}
.yx-ms-cost{margin:0;font-size:11px;line-height:1.5;opacity:.62;text-align:center}
.dsh-ig-status-dot{width:5px;height:5px;min-width:5px;max-width:5px}
.dsh-ig-status-dot.is-ready{box-shadow:0 0 0 1px rgba(16,185,129,.2)}
.dsh-ig-status-dot.is-muted{box-shadow:0 0 0 1px rgba(239,68,68,.2)}

/* ── 交互重构（2026-12-09） ─────────────────────────────── */
.yx-ms-item-name{flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.yx-ms-draft{width:6px;height:6px;flex:0 0 auto;border-radius:50%;background:#6A9BE0}
.yx-ms-clear{width:18px;height:18px;display:grid;place-items:center;border:0;border-radius:50%;background:rgba(120,140,170,.18);color:inherit;cursor:pointer;padding:0}

/* 窄宽度：物料库变成顶部的选择框和页签，下面一次只显示一块 */
.dsh-ig-workbench-grid[data-yx-narrow="1"]{display:flex;flex-direction:column;height:0;flex:1 1 0}
.dsh-ig-workbench-grid[data-yx-narrow="1"]>.yx-ms-library.is-topbar{flex:0 0 auto;position:relative;padding:8px 10px;border-right:0;border-bottom:1px solid var(--ig-line,#E3E6EC);overflow:visible;max-height:none}
.dsh-ig-workbench-grid[data-yx-narrow="1"]>.dsh-ig-recent-panel,
.dsh-ig-workbench-grid[data-yx-narrow="1"]>.dsh-ig-canvas-column,
.dsh-ig-workbench-grid[data-yx-narrow="1"]>.dsh-ig-generate-panel{display:none;flex:1 1 0;min-height:0;height:auto;width:auto;border:0}
.dsh-ig-workbench-grid[data-yx-narrow="1"][data-yx-view="settings"]>.dsh-ig-generate-panel,
.dsh-ig-workbench-grid[data-yx-narrow="1"][data-yx-view="canvas"]>.dsh-ig-canvas-column,
.dsh-ig-workbench-grid[data-yx-narrow="1"][data-yx-view="history"]>.dsh-ig-recent-panel{display:flex}
/* 页签已经负责切换：两侧面板自己的标题栏和工具栏上的两个开关按钮不再需要 */
.dsh-ig-workbench-grid[data-yx-narrow="1"]>.dsh-ig-generate-panel>.dsh-ig-panel-title,
.dsh-ig-workbench-grid[data-yx-narrow="1"]>.dsh-ig-recent-panel .dsh-ig-collapse-btn,
.dsh-ig-workbench-grid[data-yx-narrow="1"] .dsh-ig-canvas-toolbar button[title="展开最近生成"],
.dsh-ig-workbench-grid[data-yx-narrow="1"] .dsh-ig-canvas-toolbar button[title="展开生成面板"],
.dsh-ig-workbench-grid[data-yx-narrow="1"] .dsh-ig-canvas-toolbar button[title="Expand recent"],
.dsh-ig-workbench-grid[data-yx-narrow="1"] .dsh-ig-canvas-toolbar button[title="Expand generate panel"]{display:none}
.yx-ms-topbar{display:flex;align-items:center;gap:10px;flex-wrap:wrap}
.yx-ms-picker{display:inline-flex;align-items:center;gap:7px;height:34px;padding:0 10px;border:1px solid var(--ig-line,#E3E6EC);border-radius:10px;background:var(--ig-bg,#fff);color:inherit;font:inherit;font-size:13.5px;cursor:pointer;max-width:100%}
.yx-ms-picker:hover,.yx-ms-picker[aria-expanded="true"]{border-color:#8FB4E8}
.yx-ms-picker b{overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.yx-ms-viewtabs{display:inline-flex;margin-left:auto;padding:3px;border-radius:10px;background:rgba(120,140,170,.14)}
.yx-ms-viewtabs button{height:28px;padding:0 14px;border:0;border-radius:8px;background:none;color:inherit;font:inherit;font-size:13px;opacity:.72;cursor:pointer}
.yx-ms-viewtabs button.is-active{background:var(--ig-bg,#fff);opacity:1;font-weight:600;color:#35588F;box-shadow:0 1px 3px rgba(40,60,100,.14)}
.yx-ms-menu-backdrop{position:fixed;inset:0;z-index:40}
.yx-ms-menu{position:absolute;z-index:41;left:10px;top:calc(100% - 4px);width:min(300px,calc(100% - 20px));max-height:min(480px,70vh);display:flex;flex-direction:column;gap:8px;padding:10px;border:1px solid var(--ig-line,#E3E6EC);border-radius:14px;background:var(--ig-bg-panel,#fff);box-shadow:0 18px 44px rgba(30,45,80,.2)}
.yx-ms-menu-scroll{flex:1 1 auto;min-height:0;overflow-y:auto;display:flex;flex-direction:column;gap:6px}

/* 物料模式下：模型在设置面板里选，工具栏上的接入状态徽标是技术信息，收起来；
   结果条上的「继续编辑 / 再次生成」操作的是被隐藏的原生表单，也收起来（面板底部有「再生成一张」） */
.dsh-ig-workbench-grid:has(>.yx-ms-library) .dsh-ig-status-badge-wrap{display:none}
.dsh-ig-workbench-grid[data-yx-mode="material"] .dsh-ig-result-strip{display:none}
/* 窄宽度下画布独占一整行，放得下文字：不退回纯图标 */
.dsh-ig-workbench-grid[data-yx-narrow="1"] .dsh-ig-canvas-toolbar.is-compact button{font-size:12px;width:auto;padding:0 9px}
.dsh-ig-workbench-grid[data-yx-narrow="1"] .dsh-ig-canvas-toolbar.is-compact button>span{display:inline}
.dsh-ig-workbench-grid[data-yx-narrow="1"] .dsh-ig-canvas-toolbar.is-compact .dsh-ig-toolbar-divider{display:block}

/* 还没生成时的画布：成品比例的虚线框 + 一句引导 */
/* 尺寸与状态放在成品框外。长条、竖版均按实际比例缩放。 */
.yx-ms-stage{width:100%;height:100%;display:flex;flex-direction:column;align-items:center;justify-content:center;cursor:default;user-select:none;min-height:0;box-sizing:border-box;container-type:size;background:var(--yx-floor,var(--ig-bg-panel,#edf1f2));color:var(--yx-ink,var(--ig-fg))}
.yx-size-proof{display:flex;flex-direction:column;align-items:center;gap:clamp(7px,3cqh,22px);justify-content:center;max-height:100%;min-height:0;width:92%;margin:0}
.yx-size-proof figcaption{width:100%;display:flex;align-items:center;justify-content:center;flex-wrap:wrap;column-gap:12px;font-size:13px;font-weight:600}
.yx-size-proof figcaption span:last-child{font-weight:400;font-variant-numeric:tabular-nums;color:var(--yx-muted,var(--ig-fg-2))}
.yx-proof-area{height:min(70cqh,var(--size-height));display:grid;place-items:center;width:100%;min-height:0;flex-shrink:1;container-type:size}
.yx-proof-sheet{box-shadow:0 1px 3px #152a3512,0 8px 18px #152a3514;position:relative}
.yx-proof-sheet svg{display:block;width:100%;height:100%;position:absolute;inset:0}
.yx-proof-note,.yx-proof-blank{display:flex;align-items:center;justify-content:center;gap:7px;font-size:12px;color:var(--yx-muted,var(--ig-fg-2))}
.yx-proof-note{flex-wrap:wrap;gap:4px 14px}
.yx-proof-note span,.yx-proof-note button,.yx-proof-dialog button{display:inline-flex;align-items:center;gap:5px}
.yx-proof-note button,.yx-proof-dialog button{color:var(--yx-accent,var(--ig-blue));background:transparent;border:none;border-radius:5px;padding:5px;font:inherit;cursor:pointer}
.yx-proof-note button:hover,.yx-proof-dialog button:hover{background:var(--yx-paper,var(--ig-soft))}
.yx-proof-dialog{width:96vw;max-width:none;max-height:96dvh;border:1px solid var(--ig-line);border-radius:12px;background:var(--yx-floor,var(--ig-bg-panel));padding:0;color:inherit;touch-action:auto}
.yx-proof-dialog::backdrop{background:#0e232f82}
.yx-proof-dialog header{background:var(--ig-bg);color:var(--ig-fg);display:flex;justify-content:space-between;align-items:center;padding:10px 18px;font-size:14px;border-bottom:1px solid var(--ig-line)}
.yx-proof-zoom{container-type:size;display:grid;place-items:center;min-height:118px}
.yx-proof-zoom>.yx-proof-area{width:94%;height:94%}
.yx-proof-dialog footer{text-align:center;font-size:12px;line-height:1.7;word-break:break-word;user-select:text;padding:12px 20px 20px;color:var(--ig-fg-2)}
.yx-proof-dialog footer b{display:block;font-size:16px;font-weight:600;color:var(--ig-fg);margin-bottom:4px}
.yx-proof-blank{flex-direction:column;text-align:center}
.yx-ms-stage .yx-ms-stage-btn{flex:none;margin:10px auto}
.yx-ms-item-icon,.yx-ms-mini{flex:none}
.yx-ms-item-icon{display:inline-flex;align-items:center;justify-content:center;min-height:19px}
:is(.yx-ms-item-icon,.yx-ms-picker,.yx-ms-mini) svg{width:16px;height:16px;stroke-width:1.65;flex:none}
.yx-ms-sheet-row[hidden]{display:none}
.yx-ms-catalog{display:flex;flex:none;gap:5px;align-items:center;border-bottom:1px solid var(--ig-line)}
.yx-ms-catalog button{flex:1;border:none;background:none;font:inherit;font-size:12px;cursor:pointer;color:var(--yx-muted,var(--ig-fg-2));padding:8px 0 10px}
.yx-ms-catalog button[aria-pressed=true]{font-weight:600;color:var(--yx-accent,var(--ig-blue));box-shadow:inset 0 -2px currentColor}
.yx-ms-catalog button span{font-size:11px;font-variant-numeric:tabular-nums}
.yx-ms-catalog~div .yx-ms-sheet-head:not(:has(button)){display:none}
.yx-ms-catalog~div .yx-ms-sheet-head b{display:none}
.yx-ms-catalog~div .yx-ms-sheet-head{justify-content:flex-end}
.yx-ms-billing-hint{font-size:11.5px;color:var(--yx-muted,var(--ig-fg-2));margin:0;line-height:1.45}
.yx-ms-types{display:flex;flex-direction:column;gap:6px}
.yx-ms-types>b{font-size:12px;padding:0 6px}
.yx-ms-version{font-size:12px;flex:none;color:var(--yx-muted,var(--ig-fg-2))}
.yx-ms-ratio{font-size:12px;line-height:1.6;color:var(--yx-warn,var(--ig-warn))}
.yx-ms-ratio summary{cursor:pointer}
.yx-ms-ratio p{margin:5px 0 0;color:var(--yx-muted,var(--ig-fg-2))}
.yx-ms-stage-btn{height:34px;padding:0 16px;border:0;border-radius:9px;background:#EAF1FB;color:#35588F;font:inherit;font-size:13px;font-weight:600;cursor:pointer}

/* 设置面板的新增部分 */
.yx-ms-restore{display:flex;flex-direction:column;gap:4px;padding:9px 11px;border-radius:10px;background:#EAF1FB;font-size:12px;line-height:1.5}
.yx-ms-chips{display:flex;flex-wrap:wrap;gap:6px}
.yx-ms-chips button{height:26px;padding:0 10px;border:1px solid var(--ig-line,#E3E6EC);border-radius:999px;background:none;color:inherit;font:inherit;font-size:12px;cursor:pointer}
.yx-ms-chips button:hover{border-color:#8FB4E8;background:#F4F8FE}
.yx-ms-field.is-flash input,.yx-ms-field.is-flash textarea{border-color:#6A9BE0;background:#EAF1FB;transition:background .3s}
.yx-ms-generate.is-cancel{background:linear-gradient(135deg,#8A93A6,#6E778B)}
.yx-ms-error small{opacity:.8}

/* ── 极简化（2026-12-09）：只留功能标签和输入框 ─────────────── */
.yx-ms-panel-scroll{gap:12px}
.yx-ms-field.is-invalid input,.yx-ms-field.is-invalid select,.yx-ms-field.is-invalid textarea{border-color:#D70015;box-shadow:0 0 0 3px rgba(215,0,21,.12)}
.yx-ms-field>input,.yx-ms-field>select{width:100%}
.yx-ms-note{display:inline-flex;margin-left:6px;color:#B26A12;cursor:help;font-style:normal}
.yx-ms-chips button.is-active{border-color:#6A9BE0;background:#EAF1FB;color:#35588F;font-weight:600}
.yx-ms-restore{align-self:flex-start;flex-direction:row;height:28px;padding:0 12px;border:0;border-radius:999px;background:#EAF1FB;color:#35588F;font:inherit;font-size:12px;cursor:pointer}
.yx-ms-fix{display:flex;gap:6px}
.yx-ms-fix input{flex:1;min-width:0;height:36px;padding:0 10px;border:1px solid var(--ig-line,#E3E6EC);border-radius:9px;background:var(--ig-bg,#fff);color:inherit;font:inherit;font-size:13px;outline:0}
.yx-ms-fix input:focus{border-color:#8FB4E8;box-shadow:0 0 0 3px rgba(143,180,232,.25)}
.yx-ms-fix button{height:36px;padding:0 14px;border:0;border-radius:9px;background:#EAF1FB;color:#35588F;font:inherit;font-size:13px;font-weight:600;cursor:pointer}
.yx-ms-fix button:disabled{opacity:.45;cursor:not-allowed}
.yx-ms-generate small{margin-left:4px;padding:1px 7px;border-radius:999px;background:rgba(255,255,255,.22);font-size:11px;font-weight:500}
/* 生成 + 超分印刷 PDF 并排：两按钮都设宽度下限，印刷列的状态长文折行在列内——
   列宽永远由弹性分配决定，不被提示长文撑开去压扁生成按钮（压扁后竖排碎片溢出重叠的实证教训）。 */
.yx-ms-actions{display:flex;gap:8px;align-items:stretch;flex-wrap:wrap}
.yx-ms-actions .yx-ms-generate{flex:1 1 170px;min-width:140px}
.yx-ms-printquick{display:flex;flex-direction:column;gap:4px;min-width:0}
.yx-ms-actions .yx-ms-printquick{flex:1 1 150px;justify-content:center}
.yx-ms-printquick-btn{height:42px;padding:0 14px;display:inline-flex;align-items:center;justify-content:center;gap:6px;border:1px solid #4F7FE8;border-radius:10px;background:#fff;color:#3D5FD6;font:inherit;font-size:13px;font-weight:600;cursor:pointer;white-space:nowrap}
.yx-ms-printquick-btn:hover:not(:disabled){background:#F2F6FF}
.yx-ms-printquick-btn:disabled{opacity:.5;cursor:not-allowed;border-color:#C3CBD9;color:#7A8598}
.yx-ms-printquick-done{height:42px;padding:0 14px;display:inline-flex;align-items:center;justify-content:center;gap:6px;border:0;border-radius:10px;background:linear-gradient(135deg,#2E9E6B,#1F8A5C);color:#fff;font:inherit;font-size:13px;font-weight:600;cursor:pointer;text-decoration:none;white-space:nowrap}
.yx-ms-printquick-done:hover{filter:brightness(1.06)}
.yx-ms-footer{gap:8px}
.yx-ms-stage{gap:12px}

/* ── 项目视觉规范、画面方案、项目主视觉（图像工作台差异化第一期） ── */
.yx-ms-project{display:flex;flex-direction:column;gap:6px;padding:9px 11px;border:1px solid var(--ig-line,#E3E6EC);border-radius:10px;background:rgba(120,140,170,.06)}
.yx-ms-project.is-empty{border-style:dashed}
.yx-ms-project p{margin:0;font-size:12px;line-height:1.5}
.yx-ms-project-head{display:flex;align-items:center;gap:6px;min-width:0}
.yx-ms-project-head b{flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font-size:12.5px}
.yx-ms-chip{flex:0 0 auto;padding:1px 7px;border-radius:999px;background:#EAF1FB;color:#35588F;font-size:11px}
.yx-ms-project-spec{display:flex;align-items:center;gap:5px;min-width:0;font-size:11.5px;opacity:.85}
.yx-ms-project-spec span{flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.yx-ms-swatch{flex:0 0 auto;width:14px;height:14px;border-radius:4px;border:1px solid rgba(0,0,0,.14);box-sizing:border-box}
.yx-ms-swatch.is-unknown{background:repeating-linear-gradient(45deg,#D5DAE3 0 3px,#fff 3px 6px)}
.yx-ms-spec-edit{display:flex;flex-direction:column;gap:8px;padding:10px 11px;border:1px solid #A8C5EE;border-radius:10px;background:#F7FAFF}
.yx-ms-row{display:flex;gap:6px}
.yx-ms-btn{height:30px;padding:0 12px;border:1px solid var(--ig-line,#E3E6EC);border-radius:8px;background:none;color:inherit;font:inherit;font-size:12.5px;cursor:pointer}
.yx-ms-btn.is-primary{border-color:#6A9BE0;background:#EAF1FB;color:#35588F;font-weight:600}
.yx-ms-btn:disabled{opacity:.45;cursor:not-allowed}
.yx-ms-check{display:flex;align-items:center;gap:7px;font-size:12.5px;cursor:pointer}
.yx-ms-check input{margin:0;width:14px;height:14px}
.yx-ms-plan{display:flex;flex-direction:column;gap:8px}
.yx-ms-keyvisual{display:flex;flex-direction:column;gap:6px;align-items:flex-start}
.yx-ms-hero{display:flex;gap:9px;align-items:flex-start}
.yx-ms-hero img{flex:0 0 auto;width:64px;height:64px;object-fit:cover;border-radius:8px;border:1px solid var(--ig-line,#E3E6EC);background:#fff}
.yx-ms-hero-body{display:flex;flex-direction:column;gap:5px;min-width:0}
.yx-ms-tag{margin:0;padding:6px 9px;border-radius:8px;background:#EEF1F6;color:#4A5568;font-size:11.5px;line-height:1.5}

/* 中等宽度（右侧栏默认宽度）：上面一行选择框，下面左边设置、右边画布，填和看在同一屏 */
.dsh-ig-workbench .dsh-ig-workbench-grid[data-yx-layout="split"]{display:grid;grid-template-columns:minmax(240px,300px) minmax(0,1fr)!important;grid-template-rows:auto minmax(0,1fr);height:0;flex:1 1 0}
.dsh-ig-workbench-grid[data-yx-layout="split"]>.yx-ms-library.is-topbar{grid-column:1 / -1;grid-row:1}
.dsh-ig-workbench-grid[data-yx-layout="split"]>.dsh-ig-generate-panel{display:flex;grid-column:1;grid-row:2;border-right:1px solid var(--ig-line,#E3E6EC)}
.dsh-ig-workbench-grid[data-yx-layout="split"]>.dsh-ig-canvas-column{display:flex;grid-column:2;grid-row:2}
.dsh-ig-workbench-grid[data-yx-layout="split"]>.dsh-ig-recent-panel{display:none;grid-column:2;grid-row:2}
.dsh-ig-workbench-grid[data-yx-layout="split"][data-yx-view="history"]>.dsh-ig-recent-panel{display:flex}
.dsh-ig-workbench-grid[data-yx-layout="split"][data-yx-view="history"]>.dsh-ig-canvas-column{display:none}
/* 两栏时画布只有四五百像素宽：工具栏保持图标，不恢复文字 */
.dsh-ig-workbench-grid[data-yx-layout="split"] .dsh-ig-canvas-toolbar.is-compact button{font-size:0;width:30px;padding:0}
.dsh-ig-workbench-grid[data-yx-layout="split"] .dsh-ig-canvas-toolbar.is-compact button>span{display:none}
.dsh-ig-workbench-grid[data-yx-layout="split"] .dsh-ig-canvas-toolbar.is-compact .dsh-ig-toolbar-divider{display:none}
/* 物料模式下，图片下方那段完整提示词对运营没有用，收起来；下载、收藏等按钮保留 */
.dsh-ig-workbench-grid[data-yx-mode="material"] .dsh-ig-result-actions>p,
.dsh-ig-workbench-grid[data-yx-mode="material"] .dsh-ig-result-meta{display:none}
${BATCH_CSS}
${STUDIO_FRAME_CSS}
`
