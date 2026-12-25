export const boardCss=`
.wb-main{display:flex;flex-direction:column;min-height:0;flex:1;--wb-rail:clamp(216px,18cqw,268px);--wb-canvas:color-mix(in srgb,var(--md-ground),var(--md-paper) 12%)}
.wb-main[hidden]{display:none}
.wb-main button{white-space:nowrap}
.wb-bar,.wb-strip,.wb-create,.wb-history,.wb-zoom,.wb-foot,.wb-selection{display:flex;align-items:center;gap:5px;flex:none}
.wb-bar{height:55px;padding:0 var(--pad);gap:12px;border-bottom:1px solid var(--md-line)}
.wb-bar>.dw-toggle{margin-right:0}
.wb-bar>.wb-history{padding-left:12px;border-left:1px solid var(--md-line)}
.wb-bar .wb-create{margin-left:auto;gap:7px}
.dw .wb-main .wb-flat,.wb-history button,.wb-zoom button,.wb-strip button,.wb-foot button{padding:7px;border:0;background:transparent;gap:5px}
.wb-bar .wb-create button{font-size:13px;height:34px;padding:6px 12px}
.wb-create .md-primary b{display:none}
.wb-body{flex:1;display:flex;min-height:0;position:relative}
.wb-panel{display:flex;flex-direction:column;flex:none;width:var(--wb-rail);border-right:1px solid var(--md-line);background:var(--md-paper);padding:0;gap:0;min-height:0}
.wb-panel>header{display:flex;align-items:center;gap:9px;height:50px;flex:none;padding:0 17px}
.wb-panel>header strong{font-size:15px;font-weight:650}
.wb-panel>header small{font-size:11px;letter-spacing:.04em}
.wb-panel>header button{margin-left:auto}
.wb-scroll{min-height:0;flex:1;overflow:auto;padding:0 10px;scrollbar-width:thin}
.wb-scroll>section{display:block;margin:0 0 18px;padding:0}
.wb-scroll>small{padding:10px}
.wb-section{display:flex;align-items:center;justify-content:space-between;font-size:12px;color:var(--md-muted);margin:5px 8px 6px}
.wb-section>b{font-weight:500}
.wb-section span{font-variant-numeric:tabular-nums}
.dw .wb-entry{justify-content:flex-start;width:100%;gap:10px;padding:10px 8px;margin:0 0 3px;text-align:left;background:transparent;border-color:transparent;position:relative;min-width:0;display:flex}
.dw .wb-entry[aria-pressed=true]{background:var(--dw-tint);border:1px solid color-mix(in srgb,var(--md-accent),transparent 62%)}
.wb-entry>span:first-child{flex:none;display:grid;place-items:center;width:38px;height:44px;overflow:hidden}
.wb-entry>span:nth-child(2){min-width:0;display:grid;gap:4px}
.wb-entry b,.wb-entry small{display:block;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.wb-entry b{font-size:13px;font-weight:550}
.wb-entry small{font-size:11px;font-weight:400}
.wb-panel .wb-new,.wb-panel .wb-restore{color:var(--md-accent);font-size:13px;background:transparent;min-height:39px}
.wb-panel .wb-new{margin:12px 14px;border-style:dashed;border-color:color-mix(in srgb,var(--md-accent),transparent 55%)}
.wb-panel .wb-restore{width:100%;border:0}
.wb-center{display:flex;min-width:0;flex-direction:column;flex:1}
.wb-strip{padding:0 var(--pad);gap:4px;height:46px;border-bottom:1px solid var(--md-line)}
.wb-strip button{font-size:12px;color:inherit;flex:none;padding:7px 9px}
.wb-strip button[aria-pressed=true]{background:var(--dw-tint);color:var(--md-accent)}
.wb-strip small{overflow:hidden;text-overflow:ellipsis;white-space:nowrap;margin:0 0 0 10px}
.wb-strip>small{margin-left:auto}
.wb-selection{margin-left:5px;padding-left:5px;border-left:1px solid var(--md-line);min-width:0;flex:1}
.wb-selection small{margin-right:auto}
.wb-selection button:first-of-type{margin-left:auto}
.wb-viewport{position:relative;display:flex;flex-direction:column;min-width:0;min-height:0;flex:1;isolation:isolate;background:var(--wb-canvas)}
.wb-stage{position:absolute;inset:0;overflow:hidden;touch-action:none;user-select:none;-webkit-user-select:none;background-image:radial-gradient(color-mix(in srgb,var(--md-muted),transparent 77%) .7px,transparent .9px);background-size:19px 19px;cursor:grab;overscroll-behavior:none;isolation:isolate}
.wb-stage:focus-visible{outline-offset:-2px}
.wb-stage[data-hand=true] .wb-node{cursor:grab}
.wb-stage[data-grab=true],.wb-stage[data-grab=true] .wb-node{cursor:grabbing}
.wb-node{border-radius:0;position:absolute;top:0;left:0;cursor:move;box-shadow:0 1px 3px #1b30311d,0 6px 18px #1b303111,0 0 0 1px #0d354513;background:#fff}
.wb-node[data-type=text]{background:transparent;box-shadow:none}
.wb-node:hover,.wb-node:focus-visible{outline:1px solid var(--md-accent);outline-offset:2px}
.wb-node[aria-pressed=true]{outline:2px solid var(--md-accent);outline-offset:2px}
.wb-node[aria-pressed=true] .wb-tag{color:var(--md-accent)}
.wb-art{display:block;pointer-events:none;user-select:none;overflow:hidden;max-height:100%;max-width:100%}
.wb-tag{display:flex;align-items:center;white-space:nowrap;gap:6px;font-size:12px;line-height:1.4;position:absolute;left:0;right:0;bottom:100%;padding-bottom:9px;font-weight:450}
.wb-tag b{font-weight:600;overflow:hidden;text-overflow:ellipsis}
.wb-tag span{font-size:11px;color:var(--md-muted);margin-left:auto;font-variant-numeric:tabular-nums}
.wb-tag i{width:14px;height:14px;flex:none;border-radius:4px;background:var(--md-paper);border:1px solid var(--md-line);display:grid;place-items:center}
.wb-tag i[data-check=true]{background:#00796e;color:white;border-color:#00796e}
.wb-handle{width:13px;height:13px;background:var(--md-paper);border:2px solid var(--md-accent);position:absolute;right:-9px;bottom:-9px;border-radius:3px;cursor:nwse-resize}
.wb-handle:after{content:"";position:absolute;inset:-7px}
.wb-drop{pointer-events:none;position:absolute;inset:10px;display:grid;place-content:center;background:color-mix(in srgb,var(--dw-tint),transparent 10%);border:2px dashed var(--md-accent);font-size:16px;color:var(--md-accent);border-radius:14px;z-index:5}
.wb-zoom{position:absolute;right:10px;bottom:-39px;gap:0;height:37px}
.wb-zoom>span{height:18px;width:1px;background:var(--md-line);margin:0 4px}
.wb-zoom button:nth-child(2){font-variant-numeric:tabular-nums;font-size:12px;min-width:54px}
.wb-empty{position:absolute;inset:0 0 44px;display:grid;place-content:center;justify-items:center;text-align:center;pointer-events:none;padding:10px}
.wb-empty>svg{color:var(--md-accent);stroke-width:1.5}
.wb-empty>h2{margin:12px 0 4px;font-size:21px}
.wb-empty>p{color:var(--md-muted);margin:0 0 16px}
.wb-empty>div{display:flex;gap:10px;pointer-events:auto}
.wb-foot{border-top:1px solid var(--md-line);height:40px;gap:7px;color:var(--md-muted);font-size:12px;padding:0 var(--pad)}
.wb-foot>span{margin:0 12px;padding-left:14px;border-left:1px solid var(--md-line)}
.wb-foot button{margin-left:auto;font-size:12px}
.dw .wb-foot{padding-right:224px}
.wb-main dialog .dw-body{gap:16px}
.dw .wb-size{width:min(920px,95vw)}
.wb-size .dw-body{display:block;padding:0}
.wb-size form{display:grid;grid-template-columns:1.03fr 1fr;align-items:stretch;min-height:460px}
.wb-cover{min-width:0;display:flex;flex-direction:column;gap:12px;align-items:center;background:radial-gradient(var(--md-dot) .7px,transparent .9px) 0 0/18px 18px,var(--wb-canvas);padding:24px}
.wb-proof{width:100%;display:grid;place-items:center;min-height:255px;flex:1;container-type:size;grid-template-columns:minmax(0,1fr);grid-template-rows:minmax(0,1fr);padding:0}
.wb-mock{max-width:100%;max-height:100%;box-shadow:0 5px 18px #14374418,0 0 0 1px #17384017;overflow:hidden;touch-action:none}
.wb-mock[data-movable=true]{cursor:grab}
.wb-mock[data-movable=true]:active{cursor:grabbing}
.wb-cover strong{font-size:13px;font-variant-numeric:tabular-nums}
.dw .wb-cover small{font-size:12px;color:inherit;opacity:.75;text-align:center;min-height:18px}
.wb-fields{display:flex;flex-direction:column;min-width:0;padding:24px;gap:16px}
.wb-fields .wb-field,.wb-fields label{display:grid;align-content:start;gap:7px;font-weight:550;font-size:13px;min-width:0}
.wb-fields input,.wb-fields select{width:100%;height:37px;min-width:0;font-size:14px;font-weight:400;font-variant-numeric:tabular-nums}
.wb-fields .wb-field>b{font-weight:550}
.wb-fields .wb-field:has(.wb-colors){margin-top:0}
.wb-choices,.wb-colors,.wb-actions{display:flex;gap:6px;flex-wrap:wrap;align-items:center}
.wb-choices>button{font-size:12px;flex:1 0 auto;padding:7px 9px}
.wb-choices.wb-sizes{padding-top:4px}
.wb-choices.wb-sizes>button{flex:none;font-variant-numeric:tabular-nums;padding:5px 9px}
.wb-dims{display:grid;grid-template-columns:minmax(0,1fr) auto minmax(0,1fr) auto minmax(88px,1.15fr);align-items:end;gap:5px}
.wb-dims button{padding:0;width:29px;height:37px;border:0}
.wb-dims input::-webkit-inner-spin-button{appearance:none}
.wb-dims input{appearance:textfield}
.wb-fields small{line-height:1.6}
.dw .wb-fields .wb-dims+small{margin-top:-8px}
.dw .wb-main .wb-colors{gap:12px;padding:4px 2px}
.dw .wb-main .wb-colors button,.dw .wb-main .wb-colors input{border-radius:50%;width:24px;height:24px;box-shadow:inset 0 0 0 1px #1e334a21;border:0;padding:0;cursor:pointer}
.dw .wb-colors button[aria-pressed=true]{outline:2px solid var(--md-accent);outline-offset:3px}
.dw .wb-main .wb-colors input{appearance:none;overflow:hidden;background:conic-gradient(#d54345,#fcab39,#efe55b,#30bf88,#3685cb,#8d6ad4,#d54345)}
.dw .wb-colors input::-webkit-color-swatch-wrapper{padding:6px}
.dw .wb-colors input::-webkit-color-swatch{border:1px solid white;border-radius:50%}
.wb-main .wb-actions{justify-content:flex-end;gap:9px;margin-top:auto}
.wb-main .wb-actions>button{padding:9px 14px}
.wb-note textarea{width:100%;box-sizing:border-box;padding:12px;background:var(--md-paper);border:1px solid var(--md-line);color:inherit;font:inherit;resize:vertical}
.dw .wb-library{width:min(640px,94vw)}
.wb-upload{cursor:pointer;border:1px dashed color-mix(in srgb,var(--md-accent),transparent 45%);padding:21px 10px;text-align:center;display:grid;justify-items:center;gap:5px;position:relative;border-radius:10px;background:color-mix(in srgb,var(--dw-tint),transparent 55%);color:var(--md-accent)}
.wb-upload input{inset:0;width:100%;height:100%;position:absolute;opacity:0;cursor:pointer}
.wb-upload:focus-within{outline:2px solid var(--md-accent)}
.wb-search{display:flex;gap:8px;padding-left:12px;border-radius:8px;border:1px solid var(--md-line);align-items:center}
.wb-search input{border:0;flex:1;min-width:0}
.wb-shelf{max-height:36dvh;overflow:auto;display:grid;gap:18px}
.wb-shelf>section>div{display:grid;grid-template-columns:repeat(auto-fill,minmax(110px,1fr));gap:9px}
.wb-shelf strong{display:flex;gap:7px;align-items:center;margin-bottom:8px;font-size:13px}
.wb-shelf button{display:grid;padding:6px;position:relative;gap:4px;text-align:left;grid-template-columns:minmax(0,1fr);justify-content:stretch;white-space:normal}
.wb-shelf button>span{height:88px}
.wb-shelf button>b{font-weight:500;font-size:12px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.wb-shelf button>i{color:white;padding:3px;border-radius:4px;background:#00796e;position:absolute;right:6px;top:6px;display:grid}
.dw .wb-compare{width:min(1290px,96vw)}
.wb-comparison{display:grid;grid-template-columns:repeat(var(--count),minmax(0,1fr));gap:22px;min-width:0}
.wb-comparison article{min-width:0;display:flex;flex-direction:column;gap:10px}
.wb-comparison article>div{display:flex;gap:8px;align-items:center}
.wb-comparison article>div b{border-radius:5px;padding:2px 7px;font-size:13px;color:var(--md-accent);background:var(--dw-tint)}
.wb-comparison strong{overflow:hidden;white-space:nowrap;text-overflow:ellipsis}
.wb-comparison figure{margin:0;height:min(50dvh,510px);display:grid;grid-template-rows:minmax(0,1fr);grid-template-columns:minmax(0,1fr);padding:13px;background:var(--md-soft);border-radius:7px}
.wb-comparison button{padding:9px;color:var(--md-accent)}
.wb-main .wb-shade{position:absolute;inset:0;z-index:9;background:#0a283848;border:none;border-radius:0}
@container (max-width:1060px){
  .dw .wb-bar,.wb-bar .wb-create{gap:5px}
  .dw .wb-bar>.wb-history{padding-left:4px;gap:0}
  .dw .wb-bar button{padding:7px 8px;font-size:12px}
  .wb-selection button>span{display:none}
  .wb-strip button{font-size:12px;padding:7px}
  .wb-main .wb-foot small{display:none}
  .dw .wb-main .wb-strip>small{font-size:11px}
}
@container (max-width:849.98px){
  .dw .wb-main .wb-panel{position:absolute;left:0;top:0;bottom:0;width:min(268px,86cqw);z-index:10;box-shadow:4px 0 14px #00163316}
  .wb-main .wb-create button:not(.md-primary) span{display:none}
  .wb-bar .dw-toggle svg{display:none}
  .dw .wb-bar button{padding:7px 6px}
  .dw .wb-foot{padding-inline:12px 206px}
  .dw .wb-strip button{gap:5px}
  .dw .wb-bar{height:48px}
}
@container (max-width:655px){
  .dw:has(.wb-main:not([hidden])) .md-head .dp-picker{max-width:100%;flex:1 1 auto}
  .wb-main .wb-strip>small{display:none}
  .wb-main .wb-strip .wb-selection button>span{display:none}
  .wb-main .wb-strip:has(.wb-selection) button>span{display:none}
  .dw .wb-bar{padding:0 8px;display:grid;grid-template-columns:auto 1fr auto;height:auto;row-gap:3px;column-gap:5px;padding-block:5px}
  .wb-bar>.dw-toggle{justify-self:start}
  .wb-bar>.wb-create{grid-column:1/-1;width:100%;justify-content:space-between}
  .dw .wb-bar .wb-create button{flex:1;display:flex;align-items:center;gap:4px;height:32px}
  .wb-main .wb-create button:not(.md-primary) span{display:inline}
  .wb-main .wb-create button svg{width:14px}
  .wb-main .wb-create .md-primary>span{display:none}
  .wb-main .wb-create .md-primary>b{display:block;font-weight:500}
  .dw .wb-main .wb-strip{gap:1px;padding:0 6px;height:42px}
  .wb-selection{margin-left:1px;padding-left:2px;gap:0}
  .wb-selection small{margin-left:5px}
  .dw .wb-main .wb-selection button{padding:6px}
  .wb-main .wb-foot>span,.wb-main .wb-foot>button{display:none}
  .dw .wb-main .wb-foot{padding-right:182px;white-space:nowrap;font-size:11px}
  .dw .wb-zoom{right:2px;gap:0}
  .wb-main .wb-tag b{font-size:10px}
  .wb-main .wb-tag span{display:none}
  .wb-main .wb-tag{padding-bottom:4px;gap:4px}
}
@container (max-width:365px){
  .wb-main .wb-create button:not(.md-primary) span{display:none}
  .wb-main .wb-create button.md-primary>span{display:block}
  .wb-main .wb-create button.md-primary>b{display:none}
  .dw .wb-main .wb-strip button{padding:5px}
  .dw .wb-main .wb-selection small{display:none}
  .dw .wb-foot button{padding:5px}
  .wb-main .wb-zoom button{padding:5px}
}
@media(max-width:760px){
  .wb-size form{grid-template-columns:minmax(0,1fr);min-height:0}
  .wb-size .wb-cover{padding:12px;gap:6px}
  .wb-proof{min-height:clamp(100px,21dvh,196px)}
  .wb-fields{padding:14px;gap:11px}
  .dw .wb-size .dw-body{padding:0}
  .dw .wb-dims{gap:2px;grid-template-columns:minmax(0,1fr) 22px minmax(0,1fr) 22px minmax(72px,1.15fr)}
  .dw .wb-dims input,.dw .wb-dims button,.dw .wb-dims select{padding-inline:5px;font-size:12px}
  .dw .wb-main .wb-colors{gap:8px}
  .wb-choices>button{padding:6px;font-size:11px}
  .wb-main .wb-actions{gap:5px}
  .wb-main .wb-actions>button{padding:7px 10px;font-size:12px}
  .wb-comparison{grid-template-columns:repeat(2,minmax(0,1fr));gap:10px}
  .wb-comparison figure{height:26dvh;padding:5px}
  .wb-comparison button{padding-inline:3px;font-size:11px}
  .wb-comparison strong{font-size:12px}
  .wb-comparison small{font-size:10px}
}

.wb-main .wb-library .dw-body,.wb-main .wb-note .dw-body,.wb-main .wb-copy .dw-body,.wb-main .wb-compare .dw-body{display:grid;grid-template-columns:minmax(0,1fr);gap:15px}
.dw .wb-main label.wb-search{display:flex;align-items:center}
.wb-copy-proof{display:grid;grid-template-columns:minmax(0,1fr);grid-template-rows:minmax(0,1fr);overflow:hidden;place-items:center;max-height:46dvh;min-height:120px;background:var(--wb-canvas);padding:12px 16px}
.wb-copy-proof .md-art{max-height:42dvh;width:auto;max-width:100%;height:100%;background:none}

.dw .wb-order{width:min(420px,92vw)}
.wb-main .wb-order .dw-body{display:grid;gap:12px}
.wb-order-actions{display:flex;gap:8px}
.wb-order-actions button{flex:1;white-space:normal}
`
