#!/usr/bin/env node
/**
 * 把四个移植页面的 CSS 编译成 src/client/page-css.ts：
 * - 每条规则统一加 [data-study-pages] 作用域前缀，避免污染 Harness 全局样式；
 * - @media / @supports / @layer 递归处理，@keyframes / @font-face 原样保留；
 * - body / html / :root 开头的规则直接丢弃（页面不拥有这些节点）。
 */
import { readFileSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const here = dirname(fileURLToPath(import.meta.url))
const styleDir = join(here, '..', 'src', 'client', 'pages', 'styles')
const outFile = join(here, '..', 'src', 'client', 'page-css.ts')
const FILES = ['kit.css', 'page-templates.css', 'page-assets.css', 'page-projects.css', 'glass.css', 'workspace.css', 'collab.css', 'page-settings.css']
const SCOPE = '[data-study-pages]'

function matchBrace(text, open) {
  let depth = 0
  for (let i = open; i < text.length; i++) {
    if (text[i] === '{') depth++
    else if (text[i] === '}') { depth--; if (!depth) return i }
  }
  return text.length - 1
}

function prefixSelector(prelude) {
  return prelude.split(',').map(s => s.trim()).filter(Boolean)
    .filter(s => !/^(html|body|:root)(?![\w-])/.test(s))
    // PageFrame 的滚动容器自己带着 data-study-pages，后代选择器永远匹配不到它，
    // 必须编译成 `[data-study-pages].study-page-host` 复合选择器（否则 height/overflow 全部失效）。
    .map(s => s.startsWith(SCOPE) ? s : s.startsWith('.study-page-host') ? `${SCOPE}${s}` : `${SCOPE} ${s}`)
    .join(', ')
}

function transform(css) {
  let out = ''
  let i = 0
  while (i < css.length) {
    const rest = css.slice(i)
    const ws = rest.length - rest.trimStart().length
    if (!rest.trim()) { out += rest; break }
    i += ws
    if (css.startsWith('/*', i)) {
      const end = css.indexOf('*/', i + 2)
      const stop = end < 0 ? css.length : end + 2
      out += css.slice(i, stop)
      i = stop
      continue
    }
    const open = css.indexOf('{', i)
    if (open < 0) { out += css.slice(i); break }
    const prelude = css.slice(i, open).trim()
    const close = matchBrace(css, open)
    const body = css.slice(open + 1, close)
    if (prelude.startsWith('@')) {
      const name = prelude.split(/[\s(]/)[0]
      if (/^@(media|supports|layer|container|document)$/.test(name)) out += `${prelude} {\n${transform(body)}\n}\n`
      else out += `${prelude} {${body}}\n`
    } else {
      const sel = prefixSelector(prelude)
      if (sel) out += `${sel} {${body}}\n`
    }
    i = close + 1
  }
  return out
}

const chunks = FILES.map(file => `/* ===== ${file} ===== */\n${transform(readFileSync(join(styleDir, file), 'utf8'))}`)
const css = chunks.join('\n')
// 回归护栏：PageFrame 根节点必须用复合选择器，否则 height/overflow 会静默失效。
if (!css.includes(`${SCOPE}.study-page-host`)) {
  throw new Error(`page-css: 滚动容器规则没有编译成 ${SCOPE}.study-page-host，页面将无法滚动`)
}
writeFileSync(outFile, `/** 自动生成：scripts/build-page-css.mjs。不要手改。 */\nexport const PAGE_CSS = ${JSON.stringify(css)}\n`)
console.log(`page-css.ts: ${FILES.length} files, ${css.length} chars`)
