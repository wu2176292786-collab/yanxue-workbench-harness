export const deskCss = `
.md-entry{--md-line:#dae4f4;--md-accent:#145df8;--md-paper:#fff;--md-muted:#546888;--md-soft:#edf3ff;--md-dot:#c7dafb;--md-ground:#f5f8fe;container-type:inline-size;position:relative;display:flex;flex-direction:column;width:100%;height:100%;min-width:0;overflow:auto;color:#101d34;color-scheme:light;font:14px/1.5 "PingFang SC",system-ui,sans-serif;background:radial-gradient(var(--md-dot) .8px, transparent .9px) 0 0/16px 16px,var(--md-ground)}
.md-entry[data-focus=true]{position:fixed;inset:0;z-index:10000;overscroll-behavior:contain}
.md-entry[data-night=true]{--md-line:#344968;--md-accent:#9bbcff;--md-paper:#182338;--md-muted:#b5c5db;--md-soft:#223557;--md-ground:#101a2b;--md-dot:#29405e;color:#edf3ff;color-scheme:dark}
.md-entry :focus-visible{outline:3px solid var(--md-accent);outline-offset:2px}
.md-head{display:flex;flex-wrap:wrap;align-items:center;gap:8px;padding:12px 16px;background:var(--md-paper);border-bottom:1px solid var(--md-line)}
.md-head strong,.md-head button,.md-paths>button{display:flex;align-items:center;gap:6px}
.md-head strong{font-size:18px;gap:10px}
.md-head strong svg{background:#145df8;box-sizing:content-box;padding:7px;border-radius:8px;color:white;fill:white}
.md-head>select{margin-right:auto;max-width:min(28%,230px);min-width:0;text-overflow:ellipsis}
.md-head>button,.md-head>select,.md-paths>button{background:var(--md-paper);color:inherit;border:1px solid var(--md-line);border-radius:8px;padding:7px 10px;cursor:pointer;font:inherit;font-size:13px}
.md-head>select{border:none;border-left:1px solid var(--md-line);border-radius:0;font-size:15px;font-weight:600;padding:4px 10px}
.md-head>strong:not(:has(+select)){margin-right:auto}
.md-home{padding:clamp(14px,2vw,32px);min-width:0;overflow-wrap:anywhere}
.md-home h2{margin:0;font-size:22px}
.md-home>p{color:var(--md-muted)}
.md-paths{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(100%,195px),1fr));gap:12px;margin:16px 0}
.md-paths>button{flex-wrap:wrap;text-align:left;gap:6px;padding:16px;font-weight:600;font-size:15px}
.md-paths>button svg{color:var(--md-accent)}
.md-paths>button small{width:100%;color:var(--md-muted);font-weight:400}
.md-paths>button:disabled{opacity:.6;cursor:default}
.md-paths>button[aria-pressed=true],.md-paths>button:enabled:hover,.md-head>button:hover{color:var(--md-accent);border-color:var(--md-accent)}
.md-home[data-intro=true],.md-start{margin:clamp(12px,8vh,84px) auto;width:min(100%,980px);box-sizing:border-box}
.md-welcome{display:grid;grid-template-columns:minmax(0,1fr) minmax(210px,36%);align-items:center;gap:22px;background:var(--md-paper);border:1px solid var(--md-line);padding:clamp(16px,3cqw,36px);border-radius:16px;box-shadow:0 5px 20px #24477409}
.md-welcome h2{font-size:clamp(20px,3cqw,28px)}
.md-welcome dl{margin:22px 0 0;display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:18px}
.md-welcome dt,.md-welcome figcaption,.md-guide{color:var(--md-muted);font-size:13px}
.md-welcome dd{margin:2px 0 0;font-size:16px;font-weight:600}
.md-welcome dd small,.md-welcome dd strong{display:block;font-size:12px;font-weight:400;color:var(--md-muted)}
.md-welcome dd strong{color:var(--md-accent)}
.md-welcome figure{margin:0;text-align:center}
.md-welcome svg{width:100%;display:block;border-radius:8px;margin-bottom:8px}
.md-guide summary{cursor:pointer;width:fit-content;color:var(--md-accent);font-weight:600}
.md-guide ol{padding:16px 16px 16px 34px;line-height:2;background:var(--md-paper);border-radius:10px}
.md-home[data-intro=true]>.md-paths button,.md-start>.md-paths button{padding:22px 20px;border-radius:12px;gap:10px;font-size:17px}
.md-home[data-intro=true]>.md-paths button:first-child{border-color:var(--md-accent);color:var(--md-accent)}
.md-home[data-intro=true]>.md-paths svg{width:21px;height:21px}
.md-home[data-intro=true]>.md-paths button:disabled,.md-start>.md-paths button:disabled{opacity:1;color:var(--md-muted);background:var(--md-ground)}
.md-home[data-intro=true]>.md-paths button:disabled svg{color:inherit}
@container(max-width:680px){
.md-home[data-intro=true],.md-start{margin:0 auto}
.md-welcome,.md-home[data-intro=true]>.md-paths{grid-template-columns:minmax(0,1fr)}
.md-welcome figure{display:none}
.md-home[data-intro=true]>.md-paths button,.md-start>.md-paths button{padding:12px 16px;gap:5px;font-size:15px}
}
.md-home[data-intro=false]:not([data-view=brief]){padding:0;display:flex;flex-direction:column;flex:1;min-height:0}
.md-home[data-intro=false]>.md-paths{display:flex;flex-wrap:wrap;justify-content:center;gap:4px;padding:4px;margin:0;background:var(--md-ground);border-radius:10px}
.md-home[data-intro=false]>.md-paths>button{padding:6px 10px;border:none;font-size:13px;background:transparent;color:var(--md-muted)}
.md-home[data-intro=false]>.md-paths button[aria-pressed=true]{background:var(--md-paper);color:var(--md-accent);box-shadow:0 1px 5px #1c418529}
@container(min-width:1180px){
.md-home[data-intro=false]>.md-paths{position:absolute;left:50%;top:10px;transform:translateX(-50%)}
.md-head>select{max-width:min(17%,calc(50% - 395px))}
}
@container(max-width:780px){
.md-head{gap:5px;padding:8px}
.md-head strong{font-size:14px}
.md-head>select{max-width:calc(100% - 122px);flex:1 0 calc(100% - 122px)}
.md-head button:last-child{margin-left:auto}
.md-head button,.md-head select{font-size:12px;padding:7px}
.md-home[data-intro=false]>.md-paths>button{padding:8px 5px;font-size:12px}
.md-home[data-intro=false]>.md-paths svg{display:none}
.md-home[data-intro=false]:not([data-view=brief]){flex:none}
}

.md-home[data-workspace=true]>.md-paths{position:static;transform:none;align-items:center;justify-content:flex-start;gap:6px;background:var(--md-paper);border-radius:0;border-bottom:1px solid var(--md-line)}
.md-views,.md-output{display:flex;align-items:center;gap:5px}
.md-views{background:var(--md-ground);border-radius:10px;padding:4px}
.md-output{margin-left:auto}
.md-views button,.md-output button{font:inherit;cursor:pointer;font-weight:600;display:flex;align-items:center;justify-content:center;gap:5px;border:1px solid transparent;color:inherit;background:none;padding:7px clamp(8px,1.6cqw,28px);border-radius:8px}
.md-output button{background:var(--md-paper);border-color:var(--md-line);padding:7px 18px}
.md-output button:last-child{background:#145df8;color:white;border-color:#145df8}
.md-output button:last-child svg{color:white}
.md-views button:hover,.md-output button:first-child:hover{color:var(--md-accent)}
@container(min-width:1120px){
.md-head:has(+.md-home[data-workspace=true]){padding-right:198px}
.md-head:has(+.md-home[data-workspace=true])>select{max-width:calc(36cqw - 202px)}
.md-home[data-workspace=true][data-intro=false]{display:grid;grid-template-columns:70px minmax(0,1fr);grid-template-rows:minmax(0,1fr)}
.md-home[data-workspace=true]>.md-paths{flex-direction:column;flex-wrap:nowrap;padding:14px 4px;border-right:1px solid var(--md-line);gap:10px}
.md-home[data-workspace=true]>.md-paths>button{align-items:center;justify-content:center;font-size:12px;gap:6px;padding:10px 3px}
.md-home[data-workspace=true]>.md-paths>button svg{width:21px;height:21px;color:inherit}
.md-views,.md-output{position:absolute;top:8px;z-index:1}
.md-views{left:47%;transform:translateX(-50%)}
.md-output{right:12px;top:11px}
.md-head:has(+.md-home[data-workspace=true]){gap:5px}
.md-head:has(+.md-home[data-workspace=true]) button{padding:7px 6px}
}
@container(max-width:1320px){
.md-views button{padding:6px 10px}
}
@container(max-width:1119px){
.md-home[data-workspace=true]>.md-paths{justify-content:center}
.md-output{margin:0}
}
@container(max-width:900px){
.md-home[data-intro=false]:not([data-view=brief]){flex:none}
}
@container(max-width:780px){
.md-home[data-workspace=true]>.md-paths{display:grid;grid-template-columns:repeat(3,auto);gap:2px}
.md-views{grid-column:span 2}
.md-views button,.md-output button{flex:1;white-space:nowrap}
.md-views button,.md-output button{font-size:12px;padding:6px}
.md-output svg{display:none}
}
`
