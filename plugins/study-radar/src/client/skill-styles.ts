export const SKILL_CSS = String.raw`
/* 以雷达所在栏宽为准，含侧栏展开和工作台内嵌视图。 */
[data-radar] {container:radar / inline-size}
[data-radar] .rd-hero-skill {
  display:inline-flex; align-items:center; gap:7px; height:38px; padding:0 16px;
  border:1px solid #ffffffc9; border-radius:13px; background:#f4f9ff; font-weight:650; color:#194686;
  box-shadow:inset 0 1px #fff,0 3px 10px #142e611c; white-space:nowrap;
}
[data-radar] .rd-hero-skill:hover {background:white;box-shadow:0 3px 12px #142e6136}
.rs-panel {--ink:#192b48;--sub:#61748b;--blue:#245bb6;--bd:#dfe6ef;--lite:#ecf3ff;--mint:#0b795f; min-width:0; color:var(--ink);font-size:14px;font-variant-numeric:tabular-nums;}
.rs-panel :is(button,select,input) {font:inherit; color:inherit; background:none; border:0; padding:0; margin:0; border-radius:0;box-shadow:none;min-width:0;}
.rs-panel :is(button,select){cursor:pointer}
.rs-panel :is(button:disabled,select:disabled){opacity:.55;cursor:default}
.rs-panel :is(svg){flex:none;vertical-align:middle}
.rs-panel a {color:var(--blue);text-decoration:none}
.rs-panel a:hover {text-decoration:underline}
.rs-panel :is(.rs-heading,.rs-actions,.rs-tabs,.rs-filters,.rs-meta,.rs-pager,.rs-number,.rs-status,.rs-status>span,.rs-caption p,.rs-person,footer,.rs-source) {display:flex;align-items:center}
.rs-heading {gap:14px;flex-wrap:wrap;margin:1px 0 19px}
.rs-caption h1 {font-size:24px;font-weight:700;letter-spacing:-.4px;line-height:1.3;color:var(--ink);margin:0}
.rs-caption p {font-size:12px;gap:6px;margin:3px 0 0;color:var(--sub)}
.rs-actions {gap:9px; margin-left:auto;}
.rs-panel :is(.rs-actions button,.rs-back,.rs-filters button,select,.rs-pager button,.rs-empty button) {
  display:inline-flex;align-items:center;justify-content:center;gap:6px;padding:0 13px;
  background:#fff;border:1px solid #d7e0ec;border-radius:10px;height:36px;
  color:#344967;font-size:13px;line-height:1.25;white-space:nowrap;font-weight:520;
}
.rs-panel .rs-back {width:38px;height:38px;padding:0}
.rs-panel .rs-actions .rs-primary {background:#245bb6;color:white;border-color:#245bb6;box-shadow:0 2px 5px #235bb622}
.rs-panel :is(.rs-actions button,.rs-filters button,.rs-back,.rs-pager button,select):hover:not(:disabled) {border-color:#7ea6dd;filter:brightness(.975)}
.rs-panel select {appearance:auto;-webkit-appearance:menulist;padding:0 8px}
.rs-stats {display:grid;grid-template-columns:1fr 1fr 1fr 1.3fr;align-items:stretch;background:#fff;border:1px solid var(--bd);border-radius:18px;overflow:hidden;box-shadow:0 4px 15px #324d7609}
.rs-panel .rs-stats>button, .rs-map {padding:17px 22px;text-align:left;min-width:0;position:relative}
.rs-stats>*+*::before {content:"";position:absolute;left:0;top:18%;height:64%;width:1px;background:#e6edf5}
.rs-panel .rs-stats>button:hover,.rs-panel .rs-stats>button[aria-pressed=true]{background:#f4f8ff}
.rs-stats>button>span,.rs-map>div {display:flex;align-items:center;gap:7px;font-weight:550;color:#405573;font-size:13px}
.rs-panel .rs-total svg {color:#3562b8}
.rs-panel .rs-contact svg,.rs-panel .rs-contact strong {color:var(--mint)}
.rs-panel .rs-future svg,.rs-panel .rs-future strong {color:#b55a16}
.rs-panel .rs-stats strong {display:block;font-size:31px;line-height:1.25;font-weight:680;letter-spacing:-.6px;margin:6px 0 1px}
.rs-panel .rs-stats small {font-size:12px;color:var(--sub);font-weight:400;letter-spacing:0}
.rs-stats strong small{margin-left:7px}
.rs-ring {position:absolute;top:50%;right:16px;transform:translateY(-50%)}
@container radar (max-width:990px) { .rs-ring {width:37px;right:9px} }
@container radar (max-width:400px) { .rs-ring {display:none} }
.rs-map>div {justify-content:space-between;margin-bottom:5px}
.rs-panel .rs-map button {display:flex;align-items:center;gap:10px;width:100%;height:22px;font-size:12px;text-align:left}
.rs-map button>span {width:40px;flex:none;white-space:nowrap}
.rs-map button:hover span,.rs-map button[aria-pressed=true] span {color:var(--blue);font-weight:700}
.rs-map b {min-width:16px;text-align:right}
.rs-map button>i {display:block;background:#edf2f9;flex:1;height:7px;border-radius:4px;overflow:hidden}
.rs-map i i {background:#4a81d6;border-radius:4px;display:block;height:100%}
.rs-map button:nth-of-type(2) i i{background:#749ee3}
.rs-map button:nth-of-type(3) i i{background:#95b6ed}
.rs-status {margin:14px 2px 12px;justify-content:space-between;flex-wrap:wrap;gap:6px 12px;color:#5d7088;font-size:12px}
.rs-status>span {gap:5px}
.rs-status>span:first-child svg {color:#298371}
.rs-limits {margin:-7px 2px 11px;color:#866037;font-size:12px}
.rs-box,.rs-empty {background:white;border:1px solid var(--bd);border-radius:17px;box-shadow:0 4px 16px #34568108;overflow:hidden}
.rs-tabs {padding:0 20px;gap:23px;border-bottom:1px solid #e9edf4;overflow-x:auto;scrollbar-width:thin}
.rs-panel .rs-tabs button {position:relative;display:flex;align-items:center;gap:6px;white-space:nowrap;height:51px;color:#5e6e85;font-size:14px}
.rs-tabs button small{font-size:12px;line-height:20px;color:#607187;background:#f1f4f8;padding:0 7px;border-radius:6px}
.rs-panel .rs-tabs button[aria-pressed=true] {color:#2259b0;font-weight:650}
.rs-tabs button[aria-pressed=true] small {color:var(--blue);background:#eaf2ff}
.rs-tabs button[aria-pressed=true]::after {content:"";position:absolute;bottom:0;height:3px;background:#366ecc;left:0;right:0;border-radius:4px}
.rs-filters {margin:14px 18px;gap:8px;flex-wrap:wrap}
.rs-filters label {display:flex;align-items:center;gap:8px;flex:1 1 185px;border-radius:10px;background:#f7f9fc;border:1px solid #e2e9f2;padding:0 12px;height:35px;color:#627897}
.rs-filters label:focus-within {border-color:#6f99d6}
.rs-panel .rs-filters input {background:transparent;outline:none;width:100%;font-size:13px;color:var(--ink)}
.rs-filters input::placeholder {color:#7788a0}
.rs-panel .rs-filters :is(button,select) {height:35px;font-size:13px}
.rs-panel .rs-filters button[aria-pressed=true] {border-color:#8fb2e7;background:var(--lite);color:#2057a6}
.rs-panel table {width:100%;margin:0;border-collapse:collapse;table-layout:fixed;color:var(--ink);line-height:1.45;font-size:13px}
.rs-panel th,.rs-panel td {background:transparent;border:0;text-align:left;padding:14px 10px;vertical-align:middle;overflow-wrap:anywhere}
.rs-panel th {font-size:12px;letter-spacing:.2px;font-weight:560;background:#f5f8fc;color:#60718a;padding-block:10px;white-space:nowrap}
.rs-panel th:first-child,.rs-panel td:first-child {padding-left:20px}
.rs-panel th:last-child,.rs-panel td:last-child {padding-right:16px}
.rs-panel th:nth-child(2) {width:19%}
.rs-panel th:nth-child(3) {width:15%}
.rs-panel th:nth-child(4) {width:19%}
.rs-panel th:nth-child(5) {width:82px;text-align:center}
.rs-row {border-bottom:1px solid #e9eef4}
.rs-row.expanded,.rs-row:hover {background:#f8fbff}
.rs-panel .rs-meta {gap:7px;flex-wrap:wrap;font-size:11.5px;color:#687c97;margin-bottom:6px}
.rs-meta [data-tone] {border-radius:5px;line-height:20px;padding:0 6px;font-weight:550;background:#f0f3f7;color:#5d6d86}
.rs-meta [data-tone=teal] {background:#e8f6f4;color:#14796d}
.rs-meta [data-tone=blue] {background:#eaf2ff;color:#2359b0}
.rs-meta [data-tone=amber] {background:#fff1df;color:#955412}
.rs-meta [data-tone=green] {background:#e0f6e7;color:#14743c}
.rs-meta [data-tone=neutral] {background:none;color:#738195;padding:0}
.rs-panel .rs-expand {font-weight:600;text-align:left;font-size:14px;line-height:1.48;color:#192e4e;display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;overflow:hidden;overflow-wrap:anywhere;}
.rs-panel .expanded .rs-expand {display:block}
.rs-panel .rs-expand:hover,.rs-panel .rs-other:hover {color:var(--blue)}
.rs-buyer>span,.rs-amount small,.rs-panel .rs-other,.rs-end button {display:flex;align-items:center;gap:4px;font-size:12px;color:#63768f}
.rs-buyer div {margin-top:5px;display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;overflow:hidden}
.rs-amount strong {color:#223b60;font-weight:620;white-space:nowrap}
.rs-amount span,.rs-telephone>span:not(.rs-number) {color:#71839b;font-size:12px}
.rs-amount small {margin-top:5px;white-space:nowrap;gap:3px}
.rs-number {position:relative;gap:4px;width:fit-content;max-width:100%}
.rs-panel .rs-number a {color:#164e87;letter-spacing:.2px;font-weight:600;overflow-wrap:anywhere;font-size:13px}
.rs-panel .rs-copy {display:grid;place-items:center;flex:none;height:22px;width:21px;color:#667f9e;border-radius:6px}
.rs-panel .rs-copy:hover {color:var(--blue);background:#e2eeff}
.rs-copied {position:absolute;z-index:2;bottom:100%;right:0;white-space:nowrap;padding:4px 8px;border-radius:6px;background:#16345c;color:white;font-size:11px}
.rs-panel .rs-other {margin-top:4px;white-space:nowrap}
.rs-panel [aria-expanded=true] svg {transform:rotate(180deg)}
.rs-panel .rs-end {white-space:nowrap}
.rs-panel .rs-end button,.rs-end .rs-source {justify-content:center;padding:3px 0;width:100%;gap:2px}
.rs-panel .rs-end button {font-size:12px;color:var(--sub)}
.rs-panel .rs-extra td {padding:0 18px 15px}
.rs-info {display:grid;grid-template-columns:minmax(200px, .88fr) 1.5fr;gap:16px;padding:16px;background:#eff5fc;border-radius:12px;font-size:12px}
.rs-info>div {display:flex;flex-direction:column;gap:6px;word-break:break-word}
.rs-info span {color:#52667f}
.rs-person{gap:8px;min-height:25px}
.rs-person>b {font-weight:560;min-width:52px}
.rs-person .rs-number {margin-left:auto;flex:none}
.rs-pager {padding:14px 20px;gap:12px;color:#5d738d;font-size:13px}
.rs-pager>span {margin-right:auto}
.rs-panel .rs-pager button {width:30px;height:30px;padding:0}
.rs-panel footer {gap:12px;justify-content:space-between;flex-wrap:wrap;margin:14px 0;color:#62748d;font-size:12px}
.rs-error {background:#fff5e9;color:#8f5319;padding:14px;border-radius:12px;margin:10px 0}
.rs-panel .rs-error button {color:#224c8f;margin-left:10px}
.rs-empty {display:flex;align-items:center;flex-direction:column;gap:10px;padding:65px 12px;color:var(--sub)}
.rs-box .rs-empty {border:0;box-shadow:none}
@keyframes rs-turn {to{transform:rotate(360deg)}}
.rs-spin {animation:rs-turn 1.5s linear infinite}
@container radar (max-width:980px) {
  .rs-panel .rs-stats>button,.rs-map{padding:14px}
  .rs-panel th:nth-child(3){width:121px}
  .rs-panel th:nth-child(4){width:157px}
  .rs-panel th:nth-child(5){width:69px}
  .rs-panel :is(td,th){padding-inline:6px}
  .rs-panel td:first-child,.rs-panel th:first-child {padding-left:13px}
  .rs-status {font-size:11px}
  .rs-panel .rs-meta {gap:4px}
}
@container radar (max-width:825px) {
  .rd-page {padding:14px 12px 28px}
  .rd-hero {flex-direction:column;align-items:flex-start;gap:14px;padding:22px}
  .rd-hero-actions {position:relative;inset:auto;gap:7px;max-width:100%}
  .rd-hero-art {right:-20px;opacity:.4}
  .rd-hero-text h1 {font-size:24px}
  .rs-stats{grid-template-columns:1fr 1fr}
  .rs-stats>*:nth-child(odd)::before{display:none}
  .rs-stats>*:nth-child(n+3){border-top:1px solid #e5ecf3}
  .rs-map button {height:19px!important}
  .rs-panel .rs-stats strong {font-size:26px}
  .rs-panel :is(table,tbody){display:block;width:100%}
  .rs-panel thead {display:none}
  .rs-row tr:first-child {display:grid;grid-template-columns:1fr 1fr;gap:10px;padding:15px 17px}
  .rs-panel .rs-row tr:first-child>td {display:block;padding:0}
  .rs-panel .rs-title,.rs-panel .rs-end {grid-column:1/-1}
  .rs-panel .rs-row tr:first-child>td.rs-buyer{grid-column:1/-1;display:flex;gap:7px;align-items:baseline}
  .rs-buyer>span {flex:none}.rs-buyer div {margin-top:0}
  .rs-panel .rs-row tr:first-child>td.rs-end{display:flex;gap:18px;border-top:1px dashed #e8edf3;padding-top:8px}
  .rs-panel .rs-end>* {width:auto!important}
  .rs-panel .rs-row .rs-extra, .rs-panel .rs-extra td{display:block}
  .rs-info {grid-template-columns:1fr;padding:12px}
  .rs-person{flex-wrap:wrap}
  .rs-person .rs-number{margin:0}
  .rs-filters{flex-wrap:wrap}
  .rs-tabs {gap:16px;padding:0 14px}
  .rs-panel .rs-tabs button{flex:none}
}
@container radar (max-width:580px) {
  .rd-hero{padding:18px 14px}
  .rd-hero-actions {flex-wrap:wrap}
  .rd-hero .rd-hero-create.rd-hero-create,.rd-hero .rd-hero-skill{padding:0 10px;gap:4px;white-space:nowrap;font-size:13px}
  .rs-caption h1{font-size:21px}
  .rs-heading {gap:10px;margin-bottom:13px}
  .rs-actions {margin:0;width:100%;gap:6px;flex-wrap:wrap}
  .rs-actions:has(button:only-child){width:auto;margin-left:auto}
  .rs-tabs{gap:12px;padding:0 12px}
  .rs-panel .rs-tabs button{font-size:12px;gap:4px;height:44px}
  .rs-tabs button small {font-size:11px;padding:0 4px}
  .rs-panel .rs-actions :is(button,select){font-size:12px;padding:0 9px;height:34px}
  .rs-panel .rs-stats>button,.rs-map {padding:11px 12px}
  .rs-panel .rs-stats small{font-size:11px}
  .rs-panel .rs-stats>button>span,.rs-map>div {font-size:12px}
  .rs-panel .rs-map button {gap:3px}
  .rs-filters {margin:10px;gap:6px}
  .rs-filters label {flex-basis:100%}
  .rs-panel .rs-filters :is(button,select){font-size:12px;flex:1 1 auto;padding:0 5px}
  .rs-panel .rs-filters select{min-width:max-content}
  .rs-panel .rs-filters button[aria-pressed=true] svg:last-child{display:none}
  .rs-status{gap:5px;margin:12px 2px}
  .rs-status>span{align-items:baseline;flex-wrap:nowrap} .rs-status>span svg{align-self:flex-start}
  .rs-info>div{min-width:0}
  .rs-person .rs-number{max-width:100%}
}
@container radar (max-width:382px) {
  .rs-panel .rs-filters{display:grid;grid-template-columns:1fr 1fr}
  .rs-panel .rs-filters label{grid-column:1/-1}
  .rs-panel .rs-filters select{width:100%}
  .rs-panel .rs-tabs{flex-wrap:wrap;row-gap:0;column-gap:10px}
  .rs-panel .rs-tabs button{height:37px}
}
@media(prefers-reduced-motion:reduce){.rs-spin{animation:none}}

.rs-warn {color:#9b5a19;padding-left:5px}
.rs-coverage {margin:0 0 15px;border:1px solid #dce5f0;background:#f9fbfe;border-radius:13px;overflow:hidden;color:#526b8d}
.rs-panel .rs-cover-trigger {width:100%;display:flex;align-items:center;gap:9px 20px;flex-wrap:wrap;padding:11px 16px;font-size:12px;text-align:left}
.rs-cover-trigger>span {display:flex;align-items:center;gap:7px}
.rs-cover-trigger>span:first-child {color:#314f78;font-weight:600}
.rs-cover-trigger b {border-radius:6px;background:#e8f0fc;color:#2e5f9e;padding:3px 7px;font-weight:500}
.rs-cover-trigger:hover,.rs-cover-trigger[aria-expanded=true] {background:#f2f7ff}
.rs-cover-more {margin-left:auto;color:var(--blue);font-weight:550}
.rs-cover-trigger[aria-expanded=true] .rs-cover-more svg {transform:rotate(180deg)}
.rs-cover-body {padding:16px 18px;background:white;border-top:1px solid #e4ebf5;font-size:12px}
.rs-cover-body p {margin:0 0 8px;color:#57708d;line-height:1.65}
.rs-areas {display:grid;grid-template-columns:repeat(auto-fit,minmax(103px,1fr));gap:6px;margin:10px 0 16px}
.rs-panel .rs-areas button {position:relative;display:flex;align-items:center;justify-content:space-between;gap:4px;padding:10px 10px 12px;background:#f3f7fe;border:1px solid transparent;border-radius:8px;overflow:hidden;font-size:13px;color:#31486a}
.rs-areas button i {position:absolute;bottom:0;left:0;height:3px;background:#6a98df;border-radius:2px}
.rs-panel .rs-areas button:hover,.rs-panel .rs-areas button[aria-pressed=true] {border-color:#729bd9;background:#e5efff;color:#164a91}
.rs-areas button[data-partial=true] span::after {content:'';display:inline-block;width:5px;height:5px;margin-left:4px;vertical-align:middle;border-radius:50%;background:#d78c46}
.rs-scope,.rs-sources-bar {display:flex;align-items:center;gap:6px 20px;flex-wrap:wrap;margin:9px 0;color:#294366}
.rs-sources-bar {justify-content:space-between;padding-top:7px}
.rs-panel .rs-sources-bar button {color:var(--blue);font-weight:560}
.rs-source-list {max-height:210px;overflow:auto;border:1px solid #e4ebf4;border-radius:10px;overscroll-behavior:contain}
.rs-source-list>div {display:grid;grid-template-columns:1.2fr .8fr 1fr;gap:10px;padding:8px 12px}
.rs-source-list>div:nth-child(odd) {background:#f6f9fc}
.rs-source-list [data-gap=true] span:last-child {color:#99591d}
.rs-panel .rs-tabs {flex-wrap:wrap;gap:0 21px}
.rs-panel .rs-tabs button {flex:none}
.rs-bid-groups {display:flex;gap:5px;flex-wrap:wrap;margin:14px 18px 0}
.rs-panel .rs-bid-groups button {display:inline-flex;align-items:center;gap:6px;padding:7px 10px;font-size:13px;border-radius:8px;color:#426080}
.rs-bid-groups button small {font-size:12px;opacity:.86}
.rs-panel .rs-bid-groups button:hover {background:#eff5fc}
.rs-panel .rs-bid-groups button[aria-pressed=true] {background:#e3efff;color:#1e57ae;font-weight:600}
.rs-panel .rs-article td.rs-title .rs-source {display:inline;color:#192e4e;font-size:14px;font-weight:600;line-height:1.53}
.rs-panel .rs-article td.rs-title .rs-source:hover {color:#2259b0}
.rs-article td.rs-title svg {display:none}
.rs-panel .rs-article td.rs-lead {line-height:1.65;color:#536985}
.rs-panel .rs-news th:nth-child(3) {width:34%}
.rs-panel .rs-news th:nth-child(4) {width:82px;text-align:center}
.rs-panel .rs-map button>span {width:50px}
@container radar (max-width:1070px) {
  .rs-panel .rs-tabs {gap:0 12px;padding-inline:13px}
  .rs-panel .rs-tabs button {font-size:13px;gap:4px}
  .rs-tabs button small {padding-inline:5px}
}
@container radar (max-width:825px) {
  .rs-cover-trigger>span:nth-child(2) {order:3;width:100%}
  .rs-panel .rs-cover-body {padding:12px}
  .rs-panel .rs-article td.rs-lead {grid-column:1/-1;font-size:13px}
  .rs-panel .rs-tabs {gap:3px 2px;display:grid!important;grid-template-columns:repeat(4,minmax(0,1fr));padding:5px 7px}
  .rs-panel .rs-tabs button {height:38px;justify-content:center;border-radius:8px}
  .rs-panel .rs-tabs button[aria-pressed=true]{background:#eaf2ff}
  .rs-tabs button[aria-pressed=true]::after {display:none}
  .rs-panel .rs-bid-groups {margin:10px 10px 0}
}
@container radar (max-width:475px) {
  .rs-panel .rs-tabs {grid-template-columns:repeat(3,minmax(0,1fr))}
  .rs-panel .rs-tabs button:first-child {grid-column:1/-1;justify-content:flex-start;padding-left:10px}
  .rs-panel .rs-tabs button:not(:first-child) {border:1px solid #e9edf4}
  .rs-panel .rs-tabs button {font-size:12px}
  .rs-areas {grid-template-columns:repeat(3,minmax(0,1fr))}
  .rs-panel .rs-areas button {padding:9px 6px}
  .rs-panel .rs-cover-trigger {padding:11px;column-gap:6px;font-size:11px}
  .rs-cover-trigger>span{gap:4px}
  .rs-source-list>div {gap:5px;padding:8px}
  .rs-panel .rs-heading {flex-wrap:wrap}
  .rs-panel .rs-heading .rs-actions {margin-left:0}
  .rs-panel .rs-heading .rs-caption p {font-size:11px}
}

.sk-brief {font-variant-numeric:tabular-nums}
.sk-band {display:grid;grid-template-columns:1.35fr repeat(4,minmax(0,1fr));background:white;overflow:hidden;border:1px solid var(--bd);border-radius:16px;box-shadow:0 4px 18px #31527a08}
.sk-today,.rs-panel .sk-band button{display:flex;align-items:center;justify-content:center;gap:12px;padding:20px 10px}
.sk-today{color:white;background:linear-gradient(112deg,#1f4480,#366bb8);text-align:left}
.sk-today strong{display:block;font-size:20px;line-height:1.35;margin-bottom:3px}
.sk-today span{font-size:12px;color:#dbeaff}
.rs-panel .sk-band button{position:relative;color:#4d6684;font-weight:550;font-size:13px}
.rs-panel .sk-band button+button:before{content:'';position:absolute;left:0;height:45%;border-left:1px solid #e3ebf5}
.sk-band button strong {color:#183d70;font-size:28px;font-weight:680;letter-spacing:-1px}
.sk-band button:nth-child(3) strong{color:#077765}
.sk-band button[aria-pressed=true],.rs-panel .sk-band button:hover{background:#eaf3ff}
.sk-brief .sk-context{display:flex;align-items:center;justify-content:space-between;gap:6px 12px;flex-wrap:wrap;margin:13px 2px;color:#506782;font-size:12px}
.sk-brief :is(.sk-context,footer) button{font-weight:550;color:var(--blue)}
.sk-brief .sk-filters{margin:0 0 14px}
.sk-brief .sk-filters label{background:#fff}
.sk-grid {display:grid;grid-template-columns:minmax(0,1fr) minmax(282px,28%);align-items:start;gap:16px}
.sk-grid[data-plan=false]{grid-template-columns:1fr}
.sk-grid .rs-tabs{padding:0 15px;gap:0 16px}
.rs-panel .sk-grid .rs-tabs button{font-size:13px;gap:4px}
.sk-grid .rs-tabs button small{padding:0 5px}
.sk-story{padding:18px 19px;border-bottom:1px solid #e7eef6;display:flex;justify-content:space-between;gap:14px;line-height:1.6}
.sk-story:hover{background:#fbfdff}
.sk-label,.sk-facts,.sk-links,.sk-side,.sk-plan-head,.sk-cities{display:flex;align-items:center;gap:8px;flex-wrap:wrap}
.sk-side{align-self:flex-start;flex-direction:column;align-items:flex-end;gap:12px;font-size:12px;flex:none}
.sk-side button,.sk-by,.sk-label{font-size:12px;color:#63748a}
.sk-label b,.sk-label em{font-style:normal;font-weight:550;background:#ebf3ff;color:#255795;padding:1px 7px;border-radius:5px}
.sk-label em{background:#f2f5fa;color:#556987}
.sk-story[data-kind="校方需求"] .sk-label b{background:#e0f6ee;color:#0c7259}
.sk-story[data-kind="政策与安全"] .sk-label b{background:#ffefda;color:#8d4d0e}
.rs-panel .sk-title{display:block;font-size:15px;font-weight:660;text-align:left;line-height:1.5;color:#172f50;margin:7px 0 4px;overflow-wrap:anywhere}
.rs-panel .sk-title:hover{color:var(--blue)}
.sk-facts{font-size:13px;color:#4e647e;gap:9px 16px;margin:8px 0}
.sk-facts b{color:#15466f}
.sk-facts a,.sk-facts span,.sk-links a,.sk-side a{display:inline-flex;align-items:center;gap:4px}
.sk-facts span{color:#995017}
.sk-suggest,.sk-summary,.sk-follow,.sk-detail{display:block;font-size:13px;color:#5b7087;margin-top:6px}
.sk-summary{color:#344a66}
.sk-detail{padding:12px 15px;border-radius:9px;background:#f0f6fd;display:grid;gap:4px}
.sk-plan{padding:18px;border:1px solid #d9e4ef;border-radius:16px;background:linear-gradient(165deg,#eff7ff 0%,#fff 45%);font-size:13px;color:#354f6d}
.sk-plan-head{color:#204f8b;gap:6px}
.sk-plan-head small{margin-left:auto;color:#647c97;font-size:11px}
.sk-plan h3{font-size:21px;color:#113968;margin:18px 0 4px}
.sk-plan p{margin:0;font-size:12px;color:#506883}
.sk-cities{gap:5px;margin-top:15px}
.rs-panel .sk-cities button{font-size:12px;padding:5px 10px;border:1px solid #d8e3f1;background:white;border-radius:7px}
.rs-panel .sk-cities button[aria-pressed=true]{color:white;background:#28589e;border-color:#28589e}
.sk-plan ol{list-style:none;margin:17px 0 12px;padding:0}
.sk-plan li{display:flex;gap:10px;line-height:1.7;margin-bottom:12px}
.sk-plan li b{align-self:flex-start;flex:none;color:#24695e;background:#e7f5f2;border-radius:5px;padding:1px 6px;font-weight:550;font-size:12px}
.sk-check{border-top:1px solid #e1eaf4;line-height:1.65;padding-top:12px;color:#536b86;font-size:12px}
.sk-check strong{color:#263f5f;display:block;margin-bottom:3px}
.sk-links{font-size:12px;margin-top:14px}
@container radar (max-width:1040px){
 .rs-panel .sk-band button{flex-direction:column;padding:12px 4px;gap:4px}
 .sk-grid{grid-template-columns:minmax(0,1fr) 270px;gap:12px}
 .sk-grid .rs-tabs{gap:0 10px}
}
@container radar (max-width:895px){
 .sk-grid{grid-template-columns:minmax(0,1fr)}
 .sk-grid .sk-plan {grid-row:1}
 .rs-panel .sk-grid .rs-tabs{grid-template-columns:repeat(5,minmax(0,1fr));gap:3px}
 .sk-plan ol{display:grid;grid-template-columns:repeat(3,1fr);gap:13px}
 .sk-plan h3 {font-size:18px;margin-top:10px}
}
@container radar (max-width:630px){
 .sk-today{grid-column:1/-1;padding:9px;align-items:center}
 .sk-today strong{display:inline;font-size:15px;margin-right:8px}
 .sk-band{grid-template-columns:repeat(4,1fr)}
 .rs-panel .sk-band button{font-size:11px}
 .sk-band button strong{font-size:22px}
 .sk-plan ol{display:block}
 .sk-plan{padding:14px}
 .rs-panel .sk-grid .rs-tabs{grid-template-columns:repeat(3,minmax(0,1fr))}
 .rs-panel .sk-grid .rs-tabs button:first-child{grid-column:auto;padding:0;justify-content:center}
 .rs-panel .sk-grid .rs-tabs button{font-size:12px}
 .sk-story{padding:14px;flex-direction:column;gap:8px}
 .sk-side{flex-direction:row}
 .sk-plan li{margin-bottom:8px}
 .sk-brief .rs-filters label{flex-basis:100%}
}

.rs-actions{flex-wrap:wrap}
.rs-panel .rs-actions .sk-directory{color:#08665c;background:#eefbf7;border-color:#b9e2d6}
.rs-panel .sk-more-numbers{color:#1e5aa9;font-size:12px;text-decoration:underline;text-underline-offset:3px}
.sk-contacts .sk-phone-info{display:flex;align-items:center;justify-content:space-between;gap:8px 18px;flex-wrap:wrap;padding:14px 20px;margin-bottom:12px;border:1px solid #c6e6df;border-radius:14px;background:#f1fcf9;color:#286558;font-size:13px}
.sk-phone-info strong{font-size:25px;line-height:1.4;color:#07695b}
.sk-phone-source{margin:15px 3px;font-size:13px;color:#4f6585}
.sk-phone-source summary{cursor:pointer;margin:4px 0 10px}
.sk-contacts .sk-facts a{background:#eaf7f3;padding:5px 9px;border-radius:6px;color:#096557;overflow-wrap:anywhere}
.sk-brief .sk-context b{color:#066450}
.wb-radar{display:grid;gap:14px;min-width:0;grid-template-columns:minmax(0,1fr)}
.wb-tools,.wb-sub,.wb-tabs,.wb-picks>div{display:flex;align-items:center;flex-wrap:wrap;gap:10px}
.wb-tools{justify-content:space-between}.wb-tools .rs-actions{margin:0;gap:7px;flex-wrap:wrap}
.wb-tabs{gap:3px;padding:4px;border-radius:12px;background:#e5ecf6}
.wb-tabs button{padding:8px 15px;border-radius:9px;font-size:14px;font-weight:550;color:#526989}
.rs-panel .wb-tabs [aria-pressed=true]{background:white;color:#1f53a7;box-shadow:0 1px 4px #16315416}
.rs-panel .wb-tools .wb-excel{background:#116c5d;color:white;border-color:#116c5d}
.wb-dash,.wb-table{min-width:0;background:white;border:1px solid var(--bd);border-radius:16px;overflow:hidden}
.wb-sub{padding:16px 22px 0}.wb-sub strong,.wb-picks strong{font-size:16px}.wb-sub span,.wb-sub small,.wb-table small,.wb-help,.wb-chart small,.wb-amount small{font-size:12px;line-height:1.6;color:var(--sub)}
.wb-sub small{margin-left:auto}.wb-kpis{display:grid;grid-template-columns:repeat(6,minmax(0,1fr));padding:10px 10px 14px}
.wb-kpis button{text-align:left;padding:7px 12px;border-radius:10px;font-size:13px;color:#516886}
.wb-kpis b,.wb-amount b{display:block;font-size:26px;line-height:1.35;color:#192f50;font-weight:660;letter-spacing:-.4px}
.wb-kpis button:hover,.wb-kpis button[aria-pressed=true],.wb-chart button:hover,.wb-chart button[aria-pressed=true]{background:#edf4ff;color:#184fb5}
.wb-kpis button:nth-child(2) b,.wb-kpis button:nth-child(6) b{color:#0f776b}
.wb-grid,.wb-picks{padding:16px 22px 20px;border-top:1px solid #e5ebf3}
.wb-grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(218px,100%),1fr));gap:24px}
.wb-chart>div{margin-top:9px;max-height:143px;overflow:auto;scrollbar-width:thin}
.wb-chart button{display:flex;align-items:center;gap:6px;width:100%;padding:3px 4px;font-size:12px;min-height:25px;border-radius:5px}
.wb-chart span{width:86px;text-align:left}.wb-chart:nth-child(2) span{width:76px}
.wb-chart i{height:7px;background:#edf2f8;border-radius:10px;flex:1;display:block}.wb-chart i i{background:#5286d6}
.wb-chart:nth-child(2) i i{background:#35a698}.wb-chart b{width:24px;text-align:right}
.wb-amount{border-radius:11px;background:#f3f7fc;padding:13px 17px;font-size:12px;color:#516784}
.wb-amount b{font-size:21px;margin:2px 0 7px;overflow-wrap:anywhere}.wb-amount small{display:block;border-top:1px solid #dfe7f0;padding-top:6px}
.wb-picks>div{font-size:13px;line-height:1.6;display:grid;grid-template-columns:24px 40% 1fr;border-bottom:1px solid #edf1f6;padding:9px 0}.wb-picks strong{display:block;margin:0 0 5px}.wb-picks b{color:#478178}
.wb-table .rs-filters strong{margin-right:10px;font-size:15px}
.wb-scroll{overflow-x:auto}.rs-panel .wb-table table{min-width:795px}
.rs-panel .wb-table th:nth-child(3)[colspan]{width:34%}
.wb-table small{display:block;margin-top:3px}.wb-table .wb-phone a{color:#116758;font-size:14px;font-weight:620}
.wb-table td:last-child:not([colspan]){text-align:center}.wb-detail{background:#f3f7fc}.wb-detail div{margin-top:6px}.wb-help{padding:0 5px}
@container radar (max-width:820px){.wb-kpis{grid-template-columns:repeat(3,1fr)}.wb-kpis b{font-size:22px}.wb-tools{gap:8px}.wb-grid{gap:14px}.wb-amount{grid-column:1/-1;display:flex;flex-wrap:wrap;align-items:center;gap:6px 10px}.wb-amount b{font-size:16px;margin:0}.wb-amount small{width:100%}.wb-picks>div{grid-template-columns:24px 1fr}.wb-picks a{grid-column:2}}
@container radar (max-width:510px){.wb-tabs button{font-size:13px;padding:7px 10px}.wb-sub{padding:12px 12px 0}.wb-sub small{display:none}.wb-grid,.wb-picks{padding:11px 14px}.wb-kpis button{padding:6px;font-size:12px}.wb-radar .rs-actions>button,.wb-radar .rs-actions select{font-size:12px;padding:0 6px}.wb-kpis{padding:6px}.wb-chart>div{max-height:104px}.wb-table .rs-filters{margin:10px}.wb-table .rs-filters strong{width:100%}}
`
