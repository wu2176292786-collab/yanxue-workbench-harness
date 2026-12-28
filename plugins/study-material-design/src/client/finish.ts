// 两栏共用一条网格行，列表不参与行高计算。窄屏下改用有上限的自然高度。
export const FINISH_CSS = `
html body :is([data-radar],.modal:has([data-project-brief])) {--title39:Ink42832,"Kaiti SC",KaiTi,serif;--book39:"Songti SC",STSong,serif}
html body .ws-host .ws-shell .ws-grid {
  align-items:stretch;
  & .ws-card { margin:0;align-self:stretch;min-height:0 }
  & .ws-section.ws-card { display:flex;flex-direction:column;min-height:310px }
  & .ws-proj-list { flex:1 1 0;height:0;min-height:0;overflow:auto;display:block;scroll-padding-block:6px }
  & .ws-proj { border-bottom:1px solid #e9e6da;margin:0;padding-block:11px }
  & .ws-proj:last-child {border:0}
  & .ws-panel-head h2:before {content:'';display:inline-block;height:.74em;width:3px;transform:skew(-7deg);background:#a44128;margin-right:10px}
  & .ws-panel .ws-count {color:#873820;background:#f5eadd;font:600 14px Georgia;padding:3px 7px}
  & :is(.ws-agent-row,.ws-todo) {color:#244636;border-radius:5px;background:none;min-height:46px}
  & :is(.ws-todo-list,.ws-agent-list)>li+li {border-top:1px solid #ebe6d9}
  & :is(.ws-agent-row,.ws-todo,.ws-proj,.ws-more-btn):hover {background:#f1f3e9}
  & :is(.ws-todo-title,.ws-agent-main b) {font:600 14px/1.6 var(--book39);color:#203c32}
  & .ws-todo-kind {background:#e8eee3;color:#2b5644;border-radius:3px;box-shadow:inset 0 0 0 1px #416c4521}
  & .ws-todo-kind:is(.tone-orange,.tone-amber,.tone-gold) {background:#f9efdb;color:#845523}
  & .ws-todo-kind.tone-red {background:#f7e6de;color:#9d391e}
  & .ws-todo-act {background:#fffdf6;color:#275440;border:1px solid #c7d1bd;border-radius:5px;padding:4px 7px}
  & .ws-todo:hover .ws-todo-act {background:#245440;color:white}
  & :is(.ws-agent-main small,.ws-agent-chev,.ws-more-btn,.ws-panel-more,.ws-agenda-empty,.ws-agenda-head span) {color:#617365}
  & .ws-agent-ic {background:#edf0e6;color:#34654d;border:1px solid #c8d2bf;outline:1px solid #fff;outline-offset:-3px;border-radius:50%}
  & .is-running .ws-agent-ic {background:#23503e;color:#fffaf0}
  & .ws-live:before {background:#9b9d87}
  & .ws-live.is-on:before {background:#2b704c}
  & .ws-agent-list {max-height:340px;overflow:auto}
}
html body :is(.ws-proj-list,.ws-agent-list,.rd-results,.rd-rules,.rd-feed) {scrollbar-width:thin;scrollbar-color:#bac6b2 transparent;overscroll-behavior-y:contain}
html body :is(.ws-proj-list,.rd-results):focus-visible {outline:2px solid #86603c;outline-offset:-2px}
@container(max-width:940px){
 html body .ws-host .ws-shell .ws-grid .ws-section.ws-card {min-height:0}
 html body .ws-host .ws-shell .ws-grid .ws-proj-list {height:auto;flex:auto;max-height:clamp(245px,48dvh,430px)}
}
html body [data-radar] .rd-page {
  --rd-shadow:0 4px 12px #62412106;--rd-faint:#657565;--rd-orange:#975a28;
  --rd-blue-deep:#23513f;--rd-blue-soft:#ebf0e6;--rd-blue-strong:#50755c;
  container:radar / inline-size;gap:14px;
  & .rd-hero {padding:24px clamp(20px,3vw,42px);min-height:0;box-shadow:none;border:1px solid #d7c6a5;border-radius:10px}
  & .rd-hero .rd-hero-text h1 {font:600 clamp(30px,3.6cqw,46px)/1.28 var(--book39);letter-spacing:.08em}
  & .rd-hero-text p {background:none;font:15px/1.65 var(--book39);margin:6px 0}
  & .rd-hero-updated {background:none;padding:0;margin:0;color:#4f614e}
  & .rd-hero-actions {margin-top:13px;gap:8px}
  & .rd-hero-actions button {box-shadow:none;height:38px;padding:0 13px;border-radius:6px;border:1px solid #bbaa87;color:#234638;background:#fffaf0;display:inline-flex;align-items:center;gap:6px;font:600 14px var(--book39)}
  & .rd-hero-actions .rd-hero-create {background:#204c3b;color:#fffdf4;box-shadow:inset 0 0 0 2px #214e3e,inset 0 0 0 3px #b0b08d;border-color:#244d39}
  & .rd-hero-actions .rd-hero-refresh {order:3;padding:0;justify-content:center}
  & .rd-hero-actions button:hover:enabled {box-shadow:0 2px 7px #56381625;border-color:#65442a}
  & .rd-main {align-items:stretch;grid-template-columns:minmax(0,1fr) clamp(300px,30cqw,390px)}
  & .rd-card {min-width:0;border-color:#ded8c5;border-radius:10px;background:#fffef8;box-shadow:none}
  & .rd-main>.rd-card {align-self:stretch;display:flex;flex-direction:column;min-height:435px;container:ledger / inline-size}
  & .rd-side {display:flex!important;gap:14px}
  & .rd-side .rd-card:nth-child(2) {flex:1}
  & .rd-card-head h2 {font:21px/1.45 var(--title39);padding-left:10px;border-left:3px solid #ac462c}
  & .rd-rule {background:#f5f4ea;border:1px solid #e5ddc9;border-radius:7px}
  & .rd-rule-ic {background:#e4ebde;color:#365e48;border-radius:50%}
  & .rd-rule-body small {white-space:normal;overflow-wrap:anywhere}
  & .rd-rules {max-height:320px;overflow:auto}
  & .rd-feed {max-height:240px;overflow:auto}
  & .rd-agent {margin-top:auto;border:1px solid #345443;box-shadow:inset 0 0 0 3px #28513d,inset 0 0 0 4px #cfba8c88;border-radius:9px;background:linear-gradient(100deg,#183f32 10%,#224838d9),var(--ink-scene37) center/cover}
  & .rd-agent b {font:600 17px var(--book39)}
  & .rd-agent small {color:#f4eddb}
  & .rd-tabs {flex:none;gap:clamp(12px,3cqw,28px);padding:3px 16px 0;overflow-y:hidden;scrollbar-width:thin}
  & .rd-tab {font:600 15px var(--book39);padding-block:14px}
  & .rd-tab[aria-selected=true] {border-color:#ab4529;color:#173e2f}
  & .rd-toolbar {padding:12px 14px 8px;gap:6px}
  & .rd-toolbar .rd-spacer {flex-basis:100%;height:0}
  & .rd-search {flex:2 1 0;min-width:0;background:#fffefb;height:34px;border-radius:6px}
  & .rd-search+.rd-search {flex:1 1 0;min-width:0!important}
  & .rd-search input {min-width:0}
  & .rd-search:focus-within {outline:1px solid #668671}
  & .rd-toolbar {border-bottom:1px solid #e2dfcf;padding-bottom:12px}
  & .rd-sortrow {padding:0}
  & .rd-sortrow select {height:34px}
  & :is(.rd-select,.rd-chip,.rd-btn) {background:#fbfaf3;color:#284d3c;border:1px solid #dad6c6;border-radius:5px}
  & .rd-chip[aria-pressed=true] {background:#e6eddf;color:#1d4836;border-color:#a2b396}
  & .rd-results {flex:1 1 0;height:0;min-height:170px;overflow:auto}
  & .rd-results>.rd-empty {min-height:100%;justify-content:center;padding:16px;background:linear-gradient(#fffef8 25%,#fffef8e8),var(--ink-scene37) center bottom/cover}
  & .rd-empty h3 {font:600 18px var(--book39)}
  & .rd-table-wrap {overflow:visible;padding:0}
  & :is(.rd-table,.rd-table tbody) {display:block;min-width:0}
  & .rd-table thead {position:absolute;width:1px;height:1px;overflow:hidden;clip-path:inset(50%)}
  & .rd-table tbody tr {display:grid;grid-template-columns:minmax(0,1fr) auto;gap:8px 14px;border-bottom:1px solid #e9e4d6;padding:15px 17px;align-items:center}
  & .rd-table tbody tr:hover {background:#f6f6eb}
  & .rd-table tbody tr td {padding:0;border:none;min-width:0;max-width:none!important;overflow-wrap:anywhere;background:none}
  & .rd-table td:nth-child(3) {grid-area:1/2;text-align:right}
  & .rd-table td:nth-child(4) {grid-area:2/2;text-align:right}
  & .rd-table td:nth-child(6) {justify-self:end}
  & .rd-title {font:600 16px/1.55 var(--book39);color:#173f30}
  & .rd-money {color:#88552b}
  & .rd-meta {display:flex;gap:8px;flex-flow:row wrap}
  & .rd-meta span {white-space:normal}
  & .rd-tag {background:#e8eee2;color:#36573e;border-radius:3px}
  & .rd-tag.orange {background:#faecda;color:#884a20}
  & .rd-pager {flex:none;flex-wrap:wrap;border-top:1px solid #e7e3d5;padding:10px 14px}
}
@container radar (max-width:860px){
 html body [data-radar] .rd-page .rd-main {grid-template-columns:minmax(0,1fr)}
 html body [data-radar] .rd-page .rd-main>.rd-card {min-height:0}
 html body [data-radar] .rd-page .rd-results {flex:auto;height:auto;max-height:54dvh}
}
@container ledger (max-width:510px){
 html body [data-radar] .rd-page {
   & .rd-table tbody tr {grid-template-columns:1fr;gap:7px;padding:12px}
   & .rd-table tbody td:nth-child(n){grid-area:auto;text-align:left;justify-self:stretch}
   & .rd-ops {justify-content:flex-end}
   & .rd-tab {font-size:14px}
   & .rd-tabs {padding-inline:10px;gap:14px}
   & .rd-search {flex-basis:100%}
   & .rd-search+.rd-search {flex:1;min-width:0!important}
 }
}
@media(max-width:620px){
 html body [data-radar] .rd-page .rd-hero {padding:15px 12px;background-position:center,72% center;isolation:isolate}
 html body [data-radar] .rd-page .rd-hero:before {content:'';position:absolute;inset:0;background:linear-gradient(90deg,#fcf4e3 0%,#fcf4e385 68%,transparent);width:auto;height:auto;border:0;border-radius:0;display:block;z-index:0}
 html body [data-radar] .rd-page .rd-hero-text p {max-width:74%;font-size:13px}
 html body [data-radar] .rd-page .rd-hero .rd-hero-actions {margin-top:5px;gap:5px}
 html body [data-radar] .rd-page .rd-hero .rd-hero-actions button {padding:0 6px;font-size:12px;gap:3px}
 html body [data-radar] .rd-page .rd-hero .rd-hero-actions .rd-hero-skill svg {display:none}
 html body [data-radar] .rd-page .rd-hero-actions button{font-size:13px;padding:0 8px}
 html body [data-radar] .rd-page .rd-hero-actions .rd-hero-refresh {width:32px}
}
html body .modal:has([data-project-brief]) {
  width:min(690px,96vw)!important;max-width:96vw;max-height:92dvh;background:#fffcf4;border:1px solid #c5b28b;
  box-shadow:0 15px 65px #18271940;border-radius:12px;color:#1e4535;display:flex;flex-direction:column;overflow:hidden;
  & .modal-h {background:linear-gradient(90deg,#fbf5e8 33%,#fbf5e83d),var(--ink-scene37) right center/cover;padding:20px 24px;border-bottom:1px solid #d8cfae;flex:none}
  & .modal-h h3 {font:27px var(--title39);color:#193e30}
  & .modal-h p {color:#435d4e;font-size:13px;max-width:80%}
  & .modal-x {color:#264a3c;background:#fffdf7;border:1px solid #ded8c5;border-radius:50%}
  & .modal-body {padding:0;overflow:auto;min-height:0}
  & .pj-form {padding:18px 24px;display:flex;flex-direction:column;gap:14px}
  & .pj-field {min-width:0;position:relative;margin:0}
  & .pj-field label {font:600 14px/1.5 var(--book39);color:#284939}
  & .pj-input {border-radius:6px;border:1px solid #d6d6c3;color:#173f30;background:#fffef9;box-shadow:none;padding:9px 12px;font-size:14px;min-height:40px;width:100%;box-sizing:border-box}
  & .pj-input:focus {border-color:#436e53;outline:3px solid #27513312}
  & .pj-input[aria-invalid=true] {border-color:#aa442c}
  & .pj-input::file-selector-button {font:inherit;background:#e8eedf;color:#25503d;border:none;padding:5px 8px;margin:-4px 8px -4px -6px;cursor:pointer}
  & .pj-color {position:absolute;left:5px;bottom:5px;border:0;padding:0;background:none;width:30px;height:30px;cursor:pointer}
  & #pj-brand {padding-left:40px}
  & .pj-plan-box {background:#f1f3e8;border:1px solid #d3d8c3;border-radius:7px}
  & .pj-import-status {font:13px/1.5 system-ui;color:#77603e;margin:-6px 0 0}
  & :is(.pj-more-toggle,.pj-subsection) {margin:0;display:flex;align-items:center;gap:8px;font:600 16px/1.55 var(--book39);color:#1e4535;text-decoration:none;padding:0 0 7px;border:0;border-bottom:1px solid #e2d9c3;background:none;text-align:left}
  & :is(.pj-more-toggle,.pj-subsection):before {content:'';width:3px;height:15px;transform:skew(-8deg);background:#a84429}
  & .pj-more-toggle {align-self:stretch;width:100%}
  & .pj-more-toggle:after {content:'展开 ＋';margin-left:auto;color:#365c48;font:13px system-ui}
  & .pj-more-toggle[aria-expanded=true]:after {content:'收起 −'}
  & :is(.pj-field-row,.pj-brand-fields) {display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:12px}
  & .pj-modal-foot {position:sticky;bottom:0;background:#faf7ed;border-top:1px solid #e0dac7;padding:14px 24px;margin:0;display:flex;flex-wrap:wrap;gap:8px;z-index:1}
  & .pj-foot-note {font-size:12px;color:#536553}
  & .pj-foot-actions {margin-left:auto}
  & .mini-btn {box-shadow:none;border-radius:6px;background:#fffdf8;color:#23503d;border:1px solid #cdd2bc;min-height:37px}
  & .pj-foot-actions button:last-child {background:#20523e;color:white;border:1px solid #204833}
}
@media(max-width:570px){
 html body .modal:has([data-project-brief]) {
   & :is(.pj-field-row,.pj-brand-fields) {grid-template-columns:minmax(0,1fr)}
   & :is(.modal-h,.pj-form,.pj-modal-foot) {padding:14px}
   & .pj-foot-note:empty {display:none}
   & .pj-input {font-size:16px}
   & .pj-plan-head {flex-wrap:wrap;gap:8px}
 }
}
html body .md-entry .md-home[data-intro=true] {width:min(100%,1400px);max-width:none;box-sizing:border-box;margin:0 auto;padding:10px clamp(12px,3cqw,36px) 24px}
html body .md-entry .inkPaths b {display:inline-flex;align-items:center;gap:6px}
html body .md-entry .inkTitle {background:linear-gradient(90deg,#fbf9f1 22%,#fbf9f1b0 49%,transparent 80%),var(--inkBridge) right center/cover}
html body .md-entry .inkTitle p {color:#375343;max-width:68%;text-wrap:pretty}
html body .md-entry .inkTitle h2 {margin:0;overflow-wrap:anywhere}
html body .md-entry .md-head .deskActions39 {margin-left:auto}
html body .md-entry .md-head .deskActions39 button:last-child {border:1px solid var(--md-line);border-radius:6px;padding:8px 13px;background:var(--md-paper)}
html body .md-entry .inkPaths button img {width:22%;height:76%;top:12%}
html body .md-entry .inkPaths button+button img {height:82%;top:9%}
html body .md-entry .inkDrafts {display:grid;grid-template-columns:repeat(auto-fit,minmax(min(100%,205px),1fr));gap:10px;margin-bottom:18px}
html body .md-entry .inkDrafts button {display:flex;align-items:center;gap:12px;background:var(--md-paper);border:1px solid var(--md-line);border-radius:8px;cursor:pointer;text-align:left;color:inherit;padding:12px}
html body .md-entry .inkDrafts button:hover {border-color:var(--md-accent);background:var(--md-soft)}
.inkDrafts .inkThumb {width:48px;height:52px;overflow:hidden;display:grid;place-items:center;font-size:10px}
.inkDrafts .md-art {display:block;max-width:100%;max-height:100%;height:100%}
.md-entry .inkFacts,.md-entry .inkFacts span {display:flex;gap:6px;align-items:center}
.md-entry .inkFacts {flex-wrap:wrap;gap:8px 14px}
.md-entry .md-head>button .modeLabel {display:none}
.md-entry .inkOptions {position:relative;order:-1}
.md-entry .inkOptions summary {cursor:pointer;list-style:none;padding:8px;color:var(--md-accent);font-size:18px}
.md-entry .inkOptions>div {position:absolute;top:100%;left:0;min-width:145px;background:var(--md-paper);border:1px solid var(--md-line);border-radius:6px;padding:6px;box-shadow:0 9px 20px #15272322;z-index:10}
.md-entry .md-head .inkOptions button {display:flex;gap:6px;align-items:center;cursor:pointer;border:none;background:none;color:inherit;font:inherit;padding:9px;width:100%}
.md-entry .md-head .inkOptions button:hover {background:var(--md-soft)}
.md-entry .deskActions39 button:disabled {opacity:.6}
.md-entry .md-head:has(.inkOptions) {position:relative;z-index:3}
html body .md-entry .md-head:has(.inkOptions) strong {white-space:nowrap}
html body .md-entry .md-head:has(.inkOptions) select {margin-right:auto;background:var(--md-soft);flex:1 1 135px}
@container (max-width:620px) {
 html body .md-entry .md-head:has(.inkOptions) select {flex:1 1 118px}
 html body .md-entry .md-head .deskActions39 {width:100%;justify-content:space-between}
 html body .md-entry .md-head .deskActions39 button:last-child {padding:6px 9px}
}
.inkDrafts small {display:block;margin-top:4px;color:var(--md-muted)}
@container(max-width:600px){
  html body .md-entry .inkTitle {background-position:center,68% center;background-image:linear-gradient(90deg,#fbf9f1 8%,#fbf9f1a0 80%),var(--inkBridge)}
  html body .md-entry .inkTitle p {max-width:100%;font-size:13px}
}
`
