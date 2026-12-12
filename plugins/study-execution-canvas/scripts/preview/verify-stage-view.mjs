/**
 * 执行画布第一阶段改版的视觉验证（2026-12-11）。
 *
 * 渲染真实会话录制（tests/fixtures/winter-ski-session.jsonl），断言画布文案，
 * 并把三种状态的截图写到 docs/deploy/evidence-exec-canvas-stage-view/：
 *   01-collapsed.png   默认视图——只有六个阶段节点（用户点收起生成设计后）
 *   02-expanded.png    展开「生成设计」——合并后的工具/物料/人工节点
 *   03-failed.png      阶段失败时——失败阶段节点一句人话原因
 *
 * Run: node scripts/preview/build.mjs && node scripts/preview/verify-stage-view.mjs
 */
import { createServer } from 'node:http'
import { createRequire } from 'node:module'
import { readFile, mkdir } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import { dirname, extname, join, resolve } from 'node:path'

const require = createRequire(import.meta.url)
function loadPlaywright() {
  try { return require('playwright') } catch {
    return require('/Users/wuliang/.npm-global/lib/node_modules/@playwright/cli/node_modules/playwright')
  }
}

const here = dirname(fileURLToPath(import.meta.url))
const repo = resolve(here, '../../../..')
const shots = join(repo, 'docs/deploy/evidence-exec-canvas-stage-view')
const fixture = join(here, '../../tests/fixtures/winter-ski-session.jsonl')
const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8' }
// 与 preview.tsx 的 TASK_META 一致：mock 图按任务尺寸返回，质量检查不会误报比例。
const TASK_SIZES = {
  t_2c3b87312bd64feb8ef2: [1024, 1536], t_9becd4895b8e4393a50d: [1024, 1536],
  t_74a68c2966334bcbb03e: [2118, 742], t_c876312dd119459e8072: [1024, 1536],
  t_011ff2baadd746f6a412: [1240, 1754], t_67fc179d711b4d979ad0: [1536, 1024], t_8ebbbe8f64aa4e308b74: [1754, 1240],
}

const svgImage = (w, h) => `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}" viewBox="0 0 ${w} ${h}"><rect width="${w}" height="${h}" fill="#dfe9f3"/><rect x="${w * 0.1}" y="${h * 0.1}" width="${w * 0.8}" height="${h * 0.55}" rx="8" fill="#9fc3e8"/><circle cx="${w * 0.72}" cy="${h * 0.26}" r="${h * 0.09}" fill="#f5c04e"/><rect x="${w * 0.1}" y="${h * 0.74}" width="${w * 0.5}" height="${h * 0.07}" rx="4" fill="#ffffff" opacity=".85"/><rect x="${w * 0.1}" y="${h * 0.85}" width="${w * 0.34}" height="${h * 0.05}" rx="3" fill="#ffffff" opacity=".6"/></svg>`

const server = createServer(async (req, res) => {
  const path = decodeURIComponent(new URL(req.url ?? '/', 'http://x').pathname)
  if (path === '/fixture.jsonl') {
    const body = await readFile(fixture)
    res.writeHead(200, { 'content-type': 'application/jsonl; charset=utf-8' }).end(body)
    return
  }
  if (path.startsWith('/api/files/') || path.startsWith('/study/files/api/files/')) {
    if (path.endsWith('.pdf')) { res.writeHead(200, { 'content-type': 'application/pdf' }).end(Buffer.from('%PDF-1.4 fake preview\n')) ; return }
    const taskId = /preview\/(t_[A-Za-z0-9]+)/.exec(path)?.[1]
    const size = taskId && TASK_SIZES[taskId] ? TASK_SIZES[taskId] : [1024, 1536]
    res.writeHead(200, { 'content-type': 'image/svg+xml' }).end(svgImage(size[0], size[1]))
    return
  }
  const file = join(here, path === '/' ? 'index.html' : path)
  if (!file.startsWith(here)) { res.writeHead(403).end(); return }
  try {
    const body = await readFile(file)
    res.writeHead(200, { 'content-type': TYPES[extname(file)] ?? 'application/octet-stream' }).end(body)
  } catch { res.writeHead(404).end('not found') }
})
await new Promise(r => server.listen(0, '127.0.0.1', r))
const base = `http://127.0.0.1:${server.address().port}/index.html`

