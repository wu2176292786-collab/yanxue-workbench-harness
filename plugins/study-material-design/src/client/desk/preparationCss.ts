export const preparationCss = `
.md-prep{background:var(--md-paper);border:1px solid var(--md-line);border-radius:14px;padding:12px 20px;margin:16px 0}
.md-prep fieldset{border:0;min-width:0;margin:12px 0 0;padding:0}
.md-prep-row{display:grid;grid-template-columns:1.1fr 1fr 1.3fr 1fr 1.7fr;align-items:center;gap:12px;padding:12px 0;border-top:1px solid var(--md-line)}
.md-prep-row>*{min-width:0}
.md-prep-row input[type=number]{width:86px}
.md-prep-row input[type=checkbox]{margin:0 4px 0 0;accent-color:var(--md-accent)}
@container(max-width:860px){
.md-prep-row{grid-template-columns:repeat(2,minmax(0,1fr));gap:6px;font-size:13px}
.md-prep-row>small{grid-column:1/-1}
.md-prep-row input[type=number]{width:70px}
}
`
