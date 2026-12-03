/**
 * M1 compose / E2E 用的「模型 + 生图」替身（mock-llm）。
 *
 * 一个进程同时提供两套协议，实例只需把它当成网关：
 *
 *   POST /v1/messages             Anthropic Messages（SSE）——按研学流程分阶段返回工具调用
 *   POST /v1/messages/count_tokens 计数预检
 *   POST /v1/images/generations   OpenAI 兼容生图 —— 返回 data[0].b64_json（本地合成的 PNG）
 *   POST /v1/images/edits         OpenAI 兼容改图 —— 同样返回一张本地 PNG
 *   GET  /health                  存活
 *
 * 对话脚本（按会话里已出现过的工具名推进，不依赖真实模型）：
 *   用户提需求            → study_list_materials
 *   工具结果回来          → 文本：推荐物料，请用户确认
 *   用户确认物料清单      → study_create_project → study_list_templates → study_fill_template
 *                          → generate_image → 文本：请审核
 *   用户审核通过          → 文本：已交付
 *
 * 不访问任何外网、不产生任何费用。日志逐条记录决策，供 E2E 断言。
 *
 * 运行：MOCK_LLM_HOST=0.0.0.0 node docs/deploy/m1/mock-llm.mjs 8899
 */

import http from 'node:http'
import zlib from 'node:zlib'

const PORT = Number(process.argv[2] || process.env.MOCK_LLM_PORT || 8899)
const HOST = process.env.MOCK_LLM_HOST || '127.0.0.1'
let requestCount = 0

// ---------------------------------------------------------------- 本地 PNG

const CRC_TABLE = (() => {
  const table = new Int32Array(256)
  for (let n = 0; n < 256; n += 1) {
    let c = n
    for (let k = 0; k < 8; k += 1) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1
    table[n] = c
  }
  return table
})()

function crc32(buffer) {
  let c = -1
  for (const byte of buffer) c = CRC_TABLE[(c ^ byte) & 0xff] ^ (c >>> 8)
  return (c ^ -1) >>> 0
}

function chunk(type, data) {
  const length = Buffer.alloc(4)
  length.writeUInt32BE(data.length)
  const typeAndData = Buffer.concat([Buffer.from(type, 'ascii'), data])
  const crc = Buffer.alloc(4)
  crc.writeUInt32BE(crc32(typeAndData))
  return Buffer.concat([length, typeAndData, crc])
}

/** 合成一张带渐变色块的 RGB PNG；尺寸只用于验证链路，不追求视觉质量。 */
function makePng(width, height, seed = 0) {
  const hash = [...seed].reduce((n, ch) => (n * 31 + ch.charCodeAt(0)) >>> 0, 7)
  const base = [40 + (hash % 160), 60 + ((hash >>> 8) % 150), 90 + ((hash >>> 16) % 120)]
  const raw = Buffer.alloc((width * 3 + 1) * height)
  let offset = 0
  for (let y = 0; y < height; y += 1) {
    raw[offset] = 0 // filter: none
    offset += 1
    for (let x = 0; x < width; x += 1) {
      const wave = Math.sin((x / width) * Math.PI * 2 + (y / height) * Math.PI) * 24
      const band = Math.floor((x * 6) / width) % 2 === 0 ? 18 : -12
      raw[offset] = Math.max(0, Math.min(255, base[0] + wave + band))
      raw[offset + 1] = Math.max(0, Math.min(255, base[1] + wave * 0.6 + band))
      raw[offset + 2] = Math.max(0, Math.min(255, base[2] - wave * 0.4))
      offset += 3
    }
  }
  const ihdr = Buffer.alloc(13)
  ihdr.writeUInt32BE(width, 0)
  ihdr.writeUInt32BE(height, 4)
  ihdr[8] = 8 // bit depth
  ihdr[9] = 2 // color type: truecolor
  ihdr[10] = 0
  ihdr[11] = 0
  ihdr[12] = 0
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', ihdr),
    chunk('IDAT', zlib.deflateSync(raw, { level: 6 })),
    chunk('IEND', Buffer.alloc(0)),
  ])
}

