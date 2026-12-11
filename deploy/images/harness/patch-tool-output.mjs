import { readFileSync, writeFileSync } from 'node:fs'
import { fetchErrorMessage } from './patch-tool-web.mjs'
import { toolErrorLabel } from '../../../plugins/study-execution-canvas/src/shared/tool-error.ts'
import { looksLikeGatewayError, plainGatewayErrorText } from './plain-gateway-error.mjs'

const path = process.argv[2]
const source = readFileSync(path, 'utf8')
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
    const raw = node.content.filter(block => block.type === 'text').map(block => block.text).join('\n') || node.error?.message || '';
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
if (!source.includes(replacement)) {
  if (source.split(anchor).length !== 2) throw new Error('Expected one Harness tool output renderer')
  writeFileSync(path, source.replace(anchor, () => replacement))
}
