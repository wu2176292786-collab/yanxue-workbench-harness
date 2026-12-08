/** 图像工作台里物料库与物料面板的样式。选择器都以 yx-ms- 开头，不影响 dsh-image-gen 自己的界面。 */
export const MATERIAL_STUDIO_CSS = `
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
.yx-ms-field>span em{margin-left:auto;font-style:normal;font-size:11px;opacity:.55}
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
.yx-ms-prompt{margin:0;padding:9px;max-height:220px;overflow:auto;border-radius:8px;background:rgba(120,140,170,.1);font-size:11px;line-height:1.55;white-space:pre-wrap;word-break:break-word}
.yx-ms-footer{flex:0 0 auto;padding:10px 15px 12px;border-top:1px solid var(--ig-line,#E3E6EC);display:flex;flex-direction:column;gap:6px}
.yx-ms-generate{height:42px;display:flex;align-items:center;justify-content:center;gap:7px;border:0;border-radius:10px;background:linear-gradient(135deg,#4F7FE8,#6B5FE0);color:#fff;font:inherit;font-size:14px;font-weight:600;cursor:pointer}
.yx-ms-generate:disabled{opacity:.45;cursor:not-allowed}
.yx-ms-blocked{margin:0;font-size:12px;color:#8A4B0B}
.yx-ms-error{margin:0;padding:7px 9px;border-radius:8px;background:#FDECEC;color:#A4000F;font-size:12px;line-height:1.5}
.yx-ms-cost{margin:0;font-size:11px;line-height:1.5;opacity:.62;text-align:center}
.dsh-ig-status-dot{width:5px;height:5px;min-width:5px;max-width:5px}
.dsh-ig-status-dot.is-ready{box-shadow:0 0 0 1px rgba(16,185,129,.2)}
.dsh-ig-status-dot.is-muted{box-shadow:0 0 0 1px rgba(239,68,68,.2)}
`
