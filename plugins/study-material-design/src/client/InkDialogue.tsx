import { mountains } from './boardArt.ts'
import { writingCSS } from './inkWriting.ts'

export function InkBrand(){
  return <span data-study-hero="" className="inkScrollMark">
    <svg viewBox="0 0 100 100" aria-hidden="true" fill="currentColor">
      <circle cx="65" cy="30" r="20" fill="#c25435" opacity=".94"/>
      <path d="M91 41C85 5 39-4 15 21 32 6 56 4 76 16 48-2 3 17 5 55 6 86 45 104 73 89 49 106 8 91 2 61-6 18 40-12 76 10Q91 21 91 41M11 60Q22 94 56 90 20 93 11 60M65 91Q94 78 94 42 103 78 65 91M90 72l6-10-4 11-7 6Z"/>
      <path d="M13 71 41 36 31 40 53 22 76 33 60 34 57 43 51 46 68 69 80 76 64 73 51 60 47 73 55 78 38 77 41 65 26 71 36 53Z"/>
      <path d="m25 40 27-20 24 12-24-7-25 16M37 49l-24 27 5-2 22-24 25-6 4 3-4 3-4-8z"/>
      <path d="M55 42Q36 42 31 49T8 50Q27 62 38 50L23 60Q36 59 44 50L58 46Z" fill="#b03921"/>
      <path d="M21 82Q44 76 78 82L35 81 12 85Z"/>
    </svg>
    <span>研学实践宝</span><i aria-hidden="true">江湖</i>
  </span>
}

