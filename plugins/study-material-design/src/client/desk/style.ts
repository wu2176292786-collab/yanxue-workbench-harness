export const deskCss = `
.md-entry{--md-line:#dae4f4;--md-accent:#245bea;--md-paper:#fff;--md-muted:#546888;--md-soft:#edf3ff;--md-dot:#b5cdf7;--md-ground:#f5f8fe;container-type:inline-size;position:relative;display:flex;flex-direction:column;width:100%;height:100%;min-width:0;overflow:auto;color:#142645;color-scheme:light;font:14px/1.5 "PingFang SC",system-ui,sans-serif;background:radial-gradient(var(--md-dot) .8px, transparent .9px) 0 0/16px 16px,var(--md-ground)}
.md-entry[data-focus=true]{position:fixed;inset:0;z-index:10000;overscroll-behavior:contain}
.md-entry[data-night=true]{--md-line:#344968;--md-accent:#9bbcff;--md-paper:#182338;--md-muted:#b5c5db;--md-soft:#223557;--md-ground:#101a2b;--md-dot:#29405e;color:#edf3ff;color-scheme:dark}
.md-entry :focus-visible{outline:3px solid var(--md-accent);outline-offset:2px}
.md-head{display:flex;flex-wrap:wrap;align-items:center;gap:8px;padding:12px 16px;background:var(--md-paper);border-bottom:1px solid var(--md-line)}
.md-head strong,.md-head button,.md-paths>button{display:flex;align-items:center;gap:6px}
.md-head strong{font-size:16px}
.md-head strong svg{background:#245bea;padding:6px;border-radius:50%;color:white}
.md-head>select{margin-right:auto;max-width:min(28%,230px);min-width:0;text-overflow:ellipsis}
.md-head>button,.md-head>select,.md-paths>button{background:var(--md-paper);color:inherit;border:1px solid var(--md-line);border-radius:8px;padding:7px 10px;cursor:pointer;font:inherit;font-size:13px}
.md-home{padding:clamp(14px,2vw,32px);min-width:0;overflow-wrap:anywhere}
.md-home h2{margin:0;font-size:22px}
.md-home>p{color:var(--md-muted)}
.md-paths{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(100%,195px),1fr));gap:12px;margin:16px 0}
.md-paths>button{flex-wrap:wrap;text-align:left;gap:6px;padding:16px;font-weight:600;font-size:15px}
.md-paths>button svg{color:var(--md-accent)}
.md-paths>button small{width:100%;color:var(--md-muted);font-weight:400}
.md-paths>button:disabled{opacity:.6;cursor:default}
.md-paths>button[aria-pressed=true],.md-paths>button:enabled:hover,.md-head>button:hover{color:var(--md-accent);border-color:var(--md-accent)}
.md-home[data-intro=true]{width:min(100%,740px);box-sizing:border-box;margin:clamp(28px,12vh,120px) auto 0}
.md-home[data-intro=true]>.md-paths{margin-top:26px}
.md-home[data-intro=true]>.md-paths>button{padding:22px;gap:10px;border-radius:12px}
.md-home[data-intro=true]>.md-paths>button:first-child{background:#245bea;border-color:#245bea;color:white}
.md-home[data-intro=true]>.md-paths>button:first-child:hover{background:#1748ca}
.md-home[data-intro=true]>.md-paths>button:first-child :is(small,svg){color:white}
.md-home[data-intro=false]:not([data-view=brief],[data-view=add]){padding:0;display:flex;flex-direction:column;flex:1;min-height:0}
.md-home[data-intro=false]>.md-paths{display:flex;flex-wrap:wrap;justify-content:center;gap:4px;padding:4px;margin:0;background:var(--md-ground);border-radius:10px}
.md-home[data-intro=false]>.md-paths button{padding:6px 10px;border:none;font-size:13px;background:transparent;color:var(--md-muted)}
.md-home[data-intro=false]>.md-paths button[aria-pressed=true]{background:var(--md-paper);color:var(--md-accent);box-shadow:0 1px 5px #1c418529}
@container(min-width:1180px){
.md-home[data-intro=false]>.md-paths{position:absolute;left:50%;top:10px;transform:translateX(-50%)}
.md-head>select{max-width:min(17%,calc(50% - 395px))}
}
@container(max-width:780px){
.md-head{gap:5px;padding:8px}
.md-head strong{font-size:14px}
.md-head>select{max-width:calc(100% - 122px);flex:1 0 min(59%,220px)}
.md-head button:last-child{margin-left:auto}
.md-head button,.md-head select{font-size:12px;padding:7px}
.md-home[data-intro=false]>.md-paths button{padding:8px 5px;font-size:12px}
.md-home[data-intro=false]>.md-paths svg{display:none}
.md-home[data-intro=false]:not([data-view=brief],[data-view=add]){flex:none}
}
`
