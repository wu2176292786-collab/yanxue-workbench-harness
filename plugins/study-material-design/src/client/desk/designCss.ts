export const designCss = `
.md-design{container-type:inline-size;display:flex;flex-direction:column;flex:1;min-height:0}
.md-design :is(button,input,select){box-sizing:border-box;font:inherit;padding:7px 10px;max-width:100%;border:1px solid var(--md-line);background:var(--md-paper);color:inherit;border-radius:8px}
.md-design button,.md-design select,.md-design summary{cursor:pointer}
.md-design button:disabled{opacity:.55;cursor:default}
.md-design button:enabled:hover,.md-design [aria-pressed=true]{color:var(--md-accent);border-color:var(--md-accent)}
.md-design .md-primary,.md-design .md-primary:enabled:hover{background:#245bea;color:white;border-color:#245bea;display:flex;align-items:center;gap:5px;justify-content:center}
.md-design small{display:block;color:var(--md-muted);font-size:12px}
.md-design [role=alert]{color:#c13a36}
.md-tools{display:flex;align-items:center;flex-wrap:wrap;gap:10px;padding:10px 0}
.md-tools strong{margin-right:auto;font-size:17px}
.md-inspector label,.md-inspector details{display:grid;gap:6px;min-width:0}
.md-inspector input,.md-inspector select{width:100%}
.md-art-grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(min(100%,212px),1fr));gap:18px}
.md-art-grid button{display:grid;gap:12px;text-align:left;padding:12px;grid-template-rows:1fr auto;grid-template-columns:minmax(0,1fr)}
.md-art-grid [data-format=banner]{grid-column:1/-1;order:1}
.md-art-grid[data-primary=true] [aria-pressed=true]{order:-1}
.md-art-grid[data-primary=true] button{align-self:start}
@container (min-width:980px){
.md-art-grid[data-primary=true] [aria-pressed=true]:not([data-format=banner]){grid-column:span 2;grid-row:span 2}
}
.md-thumbs[data-format=banner]{grid-template-columns:1fr}
.md-line,.md-art-tools{display:flex;align-items:center;gap:6px}
.md-design .md-line button,.md-art-tools button{display:flex;align-items:center;justify-content:center;padding:6px;gap:5px;font-size:12px;white-space:nowrap}
.md-design .md-line>label,.md-design .md-line>select,.md-inspector .md-line button{flex:1;min-width:0}
.md-design button[aria-pressed=true]{background:#2567fc0d;box-shadow:0 0 0 1px var(--md-accent)}
.md-work>aside,.md-inspector{display:grid;align-content:start;overflow:auto;gap:10px;font-size:13px;grid-template-columns:minmax(0,1fr)}

.md-inspector :is(input,select),.md-templates select{padding:7px 8px;height:34px}
.md-inspector label{gap:4px}
.md-inspector label>textarea{box-sizing:border-box;width:100%;resize:vertical;font:inherit;padding:7px 8px;border:1px solid var(--md-line);background:var(--md-paper);color:inherit;border-radius:8px}
.md-inspector .md-tabs{display:grid;grid-template-columns:repeat(4,minmax(0,1fr));gap:3px}
.md-inspector .md-tabs button{padding:6px 3px}
.md-properties,.md-templates{display:grid;gap:9px;min-width:0;border:0;border-top:1px solid var(--md-line);padding:10px 0 0;margin:0}
.md-properties legend{font-weight:bold;color:var(--md-accent);padding:0 6px 0 0}
.md-properties .md-line button{padding:5px}
.md-save{display:grid;gap:4px;text-align:center;position:sticky;bottom:-14px;z-index:1;background:var(--md-paper);padding:8px 0 12px}
.md-thumbs{display:grid;grid-template-columns:1fr 1fr;gap:10px;min-width:0}
.md-thumbs>div{min-width:0}
.md-thumbs>div>button{width:100%;padding:2px;overflow:hidden;border-radius:6px}
.md-thumbs .md-line{justify-content:space-between;font-size:12px;gap:0}
.md-thumbs .md-line button{border:none;padding:4px}
.md-artboard{display:grid;min-width:0;grid-template-columns:minmax(0,1fr);grid-template-rows:auto auto minmax(0,1fr) auto;gap:8px;text-align:center;padding-bottom:12px;min-height:0}
.md-art-tools{background:var(--md-paper);border-bottom:1px solid var(--md-line);padding:10px;justify-content:center;flex-wrap:wrap}
.md-art-tools>button:first-child{margin-right:auto}
.md-art-tools>button:last-child{margin-left:auto}
.md-stage{overflow:auto;display:flex;container-type:size;padding:12px}
.md-art{display:block;position:relative;isolation:isolate;overflow:hidden;margin:auto;width:100%;background:white}
.md-artboard .md-art{box-shadow:0 0 0 1px var(--md-accent),0 8px 24px #132a6124}
.md-design>.md-tools{padding:8px 16px;background:var(--md-paper);border-bottom:1px solid var(--md-line);font-size:13px;gap:7px}
.md-next{background:var(--md-soft);display:flex;align-items:center;gap:12px;padding:10px 16px;flex-wrap:wrap;border-bottom:1px solid var(--md-line)}
.md-next b,.md-direction summary{color:var(--md-accent)}
.md-next-actions{display:flex;margin-left:auto;gap:6px}
.md-tasks{width:min(92vw,540px);background:var(--md-paper);border:1px solid var(--md-line);border-radius:14px;color:inherit}
.md-tasks::backdrop{background:#0b1c4359}
.md-tasks section{display:grid;gap:6px;margin:8px 0 16px}
.md-tasks section button{display:flex;justify-content:space-between;align-items:center;text-align:left;gap:12px}
.md-tasks section small{flex:none}

.md-direction{margin-bottom:12px;font-size:13px}
.md-actions strong{font-size:15px;margin-right:12px}
.md-create{display:flex;gap:6px;align-items:center;margin-left:auto}
.md-create select{max-width:155px;min-width:0;text-overflow:ellipsis}
.md-create button{flex:none}
.md-work{--left:clamp(210px,19cqw,294px);--right:clamp(278px,24cqw,364px);display:grid;grid-template-columns:var(--left) minmax(0,1fr) var(--right);flex:1;min-height:365px;grid-template-rows:minmax(0,1fr)}
.md-work[data-overview=false][data-left=false]{grid-template-columns:minmax(0,1fr) var(--right)}
.md-work[data-overview=false][data-right=false]{grid-template-columns:var(--left) minmax(0,1fr)}
.md-work[data-overview=false][data-left=false][data-right=false]{grid-template-columns:minmax(0,1fr)}
.md-work>aside,.md-inspector,.md-summary{background:var(--md-paper);min-width:0;padding:14px;overflow:auto}
.md-work>aside{border-right:1px solid var(--md-line)}
.md-items{display:grid;padding:2px;gap:5px;overflow:auto;grid-template-columns:minmax(0,1fr)}
.md-work[data-overview=false] .md-items{max-height:24vh;min-height:100px}
.md-items button{text-align:left;display:flex;align-items:center;gap:10px;border-color:transparent;border-bottom-color:var(--md-line);padding:9px 6px}
.md-items button>span:first-child{width:23%;flex:none}
.md-items button>span:last-child{font-weight:600}
.md-items button small{font-weight:400}
.md-items button[aria-pressed=true]{background:var(--md-soft);box-shadow:none;border-color:transparent}
.md-work>aside>strong,.md-inspector>div:first-child,.md-summary>strong{font-size:16px}
.md-board{overflow:auto;padding:0 20px 24px}
.md-board .md-visual{margin:4px 0 18px;border-radius:10px;padding:12px;gap:8px}
.md-board .md-visual .mv-art{width:38%;max-width:300px}
.md-board .md-visual .mv-row:has(.mv-art){display:grid;grid-template-columns:46% minmax(0,1fr);font-size:13px}
.md-board .md-visual .mv-row .mv-art{width:100%;grid-row:span 4}
.md-board .md-visual .mv-row:has(.mv-art)>span{overflow-wrap:anywhere;min-width:0}
.md-board .md-visual .mv-row>span:empty{display:none}
.md-board .md-visual .mv-row:first-of-type small{order:1;width:100%}
.md-board .md-art-grid{gap:14px}
.md-art-grid button{border-radius:8px;padding:8px;font-weight:600}
.md-art-grid small{font-weight:400}
.md-art-grid .md-art{box-shadow:0 3px 9px #1426451f}
.md-inspector,.md-work>.md-summary{border-left:1px solid var(--md-line);scroll-padding-bottom:84px}
.md-summary{font-size:13px}
.md-summary>small{margin:5px 0 14px}
.md-summary .md-facts{border-radius:8px;background:var(--md-ground);padding-inline:10px}
.md-summary .md-facts progress{flex:1;min-width:50px}
.md-summary .md-facts small{width:100%}
.md-counts{display:grid;grid-template-columns:1fr 1fr;gap:12px;padding:18px 4px}
.md-counts b{float:right;color:var(--md-accent)}
.md-summary .md-quote summary{color:var(--md-accent);font-weight:600}
.md-summary .md-quote .md-tools>*{min-width:0;max-width:100%}
.md-design dialog{box-sizing:border-box;max-height:92dvh;scroll-padding:65px 0 95px}
.md-entry[data-night=true] .md-facts b,.md-entry[data-night=true] .md-items small[style]{color:var(--md-accent)!important}
.md-entry[data-night=true] [role=alert]{color:#ffada8}
@container(max-width:1080px){
.md-design>.md-actions{padding:7px 9px;gap:5px}
.md-actions>button,.md-actions>select,.md-create :is(button,select){font-size:12px;padding:7px}
.md-create select{max-width:118px}
.md-board{padding-inline:12px}
.md-inspector,.md-work>aside,.md-summary{padding:10px}
}
@container(max-width:780px){
.md-next{padding:8px;gap:5px;font-size:13px}
.md-next>small{order:1;flex-basis:100%}
.md-work[data-overview][data-left][data-right]{display:flex;flex-direction:column;flex:none;min-height:0}
.md-work>aside{display:flex;align-items:center;overflow:auto;padding:6px;gap:8px;border:0;border-bottom:1px solid var(--md-line)}
.md-work>aside>strong{display:none}
.md-work[data-overview=false] .md-items,.md-items{display:flex;overflow:visible;min-height:0}
.md-items button{width:150px;flex:none;padding:4px;font-size:12px}
.md-items small:first-of-type{display:none}
.md-items button>span:first-child{width:27px}
.md-templates{display:flex;align-items:center;border:0;padding:0;min-width:max-content}
.md-templates>small{display:none}
.md-thumbs{display:flex}
.md-thumbs>div{width:86px}
.md-thumbs>div>button .md-art{width:34px}
.md-design>.md-actions{justify-content:center}
.md-actions>strong{display:none}
.md-create{width:100%;margin:0;justify-content:center;flex-wrap:wrap}
.md-create select{flex:1;max-width:154px;min-width:58px}
.md-work[data-overview=true] aside{order:1}
.md-work>.md-summary{order:2}
.md-artboard{grid-template-rows:auto auto min(45dvh,460px) auto}
.md-art-tools{gap:4px;padding:6px 3px}
.md-art-tools button,.md-art-tools .md-line button{padding:6px 4px}
.md-board .md-visual .mv-row:has(.mv-art){font-size:12px;gap:4px}
.md-board .md-visual button{padding:6px;font-size:12px}
.md-board .md-tools strong{font-size:14px}
.md-inspector{overflow:visible}
.md-save{position:static}
.md-design dialog{width:96vw;max-width:96vw;padding-inline:12px;overflow-wrap:anywhere}
.md-design dialog .md-tools{gap:6px}
.md-design dialog .md-tools strong{font-size:14px}
.md-design dialog button{padding:7px;font-size:13px}
.md-design .md-comments,.md-comments form{grid-template-columns:minmax(0,1fr)}
.md-design .md-batch footer{bottom:-8px;padding:8px 0}
.md-design .md-batch{scroll-padding-bottom:128px}
.md-design .md-delivery section{max-height:36dvh}
}
`
