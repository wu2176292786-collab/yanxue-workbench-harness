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

const target = process.argv[2]
if (!target) {
  console.error('usage: patch-tool-web.mjs <path-to-dsh-tool-web/lib/index.js>')
  process.exit(2)
}

const source = fs.readFileSync(target, 'utf8')
for (const name of ['web_search', 'web_fetch']) {
  if (!source.includes(`name: "${name}"`)) {
    console.error(`patch-tool-web: ${target} 缺少 name: "${name}"，运行时版本可能已变化`)
    process.exit(1)
  }
}

const patched = source
  .replaceAll('web_search', 'yx_web_search')
  .replaceAll('web_fetch', 'yx_web_fetch')

fs.writeFileSync(target, patched)
console.log(`patch-tool-web: ${target} -> yx_web_search / yx_web_fetch`)
