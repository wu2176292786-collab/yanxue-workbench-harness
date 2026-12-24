export const deskCss = `
.md-entry{--md-line:#d9e2f2;--md-accent:#245bea;--md-paper:#fff;--md-muted:#586886;width:100%;height:100%;min-width:0;overflow:auto;color:#152541;font:14px/1.5 "PingFang SC",system-ui,sans-serif;background:radial-gradient(#d8e3f8 .8px, transparent .9px) 0 0/14px 14px,#f5f8fd}
.md-head{display:flex;flex-wrap:wrap;align-items:center;gap:10px;padding:12px 18px;background:var(--md-paper);border-bottom:1px solid var(--md-line)}
.md-head strong{font-size:17px}
.md-head>select{margin-right:auto;max-width:min(100%,360px)}
.md-head>button,.md-head>select,.md-home>button,.md-paths>button{background:var(--md-paper);color:inherit;border:1px solid var(--md-line);border-radius:8px;padding:8px 13px;cursor:pointer;font:inherit}
.md-home{padding:clamp(14px,2vw,32px);min-width:0;overflow-wrap:anywhere}
.md-home h2{margin:0;font-size:23px}
.md-home>p{color:var(--md-muted)}
.md-paths{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(100%,195px),1fr));gap:12px;margin:18px 0}
.md-paths>button{display:flex;flex-wrap:wrap;align-items:center;text-align:left;gap:6px 10px;padding:18px;font-weight:600;font-size:16px}
.md-paths>button svg{color:var(--md-accent)}
.md-paths>button small{width:100%;color:var(--md-muted);font-weight:400}
.md-paths>button:disabled{opacity:.7;cursor:default}
.md-paths>button[aria-pressed=true],.md-paths>button:enabled:hover,.md-head>button:hover{color:var(--md-accent);border-color:var(--md-accent)}
[data-theme=dark] .md-entry{--md-line:#344968;--md-accent:#9bbcff;--md-paper:#182338;--md-muted:#b5c5db;background:#101a2b;color:#edf3ff}
`
