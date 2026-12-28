export const teamStyle=`
dialog.yx-team{margin:auto;padding:0;background:#f8f6ee;color:#203d35;width:min(980px,96vw);max-width:100vw;height:min(825px,94dvh);max-height:100dvh;border:1px solid #bfcbbf;border-radius:16px;box-shadow:0 22px 80px #173d3540;font:14px/1.6 system-ui,sans-serif}
.yx-team[open]{display:flex;flex-direction:column}
.yx-team::backdrop{background:rgba(21,42,37,.45);backdrop-filter:blur(4px)}
.yx-team *{box-sizing:border-box}
.yx-team header,.yx-team .yt-line,.yx-team .yt-route{display:flex;align-items:center;gap:8px}
.yx-team header,.yx-team footer{padding:12px 20px;background:#fffef8;border-block:1px solid #dedfd5;flex:none}
.yx-team header div{flex:1;min-width:0}
.yx-team header span{display:block;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.yx-team .yt-body{overflow:auto;flex:1;padding:16px;min-height:0}
.yx-team .yt-line{justify-content:space-between;flex-wrap:wrap;margin:8px 0}
.yx-team .yt-route{overflow:auto;padding:3px;margin-bottom:10px}
.yx-team .yt-route button{flex:1 0 auto}
.yx-team b{color:#a5482e;margin-right:5px}
.yx-team h2,.yx-team h3{font:600 21px/1.5 'STKaiti','Kaiti SC','Songti SC',serif;letter-spacing:.06em;margin:0}
.yx-team h3{font-size:18px;margin-bottom:8px}
.yx-team hr{border:0;border-top:1px solid #dddcd0;margin:18px 0}
.yx-team .yt-split{display:grid;grid-template-columns:36% minmax(0,1fr);gap:24px}
.yx-team section{min-width:0;overflow-wrap:anywhere}
.yx-team button,.yx-team textarea,.yx-team select{font:inherit;color:inherit;border:1px solid #bfcec2;background:#fffef9;border-radius:8px;padding:7px 10px}
.yx-team button{cursor:pointer;min-height:38px}
.yx-team button:disabled{opacity:.5;cursor:default}
.yx-team button:not(:disabled):hover,.yx-team button[aria-pressed=true],.yx-team .yt-brief{background:#e1ebdf;border-color:#527366}
.yx-team button.yt-main{color:white;background:#205244}
.yx-team button.yt-main:not(:disabled):hover{background:#123b31}
.yx-team textarea,.yx-team select{display:block;width:100%;margin:6px 0;resize:vertical}
.yx-team small{color:#53665e;font-size:12px}
.yx-team article,.yx-team .yt-brief{padding:10px 16px;border-radius:10px;margin-bottom:12px}
.yx-team article{background:#fffef9;border:1px solid #d7ded4}
.yx-team p{white-space:pre-wrap;margin:8px 0}
.yx-team .yt-pass{color:#1f634e;margin:8px 0}
.yx-team [role=alert]{color:#9c331d}
@media(max-width:720px){dialog.yx-team{width:100vw;height:100dvh;border-radius:0}.yx-team .yt-split{display:block}.yx-team section{margin-bottom:18px}.yx-team .yt-body,.yx-team header,.yx-team footer{padding:10px 12px}.yx-team footer{padding-bottom:max(10px,env(safe-area-inset-bottom))}.yx-team textarea,.yx-team select{font-size:16px}.yx-team button{min-height:42px}}
dialog.yx-team{width:min(1150px,96vw);height:min(920px,96dvh);border-radius:12px;background:#f7f5ec}
.yx-team header{background:linear-gradient(90deg,#f8f6eb 5%,#faf8eeeb 34%,#f7f5ea35 77%,#faf9f3a8),url(/study/team-ink/bridge.jpg) right 50% / 74% auto no-repeat;padding:12px 24px}
.yx-team h2,.yx-team h3,.yx-team .yt-volumes button,.yx-team .yt-modes button{font-family:'Xuanhe Shoujin','STKaiti','Kaiti SC','KaiTi','Songti SC',serif}
.yx-team header h2{font-size:29px;display:flex;align-items:center;gap:12px}
.yx-team header i{font:normal 12px/1.25 'STKaiti',serif;color:#fff9e9;background:#a8402b;padding:3px;writing-mode:vertical-rl;transform:rotate(-5deg);box-shadow:0 0 0 1px #a8402b;border:1px solid #f3e6d2;border-radius:3px}
.yx-team .yt-modes{padding:0 18px;border-bottom:1px solid #d8dece;display:flex;gap:8px;background:#fffdf7}
.yx-team .yt-modes button{border:0;border-bottom:3px solid transparent;border-radius:0;font-size:17px;background:none;padding:10px 14px}
.yx-team .yt-modes [aria-pressed=true]{border-color:#296052;color:#183b32;font-weight:700}
.yx-team .yt-modes button:nth-child(3){margin-left:auto;font:13px system-ui}
.yx-team .yt-send{display:block;margin:12px 0 4px;color:#205344;background:#edf2e8}
.yx-team .yt-volumes{display:grid;grid-template-columns:repeat(6,minmax(0,1fr));gap:10px}
.yx-team .yt-volumes button{display:flex;align-items:center;justify-content:center;gap:6px;font-size:17px;padding:8px 2px;text-align:left}
.yx-team .yt-volumes img{width:clamp(35px,4.3vw,62px);height:auto}
.yx-team .yt-volumes small{display:block;color:#91442b;letter-spacing:.18em}
.yx-team .yt-volumes [aria-pressed=true]{background:linear-gradient(130deg,#e9f0e4,#d7e7dc);box-shadow:inset 0 -3px #245346}
.yx-team .yt-tasks{display:flex;gap:5px;flex-wrap:wrap}
.yx-team .yt-review{display:grid;grid-template-columns:minmax(0,2fr) minmax(0,3fr);gap:14px;align-items:start;overflow-wrap:anywhere}
.yx-team .yt-review article{padding:20px;box-shadow:0 5px 15px #314a3b07}
.yx-team .yt-by{display:flex;align-items:center;gap:14px;border-bottom:1px solid #e0e1d6;padding-bottom:10px;margin-bottom:12px}
.yx-team .yt-by img{width:84px;height:84px}
.yx-team .yt-by h3{font-size:22px}
.yx-team .yt-scroll-note{background:linear-gradient(#fffdf6fa,#f5f2e7);line-height:1.85}
.yx-team .yt-field{margin-top:10px}
.yx-team .yt-field input{display:block;width:100%;font:inherit;padding:7px 10px;border:1px solid #bfcec2;background:#fffef9;color:inherit;min-width:0;border-radius:7px}
.yx-team .yt-before,.yx-team .yt-after{white-space:pre-wrap;padding:8px 10px;margin-top:5px;background:#f2efe8;color:#685e50;border-left:2px solid #c4ae8a}
.yx-team .yt-after{background:#e6efe5;color:#194535;border-color:#386653}
.yx-team .yt-alert{padding:10px 12px;border-left:2px solid #b37543;background:#fcf1de;color:#7a471b}
.yx-team .yt-save .yt-line{margin:0}
.yx-team .yt-v{padding:7px 0;border-top:1px solid #dfdfd5}
.yx-team .yt-route button{font-family:'STKaiti','KaiTi','Songti SC',serif}
.yx-team :focus-visible{outline:2px solid #946832;outline-offset:2px}
@media(prefers-reduced-motion:no-preference){
.yx-team .yt-by img,.yx-team .yt-volumes [aria-pressed=true] img{animation:yt-ink .38s ease-out}
.yx-team .yt-review article,.yx-team .yt-brief{animation:yt-paper .28s ease-out}
@keyframes yt-ink{from{opacity:.2;transform:translateX(-5px) rotate(-6deg)}}
@keyframes yt-paper{from{opacity:.2;transform:translateY(5px)}}
}
@media(max-width:920px){.yx-team .yt-volumes{grid-template-columns:repeat(3,minmax(0,1fr));gap:5px}.yx-team .yt-volumes button{padding:4px 0}}
@media(max-width:720px){
dialog.yx-team{width:100vw;height:100dvh;border-radius:0}
.yx-team header{padding:8px 12px;background-size:auto,auto 100%}
.yx-team header h2{font-size:22px}
.yx-team .yt-modes{padding:0 5px;gap:0}
.yx-team .yt-modes button{font-size:16px;padding:6px 10px}
.yx-team .yt-review{grid-template-columns:minmax(0,1fr);gap:0}
.yx-team .yt-review article{padding:12px}
.yx-team .yt-volumes button{font-size:14px;gap:2px}
.yx-team .yt-volumes img{width:33px}
.yx-team .yt-by img{width:60px;height:60px}
.yx-team .yt-field input{font-size:16px}
.yx-team .yt-save button{padding:6px 9px}
.yx-team .yt-save .yt-line{gap:5px}
.yx-team .yt-save small{display:none}
.yx-team .yt-save{max-height:34dvh;overflow:auto}
}
.yx-team .yt-modes button:nth-child(3){margin:0;font:17px var(--x-title,'Kaiti SC',serif)}
.yx-team .yt-modes button:last-child:not([aria-pressed]){margin-left:auto;font:13px system-ui}
.yx-team .ym-board{padding:0;background:#fffef8;scroll-padding-block:12px}
.yx-team .ym-result .ym-jump{display:block;color:#27503b;background:#f0f4ea;margin:8px 0}
.yx-team .ym-tabs{display:flex;gap:5px;padding:10px 15px;border-bottom:1px solid #dcdac9;overflow-x:auto;scrollbar-width:thin}
.yx-team .ym-tabs button{flex:1 0 auto;display:flex;align-items:center;gap:7px;border-color:transparent;padding:5px 8px;font:600 15px/1.5 'Songti SC',serif;text-align:left}
.yx-team .ym-tabs button[aria-pressed=true]{border-color:#b5c8af;background:#eef3e9;box-shadow:inset 3px 0 #a33e27}
.yx-team .ym-tabs img{width:40px;height:44px;object-fit:contain}
.yx-team .ym-tabs small{display:block;font:12px system-ui;color:#786137}
.yx-team .ym-grid{display:grid;grid-template-columns:minmax(0,2fr) minmax(0,3fr);min-height:calc(100% - 80px);font-size:15px;line-height:1.75}
.yx-team .ym-grid section{margin:0;padding:17px 25px}
.yx-team .ym-ask{background:linear-gradient(135deg,#faf9ef,#fffdf7);border-right:1px solid #dcdac9}
.yx-team .ym-identity{display:flex;align-items:center;gap:14px}
.yx-team .ym-identity img{width:74px;height:74px;object-fit:contain}
.yx-team .ym-identity h3{font:600 21px/1.5 'Songti SC',serif;margin:0}
.yx-team .ym-identity small,.yx-team .ym-note{color:#80562d}
.yx-team .ym-facts,.yx-team .ym-transfer{color:#25523d;background:#edf2e9;padding:9px 13px;border-left:2px solid #789476}
.yx-team .ym-grid fieldset{padding:0;border:0;min-width:0;margin:10px 0}
.yx-team .ym-grid legend{padding:0;font-weight:600}
.yx-team .ym-grid button{font-size:14px;padding:6px 11px;border-radius:6px}
.yx-team .ym-grid fieldset button{margin:5px 6px 0 0}
.yx-team .ym-grid button[aria-pressed=true]{border-color:#33654b;box-shadow:inset 0 0 0 1px #33654b}
.yx-team .ym-ask textarea,.yx-team .ym-transfer textarea{padding:8px 10px;line-height:1.5}
.yx-team .ym-begin{display:block;font-size:14px;margin-block:8px}
.yx-team .ym-ask input{accent-color:#20553f}
.yx-team .ym-grid .yt-main{min-height:44px;box-shadow:inset 0 0 0 2px #205244,inset 0 0 0 3px #b5ac79;font-weight:600}
.yx-team .ym-submit{position:sticky;bottom:0;background:#fffdf7;padding:6px 0}
.yx-team .ym-start{display:block;width:100%;margin-top:8px}
.yx-team .ym-paper h3{font:25px var(--x-title,'Kaiti SC',serif);margin:0}
.yx-team .ym-seal{border:1px solid;color:#9d3d26;transform:rotate(-3deg);padding:1px 8px;font:16px/1.6 'Songti SC',serif;border-radius:3px}
.yx-team .ym-paper dl>div{display:grid;grid-template-columns:6em minmax(0,1fr);gap:8px;padding:10px 0;border-bottom:1px solid #e6e4d6}
.yx-team .ym-paper dt{color:#855e32}
.yx-team .ym-paper dd{margin:0;white-space:pre-wrap}
.yx-team .ym-paper summary{cursor:pointer;color:#586958}
.yx-team .ym-buttons{display:flex;flex-wrap:wrap;gap:8px;margin-top:10px}
.yx-team .ym-transfer{margin:14px 0}
.yx-team .ym-transfer b{color:#24523e}
.yx-team .ym-empty{padding-top:24px;color:#4c6658}
.yx-team .ym-empty p{border-bottom:1px solid #e1dfd0;padding:12px 0}
@media(min-width:881px){
 .yx-team .ym-board{display:flex;flex-direction:column;overflow:hidden}
 .yx-team .ym-tabs{flex:none}
 .yx-team .ym-grid{min-height:0;flex:1}
 .yx-team .ym-grid section{overflow:auto;scrollbar-width:thin;scrollbar-color:#cad2bf transparent}
 .yx-team .ym-ask fieldset{margin:6px 0}
 .yx-team .ym-ask{scroll-padding-bottom:100px}
 .yx-team .ym-ask p{line-height:1.6}
 .yx-team .ym-ask .ym-identity img{width:60px;height:60px}
}
@media(max-width:880px){
 .yx-team .ym-grid section{padding:16px}
 .yx-team .ym-grid{grid-template-columns:43% 57%}
}
@media(max-width:720px){
 dialog.yx-team{height:100dvh;width:100vw;border-radius:0}
 .yx-team .yt-modes{padding:0 4px;gap:0;overflow:auto;flex-shrink:0}
 .yx-team .yt-modes button,.yx-team .yt-modes button:nth-child(3),.yx-team .yt-modes button:last-child:not([aria-pressed]){font-size:14px;white-space:nowrap;padding:7px 5px;flex:1}
 .yx-team .ym-grid{display:flex;flex-direction:column}
 .yx-team .ym-ask{border:0;border-bottom:1px solid #dcdac9}
 .yx-team .ym-grid:not(.ym-incoming):has(.ym-result) .ym-paper{order:-1;border-bottom:1px solid #dcdac9}
 .yx-team .ym-tabs{padding:5px 9px}
 .yx-team .ym-tabs img{width:32px;height:36px}
 .yx-team .ym-identity img{width:56px;height:56px}
 .yx-team .ym-paper dl>div{grid-template-columns:4.5em minmax(0,1fr)}
 .yx-team .ym-grid button{min-height:43px}
 .yx-team .ym-submit{position:static}
 .yx-team .ym-grid textarea,.yx-team .ym-grid select{font-size:16px}
}
`
