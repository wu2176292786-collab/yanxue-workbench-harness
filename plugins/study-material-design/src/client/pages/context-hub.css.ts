/**
 * 项目空间「企业业务上下文」区块样式。复用 kit.css / glass.css 的冰蓝 Liquid Glass token
 * （--glass-fill / --glass-edge / --sh-soft / --accent-* …），不引入新颜色体系。
 * 单独成模块而不放进 page-css.ts：那个文件由 scripts/build-page-css.mjs 生成，
 * 当前与 styles/*.css 源文件不同步，重新生成会带出无关改动。
 */
const S = '[data-study-pages]'
export const CONTEXT_HUB_CARDS_CSS = `
${S} .pj-ctx { margin: 0 0 18px; padding: 16px 16px 14px; border-radius: var(--r-card); background: var(--glass-fill); border: 1px solid var(--glass-edge); box-shadow: var(--glass-hi), var(--sh-soft); backdrop-filter: blur(18px) saturate(1.2) }
${S} .pj-ctx-head { display: flex; align-items: baseline; gap: 10px; flex-wrap: wrap; margin-bottom: 12px }
${S} .pj-ctx-head h2 { font-size: 15px; font-weight: 700; letter-spacing: .2px; color: var(--text) }
${S} .pj-ctx-head > span { font-size: 12px; color: var(--sub) }
${S} .pj-ctx-retry { margin-left: auto; display: inline-flex; align-items: center; gap: 5px; height: 28px; padding: 0 12px; border-radius: 999px; font-size: 12px; font-weight: 600; color: var(--text); background: var(--panel); border: 1px solid var(--line); box-shadow: var(--sh-soft) }
${S} .pj-ctx-retry:hover { border-color: var(--accent-strong) }
${S} .pj-ctx-grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(230px, 1fr)); gap: 12px }
${S} .pj-ctx-card { display: flex; flex-direction: column; gap: 8px; padding: 12px 12px 12px; border-radius: 16px; background: var(--panel); border: 1px solid var(--line); box-shadow: var(--sh-soft); transition: border-color .18s, box-shadow .2s var(--ease), transform .2s var(--ease) }
${S} .pj-ctx-card:hover { border-color: color-mix(in srgb, var(--accent-strong) 55%, var(--line)); box-shadow: var(--sh-lift); transform: translateY(-2px) }
${S} .pj-ctx-card[aria-busy="true"] { opacity: .78 }
${S} .pj-ctx-main { display: flex; align-items: center; gap: 10px; width: 100%; text-align: left; border-radius: 10px }
${S} .pj-ctx-main:focus-visible, ${S} .pj-ctx-btn:focus-visible, ${S} .pj-ctx-retry:focus-visible { outline: none; box-shadow: var(--focus) }
${S} .pj-ctx-ic { flex: none; width: 34px; height: 34px; border-radius: 10px; display: grid; place-items: center; color: var(--accent-text); background: var(--glass-blue); box-shadow: var(--glass-hi), var(--glass-lo) }
${S} .pj-ctx-text { flex: 1; min-width: 0; display: flex; flex-direction: column }
${S} .pj-ctx-text b { font-size: 14px; font-weight: 600; color: var(--text) }
${S} .pj-ctx-text small { font-size: 11.5px; color: var(--sub); white-space: nowrap; overflow: hidden; text-overflow: ellipsis }
${S} .pj-ctx-fig { flex: none; display: inline-flex; align-items: baseline; gap: 2px; font-variant-numeric: tabular-nums }
${S} .pj-ctx-fig strong { font-size: 22px; font-weight: 700; color: var(--text); line-height: 1 }
${S} .pj-ctx-fig em { font-style: normal; font-size: 11.5px; color: var(--sub) }
${S} .pj-ctx-lines { list-style: none; margin: 0; padding: 0; display: flex; flex-direction: column; gap: 2px; min-height: 34px }
${S} .pj-ctx-lines li { font-size: 12px; line-height: 16px; color: var(--sub) }
${S} .pj-ctx-lines li.warn { color: #A8621A }
${S} .pj-ctx-lines li.warn::before { content: ""; display: inline-block; width: 6px; height: 6px; margin-right: 6px; border-radius: 50%; background: currentColor; vertical-align: 1px }
${S} .pj-ctx-lines li.ok { color: var(--success) }
${S} .pj-ctx-actions { display: flex; gap: 8px; flex-wrap: wrap; margin-top: auto }
${S} .pj-ctx-btn { display: inline-flex; align-items: center; gap: 4px; height: 30px; padding: 0 12px; border-radius: 999px; font-size: 12.5px; font-weight: 600; color: var(--accent-ink); background: var(--glass-blue); border: 1px solid var(--glass-edge); box-shadow: var(--glass-hi), var(--glass-shadow-sm); transition: background .15s, box-shadow .15s }
${S} .pj-ctx-btn:hover { background: var(--glass-blue-hover) }
${S} .pj-ctx-btn.ghost { color: var(--text); background: var(--panel); border-color: var(--line); box-shadow: var(--sh-soft) }
${S} .pj-ctx-btn.ghost:hover { border-color: var(--accent-strong); background: var(--accent-soft) }
@media (prefers-reduced-motion: reduce) { ${S} .pj-ctx-card, ${S} .pj-ctx-card:hover { transition: none; transform: none } }
`
