/**
 * M1 容器验证用的研学后端替身。
 *
 * 覆盖 study-lite 研学流程会读写的端点，避免客户端轮询打出 404 噪音，并让
 * 「物料确认 → 建项目 → 查模板 → 填模板」这条链在不连接真实后端时也能跑完：
 *
 *   GET  /api/materials              —— 物料目录（8 种常用物料）
 *   GET  /api/templates              —— 模板列表（支持 material/theme/limit）
 *   GET  /api/templates/:id          —— 模板详情（含 textSlots）
 *   POST /api/templates/:id/fill     —— 展开提示词包（不生图、不建任务）
 *   GET  /api/projects               —— 项目列表
 *   POST /api/projects               —— 创建项目（内存）
 *   GET  /api/projects/:id           —— 项目详情 + 物料行
 *   POST /api/projects/:id/materials —— 写入物料行
 *   GET  /api/workspace              —— 工作区状态（无项目）
 *   GET  /api/project-sessions       —— 项目→会话关联（空）
 *   GET  /api/health                 —— 存活
 *
 * 只为容器内端到端验证服务，不替代真实研学后端，也不产生任何外部调用。
 * 数据只存在进程内存里，重启即清空（E2E 每次从干净状态开始）。
 *
 * 运行：MOCK_STUDY_HOST=0.0.0.0 node docs/deploy/m1/mock-study-api.mjs 8902
 */

import http from 'node:http'

const PORT = Number(process.argv[2] || process.env.MOCK_STUDY_PORT || 8902)
const HOST = process.env.MOCK_STUDY_HOST || '127.0.0.1'

/** Print-truth material table (ids mirror study-mock/server/src/materials.ts). */
const MATERIALS = {
  banner: {
    id: 'banner', name: '研学条幅', aspectLabel: '4:1',
    physicalMm: { width: 4000, height: 1000 },
    safeZone: { x: 0.12, y: 0.18, width: 0.76, height: 0.64 },
    negativeSpaceHint: 'center band calm for one large slogan line; keep energy at the two ends',
  },
  poster: {
    id: 'poster', name: '宣传海报', aspectLabel: '2:3',
    physicalMm: { width: 600, height: 900 },
    safeZone: { x: 0.08, y: 0.06, width: 0.84, height: 0.88 },
    negativeSpaceHint: 'upper third calm for title, bottom band calm for org/date block',
  },
  backdrop: {
    id: 'backdrop', name: '活动背景板', aspectLabel: '2:1',
    physicalMm: { width: 6000, height: 3000 },
    safeZone: { x: 0.1, y: 0.12, width: 0.8, height: 0.66 },
    negativeSpaceHint: 'center-upper area calm for event title; bottom third calm (people stand in front of it)',
  },
  flag: {
    id: 'flag', name: '队旗/营旗', aspectLabel: '3:2',
    physicalMm: { width: 1500, height: 1000 },
    safeZone: { x: 0.18, y: 0.22, width: 0.64, height: 0.56 },
    negativeSpaceHint: 'center emblem area calm; left edge near the pole sleeve must stay simple',
  },
  badge: {
    id: 'badge', name: '胸牌/工作证', aspectLabel: '3:4',
    physicalMm: { width: 90, height: 120 },
    safeZone: { x: 0.1, y: 0.3, width: 0.8, height: 0.6 },
    negativeSpaceHint: 'top strip calm for event name, middle calm for large name text',
  },
  handbook: {
    id: 'handbook', name: '研学手册', aspectLabel: 'A4',
    physicalMm: { width: 210, height: 297 },
    safeZone: { x: 0.1, y: 0.08, width: 0.8, height: 0.84 },
    negativeSpaceHint: 'cover title block calm; leave the lower third quiet for the org mark',
  },
  certificate: {
    id: 'certificate', name: '结营证书', aspectLabel: 'A4',
    physicalMm: { width: 297, height: 210 },
    safeZone: { x: 0.1, y: 0.14, width: 0.8, height: 0.72 },
    negativeSpaceHint: 'center calm for the recipient name; frame decorations stay near the edges',
  },
  sign: {
    id: 'sign', name: '手举牌', aspectLabel: '4:3',
    physicalMm: { width: 400, height: 300 },
    safeZone: { x: 0.1, y: 0.15, width: 0.8, height: 0.62 },
    negativeSpaceHint: 'center calm for one short punchy line; lower edge clear for hands holding the board',
  },
}

const CHANNEL_ASPECT = {
  '4:1': '21:9', '2:3': '2:3', '2:1': '16:9', '3:2': '3:2',
  '3:4': '3:4', 'A4': '2:3', '4:3': '4:3', '1:1': '1:1',
}

