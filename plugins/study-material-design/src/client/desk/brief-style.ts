export const briefCss = `
.md-brief{display:grid;grid-template-columns:minmax(0,1.65fr) minmax(315px,1fr);gap:16px;align-items:start;margin:16px 0}
.md-brief>section{background:var(--md-paper);border:1px solid var(--md-line);padding:20px;border-radius:14px;min-width:0}
.md-brief h3{font-size:18px;margin:0}
.md-brief p{color:var(--md-muted);margin:6px 0 18px}
.md-brief-grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(100%,230px),1fr));gap:14px 20px;margin-bottom:22px}
.md-brief small{display:block;color:var(--md-muted);font-size:12px;margin:4px 0}
.md-brief label{font-weight:600}
.md-brief label span,.md-brief [role=alert]{color:#b45309;font-size:13px}
.md-brief :is(input,select,button){min-width:0;border:1px solid var(--md-line);padding:7px 10px;border-radius:7px;color:inherit;background:var(--md-paper);font:inherit;box-sizing:border-box}
.md-brief label input{width:100%;margin:5px 0 0;font-weight:400;display:block}
.md-brief-actions{display:flex;align-items:center;gap:8px;flex-wrap:wrap}
.md-brief-actions strong{color:var(--md-accent);margin-right:auto}
.md-brief-actions input{max-width:90px}
.md-brief button,.md-brief summary{color:var(--md-accent);cursor:pointer}
.md-brief button.primary{background:#245bea;color:white}
.md-brief button:disabled{opacity:.55;cursor:default}
.md-brief button:hover:enabled{border-color:var(--md-accent)}
.md-brief article{border-top:1px solid var(--md-line);padding:12px 0}
.md-brief article>div:first-child,.md-brief summary{margin-bottom:8px}
.md-brief-book{margin-top:18px}
.md-brief [role=status]{color:var(--md-accent);margin:10px 0 0}
@media(max-width:900px){.md-brief{grid-template-columns:minmax(0,1fr)}.md-brief>section{padding:14px}}
`