function imagePayload(body) {
  const size = typeof body?.size === 'string' ? /^(\d+)x(\d+)$/.exec(body.size) : null
  let width = size ? Number(size[1]) : 1024
  let height = size ? Number(size[2]) : 1024
  const longest = Math.max(width, height)
  if (longest > 768) {
    const scale = 768 / longest
    width = Math.max(1, Math.round(width * scale))
    height = Math.max(1, Math.round(height * scale))
  }
  const png = makePng(width, height, String(body?.prompt ?? 'mock'))
  return {
    created: Math.floor(Date.now() / 1000),
    data: [{ b64_json: png.toString('base64'), revised_prompt: String(body?.prompt ?? '') }],
    mock: true,
    size: `${width}x${height}`,
  }
}

// ---------------------------------------------------------------- Anthropic SSE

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

// ---------------------------------------------------------------- 对话脚本

const SYSTEM_TEXT_LIKE = new Set(['text'])

/** 最后一条「人说的话」——跳过 tool_result 装载的 user 消息。 */
function lastHumanText(messages) {
  for (let i = messages.length - 1; i >= 0; i -= 1) {
    const message = messages[i]
    if (message?.role !== 'user') continue
    const content = message.content
    const text = typeof content === 'string'
      ? content
      : Array.isArray(content)
        ? content.filter((block) => SYSTEM_TEXT_LIKE.has(block?.type)).map((block) => String(block.text ?? '')).join('\n')
        : ''
    if (text.trim()) return text
  }
  return ''
}

function toolNamesUsed(messages) {
  const names = new Set()
  for (const message of messages) {
    if (message?.role !== 'assistant' || !Array.isArray(message.content)) continue
    for (const block of message.content) {
      if (block?.type === 'tool_use' && typeof block.name === 'string') names.add(block.name)
    }
  }
  return names
}

const CREATE_PROJECT = {
  name: '星海中学星空探索研学',
  school: '星海中学',
  theme: '星空探索',
  activityDate: '2026-04-18',
  location: '市天文馆',
  audience: '初中二年级学生',
  headcount: 200,
  materials: [
    { materialId: 'poster', quantity: 20 },
    { materialId: 'badge', quantity: 200 },
    { materialId: 'flag', quantity: 6 },
  ],
}

const FILL_TEMPLATE = {
  templateId: 'tpl_seed_science-poster',
  textSlots: { title: '星空探索营', subtitle: '2026 春季研学' },
  prompt: '深蓝夜空与暖黄色星点，几何色块围绕中央标题区，画面干净',
}

const GENERATE_PROMPT = [
  '为宣传海报设计一张研学活动物料画面（实际印刷尺寸 600 × 900 mm，竖版 2:3）。',
  '主题：星空探索；风格：科技展览。',
  '画面中需要出现的文字：主标题「星空探索营」、副标题「2026 春季研学」。',
  '深蓝夜空与暖黄色星点，几何色块围绕中央标题区，上方标题区安静，下方留出时间地点。',
].join('\n')