const templateSeeds = [
  {
    id: 'tpl_seed_camp-badge', title: '星空营学员证', materialId: 'badge', theme: '星空探索', style: '多巴胺几何',
    compositionNotes: '中心留出一块安静的姓名区，几何色块围绕四周',
    textSlots: [
      { key: 'title', label: '活动名称', defaultText: '星空探索营', maxChars: 12 },
      { key: 'subtitle', label: '副标题', defaultText: '研学实践活动', maxChars: 16 },
      { key: 'org', label: '主办方', defaultText: '星海中学', maxChars: 12 },
    ],
  },
  {
    id: 'tpl_seed_team-flag', title: '小队旗', materialId: 'flag', theme: '户外拓展', style: '活力插画',
    compositionNotes: '中心放队徽，旗杆一侧留白',
    textSlots: [
      { key: 'title', label: '队名', defaultText: '追光小队', maxChars: 10 },
      { key: 'subtitle', label: '口号', defaultText: '一起向未来', maxChars: 14 },
    ],
  },
  {
    id: 'tpl_seed_certificate', title: '研学结营证书', materialId: 'certificate', theme: '综合实践', style: '典雅',
    compositionNotes: '横向排版，姓名居中，边框装饰克制',
    textSlots: [
      { key: 'title', label: '证书标题', defaultText: '研学实践证书', maxChars: 12 },
      { key: 'org', label: '颁发单位', defaultText: '星海中学', maxChars: 12 },
    ],
  },
  {
    id: 'tpl_seed_science-poster', title: '科技研学海报', materialId: 'poster', theme: '科技研学', style: '科技展览',
    compositionNotes: '上方标题区安静，下方放时间地点',
    textSlots: [
      { key: 'title', label: '主标题', defaultText: 'AI 未来实验室', maxChars: 14 },
      { key: 'subtitle', label: '副标题', defaultText: '一日研学营', maxChars: 16 },
    ],
  },
  {
    id: 'tpl_seed_field-handbook', title: '野外科考手册', materialId: 'handbook', theme: '自然研学', style: '手账',
    compositionNotes: '封面标题居中偏上，底部留主办方标识位',
    textSlots: [
      { key: 'title', label: '手册名称', defaultText: '野外科考手册', maxChars: 12 },
      { key: 'org', label: '主办方', defaultText: '星海中学', maxChars: 12 },
    ],
  },
]

const templates = templateSeeds.map((template, index) => ({
  ...template,
  origin: 'seed',
  compositionNotes: template.compositionNotes || `mock 模板 ${index + 1}`,
}))

/** In-memory project store: E2E runs start clean every time. */
const projects = new Map()
let projectSeq = 0

function json(res, status, body) {
  res.writeHead(status, { 'content-type': 'application/json; charset=utf-8' })
  res.end(JSON.stringify(body))
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    let raw = ''
    req.on('data', (chunk) => { raw += chunk })
    req.on('end', () => {
      if (!raw) return resolve({})
      try { resolve(JSON.parse(raw)) } catch (error) { reject(error) }
    })
    req.on('error', reject)
  })
}

