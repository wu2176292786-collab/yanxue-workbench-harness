export const preparationCss = `
.md-prep{background:var(--md-paper);border:1px solid var(--md-line);border-radius:14px;padding:12px 20px;margin:16px 0}
.md-prep fieldset{border:0;min-width:0;margin:12px 0 0;padding:0}
.md-prep-row{display:grid;grid-template-columns:1.1fr 1fr 1.3fr 1fr 1.7fr;align-items:center;gap:12px;padding:12px 0;border-top:1px solid var(--md-line)}
.md-prep-row>*{min-width:0}
.md-prep-row input[type=number]{width:86px}
.md-prep-row input[type=checkbox]{margin:0 4px 0 0;accent-color:var(--md-accent)}
.md-compare{background:var(--md-paper);color:inherit;border:1px solid var(--md-line);border-radius:14px;padding:10px 20px 16px;width:min(1110px,94vw);overflow:auto}
.md-compare::backdrop{background:#0b224970}
.md-comparisons{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(100%,200px),1fr));gap:10px}
.md-comparisons button{display:flex;flex-direction:column;align-items:center;justify-content:end;gap:3px;min-width:0}
.md-comparisons button>span{margin:auto}
.md-comparisons button[data-banner=true]{grid-column:1/-1;order:1}
.md-enlarge{overflow:auto;max-height:66dvh}
.md-enlarge>div{margin:auto}
@container(max-width:860px){
.md-prep-row{grid-template-columns:repeat(2,minmax(0,1fr));gap:6px;font-size:13px}
.md-prep-row>small{grid-column:1/-1}
.md-prep-row input[type=number]{width:70px}
}
`
