/**
 * Markdown「本地文件链接」拦截：把指向研学插件 HTTP 路由的 fileMention 按钮
 * 改回浏览器打开。
 *
 * 背景（2026-12-10 仿真测试实证，报告 docs/deploy/stress2-round2-20261210.md）：
 * 宿主 ui-primitives 的 parseFileLink 把任何以 / 开头的路径都当作工作区文件，
 * 于是 Agent 消息里的手册链接 [打开 PDF 预览](/study-manual/files/…) 被渲染成
 * fileMention 按钮；点击后宿主打开文档预览面板、走 workspaceFiles/readBytes，
 * 但手册在插件自己的 HTTP 路由上、根本不在会话工作区里，面板只能显示
 * 「文件不存在，可能已被移动或删除」——核心交付物的第一查看入口全灭。
 *
 * /study/api、/study/files、/study-manual、/study-canvas 都是插件注册的 HTTP
 * 路由，永远不可能是一个工作区文件（真实工作区在 /data/workspace/…），所以
 * 把这类按钮拦回浏览器打开只会修复、不会误伤：PDF 走浏览器原生查看器、
 * DOCX 触发下载，与手册工具卡片 ManualCard 的链接行为一致。
 *
 * 只拦 fileMention 按钮（宿主渲染的伪文件链接）；本来就是 <a href> 的链接
 * （如画布卡片「下载手册」）浏览器本来就处理对了，不动。
 */

/** 命中研学插件 HTTP 路由时返回该路径，否则返回 null。 */
export function studyHttpRoute(value: string | null | undefined): string | null {
  if (!value) return null
  return /^\/study(?:-|\/|$)/.test(value) ? value : null
}

/**
 * 一个点击事件的目标是不是「指向研学 HTTP 路由的 fileMention 按钮」。
 * 宿主把路径放在按钮的 title 上（MarkdownFileLink: title={file.path}）。
 * 返回应打开的路径，不应拦截时返回 null。
 */
export function interceptedMentionPath(target: EventTarget | null): string | null {
  // 鸭子类型而非 instanceof Element：逻辑可被 node:test 无 DOM 直测。
  const el = target as { closest?: (selector: string) => Element | null } | null
  if (!el || typeof el.closest !== 'function') return null
  const button = el.closest('button')
  if (!button || typeof button.className !== 'string' || !button.className.includes('fileMention')) return null
  return studyHttpRoute(button.getAttribute('title'))
}

/**
 * 挂到 document 的捕获阶段监听器：在宿主的 openFile 之前截停，
 * 用浏览器原生方式打开插件 HTTP 路由。
 */
export function installStudyLinkInterception(doc: Document = document, open: (url: string) => void = url => window.open(url, '_blank', 'noopener,noreferrer')): () => void {
  const listener = (event: MouseEvent) => {
    if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return
    const path = interceptedMentionPath(event.target)
    if (!path) return
    event.preventDefault()
    event.stopPropagation()
    open(path)
  }
  doc.addEventListener('click', listener, true)
  return () => doc.removeEventListener('click', listener, true)
}
