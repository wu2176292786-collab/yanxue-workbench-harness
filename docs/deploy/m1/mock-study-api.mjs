/**
 * M1 容器验证用的研学后端替身。
 *
 * 覆盖研学前置页首屏会读的只读端点，避免客户端轮询打出 404 噪音：
 *   GET /api/templates          —— TemplateRecord 列表（工具调用用）
 *   GET /api/workspace          —— 工作区状态（无项目）
 *   GET /api/project-sessions   —— 项目→会话关联（空）
 *   GET /api/projects           —— 项目列表（空；GET workspace 会拉一次）
 *   GET /api/materials          —— 物料目录（空列表，页面按 id 查表）
 *   GET /api/health             —— 存活
 *
 * 只为容器内端到端验证服务，不替代真实研学后端，也不产生任何外部调用。
 * 运行：MOCK_STUDY_HOST=0.0.0.0 node docs/deploy/m1/mock-study-api.mjs 8902
 */

import http from 'node:http'

const PORT = Number(process.argv[2] || process.env.MOCK_STUDY_PORT || 8902)
const HOST = process.env.MOCK_STUDY_HOST || '127.0.0.1'

const templates = [
  { id: 'tpl_seed_camp-badge', title: '星空营学员证', materialId: 'badge', theme: '冬夏令营', style: '多巴胺几何' },
  { id: 'tpl_seed_ai-lab', title: 'AI 未来实验室', materialId: 'backdrop', theme: '科技研学', style: '科技展览' },
  { id: 'tpl_seed_field-note', title: '野外科考手册', materialId: 'manual', theme: '自然研学', style: '手账' },
  { id: 'tpl_seed_certificate', title: '研学结营证书', materialId: 'certificate', theme: '综合实践', style: '典雅' },
  { id: 'tpl_seed_team-flag', title: '小队旗', materialId: 'flag', theme: '户外拓展', style: '活力' },
].map((template, index) => ({
  ...template,
  compositionNotes: `mock 模板 ${index + 1}`,
  textSlots: [
    { key: 'title', label: '主标题', defaultText: template.title, maxChars: 18 },
    { key: 'subtitle', label: '副标题', defaultText: '研学实践活动', maxChars: 24 },
  ],
  origin: 'seed',
}))

const server = http.createServer((req, res) => {
  const url = new URL(req.url || '/', 'http://127.0.0.1')
  if (req.method === 'GET' && url.pathname === '/api/templates') {
    res.writeHead(200, { 'content-type': 'application/json' })
    res.end(JSON.stringify({ templates, total: templates.length }))
    return
  }
  if (req.method === 'GET' && url.pathname === '/api/workspace') {
    res.writeHead(200, { 'content-type': 'application/json' })
    res.end(JSON.stringify({ projectId: null, links: {} }))
    return
  }
  if (req.method === 'GET' && url.pathname === '/api/project-sessions') {
    res.writeHead(200, { 'content-type': 'application/json' })
    res.end(JSON.stringify({ links: {} }))
    return
  }
  if (req.method === 'GET' && url.pathname === '/api/projects') {
    // GET workspace 找不到本地项目时会拉一次项目列表；空列表即可。
    res.writeHead(200, { 'content-type': 'application/json' })
    res.end(JSON.stringify({ projects: [], total: 0 }))
    return
  }
  if (req.method === 'GET' && url.pathname === '/api/materials') {
    res.writeHead(200, { 'content-type': 'application/json' })
    res.end(JSON.stringify({ materials: [] }))
    return
  }
  if (req.method === 'GET' && url.pathname === '/api/health') {
    res.writeHead(200, { 'content-type': 'application/json' })
    res.end(JSON.stringify({ ok: true, mock: true }))
    return
  }
  res.writeHead(404, { 'content-type': 'application/json' })
  res.end(JSON.stringify({ error: { message: 'not found' } }))
})

server.listen(PORT, HOST, () => {
  console.log(`[mock-study-api] listening on http://${HOST}:${PORT} (${templates.length} templates)`)
})
