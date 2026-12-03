/**
 * M1 本地验证用的「网关替身」：只实现 study-lite 用到的 Anthropic Messages 形态。
 *
 * 用途：在不起 LiteLLM、不调用任何真实付费 API 的前提下，验证 study-lite 的
 * `YX_GATEWAY_BASE_URL` 接线与完整研学对话链路（含一次工具调用）。
 *
 * 它只监听 127.0.0.1，且只在 TASK-1.1 本机验收时使用，不是生产网关。
 *
 * 行为：
 *   POST /v1/messages            —— 首次请求返回 study_list_templates 工具调用；
 *                                   收到 tool_result 后的请求返回文本。
 *   POST /v1/messages/count_tokens —— 返回一个假的 token 计数，防止 SDK 预检失败。
 *   其他路径                      —— 404。
 *
 * 运行：node docs/deploy/m1/mock-gateway.mjs [port]
 */

import http from 'node:http'

const PORT = Number(process.argv[2] || process.env.MOCK_GATEWAY_PORT || 8899)
const HOST = process.env.MOCK_GATEWAY_HOST || '127.0.0.1'
let requestCount = 0

function sseHead(res) {
  res.writeHead(200, {
    'content-type': 'text/event-stream',
    'cache-control': 'no-cache',
    connection: 'keep-alive',
  })
}

function event(res, name, payload) {
  res.write(`event: ${name}\ndata: ${JSON.stringify(payload)}\n\n`)
}

function messageStart(res, model) {
  event(res, 'message_start', {
    type: 'message_start',
    message: {
      id: `msg_mock_${Date.now()}`,
      type: 'message',
      role: 'assistant',
      model,
      content: [],
      stop_reason: null,
      stop_sequence: null,
      usage: { input_tokens: 12, output_tokens: 1 },
    },
  })
}

function toolUse(res, model, name, input) {
  messageStart(res, model)
  event(res, 'content_block_start', {
    type: 'content_block_start',
    index: 0,
    content_block: { type: 'tool_use', id: `toolu_mock_${Date.now()}`, name, input: {} },
  })
  event(res, 'content_block_delta', {
    type: 'content_block_delta',
    index: 0,
    delta: { type: 'input_json_delta', partial_json: JSON.stringify(input) },
  })
  event(res, 'content_block_stop', { type: 'content_block_stop', index: 0 })
  event(res, 'message_delta', {
    type: 'message_delta',
    delta: { stop_reason: 'tool_use', stop_sequence: null },
    usage: { output_tokens: 18 },
  })
  event(res, 'message_stop', { type: 'message_stop' })
  res.end()
}

function textAnswer(res, model, text) {
  messageStart(res, model)
  event(res, 'content_block_start', {
    type: 'content_block_start',
    index: 0,
    content_block: { type: 'text', text: '' },
  })
  const parts = text.match(/[\s\S]{1,8}/g) || ['']
  for (const part of parts) {
    event(res, 'content_block_delta', {
      type: 'content_block_delta',
      index: 0,
      delta: { type: 'text_delta', text: part },
    })
  }
  event(res, 'content_block_stop', { type: 'content_block_stop', index: 0 })
  event(res, 'message_delta', {
    type: 'message_delta',
    delta: { stop_reason: 'end_turn', stop_sequence: null },
    usage: { output_tokens: 24 },
  })
  event(res, 'message_stop', { type: 'message_stop' })
  res.end()
}

function nonStreamingJson(res, model, content, stopReason) {
  res.writeHead(200, { 'content-type': 'application/json' })
  res.end(JSON.stringify({
    id: `msg_mock_${Date.now()}`,
    type: 'message',
    role: 'assistant',
    model,
    content,
    stop_reason: stopReason,
    stop_sequence: null,
    usage: { input_tokens: 12, output_tokens: 18 },
  }))
}

function pick(body) {
  const messages = Array.isArray(body.messages) ? body.messages : []
  const last = messages[messages.length - 1] || {}
  const lastContent = last.content
  const hasToolResult = Array.isArray(lastContent)
    ? lastContent.some((block) => block?.type === 'tool_result')
    : false
  const tools = Array.isArray(body.tools) ? body.tools : []
  const hasTemplatesTool = tools.some((tool) => tool?.name === 'study_list_templates')
  return { hasToolResult, hasTemplatesTool }
}

const server = http.createServer((req, res) => {
  const url = new URL(req.url || '/', 'http://127.0.0.1')

  if (req.method === 'POST' && url.pathname === '/v1/messages/count_tokens') {
    res.writeHead(200, { 'content-type': 'application/json' })
    res.end(JSON.stringify({ input_tokens: 12 }))
    return
  }

  if (req.method !== 'POST' || url.pathname !== '/v1/messages') {
    res.writeHead(404, { 'content-type': 'application/json' })
    res.end(JSON.stringify({ type: 'error', error: { type: 'not_found_error', message: 'not found' } }))
    return
  }

  let raw = ''
  req.on('data', (chunk) => { raw += chunk })
  req.on('end', () => {
    requestCount += 1
    let body = {}
    try { body = JSON.parse(raw) } catch { /* keep {} */ }
    const model = String(body.model || 'mock-model')
    const { hasToolResult, hasTemplatesTool } = pick(body)
    const streaming = body.stream !== false
    const tools = (Array.isArray(body.tools) ? body.tools : []).map((tool) => tool?.name).join(',')
    const willCallTool = !hasToolResult && hasTemplatesTool

    console.log(`[mock-gateway] req ${requestCount}: model=${model} stream=${streaming} lastRole=${body.messages?.at?.(-1)?.role ?? '?'} toolResult=${hasToolResult} tools=${tools} -> ${willCallTool ? 'tool_use study_list_templates' : 'text'}`)

    if (willCallTool) {
      if (streaming) toolUse(res, model, 'study_list_templates', {})
      else nonStreamingJson(res, model, [{ type: 'tool_use', id: 'toolu_mock', name: 'study_list_templates', input: {} }], 'tool_use')
      return
    }

    const text = '已为你查到当前可用的研学模板，请查看上方列表并告诉我你想先做哪个方案。'
    if (streaming) textAnswer(res, model, text)
    else nonStreamingJson(res, model, [{ type: 'text', text }], 'end_turn')
  })
})

server.listen(PORT, HOST, () => {
  console.log(`[mock-gateway] listening on http://${HOST}:${PORT} (Anthropic Messages stub, no paid calls)`)
})
