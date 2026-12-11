/**
 * 把 dsh-tool-web 的模型侧工具名从 web_search/web_fetch 改成
 * yx_web_search/yx_web_fetch。
 *
 * 原因（2026-12-05 云上实测）：实例走 LiteLLM 的 /v1/messages →
 * Responses API 桥接，LiteLLM 把 web_search/web_fetch 当作 hosted web
 * tools；同时出现这两个函数工具时，上游 MiniMax 收到重复的 web_fetch，
 * 整个请求 400（duplicate tool name "web_fetch"）。改名后不再撞保留名，
 * 工具执行、审计与 UI 展示都保持不变，只是模型看到的工具名多了 yx_ 前缀。
 *
 * 该脚本在镜像构建期运行；找不到预期字符串就失败，避免静默漏补。
 */
import fs from 'node:fs'
import { pathToFileURL } from 'node:url'

// Only the requested URL and an explicit HTTP status may reach the tool result.
export function fetchErrorMessage(message, url) {
  const status = /(?:\bHTTP(?:\/\d(?:\.\d)?)?\s+|状态码\s*)([1-5]\d{2})\b/i.exec(message)?.[1]
  return `网页抓取服务暂时不可用，请稍后重试。${status ? `（状态码 ${status}）` : ''}${url ? `\n目标网页：${url}` : ''}`
}

export async function fetchPage(web, url, signal) {
  if (!/^https?:\/\//i.test(url) || !URL.canParse(url)) {
    throw new Error('网页抓取需要完整的公网网址。工作台已生成的文件可直接引用链接，或读取本地正文。')
  }
  try {
    return await web.fetch({ url }, signal)
  } catch (error) {
    if (signal?.aborted || error?.name === 'AbortError') throw error
    throw new Error(fetchErrorMessage(String(error?.message ?? error), url))
  }
}

export function patchToolWeb(source) {
  const anchor = 'await ctx.web.fetch({ url: input.url }, exec.signal)'
  const replacement = 'await fetchPage(ctx.web, input.url, exec.signal)'
  if (source.includes(replacement) && source.includes(fetchPage.toString())) return source
  if (source.split(anchor).length !== 2 || !['web_search', 'web_fetch'].every(name => source.includes(`name: "${name}"`))) {
    throw new Error('网页工具版本与补丁不匹配')
  }
  return source.replaceAll('web_search', 'yx_web_search').replaceAll('web_fetch', 'yx_web_fetch')
    .replace(anchor, replacement) + '\n' + fetchErrorMessage.toString() + '\n' + fetchPage.toString() + '\n'
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const target = process.argv[2]
  fs.writeFileSync(target, patchToolWeb(fs.readFileSync(target, 'utf8')))
}