function chooseAction(messages) {
  const used = toolNamesUsed(messages)
  const human = lastHumanText(messages)
  const confirmed = /我确认了策划方案和物料清单|确认物料清单/.test(human)
  const approved = /审核通过|可以交付/.test(human)

  // 审核通过来自成果展台，可能发生在任意一轮；先于物料确认判断。
  if (approved) {
    return {
      kind: 'text',
      stage: 'delivered',
      text: '已确认交付。主视觉和物料清单都已保存在项目里，可以在右侧「设计成果」下载图片；海报与胸牌的印刷文件会按物料尺寸排版后交付。',
    }
  }

  if (!used.has('study_list_materials')) {
    return { kind: 'tool', name: 'study_list_materials', input: {}, stage: 'list-materials' }
  }
  if (!confirmed) {
    return {
      kind: 'text',
      stage: 'recommend',
      text: '根据你的方案，我建议准备宣传海报 20 张、胸牌/工作证 200 个和小队旗 6 面，既能覆盖全体学员，也方便分组带队。物料清单如下：\n\n- 宣传海报 ×20（600 × 900 mm）\n- 胸牌/工作证 ×200（90 × 120 mm）\n- 队旗/营旗 ×6（1500 × 1000 mm）\n\n如果没问题，请回复「我确认了策划方案和物料清单」，我就把物料清单记入项目并开始生成主视觉。',
    }
  }
  if (!used.has('study_create_project')) {
    return { kind: 'tool', name: 'study_create_project', input: CREATE_PROJECT, stage: 'create-project' }
  }
  if (!used.has('study_list_templates')) {
    return { kind: 'tool', name: 'study_list_templates', input: { material: 'poster' }, stage: 'list-templates' }
  }
  if (!used.has('study_fill_template')) {
    return { kind: 'tool', name: 'study_fill_template', input: FILL_TEMPLATE, stage: 'fill-template' }
  }
  if (!used.has('generate_image')) {
    return { kind: 'tool', name: 'generate_image', input: { prompt: GENERATE_PROMPT, aspect_ratio: '2:3' }, stage: 'generate-image' }
  }
  return {
    kind: 'text',
    stage: 'review',
    text: '主视觉已经生成，并陈列在右侧的「设计成果」展台。请检查文字、构图和留白；确认无误后点「审核通过」，需要调整就点「退回修改」。',
  }
}

// ---------------------------------------------------------------- HTTP

function readBody(req) {
  return new Promise((resolve) => {
    let raw = ''
    req.on('data', (chunk) => { raw += chunk })
    req.on('end', () => {
      try { resolve(raw ? JSON.parse(raw) : {}) } catch { resolve({}) }
    })
    req.on('error', () => resolve({}))
  })
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url || '/', 'http://127.0.0.1')

  if (req.method === 'GET' && url.pathname === '/health') {
    res.writeHead(200, { 'content-type': 'application/json' })
    res.end(JSON.stringify({ ok: true, mock: true, requests: requestCount }))
    return
  }

  // OpenAI 兼容生图
  if (req.method === 'POST' && (url.pathname === '/v1/images/generations' || url.pathname === '/v1/images/edits')) {
    requestCount += 1
    const body = await readBody(req)
    const payload = imagePayload(body)
    console.log(`[mock-llm] req ${requestCount}: image ${url.pathname} size=${payload.size} prompt=${String(body?.prompt ?? '').slice(0, 40)}`)
    res.writeHead(200, { 'content-type': 'application/json' })
    res.end(JSON.stringify(payload))
    return
  }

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

  const body = await readBody(req)
  requestCount += 1
  const model = String(body.model || 'mock-model')
  const messages = Array.isArray(body.messages) ? body.messages : []
  const action = chooseAction(messages)
  const streaming = body.stream !== false
  const tools = (Array.isArray(body.tools) ? body.tools : []).map((tool) => tool?.name).join(',')

  console.log(`[mock-llm] req ${requestCount}: model=${model} stream=${streaming} tools=${tools} -> ${action.kind}:${action.stage}${action.kind === 'tool' ? ` (${action.name})` : ''}`)

  if (action.kind === 'tool') {
    if (streaming) toolUse(res, model, action.name, action.input)
    else nonStreamingJson(res, model, [{ type: 'tool_use', id: 'toolu_mock', name: action.name, input: action.input }], 'tool_use')
    return
  }

  if (streaming) textAnswer(res, model, action.text)
  else nonStreamingJson(res, model, [{ type: 'text', text: action.text }], 'end_turn')
})

server.listen(PORT, HOST, () => {
  console.log(`[mock-llm] listening on http://${HOST}:${PORT} (Anthropic Messages + OpenAI images, no paid calls)`)
})