export const DIALOGUE_CSS=writingCSS+`
html body [data-conversation-content]{
 --x-title:Ink42832,"Kaiti SC","STKaiti",KaiTi,serif;--x-book:"Songti SC",STSong,"Noto Serif CJK SC",serif;
 --writing-paper:#fbf9f1;--writing-edge:#b6a47e
}
html body [data-conversation-scroll],html body [data-composer-seat]{background:var(--writing-paper)}
html body [data-content-phase=hero] [data-conversation-scroll]{
 background:linear-gradient(to bottom,#fbf9f1 0%,#fbf9f1 16%,#fbf9f1aa 32%,#fbf9f178 50%,#fbf9f1 73%),
 radial-gradient(ellipse 46% 26% at 50% 42%,#fffcefef,transparent),url(${mountains}) center 39% / auto 54% no-repeat,var(--writing-paper);
 background-blend-mode:normal,normal,multiply,normal
}
html body [data-content-phase=hero] [data-composer-seat]{background:none}
html body [data-composer-seat] .inkScrollMark{display:inline-flex;align-items:center;gap:.32em;white-space:nowrap;font:400 clamp(27px,7.8cqw,40px)/1.22 var(--x-title);letter-spacing:.07em;color:#143e32;padding:12px 0 17px;text-shadow:0 1px 7px #fffdf4,0 0 15px #fffdf4}
.inkScrollMark svg{width:1.72em;height:1.72em;filter:drop-shadow(0 1px 3px #fffdf5)}
.inkScrollMark i{writing-mode:vertical-rl;border:1px solid #fff4dd;outline:1px solid #ad3b21;background:#ab361e;color:#fff9ed;padding:3px 1px;font:400 .35em/1 var(--x-title);border-radius:2px;transform:rotate(4deg);text-shadow:none}
html body [data-conversation-content] [data-composer-seat] [data-composer-card]{
 position:relative;border:1px solid #bfb293;border-radius:10px;
 background:linear-gradient(112deg,#fffdf7fa,#fdfaf0f7);
 box-shadow:inset 0 0 0 3px #fffdf7,inset 0 0 0 4px #ded3b97a,0 5px 17px #4b39140a;
 transition:border-color 180ms ease,box-shadow 180ms ease
}
html body [data-conversation-content] [data-composer-seat] [data-composer-card]:focus-within{
 border-color:#48715b;box-shadow:inset 0 0 0 3px #fffdf7,inset 0 0 0 4px #b5ab815e,0 3px 16px #31523614
}
html body [data-composer-card] [data-composer-placeholder]{color:#787b69;font-family:var(--x-book);font-size:15px}
html body [data-composer-card] [data-composer-input]{caret-color:#a5351d;color:#183e32;font-size:16px}
html body [data-composer-card] [class$="_row"]:has(.sx-dock){
 padding-block:8px;background:linear-gradient(90deg,transparent,#c8b992 18%,#d8d4bf 82%,transparent) center top/95% 1px no-repeat
}
html body [data-composer-card] .sx-dock{color:#194d3c;background:#e8eee0;border:1px solid #cdd7c0;border-radius:5px}
html body [data-composer-card] .sx-dock button:first-child span{font:600 13px var(--x-book)}
html body [data-composer-card] [class$="_trailing"] button[class$="_primary"]{
 color:#fffbeb;border-radius:8px;box-shadow:inset 0 0 0 2px #a13b25,inset 0 0 0 3px #eecaa38f;background:#a13b25;min-width:33px;min-height:33px
}
html body [data-conversation-content] [data-composer-seat] [data-composer-card] [class$="_trailing"] button[class$="_primary"]:disabled{background:#eae6d8;color:#777967;box-shadow:none}
html body [data-conversation-content] [data-composer-seat] [data-composer-card] .dsh-ig-pill-button{border-radius:6px}
html body [data-conversation-scroll] [data-message-bubble]{background:#e8efe1;color:#1f4133;border-radius:12px 3px 12px 12px}
html body [data-chat-flow-kind=assistant-step] [class$="_markdown"]{
 color:#23392f;font:16px/1.88 var(--x-book);overflow-wrap:anywhere
}
html body [data-chat-flow-kind=assistant-step] [class$="_markdown"] :is(h1,h2,h3){
 font:400 1.4em/1.5 var(--x-title);color:#163f32;letter-spacing:.045em;margin:1em 0 .42em
}
html body [data-chat-flow-kind=assistant-step] [class$="_markdown"] :is(h1,h2,h3)::before{
 content:"";display:inline-block;vertical-align:-.08em;width:4px;height:1em;background:#a13c21;transform:rotate(8deg);margin-right:10px;border-radius:25%
}
html body [data-chat-flow-kind=assistant-step] [class$="_markdown"] :is(td,th){
 font:14px/1.65 system-ui;color:#254237;white-space:normal;overflow-wrap:anywhere;padding:9px 10px
}
html body [data-chat-flow-kind=assistant-step] [class$="_markdown"] th{font-weight:600;background:#e8ebdc}
html body [data-chat-flow-kind=assistant-step] [class$="_markdown"] th:first-child{box-shadow:inset 3px 0 #af4a31}
html body [data-chat-flow-kind=assistant-step] [class$="_markdown"] hr{height:1px;border:0;background:linear-gradient(90deg,#b5a071,transparent)}
html body [data-chat-flow-kind=assistant-step] div[data-streaming]>div>[class$="_markdown"]:last-child>:is(p,h1,h2,h3):last-child::after{
 content:"";position:absolute;width:1.25em;height:1.25em;margin:-.08em 0 0 .04em;pointer-events:none;
 background:center/contain no-repeat url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 28 28'%3E%3Cpath fill='%23213d31' d='M24 1 10 16l3 3L27 4zM9 17C3 18 7 23 1 26q9-1 11-6Z'/%3E%3Cpath stroke='%23c39753' stroke-width='2' d='m12 14 3 3'/%3E%3C/svg%3E")
}
@media(prefers-reduced-motion:reduce){
 html body [data-conversation-content] [data-composer-seat] [data-composer-card]{transition:none}
 html body [data-chat-flow-kind=assistant-step] div[data-streaming]>div>[class$="_markdown"]:last-child>:is(p,h1,h2,h3):last-child::after{content:none}
}
@container composer (max-width:420px){
 html body [data-composer-seat] .inkScrollMark{padding:8px 0 10px}
 html body [data-composer-card] [data-composer-placeholder]{font-size:14px}
 html body [data-composer-card] :is(.sx-dock button,[class$="_trailing"] button[class$="_primary"]){min-height:40px}
}
`
