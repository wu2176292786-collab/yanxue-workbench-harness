import { mountains, brushes, bird } from './boardArt.ts'

// Styles shared by the built-in pages and the sidebar slot. Keep these after shell tokens.
export const DETAIL_CSS = `
html body :is(.st-side,.ws-host,.md-entry,.dsh-ig-workbench,.sp-root){
 --title39:Ink42832,"Kaiti SC",KaiTi,serif;--book39:"Songti SC",STSong,serif;
 --jade39:#1d4c3c;--line39:#dedbcd;--paper39:#fffef8
}
html body aside.st-side[data-study-shell]{isolation:isolate;background:#f5f6ee}
html body aside.st-side[data-study-shell]::before{
 content:"";position:absolute;inset:auto 0 0;height:22%;background:url(${mountains}) right bottom/cover;
 mask-image:linear-gradient(transparent,black);opacity:.075;mix-blend-mode:multiply;pointer-events:none;z-index:-1
}
html body aside.st-side[data-study-shell] .st-nav{isolation:isolate;overflow:hidden;border-radius:8px;gap:11px;height:clamp(41px,5.3vh,53px)}
html body aside.st-side[data-study-shell] .st-nav svg{width:19px;height:19px}
html body aside.st-side[data-study-shell] .st-nav span{font:normal 19px/1.3 var(--title39);text-autospace:no-autospace}
html body aside.st-side[data-study-shell] :is([aria-label*="Agent"],[aria-label*="PPT"]) span{font-size:17px}
html body aside.st-side[data-study-shell] .st-brand-word{font:normal clamp(22px,1.7vw,26px)/1.2 var(--title39);letter-spacing:0}
html body aside.st-side[data-study-shell] .st-side-heading{color:#526b5e;font:13px/18px var(--book39)}
html body aside.st-side[data-study-shell] .st-nav[aria-current=page]{background:#e0e9de;color:#123f31}
html body aside.st-side[data-study-shell] .st-nav::after{
 content:"";position:absolute;z-index:-1;inset:0 0 0 auto;width:32%;background:url(${mountains}) right center/cover;
 opacity:0;mix-blend-mode:multiply;mask-image:linear-gradient(90deg,transparent,black 75%);transition:opacity .22s
}
html body aside.st-side[data-study-shell] .st-nav:is(:hover,:focus-visible)::after{opacity:.23}
html body aside.st-side[data-study-shell] .st-nav[aria-current=page]::after{opacity:.42}
html body .st-side[data-rail] .st-nav::after{display:none}

html body .ws-host[data-study-pages] .ws-shell{--accent:#215540;--accent-text:#215540;--accent-soft:#e3ebdf;--accent-ink:#163f31;--bg:#f9f8f1;--text:#203c32;--sub:#536c60;background:#f9f8f1;color:#203c32;container-type:inline-size;padding-inline:clamp(12px,2.6vw,42px)}
html body .ws-host .ws-shell .ws-grid{padding-inline:0;gap:17px;grid-template-columns:minmax(0,1.22fr) minmax(0,1fr)}
html body .ws-host .ws-shell .ws-top.inkBoardLine{min-height:72px;position:relative;top:auto;z-index:5;margin:0;flex-wrap:wrap}
html body .ws-host .inkBoardLine h1{font:30px/1.3 var(--title39);padding-inline:2px}
html body .ws-host .ws-shell .ws-welcome{min-height:clamp(204px,15vw,260px);background-color:#f7eddf;border:1px solid #ded8c7}
html body .ws-host[data-study-pages] .ws-shell .ws-welcome .meta27{display:block!important;font:600 16px/1.6 var(--book39);margin:12px 0 22px}
html body .ws-host .ws-shell .ws-grid :is(.ws-card,.ws-quick,.ws-ov-grid){border:1px solid var(--line39);border-radius:11px;box-shadow:none;background:#fffef8;min-width:0}
html body .ws-host .ws-shell :is(.ws-card,.ws-ov-grid){color:#203c32}
html body .ws-host .ws-shell .ws-grid .ws-section:not(.ws-card){margin-block:6px;grid-column:1/-1}
html body .ws-host .ws-shell .ws-grid .ws-quick:before{content:"";display:block;width:clamp(42px,4.2vw,73px);height:auto;aspect-ratio:1;background:url(${brushes}) var(--n,0%) center/500% auto no-repeat;mix-blend-mode:multiply}
.ws-quick:nth-child(2){--n:25%}.ws-quick:nth-child(3){--n:50%}.ws-quick:nth-child(4){--n:75%}.ws-quick:nth-child(5){--n:100%}
html body .ws-host .ws-shell .ws-grid .ws-quick b{font:600 clamp(16px,1.25vw,20px) var(--book39)}
html body .ws-host .ws-shell .ws-grid :is(.ws-section-head,.ws-panel-head){background:none;border-bottom:1px solid #e5e2d8;margin:0 0 8px;padding:0 0 12px;display:flex;flex-wrap:wrap;gap:7px;align-items:center}
html body .ws-host .ws-shell .ws-grid h2{font:normal 25px/1.35 var(--title39);color:#1c4234;margin:0}
html body .ws-host .ws-grid .ws-card{padding:18px 20px 12px}
html body .ws-host .ws-card .ws-panel-ic{display:none}
html body .ws-host .ws-shell .ws-card :is(.ws-link,.ws-cal-today,.ws-cal-month,.ws-cal-wd,.ws-cal-day,.ws-icon-btn,.ws-tabs,.ws-seg,.ws-tab,.ws-seg button,.ws-proj,.ws-btn,.ws-status,.ws-chip,.ws-stage,.ws-proj-title b,.ws-progress em,.ws-agenda-head,.ws-star,.ws-panel-head b,.ws-panel-head span){color:#24473a;background:none;border-color:transparent;box-shadow:none}
html body .ws-host .ws-shell :is(.ws-chip,.ws-stage,.ws-status,.ws-count,.ws-todo-action,.ws-cal-today){color:#254c3f;background:#eef2e8;border-radius:5px;border:none}
html body .ws-host .ws-shell :is(.ws-tabs,.ws-seg){gap:5px;padding:0;box-shadow:none}
html body .ws-host .ws-shell .ws-tabs{order:3;flex:1 0 100%;margin-top:4px}
html body .ws-host .ws-recent-head .ws-link{margin-left:auto}
html body .ws-host .ws-card :is(.ws-seg button,.ws-tab){min-height:32px;border-radius:6px;padding:4px 9px}
html body .ws-host .ws-shell .ws-card :is(.ws-tabs,.ws-seg) button:is([aria-selected=true],.on){background:#e3ece0;color:#173e32;font-weight:600;box-shadow:none}
html body .ws-host .ws-shell .ws-card .ws-proj{display:flex;gap:10px;border:0;border-bottom:1px solid #e4e2d6;padding:11px 0;min-height:76px;border-radius:0}
html body .ws-host .ws-shell .ws-card .ws-proj:hover{background:#f4f6ec}
html body .ws-host .ws-proj .ws-ink-spirit{width:44px;height:46px;flex:none;background:url(${bird}) center/contain no-repeat}
html body .ws-host .ws-card .ws-proj .ws-star{order:4;min-width:28px;min-height:36px;color:#90662e}
html body .ws-host .ws-proj .ws-proj-main{flex:1;min-width:0}
html body .ws-host .ws-proj .ws-proj-meta{display:flex;gap:5px;align-items:center;flex-wrap:wrap;white-space:normal;line-height:1.6;color:#52695d}
html body .ws-host .ws-proj .ws-proj-meta .ws-school{order:-1}
html body .ws-host .ws-shell .ws-card .ws-proj :is(.ws-stage,.ws-chip){padding:0;background:transparent;max-width:15em}
html body .ws-host .ws-shell .ws-proj .ws-progress-fill{background:#487764}
html body .ws-host .ws-proj .ws-progress-track{background:#e1e5d8;max-width:55px}
html body .ws-host .ws-proj .ws-proj-right{flex:none;gap:1px;align-items:center}
html body .ws-host .ws-shell .ws-card .ws-proj-right button{border:0;padding:3px 5px;min-height:32px;font:600 14px var(--book39);color:#1e533e;background:none;box-shadow:none}
html body .ws-host .ws-shell .ws-card .ws-proj-right .ws-status{font-size:11px;color:#74664e}
html body .ws-host .ws-shell .ws-card .ws-cal-day{border-radius:7px}
html body .ws-host .ws-shell .ws-card .ws-cal-day.is-out{color:#92998d}
html body .ws-host .ws-shell .ws-cal .ws-cal-day.is-today{color:#245340;background:#ebf0e5}
html body .ws-host .ws-shell .ws-cal .ws-cal-day:is(.is-sel,[aria-selected=true]){background:#21513f;color:#fff;box-shadow:none}
html body .ws-host .ws-shell .ws-cal-dot{background:#ae502d}
html body .ws-host .ws-shell .ws-cal .ws-cal-nav{margin-left:auto}
html body .ws-host .ws-shell .ws-grid button:focus-visible{outline:2px solid #974025;outline-offset:1px}
html body .ws-host .ws-shell .ws-top-right button:not(.ws-menu-item){background:none;color:#1c4837;border:0;box-shadow:none}
html body .ws-host .ws-shell .ws-top-right svg{color:#28533f;filter:none}
@container(max-width:940px){
 html body .ws-host .ws-shell .ws-grid{grid-template-columns:minmax(0,1fr)}
 html body .ws-host .ws-shell .ws-grid .ws-quick{flex-direction:column;gap:5px}
}
@container(max-width:600px){
 html body .ws-host .ws-shell .ws-grid .ws-card{padding:12px 10px}
 html body .ws-host .ws-shell .ws-grid h2{font-size:21px}
 html body .ws-host .ws-shell .ws-card .ws-proj{gap:3px;flex-wrap:wrap}
 html body .ws-host .ws-proj .ws-ink-spirit{width:28px;height:32px}
 html body .ws-host .ws-proj .ws-proj-main{flex:1 0 calc(100% - 40px)}
 html body .ws-host .ws-proj .ws-proj-right{flex-direction:row;margin-left:30px}
 html body .ws-host .ws-shell .ws-welcome{min-height:164px}
 html body .ws-host .ws-shell .ws-top h1{font-size:22px}
 html body .ws-host .ws-shell .ws-grid .ws-quick b{font-size:15px}
}
/* Pages */
/* Use the host's canvas and generator; the list is the first view, not a second editor. */
html body .dsh-ig-workbench-grid:has(>.inkArt39){background:#fffdf7;--ig-line:#dddccc;--ig-bg:#faf8f0;--ig-text:#214236;--ig-accent:#22523f;min-width:0;overflow:hidden;border:0;border-radius:0}
html body .dsh-ig-workbench-grid:has(>.inkArt39[data-section=list])>:is(.dsh-ig-recent-panel,.dsh-ig-generate-panel,.dsh-ig-canvas-column){display:none!important}
html body .dsh-ig-workbench-grid[data-yx-layout=tabs]>.inkArt39.is-topbar{max-height:none;padding:12px 14px;gap:10px;background:#fffdf7;color:#1e4034;min-height:0;container-type:inline-size}
html body .dsh-ig-workbench-grid>.inkArt39.is-topbar[data-section=list]{flex:1 1 0;overflow:hidden}
.inkArt39 .artModes39,.inkArt39 .artViews39,.inkArt39 header{display:flex;gap:8px;align-items:center;flex-wrap:wrap;flex:none}
.inkArt39 header{justify-content:space-between;margin:12px 0;gap:6px}
html body .inkArt39 :is(.artModes39,.artViews39,.artEmpty39,header) button:not(dialog *),html body .inkArt39 .artPicker39 header button{font:15px/1.45 var(--book39);color:#204639;min-height:39px;border:1px solid #d5d8ca;border-radius:7px;background:#fffef8;padding:7px 12px;box-shadow:none;white-space:nowrap;text-decoration:none;cursor:pointer}
html body .inkArt39 .artModes39 button:first-child{font:19px/1.35 var(--title39)}
html body .inkArt39 :is(.artModes39,.artViews39) button[aria-pressed=true],html body .inkArt39 .artEmpty39 button{background:#1e513e;color:ivory;border-color:#204a3a;box-shadow:inset 0 0 0 2px #ffffff26}
html body .inkArt39 button:focus-visible{outline:2px solid #aa4024;outline-offset:1px}
.inkArt39 .artSheet39{flex:1;min-height:0;overflow:auto;padding:0 4px 18px}
html body .inkArt39 .artSheet39 header>.md-entry{display:block;width:auto;max-width:100%;height:auto;min-height:0;flex:none;background:none;overflow:visible}
.inkArt39 .artSheet39 .md-tools{margin:0}
html body .inkArt39 h2{font:normal 25px/1.4 var(--title39);color:#204639;margin:0}
.inkArt39 .artEmpty39{border-radius:11px;border:1px dashed #cdcbb9;text-align:center;padding:clamp(21px,4vh,48px) 10px;background:#fffdf8}
.inkArt39 .artEmpty39 img{height:96px;mix-blend-mode:multiply}
.inkArt39 .artEmpty39 h3{font:600 21px/1.5 var(--book39);margin:5px 0}
.inkArt39 .artEmpty39 p{font-size:14px;margin:6px 0 18px;color:#516659}
html body .inkArt39 .artPicker39{width:min(670px,94vw);padding:16px 21px 22px;max-height:86dvh;color:#203d33;background:#fffdf5;border:1px solid #cdcabb;box-shadow:0 16px 60px #122c2335;border-radius:13px;overflow:auto;overscroll-behavior:contain}
.inkArt39 .artPicker39::backdrop{background:#1c302866;backdrop-filter:blur(4px)}
.inkArt39 .artPicker39 header{margin:0 0 10px}
.inkArt39 .artPicks39 .yx-ms-group{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(174px,100%),1fr));gap:7px;margin:10px 0}
.inkArt39 .yx-ms-group-head{grid-column:1/-1}
html body .inkArt39 .yx-b-pick{border-radius:8px;border:1px solid #d9dccc;background:#fffef9}
html body .inkArt39 .yx-b-pick .yx-ms-item{min-height:56px;flex:1;min-width:0;color:#163e31}
html body .inkArt39 .artPicker39 .materialSample{display:block;width:35px;height:40px;object-fit:contain;mix-blend-mode:multiply}
html body .inkArt39 .yx-ms-sheet{padding:0;background:none;max-height:none;border:0}
html body .inkArt39 .yx-ms-sheet-row{border:1px solid #d9dccc;background:#fffef9;border-radius:10px;padding:11px;margin:8px 0;display:flex;align-items:center;gap:7px;flex-wrap:wrap}
html body .inkArt39 .yx-ms-sheet-open{text-align:left;flex:1;min-width:min(205px,100%);gap:13px}
html body .inkArt39 .yx-ms-sheet-row .yx-ms-item-icon{flex:0 0 54px;height:64px}
html body .inkArt39 .yx-ms-sheet-row img{width:100%;height:100%;object-fit:contain}
html body .inkArt39 .yx-ms-sheet-row .yx-ms-item-name{font:600 17px var(--book39);color:#1b4436}
html body .inkArt39 .yx-ms-sheet-row :is(small,i){font-size:13px;white-space:normal}
html body .dsh-ig-workbench-grid:has(.inkArt39[data-section=spec]) :is(.yx-ms-panel-scroll>:not(.artVisual39),.yx-ms-actions){display:none}
html body .dsh-ig-workbench-grid:has(>.inkArt39) .yx-ms-panel .yx-ms-panel-scroll{background:#fcfaf3;padding:15px;overflow:auto}
html body .dsh-ig-workbench-grid:has(>.inkArt39) :is(.yx-ms-panel,.yx-ms-actions,.yx-ms-stage,.dsh-ig-canvas-toolbar,.dsh-ig-generate-panel){background:#fffef8;color:#1b4336;border-color:#dddccd}
html body .dsh-ig-workbench-grid:has(>.inkArt39) .yx-ms-panel :is(input,textarea,select){font:inherit;background:#fffef9;color:#1e4034;border-color:#c7d3c5}
html body .dsh-ig-workbench-grid:has(>.inkArt39) .yx-ms-artboard{border-color:#a69d7d;color:#294835;background:#f8f3e7;max-width:100%}
html body .dsh-ig-workbench-grid:has(>.inkArt39) .yx-ms-panel button[aria-pressed=true]{background:#e5eddf;color:#204839;border-color:#798d7c}
@container(max-width:560px){
 html body .inkArt39 :is(.artModes39,.artViews39){gap:4px}
 html body .inkArt39 :is(.artModes39,.artViews39) button:not(dialog *){padding:6px 7px;min-height:39px;font-size:14px}
 html body .inkArt39 .artModes39 button:first-child{font-size:16px}
 html body .inkArt39 .yx-ms-sheet-row{padding:7px}
}

html body .md-entry .ribbon39,html body .md-entry .deskActions39{display:flex;align-items:center;gap:8px}
html body .md-entry .ribbon39{padding:2px clamp(10px,3cqw,38px);background:var(--md-soft);color:var(--md-accent);border-bottom:1px solid var(--md-line);font-size:13px}
.ribbon39>span{flex:1;text-align:center;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
html body .md-entry :is(.ribbon39,.deskActions39) button{display:flex;gap:6px;align-items:center;background:transparent;color:inherit;border:none;cursor:pointer;padding:6px;min-height:32px;font:inherit}
html body .md-entry :is(.ribbon39,.deskActions39) button:hover{background:var(--md-paper);border-radius:5px}
html body .md-entry .deskActions39 button:last-child{border:1px solid var(--md-line);border-radius:8px}
.deskActions39 button:disabled{opacity:.55;cursor:default}
.deskActions39 img{width:34px;height:34px;object-fit:contain}
.gallery39{display:grid;grid-template-columns:repeat(auto-fill,minmax(min(140px,100%),1fr));gap:14px}
.gallery39 a{overflow-wrap:anywhere;color:inherit}
.gallery39 img{display:block;width:100%;height:130px;object-fit:contain}
html body .md-entry .md-head{padding:9px clamp(10px,3cqw,38px);font-size:14px;gap:8px}
html body .md-entry .md-head strong{font:clamp(18px,2.25cqw,26px)/1.4 var(--title39);letter-spacing:1px}
html body .md-entry .md-head .atelierName{writing-mode:vertical-rl;font:13px var(--title39);padding:3px;color:#a04227;background:#fff9ee;border:1px solid currentColor}
html body .md-entry .md-head>select{min-width:0;flex:1;max-width:320px;background:var(--md-ground)}
html body .md-entry .md-home[data-view=overview]{padding:10px clamp(12px,3cqw,36px) 26px}
html body .md-entry .create39{display:block;cursor:pointer;margin:0 auto 10px;font:600 14px/1.45 var(--book39);color:var(--md-accent);background:var(--md-paper);border:1px solid var(--md-line);padding:10px 15px;border-radius:7px}
html body .md-entry .inkTitle{margin-inline:clamp(-36px,-3cqw,-12px);padding:20px clamp(12px,3cqw,36px);border-radius:0;min-height:clamp(115px,15cqw,180px);box-sizing:border-box}
html body .md-entry .inkTitle h2{font:clamp(22px,3.2cqw,39px)/1.42 var(--title39)}
.inkTitle h2::after{content:'研学';display:inline-block;writing-mode:vertical-rl;vertical-align:middle;margin-left:.75em;font: .43em var(--title39);color:white;background:#a03e24;padding:4px;border-radius:4px;transform:rotate(-6deg);outline:1px solid #a03e24;outline-offset:1px}
html body .md-entry .inkPaths{margin:0 0 25px}
html body .md-entry .inkPaths button{border-radius:14px;min-height:clamp(164px,18.6cqw,230px);padding:clamp(15px,2.2cqw,32px);gap:12px;background:#f4ebda;box-shadow:0 4px 14px #5734070a;transition:border-color .2s,box-shadow .2s}
html body .md-entry .inkPaths button+button{background:linear-gradient(105deg,#e5ece2 30%,#e5ece2e0),var(--inkBridge) center/cover}
html body .md-entry .inkPaths button:is(:hover,:focus-visible){border-color:#759482;box-shadow:0 6px 12px #28372116}
html body .md-entry .inkPaths button img{width:22%;height:82%;object-fit:cover;top:9%;right:23%;padding:4px;background:#fffaed;mix-blend-mode:normal;box-sizing:border-box;box-shadow:0 7px 13px #4d38143d}
html body .md-entry .inkPaths button img:last-child{right:12%;transform:rotate(10deg)}
html body .md-entry .inkPaths button+button img{right:4%}
html body .md-entry .inkPaths button:hover img:last-child{transform:rotate(5deg) translateY(-4px)}
.inkPaths b{margin-top:8px;border:1px solid #35604a44}
html body .md-entry .inkAtelier>.inkRow button{border:0;background:transparent;font-size:14px}
html body .md-entry .inkAtelier>.inkSamples button{background:#f3f2ea;padding:12px 4px;gap:10px}
@container (max-width:850px){
 html body .md-entry .md-head>select{flex-basis:40%;max-width:none}
 .md-head .deskActions39{order:2;margin-left:auto}
 .inkAtelier>.inkSamples{grid-template-columns:repeat(4,minmax(0,1fr))}
}
@container (max-width:670px){
 html body .md-entry .ribbon39{gap:1px;justify-content:space-between}
 .ribbon39>span{display:none}
 html body .md-entry .inkPaths{grid-template-columns:1fr;gap:10px}
 html body .md-entry .md-head{gap:4px;font-size:12px;padding:6px 9px}
 html body .md-entry .md-head>select{flex-basis:calc(100% - 155px)}
 html body .md-entry .md-head button{padding:4px;min-height:36px}
 html body .md-entry .deskActions39{gap:2px}
 html body .md-entry .deskActions39 img{width:23px;height:23px}
 html body .md-entry .inkTitle{background-position:60% center}
 html body .md-entry .inkTitle p{max-width:75%;font-size:12px}
 html body .md-entry .inkPaths button{min-height:142px;gap:6px}
 .inkAtelier>.inkSamples{gap:6px}
 html body .md-entry .inkAtelier>.inkSamples button{font-size:12px}
 .inkAtelier>.inkSamples img{height:62px}
}
@container (max-width:370px){
 .md-head .deskActions39 img{display:none}
 .inkAtelier>.inkSamples{grid-template-columns:repeat(2,minmax(0,1fr))}
 html body .md-entry .inkPaths button img{right:19%}
 html body .md-entry .inkPaths button img:last-child{right:6%}
}
@media(prefers-reduced-motion:reduce){.md-entry .inkPaths button img{transition:none}}
html body .md-entry .inkPaths>button>strong{font:normal clamp(22px,2.6cqw,34px)/1.3 var(--title39)}
html body .md-entry .inkAtelier .inkRow h3{font:normal 23px/1.4 var(--title39)}
@container(max-width:540px){html body .md-entry .inkTitle{background:linear-gradient(90deg,#fcf6e9 16%,#fcf6e9d6 54%,transparent),var(--inkBridge) right center/cover}}
html body .md-entry .md-home[data-intro=false][data-view=overview]{flex:none}
html body .md-entry .md-home[data-view=overview]>.md-design{flex:none;min-height:min(650px,80dvh)}
html body .md-entry .md-home[data-view=overview]>.md-design .md-work{min-height:440px}

html body .sp-root{
 --sp-bg:#f7f5ec;--sp-text:#18392e;--sp-card:#fffef9;--sp-muted:#55685e;--sp-subtle:#607366;
 --sp-line:#dbdccd;--sp-sel:#e6eddf;--sp-accent:#21523f;--sp-link:#1c5743;--sp-green:#216545;
 --sp-green-soft:#e4efe1;--sp-orange:#92581d;--sp-orange-soft:#faf0dc;--sp-red:#9b3625;--sp-red-soft:#fff0ea;
 --sp-depth:0 4px 12px #5c462309;--sp-r:11px;background:var(--sp-bg)
}
html body [data-dockkit-strip]:has(.sp-tab-title){background:#fffef8;color:#385246;box-shadow:inset 0 -1px #dedecf}
html body [data-dockkit-strip]:has(.sp-tab-title) [data-dockkit-tab][aria-selected=true]{color:#1e503d;background:#edf1e7;box-shadow:inset 0 -2px #255a46;border-radius:4px 4px 0 0}
html body .sp-root :is(.sp-head,.sp-foot,.sp-activity,.sp-foot-actions){background:#fffef8;border-color:var(--sp-line)}
html body .sp-root .sp-body :is(.sp-card,.sp-rescard,.sp-module,.sp-artifact,.sp-checklist,.sp-exports){border-radius:11px;box-shadow:0 3px 10px #6c542308}
html body .sp-root .sp-body :is(.sp-card>h4,.sp-day-head h4,.sp-module-toggle,.sp-check-copy b,.sp-delivery h4){font:600 16px/1.5 var(--book39);color:#1f4336}
html body .sp-root .sp-body section>h3,html body .sp-root .sp-body .sp-section h3{font:normal 24px/1.35 var(--title39);color:#153d2f}
html body .sp-root .sp-body :is(.sp-card>h4,.sp-day-head h4){border-inline-start:3px solid #ac4226;padding-inline-start:9px}
html body .sp-root .sp-btn:not(.primary,.ghost,.danger){background:#fffef8;color:#214b39;border:1px solid #c5d2c1;box-shadow:none;border-radius:7px}
html body .sp-root .sp-btn:not(.primary,.danger):enabled:hover{background:#e6ecdf;border-color:#76917f}
html body .sp-root .sp-btn.primary:not(.danger){border-radius:7px;background:#20503d;color:#fffdf6;border-color:#184531;box-shadow:inset 0 0 0 2px #ffffff16}
html body .sp-root :is(.sp-item:not(.bad),.sp-callout:not(.warn,.error),.sp-module.empty,.sp-table tfoot td){background:#faf9f0;border-color:#dbdccb}
html body .sp-root .sp-item:not(.bad){border-inline-start:3px solid #769986}
html body .sp-root .sp-item.bad{border-inline-start:3px solid var(--sp-red)}
html body .sp-root .sp-body :is(.sp-stat:not(.bad,.warn),.sp-rescard.open,.sp-table th,.sp-symbol.blue,.sp-table tr.sp-click:hover td),html body .sp-root .sp-notice:not(.warn,.error){background:#e9efe3;border-color:#cdd8c7;color:#254838}
html body .sp-root .sp-stat:not(.bad,.warn) strong{color:#214b39}
html body .sp-root .sp-table-wrap{max-width:100%;border-color:#d3dbca;overscroll-behavior-inline:contain}
html body .sp-root .sp-table{background:#fffefa}
html body .sp-root :is(.sp-table td,.sp-check+.sp-check,.sp-exports>li+li,.sp-activity li){border-color:#e5e2d5}
html body .sp-root .sp-module.editing{border-color:#7d9b83;box-shadow:0 0 0 2px #284d3310}
html body .sp-root .sp-body :is(input:not([type=checkbox],[type=radio],[aria-invalid=true]),select,textarea):not(:disabled){background-color:#fffef8;border-color:#c7d2c1;color:var(--sp-text)}
html body .sp-root .sp-body :is(input,select,textarea,button):focus-visible{outline:2px solid #98733c;outline-offset:1px}
@container planning (max-width:520px){
 html body .sp-root .sp-body .sp-rescards{grid-template-columns:repeat(2,minmax(0,1fr))}
 html body .sp-root .sp-body .sp-btn{height:auto;min-height:34px;padding:5px 8px;max-width:100%;white-space:normal}
 html body .sp-root .sp-body .sp-module-head{row-gap:8px}
 html body .sp-root .sp-body .sp-stat{padding:9px 8px;border-radius:9px;overflow-wrap:anywhere}
 html body .sp-root .sp-body .sp-stat strong{font-size:17px}
}

html body .inkArt39 .artSheet39 .artEmpty39 button{background:#1e513e;color:#fff;border-color:#1e513e}
html body .dsh-ig-page-in-sidebar :is(.dsh-ig-studio-tab-btn,.dsh-ig-rail-tab,button[role=tab]):is(.is-active,[aria-selected=true]){background:#e5ecdf;color:#204f3e}
html body .dsh-ig-page-in-sidebar :is(.dsh-ig-studio-tab-btn,.dsh-ig-rail-tab).is-active svg{color:inherit}

html body .md-entry .md-portfolio40 .md-work[data-overview=true]{display:block;height:auto;overflow:visible}
html body .md-entry .md-portfolio40 .md-summary{max-height:none;height:auto;width:100%;overflow:visible;border-top:1px solid #ddd5c3}
html body .md-entry .md-portfolio40 .md-board{width:100%;height:auto;overflow:visible;padding:clamp(10px,2cqw,24px)}
html body .md-entry .md-portfolio40 .md-art-grid>button{background:#fffdf6;color:#214637;border-radius:10px;padding:12px;border:1px solid #dad8c7;transition:box-shadow .2s}
html body .md-entry .md-portfolio40 .md-art-grid>button:hover{box-shadow:0 5px 18px #594b2524;border-color:#547564}
html body .md-entry .md-portfolio40 .md-art-grid>button>span{font-size:15px;line-height:1.6}
html body .md-entry .md-home[data-intro=false]>.md-paths{position:static;transform:none;max-width:100%;overflow:auto;flex-shrink:0;flex-wrap:nowrap;justify-content:safe center;gap:4px;padding:4px 8px}
html body .md-entry .md-home[data-intro=false]>.md-paths button{white-space:nowrap}
html body .md-entry .md-portfolio40 .md-summary:has(.md-counts){margin-top:12px}
html body .md-entry .md-portfolio40 .md-art-grid>button{min-height:180px}
html body .md-entry .md-paths>button{flex-shrink:0}
@container(max-width:680px){html body .md-entry .md-paths{flex-wrap:nowrap}html body .md-entry .md-paths>button{min-height:40px}}
`
