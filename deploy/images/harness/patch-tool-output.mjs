import { readFileSync, writeFileSync } from 'node:fs'
import { pathToFileURL } from 'node:url'
import { fetchErrorMessage } from './patch-tool-web.mjs'
import { toolErrorLabel } from '../../../plugins/study-execution-canvas/src/shared/tool-error.ts'
import { looksLikeGatewayError, plainGatewayErrorText } from './plain-gateway-error.mjs'

// ⚠️ 模板字符串转义纪律（2026-12-11 事故）：这个 replacement 会被插进压缩产物——
// 里面的 `\n`/`\\` 序列在 emit 时会先按模板字面量规则求值一次。想在产物里得到
// 两字符的 \n（字符串换行转义），源码必须写 \\n；写 \n 会在产物里变成字面换行，
// 直接把宿主 client.js 打成语法错误（整个工作台白屏，只剩骨架）。测试
// patch-tool-output.test.mjs 用 vm 解析产物锁住这一层。
const anchor = 'function resultText(node,formatImage){'
const replacement = anchor + `
  if (node.isError && ['web_fetch', 'yx_web_fetch'].includes(node.name)) {
    const message = node.content.find(block => block.type === 'text')?.text ?? '';
    if (/ApiKeyEnv|web request used endpoint|网页抓取服务暂时不可用|WEB_PROVIDER_ERROR|\\/v1\\/tools\\/fetch|(?:\\d{1,3}\\.){3}\\d{1,3}:\\d+|\\.(?:internal|local|svc)\\b/i.test(message) || node.error?.code === 'WEB_PROVIDER_ERROR') {
      return (${fetchErrorMessage.toString()})(message, node.args?.text('url'));
    }
  }
  // T2：生图等工具失败卡不能直出网关原文（[YX:upstream_error]、yanxue_gateway_error JSON、request_id）。
  // 识别为网关错误就换成一行人话；识别不出保留原文，绝不编造原因。
  if (node.isError) {
    const raw = node.content.filter(block => block.type === 'text').map(block => block.text).join('\\n') || node.error?.message || '';
    if ((${looksLikeGatewayError.toString()})(raw)) {
      const plain = (${plainGatewayErrorText.toString()})(raw);
      if (plain) return plain;
    }
  }
  const code = node.error?.code ?? (node.isError && node.content.length === 1 ? node.content[0]?.text?.trim() : null);
  if (typeof code === 'string' && /^[A-Z][A-Z0-9_]*$/.test(code)) {
    // LiteLLM 原生机器码（PI_AI_ERROR/TIMEOUT 等）也先走网关词典，兜不住才用通用标签。
    const native = (${plainGatewayErrorText.toString()})(code);
    if (native) return native;
    return (${toolErrorLabel.toString()})(code);
  }
`

export function patchToolOutput(source) {
  if (source.includes(replacement)) return source
  if (source.split(anchor).length !== 2) throw new Error('Expected one Harness tool output renderer')
  return source.replace(anchor, () => replacement)
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const path = process.argv[2]
  writeFileSync(path, patchToolOutput(readFileSync(path, 'utf8')))
}