const pw = loadPlaywright()
let browser
try { browser = await pw.chromium.launch({ channel: 'chrome', headless: true }) }
catch { browser = await pw.chromium.launch({ headless: true }) }
await mkdir(shots, { recursive: true })

let failed = 0
const check = (name, cond, detail) => {
  if (cond) console.log(`✓ ${name}`)
  else { failed++; console.error(`✗ ${name}`, detail ?? '') }
}

async function openPage(mode) {
  const page = await browser.newPage({ viewport: { width: 900, height: 1060 }, deviceScaleFactor: 2 })
  const errors = []
  page.on('pageerror', e => errors.push(String(e)))
  page.on('console', m => { if (m.type() === 'error') errors.push(m.text()) })
  await page.goto(`${base}#${mode}`, { waitUntil: 'networkidle' })
  await page.waitForSelector('[data-study-canvas]', { timeout: 15000 })
  // 等研学后端 mock 数据（物料目录/任务记录）落到画布上。
  await page.waitForTimeout(1600)
  return { page, errors }
}

const graphNode = (page, label) => page.locator('.react-flow__node', { hasText: label }).first()

// ── 1. 默认视图（录制会话已执行完，所有阶段收起）─────────────────────
{
  const { page, errors } = await openPage('stage-view')
  await page.waitForTimeout(600)
  const collapsedText = await page.locator('.react-flow').innerText().catch(() => '')
  for (const label of ['方案解析', '规划物料', '生成设计', '质量检查', '人工审核', '成果交付'])
    check(`默认视图有阶段「${label}」`, collapsedText.includes(label))
  // 物料子节点的摘要带像素尺寸（宽×高），阶段摘要里没有；人工节点文案也不该出现。
  const hasPixels = /\d+\s*×\s*\d+/.test(collapsedText)
  check('默认视图没有调用/物料子节点', !collapsedText.includes('人工选择主视觉') && !hasPixels, collapsedText.slice(0, 300))
  const nodeCount = await page.locator('.react-flow__node').count()
  check('默认视图恰好 6 个节点', nodeCount === 6, `got ${nodeCount}`)
  check('阶段节点是人话摘要', collapsedText.includes('张已完成') || collapsedText.includes('确认'), collapsedText.slice(0, 300))
  await page.screenshot({ path: join(shots, '01-collapsed.png') })

  // ── 2. 展开「生成设计」→ 合并后的工具/物料/人工节点 ──────────────────
  await graphNode(page, '生成设计').click()
  await page.waitForTimeout(900)
  const graphText = await page.locator('.react-flow').innerText().catch(() => '')
  check('展开态出现合并的物料节点', graphText.includes('宣传海报'), graphText.slice(0, 400))
  check('展开态出现人工选择主视觉节点', graphText.includes('人工选择主视觉'), graphText.slice(0, 400))
  check('同物料多张合并出「2 张」', /2\s*张/.test(graphText), graphText.slice(0, 400))
  check('工具调用合并出次数', /3\s*次/.test(graphText), graphText.slice(0, 400))
  check('展开态节点数大于 6', await page.locator('.react-flow__node').count() > 6)
  await page.screenshot({ path: join(shots, '02-expanded.png') })

  // 再点一次收起，确认展开/收起可以往返。
  await graphNode(page, '生成设计').click()
  await page.waitForTimeout(700)
  check('再次点击收起后回到 6 个节点', await page.locator('.react-flow__node').count() === 6)
  check('页面无 JS 错误', errors.length === 0, errors.join('\n'))
  await page.close()
}

// ── 3. 阶段失败时 ────────────────────────────────────────────────────
{
  const { page, errors } = await openPage('stage-failed')
  await page.waitForTimeout(600)
  const graphText = await page.locator('.react-flow').innerText().catch(() => '')
  check('失败阶段节点显示人话原因', /执行失败：/.test(graphText) && /生图张数/.test(graphText), graphText.slice(0, 400))
  check('失败阶段原因不是内部工具名', !/执行失败：study_/.test(graphText))
  await page.screenshot({ path: join(shots, '03-failed.png') })
  check('页面无 JS 错误（失败态）', errors.length === 0, errors.join('\n'))
  await page.close()
}

await browser.close()
server.close()
if (failed) { console.error(`${failed} check(s) failed`); process.exit(1) }
console.log(`all checks passed; screenshots: docs/deploy/evidence-exec-canvas-stage-view/`)
