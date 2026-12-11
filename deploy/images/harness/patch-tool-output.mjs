import { readFileSync, writeFileSync } from 'node:fs'
import { fetchErrorMessage } from './patch-tool-web.mjs'
import { toolErrorLabel } from '../../../plugins/study-execution-canvas/src/shared/tool-error.ts'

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
  const code = node.error?.code ?? (node.isError && node.content.length === 1 ? node.content[0]?.text?.trim() : null);
  if (typeof code === 'string' && /^[A-Z][A-Z0-9_]*$/.test(code)) return (${toolErrorLabel.toString()})(code);
`
if (!source.includes(replacement)) {
  if (source.split(anchor).length !== 2) throw new Error('Expected one Harness tool output renderer')
  writeFileSync(path, source.replace(anchor, () => replacement))
}
