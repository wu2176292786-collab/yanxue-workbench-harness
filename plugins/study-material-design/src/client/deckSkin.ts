// 正式 PPT 宿主通过同源桥加载独立文档。样式只作用于编辑器控件，保留幻灯片和导出的原配色。
const deckSkin = `
body {background:#f6f3e9;color:#203e32;--paper:#fffdf5;--edge:#dbd8c7;--pine:#235340}
#topbar,#thumbs,#inspector,#editor,#color-panel,#content-panel {background:var(--paper);border-color:var(--edge);color:#214335;scrollbar-color:#c1c8b4 transparent;scrollbar-width:thin}
#topbar .brand {font-family:"Songti SC","STSong",serif;font-size:16px}
#topbar .brand em {color:#a44125}
#topbar .ctl-label,#editor :is(h3,label,.hint,.plabel),#content-panel :is(.hint,h4),#web-status,#color-panel h4 {color:#546856}
#topbar :is(.btn,.stepper,#color-btn),#editor .btn,#content-panel .btn,#paper-size {color:#254e3d;border-radius:5px;background:#eef1e7;box-shadow:inset 0 0 0 1px #d3dac6;border:none}
#topbar .stepper :is(button,.num) {color:#254e3d}
#topbar :is(.btn,#color-btn):hover:enabled,#topbar #color-btn[aria-expanded=true],#topbar .stepper button:hover {background:#dce6d6}
#topbar #export-btn,#editor #web-btn,#content-panel .primary {background:var(--pine);color:#fffdf3;box-shadow:inset 0 0 0 1px #1e4937}
#topbar #export-btn:hover:enabled,#editor #web-btn:hover {background:#32684f}
#thumbs .thumb.active {border-color:#a9472d;box-shadow:0 0 0 1px #bca779}
#thumbs .thumb.active .idx {background:#a9472d;color:white}
#stage {background:radial-gradient(ellipse at 16% 98%,#dce2d5,transparent 68%),#f5f2e9}
#stage-inner {box-shadow:0 8px 24px #26382c29}
#editor :is(input:not([type=range],[type=checkbox],[type=color]),textarea,select),#content-panel textarea {color:#1d4332;background:#faf9f0;border:1px solid #d2d6c8;border-radius:5px;accent-color:var(--pine)}
#editor h3 {border-left:3px solid #a14225;padding-left:8px;font:600 15px "Songti SC",serif;color:#234d3c}
#editor :is(.photo-opt,.treat-chip).active {border-color:var(--pine);background:#e9efdf}
#editor :is(.treat-chip,.reset-layout,#web-close),#editor #web-panel {border-color:var(--edge);color:var(--pine)}
#editor :is(.hint,.pill,.badge,.treat-note) {color:#516751}
#editor .kind-badge {background:#e6eddf;color:#1c4b36}
#topbar button:disabled {opacity:.6}
#content-panel :is(input,textarea),#editor :is(input,textarea){caret-color:var(--pine)}
#content-panel :is(input,textarea):focus,#editor :is(input,textarea):focus {border-color:#668269;box-shadow:0 0 0 2px #54755819}
#color-panel {--brand:var(--pine)}
#topbar :focus-visible,#editor :focus-visible,#color-panel :focus-visible {outline:2px solid #975433}
@media(max-width:609px){#topbar{overflow-x:auto;scrollbar-width:thin}#topbar>*{flex-shrink:0}#editor :is(input,textarea){font-size:16px}}
`

export function watchDeck() {
  const selector = '.yxd iframe'
  const attach = (frame:Element) => {
    if (!(frame instanceof HTMLIFrameElement) || !frame.matches(selector)) return
    const doc = frame.contentDocument
    if (!doc?.head || !doc.querySelector('#topbar') || !doc.querySelector('#stage') || doc.querySelector('style[data-ink-deck]')) return
    const style=doc.createElement('style')
    style.dataset.inkDeck=''
    style.textContent=deckSkin
    doc.head.appendChild(style)
  }
  const loaded=(event:Event)=>{if(event.target instanceof HTMLIFrameElement)attach(event.target)}
  document.addEventListener('load',loaded,true)
  document.querySelectorAll(selector).forEach(attach)
  return ()=>{
    document.removeEventListener('load',loaded,true)
    document.querySelectorAll<HTMLIFrameElement>(selector).forEach(f=>f.contentDocument?.querySelector('style[data-ink-deck]')?.remove())
  }
}
