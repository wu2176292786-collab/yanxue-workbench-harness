import {riverHills,riverBridge} from './ink.ts'
export const dispatchCSS=`
html body #river50{position:fixed;inset:0;z-index:4100;line-height:1.5;text-align:left;font-size:15px;--mountains:url(${riverHills});--bridge:url(${riverBridge});--ink:#183d33;--deep:#184b3a;--faded:#667568;--red:#a23c23;--rule:#dcdacb;--gold:#937549;--paper:#fcfaf3;--song:"Songti SC","STSong","Noto Serif CJK SC","Songti TC",serif;--kai:Ink42832,"Kaiti SC",KaiTi,var(--song);font-family:-apple-system,BlinkMacSystemFont,"PingFang SC","Microsoft YaHei",sans-serif;color:var(--ink);background:#eeefe7;font-synthesis:weight;
*{box-sizing:border-box}
h1,h2,h3,p{margin:0}button,textarea{font:inherit;color:inherit}
button{border:0;background:none;display:inline-flex;align-items:center;justify-content:center;gap:7px;cursor:pointer;font-size:14px;line-height:1.4;padding:8px 10px;border-radius:6px;transition:background .16s,color .16s}
button:disabled{opacity:.53;cursor:default}button:focus-visible{outline:2px solid var(--red);outline-offset:2px}
svg{width:18px;height:18px;stroke-width:1.7;flex:none}
button:hover:enabled{background:#e8ecdf}
button.dark{color:white;background:var(--deep);border:1px solid var(--deep);box-shadow:inset 0 0 0 2px var(--deep),inset 0 0 0 3px #c6b88985;padding:10px 17px;font-weight:550}
button.dark:hover:enabled{background:#26604d}
.stage{margin:auto;height:100%;max-width:1920px;display:flex;flex-direction:column;background:var(--paper);box-shadow:0 0 0 1px var(--rule)}
.mast,.bar,.nav,.tools,.tabs,.meter,.mine,.working,.flight,.choices,.footnote,.yd{display:flex;align-items:center}
.mast{position:relative;z-index:7;flex:none;padding:0 clamp(20px,3vw,60px);height:76px;background:#faf8ee;border-bottom:1px solid #cfc9b8}
.inkScrollMark{display:inline-flex;align-items:center;gap:10px;vertical-align:middle}
.brand .inkScrollMark span{font:32px/1.3 var(--kai);letter-spacing:1px}
.brand .inkScrollMark svg{width:51px;height:51px}
.brand .inkScrollMark i{border:1px solid #b34028;transform:rotate(3deg);padding:2px 0;border-radius:2px;writing-mode:vertical-rl;font:14px/1.12 var(--kai);color:#fff9ed;background:#ab361e}
.title{font:600 17px var(--song);padding-left:22px;margin-left:22px;border-left:1px solid #c7c4b3;color:#486455}
.nav{margin-left:auto;gap:16px;position:relative}
.nav .help{color:#6e715d;font-size:13px}
.nav .help svg{width:15px}
.columns{min-height:0;flex:1;display:grid;grid-template-columns:minmax(0,1.24fr) minmax(425px,1fr)}
.conversation,aside{min-height:0;display:flex;flex-direction:column;position:relative;--pad:clamp(24px,3.4vw,76px)}
.conversation{isolation:isolate;border-right:1px solid #d3d5c6;background:#fffef9}
.conversation:before{content:'';position:absolute;inset:0;z-index:-1;background:var(--mountains) right bottom/auto 51% no-repeat;opacity:.075;pointer-events:none}
.bar{position:relative;flex:none;height:70px;margin:0 var(--pad);border-bottom:1px solid var(--rule);gap:14px}
h2{font:26px/1.25 var(--kai);letter-spacing:1px;white-space:nowrap}
.spacer{flex:1}
.status{display:inline-flex;align-items:center;gap:6px;color:#886532;font-size:13px;white-space:nowrap}
.status i{background:#ae8239;border-radius:100%;width:6px;height:6px}
.status .pulse{background:#297255;animation:rivepulse 1.3s infinite ease-in-out}
.group{padding:6px 0;gap:6px;font-size:13px}
.group span{display:flex;padding:0 3px 0 9px}
.group img.person{width:32px;height:32px;border-radius:100%;background:#f4efe2;border:1.5px solid #fffdf4;margin-left:-9px}
.group svg,.tools button svg:last-child{width:15px}
.scroll,.paper{flex:1;min-height:0;overflow:auto;overscroll-behavior:contain;scrollbar-width:thin;scrollbar-color:#d8d9cb transparent}
.feed{padding:24px var(--pad) 13px;min-height:100%;display:flex;flex-direction:column;gap:24px}
.mine{justify-content:flex-end}
.mine>div{background:#e7eee0;border-radius:13px 3px 13px 13px;max-width:86%;padding:13px 18px;white-space:pre-wrap;font-size:15px;line-height:1.8;overflow-wrap:anywhere}
article{display:grid;grid-template-columns:53px minmax(0,1fr);gap:14px;align-items:start}
article b,.working b{font:700 17px/1.65 var(--song);color:#163e30}
.person,.agent{width:53px;height:53px;object-fit:contain;flex:none}
.agent{display:grid;place-items:center}
.agent .inkScrollMark span,.agent .inkScrollMark i{display:none}
.agent svg{width:47px;height:47px}
.tag{color:#975037;font:13px var(--song);border:1px solid #dcc4ae;padding:1px 5px;border-radius:3px;margin-left:9px;vertical-align:2px}
.river_markdown{font-size:15px;line-height:1.88;margin-top:3px;white-space:pre-wrap;overflow-wrap:anywhere;color:#293d34}
.nib{display:inline-block;width:3px;height:.92em;transform:skew(-12deg);margin:0 .3em;background:#a54126;vertical-align:-1px}
.choices{gap:10px;margin-top:13px;flex-wrap:wrap}
.choices button:not(.dark),.decision button:not(.dark),.follow{border:1px solid #bfcab9;background:#fefcf4;padding:10px 15px}
.decision{margin-left:67px;border-left:2px solid #bb8150;padding:1px 0 1px 16px;line-height:1.75;font-size:15px}
.decision p{font-size:14px;color:var(--faded);margin:2px 0 10px}
.decision button{margin-right:6px}
.flight{font:14px var(--song);color:#886534;gap:10px;justify-content:center;position:relative;min-height:33px}
.flight i{height:1px;width:16%;background:linear-gradient(90deg,transparent,#cbb89c)}
.flight i:last-child{transform:rotate(180deg)}
.flight img{width:35px;height:35px;object-fit:contain;animation:rivebird 1.4s cubic-bezier(.15,.7,.32,1) both}
.flight.past img{animation:none}
@keyframes rivebird{0%{transform:translate(-15vw,4px) rotate(-18deg);opacity:0}40%{opacity:1;transform:translate(-6vw,-8px) rotate(4deg)}100%{transform:none}}
.working{gap:10px;font-size:14px;color:#5e7563;animation:riveIn .32s ease-out both}
.working i{background:var(--deep);width:6px;height:6px;border-radius:50%;animation:rivepulse 1s infinite}
@keyframes rivepulse{50%{opacity:.3;box-shadow:0 0 0 6px #9db7a93b}}
@keyframes riveIn{from{opacity:0;transform:translateY(5px)}}
.composer{padding:14px var(--pad) 26px;position:relative;flex-shrink:0}
.write{background:#fffdf6;border:1px solid #b7b294;border-radius:10px;padding:14px 17px 11px;box-shadow:inset 0 0 0 3px #fffdf7,inset 0 0 0 4px #e7e0c9,0 4px 15px #43350e07}
.write:focus-within{border-color:#617e64;box-shadow:0 0 0 3px #456f5215}
textarea{display:block;width:100%;line-height:1.6;resize:none;outline:none;background:transparent;border:0;min-height:46px;height:54px;padding:0;font-size:16px}
textarea::placeholder{color:#83877b;font-size:15px}
.tools{border-top:1px solid #e3decd;padding-top:8px;gap:5px}
.tools .anchor{font-size:14px;padding-inline:6px;gap:8px}
.tools button.send{background:#a43a21;color:#fff9eb;box-shadow:inset 0 0 0 2px #a43a21,inset 0 0 0 3px #ffddaf88;width:38px;height:38px}
.tools button.send svg:last-child{width:21px;height:21px}
.tools button.send:enabled:hover{background:#87321f}
.jump{position:absolute;top:-33px;right:var(--pad);background:#fffdf5;border:1px solid #d8d6bd;box-shadow:0 3px 9px #38371817;font-size:12px}
aside{background:#f6f5ec;--pad:clamp(22px,2.45vw,54px)}
aside .bar{border-bottom:0}
aside .bar>button{padding-right:1px}
.paper{padding:0 var(--pad) 24px}
.hero{padding:24px 26px;background:linear-gradient(90deg,#fbefdc 6%,#faeedbd1 23%,#faeedbb0 48%,#fff3db22 87%),var(--bridge) center center/cover;border:1px solid #dfd3bd;border-radius:9px;overflow:hidden;min-height:clamp(150px,19vh,225px);display:flex;flex-direction:column;justify-content:center;gap:12px}
.hero>small{color:#835731;letter-spacing:.12em;font:600 14px var(--song)}
.hero>small:after{content:'';display:inline-block;background:linear-gradient(90deg,#b8985d,transparent);width:52px;height:1px;vertical-align:middle;margin-left:10px}
h1{overflow-wrap:anywhere;font:clamp(25px,2.1vw,40px)/1.22 var(--kai);letter-spacing:.08em}
.hero div{display:flex;align-items:center;gap:10px;font-size:14px;font-weight:500;color:#324e41;text-shadow:1px 1px 3px #fff9ed}
.hero i{width:1px;height:12px;background:#ad9a75}
.meter{gap:16px;padding:21px 2px 17px;font-size:14px;color:#506756}
.meter div{flex:1;background:#dfdfce;height:4px;border-radius:4px;overflow:hidden}
.meter div i{height:100%;display:block;background:var(--deep);border-radius:4px;transition:width .55s}
.meter strong{font:600 16px var(--song);color:var(--ink)}
.sheets{display:grid;grid-template-columns:minmax(0,1fr);padding:0 18px;background:#fffdf6;border:1px solid #dbd8c6;border-radius:9px}
.sheets button{min-height:clamp(63px,8.25vh,90px);padding:9px 4px;gap:14px;text-align:left;border-radius:0}
.sheets button+button{border-top:1px solid #e6e3d6}
.sheets button:hover{background:#f4f4e9}
.docicon{height:38px;width:38px;display:grid;place-items:center;color:#696d55;border:1px solid #dcd7c2;border-radius:6px;background:#f7f4e9;flex-shrink:0}
.docicon svg{width:21px;height:21px}
.ready .docicon,.now .docicon{color:var(--deep);background:#e7eee1;border-color:#d0dbc7}
.name{flex:1;min-width:0}
.name b{font:600 16px/1.55 var(--song)}
.name small,.popover small{display:block;color:var(--faded);font:12px/1.65 -apple-system,BlinkMacSystemFont,"PingFang SC",sans-serif;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.flag{font-size:13px;color:#7b7f70;display:flex;align-items:center;gap:5px;flex:none}
.yes,.now .flag{color:#286044}.flag svg{width:15px}
.sheets button>svg{color:#8d957e;width:15px}
.footnote{gap:6px;font-size:12px;color:var(--faded);padding:16px 0}
.footnote svg{width:14px}
.spin{animation:rivespin 1.5s linear infinite}@keyframes rivespin{to{transform:rotate(360deg)}}
.reading{animation:riveIn .25s ease both}
.reading .bar{margin:0;height:52px;gap:6px;position:sticky;top:0;background:#f6f5ec;z-index:2}
.reading .bar button{font-size:13px;padding:6px}
.leaf{padding:30px;border:1px solid #d8cfb9;background:#fffcf1;line-height:1.86;box-shadow:inset 0 0 0 6px #fffcf1,inset 0 0 0 7px #e6dfcd;overflow-wrap:anywhere}
.leaf small{color:var(--faded)}
.leaf h3{font:600 17px/1.5 var(--song);margin:18px 0 6px;color:var(--deep)}
.leaf p{font-size:15px;white-space:pre-wrap}
.poster{max-width:270px;margin:22px auto;aspect-ratio:2/3;background:linear-gradient(#fff9e7ee 0%,#fff9e755 40%,transparent),var(--banner) center/cover;text-align:center;padding-top:22px;border:1px solid #c9b998}
.poster p{font-family:var(--song);margin-top:6px}
.follow{margin:15px 0}
.draft{margin-top:12px;background:#fffdf6;padding:14px;height:55dvh;border:1px solid var(--gold)}
.popover{position:absolute;background:#fffdf6;border:1px solid #cec7ad;padding:9px;border-radius:8px;box-shadow:0 8px 32px #1b37221f;overflow:auto;z-index:5;animation:riveIn .2s ease-out both;max-height:65dvh}
.popover button{text-align:left;justify-content:flex-start;gap:10px;display:flex;width:100%;padding:8px}
.popover button span{flex:1;min-width:0}
.popover h3{font:22px var(--kai);padding:6px 8px}
.history,.about{top:calc(100% + 8px);right:0;width:min(330px,90vw)}
.about{padding:16px;font-size:14px;line-height:1.8}
.about p{margin:6px 0;color:var(--faded)}
.expertlist{bottom:74px;left:var(--pad);width:min(310px,90%);font-family:var(--song)}
.expertlist img,.expertlist .agent,.expertlist .agent svg{width:39px;height:39px}
.roster{left:auto;top:92%;right:0;bottom:auto}
.toast{position:fixed;left:50%;bottom:30px;transform:translateX(-50%);background:#184637;color:#fffbea;max-width:90vw;width:max-content;padding:12px 20px;border-radius:6px;z-index:10;font-size:14px}
.empty{text-align:center;margin:auto 0;align-self:center;padding:14px 0}
.guide{max-width:360px;width:100%}.guide p{margin:12px 0;line-height:1.8;color:#795032}.guide-note{margin:24px;color:var(--faded)}
.empty .brand{margin:0 0 28px}
.empty h3{font:22px var(--song)}
.empty p{font-size:14px;color:var(--faded);margin:10px 0 20px}
.empty button{width:100%;display:flex;justify-content:space-between;border-bottom:1px solid var(--rule);border-radius:0;text-align:left;min-height:50px}
.tabs{display:none}
@media(max-height:820px){
 .mast{height:64px}.bar{height:60px}.hero{min-height:140px;padding:18px 22px;gap:7px}.meter{padding:14px 2px}
 .feed{gap:17px;padding-block:16px 5px}.composer{padding-block:10px 14px}.write textarea{height:47px}
 .sheets button{min-height:57px;padding-block:6px}.footnote{padding-top:10px}
}
@media(max-width:1100px){
 .conversation,aside{--pad:22px}.columns{grid-template-columns:minmax(0,1.25fr) minmax(380px,1fr)}
 .sheets button{gap:10px}.sheets{padding:0 11px}.group>span{display:none}
 .feed{gap:16px}.hero{padding:18px;background-position:60% 50%}
}
@media(max-width:850px){
 .mast{padding-inline:18px;height:63px}.nav{gap:6px}.title{display:none}
 .brand .inkScrollMark span{font-size:24px}.brand .inkScrollMark svg{width:41px;height:41px}
 .tabs{display:flex;border-bottom:1px solid var(--rule);padding:0 10px;justify-content:center;gap:15px}
 .tabs button{font:600 16px var(--song);border-radius:0;min-width:105px;height:44px;border-bottom:2px solid transparent}
 .tabs button[aria-pressed=true]{border-bottom-color:var(--deep)}
 .tabs b{font:600 12px system-ui;color:var(--red)}
 .columns{display:flex}
 .columns>*{flex:1;min-width:0;--pad:clamp(14px,4.5vw,34px)}
 [data-pane=chat] aside,[data-pane=work] .conversation{display:none}
 .bar{height:53px;gap:10px}h2{font-size:23px}
 .group{font-size:13px}.group span{display:flex}.group img.person{width:26px;height:26px}
 .feed{padding:14px var(--pad);gap:19px}
 article{grid-template-columns:41px minmax(0,1fr);gap:10px}
 .person,.agent,.agent svg{width:41px;height:41px}
 .working{gap:6px;flex-wrap:wrap;font-size:13px}
 article b,.working b{font-size:16px}
 .composer{padding:8px var(--pad) max(env(safe-area-inset-bottom),14px)}
 .mine>div{max-width:94%;padding:11px 13px}
 .write{padding:12px}.write textarea{height:46px}
 .river_markdown{font-size:15px;line-height:1.76}
 .tools{padding-top:6px}
 .decision{margin-left:0}
 .choices{gap:7px}
 .choices button.dark,.choices button:not(.dark){padding:10px 12px;font-size:14px}
 .flight{font-size:13px;gap:5px}.flight i{flex:1}
 .hero{min-height:140px;gap:10px}
 .name b{font-size:16px}
 .sheets button{min-height:64px}
 .nav .dark{padding:9px 13px}
}
@media(max-width:550px){
 .nav button.anchor{padding:8px}.nav .anchor span{display:none}
 .mast{padding-inline:13px}.nav{gap:3px}.nav .dark{padding:9px 10px}
 .brand .inkScrollMark{gap:5px}.brand .inkScrollMark i{font-size:12px}
 .hero div{font-size:13px;gap:7px}.hero{background-position:center}
 .sheets button{gap:8px}
 .leaf{padding:20px}
 .composer textarea::placeholder{font-size:14px}
 .roster{max-height:55dvh}
}
@media(max-width:380px){
 .mast .brand .inkScrollMark i,.group span{display:none}.mast .brand .inkScrollMark span{font-size:22px}
 .nav .dark{padding:9px 7px;font-size:13px}.nav .dark svg{display:none}
 .hero{padding:12px}.hero div{gap:5px}.sheets button>svg{display:none}
 .choices button.dark,.choices button:not(.dark){padding:9px;font-size:13px}
 .tools{gap:0}.tools button{padding-inline:4px}
 .tools .anchor{font-size:13px}
 .name small{font-size:12px}
}
@media(prefers-reduced-motion:reduce){*,*:before,*:after{animation:none!important;transition:none!important}}
.part{display:flex;width:100%;padding:10px 0;justify-content:space-between;border-bottom:1px solid var(--rule)}
@media(max-width:850px){.feed{gap:16px;padding-block:12px}.working .person{width:33px;height:33px}}
@media(max-width:380px){.feed{gap:12px}.river_markdown{line-height:1.65}.working{font-size:12px}.working b{font-size:14px}.decision button{padding-inline:8px}}

  .hero div{flex-wrap:wrap}.hero h1{max-width:80%;line-height:1.35;text-wrap:balance;text-shadow:0 1px 5px #fff8e8,0 0 8px #fff8e8}
  .agent .inkScrollMark{padding:0}.agent .inkScrollMark svg{width:100%;height:100%}
  .headback{padding:6px}
  .notes{color:#466653;font-size:14px;line-height:1.75}
  .pickroles{display:flex;flex-wrap:wrap;gap:5px;margin-block:8px}
  .pickroles button{border:1px solid #d7d5c7;font-size:14px;padding:6px 10px;color:#56685f}
  .pickroles button[aria-pressed=true]{background:#e7eee0;border-color:#9caf97;color:#154733}
  .choices{gap:7px}
  .working{flex-wrap:wrap}
  .working span{font-size:13px}
  .error{color:#963b23;overflow-wrap:anywhere}
  .mast .brand{min-width:0}.mast .nav{gap:8px}
  .decision,.name,.part,.mine>div{overflow-wrap:anywhere;min-width:0}
  .paper .bar{margin:0}
  .leaf h2{line-height:1.4}
  .decision button{margin-top:6px}
  .write textarea:read-only{color:var(--faded)}
  .expertlist{max-height:min(60dvh,480px)}
  .history{max-height:min(62dvh,440px)}
  @media(max-width:550px){.hero h1{font-size:22px;max-width:90%}.choice,.tools button{min-height:39px}.group{padding-inline:3px}.bar .status{white-space:nowrap}}
  @media(max-width:380px){.tools .anchor{gap:3px}.tools .anchor svg:first-child{display:none}.sheets{padding-inline:6px}.sheets button{gap:5px}.sheets .name b{font-size:14px}.sheets .flag{font-size:12px}.sheets .docicon{width:30px;height:34px}.working span{max-width:95px}}
  @media(min-width:851px) and (min-height:821px) and (max-height:995px){.hero{min-height:136px;padding:16px 19px;gap:6px}.hero h1{font-size:25px}.sheets button{min-height:7.5vh;padding-block:7px}.meter{padding-block:13px}}
  .history{max-width:calc(100vw - 35px)}
  .scroll,.paper{overscroll-behavior:contain}
  .fold{margin:6px 0;padding:0;font-size:13px;color:var(--faded)}
  .group[aria-expanded=true],.tools .anchor[aria-expanded=true]{background:#e7eee0}
  @media(max-width:550px){.mast .brand .inkScrollMark i{display:none}.mast{gap:2px;padding-inline:9px}.mast .nav{gap:0}.headback{padding-inline:4px}.brand .inkScrollMark span{font-size:21px}.hero h1{font-size:24px}.tools button{min-height:40px}.bar{gap:6px}.hero div{gap:5px}}
  @media(max-width:360px){.mast .brand .inkScrollMark svg{width:30px}.mast .brand .inkScrollMark span{font-size:18px}.mast .nav button{font-size:12px}.group{font-size:12px}}
  @media(max-height:550px){.mast{height:44px}.mast .brand svg,.group span{display:none}.bar,.tabs button{height:38px}.composer{padding-block:4px}.write{padding:5px 9px}.write textarea{min-height:36px;height:36px}.tools{padding-top:2px}}
}
.yd-hint{display:flex;gap:6px;align-items:center;justify-content:flex-end}
.yd-hint button{background:#eaf0e4;color:#215342;border:1px solid #d6dfcc;border-radius:5px;padding:6px 11px;cursor:pointer;font:600 14px/1.5 system-ui}
`
