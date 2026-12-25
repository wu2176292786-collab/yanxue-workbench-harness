export const workspaceCss=`
.md-entry:has(.dw){--md-line:#dfe7ec;--md-accent:#00796f;--md-muted:#677f89;--md-soft:#f3f7f8;--md-ground:#edf1f3;--md-dot:#cdd9de;--dw-tint:#e5f5f2;color:#152e38;overflow:hidden;background:var(--md-paper)}
.md-entry[data-night=true]:has(.dw){--md-line:#344854;--md-paper:#182730;--md-accent:#72dac8;--md-muted:#a5bac5;--md-soft:#21343e;--md-ground:#101c24;--md-dot:#294450;--dw-tint:#143e3a;color:#eefbfc}
.dw,.dw *{box-sizing:border-box}
.dw{height:100%;overflow:hidden;line-height:1.5;font-family:"PingFang SC","Microsoft YaHei",system-ui,sans-serif;--pad:clamp(13px,1.45cqw,21px)}
.dw button,.dw select,.dw summary{transition:background .14s,color .14s,border-color .14s}
.dw button{display:inline-flex;align-items:center;justify-content:center;gap:7px;font-size:13px;font-weight:500}
.dw button>svg{flex:none}
.dw button:enabled:hover{background:var(--md-soft);color:var(--md-accent)}
.dw button:disabled{opacity:.44}
.dw input,.dw select,.dw button,.dw textarea{border-radius:8px}
.dw input[type=checkbox],.dw progress,.dw input[type=range]{accent-color:var(--md-accent)!important}
.dw button.md-primary,.dw button.md-primary:enabled:hover{background:#00796e;color:#fff;border-color:#00796e;padding:9px 14px;font-weight:600}
.dw button.md-primary:enabled:hover{background:#00645c}
.dw button[aria-pressed=true]{box-shadow:none;background:var(--dw-tint);color:var(--md-accent);border-color:var(--md-accent)}
.dw .md-head{padding:0 var(--pad);height:64px;gap:10px;flex:none;flex-wrap:nowrap;white-space:nowrap}
.dw .md-head strong{font-size:17px;order:0}
.dw .md-head strong svg{fill:none;background:#00796e;padding:7px;border-radius:10px;color:#fff}
.dw .md-head>button:not(.md-primary,.dw-review-open){padding:7px;border-color:transparent;color:var(--md-muted)}
.dw .md-head>button{order:3;flex:none}
.dw .md-head>.dw-sync{order:2;color:var(--md-muted);opacity:1;font-size:12px;margin-right:auto}
.dw .md-head>.dw-review-open{order:4;padding:9px 14px;font-weight:600}
.dw .md-head>.dw-export{order:5}
.dw .md-head>.dw-removed{font-size:12px}
.dw .md-head .dw-sync>svg{color:var(--md-accent)}
.dw .md-head>button:not(.dw-sync,.md-primary,.dw-review-open):hover{color:var(--md-accent)}
.dw-work{position:relative;flex:1;min-height:0;display:flex;overflow:hidden;border-bottom:1px solid var(--md-line)}
.dw-left,.dw-summary,.dw .dw-inspector{display:flex;flex-direction:column;min-width:0;flex:none;gap:0;padding:0;background:var(--md-paper);overflow:hidden}
.dw-left{width:clamp(205px,18cqw,274px);border-right:1px solid var(--md-line)}
.dw .dw-inspector,.dw-summary{width:clamp(285px,24cqw,370px);border-left:1px solid var(--md-line)}
.dw .dw-listhead{height:60px;flex:none;display:flex;align-items:center;gap:10px;padding:0 var(--pad);font-size:15px}
.dw .dw-listhead>b{background:var(--md-soft);font-weight:600;color:var(--md-muted);font-size:12px;padding:1px 7px;border-radius:5px}
.dw .dw-listhead>button,.dw .dw-tabs>button:last-child{margin-left:auto;padding:6px;border:none;color:var(--md-muted)}
.dw .dw-add{height:39px;margin:0 18px 12px;border:1px dashed #81c3be;font-weight:600;color:var(--md-accent)}
.dw .dw-rows{padding:1px 12px 12px;flex:1;overflow:auto;scrollbar-width:thin}
.dw .dw-item{width:100%;padding:12px 10px;margin-bottom:6px;text-align:left;justify-content:flex-start;gap:14px;border-color:transparent;border-radius:10px}
.dw .dw-item[aria-pressed=true]{border-color:#50baad;background:var(--dw-tint)}
.dw .dw-thumb{display:flex;align-items:center;justify-content:center;width:46px;height:68px;flex:none}
.dw-thumb>.md-art{border-radius:2px;max-height:100%;width:auto;max-width:100%;height:auto;box-shadow:0 1px 5px #10253121}
.dw .dw-desc{display:grid;gap:4px;min-width:0}
.dw-desc b{white-space:nowrap;text-overflow:ellipsis;overflow:hidden;font-size:13px;font-weight:600}
.dw .dw-desc small{font-size:11.5px;white-space:normal}
.dw-status{font-size:11px;font-weight:500;display:flex;align-items:center;gap:5px;color:var(--md-muted)}
.dw-item[aria-pressed=true] .dw-status,.dw-status[data-state=locked]{color:var(--md-accent)}
.dw-status:before{content:'';width:6px;height:6px;background:currentColor;border-radius:50%}
.dw-status:is([data-state=review],[data-state=recheck]){color:#ba680e}
.dw-project{border-top:1px solid var(--md-line);margin:0 16px;flex:none;padding:5px 0}
.dw-project button{display:flex;justify-content:flex-start;width:100%;padding:12px 4px;border:none;align-items:flex-start;text-align:left;gap:12px;color:var(--md-muted)}
.dw-project svg{margin-top:3px}
.dw-project button>span{color:inherit;display:grid;gap:4px;font-weight:600;min-width:0;font-size:12px}
.dw-project small{font-weight:400;text-overflow:ellipsis;overflow:hidden;white-space:nowrap}
.dw-project button>svg:last-child{margin-left:auto;align-self:center}
.dw-swatches{display:flex;gap:5px;height:22px}
.dw-swatches i{flex:1;border-radius:5px;border:1px solid #00000006}
.dw-project .dw-swatches{width:116px;height:10px;gap:4px;margin-top:3px}
.dw-project .dw-swatches i{border-radius:3px}
.dw-middle{flex:1;min-width:0;display:flex;flex-direction:column;background:radial-gradient(var(--md-dot) .65px,transparent .72px) 0 0/17px 17px,var(--md-ground)}
.dw-tools,.dw-tabs{display:flex;align-items:center;flex:none;height:58px;gap:4px;background:var(--md-paper);border-bottom:1px solid var(--md-line);padding:0 clamp(9px,1.2cqw,18px)}
.dw-tools>button,.dw-foot button,.dw .dw-zoom button{background:transparent;border:0;padding:7px}
.dw-tools>em{background:var(--md-line);width:1px;height:19px;margin:0 5px}
.dw-toggle{display:flex;align-items:center;gap:2px;padding:3px;border-radius:9px;background:var(--md-soft);margin-right:auto}
.dw-toggle button{border:0;background:transparent;color:var(--md-muted);font-weight:600;font-size:12px;padding:7px 12px;white-space:nowrap}
.dw-toggle button[aria-pressed=true]{background:var(--md-paper);box-shadow:0 1px 4px #002e3e20;color:var(--md-accent);border-radius:6px}
.dw .md-artboard{flex:1;min-height:0;grid-template-rows:auto minmax(0,1fr) auto;gap:0;padding:0 18px 22px;overflow:hidden;container-type:size}
.dw .dw-paper-name{margin:17px auto 9px;display:flex;align-items:center;justify-content:space-between;font-size:13px;width:min(100%,max(270px,calc((100cqh - 64px)*var(--page-ar,.665))))}
.dw .md-stage{padding:1px 0 14px;scrollbar-width:thin}
.dw .md-artboard .md-art{box-shadow:0 2px 12px #1933441f,0 0 0 1px #19334409}
.dw .md-artboard>[role=alert]{font-size:12px;padding:5px 8px;color:#914707;border-radius:7px;background:#fff4db}
.dw .dw-tabs{gap:clamp(8px,2cqw,27px);justify-content:flex-start}
.dw .dw-tabs>button{white-space:nowrap;font-size:13px;font-weight:600;height:100%;border:0;border-radius:0;background:none;padding:0;color:var(--md-muted);position:relative}
.dw .dw-tabs>button[aria-pressed=true]{color:var(--md-accent)}
.dw .dw-tabs>button[aria-pressed=true]:after{content:'';position:absolute;inset:auto 0 -1px;height:3px;background:var(--md-accent);border-radius:4px}
.dw .dw-inside,.dw-summary{padding:var(--pad);display:flex;flex-direction:column;gap:15px;overflow:auto;flex:1;scrollbar-width:thin;overflow-wrap:anywhere;font-size:13px}
.dw .dw-inside>*{flex:none}
.dw .dw-inside textarea{width:100%;resize:vertical;padding:9px;border:1px solid var(--md-line);font:inherit;color:inherit;background:var(--md-paper)}
.dw .dw-greeting h3{font-size:16px;font-weight:600;margin:2px 0 6px}
.dw-quick{display:grid;grid-template-columns:1fr 1fr;gap:10px;margin:4px 0 8px}
.dw-quick>button{justify-content:flex-start;padding:11px 9px;white-space:nowrap;font-weight:600;gap:7px}
.dw-quick svg{box-sizing:content-box;background:#eee9fc;color:#7956d6;border-radius:7px;padding:6px}
.dw-quick button:nth-child(2) svg{background:#dff4ee;color:#007e6d}
.dw-quick button:nth-child(3) svg{background:#fff0df;color:#c46413}
.dw-quick button:nth-child(4) svg{background:#e5edff;color:#3167dc}
.dw-stylehead{display:flex;align-items:center;justify-content:space-between;border-top:1px solid var(--md-line);padding-top:20px}
.dw-stylehead button{color:var(--md-accent);font-weight:600;padding:1px;border:0;font-size:12px}
.dw .dw-themes{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:8px}
.dw .dw-themes button{background:transparent;padding:0;font-size:12px;display:grid;grid-template-columns:minmax(0,1fr);border:0;text-align:left;line-height:1.6;font-weight:600}
.dw-themes button>span{position:relative;aspect-ratio:1;overflow:hidden;border-radius:9px}
.dw-themes button[aria-pressed=true]>span{outline:2px solid var(--md-accent);outline-offset:2px}
.dw-themes .md-art{width:114%;transform:translate(-7%,-22%);pointer-events:none}
.dw-themes i{border:2px solid white;background:#00796e;border-radius:20px;color:white;display:grid;place-items:center;position:absolute;top:5px;right:4px;width:20px;height:20px}
.dw .dw-assets{font-weight:600;padding:9px}
.dw-inside .md-chat-log:empty{display:none}
.dw-inside .md-chat-log p:first-child{background:#00796e}
.dw .md-chat-diff figure .md-art{max-height:230px;width:auto}
.dw .dw-message{margin-top:auto;order:20;padding-top:10px}
.dw-hints{display:flex;gap:6px;flex-wrap:wrap;margin-bottom:10px}
.dw .dw-hints button{background:var(--md-soft);font-size:11px;padding:6px 9px;border:0;border-radius:6px}
.dw .dw-inspector .md-chat-input{border:1px solid var(--md-line);padding:11px 12px;border-radius:13px;box-shadow:0 2px 11px #0e344309}
.dw .dw-inspector .md-chat-input:focus-within{border-color:var(--md-accent)}
.dw .dw-inspector .md-chat-input textarea{border:0;padding:0!important;outline:none;resize:none;font-size:13px;background:transparent}
.dw .md-chat-input>div,.dw .md-chat-input small{display:flex;align-items:center;gap:6px}
.dw .md-chat-input small{margin-right:auto;font-size:11px}
.dw .md-chat-input small svg{color:var(--md-accent)}
.dw .md-chat-input .md-primary{padding:7px}
.dw .dw-fields{display:grid;grid-template-columns:repeat(4,1fr);gap:5px}
.dw .dw-fields button{padding:7px 1px;font-size:12px}
.dw .dw-inspector details{border-bottom:1px solid var(--md-line);padding-bottom:12px}
.dw-inside .md-line{flex-wrap:wrap}
.dw .dw-inspector fieldset{min-width:0}
.dw .dw-foot{display:flex;align-items:center;position:relative;height:43px;flex:none;padding:0 16px;gap:10px;font-size:12px}
.dw .dw-foot button,.dw-foot small{font-size:12px;color:var(--md-muted)}
.dw .dw-foot>small{margin:0 auto;color:var(--md-muted)}
.dw .dw-foot button:not(:disabled):hover{color:var(--md-accent)}
.dw .dw-zoom{display:flex;gap:6px;align-items:center;margin-left:auto}
.dw .dw-zoom button{color:inherit}
.dw .dw-zoom input{width:min(9cqw,128px);padding:0}
.dw .dw-batch>button:first-child{display:none}
.dw-batch{display:contents}
.dw .dw-warning,.dw .dw-running{width:100%;background:#fff3de;color:#94500f;font-size:12px;display:flex;align-items:center;gap:8px;justify-content:center;padding:6px 10px;border:0;border-radius:0;flex-wrap:wrap}
.dw .dw-running{background:var(--dw-tint);color:var(--md-accent)}
.dw .dw-summary{flex:0 0 clamp(285px,24cqw,370px);padding-top:0}
.dw-summary .dw-listhead{padding:0;border-bottom:1px solid var(--md-line)}
.dw .md-facts{border:0;padding:0}
.dw .md-facts .md-tools>b:first-child{color:var(--md-accent)!important;font-size:16px}
.dw .md-facts .md-tools{display:grid;gap:10px}
.dw .md-facts .md-tools progress{width:100%}
.dw-overview{overflow:auto;flex:1;padding:var(--pad)}
.dw-overview header{display:flex;gap:8px;align-items:center;font-size:16px;margin:0 0 18px;flex-wrap:wrap}
.dw-overview header select{margin-left:auto;font-size:13px}
.dw-grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(min(100%,var(--tile)),1fr));gap:14px}
.dw-grid .dw-item{display:flex;flex-direction:column;gap:12px;align-items:stretch;padding:14px;border-color:var(--md-line);margin:0}
.dw-grid .dw-thumb{width:100%;height:calc(var(--tile)*1.22);background:var(--md-soft);padding:6px;border-radius:4px}
.dw-grid[data-list=true]{display:flex;flex-direction:column}
.dw-grid[data-list=true] .dw-item{flex-direction:row}
.dw-grid[data-list=true] .dw-thumb{width:72px;height:75px}
.dw-grid:not([data-list=true]) .dw-item[data-shape=banner]{grid-column:1/-1}
.dw-grid:not([data-list=true]) .dw-item[data-shape=banner] .dw-thumb{height:auto;min-height:80px}
.dw-dialog{color:inherit;background:var(--md-paper);border:1px solid var(--md-line);width:min(94vw,590px);border-radius:17px;max-height:90dvh;padding:0;overflow:auto;box-shadow:0 28px 100px #0b25313b;overscroll-behavior:contain}
.dw-dialog::backdrop{background:#112f4170;backdrop-filter:blur(3px)}
.dw-dialog>header{padding:14px 22px;display:flex;justify-content:space-between;align-items:center;position:sticky;top:0;background:var(--md-paper);border-bottom:1px solid var(--md-line);z-index:3}
.dw-dialog>header>button{border:0;padding:6px}
.dw-dialog h2{font-size:17px;margin:0}
.dw-body{padding:20px 24px;line-height:1.6;overflow-wrap:anywhere}
.dw-body p{margin:8px 0 12px}
.dw-body label:not(:has(input[type=checkbox])){display:grid;gap:5px}
.dw-body .md-quote{border:0!important;padding:0!important}
.dw-body .md-quote>summary{font-size:15px;font-weight:600}
.dw-body .md-quote .md-tools{display:grid;grid-template-columns:minmax(0,1fr);padding:16px 0;border-top:1px solid var(--md-line);margin-top:14px}
.dw-body .md-quote .md-tools p{margin:0}
.dw-body .md-quote img{width:100%;height:auto;max-height:300px;object-fit:contain;background:var(--md-soft)}
.dw-body .md-quote a{color:var(--md-accent);text-align:center}
.dw .dw-starter{width:min(94vw,656px)}
.dw-starter form{display:grid;gap:12px}
.dw-starter .dw-themes{max-width:360px}
.dw .dw-options{margin:0 0 8px;padding:0;border:none;display:grid;gap:8px;min-width:0}
.dw .dw-options section{display:flex;align-items:center;gap:8px;border:1px solid var(--md-line);padding:10px 14px;border-radius:10px;flex-wrap:wrap}
.dw .dw-options section[data-on=true]{background:var(--md-soft)}
.dw .dw-options section>label{display:flex;align-items:center;gap:7px;font-weight:600;margin-right:auto}
.dw .dw-options section>div{display:flex;gap:7px;align-items:center;flex-wrap:wrap}
.dw-options input[type=number]{width:77px}
.dw-options select{max-width:145px}
.dw .dw-options div label{color:var(--md-muted);font-size:11px}
.dw .dw-options :is(select,input){font-size:13px;color:inherit}
.dw-options input[type=checkbox]{width:16px;height:16px;margin:0}
.dw .dw-wide{width:min(92vw,1100px)}
.dw .dw-proof{width:min(94vw,1060px)}
.dw-proof .md-art{width:auto;max-width:100%;max-height:68dvh}
.dw .dw-proof small{margin-top:15px;text-align:center}
.dw-affected{padding:12px 0;border-top:1px solid var(--md-line)}
.dw-empty{flex:1;min-height:0;display:grid;grid-template-columns:minmax(0,1fr) minmax(210px,29%);gap:7cqw;align-items:center;overflow:auto;padding:5cqw 10cqw;background:radial-gradient(var(--md-dot) .65px,transparent .72px) 0 0/17px 17px,var(--md-ground)}
.dw-empty h1{font-size:clamp(25px,3.1cqw,42px);font-weight:650;line-height:1.35;overflow-wrap:anywhere;margin:14px 0 20px}
.dw-empty p,.dw-empty small{color:var(--md-muted);margin:15px 0 26px}
.dw-empty button{margin:0 10px 6px 0}
.dw-empty button.md-primary,.dw-empty button:nth-of-type(2){padding:14px 20px;font-size:15px}
.dw .dw-empty button.md-primary,.dw .dw-empty button.md-primary:enabled:hover{display:inline-flex;padding:14px 20px}
.dw-cover{max-width:340px;width:100%;margin:auto;transform:rotate(4deg);position:relative;filter:drop-shadow(0 16px 20px #18323f26)}
.dw-cover:before{content:'';position:absolute;inset:0;transform:rotate(-11deg);background:#fff}
.dw .md-brief,.dw .md-visual{font-size:14px}
.dw .md-review,.dw .md-delivery,.dw .md-batch{font-size:14px}
/* The review dialog lives inside the single-line header. Its proof text must wrap independently. */
.dw .md-review{white-space:normal;overflow-wrap:anywhere}
.dw .md-review .md-comments,.dw .md-review .md-comments form{grid-template-columns:minmax(0,1fr)}
.dw .md-review :is(.md-compare,.md-proofs,.md-comments)>*{min-width:0}
.dw .md-review .md-art,.dw .md-template-preview .md-art,.dw .md-chat-diff .md-art{max-width:100%}
.dw .md-primary,.dw .dw-quick button{line-height:1.5}
@container (max-width:1180px){
  .dw .md-head>button:not(.dw-export)>span{display:none}
  .dw .md-head{height:56px;gap:6px}
  .dw .dw-listhead,.dw-tabs,.dw-tools{height:52px}
  .dw .dw-inspector{width:286px}
  .dw .dw-inside{gap:12px}
  .dw .dw-quick{gap:7px}
  .dw .dw-quick button{padding:9px 6px;font-size:12px}
  .dw .dw-hints button{font-size:11px;padding:5px}
  .dw .dw-foot{gap:3px;padding:0 8px}
  .dw .dw-foot>small{display:none}
  .dw .dw-toggle button{padding:6px 8px}
  .dw .dw-tools{gap:1px}
  .dw .dw-tools>button{padding:6px}
  .dw .dw-rows{padding:0 9px}
  .dw .dw-item{gap:10px;padding:11px 7px}
}
@container (max-width:1010px){
  .dw .dw-tools em,.dw .dw-tools .dw-hide-small{display:none}
  .dw .md-head strong{font-size:15px}
  .dw .dw-tools{padding-inline:7px}
}
@container (max-width:899.98px){
  .dw-left,.dw .dw-inspector,.dw .dw-summary{position:absolute;inset:0 auto 0 0;z-index:7;width:min(92%,340px);box-shadow:4px 10px 24px #10233120}
  .dw .dw-inspector,.dw .dw-summary{inset:0 0 0 auto}
  .dw .dw-backdrop{position:absolute;inset:0;background:#172f3c60!important;z-index:6;width:100%;border:none;border-radius:0}
  .dw .md-head{flex-wrap:wrap;height:auto;min-height:54px;padding:7px 10px}
  .dw .md-head>.dw-removed{font-size:11px}
  .dw .dw-empty{padding:6cqw}
}
@container (max-width:655px){
  .dw .md-head strong{font-size:14px;margin-right:auto}
  .dw .md-head strong svg{width:16px;height:16px;padding:5px}
  .dw .md-head>.dw-sync{order:5;margin:0;padding:2px;font-size:10px}
  .dw .md-head>.dw-removed{order:7}
  .dw .md-head>.dw-review-open,.dw .md-head>.dw-export{order:6;font-size:12px;padding:7px 9px}
  .dw .md-head>.dw-export span,.dw .md-head .dw-sync svg,.dw .dw-toggle svg,.dw .dw-foot .dw-fees,.dw .dw-zoom input{display:none}
  .dw .md-head:after{content:'';order:3;width:100%;height:0;flex-basis:100%}
  .dw .dw-tools{height:47px;gap:1px}
  .dw .dw-tools>button{padding:5px}
  .dw .dw-toggle button{padding:6px;font-size:11px}
  .dw .dw-foot{padding:0 6px;gap:1px}
  .dw .dw-foot button{font-size:11px;gap:4px;padding:5px}
  .dw .dw-zoom,.dw .dw-zoom .md-line{gap:0}
  .dw .dw-body{padding:15px}
  .dw .dw-empty{grid-template-columns:1fr;display:flex;flex-direction:column;gap:25px;align-items:stretch}
  .dw .dw-cover{max-width:200px}
  .dw .dw-options section>div{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));width:100%}
  .dw .dw-options select{width:100%;min-width:0}
  .dw .md-artboard{padding:0 12px 10px}
}
@container (max-width:379px){
  .dw .md-head>.dw-sync,.dw .dw-zoom>button,.dw .dw-tools button[aria-label=安全线]{display:none}
  .dw .dw-tools button{padding:4px}
}

.dw .dw-to-board{display:flex;align-items:center;gap:8px;justify-content:flex-start;background:var(--dw-tint);color:var(--md-accent);padding:10px 13px;border:none;border-radius:8px}
.dw .dw-to-board span{margin-left:auto;font-size:12px;font-weight:400}
.dw .dw-to-board:enabled:hover{box-shadow:inset 0 0 0 1px var(--md-accent);background:var(--dw-tint)}
.dw .dw-toggle{flex-shrink:0}
.dw .dw-empty button[aria-label=自由工作区]{padding:14px 18px;font-size:15px}
@container (min-width:900px) and (max-width:1080px){
  .dw .dw-tools .dw-toggle svg{display:none}
  .dw .dw-tools .dw-toggle button{padding-inline:6px}
  .dw .dw-tools>button{padding:5px}
}
@container (min-width:900px) and (max-width:946px){
  .dw .dw-tools .dw-toggle button{padding-inline:5px;font-size:11px}
}
@container (max-width:436px){
  .dw .dw-tools .dw-toggle button{padding-inline:4px}
  .dw .dw-tools>button{padding-inline:4px}
  .dw .dw-tools{padding-inline:4px}
}
@container (max-width:379px){
  .dw .dw-tools button{padding-inline:3px}
  .dw .dw-tools .dw-toggle button{padding-inline:3px}
  .dw .dw-toggle{gap:0;padding-inline:1px}
}
`
