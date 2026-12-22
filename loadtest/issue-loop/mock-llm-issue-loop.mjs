/**
 * issue-loop 回归用的「模型 + 生图」替身。在 docs/deploy/m1/mock-llm.mjs 主流程之外，
 * 按用户消息里的场景暗号分流：
 *
 *   「场景-超宽条幅」  → generate_image（3:1 宽图）→ 读回 savedTo → study_register_asset
 *                        （带 targetRatio 7.14）→ 文本总结
 *   「场景-手册」      → study_generate_manual，manual 参数是【故意截断的双重编码 JSON】
 *                        （复刻 stress7 W1 失败形态：末尾缺 1-2 个 }）→ 验证服务端修复后一次成功
 *   「FAILTEST」       → generate_image，但生图端点对含 FAILTEST 的 prompt 返回 502 网关错误
 *                        → 工具失败 → 验证人话展示
 *   其他消息           → 走原主流程脚本（物料推荐 → 确认 → 生图 → 审核 → 交付）
 *
 * 运行：MOCK_LLM_HOST=0.0.0.0 node loadtest/issue-loop/mock-llm-issue-loop.mjs 8899
 */

import http from 'node:http'
import zlib from 'node:zlib'

const PORT = Number(process.argv[2] || process.env.MOCK_LLM_PORT || 8899)
const HOST = process.env.MOCK_LLM_HOST || '127.0.0.1'
let requestCount = 0
let imageGenerations = 0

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

