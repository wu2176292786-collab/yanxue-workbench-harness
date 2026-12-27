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
`
