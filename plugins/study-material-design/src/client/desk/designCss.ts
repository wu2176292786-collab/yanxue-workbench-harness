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
.md-work{display:grid;grid-template-columns:190px minmax(0,1fr) 270px;gap:18px;margin:8px 0 24px;align-items:start}
.md-work[data-overview=true]{grid-template-columns:190px minmax(0,1fr)}
.md-work>aside,.md-inspector{display:grid;gap:12px;padding:16px;background:var(--md-paper);border:1px solid var(--md-line);border-radius:14px;min-width:0}
.md-work>aside button{text-align:left;padding:10px}
.md-inspector label,.md-inspector details{display:grid;gap:6px;min-width:0}
.md-inspector input,.md-inspector select{width:100%}
.md-art-grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(min(100%,212px),1fr));gap:18px}
.md-art-grid button{display:grid;gap:12px;text-align:left;padding:12px}
.md-art-grid[data-list=true]{grid-template-columns:1fr}
.md-art-grid[data-list=true] button{grid-template-columns:64px 1fr;align-items:center}
.md-artboard{padding:24px;background:#a5bbe11c;border:1px solid var(--md-line);border-radius:14px}
.md-art{display:block;position:relative;isolation:isolate;overflow:hidden;margin:auto;width:100%;max-width:375px;background:#23449a;container-type:inline-size}
.md-artboard .md-art{box-shadow:0 8px 24px #132a6124}
.md-art img{position:absolute;width:100%;height:100%;object-fit:cover}
.md-art>span{position:absolute;inset:0;display:flex;align-items:end;padding:10% 8%;background:linear-gradient(180deg,transparent 25%,#011a50bf);font-size:11cqw;line-height:1.2;color:#fff;font-weight:bold}
@container (max-width:860px){.md-work,.md-work[data-overview=true]{grid-template-columns:minmax(0,1fr) 240px}.md-work>aside{grid-column:1/-1;display:flex;overflow:auto;align-items:center}.md-work>aside>*{flex-shrink:0}.md-work[data-overview=true]>section{grid-column:1/-1}}
@container (max-width:550px){.md-work,.md-work[data-overview=true]{grid-template-columns:minmax(0,1fr)}.md-artboard .md-art{max-width:195px}}
`