function makePng(width, height, seed = 0) {
  const hash = [...seed].reduce((n, ch) => (n * 31 + ch.charCodeAt(0)) >>> 0, 7)
  const base = [40 + (hash % 160), 60 + ((hash >>> 8) % 150), 90 + ((hash >>> 16) % 120)]
  const raw = Buffer.alloc((width * 3 + 1) * height)
  let offset = 0
  for (let y = 0; y < height; y += 1) {
    raw[offset] = 0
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
  ihdr[8] = 8
  ihdr[9] = 2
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
    content_block: { type: 'tool_use', id: `toolu_mock_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`, name, input: {} },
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

// ---------------------------------------------------------------- 消息解析

function lastHumanText(messages) {
  for (let i = messages.length - 1; i >= 0; i -= 1) {
    const message = messages[i]
    if (message?.role !== 'user') continue
    const content = message.content
    const text = typeof content === 'string'
      ? content
      : Array.isArray(content)
        ? content.filter((block) => block?.type === 'text').map((block) => String(block.text ?? '')).join('\n')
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

/** 找出某个工具最近一次调用的 tool_result 文本（装它的 user 消息）。 */
function lastToolResultText(messages, toolName) {
  for (let i = messages.length - 1; i >= 0; i -= 1) {
    const message = messages[i]
    if (message?.role !== 'assistant' || !Array.isArray(message.content)) continue
    const uses = message.content.filter((block) => block?.type === 'tool_use' && block.name === toolName)
    if (uses.length === 0) continue
    const ids = new Set(uses.map((u) => u.id))
    for (let j = i + 1; j < messages.length; j += 1) {
      const reply = messages[j]
      if (reply?.role !== 'user' || !Array.isArray(reply.content)) continue
      for (const block of reply.content) {
        if (block?.type === 'tool_result' && ids.has(block.tool_use_id)) {
          const content = block.content
          if (typeof content === 'string') return content
          if (Array.isArray(content)) return content.map((c) => (c?.type === 'text' ? c.text : '')).join('\n')
        }
      }
    }
  }
  return ''
}

function toolResultFailed(messages, toolName) {
  for (let i = messages.length - 1; i >= 0; i -= 1) {
    const message = messages[i]
    if (message?.role !== 'assistant' || !Array.isArray(message.content)) continue
    const uses = message.content.filter((block) => block?.type === 'tool_use' && block.name === toolName)
    if (uses.length === 0) continue
    const ids = new Set(uses.map((u) => u.id))
    for (let j = i + 1; j < messages.length; j += 1) {
      const reply = messages[j]
      if (reply?.role !== 'user' || !Array.isArray(reply.content)) continue
      for (const block of reply.content) {
        if (block?.type === 'tool_result' && ids.has(block.tool_use_id)) return block.is_error === true
      }
    }
    return false
  }
  return false
}

// ---------------------------------------------------------------- 场景脚本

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

/**
 * 故意截断的手册 JSON（复刻 stress7 W1：模型把完整 manual 作为双重编码字符串发出，
 * 末尾缺 1-2 个闭合括号）。服务端 json-repair 修复后应一次通过校验。
 * 结构按 manual-schema 的顶层字段：meta + 若干章节，只截尾、不缺中间。
 */
function truncatedManualJson() {
  const manual = {
    meta: { title: '星空探索研学手册', subtitle: '星海中学初二年级', organization: '研学实践宝', dateRange: '2026-04-18', location: '市天文馆' },
    cover: { title: '星空探索研学手册', subtitle: '把星空装进课堂' },
    intro: { background: '星空探索主题研学面向初二年级。', overview: ['天象厅观影', '展厅任务'] },
    destinations: [{ name: '市天文馆', summary: '市天文馆拥有天象厅与科普展厅。', highlights: ['天象厅'] }],
    schedule: [{ day: '第1天', rows: [{ time: '09:00-10:00', content: '天象厅观影', place: '天象厅', lead: '王老师' }, { time: '10:00-11:30', content: '展厅探索', place: '科普展厅', lead: '李老师' }] }],
    daily: [{ day: '第1天', segments: [{ time: '09:00-10:00', content: '在天象厅完成观影并记录。', title: '观影' }] }],
    tasks: [{ id: 'T1', title: '任务卡一：认识星座', question: '你能认出三个星座吗？', steps: ['观影', '记录'] }],
    safety: { principles: ['听从带队老师指挥'], rules: ['不单独行动'] },
    packing: { required: ['水杯', '笔记本', '笔'] },
    evaluation: { selfCheck: [{ item: '我完成了任务卡' }] },
    appendix: { notes: '参考资料：天文馆导览图。' },
  }
  const full = JSON.stringify(manual)
  // 截掉末尾若干字符：最后值断尾 + 缺 1-2 个闭合括号，复刻 stress7 W1 的失败形态。
  // 修复后的服务端应把它修剪为完整 JSON（末尾章节被丢弃属预期）一次通过。
  return full.slice(0, full.length - 5)
}

function bannerScenario(messages) {
  const used = toolNamesUsed(messages)
  if (!used.has('generate_image')) {
    return {
      kind: 'tool', name: 'generate_image', stage: 'banner-generate',
      input: {
        prompt: '研学营横幅底图，宽横幅构图，「星空探索营」标题居中，深蓝星空渐变背景，两侧留出安全边距。横幅成品比例 50:7（约 7.14:1），位图按尽量宽的比例生成后由程序裁切。',
        aspect_ratio: '3:2',
      },
    }
  }
  if (!used.has('study_register_asset')) {
    const result = lastToolResultText(messages, 'generate_image')
    // dsh-image-gen 的 render 是自然语言：「It was also saved to the workspace as <path>.」
    const match = /saved to the workspace as ([^.\s]+\.(?:png|jpe?g))/i.exec(result)
      ?? /savedTo["'\s:]+(\/[^"'\s,}]+\.(?:png|jpe?g))/.exec(result)
    const savedTo = match ? match[1] : null
    if (!savedTo) {
      return { kind: 'text', stage: 'banner-no-savedto', text: `MOCK-DEBUG: generate_image 结果里没有 savedTo：${result.slice(0, 200)}` }
    }
    return {
      kind: 'tool', name: 'study_register_asset', stage: 'banner-register',
      input: { filePath: savedTo, name: '星空探索营-横幅', targetRatio: 7.14 },
    }
  }
  const failed = toolResultFailed(messages, 'study_register_asset')
  const result = lastToolResultText(messages, 'study_register_asset')
  if (failed || /失败|错误/.test(result.slice(0, 80))) {
    return { kind: 'text', stage: 'banner-failed', text: `登记失败了：${result.slice(0, 160)}。我如实告知：横幅还没有进入素材中心。` }
  }
  return {
    kind: 'text', stage: 'banner-done',
    text: `横幅已经登记进素材中心。如实说明：位图模型一次出不来 50:7 的超宽比例，底图生成后按内容带裁切到目标比例，印刷前请核对横幅上的文字是否完整。登记回执：${result.slice(0, 200)}`,
  }
}

function manualScenario(messages) {
  const used = toolNamesUsed(messages)
  const usedCount = [...toolNamesUsed(messages)].length
  if (!used.has('study_generate_manual')) {
    return {
      kind: 'tool', name: 'study_generate_manual', stage: 'manual-generate',
      input: { manual: truncatedManualJson(), filename: '星空探索研学手册' },
    }
  }
  const failed = toolResultFailed(messages, 'study_generate_manual')
  const result = lastToolResultText(messages, 'study_generate_manual')
  if (failed) {
    // 真实模型会反复重试——mock 只重试一次同样截断的载荷，验证服务端修复后不进入循环；
    // 若修复生效，第一次就已成功，不会走到这里。
    const failures = countToolUses(messages, 'study_generate_manual')
    if (failures < 3) {
      return {
        kind: 'tool', name: 'study_generate_manual', stage: `manual-retry-${failures}`,
        input: { manual: truncatedManualJson(), filename: '星空探索研学手册' },
      }
    }
    return { kind: 'text', stage: 'manual-gave-up', text: `手册生成连续失败 ${failures} 次，我停下来如实告知：手册没有生成。最近一次错误：${result.slice(0, 160)}` }
  }
  return { kind: 'text', stage: 'manual-done', text: `手册已经生成：${result.slice(0, 240)}` }
}

function countToolUses(messages, toolName) {
  let count = 0
  for (const message of messages) {
    if (message?.role !== 'assistant' || !Array.isArray(message.content)) continue
    for (const block of message.content) {
      if (block?.type === 'tool_use' && block.name === toolName) count += 1
    }
  }
  return count
}

function failtestScenario(messages) {
  const used = toolNamesUsed(messages)
  if (!used.has('generate_image')) {
    return {
      kind: 'tool', name: 'generate_image', stage: 'failtest-generate',
      input: { prompt: 'FAILTEST 海报画面，蓝色主题', aspect_ratio: '2:3' },
    }
  }
  const failed = toolResultFailed(messages, 'generate_image')
  const result = lastToolResultText(messages, 'generate_image')
  if (failed || /失败|错误|502|upstream/.test(result.slice(0, 200))) {
    return {
      kind: 'text', stage: 'failtest-reported',
      text: `这次生成失败了：模型服务暂时不可用，请稍后重试。你不需要知道内部细节；如果急用，可以换一个时间再试。`,
    }
  }
  return { kind: 'text', stage: 'failtest-unexpected-success', text: 'MOCK-DEBUG: FAILTEST 居然成功了，生图故障注入没生效。' }
}

function mainFlow(messages) {
  const used = toolNamesUsed(messages)
  const human = lastHumanText(messages)
  const confirmed = /我确认了策划方案和物料清单|确认物料清单/.test(human)
  const approved = /审核通过|可以交付/.test(human)

  if (approved) {
    return {
      kind: 'text', stage: 'delivered',
      text: '已确认交付。主视觉和物料清单都已保存在项目里，可以在右侧「设计成果」下载图片；海报与胸牌的印刷文件会按物料尺寸排版后交付。',
    }
  }
  if (!used.has('study_list_materials')) {
    return { kind: 'tool', name: 'study_list_materials', input: {}, stage: 'list-materials' }
  }
  if (!confirmed) {
    return {
      kind: 'text', stage: 'recommend',
      text: '根据你的方案，我建议准备宣传海报 20 张、胸牌/工作证 200 个和小队旗 6 面。物料清单如下：\n\n- 宣传海报 ×20（600 × 900 mm）\n- 胸牌/工作证 ×200（90 × 120 mm）\n- 队旗/营旗 ×6（1500 × 1000 mm）\n\n如果没问题，请回复「我确认了策划方案和物料清单」。',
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
    kind: 'text', stage: 'review',
    text: '主视觉已经生成，并陈列在右侧的「设计成果」展台。请检查文字、构图和留白；确认无误后点「审核通过」。',
  }
}

/** 会话里第一条人类消息——场景暗号在这里，后续轮次沿用同一场景。 */
function firstHumanText(messages) {
  for (const message of messages) {
    if (message?.role !== 'user') continue
    const content = message.content
    const text = typeof content === 'string'
      ? content
      : Array.isArray(content)
        ? content.filter((block) => block?.type === 'text').map((block) => String(block.text ?? '')).join('\n')
        : ''
    if (text.trim()) return text
  }
  return ''
}

function chooseAction(messages) {
  const opener = firstHumanText(messages)
  if (/场景-超宽条幅/.test(opener)) return bannerScenario(messages)
  if (/场景-手册/.test(opener)) return manualScenario(messages)
  if (/场景-失败展示/.test(opener)) return failtestScenario(messages)
  return mainFlow(messages)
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

  // 生图调用计数（场景脚本断言用）：只计数，不含请求内容。
  if (req.method === 'GET' && url.pathname === '/mock-stats') {
    res.writeHead(200, { 'content-type': 'application/json' })
    res.end(JSON.stringify({ imageGenerations }))
    return
  }

  // OpenAI 兼容生图；prompt 含 FAILTEST 时注入网关式故障（502 + 机器码），验证人话展示链路
  if (req.method === 'POST' && (url.pathname === '/v1/images/generations' || url.pathname === '/v1/images/edits')) {
    requestCount += 1
    imageGenerations += 1
    const body = await readBody(req)
    if (/FAILTEST/.test(String(body?.prompt ?? ''))) {
      console.log(`[mock-llm] req ${requestCount}: image FAILTEST -> injected 502`)
      res.writeHead(502, { 'content-type': 'application/json' })
      res.end(JSON.stringify({
        error: {
          message: '[YX:upstream_error] {"code":"yanxue_gateway_error","type":"upstream_error","message":"upstream provider returned 503","request_id":"req_mock_failtest_001"}',
          type: 'upstream_error',
          code: 'yanxue_gateway_error',
        },
      }))
      return
    }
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

  console.log(`[mock-llm] req ${requestCount}: model=${model} stream=${streaming} -> ${action.kind}:${action.stage}${action.kind === 'tool' ? ` (${action.name})` : ''}`)

  if (action.kind === 'tool') {
    if (streaming) toolUse(res, model, action.name, action.input)
    else nonStreamingJson(res, model, [{ type: 'tool_use', id: 'toolu_mock', name: action.name, input: action.input }], 'tool_use')
    return
  }

  if (streaming) textAnswer(res, model, action.text)
  else nonStreamingJson(res, model, [{ type: 'text', text: action.text }], 'end_turn')
})

server.listen(PORT, HOST, () => {
  console.log(`[mock-llm] issue-loop listening on http://${HOST}:${PORT} (scenarios + main flow, no paid calls)`)
})
