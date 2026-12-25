export const projectPickerCss = `
.md-entry .dp-picker{order:1;min-width:0;flex:0 1 auto;max-width:min(34%,390px);padding-left:10px;position:relative}
.dp-picker:before{content:"";position:absolute;left:0;top:20%;height:60%;width:1px;background:var(--md-line)}
.md-head:not(:has(.dw-sync))>.dp-picker{margin-right:auto}
.md-entry .md-head .dp-picker>button{color:inherit;font-size:14px;font-weight:600;display:flex;gap:8px;align-items:center;border:0;background:none;width:100%;padding:8px 9px;cursor:pointer}
.md-entry .dp-picker>button:is(:hover,[aria-expanded=true]){background:var(--md-soft);color:var(--md-accent)}
.dp-picker>button span{white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.dp-picker>button svg{color:var(--md-muted);flex:none}
.dp-picker>button[aria-expanded=true] svg{transform:rotate(180deg)}
.md-entry .dp-popup{position:fixed;inset:auto;margin:0;padding:0;width:min(432px,100vw - 20px);max-width:none;background:var(--md-paper);color:inherit;overflow:hidden;border:1px solid var(--md-line);border-radius:14px;box-shadow:0 14px 48px #0d303722,0 2px 6px #0d303710}
.md-entry .dp-popup[open]{display:flex}
.md-entry .dp-popup::backdrop{background:transparent}
.md-entry .dp-list{flex:auto;min-width:0;min-height:0;display:flex;flex-direction:column;white-space:normal;font:14px/1.45 "PingFang SC","Microsoft YaHei",system-ui,sans-serif;text-align:left}
.md-entry .dp-list,.dp-list *{box-sizing:border-box}
.md-entry .dp-search,.md-entry .dp-footer{display:flex;align-items:center;gap:10px;padding:9px 16px;color:var(--md-muted);flex:none}
.md-entry .dp-search{border-bottom:1px solid var(--md-line);min-height:52px}
.md-entry .dp-list .dp-search input{flex:1;min-width:0;outline:none;border:0;font:inherit;color:inherit;background:transparent;padding:5px 0}
.md-entry .dp-search:focus-within{color:var(--md-accent);box-shadow:inset 0 -1px var(--md-accent)}
.md-entry .dp-list input::placeholder{color:var(--md-muted);opacity:1}
.md-entry .dp-list button{cursor:pointer;border:0;display:flex;margin:0;background:transparent;color:inherit;font:inherit;align-items:center;justify-content:center;gap:10px;border-radius:7px;padding:5px}
.md-entry .dp-list button:focus-visible{outline:2px solid var(--md-accent);outline-offset:-2px}
.md-entry .dp-results{overflow:auto;scroll-padding:5px;min-height:0;overscroll-behavior:contain;padding:0 7px 7px;scrollbar-width:thin}
.md-entry .dp-label{color:var(--md-muted);font-size:12px;margin:13px 10px 4px;font-weight:500}
.md-entry .dp-list button.dp-row{display:flex;width:100%;text-align:left;padding:9px 10px;font-weight:550;justify-content:space-between;line-height:1.45;gap:10px}
.md-entry .dp-text{overflow-wrap:anywhere;min-width:0}
.md-entry .dp-list .dp-row[aria-current]{color:var(--md-accent);background:var(--dw-tint,var(--md-soft))}
.md-entry .dp-list button:is(:hover,:focus-visible){background:var(--md-soft);color:var(--md-accent)}
.md-entry .dp-text small,.md-entry .dp-row time{font-weight:400;display:block;font-size:12px;color:var(--md-muted);font-variant-numeric:tabular-nums}
.md-entry .dp-text small{margin-top:3px}
.md-entry .dp-id{margin-left:6px;white-space:nowrap}
.md-entry .dp-row time,.md-entry .dp-row svg{flex:none}
.md-entry .dp-footer{justify-content:space-between;border-top:1px solid var(--md-line);font-size:12px;min-height:42px;padding:7px 16px}
.md-entry .dp-list .dp-footer button{color:var(--md-accent);padding:5px;font-size:12px}
.md-entry .dp-empty{padding:24px 12px;text-align:center;color:var(--md-muted);font-weight:400}
.md-entry .md-start:has(.dp-list){max-width:640px}
.md-entry .md-start .dp-list{border:1px solid var(--md-line);border-radius:12px;background:var(--md-paper);max-height:67dvh}
@container(max-width:900px){.md-entry .dp-picker{max-width:31%;padding-left:6px}}
@container(max-width:655px){
  .md-entry .dp-picker{order:4;max-width:47%;margin-right:auto;padding:0}
  .md-entry .md-head .dp-picker>button{font-size:12px;padding:6px 3px;gap:4px}
  .dp-picker:before{display:none}
  .md-entry .dp-list .dp-search input{font-size:16px}
  .md-entry .dp-search button{width:32px;height:32px}
  .md-entry .dp-list button.dp-row{min-height:44px}
}
`
