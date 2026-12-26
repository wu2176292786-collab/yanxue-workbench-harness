export const visualCss = `
.md-visual{margin:18px 0;padding:16px;border:1px solid var(--md-line);border-radius:14px;background:var(--md-paper);display:grid;gap:14px;grid-template-columns:minmax(0,1fr);container-type:inline-size}
.md-visual .mv-row,.md-visual label,.md-visual .mv-colors{display:flex;align-items:center;flex-wrap:wrap;gap:10px;max-width:100%}
.md-visual .mv-row>*{max-width:100%}
.md-visual .mv-row:first-of-type small,.md-visual .mv-primary+button+small{margin-right:auto}
.md-visual strong{font-size:16px}
.md-visual b{color:var(--md-accent)}
.md-visual small,.md-visual .mv-colors{display:block;color:var(--md-muted);font-size:12px}
.md-visual i{display:inline-block;vertical-align:middle;width:14px;height:14px;border-radius:50%;border:1px solid #80808035;margin-right:4px}
.md-visual button,.md-visual select{font:inherit;color:inherit;background:var(--md-paper);padding:7px 12px;border:1px solid var(--md-line);border-radius:8px;cursor:pointer;max-width:100%}
.md-visual button:disabled{opacity:.65}
.md-visual button.mv-primary{background:#245bea;color:white;border-color:#245bea}
.md-visual .mv-grid{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:14px}
.md-visual .mv-card{display:flex;flex-direction:column;align-items:stretch;gap:8px;text-align:left;overflow:hidden;padding:0 0 14px;border-radius:12px}
.md-visual .mv-card>span,.md-visual .mv-card>small{padding:0 14px;justify-content:space-between}
.md-visual .mv-card[aria-pressed=true],.md-visual button:hover{border-color:var(--md-accent);box-shadow:0 0 0 1px var(--md-accent)}
.md-visual svg{width:100%;display:block}
.md-visual .mv-art{width:112px;overflow:hidden;border-radius:6px}
.md-visual img{width:52px;height:40px;object-fit:contain;vertical-align:middle;margin-right:6px}
.md-visual p{margin:0}
@container(max-width:740px){.md-visual .mv-grid{grid-template-columns:minmax(0,1fr)}}

.md-summary .md-visual{padding:0 0 16px;border:none;border-bottom:1px solid var(--md-line);border-radius:0;margin:14px 0 18px}
.mv-options{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:8px}
.md-visual .mv-options button{border:none;padding:0;font-weight:600;background:none;color:inherit;box-shadow:none}
.mv-options button>span{display:block;aspect-ratio:4/5;position:relative;overflow:hidden;border-radius:9px;margin:0 0 6px}
.mv-options button svg text{display:none}
.mv-options button svg{height:100%;width:auto;position:absolute;right:0}
.mv-options button:nth-child(2) svg{right:50%;transform:translateX(50%)}
.mv-options button[aria-pressed=true]>span{outline:2px solid var(--md-accent);outline-offset:1px}
.mv-options button[aria-pressed=true]>span::after{content:'✓';position:absolute;top:6px;right:6px;color:#fff;background:#145df8;border-radius:50%;font-size:14px;width:22px;line-height:22px;box-shadow:0 0 0 1px white}
.mv-stale{margin:0;font-size:12.5px;color:var(--md-accent,#8a5a00)}
.mv-swatches{display:flex;align-items:center;gap:10px;border-block:1px solid var(--md-line);padding:14px 0}
.mv-swatches strong{margin-right:auto}
.mv-swatches span{width:min(16cqw,46px);aspect-ratio:1;border-radius:8px;border:1px solid #0001}
.md-summary .md-visual .mv-primary{width:100%;font-weight:600;padding:10px;font-size:15px}
`
