export const css = `
.so-guide { --ink:#173e3c; --muted:#526960; --line:#d6e1da; --paper:#fafbf7; --wash:#e8f1eb; --accent:#14675b;
  background:var(--paper); color:var(--ink); font:14px/1.65 'PingFang SC','Microsoft Yahei',sans-serif;
  height:100%; min-height:0; overflow:auto; overflow-wrap:anywhere; padding:18px 16px; container-type:inline-size; }
.so-guide, .so-guide * { box-sizing:border-box }
.so-guide header,.so-guide .so-filter,.so-guide nav button { display:flex; align-items:center; justify-content:space-between; gap:5px }
.so-guide h2 { font:600 25px/1.5 'Songti SC',serif; letter-spacing:.06em; margin:0 }
.so-guide header span,.so-guide small,.so-guide footer { display:block; color:var(--muted); font-size:12px }
.so-guide p { margin:4px 0 9px }
.so-guide > p { color:var(--muted); font-size:13px }
.so-guide :is(button,select,input) { color:inherit; font:inherit; background:transparent; border:0; border-radius:5px; cursor:pointer; min-width:0 }
.so-guide input { border:1px solid var(--line); background:white; width:100%; padding:8px 10px; cursor:text; margin:4px 0 10px }
.so-guide nav { display:grid; grid-template-columns:repeat(3,1fr); gap:4px }
.so-guide nav button { background:var(--wash); padding:6px; font-size:13px }
.so-guide nav b { font:12px/1.4 ui-monospace,monospace }
.so-guide nav button[aria-pressed=true] { background:var(--accent); color:white }
.so-guide .so-filter { margin-top:12px; padding:7px 0; border-bottom:2px solid var(--ink); font-size:13px; flex-wrap:wrap }
.so-guide select { margin-left:auto; padding:4px; max-width:50% }
.so-guide .so-filter button { padding:4px; color:var(--accent) }
.so-guide details { border-bottom:1px solid var(--line) }
.so-guide summary { position:relative; list-style:none; padding:12px 20px 12px 0; cursor:pointer }
.so-guide summary::-webkit-details-marker { display:none }
.so-guide summary:after { content:'+'; position:absolute; top:12px; right:2px; font-size:17px; color:var(--accent) }
.so-guide details[open]>summary:after { content:'−' }
.so-guide summary:hover,.so-guide details[open]>summary { color:var(--accent) }
.so-guide .so-detail { padding-bottom:12px }
.so-guide aside { background:#fff3d9; border-left:3px solid #b5791c; padding:8px 10px; margin:10px 0; color:#654213 }
.so-guide aside p { margin-bottom:0 }
.so-guide footer { padding:9px 10px; background:var(--wash); border-radius:4px }
.so-guide section { margin-top:10px; padding-left:10px; border-left:2px solid var(--line) }
.so-guide :focus-visible { outline:2px solid var(--accent); outline-offset:1px }
@container (max-width:300px) { .so-guide nav { grid-template-columns:repeat(2,1fr) } }
`