function buildPromptPackage(template, values, supplement) {
  const material = MATERIALS[template.materialId]
  const aspectRatio = CHANNEL_ASPECT[material.aspectLabel] || '1:1'
  const copy = template.textSlots
    .map((slot) => {
      const supplied = typeof values[slot.key] === 'string' ? values[slot.key].trim() : ''
      const value = (supplied || slot.defaultText).slice(0, slot.maxChars)
      return { key: slot.key, label: slot.label, value }
    })
    .filter((item) => item.value)
  const textLine = copy.length
    ? `画面中需要出现的文字（请逐字准确渲染，不要增删改字）：${copy.map((item) => `${item.label}「${item.value}」`).join('；')}。`
    : '画面中不要出现任何文字。'
  const prompt = [
    `为${material.name}设计一张研学活动物料画面（实际印刷尺寸 ${material.physicalMm.width} × ${material.physicalMm.height} mm，印刷画幅 ${material.aspectLabel}）。`,
    `主题方向：${template.theme}。`,
    `视觉风格：${template.style}。`,
    `构图约束：${template.compositionNotes}。`,
    `留白要求：${material.negativeSpaceHint}。`,
    textLine,
    ...(supplement ? [`补充要求：${supplement}。`] : []),
    `画幅要求：按 ${aspectRatio} 生成；文字放在画面中央安全区内。`,
  ].join('\n')

  return {
    promptPackage: {
      templateId: template.id,
      title: template.title,
      materialId: template.materialId,
      material: {
        id: material.id,
        name: material.name,
        aspectLabel: material.aspectLabel,
        physicalMm: material.physicalMm,
        bleedMm: 3,
        safeZone: material.safeZone,
        negativeSpaceHint: material.negativeSpaceHint,
      },
      prompt,
      negativePrompt: '错别字、乱码、水印、过度装饰边框、拉伸变形',
      aspectRatio,
      printSizeMm: material.physicalMm,
      copy,
      notes: ['生成图只作为主视觉底图，成品按印刷尺寸排版。', '所有文字需人工校对。'],
      imageGenArgs: { prompt, aspect_ratio: aspectRatio },
    },
    guidance: '把 promptPackage.imageGenArgs 传给 dsh-image-gen 的 generate_image 工具。',
  }
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url || '/', 'http://127.0.0.1')
  const path = url.pathname

  try {
    if (req.method === 'GET' && path === '/api/health') return json(res, 200, { ok: true, mock: true })

    if (req.method === 'GET' && path === '/api/materials') {
      return json(res, 200, { materials: Object.values(MATERIALS) })
    }

    if (req.method === 'GET' && path === '/api/templates') {
      const material = url.searchParams.get('material')
      const theme = url.searchParams.get('theme')
      const limit = Number(url.searchParams.get('limit') || 50)
      const list = templates.filter((t) => (!material || t.materialId === material) && (!theme || t.theme === theme))
      return json(res, 200, { templates: list.slice(0, Number.isFinite(limit) ? limit : 50), total: list.length })
    }

    const templateDetail = /^\/api\/templates\/([^/]+)$/.exec(path)
    if (req.method === 'GET' && templateDetail) {
      const template = templates.find((t) => t.id === decodeURIComponent(templateDetail[1]))
      if (!template) return json(res, 404, { error: 'template_not_found', message: '找不到模板' })
      return json(res, 200, { template })
    }

    const templateFill = /^\/api\/templates\/([^/]+)\/fill$/.exec(path)
    if (req.method === 'POST' && templateFill) {
      const template = templates.find((t) => t.id === decodeURIComponent(templateFill[1]))
      if (!template) return json(res, 404, { error: 'template_not_found', message: '找不到模板' })
      const body = await readBody(req)
      const values = body && typeof body.textSlots === 'object' && body.textSlots ? body.textSlots : {}
      const known = new Set(template.textSlots.map((slot) => slot.key))
      const unknown = Object.keys(values).filter((key) => !known.has(key))
      if (unknown.length) {
        return json(res, 400, { error: 'unknown_text_slot', message: `模板没有槽位「${unknown.join('、')}」` })
      }
      return json(res, 200, buildPromptPackage(template, values, typeof body.prompt === 'string' ? body.prompt.trim() : ''))
    }

    if (req.method === 'GET' && path === '/api/projects') {
      const list = [...projects.values()].map((p) => ({
        projectId: p.project.projectId,
        name: p.project.name,
        school: p.project.school,
        theme: p.project.theme,
        status: p.project.status,
        materialCounts: { total: p.materials.reduce((n, row) => n + row.quantity, 0) },
      }))
      return json(res, 200, { projects: list, total: list.length })
    }

    if (req.method === 'POST' && path === '/api/projects') {
      const body = await readBody(req)
      projectSeq += 1
      const projectId = `proj_mock_${projectSeq}`
      const project = {
        projectId,
        name: String(body.name || '未命名项目'),
        school: body.school ?? null,
        theme: body.theme ?? null,
        activityDate: body.activityDate ?? null,
        location: body.location ?? null,
        audience: body.audience ?? null,
        headcount: typeof body.headcount === 'number' ? body.headcount : null,
        status: 'draft',
      }
      projects.set(projectId, { project, materials: [] })
      return json(res, 201, { project })
    }

    const projectDetail = /^\/api\/projects\/([^/]+)$/.exec(path)
    if (req.method === 'GET' && projectDetail) {
      const record = projects.get(decodeURIComponent(projectDetail[1]))
      if (!record) return json(res, 404, { error: 'project_not_found', message: '找不到项目' })
      return json(res, 200, record)
    }

    const projectMaterials = /^\/api\/projects\/([^/]+)\/materials$/.exec(path)
    if (req.method === 'POST' && projectMaterials) {
      const record = projects.get(decodeURIComponent(projectMaterials[1]))
      if (!record) return json(res, 404, { error: 'project_not_found', message: '找不到项目' })
      const body = await readBody(req)
      const rows = Array.isArray(body.materials) ? body.materials : []
      for (const row of rows) {
        const material = MATERIALS[row.materialId]
        if (!material) return json(res, 400, { error: 'unknown_material', message: `未知物料 ${row.materialId}` })
        record.materials.push({
          id: `pm_${record.materials.length + 1}`,
          materialId: row.materialId,
          quantity: Number(row.quantity) || 1,
          specs: row.specs ?? {},
          status: 'planned',
        })
      }
      return json(res, 201, { materials: record.materials })
    }

    if (req.method === 'GET' && path === '/api/workspace') return json(res, 200, { projectId: null, links: {} })
    if (req.method === 'GET' && path === '/api/project-sessions') return json(res, 200, { links: {} })

    return json(res, 404, { error: 'not_found', message: `not found: ${req.method} ${path}` })
  } catch (error) {
    return json(res, 400, { error: 'bad_request', message: String(error?.message ?? error) })
  }
})

server.listen(PORT, HOST, () => {
  console.log(`[mock-study-api] listening on http://${HOST}:${PORT} (${templates.length} templates, ${Object.keys(MATERIALS).length} materials)`)
})
