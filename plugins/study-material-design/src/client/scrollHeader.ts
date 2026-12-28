// Keep host menus, shortcuts and access checks. Scoped to the ink opt-in.
export const SCROLL_HEADER = `
html body .ws-host[data-study-pages] .ws-shell{container:board / inline-size;padding-inline:clamp(14px,2.65vw,40px)}
html body [data-study-pages] .ws-shell .inkBoardLine.ws-top{
  margin:0 0 20px;padding:14px 0;height:auto;min-height:82px;gap:20px;flex-wrap:nowrap;
  background:#faf9f1f5;box-shadow:none;border-bottom:1px solid #b9ab87;align-items:center;justify-content:flex-start;
  --ws-ink:#193f33;--ws-soft:#647566;--ws-blue:#24523e;--ws-line:#d3d7c6
}
html body .ws-host .inkBoardLine h1{display:flex;align-items:center;font:26px/1.15 var(--x-title);color:#163d32;gap:12px;letter-spacing:3px;margin:0 6px 0 0}
.inkBoardLine h1 i{writing-mode:vertical-rl;letter-spacing:0;line-height:1;font:13px var(--x-title);color:#a5381e;border:1px solid;border-radius:3px;padding:1px 0;transform:rotate(3deg)}
html body .ws-shell .inkBoardLine .ws-ink-find{order:0;flex:1;min-width:0;max-width:324px;color:#64776b;position:relative}
html body .ws-shell .inkBoardLine .ws-ink-find input{height:40px;width:100%;border-radius:7px;background:#fffef773;border:1px solid #cdd5c7;padding:0 12px 0 41px;font-size:15px}
.inkBoardLine .ws-ink-find :is(svg,kbd){position:absolute;top:50%;transform:translateY(-50%);pointer-events:none}
.inkBoardLine .ws-ink-find svg{left:14px}
.inkBoardLine kbd{right:10px;border:1px solid #dddfd2;border-radius:4px;font:12px system-ui;padding:2px 5px}
html body .inkBoardLine .ws-ink-find>div{top:calc(100% + 6px);color:#183e32;z-index:40;max-height:min(52dvh,380px);overflow:auto}
.inkBoardLine .ws-ink-find button[aria-selected=true]{background:#e6eddf;border-radius:5px}
.inkBoardLine .ws-ink-find small{display:block;color:#66776c;margin-top:3px}
html body .inkBoardLine .ws-top-right{margin-left:auto;order:0;gap:16px;display:flex;align-items:center}
html body .inkBoardLine :is(.ws-account,.ws-top-right>.ws-btn){background:none;box-shadow:none;border:0;display:flex;align-items:center;gap:8px;padding:0;min-height:40px;color:#163d32;border-radius:6px}
html body .inkBoardLine .ws-top-right>.ws-btn{position:relative;width:40px;justify-content:center}
html body .inkBoardLine .ws-top-right>.ws-btn b{position:absolute;width:8px;height:8px;border:1px solid #faf9f1;background:#ad3723;border-radius:50%;font-size:0;top:6px;right:8px;padding:0;min-width:0}
html body .inkBoardLine .ws-avatar{display:grid;place-items:center;border-radius:50%;width:34px;height:34px;background:#e7efe3;border:3px double #92a692;font:22px var(--x-title);color:#194636;box-shadow:none}
html body .inkBoardLine .ws-account-text{display:grid;gap:2px;text-align:left;min-width:0;max-width:110px}
.inkBoardLine .ws-account-text>*{white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
html body .inkBoardLine .ws-account-text b{font:600 14px system-ui;color:#193d31}
html body .inkBoardLine .ws-account-text small{font:11px system-ui;color:#62746a}
html body .ws-shell .inkBoardLine .inkNewActivity,html body .ws-shell .ws-welcome .hero27actions .mainBtn{
 display:inline-flex;align-items:center;justify-content:center;gap:6px;margin:0;background:#1e4d3d;color:#fffcf4;
 border:1px solid #163d32;outline:1px solid #bdab79aa;outline-offset:-4px;border-radius:6px;font:600 14px system-ui;padding:0 16px;height:41px;box-shadow:none
}
html body .inkBoardLine .ws-menu{right:0;left:auto;width:min(246px,85vw);max-height:55dvh;overflow:auto;background:#fffdf4;border:1px solid #cdbf9e;box-shadow:0 8px 30px #30292020;border-radius:9px;color:#21493b;padding:8px}
.inkBoardLine .ws-menu [role=status]{display:block;padding:8px;font-size:13px}
html body .inkBoardLine .ws-menu-item{display:flex;gap:8px;align-items:center;justify-content:space-between;padding:10px;white-space:normal;overflow-wrap:anywhere;color:#21493b}
html body .inkBoardLine :is(.ws-menu-item:hover,.ws-menu-item[aria-checked=true],.ws-account:hover,.ws-top-right>.ws-btn:hover){background:#e7eddf}
html body [data-st-credits] {--stcr-accent:#2f644c;--stcr-accent-deep:#204836;--stcr-accent-ink:#204836;--stcr-soft:#edf2e6;--stcr-soft-2:#e5eddf;--stcr-line:#dadac7}
html body [data-st-credits] .stcr-pill,html body [data-st-credits] .stcr-topup{background:none;color:#214638;border:0;box-shadow:none;text-shadow:none;padding:0 3px;min-height:34px;border-radius:5px}
html body [data-st-credits] .stcr-pill :is(.stcr-pill-num,.stcr-pill-suffix){color:inherit;font-variant-numeric:tabular-nums}
html body [data-st-credits] .stcr-pill-suffix{font-weight:400}
html body [data-st-credits] .stcr-topup{color:#87501f;border:1px solid #d7c39f;padding:4px 10px;background:#fcf7e9;height:30px;min-height:30px;font:500 13px system-ui}
html body [data-st-credits] .stcr-pill:hover{background:#e6efdf}
html body [data-st-credits] .stcr-topup:hover{background:#f7edcf}
html body [data-st-credits] .stcr-info{color:#74613d}
html body [data-st-credits] .stcr-panel{background:#fffdf6;border:1px solid #d4c8ad;border-radius:12px;width:min(340px,calc(100vw - 24px));max-height:76dvh;overflow:auto;color:#183e30}
html body .inkBoardLine .stcr-wrap--top{position:relative;padding-right:20px;gap:9px;display:flex;align-items:center}
.inkBoardLine .stcr-wrap--top:after{content:'';position:absolute;right:0;height:25px;border-right:1px solid #dcdaca}
html body .inkBoardLine .stcr-pill-num{font:600 16px system-ui}
.inkCoin{flex:none;box-sizing:border-box;display:inline-grid;place-items:center;width:19px;height:19px;border:3px double #906528;background:#efd08c;border-radius:50%;box-shadow:inset 0 0 0 2px #ffe3a5}
.inkCoin:before{content:'';width:4px;height:4px;border:1px solid #875e26;background:#fff3d4}
.stcr-wrap--dock .inkCoin{width:15px;height:15px}
html body [data-study-pages] .ws-shell .ws-welcome{border:1px solid #e1d4b8;border-radius:14px;min-height:244px;padding:30px clamp(20px,4cqw,46px);box-shadow:none;justify-content:center}
html body [data-study-pages] .ws-shell .ws-welcome .ws-welcome-copy{display:grid;justify-items:start;align-content:center;gap:14px;max-width:68%}
html body .ws-shell .ws-welcome h1{font:clamp(30px,3.6cqw,42px)/1.22 var(--x-title);letter-spacing:.075em;margin:0;color:#173e31}
.ws-kicker{display:flex;align-items:center;gap:14px;font:600 14px var(--x-book);letter-spacing:2px;color:#815321}
.ws-kicker:after{content:'';width:54px;height:1px;background:linear-gradient(90deg,#b49763,transparent)}
html body .ws-host[data-study-pages] .ws-shell .ws-welcome .meta27{display:flex!important;flex-wrap:wrap;gap:7px 0;margin:0 0 10px;color:#385348;font:14px system-ui}
.meta27 span+span:before{content:'';display:inline-block;vertical-align:middle;height:12px;border-left:1px solid #acac91;margin:0 13px}
html body .ws-shell .ws-welcome .hero27actions{display:flex;gap:11px}
html body .ws-shell .ws-welcome .hero27actions button{font:600 14px system-ui;background:#fffdf5d9;color:#193e32;border:1px solid #cfcab4;box-shadow:none;border-radius:7px;padding:0 15px;height:38px}
html body .ws-shell .ws-welcome .hero27actions button:hover,html body .ws-shell .inkBoardLine .inkNewActivity:hover{filter:brightness(.94)}
html body .ws-shell .ws-ov-grid{background:#fffdf6;border:1px solid #dcdccc;gap:0;overflow:hidden;border-radius:10px}
html body .ws-shell .ws-ov-grid .ws-ov-card{min-height:82px;display:flex;justify-content:center;border:0;background:none;box-shadow:none;padding:12px;gap:12px}
html body .ws-shell .ws-ov-grid .ws-ov-card+.ws-ov-card:before{content:'';position:absolute;left:0;top:20%;height:60%;width:1px;background:#dedccc}
html body .ws-shell .ws-ov-grid .ws-ov-card{position:relative}
@container board (max-width:1030px){
 html body [data-study-pages] .ws-shell .inkBoardLine.ws-top{gap:10px}
 html body .inkBoardLine .ws-top-right{gap:6px}
 html body .inkBoardLine .ws-account-text,.inkBoardLine kbd{display:none}
 html body .inkBoardLine .stcr-wrap--top{padding-right:9px;gap:4px}
}
@container board (max-width:805px){
 html body [data-study-pages] .ws-shell .inkBoardLine.ws-top{display:grid;grid-template-columns:1fr auto auto;gap:9px;min-height:0;padding:10px 0;margin-bottom:12px}
 html body .ws-shell .inkBoardLine .ws-ink-find{grid-row:2;grid-column:1/-1;max-width:none}
 html body .ws-host .inkBoardLine h1{font-size:21px;gap:5px;letter-spacing:1px;margin:0}
 html body [data-study-pages] .ws-shell .ws-welcome .ws-welcome-copy{max-width:100%}
 html body [data-study-pages] .ws-shell .ws-welcome{padding:22px 16px;min-height:195px;background-position:64% center}
 html body .ws-shell .ws-welcome .hero27actions{gap:5px}
 html body .ws-shell .ws-welcome .hero27actions button{font-size:13px;padding:0 9px}
}
@container board (max-width:550px){
 html body [data-study-pages] .ws-shell .inkBoardLine.ws-top{grid-template-columns:1fr auto;position:relative;gap:5px}
 html body .inkBoardLine .ws-top-right{grid-column:1/-1;grid-row:3;justify-content:space-between;margin:0}
 html body .inkBoardLine .ws-top-right .stcr-wrap--top{margin-right:auto}
 html body .inkBoardLine .ws-ink-find{grid-row:2}
 html body .ws-shell .inkBoardLine .inkNewActivity{height:37px;font-size:13px;padding:0 11px}
 html body .inkBoardLine .ws-menu{right:0}
 html body .ws-shell .ws-ov-grid{grid-template-columns:repeat(2,minmax(0,1fr))}
 html body .ws-shell .ws-ov-grid .ws-ov-card{min-height:68px;gap:5px;padding:6px}
 html body .ws-shell .ws-ov-grid .ws-ov-card:nth-child(3):before{display:none}
 html body .ws-shell .ws-ov-grid .ws-ov-ic{height:40px;width:40px}
 html body .ws-shell .ws-welcome .hero27actions button{padding-inline:7px;font-size:12px}
 html body .ws-host[data-study-pages] .ws-shell .ws-welcome .meta27{font-size:12px}
}
html body .ws-host[data-study-pages] .inkBoardLine .stcr-wrap .stcr-topup,html body .inkDialogue .stcr-wrap .stcr-topup{color:#82501f;background:#fff8e9;border:1px solid #d6c099;box-shadow:none;border-radius:5px}
html body .ws-host .meta27 span{white-space:normal;overflow-wrap:anywhere}
html body .ws-host .meta27 span:last-child{white-space:nowrap}
html body .ws-host .ws-shell .ws-welcome .ws-welcome-copy .hero27actions .mainBtn{height:38px}
.ws-host dialog[aria-label="站内消息"]{background:#fffdf5;color:#193f33;box-shadow:0 16px 60px #1b2e2633;outline:1px solid #c9ba96;outline-offset:-6px}
.ws-host dialog[aria-label="站内消息"]::backdrop{background:#173a304a}
html body [data-phase]:has(>.inkDialogue,>header .inkDialogue),html body [data-conversation-content]:has([data-composer-card]){
 --dsw-alias-bg-base:#faf9f3;--dsw-alias-bg-layer:#fffdf6;--dsw-alias-label-primary:#20382f;--dsw-alias-label-secondary:#597060;
 --dsw-alias-border-subtle:#dedbca;--dsw-alias-brand-primary:#22553e;background:#faf9f3;color:#20382f
}
html body header[data-window-drag]:has(.inkDialogue){padding:0;background:#faf9f3;min-width:0;height:auto}
.inkDialogue{container:talk / inline-size;min-width:0;max-width:100%;--st-accent:#26513f;--st-accent-text:#244e3f;--st-accent-soft:#e4ecdf}
html body .inkDialogue .inkProjectName{padding:10px 15px;font:600 18px/1.4 var(--x-book);background-image:linear-gradient(90deg,#fbf5e9 8%,#fbf4e7cf 43%,#fbf4e72b),var(--inkBridge)}
html body .inkDialogue .inkLink{color:#486555;font:12px system-ui;white-space:nowrap;flex:none}
html body .inkDialogue button.inkLink{padding:6px;border:1px solid #d7b99a;background:#fff6e9;color:#8a3d20;border-radius:5px;cursor:pointer}
html body [data-study-shell].st-recent-pop{border:1px solid #d5c9aa;box-shadow:0 9px 28px #243c3022;background:#fffdf5;border-radius:10px}
html body [data-study-shell].st-recent-pop .st-recent-item:hover{background:#e7eddf}
html body [data-conversation-scroll]{background:#faf9f3;color:#20382f}
html body [data-conversation-scroll] :is(h1,h2,h3,h4){font-family:var(--x-book);color:#193e32;line-height:1.45}
html body [data-conversation-scroll] :is(p,li){line-height:1.86;color:#223a32}
html body [data-conversation-scroll] :is(strong,li::marker,a){color:#235442}
html body [data-conversation-scroll] blockquote{border-inline-start:3px solid #9f7442;background:#f4efdf;padding:8px 14px}
html body [data-conversation-scroll] hr{border-color:#d8d8c7}
html body [data-conversation-scroll] table :is(td,th){border-color:#d6dbcc}
html body [data-conversation-scroll] th{background:#e7eedf;color:#224d39}
html body [data-composer-seat]{background:#faf9f3;container:composer / inline-size}
html body [data-composer-seat] [data-composer-card]{background:#fffef8;border:1px solid #bbcebc;border-radius:16px;box-shadow:0 3px 16px #1f37260a;min-width:0}
html body [data-composer-seat] [data-composer-card]:focus-within{border-color:#63816b;box-shadow:0 0 0 3px #73937217}
html body [data-composer-card] [class*="_row"]:has(.sx-dock){gap:6px;overflow:visible;flex-wrap:wrap;min-width:0;padding:6px 10px}
html body [data-composer-card] [class*="_tools"]:has(.sx-dock){min-width:0;flex:1 1 auto;flex-wrap:wrap;align-items:center}
html body [data-composer-card] [class*="_trailing"]{margin-left:auto;max-width:100%;align-items:center}
html body [data-composer-card] .sx-dock{flex:0 0 auto;max-width:100%;border-radius:6px;padding-inline:4px;min-height:32px;align-items:center}
html body [data-composer-card] .sx-dock button:first-child span{overflow:visible;max-width:none;white-space:nowrap;font-size:13px}
html body [data-composer-card] :is(button[class*="_primary"],button[data-sending]){background:#225340;box-shadow:none;color:#fffef7;border-radius:50%}
html body [data-composer-card] button[class*="_primary"]:disabled{background:#708a7b}
html body [data-composer-card] [class*="_add"]{background:#f4f4ea;color:#284937}
html body [data-composer-card] [class*="_triggerLabel"]{color:#234938;max-width:min(184px,43cqw)}
html body .inkDialogue .inkProjectName{display:flex;gap:8px;align-items:center;overflow:visible;position:relative;z-index:32;padding-block:6px}
html body .inkDialogue .inkProjectName .st-avatar{display:inline-flex}
html body .inkProjectName .st-avatar-btn i{border-radius:50%;background:#edf0e5;color:#1c4737;box-shadow:none;font:19px var(--x-title);border:3px double #81987f}
.inkProjectName .st-avatar-btn .st-lbl{display:none}
.inkProjectName .st-avatar-pop{font:14px system-ui;max-width:83cqw}
html body [data-composer-seat] [data-composer-card] [class*="_trigger"] [class*="_triggerLabel"]{max-width:min(180px,56cqw)}
html body [data-composer-card] :is([class*="_tools"],[class*="_modes"]) button:not(.sx-dock button){color:#244839;border-radius:6px;border:1px solid #d9dfd1;background:#fcfcf6;box-shadow:none}
html body [data-composer-card] [class*="_tools"] button:is([aria-pressed=true],[aria-expanded=true]){background:#e0ebda;border-color:#80977c}
html body [data-composer-card] .sx-dock button{height:auto;min-height:31px}
html body [data-composer-card] textarea{color:#203c32}
@container board (max-width:550px){
 html body .ws-host[data-study-pages] .ws-shell .ws-welcome{background-image:linear-gradient(90deg,#fbefdc 1%,#f9efdfaf 55%,#f9efdf80),var(--ink-scene37)}
 html body .ws-host .ws-welcome .meta27 span+span:before{margin:0 8px}
}

html body .inkDialogue .inkProjectName .st-avatar-btn{padding:0;background:none;border:0;box-shadow:none}
html body .inkDialogue button.inkLink{padding-inline:4px}
html body .inkDialogue .inkProjectName .st-avatar-pop{white-space:normal}
html body .inkDialogue .inkProjectName .st-avatar-btn:hover i{background:#d7e6ce}
html body [data-composer-dock]{color:#627268;font-size:12px}
html body .inkDialogue .inkProjectName{padding:5px 12px 5px 6px;gap:6px;min-height:42px;box-sizing:border-box}
.inkSubject{flex:1;min-width:0;text-overflow:ellipsis;overflow:hidden}
.inkProjectName .inkBalance{position:absolute;right:12px;bottom:0;visibility:hidden;pointer-events:none;height:0;overflow:hidden}
html body .inkProjectName .inkLink,html body .inkProjectName .st-chip{padding:3px 6px;background:#fdfbf0df;color:#42604d;border-radius:4px;font:12px system-ui}
html body .inkProjectName .st-avatar-pop{background:#fffdf6;color:#244739;border:1px solid #d9d5c3;box-shadow:0 12px 28px #324c3421;border-radius:9px}
html body .inkProjectName .st-avatar-pop button[role=menuitem] em{color:#83582e}
html body .inkProjectName .st-avatar-pop button[role=menuitem]:hover{background:#e9efe4}
html body .inkDialogue .inkConversationBar{display:flex;align-items:center;gap:5px;padding:6px 12px 7px 16px;border-bottom:1px solid #d8d9cb;position:relative;z-index:30;background:#faf9f3;flex-wrap:wrap}
.inkConversationBar .inkTalk{margin-right:auto;font-size:21px}
html body .inkDialogue .inkConversationBar .st-projswitch{box-sizing:border-box;flex:none;min-height:34px;gap:6px;font:600 13px system-ui;background:#eef2e9;color:#244b3f;border:1px solid #d2dbcc;border-radius:6px;padding:0 10px;margin:0}
html body .inkDialogue .inkConversationBar .st-projswitch .st-title{font:inherit;color:inherit;padding:0}
html body .inkDialogue .st-projswitch .st-chev{color:inherit}
.inkChatTools{display:inline-flex;align-items:center;gap:3px}
.inkChatTools:before{content:"";width:1px;height:17px;background:#d7dcca;margin:0 5px}
.inkMore{position:relative}
html body .inkDialogue :is(.inkChatTools button,.inkMore>button,.inkProjectName .st-iconbtn){
 box-sizing:border-box;display:inline-flex;align-items:center;justify-content:center;flex:none;gap:5px;min-width:34px;height:34px;padding:0 7px;width:auto;
 background:none;box-shadow:none;border:none;border-radius:6px;color:#254e3e;font:14px system-ui;cursor:pointer
}
html body .inkDialogue .inkChatTools :is(.st-recent-count,.st-chev){display:none}
html body .inkDialogue .inkChatTools :is(.st-recent-label,.st-newchat-btn>span){display:inline}
html body .inkDialogue .inkChatTools svg{width:17px;height:17px;color:inherit}
.inkMoreList{position:absolute;top:calc(100% + 6px);right:0;padding:6px;border-radius:9px;border:1px solid #d6d7c7;box-shadow:0 10px 32px #283d2e22;background:#fffdf5;min-width:164px}
html body .inkDialogue .inkMoreList button{display:flex;align-items:center;gap:10px;cursor:pointer;width:100%;justify-content:flex-start;height:39px;padding:0 12px;color:#234937;font:14px system-ui;background:none;border:0;border-radius:5px;box-shadow:none}
html body .inkDialogue .inkMoreList button.st-btn{justify-content:center;margin-bottom:4px}
html body .inkDialogue .inkConversationBar button:is(:hover,[aria-expanded=true]),html body .inkDialogue .st-iconbtn:hover{background:#e5ecdf}
html body .inkDialogue button:focus-visible{outline:2px solid #637f66;outline-offset:1px}
html body .inkDialogue .inkChatTools button:focus-visible{outline:2px solid #637f66}
html body:has(.inkDialogue) [data-composer-card] button.dsh-image-quick-button{display:none!important}
html body [data-composer-card] [class$="_tools"] button:is([class$="_add"],[aria-label^="访问模式"]){border-color:transparent;background:transparent}
html body [data-composer-card] [class$="_tools"] button:is([class$="_add"],[aria-label^="访问模式"]):hover{background:#e8eee2}
html body [data-composer-card] .dsh-ig-pill-button{background:#fcfbf4!important;border:1px solid #d6ddce!important;color:#2a4d3e!important;min-height:32px}
html body [data-composer-card] .dsh-ig-pill-button svg{display:none}
html body [data-composer-card] [class$="_trailing"] button[class$="_primary"]{background:#245340;color:#fffdf7;box-shadow:none}
html body [data-composer-card] [class$="_trailing"] button[class$="_primary"]:disabled{background:#718879}
@container talk (max-width:478px){
 html body .inkDialogue .inkChatTools :is(.st-recent-label,.st-newchat-btn>span){display:none}
 html body .inkDialogue .inkChatTools button,html body .inkDialogue .inkMore>button{width:36px;padding:0}
 html body .inkDialogue .inkConversationBar{padding-inline:12px 7px;gap:2px}
 html body .inkDialogue .inkProjectName{font-size:16px}
}
@container talk (max-width:360px){
 .inkConversationBar .inkTalk{font-size:18px}
 .inkChatTools:before{display:none}
 html body .inkDialogue .inkConversationBar .st-projswitch{padding:0 5px;gap:3px}
 html body .inkDialogue .inkConversationBar .st-projswitch>svg{display:none}
}
@container composer (max-width:510px){
 html body [data-composer-seat] [data-composer-card] [class$="_trigger"] [class$="_triggerLabel"]{max-width:clamp(90px,calc(100cqw - 356px),142px);font-size:12px}
 html body [data-composer-card] [class$="_row"]:has(.sx-dock){gap:4px;padding-inline:7px}
}
@container composer (max-width:400px){
 html body [data-composer-seat] [data-composer-card] [class$="_trigger"] [class$="_triggerLabel"]{max-width:17cqw}
 html body [data-composer-card] [class$="_tools"] button[aria-label^="访问模式"]{padding:2px;width:30px;justify-content:center}
 html body [data-composer-card] [class$="_tools"] button[aria-label^="访问模式"] svg:not(:first-child){display:none}
}

@media(max-width:900px){
 body:has([class$="_leadingSeat"] button[aria-label="打开侧边栏"]) .inkProjectName .st-iconbtn{visibility:hidden}
}
html body [data-composer-seat] [data-composer-card] [class$="_tools"] button:is([class$="_add"],[aria-label^="访问模式"]):not(:hover){
 background:transparent;border-color:transparent
}
html body [data-composer-seat] [data-composer-card] [class$="_trailing"] button[class$="_primary"]:disabled{background:#728b7c;color:white}
@container composer (max-width:370px){
 html body [data-composer-card] [class$="_row"]:has(.sx-dock){gap:7px;padding-inline:10px}
 html body [data-composer-card] [class$="_tools"]:has(.sx-dock){gap:8px;flex:1 0 100%}
 html body [data-composer-seat] [data-composer-card] [class$="_trigger"] [class$="_triggerLabel"]{max-width:calc(100cqw - 175px)}
}
`
