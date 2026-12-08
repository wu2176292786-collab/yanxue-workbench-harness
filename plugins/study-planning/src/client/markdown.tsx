/**
 * 方案正文的 Markdown 预览。正文来自用户和 Agent（Agent 可能引用了网页内容），
 * 所以渲染时丢掉原始 HTML 和图片，链接只保留 http(s)，不执行也不加载任何外部内容。
 */
import { useMemo } from 'react'
import { Marked } from 'marked'

const escapeHtml = (text: string) => text.replace(/[&<>"']/g, ch => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[ch]!)

const marked = new Marked({
  gfm: true,
  breaks: true,
  renderer: {
    html: () => '',
    image: ({ text }) => (text ? escapeHtml(`［图片：${text}］`) : ''),
    link({ href, tokens }) {
      const label = this.parser.parseInline(tokens)
      return /^https?:\/\//i.test(href) ? `<a href="${escapeHtml(href)}" target="_blank" rel="noopener noreferrer nofollow">${label}</a>` : label
    },
  },
})

export function renderMarkdown(source: string): string {
  try {
    return marked.parse(source, { async: false }) as string
  } catch {
    return `<p>${escapeHtml(source)}</p>`
  }
}

export function Markdown({ source }: { source: string }) {
  const html = useMemo(() => renderMarkdown(source), [source])
  return <div className="sp-md" dangerouslySetInnerHTML={{ __html: html }} />
}
