import {mountains} from './boardArt.ts'
export const dispatchCSS=`
.yd-hint{display:flex;align-items:center;gap:10px;flex-wrap:wrap;justify-content:flex-end}
.yd-hint button,.yd-summary button{background:transparent;color:#22523e;border:0;font:600 14px var(--x-book,serif);min-height:36px;cursor:pointer}
dialog.yd{--green:#194b3c;--line:#d9d4be;position:fixed;padding:0;margin:auto;inset:0;width:min(660px,96vw);max-width:none;max-height:94dvh;border:1px solid #c9bea2;border-radius:12px;background:#fcfaf1;color:#1a382e;box-shadow:0 20px 72px #102f2866;font:15px/1.75 var(--x-book,serif);text-align:left}
.yd *{box-sizing:border-box}
.yd::backdrop{background:#142b2361;backdrop-filter:blur(3px)}
.yd-inner{display:flex;flex-direction:column;max-height:92dvh;min-height:min(520px,84dvh)}
.yd button{font:inherit;cursor:pointer;color:inherit;border:none;background:none;padding:0}
.yd button:focus-visible,.yd textarea:focus-visible{outline:2px solid #ab492d;outline-offset:1px}
.yd header{display:block;padding:18px 24px;background:linear-gradient(90deg,#f8f3e5 8%,#f8f3e5b0 54%,#f8f3e522),url(${mountains}) center 53%/cover;border-bottom:1px solid var(--line)}
.yd header button{float:right;background:#fffdf2df;border:1px solid #c7c8ae;border-radius:50%;font:22px/1 system-ui;width:38px;height:38px}
.yd h2{margin:0 0 6px;font:normal 30px/1.25 var(--x-title,serif);letter-spacing:3px;color:#153f33}
.yd small,.yd-summary small{display:block;font:13px/1.6 system-ui;color:#516455;overflow-wrap:anywhere}
.yd header small{display:inline;background:#fffaf0ae}
.yd .yd-paper[data-conversation-scroll]{flex:1 1 auto;min-height:0;display:block;height:auto;padding:18px 24px;overflow:auto;overscroll-behavior:contain;scrollbar-width:thin;background:#fcfaf1;color:#1a382e}
.yd textarea{display:block;background:#fffef9;color:#17392c;border:1px solid #c6c3a9;border-radius:7px;resize:vertical;min-height:66px;max-height:200px;padding:10px 12px;font:16px/1.6 var(--x-book,serif);width:100%}
.yd .yd-guide{color:#78512d;font-size:14px;line-height:1.65;overflow-wrap:anywhere;margin:10px 0}
.yd-people{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:9px;margin:12px 0}
.yd .yd-people button{min-width:0;display:flex;text-align:left;align-items:center;gap:9px;padding:10px;border:1px solid var(--line);border-radius:6px;background:#fffdf6}
.yd .yd-people button[aria-pressed=true]{border-color:#9da88a;background:linear-gradient(100deg,#e8edde,#fcfbf3)}
.yd .yd-people i{margin-left:auto;display:grid;place-items:center;width:22px;height:22px;border:1px solid #c4c9b0;font:14px/1 system-ui;flex-shrink:0;border-radius:4px;color:#506751}
.yd .yd-people [aria-pressed=true] i{color:#fffaed;background:#9e3a23;border:1px solid #fffaed;outline:1px solid #9e3a23}
.yd img{width:46px;height:46px;object-fit:contain;flex-shrink:0}
.yd input{vertical-align:middle;accent-color:#20503d;width:17px;height:17px}
.yd label{cursor:pointer;display:block;padding:5px 0}
.yd progress{accent-color:#1c513f;width:100%;height:6px}
.yd-turn{border-bottom:1px solid var(--line);padding:14px 0;overflow-wrap:anywhere}
.yd-turn b{display:flex;align-items:center;gap:10px;color:#164736;margin-bottom:6px;font-size:17px}
.yd-turn summary{cursor:pointer;color:#934129;font-size:14px}
.yd-summary{background:#f1f1e4;border-left:3px solid #9d3921;padding:14px 16px;margin:12px 0;font:14px/1.8 var(--x-book,serif);color:#193d30;overflow-wrap:anywhere}
.yd-summary>b{font:23px var(--x-title,serif)}
.yd-summary button{float:right;min-height:28px}
.yd-summary p,.yd-turn p{margin:7px 0}
.yd .yd-controls{border-top:1px solid var(--line);display:flex;align-items:center;justify-content:space-between;gap:10px;padding:13px 24px max(13px,env(safe-area-inset-bottom));background:#faf7ec}
.yd-controls span{overflow-wrap:anywhere;line-height:1.55}
.yd-controls [role=alert]{color:#93361d;max-height:22dvh;overflow:auto}
.yd .yd-main{flex-shrink:0;background:#194b3c;box-shadow:inset 0 0 0 3px #194b3c,inset 0 0 0 4px #d5bd7e99;color:#fffcef;border-radius:6px;padding:10px 18px;min-height:44px;font-weight:bold}
.yd button:disabled{opacity:.56;cursor:default}
@media(prefers-reduced-motion:no-preference){.yd[open],.yd-turn,.yd-summary{animation:yd-ink .27s ease-out both}@keyframes yd-ink{from{opacity:0;transform:translateY(5px)}}}
@media(max-width:520px){
.yd-people{grid-template-columns:minmax(0,1fr);gap:6px}
.yd .yd-people button{padding:6px 10px}
.yd header,.yd .yd-paper[data-conversation-scroll],.yd .yd-controls{padding:12px 14px}
.yd .yd-main{padding:9px 12px}.yd-controls{font-size:14px}.yd h2{font-size:25px}
.yd img{width:39px;height:39px}
}
`
