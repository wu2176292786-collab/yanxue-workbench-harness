export const designCss = `
.md-design{margin-top:16px;container-type:inline-size}
.md-design :is(button,input,select){box-sizing:border-box;font:inherit;padding:8px 12px;max-width:100%;border:1px solid var(--md-line);background:var(--md-paper);color:inherit;border-radius:8px}
.md-design button,.md-design select,.md-design summary{cursor:pointer}
.md-design button:disabled{opacity:.55;cursor:default}
.md-design button:enabled:hover,.md-design [aria-pressed=true]{color:var(--md-accent);border-color:var(--md-accent)}
.md-design .md-primary,.md-design .md-primary:enabled:hover{background:#245bea;color:white;border-color:#245bea;display:flex;align-items:center;gap:5px;justify-content:center}
.md-design small{display:block;color:var(--md-muted);font-size:12px}
.md-design [role=alert]{color:#c13a36}
.md-tools{display:flex;align-items:center;flex-wrap:wrap;gap:10px;padding:10px 0}
.md-tools strong{margin-right:auto;font-size:17px}
.md-work{display:grid;grid-template-columns:226px minmax(0,1fr) 298px;gap:12px;margin:8px 0 24px;align-items:start}
.md-work[data-overview=true]{grid-template-columns:190px minmax(0,1fr)}
.md-work>aside,.md-inspector{display:grid;gap:12px;padding:16px;background:var(--md-paper);border:1px solid var(--md-line);border-radius:14px;min-width:0}
.md-work>aside button{text-align:left;padding:10px}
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
.md-work>aside,.md-inspector{max-height:max(600px,calc(100vh - 102px));overflow:auto;gap:10px;font-size:13px;grid-template-columns:minmax(0,1fr)}
.md-work>aside>button{width:100%}
.md-inspector :is(input,select),.md-templates select{padding:7px 8px;height:34px}
.md-inspector label{gap:4px}
.md-inspector .md-tabs{gap:3px}
.md-inspector .md-tabs button{padding:6px 3px}
.md-properties,.md-templates{display:grid;gap:9px;min-width:0;border:0;border-top:1px solid var(--md-line);padding:10px 0 0;margin:0}
.md-properties legend{font-weight:bold;color:var(--md-accent);padding:0 6px 0 0}
.md-properties .md-line button{padding:5px}
.md-save{display:grid;gap:4px;text-align:center;position:sticky;bottom:-16px;background:var(--md-paper);padding:8px 0 12px}
.md-thumbs{display:grid;grid-template-columns:1fr 1fr;gap:10px;min-width:0}
.md-thumbs>div{min-width:0}
.md-thumbs>div>button{width:100%;padding:2px;overflow:hidden;border-radius:6px}
.md-thumbs .md-line{justify-content:space-between;font-size:12px;gap:0}
.md-thumbs .md-line button{border:none;padding:4px}
.md-artboard{display:grid;min-width:0;grid-template-columns:minmax(0,1fr);gap:12px;background:#a5bbe10c;border:1px solid var(--md-line);border-radius:14px;text-align:center;padding-bottom:16px}
.md-art-tools{background:var(--md-paper);border-bottom:1px solid var(--md-line);padding:10px;justify-content:center;border-radius:14px 14px 0 0;flex-wrap:wrap}
.md-art-tools>button:first-child{margin-right:auto}
.md-art-tools>button:last-child{margin-left:auto}
.md-stage{overflow:auto;max-height:max(515px,calc(100vh - 240px));padding:15px}
.md-art{display:block;position:relative;isolation:isolate;overflow:hidden;margin:auto;width:100%;background:white}
.md-artboard .md-art{box-shadow:0 0 0 1px var(--md-accent),0 8px 24px #132a6124}
.md-work[data-overview=false][data-left=false]{grid-template-columns:minmax(0,1fr) 298px}
.md-work[data-overview=false][data-right=false]{grid-template-columns:226px minmax(0,1fr)}
.md-work[data-overview=false][data-left=false][data-right=false]{grid-template-columns:minmax(0,1fr)}
@container (max-width:860px){
.md-work[data-overview=false][data-left],.md-work[data-overview=true]{grid-template-columns:minmax(0,1fr) 272px}
.md-work[data-overview=false][data-right=false][data-left]{grid-template-columns:minmax(0,1fr)}
.md-work>aside{grid-column:1/-1;display:flex;overflow:auto;align-items:center;padding:10px}
.md-work>aside>*{flex-shrink:0}
.md-work>aside>button{width:auto}
.md-work[data-overview=true]>section{grid-column:1/-1}
.md-templates{display:flex;align-items:center;border:0;padding:0}
.md-templates>small{display:none}
.md-thumbs{display:flex}
.md-thumbs>div{width:77px}
.md-thumbs>div>button .md-art{width:36px}
}
@container (max-width:610px){
.md-work[data-overview=false][data-left][data-right],.md-work[data-overview=true]{grid-template-columns:minmax(0,1fr)}
.md-stage{max-height:420px}
.md-inspector{max-height:none;overflow:visible}
}
`
