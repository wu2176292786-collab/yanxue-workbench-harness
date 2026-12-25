/** 原图像插件保留自己的导航、工具和画布事件。设计台挂载时才扩展到主区域。 */
export const STUDIO_FRAME_CSS = `
.yx-studio-frame{
  --yx-ink:#19343e;--yx-muted:#5b717b;--yx-line:#dfe7e9;--yx-paper:#fff;
  --yx-soft:#f3f6f6;--yx-floor:#edf1f2;--yx-tint:#e4f3f0;--yx-accent:#006f65;--yx-warn:#8b5518;
  color:var(--yx-ink);background:var(--yx-paper);font:14px/1.5 "PingFang SC","Microsoft YaHei",system-ui,sans-serif;color-scheme:light
}
.yx-studio-frame[data-night=true]{
  --yx-ink:#e7f3f5;--yx-muted:#a4b7c0;--yx-line:#344851;--yx-paper:#182830;--yx-soft:#22363f;
  --yx-floor:#101c22;--yx-tint:#18423f;--yx-accent:#79d9ca;--yx-warn:#fbbe81;color-scheme:dark
}
.yx-studio-main{
  --dsw-alias-bg-layer-1:var(--yx-paper);--dsw-alias-bg-layer-2:var(--yx-soft);
  --dsw-alias-label-primary:var(--yx-ink);--dsw-alias-label-secondary:var(--yx-muted);
  --dsw-alias-border-l2:var(--yx-line);--dsw-alias-brand-primary:var(--yx-accent);
  --dsw-alias-brand-primary-new-colorprimary-new-color:var(--yx-accent);
  flex:1;min-height:0;min-width:0;position:relative;container-type:inline-size
}
.yx-studio-main .yx-ms-open-desk{display:none}
.yx-studio-path{display:flex;align-items:center;gap:14px;position:absolute;top:0;left:16px;height:55px;z-index:3;white-space:nowrap}
.yx-studio-path button{color:var(--yx-muted);display:flex;align-items:center;padding:7px 8px;gap:6px;border:none;border-radius:6px;font:inherit;font-size:13px;background:none;cursor:pointer}
.yx-studio-path button:hover{background:var(--yx-soft);color:var(--yx-accent)}
.yx-studio-path b{line-height:21px;border-left:1px solid var(--yx-line);padding-left:18px;font-size:16px;font-weight:650}
.yx-studio-main .dsh-ig-studio-tabs-bar{box-sizing:border-box;padding:0 18px 0 254px;min-height:56px;justify-content:flex-start;gap:8px;overflow-x:auto;scrollbar-width:thin}
.yx-studio-main .dsh-ig-studio-tab-btn{font:inherit;font-size:14px;padding:0 10px;height:55px;white-space:nowrap;min-width:max-content;justify-content:center;box-sizing:border-box;border-radius:0;color:var(--yx-muted)}
.yx-studio-main .dsh-ig-studio-tab-btn:hover{color:var(--yx-accent);background:var(--yx-soft)}
.yx-studio-main .dsh-ig-studio-tab-btn.is-active{background:transparent;color:var(--yx-accent);box-shadow:inset 0 -2px var(--yx-accent);font-weight:600}
.yx-studio-main .dsh-ig-gallery-page-body.is-workbench,.yx-studio-main .dsh-ig-page-in-sidebar .dsh-ig-workbench{height:100%;min-height:0;overflow:hidden;padding:0}
.yx-studio-main .dsh-ig-workbench-grid{border:0;box-shadow:none;border-radius:0;--rail:clamp(216px,18.5cqw,264px);--form:clamp(292px,24cqw,348px)}
.yx-studio-main .dsh-ig-workbench-grid[data-yx-layout=wide]:has(>.yx-ms-library.is-collapsed){--rail:46px}
.yx-studio-main .dsh-ig-workbench-grid[data-yx-layout=wide]:has(>.yx-ms-library){grid-template-columns:var(--rail) minmax(144px,174px) minmax(0,1fr) var(--form)}
.yx-studio-main .dsh-ig-workbench-grid.is-sidebar-collapsed[data-yx-layout=wide]:has(>.yx-ms-library){grid-template-columns:var(--rail) minmax(0,1fr) var(--form)}
.yx-studio-main .dsh-ig-workbench-grid.is-generate-collapsed[data-yx-layout=wide]:has(>.yx-ms-library){grid-template-columns:var(--rail) minmax(144px,174px) minmax(0,1fr)}
.yx-studio-main .dsh-ig-workbench-grid.is-sidebar-collapsed.is-generate-collapsed[data-yx-layout=wide]:has(>.yx-ms-library){grid-template-columns:var(--rail) minmax(0,1fr)}
.yx-studio-main .dsh-ig-canvas-toolbar,.yx-studio-main .dsh-ig-panel-title{box-sizing:border-box;background:var(--yx-paper);height:48px;flex:0 0 48px}
.yx-studio-main .dsh-ig-canvas-toolbar button:not(:hover):not([aria-pressed=true]){background:transparent;border-color:transparent;color:var(--yx-muted);box-shadow:none}
.yx-studio-main .dsh-ig-canvas-toolbar button:is(:hover,[aria-pressed=true]){background:var(--yx-tint);color:var(--yx-accent);border-color:transparent;box-shadow:none}
.yx-studio-main .dsh-ig-canvas-column:has(.yx-ms-stage){background:var(--yx-floor)}
.yx-studio-main .dsh-ig-canvas:has(>.yx-ms-stage){background:var(--yx-floor);padding:10px}
/* 未出图时原生缩放只操作空画布，尺寸示意使用自己的放大入口。 */
.yx-studio-main .dsh-ig-canvas-column:has(.yx-ms-stage) .dsh-ig-canvas-toolbar-center>button:first-child~*{display:none}
.yx-studio-main .dsh-ig-canvas-column:has(.yx-ms-stage) .dsh-ig-canvas-toolbar-center button:first-child{width:auto;font-size:12px;display:inline-flex;align-items:center;gap:6px;padding:0 8px}
.yx-studio-main .dsh-ig-canvas-column:has(.yx-ms-stage) .dsh-ig-canvas-toolbar-center button:first-child span{display:inline}
.yx-studio-main .dsh-ig-generate-panel{min-width:0;background:var(--yx-paper)}
.yx-studio-main .yx-ms-field.is-flash:not(.is-invalid) :is(input,textarea){border-color:var(--yx-line)}
.yx-studio-main .yx-ms-field.is-flash:not(.is-invalid) :is(input,textarea):focus{border-color:var(--yx-accent)}
.yx-studio-main .yx-ms-sheet-actions button.yx-ms-link{font-size:11px}
.yx-studio-main .yx-ms-sheet-status .yx-ms-link{font-weight:600}
.yx-studio-main .dsh-ig-panel-title{font-size:14px}
.yx-studio-main .yx-ms-library{background:var(--yx-paper);padding:0 10px 12px;gap:10px;max-height:none}
.yx-studio-main .yx-ms-library.is-collapsed{padding:10px 5px}
.yx-studio-main .yx-ms-library.is-topbar{padding:8px 10px}
.yx-studio-main .yx-ms-library-head{font-size:14px;height:48px;flex:none;padding:0 5px}
.yx-studio-main .yx-ms-search{background:var(--yx-soft);border-radius:7px;border-color:transparent;flex:none;height:34px;opacity:1;color:var(--yx-muted)}
.yx-studio-main .yx-ms-search:focus-within{border-color:var(--yx-accent);box-shadow:none}
.yx-studio-main .yx-ms-search input{background:transparent;color:var(--yx-ink)}
.yx-studio-main .yx-ms-library-scroll,.yx-studio-main .yx-ms-panel-scroll{scrollbar-width:thin;scrollbar-color:var(--yx-line) transparent;overscroll-behavior:contain}
.yx-studio-main .yx-ms-sheet{border:0;padding:0}
.yx-studio-main .yx-ms-sheet-row{gap:1px;border-radius:7px;min-height:54px;padding:4px;box-sizing:border-box}
.yx-studio-main .yx-ms-sheet-row:hover{background:var(--yx-soft)}
.yx-studio-main .yx-ms-sheet-row.is-active,.yx-studio-main .yx-ms-item.is-active,.yx-studio-main .yx-ms-mini.is-active{background:var(--yx-tint);color:var(--yx-accent);outline:none}
.yx-studio-main .yx-ms-sheet-open{flex:1 1 78px;min-width:0;align-items:flex-start;padding:5px 1px}
.yx-studio-main .yx-ms-sheet-text{gap:2px}
.yx-studio-main .yx-ms-sheet-text small{opacity:1;color:var(--yx-muted);font-size:11.5px;line-height:1.42}
.yx-studio-main .yx-ms-sheet-text .yx-ms-sheet-check[data-level=warn]{color:var(--yx-warn)}
.yx-studio-main .yx-ms-item-name{font-weight:550;letter-spacing:0}
.yx-studio-main .yx-ms-sheet-text .yx-ms-item-name{white-space:normal;line-height:1.55;overflow-wrap:anywhere}
.yx-studio-main .yx-ms-item-icon{color:var(--yx-muted)}
.yx-studio-main .yx-ms-sheet-row.is-active .yx-ms-item-icon{color:var(--yx-accent)}
.yx-studio-main .yx-ms-sheet-actions{flex-direction:column;max-width:50px}
.yx-studio-main .yx-ms-sheet-actions .yx-ms-icon-btn{height:26px;width:25px;color:var(--yx-muted);opacity:1}
.yx-studio-main .yx-ms-sheet-actions .yx-ms-icon-btn:last-child:hover{color:#ba4130}
.yx-studio-main .yx-b-check{width:22px}
.yx-studio-main .yx-b-check input{width:14px;height:14px;accent-color:var(--yx-accent)}
.yx-studio-main .yx-ms-chip[data-tone]{padding:0;background:transparent;border-radius:0;font-size:11px;color:var(--yx-muted);white-space:normal}
.yx-studio-main .yx-ms-chip[data-tone]::before{content:"";display:inline-block;vertical-align:2px;width:5px;height:5px;border-radius:50%;background:currentColor;margin-right:5px}
.yx-studio-main .yx-ms-chip[data-tone=warn]{color:var(--yx-warn)}
.yx-studio-main .yx-ms-chip:is([data-tone=ok],[data-tone=go]){color:var(--yx-accent)}
.yx-studio-main .yx-ms-custom{border-radius:7px;padding:7px;color:var(--yx-ink);justify-content:center;flex:none}
.yx-studio-main .yx-ms-custom-plus{background:transparent;color:var(--yx-accent);width:18px;height:20px}
.yx-studio-main .yx-ms-custom:hover,.yx-studio-main .yx-ms-custom.is-active{background:var(--yx-soft);border-color:var(--yx-line)}
.yx-studio-main .yx-ms-panel-scroll{gap:16px;padding:16px 17px}
.yx-studio-main .yx-ms-project{flex:none;border:0;border-radius:0;padding:0 0 13px;background:none;border-bottom:1px solid var(--yx-line)}
.yx-studio-main .yx-ms-project-spec,.yx-studio-main .yx-ms-hint{opacity:1;color:var(--yx-muted);font-size:12px}
.yx-studio-main .yx-ms-field{gap:6px}
.yx-studio-main .yx-ms-field>span{opacity:1;font-size:13px;font-weight:550}
.yx-studio-main .yx-ms-field :is(input,textarea,select){font:inherit;border-radius:7px;min-width:0;padding-inline:10px;color:var(--yx-ink);background-color:var(--yx-paper)}
.yx-studio-main .yx-ms-field :is(input,select){height:36px}
.yx-studio-main .yx-ms-field:not(.is-invalid) :is(input,textarea,select):focus{border-color:var(--yx-accent);box-shadow:0 0 0 2px var(--yx-tint)}
.yx-studio-main .yx-ms-chips button.is-active,.yx-studio-main .yx-ms-viewtabs button.is-active{background:var(--yx-tint);border-color:var(--yx-accent);color:var(--yx-accent)}
.yx-studio-main .yx-ms-link{color:var(--yx-accent)}
.yx-studio-main .yx-ms-footer{padding:12px 16px 15px;gap:10px;overflow-y:auto;max-height:46%;box-sizing:border-box}
.yx-studio-main .yx-ms-sheet-status{color:var(--yx-muted);opacity:1}
.yx-studio-main .yx-ms-footer .yx-ms-generate{color:white;background:#00776b;border-radius:7px;min-height:42px;font-size:14px;gap:12px}
.yx-studio-main .yx-ms-footer .yx-ms-generate:not(:disabled):hover{background:#00665c}
.yx-studio-main .yx-ms-footer .yx-ms-generate.is-cancel{background:#52656d}
.yx-studio-main .yx-ms-generate small{margin:0;padding:0 0 0 12px;border-radius:0;border-left:1px solid #ffffff66;background:none;font-size:12px}
.yx-studio-main .yx-ms-printquick-btn{border-color:var(--yx-line);color:var(--yx-ink);background:var(--yx-paper);border-radius:7px}
.yx-studio-main .yx-ms-printquick-btn:disabled{color:var(--yx-muted);opacity:.7}
.yx-studio-main :is(button,summary):focus-visible{outline:2px solid var(--yx-accent);outline-offset:-2px}
@media(hover:hover) and (pointer:fine){
  .yx-studio-main .yx-ms-sheet-row:not(:hover,:focus-within) .yx-ms-sheet-actions .yx-ms-icon-btn:last-child{opacity:0;pointer-events:none}
}
@container(max-width:780px){
  .yx-studio-path{left:7px;gap:7px}
  .yx-studio-path button span,.yx-studio-main .dsh-ig-studio-tab-btn svg{display:none}
  .yx-studio-path b{font-size:14px;padding-left:10px}
  .yx-studio-main .dsh-ig-studio-tabs-bar{padding:0 6px 0 146px;gap:3px}
  .yx-studio-main .dsh-ig-studio-tab-btn{padding:0 8px;font-size:13px}
}
@container(max-width:420px){
  .yx-studio-path b{display:none}
  .yx-studio-main .dsh-ig-studio-tabs-bar{padding-left:51px;gap:2px;justify-content:space-evenly}
}
`
