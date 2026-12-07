/**
 * Markdown → 可直接打印的 A4 网页。
 *
 * 只支持文件里用得到的语法：标题、段落、列表、勾选框、表格、加粗、引用、分隔线。
 * 用户在浏览器里点「打印」即可存成 PDF 或送打印机；中文字体用浏览器本机字体，
 * 不依赖服务器装字体。
 */
const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')
const inline = (s) => esc(s).replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>').replace(/`([^`]+)`/g, '<code>$1</code>')
const cells = (line) => line.trim().replace(/^\||\|$/g, '').split('|').map((c) => c.trim())
const isTableRule = (line) => /^\s*\|?[\s:|-]+\|[\s:|-]*$/.test(line) && line.includes('-')

export function markdownToHtml(markdown) {
  const lines = String(markdown ?? '').replace(/\r\n?/g, '\n').split('\n')
  const out = []
  let i = 0
  while (i < lines.length) {
    const line = lines[i]
    if (!line.trim()) { i++; continue }
    const heading = /^(#{1,4})\s+(.*)$/.exec(line)
    if (heading) { out.push(`<h${heading[1].length}>${inline(heading[2])}</h${heading[1].length}>`); i++; continue }
    if (/^\s*(-{3,}|\*{3,})\s*$/.test(line)) { out.push('<hr>'); i++; continue }
    if (line.trim().startsWith('|') && i + 1 < lines.length && isTableRule(lines[i + 1])) {
      const head = cells(line)
      i += 2
      const rows = []
      while (i < lines.length && lines[i].trim().startsWith('|')) rows.push(cells(lines[i++]))
      out.push(`<table><thead><tr>${head.map((c) => `<th>${inline(c)}</th>`).join('')}</tr></thead><tbody>${rows.map((r) => `<tr>${head.map((_, n) => `<td>${inline(r[n] ?? '')}</td>`).join('')}</tr>`).join('')}</tbody></table>`)
      continue
    }
    const listMatch = /^\s*([-*+]|\d+[.、)])\s+/.exec(line)
    if (listMatch) {
      const ordered = /\d/.test(listMatch[1])
      const items = []
      while (i < lines.length) {
        const m = /^\s*([-*+]|\d+[.、)])\s+(.*)$/.exec(lines[i])
        if (!m || /\d/.test(m[1]) !== ordered) break
        const box = /^\[( |x|X)\]\s+(.*)$/.exec(m[2])
        items.push(box ? `<li class="check"><span class="box">${box[1] === ' ' ? '' : '✓'}</span>${inline(box[2])}</li>` : `<li>${inline(m[2])}</li>`)
        i++
      }
      out.push(`<${ordered ? 'ol' : 'ul'}>${items.join('')}</${ordered ? 'ol' : 'ul'}>`)
      continue
    }
    if (line.startsWith('>')) {
      const quote = []
      while (i < lines.length && lines[i].startsWith('>')) quote.push(inline(lines[i++].replace(/^>\s?/, '')))
      out.push(`<blockquote>${quote.join('<br>')}</blockquote>`)
      continue
    }
    const para = []
    while (i < lines.length && lines[i].trim() && !/^(#{1,4}\s|\s*([-*+]|\d+[.、)])\s|>|\s*\|)/.test(lines[i])) para.push(inline(lines[i++]))
    if (para.length) out.push(`<p>${para.join('<br>')}</p>`)
    else { out.push(`<p>${inline(line)}</p>`); i++ }
  }
  return out.join('\n')
}

const CSS = `
@page { size: A4; margin: 20mm 18mm; }
* { box-sizing: border-box; }
body { margin: 0; background: #f2f3f5; color: #1f1d1a; font: 15px/1.75 "PingFang SC","Microsoft YaHei","Noto Sans CJK SC","Source Han Sans SC",sans-serif; }
.bar { position: sticky; top: 0; display: flex; gap: 12px; align-items: center; padding: 10px 20px; background: #fff; border-bottom: 1px solid #e3e5e8; font-size: 14px; }
.bar .grow { flex: 1; color: #5c6066; }
.bar button { padding: 6px 16px; border: 0; border-radius: 6px; background: #2f6bff; color: #fff; font-size: 14px; cursor: pointer; }
.notice { margin: 16px auto 0; max-width: 210mm; padding: 10px 16px; border-radius: 8px; background: #fff4e5; color: #8a4b00; font-size: 14px; }
.page { max-width: 210mm; margin: 16px auto 40px; padding: 20mm 18mm; background: #fff; box-shadow: 0 1px 6px rgba(0,0,0,.08); }
h1 { font-size: 26px; text-align: center; margin: 0 0 18px; font-family: "Songti SC","SimSun","Noto Serif CJK SC",serif; }
h2 { font-size: 19px; margin: 26px 0 10px; padding-bottom: 4px; border-bottom: 1px solid #d9dce1; }
h3 { font-size: 16px; margin: 18px 0 8px; }
h4 { font-size: 15px; margin: 14px 0 6px; }
p { margin: 8px 0; text-align: justify; }
ul, ol { margin: 8px 0; padding-left: 24px; }
li.check { list-style: none; margin-left: -20px; }
.box { display: inline-block; width: 14px; height: 14px; margin-right: 8px; border: 1px solid #1f1d1a; vertical-align: -2px; font-size: 11px; line-height: 12px; text-align: center; }
table { width: 100%; border-collapse: collapse; margin: 12px 0; font-size: 14px; }
th, td { border: 1px solid #8f949c; padding: 6px 8px; vertical-align: top; }
th { background: #f0f2f5; }
tr { break-inside: avoid; }
blockquote { margin: 10px 0; padding: 6px 14px; border-left: 3px solid #c8ccd2; color: #4a4e55; }
hr { border: 0; border-top: 1px dashed #b5b9c0; margin: 20px 0; }
code { background: #f0f2f5; padding: 1px 4px; border-radius: 3px; }
@media print { body { background: #fff; } .bar, .notice { display: none; } .page { margin: 0; padding: 0; box-shadow: none; max-width: none; } .draft::before { content: "草稿 · 未审核"; position: fixed; top: 40%; left: 12%; font-size: 72px; color: rgba(200,55,45,.14); transform: rotate(-24deg); } }
`

/**
 * @param {{ title: string, markdown: string, notice?: string | null, draft?: boolean, meta?: string }} input
 */
export function renderPrintPage({ title, markdown, notice, draft, meta }) {
  return `<!doctype html>
<html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${esc(title)}</title><style>${CSS}</style></head>
<body class="${draft ? 'draft' : ''}">
<div class="bar"><strong>${esc(title)}</strong><span class="grow">${esc(meta ?? '')}</span><button onclick="window.print()">打印 / 存为 PDF</button></div>
${notice ? `<div class="notice">${esc(notice)}</div>` : ''}
<main class="page">${markdownToHtml(markdown)}</main>
</body></html>`
}
