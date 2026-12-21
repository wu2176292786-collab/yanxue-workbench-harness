/** Stylesheet of the execution canvas. Every selector is scoped under `.xc-root`. */
export const CANVAS_CSS = String.raw`
.xc-root {
  --xc-bg: #f7f5f2; --xc-surface: #ffffff; --xc-line: rgba(28, 25, 23, .07); --xc-line-2: rgba(28, 25, 23, .12);
  --xc-ink: #1c1917; --xc-ink-2: #57534e; --xc-ink-3: #a8a29e; --xc-brand: #ff7a1a; --xc-brand-2: #f2553a; --xc-brand-soft: #fff3e8;
  --xc-ok: #1fa877; --xc-ok-soft: #e8f7f0; --xc-warn: #f5a524; --xc-warn-soft: #fff7e6; --xc-bad: #e5484d; --xc-bad-soft: #fdecec;
  --xc-idle: #c7c2bc; --xc-radius: 14px; --xc-shadow: 0 1px 2px rgba(28,25,23,.04), 0 10px 28px -18px rgba(28,25,23,.28);
  container-type: inline-size; height: 100%; width: 100%; overflow-y: auto; overflow-x: hidden; background:
    radial-gradient(120% 60% at 100% 0%, rgba(255,138,31,.07), transparent 60%), radial-gradient(80% 50% at 0% 10%, rgba(255,214,170,.12), transparent 60%), var(--xc-bg);
  color: var(--xc-ink); font-size: 13px; line-height: 1.45; display: flex; flex-direction: column; gap: 12px; padding: 12px 14px 18px; box-sizing: border-box;
}
.xc-root *, .xc-root *::before, .xc-root *::after { box-sizing: border-box }
.xc-root > * { flex: none }
.xc-root[data-maximized] { position: fixed; inset: 0; z-index: 2000; height: 100vh; width: 100vw; padding: 18px 28px 28px; box-shadow: 0 0 0 100vmax rgba(28,25,23,.2) }
.xc-root button { font: inherit; color: inherit }
.xc-card { background: var(--xc-surface); border: 1px solid var(--xc-line); border-radius: var(--xc-radius); box-shadow: var(--xc-shadow); contain: layout style }
.xc-glass { background: rgba(255,255,255,.88); backdrop-filter: blur(6px); -webkit-backdrop-filter: blur(6px); border: 1px solid rgba(255,255,255,.78); box-shadow: inset 0 1px 0 rgba(255,255,255,.85), var(--xc-shadow) }
.xc-muted { color: var(--xc-ink-3) }
.xc-h { font-size: 13px; font-weight: 650; display: flex; align-items: center; gap: 8px; margin: 0 }
.xc-h small { font-weight: 400; color: var(--xc-ink-3); font-size: 12px }
.xc-row { display: flex; align-items: center; gap: 8px; min-width: 0 }
.xc-grow { flex: 1; min-width: 0 }
.xc-ellipsis { overflow: hidden; text-overflow: ellipsis; white-space: nowrap }
.xc-mono { font-family: ui-monospace, "SF Mono", Menlo, monospace; font-size: 11.5px }

/* buttons */
.xc-btn { height: 30px; padding: 0 10px; border-radius: 9px; border: 1px solid var(--xc-line-2); background: var(--xc-surface); display: inline-flex; align-items: center; gap: 6px; cursor: pointer; font-size: 12.5px; white-space: nowrap; transition: background .15s, border-color .15s, box-shadow .15s }
.xc-btn svg { width: 15px; height: 15px; flex: none }
a.xc-btn { text-decoration: none; color: inherit }
.xc-btn:disabled { opacity: .42; cursor: not-allowed }
.xc-btn.primary { background: linear-gradient(180deg, #ff8f33, var(--xc-brand)); border-color: transparent; color: #fff; box-shadow: 0 6px 14px -8px rgba(255,122,26,.9) }
.xc-btn.ghost { border-color: transparent; background: transparent }
.xc-btn.icon { width: 30px; padding: 0; justify-content: center }
@media (hover: hover) { .xc-btn:not(:disabled):hover { background: #faf7f3; border-color: rgba(28,25,23,.18) } .xc-btn.primary:not(:disabled):hover { background: linear-gradient(180deg, #ff9a45, #ff6f0a) } }
.xc-btn:focus-visible, .xc-tab:focus-visible, .xc-tool:focus-visible, .xc-node:focus-visible, .xc-tl-item:focus-visible { outline: 2px solid var(--xc-brand); outline-offset: 2px }

/* toolbar */
.xc-toolbar { padding: 12px 14px; display: flex; gap: 12px; align-items: center }
.xc-toolbar-title { min-width: 0; flex: 1 }
.xc-toolbar-title b { display: block; font-size: 15px; font-weight: 700; letter-spacing: -.01em }
.xc-toolbar-title span { display: block; color: var(--xc-ink-2); font-size: 12px; margin-top: 2px }
.xc-actions { display: flex; gap: 6px; flex-wrap: nowrap }
.xc-menu { position: absolute; right: 0; top: 36px; z-index: 30; min-width: 220px; max-width: 320px; padding: 6px; border-radius: 12px }
.xc-menu button, .xc-menu a { display: flex; width: 100%; align-items: center; gap: 8px; padding: 7px 9px; border: 0; background: none; border-radius: 8px; text-align: left; cursor: pointer; color: inherit; text-decoration: none; font-size: 12.5px }
@media (hover: hover) { .xc-menu button:hover, .xc-menu a:hover { background: var(--xc-brand-soft) } }
.xc-menu hr { border: 0; border-top: 1px solid var(--xc-line); margin: 4px 0 }
.xc-pop { position: relative }
@container (max-width: 520px) { .xc-btn .xc-lbl { display: none } .xc-btn { padding: 0 8px } }

/* stepper */
.xc-stepper { padding: 10px 12px; overflow-x: auto; scrollbar-width: none }
.xc-stepper::-webkit-scrollbar { display: none }
.xc-steps { display: flex; align-items: center; min-width: max-content; gap: 0 }
.xc-step { display: flex; align-items: center; gap: 7px; padding: 5px 10px 5px 6px; border-radius: 999px; white-space: nowrap; font-size: 12.5px; color: var(--xc-ink-2); transition: background .3s, color .3s }
.xc-step i { width: 20px; height: 20px; border-radius: 50%; display: grid; place-items: center; font-style: normal; font-size: 11px; font-weight: 700; background: #efebe6; color: var(--xc-ink-3); flex: none; transition: background .3s }
.xc-step i svg { width: 12px; height: 12px }
.xc-step[data-s="done"] i { background: var(--xc-ok); color: #fff }
.xc-step[data-s="done"] { color: var(--xc-ink) }
.xc-step[data-s="running"], .xc-step[data-s="retrying"] { background: linear-gradient(180deg, #ff9442, var(--xc-brand)); color: #fff; box-shadow: 0 6px 16px -8px rgba(255,122,26,.9) }
.xc-step[data-s="running"] i, .xc-step[data-s="retrying"] i { background: rgba(255,255,255,.28); color: #fff }
.xc-step[data-s="waiting_human"] { background: var(--xc-warn-soft); color: #9a5b00 }
.xc-step[data-s="waiting_human"] i { background: var(--xc-warn); color: #fff }
.xc-step[data-s="failed"] { background: var(--xc-bad-soft); color: var(--xc-bad) }
.xc-step[data-s="failed"] i { background: var(--xc-bad); color: #fff }
.xc-step[data-s="cancelled"], .xc-step[data-s="denied"] { background: #f1eeea; color: var(--xc-ink-2) }
.xc-step[data-s="blocked"] { color: var(--xc-ink-3) }
.xc-step[data-s="skipped"] { color: var(--xc-ink-3) }
.xc-step[data-s="skipped"] i { background: transparent; border: 1.5px dashed var(--xc-idle) }
.xc-link { width: 22px; height: 2px; flex: none; margin: 0 2px; border-radius: 2px; background: repeating-linear-gradient(90deg, var(--xc-idle) 0 3px, transparent 3px 6px) }
.xc-link[data-s="done"] { background: var(--xc-ok) }
.xc-link[data-s="flow"] { background: repeating-linear-gradient(90deg, var(--xc-brand) 0 6px, rgba(255,122,26,.25) 6px 12px); background-size: 12px 2px; animation: xc-slide 0.9s linear infinite }
@container (min-width: 700px) { .xc-link { width: 34px } }

/* tabs */
.xc-tabs { display: flex; gap: 2px; border-bottom: 1px solid var(--xc-line); overflow-x: auto; scrollbar-width: none; margin: 0 2px }
.xc-tabs::-webkit-scrollbar { display: none }
.xc-tab { border: 0; background: none; padding: 8px 10px 9px; font-size: 13px; color: var(--xc-ink-2); cursor: pointer; white-space: nowrap; position: relative }
.xc-tab[aria-selected="true"] { color: var(--xc-ink); font-weight: 650 }
.xc-tab[aria-selected="true"]::after { content: ""; position: absolute; left: 10px; right: 10px; bottom: -1px; height: 2px; border-radius: 2px; background: var(--xc-brand) }

/* graph */
.xc-graph { position: relative; overflow: hidden }
.xc-graph-head { display: flex; align-items: center; gap: 8px; padding: 10px 12px 0 }
.xc-graph-body { height: 280px; position: relative }
/* 流程底图：蓝白网栅格。react-flow 默认 background 走 light-dark()，
   macOS/Windows 深色模式下会变成近黑色（#141414）；这里锁定亮色方案并覆盖。 */
.xc-graph .react-flow {
  color-scheme: light;
  background-color: #f4f7fe;
  background-image:
    radial-gradient(120% 90% at 100% 0%, rgba(116,161,255,.20), rgba(255,255,255,0) 55%),
    radial-gradient(90% 70% at 0% 100%, rgba(198,221,255,.38), rgba(255,255,255,0) 60%),
    linear-gradient(rgba(86,132,214,.15) 1px, transparent 1px),
    linear-gradient(90deg, rgba(86,132,214,.15) 1px, transparent 1px),
    linear-gradient(rgba(86,132,214,.07) 1px, transparent 1px),
    linear-gradient(90deg, rgba(86,132,214,.07) 1px, transparent 1px);
  background-size: auto, auto, 36px 36px, 36px 36px, 12px 12px, 12px 12px;
}
.xc-root[data-maximized] .xc-graph-body, .xc-graph[data-expanded="true"] .xc-graph-body { height: min(62vh, 560px) }
.xc-graph .react-flow__pane { cursor: grab }
.xc-graph .react-flow__attribution { display: none }
.xc-graph-tools { position: absolute; right: 10px; bottom: 10px; display: flex; gap: 4px; z-index: 5; padding: 4px; border-radius: 10px }
.xc-live { display: inline-flex; align-items: center; gap: 6px; font-size: 11.5px; color: var(--xc-ink-2); font-weight: 500 }
.xc-live i { width: 7px; height: 7px; border-radius: 50%; background: var(--xc-idle) }
.xc-live[data-on="true"] i { background: var(--xc-ok); box-shadow: 0 0 0 3px rgba(31,168,119,.18); animation: xc-pulse 1.8s ease-in-out infinite }
.xc-pill { display: inline-flex; align-items: center; gap: 5px; height: 22px; padding: 0 8px; border-radius: 999px; font-size: 11.5px; background: #f1eeea; color: var(--xc-ink-2); white-space: nowrap }
.xc-pill svg { width: 12px; height: 12px }
.xc-pill[data-s="running"], .xc-pill[data-s="retrying"] { background: var(--xc-brand-soft); color: #c2540a }
.xc-pill[data-s="waiting"], .xc-pill[data-s="awaiting_approval"], .xc-pill[data-s="waiting_human"] { background: var(--xc-warn-soft); color: #9a5b00 }
.xc-pill[data-s="done"], .xc-pill[data-s="succeeded"] { background: var(--xc-ok-soft); color: #137a55 }
.xc-pill[data-s="failed"] { background: var(--xc-bad-soft); color: var(--xc-bad) }

/* nodes */
.xc-node { width: 152px; min-height: 52px; padding: 8px 9px; border-radius: 13px; background: var(--xc-surface); border: 1px solid var(--xc-line-2); display: flex; gap: 8px; align-items: center; cursor: pointer; box-shadow: 0 1px 2px rgba(28,25,23,.05), 0 6px 16px -12px rgba(28,25,23,.35); transition: border-color .35s, box-shadow .35s, background .35s, opacity .35s; position: relative }
.xc-node b { display: block; font-size: 12px; font-weight: 650; line-height: 1.25; overflow: hidden; text-overflow: ellipsis; white-space: nowrap }
.xc-node small { display: block; font-size: 10.5px; color: var(--xc-ink-3); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; margin-top: 1px }
.xc-node[data-s="pending"] { border-style: dashed; background: rgba(255,255,255,.6); box-shadow: none }
.xc-node[data-s="pending"] .xc-tile { filter: grayscale(1) opacity(.55) }
.xc-node[data-s="running"], .xc-node[data-s="retrying"] { border-color: rgba(255,122,26,.75); animation: xc-breathe 2.4s ease-in-out infinite }
.xc-node[data-s="waiting"] { border-color: rgba(245,165,36,.8); background: linear-gradient(180deg, #fffaf0, #fff) }
.xc-node[data-s="done"] { border-color: rgba(31,168,119,.35) }
.xc-node[data-s="failed"] { border-color: rgba(229,72,77,.6); background: linear-gradient(180deg, #fff6f6, #fff) }
.xc-node[data-s="cancelled"] { opacity: .78 }
.xc-node[data-selected="true"] { box-shadow: 0 0 0 3px rgba(255,122,26,.22), 0 6px 16px -12px rgba(28,25,23,.35) }
.xc-node.agent { width: 168px; min-height: 64px; background: linear-gradient(160deg, #fff, #fff4ea); border-color: rgba(255,122,26,.35) }
.xc-node.stage-node { width: 168px; min-height: 60px; padding-right: 20px }
.xc-node.stage-node b { font-size: 12.5px }
.xc-node.stage-node[data-s="done"] { border-color: rgba(31,168,119,.5) }
.xc-node .xc-caret { position: absolute; right: 5px; bottom: 5px; width: 14px; height: 14px; color: var(--xc-ink-3); display: grid; place-items: center }
.xc-node .xc-caret svg { width: 12px; height: 12px }
.xc-node.material { width: 140px }
.xc-node .xc-badge { position: absolute; top: -8px; right: 8px; height: 17px; padding: 0 6px; border-radius: 999px; font-size: 10px; display: flex; align-items: center; background: #fff; border: 1px solid var(--xc-line-2); color: var(--xc-ink-2) }
.xc-node .xc-state { position: absolute; top: -7px; right: -7px; width: 18px; height: 18px; border-radius: 50%; display: grid; place-items: center; color: #fff; box-shadow: 0 0 0 2px #fff }
.xc-node .xc-state svg { width: 11px; height: 11px }
.xc-node[data-s="done"] .xc-state { background: var(--xc-ok) }
.xc-node[data-s="failed"] .xc-state { background: var(--xc-bad) }
.xc-node[data-s="running"] .xc-state, .xc-node[data-s="retrying"] .xc-state { background: var(--xc-brand) }
.xc-node[data-s="waiting"] .xc-state { background: var(--xc-warn) }
.xc-node .react-flow__handle { opacity: 0; width: 6px; height: 6px; min-width: 0; min-height: 0; border: 0 }
.xc-thumb { width: 30px; height: 30px; border-radius: 8px; object-fit: cover; flex: none; background: #f1eeea }
/* 展开阶段的分组框：浅色底包住全部子节点，只作视觉分组，点击穿透。 */
.xc-group { width: 100%; height: 100%; border-radius: 14px; background: rgba(28,25,23,.035); border: 1px dashed var(--xc-line-2); padding: 5px 10px; box-sizing: border-box; pointer-events: none }
.xc-group .react-flow__handle { opacity: 0; width: 6px; height: 6px; min-width: 0; min-height: 0; border: 0 }
.xc-group-title { font-size: 11px; font-weight: 650; color: var(--xc-ink-3); letter-spacing: .02em }
.react-flow__node-group { pointer-events: none }
.react-flow__node-group .xc-group .react-flow__handle { pointer-events: none }
.xc-edge-label { position: absolute; transform: translate(-50%, -50%); font-size: 10px; padding: 1px 6px; border-radius: 999px; background: var(--xc-bad-soft); color: var(--xc-bad); pointer-events: none }

/* 3D tool tiles */
.xc-tile { width: 32px; height: 32px; border-radius: 10px; flex: none; display: grid; place-items: center; color: #fff; position: relative;
  background: linear-gradient(155deg, var(--a), var(--b)); box-shadow: inset 0 1px 0 rgba(255,255,255,.55), inset 0 -2px 0 rgba(0,0,0,.12), 0 4px 10px -4px var(--b) }
.xc-tile::after { content: ""; position: absolute; inset: 1px 1px 50% 1px; border-radius: 9px 9px 14px 14px; background: linear-gradient(180deg, rgba(255,255,255,.42), rgba(255,255,255,0)) }
.xc-tile svg { width: 17px; height: 17px; position: relative; z-index: 1; filter: drop-shadow(0 1px 0 rgba(0,0,0,.18)) }
.xc-tile.lg { width: 40px; height: 40px; border-radius: 12px }
.xc-tile.lg svg { width: 21px; height: 21px }

/* two-column: timeline + tools */
.xc-split { display: grid; grid-template-columns: minmax(0, 1fr) minmax(0, 1.25fr); gap: 12px }
@container (max-width: 600px) { .xc-split { grid-template-columns: minmax(0, 1fr) } }
.xc-panel { padding: 12px }
.xc-panel > .xc-h { margin-bottom: 8px }
.xc-tl { list-style: none; margin: 0; padding: 0; display: flex; flex-direction: column; max-height: 340px; overflow-y: auto }
.xc-tl-item { display: grid; grid-template-columns: 18px minmax(0, 1fr) auto; gap: 8px; padding: 7px 4px; border-radius: 9px; position: relative; cursor: pointer; border: 0; background: none; text-align: left; width: 100%; content-visibility: auto; contain-intrinsic-size: auto 62px }
.xc-tl-item::before { content: ""; position: absolute; left: 12px; top: 26px; bottom: -6px; width: 1px; background: var(--xc-line-2) }
.xc-tl li:last-child .xc-tl-item::before { display: none }
.xc-tl-item[data-current="true"] { background: var(--xc-brand-soft) }
@media (hover: hover) { .xc-tl-item:hover { background: #faf7f3 } }
.xc-dot { width: 18px; height: 18px; border-radius: 50%; display: grid; place-items: center; background: #efebe6; color: var(--xc-ink-3); margin-top: 1px; position: relative; z-index: 1 }
.xc-dot svg { width: 11px; height: 11px }
.xc-dot[data-s="done"] { background: var(--xc-ok); color: #fff }
.xc-dot[data-s="running"] { background: var(--xc-brand); color: #fff }
.xc-dot[data-s="waiting"] { background: var(--xc-warn); color: #fff }
.xc-dot[data-s="failed"] { background: var(--xc-bad); color: #fff }
.xc-dot[data-s="interrupted"], .xc-dot[data-s="denied"] { background: #d6d0c9; color: #fff }
.xc-tl-item b { font-size: 12.5px; font-weight: 600; display: block }
.xc-tl-item span { font-size: 11.5px; color: var(--xc-ink-2); display: block; overflow: hidden; text-overflow: ellipsis; display: -webkit-box; -webkit-line-clamp: 2; -webkit-box-orient: vertical }
.xc-tl-item em { font-style: normal; font-size: 11px; color: var(--xc-ink-3); white-space: nowrap }
.xc-err { color: var(--xc-bad); font-size: 11.5px }

.xc-tools { display: grid; grid-template-columns: repeat(auto-fill, minmax(132px, 1fr)); gap: 10px; align-content: start;
  max-height: 520px; overflow-y: auto; scrollbar-width: thin; padding: 2px 4px 6px 2px; margin: -2px -4px -6px -2px }
.xc-split .xc-tools { max-height: 340px }
.xc-tool { border: 1px solid rgba(222,203,168,.55); border-radius: 16px; padding: 12px 12px 10px; display: flex; flex-direction: column; gap: 5px; cursor: pointer; text-align: left; position: relative;
  background: linear-gradient(174deg, #fffdf8 0%, #fcf6ea 62%, #f8efdd 100%);
  box-shadow: 0 1px 2px rgba(120,90,40,.06), 0 6px 16px -8px rgba(120,90,40,.14), inset 0 1px 0 rgba(255,255,255,.9);
  transition: transform .18s ease, border-color .2s, box-shadow .2s }
.xc-tool b { font-size: 13px; font-weight: 700; letter-spacing: -.01em }
.xc-tool code { font-size: 10.5px; color: var(--xc-ink-3); word-break: break-all; margin-top: -2px }
.xc-tool[data-s="running"], .xc-tool[data-s="awaiting_approval"] { border-color: rgba(255,122,26,.7); animation: xc-breathe 2.4s ease-in-out infinite }
.xc-tool[data-s="idle"] { background: linear-gradient(174deg, #fdfcf9, #f7f4ec); box-shadow: 0 1px 2px rgba(120,90,40,.05) }
.xc-tool[data-s="idle"] .xc-fig { filter: grayscale(1) opacity(.45) }
.xc-tool[data-selected="true"] { box-shadow: 0 0 0 3px rgba(255,122,26,.22), 0 6px 16px -8px rgba(120,90,40,.14) }
@media (hover: hover) { .xc-tool:hover { border-color: rgba(200,150,60,.5); transform: translateY(-1px); box-shadow: 0 2px 3px rgba(120,90,40,.08), 0 10px 22px -8px rgba(120,90,40,.2), inset 0 1px 0 rgba(255,255,255,.9) } }
.xc-tool .xc-count { position: absolute; top: 9px; right: 11px; font-size: 12px; font-weight: 700; color: var(--xc-ink-2); font-variant-numeric: tabular-nums }
.xc-tool-foot { align-items: center; gap: 4px; flex-wrap: wrap; margin-top: 2px }
.xc-tool-dur { margin-left: auto; font-size: 10.5px; font-variant-numeric: tabular-nums }
.xc-tool-dur::before { content: "累计 " }

/* miniature dimensional object */
.xc-fig { position: relative; width: 100%; height: 66px; margin: 2px 0 4px; display: flex; align-items: center; padding-left: 4px }
.xc-fig-back { position: absolute; left: 0; top: 5px; width: 56px; height: 56px; border-radius: 18px;
  box-shadow: inset 0 1px 0 rgba(255,255,255,.85), inset 0 -6px 12px rgba(120,90,40,.07) }
.xc-fig-glyph { position: relative; z-index: 1; font-size: 42px; line-height: 1; filter: drop-shadow(0 5px 5px rgba(90,60,20,.26)) }
.xc-fig-floor { position: absolute; left: 6px; bottom: 1px; width: 48px; height: 9px; border-radius: 50%;
  background: radial-gradient(50% 50% at 50% 50%, rgba(90,60,20,.2), rgba(90,60,20,0) 70%) }

/* drawer */
.xc-drawer-backdrop { position: absolute; inset: 0; background: rgba(28,25,23,.18); z-index: 40; animation: xc-fade .2s ease }
.xc-drawer { position: absolute; top: 0; right: 0; bottom: 0; width: min(440px, 100%); z-index: 41; background: var(--xc-surface); box-shadow: -18px 0 40px -24px rgba(28,25,23,.5); display: flex; flex-direction: column; animation: xc-drawer .26s cubic-bezier(.2,.8,.2,1) }
.xc-drawer header { display: flex; align-items: center; gap: 10px; padding: 14px; border-bottom: 1px solid var(--xc-line) }
.xc-drawer section { padding: 12px 14px; overflow-y: auto; display: flex; flex-direction: column; gap: 10px }
.xc-kv { display: grid; grid-template-columns: 78px minmax(0, 1fr); gap: 4px 10px; font-size: 12px }
.xc-kv dt { color: var(--xc-ink-3) }
.xc-kv dd { margin: 0; word-break: break-word }
.xc-call { border: 1px solid var(--xc-line); border-radius: 11px; padding: 10px; display: flex; flex-direction: column; gap: 6px }

/* inspector */
.xc-inspector { padding: 12px; display: flex; flex-direction: column; gap: 10px }
.xc-insp-grid { display: grid; grid-template-columns: minmax(120px, 200px) minmax(0, 1fr); gap: 12px }
@container (max-width: 560px) { .xc-insp-grid { grid-template-columns: minmax(0, 1fr) } }
.xc-preview { border-radius: 12px; overflow: hidden; background: repeating-conic-gradient(#f3efea 0 25%, #fbf9f6 0 50%) 0 0 / 14px 14px; display: grid; place-items: center; aspect-ratio: var(--r, 3 / 4); max-height: 260px; width: 100% }
.xc-preview img { width: 100%; height: 100%; object-fit: contain; display: block }
.xc-checks { list-style: none; margin: 0; padding: 0; display: flex; flex-direction: column; gap: 6px }
.xc-checks li { display: grid; grid-template-columns: 18px minmax(0, 1fr) auto; gap: 8px; align-items: start; font-size: 12.5px }
.xc-checks li small { display: block; color: var(--xc-ink-3); font-size: 11px }
.xc-checks li em { font-style: normal; font-size: 11px; white-space: nowrap }
.xc-prompt { display: grid; grid-template-columns: minmax(0, 1fr) minmax(0, 1fr); gap: 10px }
@container (max-width: 560px) { .xc-prompt { grid-template-columns: minmax(0, 1fr) } }
.xc-prompt > div { border-radius: 11px; border: 1px solid var(--xc-line); padding: 10px; background: #fcfbf9; max-height: 220px; overflow-y: auto }
.xc-prompt h5 { margin: 0 0 6px; font-size: 11.5px; color: var(--xc-ink-2); font-weight: 600; display: flex; gap: 6px; align-items: center }
.xc-prompt p { margin: 0; font-size: 12px; white-space: pre-wrap; word-break: break-word }
.xc-rules { display: flex; flex-wrap: wrap; gap: 6px }
.xc-rule { font-size: 11.5px; border-radius: 8px; padding: 4px 8px; background: var(--xc-brand-soft); color: #9a4a0b }
.xc-rule small { color: #b9773f; margin-left: 4px }
.xc-subtabs { display: flex; gap: 6px; flex-wrap: wrap }
.xc-chip { border: 1px solid var(--xc-line-2); background: var(--xc-surface); border-radius: 999px; padding: 3px 10px; font-size: 12px; cursor: pointer }
.xc-chip[aria-pressed="true"] { background: var(--xc-ink); color: #fff; border-color: var(--xc-ink) }

/* gallery */
.xc-gallery { display: grid; grid-template-columns: repeat(auto-fill, minmax(150px, 1fr)); gap: 14px; align-items: start }
.xc-gallery.strip { grid-auto-flow: column; grid-auto-columns: minmax(120px, 1fr); grid-template-columns: none; overflow-x: auto; padding-bottom: 4px }
.xc-piece { display: flex; flex-direction: column; gap: 7px; animation: xc-in .42s cubic-bezier(.2,.8,.2,1) both }
.xc-piece[data-wide="true"] { grid-column: span 2 }
.xc-gallery.strip .xc-piece[data-wide="true"] { grid-column: auto }
.xc-stage { border-radius: 12px; background: linear-gradient(180deg, #f4f1ed, #ebe6e0); padding: 12px; display: grid; place-items: center; min-height: 128px; position: relative; overflow: hidden; cursor: zoom-in; border: 0 }
.xc-stage::after { content: "效果预览"; position: absolute; left: 8px; bottom: 6px; font-size: 10px; color: var(--xc-ink-3) }
.xc-frame { width: 100%; max-height: 220px; aspect-ratio: var(--r); background: #fff center / cover no-repeat; box-shadow: 0 10px 22px -14px rgba(28,25,23,.55), 0 1px 2px rgba(28,25,23,.12) }
.xc-frame[data-k="portrait"], .xc-frame[data-k="document"] { width: auto; height: 170px; max-width: 100% }
.xc-frame[data-k="document"] { outline: 1px solid rgba(184,143,76,.5); outline-offset: -5px }
.xc-frame[data-k="ultrawide"] { height: auto; border-radius: 2px }
.xc-frame[data-k="flag"] { width: 78%; border-radius: 0 4px 4px 0; transform-origin: left center; transform: perspective(500px) rotateY(-8deg); position: relative }
.xc-frame[data-k="flag"]::before { content: ""; position: absolute; left: -6px; top: -6px; bottom: -40px; width: 4px; border-radius: 2px; background: linear-gradient(90deg, #8d8780, #c9c3bb) }
.xc-frame[data-k="badge"] { width: auto; height: 150px; border-radius: 10px; position: relative }
.xc-frame[data-k="badge"]::before { content: ""; position: absolute; top: 8px; left: 50%; width: 22px; height: 5px; margin-left: -11px; border-radius: 3px; background: #e9e4de; box-shadow: inset 0 1px 1px rgba(0,0,0,.15) }
.xc-frame[data-k="book"] { width: auto; height: 160px; border-radius: 2px 6px 6px 2px; box-shadow: 4px 4px 0 -1px #fff, 4px 4px 0 0 #ddd6ce, 8px 8px 0 -1px #fff, 8px 8px 0 0 #d4ccc3, 0 12px 22px -14px rgba(28,25,23,.6) }
.xc-frame[data-k="sign"] { width: 62%; border-radius: 50% 50% 18% 18% / 40% 40% 18% 18%; position: relative }
.xc-frame[data-k="wide"] { border-radius: 3px }
.xc-frame.empty { background: repeating-linear-gradient(135deg, #f6f3ef 0 8px, #efebe6 8px 16px); display: grid; place-items: center; color: var(--xc-ink-3); font-size: 11px }
.xc-piece-meta { display: flex; align-items: center; gap: 6px; min-width: 0 }
.xc-piece-meta b { font-size: 12.5px }
.xc-piece-meta small { color: var(--xc-ink-3); font-size: 11px }
.xc-piece-actions { display: flex; gap: 4px; flex-wrap: wrap }
.xc-piece-actions .xc-btn { height: 26px; font-size: 11.5px; padding: 0 7px }
.xc-versions { display: flex; gap: 6px; overflow-x: auto }
.xc-versions button { width: 46px; height: 46px; border-radius: 8px; border: 2px solid transparent; padding: 0; background: #eee center / cover; cursor: pointer; flex: none }
.xc-versions button[aria-pressed="true"] { border-color: var(--xc-brand) }
.xc-compare { display: grid; grid-template-columns: 1fr 1fr; gap: 8px }
.xc-compare figure { margin: 0; display: flex; flex-direction: column; gap: 4px; font-size: 11px; color: var(--xc-ink-2) }
.xc-compare img { width: 100%; border-radius: 8px; background: #f1eeea }

.xc-empty { padding: 26px 16px; text-align: center; color: var(--xc-ink-2); display: flex; flex-direction: column; gap: 8px; align-items: center }
.xc-empty b { color: var(--xc-ink); font-size: 14px }
.xc-table { width: 100%; border-collapse: collapse; font-size: 11.5px }
.xc-table th, .xc-table td { text-align: left; padding: 6px 8px; border-bottom: 1px solid var(--xc-line); vertical-align: top }
.xc-table th { color: var(--xc-ink-3); font-weight: 500; position: sticky; top: 0; background: var(--xc-surface) }
.xc-table-wrap { max-height: 420px; overflow: auto }
.xc-input { width: 100%; min-height: 64px; border: 1px solid var(--xc-line-2); border-radius: 10px; padding: 8px; font: inherit; resize: vertical }
@media (pointer: coarse) { .xc-input { font-size: 16px } }
.xc-notice { font-size: 12px; padding: 8px 10px; border-radius: 10px; background: var(--xc-warn-soft); color: #8a5300 }

@keyframes xc-breathe { 0%, 100% { box-shadow: 0 0 0 0 rgba(255,122,26,.0), 0 6px 16px -12px rgba(28,25,23,.35) } 50% { box-shadow: 0 0 0 5px rgba(255,122,26,.14), 0 8px 20px -10px rgba(255,122,26,.55) } }
@keyframes xc-pulse { 50% { box-shadow: 0 0 0 6px rgba(31,168,119,.0) } }
@keyframes xc-slide { to { background-position: 12px 0 } }
@keyframes xc-dash { to { stroke-dashoffset: -20 } }
@keyframes xc-in { from { opacity: 0; transform: translateY(6px) scale(.97) } to { opacity: 1; transform: none } }
@keyframes xc-fade { from { opacity: 0 } }
@keyframes xc-drawer { from { transform: translateX(24px); opacity: 0 } }
@keyframes xc-spin { to { transform: rotate(360deg) } }
.xc-spin { animation: xc-spin 1s linear infinite }
.xc-edge-flow { stroke-dasharray: 6 4; animation: xc-dash .8s linear infinite }
@media (prefers-reduced-motion: reduce) {
  .xc-root *, .xc-root *::before, .xc-root *::after { animation: none !important; transition: none !important }
}

/* ---- inspiration library ---- */
.insp { display: flex; flex-direction: column; gap: 12px; padding: 2px; height: 100%; overflow-y: auto; overflow-x: hidden; scrollbar-width: thin }
.insp-hero { position: relative; overflow: hidden; border-radius: 18px; padding: 20px 18px;
  background: linear-gradient(120deg, #fff3e2 0%, #ffe4c8 45%, #ffd9b8 100%);
  border: 1px solid rgba(255,138,31,.18); box-shadow: 0 8px 24px -12px rgba(255,122,26,.35), inset 0 1px 0 rgba(255,255,255,.8) }
.insp-hero small { font-size: 10px; letter-spacing: .14em; color: #b45a12; font-weight: 700 }
.insp-hero h3 { margin: 4px 0 4px; font-size: 20px; font-weight: 800; letter-spacing: -.02em; color: #3a2410 }
.insp-hero p { margin: 0; font-size: 12px; color: rgba(90,50,10,.75); max-width: 75% }
.insp-hero-art { position: absolute; right: 12px; top: 50%; transform: translateY(-50%); font-size: 54px; filter: drop-shadow(0 6px 8px rgba(150,80,10,.3)) }
.insp-sources { display: flex; gap: 10px }
.insp-source { flex: 1; display: flex; align-items: center; gap: 10px; padding: 10px 12px; border-radius: 14px; text-align: left; cursor: pointer;
  border: 1px solid rgba(222,203,168,.6); background: linear-gradient(174deg, #fffdf8, #faf4e9);
  box-shadow: 0 1px 2px rgba(120,90,40,.06); transition: transform .18s, border-color .2s }
@media (hover: hover) { .insp-source:hover { transform: translateY(-1px); border-color: rgba(200,150,60,.5) } }
.insp-source[data-on="true"] { border-color: var(--xc-brand); box-shadow: 0 0 0 3px rgba(255,122,26,.18) }
.insp-source-icon { width: 36px; height: 36px; border-radius: 10px; display: grid; place-items: center; font-size: 20px; flex: none;
  background: linear-gradient(160deg, #fff, #f6ecd9); box-shadow: inset 0 1px 0 #fff, 0 2px 5px rgba(120,90,40,.15) }
.insp-source-text { flex: 1; min-width: 0; display: flex; flex-direction: column }
.insp-source-text b { font-size: 13px; font-weight: 700 }
.insp-source-text small { font-size: 11px; color: var(--xc-ink-3) }
.insp-source-arrow { color: var(--xc-ink-3); font-size: 18px }
.insp-searchrow { display: flex; gap: 8px; align-items: center }
.insp-search { flex: 1; display: flex; align-items: center; gap: 7px; padding: 0 11px; height: 34px; border-radius: 999px;
  border: 1px solid rgba(222,203,168,.7); background: #fff; color: var(--xc-ink-3) }
.insp-search input { flex: 1; border: 0; outline: 0; font-size: 12.5px; background: none; color: var(--xc-ink); min-width: 0 }
.insp-cats { display: flex; gap: 6px; overflow-x: auto; scrollbar-width: thin; padding-bottom: 2px; flex-wrap: nowrap }
.insp-chip { flex: none; border: 1px solid var(--xc-line-2); background: #fff; border-radius: 999px; padding: 4px 10px; font-size: 11.5px; cursor: pointer; color: var(--xc-ink-2) }
.insp-chip[data-on="true"] { background: var(--xc-brand); border-color: var(--xc-brand); color: #fff; font-weight: 600 }
.insp-gridhead { display: flex; align-items: baseline; gap: 8px }
.insp-gridhead b { font-size: 14px } .insp-gridhead small { color: var(--xc-ink-3); font-size: 11px }
.insp-grid { display: grid; grid-template-columns: repeat(auto-fill, minmax(140px, 1fr)); gap: 12px }
.insp-card { border-radius: 14px; overflow: hidden; border: 1px solid rgba(222,203,168,.55); background: #fff;
  box-shadow: 0 1px 2px rgba(120,90,40,.06), 0 6px 16px -10px rgba(120,90,40,.18); transition: transform .18s, box-shadow .2s }
@media (hover: hover) { .insp-card:hover { transform: translateY(-2px); box-shadow: 0 3px 5px rgba(120,90,40,.08), 0 12px 24px -10px rgba(120,90,40,.25) } }
.insp-thumb { position: relative; display: block; width: 100%; aspect-ratio: 3 / 3.4; border: 0; padding: 0; cursor: zoom-in; background: #f2ede3; overflow: hidden }
.insp-thumb img { width: 100%; height: 100%; object-fit: cover; display: block; transition: transform .3s }
@media (hover: hover) { .insp-card:hover .insp-thumb img { transform: scale(1.03) } }
.insp-heart { position: absolute; top: 8px; right: 8px; width: 26px; height: 26px; border-radius: 50%; display: grid; place-items: center;
  background: rgba(255,255,255,.85); color: #b7ada0; backdrop-filter: blur(4px); cursor: pointer }
.insp-heart[data-on="true"] { color: #ff4d3d }
.insp-card-body { padding: 8px 10px 10px; display: flex; flex-direction: column; gap: 5px }
.insp-card-body b { font-size: 12.5px; font-weight: 650 }
.insp-tags { display: flex; gap: 4px; flex-wrap: wrap }
.insp-tags span { font-size: 10px; color: var(--xc-ink-2); background: rgba(255,138,31,.09); border-radius: 5px; padding: 1.5px 6px }
.insp-use { display: inline-flex; align-items: center; gap: 4px; border: 0; cursor: pointer; font-size: 11px; font-weight: 600; color: var(--xc-brand);
  background: rgba(255,138,31,.12); padding: 4px 9px; border-radius: 7px }
.insp-detail-backdrop { position: absolute; inset: 0; z-index: 45; background: rgba(43,30,15,.3); backdrop-filter: blur(2px); animation: xc-fade .2s ease }
.insp-detail { position: absolute; top: 0; right: 0; bottom: 0; z-index: 46; width: min(420px, 96%); display: flex; flex-direction: column;
  background: linear-gradient(180deg, #fffdf9, #fbf6ec); border-left: 1px solid rgba(222,203,168,.6); box-shadow: -16px 0 40px -20px rgba(120,90,40,.4);
  animation: insp-in .25s ease }
@keyframes insp-in { from { transform: translateX(30px); opacity: 0 } to { transform: none; opacity: 1 } }
.insp-detail-head { display: flex; align-items: center; gap: 10px; padding: 14px 14px 10px; border-bottom: 1px solid rgba(222,203,168,.5) }
.insp-detail-head small { display: block; font-size: 10px; letter-spacing: .12em; color: var(--xc-brand); font-weight: 700 }
.insp-detail-head b { font-size: 15px }
.insp-detail-body { flex: 1; overflow-y: auto; padding: 14px; display: flex; flex-direction: column; gap: 14px }
.insp-detail-imgwrap { border-radius: 14px; overflow: hidden; border: 1px solid rgba(222,203,168,.6); box-shadow: 0 8px 20px -10px rgba(120,90,40,.35) }
.insp-detail-imgwrap img { width: 100%; display: block }
.insp-detail-meta { display: flex; gap: 8px; flex-wrap: wrap; font-size: 11px; color: var(--xc-ink-3) }
.insp-detail-meta a { color: var(--xc-brand); text-decoration: none }
.insp-sec h4 { margin: 0 0 7px; font-size: 13px }
.insp-sec h4 small { font-weight: 400; color: var(--xc-ink-3); font-size: 10.5px; margin-left: 4px }
.insp-gene { display: grid; grid-template-columns: 1fr 1fr; gap: 8px }
.insp-gene > div { background: #fff; border: 1px solid rgba(222,203,168,.5); border-radius: 10px; padding: 8px 10px }
.insp-gene dt { font-size: 10.5px; color: var(--xc-ink-3); margin-bottom: 3px }
.insp-gene dd { margin: 0; font-size: 12px; font-weight: 600 }
.insp-palette { display: flex; gap: 6px; flex-wrap: wrap }
.insp-swatch { width: 44px; height: 44px; border-radius: 11px; border: 1px solid rgba(0,0,0,.08); cursor: copy; position: relative; padding: 0;
  box-shadow: inset 0 -10px 14px rgba(0,0,0,.12), 0 2px 5px rgba(120,90,40,.2) }
.insp-swatch span { position: absolute; left: 0; right: 0; bottom: -15px; font-size: 8.5px; color: var(--xc-ink-3); text-align: center }
.insp-palette { padding-bottom: 15px }
.insp-analysis { margin: 0; font-size: 12.5px; line-height: 1.7; color: var(--xc-ink-2); background: #fff; border: 1px solid rgba(222,203,168,.5); border-radius: 10px; padding: 10px 12px }
.insp-prompt { margin-top: 8px; font-size: 12px }
.insp-prompt summary { cursor: pointer; color: var(--xc-brand); font-size: 12px }
.insp-prompt pre { white-space: pre-wrap; font-size: 11px; line-height: 1.6; background: #fff; border: 1px solid rgba(222,203,168,.5); border-radius: 10px; padding: 10px; max-height: 220px; overflow-y: auto }
.insp-traits { display: grid; grid-template-columns: 1fr 1fr; gap: 7px }
.insp-trait { display: flex; align-items: center; gap: 7px; font-size: 12.5px; cursor: pointer; padding: 7px 10px; border-radius: 10px; border: 1px solid var(--xc-line-2); background: #fff }
.insp-trait[data-on="true"] { border-color: var(--xc-brand); background: var(--xc-brand-soft) }
.insp-trait input { position: absolute; opacity: 0; pointer-events: none }
.insp-check { width: 15px; height: 15px; border-radius: 5px; border: 1.5px solid #d8c9ac; display: grid; place-items: center; color: #fff; flex: none }
.insp-trait[data-on="true"] .insp-check { background: var(--xc-brand); border-color: var(--xc-brand) }
.insp-detail-actions { display: flex; gap: 8px }
.insp-detail-actions .xc-btn.primary { flex: 1 }
.insp-spin { animation: insp-rot 1s linear infinite }
@keyframes insp-rot { to { transform: rotate(360deg) } }
.insp .xc-btn[data-on="true"] { border-color: var(--xc-brand); color: var(--xc-brand); background: var(--xc-brand-soft) }

/* Gateway quota / queue state (TASK-2.4). No progress is drawn here. */
.xc-gw { display: inline-flex; flex-wrap: wrap; align-items: baseline; gap: 6px; color: var(--xc-bad); font-size: 11.5px }
.xc-gw[data-block] { display: flex; flex-direction: column; align-items: flex-start; gap: 2px }
.xc-gw-title { font-weight: 650 }
.xc-gw-detail { color: var(--xc-ink-2) }
.xc-gw-code { font-family: ui-monospace, "SF Mono", Menlo, monospace; font-size: 10.5px; color: var(--xc-ink-3); background: rgba(28,25,23,.05); border-radius: 5px; padding: 0 4px }
.xc-gw[data-tone="queue"] { color: #a15c00 }
.xc-gw[data-tone="busy"] { color: #a15c00 }
.xc-gw-banner { display: flex; flex-wrap: wrap; align-items: baseline; gap: 4px; font-size: 12px; padding: 8px 11px; border-radius: 10px;
  background: var(--xc-bad-soft); color: #8c2f33; border: 1px solid rgba(229,72,77,.22) }
.xc-gw-banner[data-tone="queue"], .xc-gw-banner[data-tone="busy"] { background: var(--xc-warn-soft); color: #8a5300; border-color: rgba(245,165,36,.3) }
.xc-gw-banner[data-tone="unknown"] { background: rgba(28,25,23,.05); color: var(--xc-ink-2); border-color: var(--xc-line-2) }
`