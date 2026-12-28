export const atelierCss = `
.md-entry .ribbon39,.md-entry .md-head{flex-shrink:0}
html body .md-entry:not([data-night=true]) .ribbon39{background:#f2f1e7}
html body .md-entry .md-head .aq-project{box-sizing:border-box;position:relative;display:flex;align-items:center;gap:9px;padding:8px 12px;border:1px solid var(--md-line);border-radius:7px;background:var(--md-soft);max-width:min(46%,430px);min-width:0;cursor:pointer}
.aq-project :is(b,span){overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.aq-project span{border-left:1px solid var(--md-line);padding-left:10px;color:var(--md-muted)}
.aq-project svg{flex:none}
.aq-project:focus-within{outline:2px solid var(--md-accent)}
html body .md-entry .md-head .aq-project select{position:absolute;inset:0;opacity:0;margin:0;width:100%;height:100%;cursor:pointer}
html body .md-entry .md-head .inkOptions>div{padding:7px;width:180px;overflow:auto;max-height:60dvh;z-index:10}
html body .md-entry .md-head .md-paths{display:grid;grid-template-columns:1fr;gap:2px;padding:0 0 6px;margin:0 0 5px;border-bottom:1px solid var(--md-line)}
html body .md-entry .inkOptions>div button{font:14px/1.4 system-ui;width:100%;min-height:36px;padding:7px 10px;border-radius:5px}
html body .md-entry .inkOptions>div .md-paths button[aria-pressed=true]{background:var(--md-soft);color:var(--md-accent)}
html body .md-entry .md-home:is([data-view=brief],[data-view=add]){margin:0 auto;padding:clamp(14px,2.7cqw,38px) clamp(14px,3cqw,38px) 16px;width:min(100%,1380px);box-sizing:border-box;flex:none}
html body .md-entry .md-home .md-prep{display:block;container-type:normal;background:none;padding:0;border:0;margin:0;color:inherit}
.md-entry .aq-title{display:flex;align-items:center;justify-content:space-between;gap:10px;margin:0 0 21px}
html body .md-entry .aq-title h2{font:clamp(22px,2.5cqw,30px)/1.45 var(--title39);margin:0}
html body .md-entry :is(.aq-title,.aq-brief) button{color:var(--md-accent);background:none;border:none;cursor:pointer;font:14px system-ui;padding:7px 0}
html body .md-entry :is(.aq-title,.aq-brief) button:hover{text-decoration:underline}
.md-entry .aq-brief{padding:21px 24px;box-sizing:border-box;border-radius:12px;min-height:150px;margin-bottom:18px;display:grid;justify-items:start;align-content:center;gap:10px;background:linear-gradient(90deg,#eff1e6 25%,#eff1e6cc 45%,#eff1e639 85%),var(--ink-scene37) right 54%/cover;color:#183e32}
html body .md-entry .aq-brief>small{background:#e4ecdf;color:#244f40;display:inline-block;border-radius:4px;font-weight:600;padding:3px 9px}
html body .md-entry .aq-brief h3{font:clamp(20px,2.2cqw,26px)/1.4 var(--title39);margin:0;max-width:74%;text-wrap:balance}
.md-entry .aq-brief>div{display:flex;align-items:center;gap:0 16px;flex-wrap:wrap}
html body .md-entry .aq-brief button{color:#1c523f}
.md-entry .aq-source{display:flex;align-items:center;flex-wrap:wrap;gap:12px;padding-top:12px}
html body .md-entry .md-prep>fieldset{margin:0;padding:0 20px;border:1px solid var(--md-line);background:var(--md-paper);border-radius:14px;box-sizing:border-box;min-inline-size:0}
.md-entry .aq-columns,.md-entry .aq-row{display:grid;grid-template-columns:2.1fr 1.4fr 1.4fr 1.25fr 1fr;gap:14px;align-items:center}
.md-entry .aq-columns{height:49px;font-size:14px;color:var(--md-muted)}
.md-entry .aq-row{border-top:1px solid var(--md-line);min-height:70px;padding:7px 0;box-sizing:border-box;font-size:14px}
.md-entry .aq-row>*{min-width:0}
.md-entry .aq-row[data-picked=false]{color:var(--md-muted)}
.md-entry .aq-row[data-picked=false] img{opacity:.52}
.md-entry .aq-name{display:flex;align-items:center;gap:12px}
.md-entry .aq-name img{object-fit:contain;flex:none;filter:drop-shadow(0 2px 3px #40331622)}
html body .md-entry .aq-row input[type=checkbox]{margin:0;accent-color:var(--md-accent);width:16px;height:16px;flex:none;cursor:pointer}
html body .md-entry .aq-row select{min-width:0;max-width:100%;width:auto;padding:7px 2px;border:1px solid transparent;background:transparent;text-overflow:ellipsis}
html body .md-entry .aq-row select:enabled:hover{border-color:var(--md-line)}
html body .md-entry .aq-row select:disabled{appearance:none;opacity:1;color:inherit}
html body .md-entry .aq-row .aq-quantity input{width:min(75%,84px);height:38px;padding:5px 9px;border-radius:6px}
.md-entry .aq-basis label{font-size:12px;display:flex;align-items:center;gap:5px;cursor:pointer;margin-top:3px;color:var(--md-muted)}
html body .md-entry .aq-row :is(label,.aq-basis)>small{display:none}
.md-entry .aq-row summary{display:inline-block;list-style:none;font-size:12px;font-weight:600;background:var(--md-soft);color:var(--md-accent);padding:4px 8px;border-radius:4px}
.md-entry .aq-row summary:hover{text-decoration:underline}
.md-entry .aq-row details[open] small{margin-top:6px}
.md-entry .aq-batch{display:flex;align-items:center;justify-content:space-between;gap:8px;background:var(--md-ground);border-top:1px solid var(--md-line);position:sticky;z-index:2;bottom:0;padding:14px 0 max(14px,env(safe-area-inset-bottom));font-size:15px;font-weight:600}
.md-entry .aq-batch small{font-weight:400;margin-top:4px}
html body .md-entry .aq-batch button.md-primary{font-weight:600;padding:11px 20px;white-space:nowrap;box-shadow:0 4px 9px #24362b1a}
.md-entry .aq-facts,.md-entry .md-visual{background:var(--md-paper);border:1px solid var(--md-line);padding:14px;border-radius:10px;margin:12px 0}
.md-entry .aq-facts summary{cursor:pointer;font-weight:600}
html body .md-entry dialog:is(.aq-chooser,.md-delivery,.md-compare,.inkPick){box-sizing:border-box;margin:auto;padding:clamp(14px,2vw,28px);max-width:94vw;max-height:88dvh;overflow:auto;color:inherit;background:var(--md-paper);border:1px solid var(--md-line);border-radius:13px;box-shadow:0 15px 62px #10292036}
.md-entry dialog.aq-chooser{width:880px}
.md-entry dialog::backdrop{background:#17291f65;backdrop-filter:blur(3px)}
.md-entry .aq-directions{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:12px}
html body .md-entry .aq-directions button{display:flex;flex-direction:column;align-items:start;gap:9px;text-align:left;padding:10px}
.md-entry .aq-directions svg{width:100%;border-radius:5px}
.md-entry .aq-current svg{width:min(40%,240px);display:block}
.md-entry .aq-chooser .md-tools{margin-top:12px}
.md-entry .aq-chooser .md-tools strong{display:none}
.md-entry .aq-chooser .md-tools select{flex:1;min-width:0}
.md-entry .aq-directions button[aria-pressed=true]{background:var(--md-soft);outline:2px solid var(--md-accent)}
.md-entry .aq-chooser .md-primary{min-height:40px}
html body .md-entry .md-home[data-view=single]>.aq-title{margin-bottom:8px}
@container(max-width:880px){
 .md-entry .aq-columns,.md-entry .aq-row{grid-template-columns:1.6fr 1.35fr 1.05fr 1fr .9fr;gap:6px;font-size:13px}
 .md-entry .aq-name{gap:5px}
 .md-entry .aq-name img{width:24px;height:44px}
 .md-entry .aq-project span{display:none}
}
@container(max-width:710px){
 html body .md-entry .md-head .aq-project{max-width:none;flex:1;min-width:88px;gap:4px;padding:7px}
 html body .md-entry .md-head .deskActions39{width:100%;justify-content:space-between}
 .md-entry .aq-title{margin-bottom:12px}
 .md-entry .aq-brief{padding:14px;gap:6px;min-height:125px;background-position:center,70% center;background-image:linear-gradient(90deg,#eff1e6 2%,#eff1e6c9 63%,#eff1e655),var(--ink-scene37);font-size:13px}
 html body .md-entry .aq-brief h3{max-width:100%}
 html body .md-entry .md-prep>fieldset{padding:0 12px}
 .md-entry .aq-columns{display:none}
 .md-entry .aq-row{grid-template-columns:1.35fr 1fr;gap:9px;padding:13px 0}
 .md-entry .aq-row:first-of-type,.md-entry .aq-columns+.aq-row{border-top:0}
 .md-entry .aq-name{grid-column:1/-1;gap:10px;font-size:15px;font-weight:600}
 .md-entry .aq-name img{width:30px}
 .md-entry .aq-basis{grid-area:3/1}
 .md-entry .aq-quantity{grid-area:2/2}
 html body .md-entry .aq-row :is(label,.aq-basis)>small{display:block;margin-bottom:3px}
 .md-entry .aq-batch{font-size:13px}
 html body .md-entry .aq-batch button.md-primary{padding:11px 9px;font-size:13px}
 .md-entry .aq-batch small{font-size:11px}
 .md-entry .aq-batch button{flex:none}
}
@media(max-width:630px){
 .md-entry .aq-directions{grid-template-columns:1fr;gap:8px}
 html body .md-entry .aq-directions button{display:grid;grid-template-columns:34% 1fr;align-items:center;gap:5px}
 .md-entry .aq-directions svg{grid-row:1/3}
 .md-entry .aq-chooser .md-tools{flex-direction:column;align-items:stretch}
}
html body .md-entry .md-delivery input[type=checkbox]{accent-color:var(--md-accent)}
html body .md-entry .md-delivery label:has(:checked){background:var(--md-soft)}
html body .md-entry .md-home[data-view=single]>.aq-title{padding:8px 14px 0}
@media(prefers-reduced-motion:no-preference){
 .md-entry :is(.aq-brief,.aq-chooser[open],.md-delivery[open],.md-compare[open]){animation:aqUnfold .24s ease-out}
 @keyframes aqUnfold{from{opacity:0;transform:translateY(5px)}}
}
`
