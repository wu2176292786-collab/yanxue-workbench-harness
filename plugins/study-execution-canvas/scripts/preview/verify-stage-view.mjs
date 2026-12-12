/**
 * 执行画布第一阶段改版 + 窄栏自适应的视觉验证（2026-12-11）。
 *
 * 渲染真实会话录制（tests/fixtures/winter-ski-session.jsonl），断言画布文案，
 * 并把截图写到 docs/deploy/evidence-exec-canvas-stage-view/：
 *   narrow/narrow-collapsed.png  窄栏（线上右侧栏同款约 610px 画布宽）默认视图：竖向主线，缩放 1
 *   narrow/narrow-expanded.png   窄栏展开「生成设计」：子节点 2 列网格在阶段正下方
 *   narrow/narrow-failed.png     窄栏阶段失败：一句人话原因 + 可读缩放
 *   narrow/wide-collapsed.png    宽屏对照（横向主线）
 *   01–04                        宽屏回归：横向主线 + 3 列网格（与第一轮相同断言）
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
const narrowShots = join(shots, 'narrow')
const fixture = join(here, '../../tests/fixtures/winter-ski-session.jsonl')
const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8' }
// 与 preview.tsx 的 TASK_META 一致：mock 图按任务尺寸返回，质量检查不会误报比例。
const TASK_SIZES = {
  t_2c3b87312bd64feb8ef2: [1024, 1536], t_9becd4895b8e4393a50d: [1024, 1536],
  t_74a68c2966334bcbb03e: [2118, 742], t_c876312dd119459e8072: [1024, 1536],
  t_011ff2baadd746f6a412: [1240, 1754], t_67fc179d711b4d979ad0: [1536, 1024], t_8ebbbe8f64aa4e308b74: [1754, 1240],
}

const svgImage = (w, h) => `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}" viewBox="0 0 ${w} ${h}"><rect width="${w}" height="${h}" fill="#dfe9f3"/><rect x="${w * 0.1}" y="${h * 0.1}" width="${w * 0.8}" height="${w * 0.55}" rx="8" fill="#9fc3e8"/><circle cx="${w * 0.72}" cy="${h * 0.26}" r="${h * 0.09}" fill="#f5c04e"/><rect x="${w * 0.1}" y="${h * 0.74}" width="${w * 0.5}" height="${h * 0.07}" rx="4" fill="#ffffff" opacity=".85"/><rect x="${w * 0.1}" y="${h * 0.85}" width="${w * 0.34}" height="${h * 0.05}" rx="3" fill="#ffffff" opacity=".6"/></svg>`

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
await mkdir(narrowShots, { recursive: true })

let failed = 0
const check = (name, cond, detail) => {
  if (cond) console.log(`✓ ${name}`)
  else { failed++; console.error(`✗ ${name}`, detail ?? '') }
}

async function openPage(mode, viewport = { width: 900, height: 1060 }) {
  const page = await browser.newPage({ viewport, deviceScaleFactor: 2 })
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

/** 窄栏内容竖向超出一屏：先拖动画布把目标阶段摇进可视区（模拟用户拖动），再点它。 */
async function panThenClick(page, label) {
  const node = graphNode(page, label)
  for (let i = 0; i < 8; i++) {
    const geo = await node.evaluate(el => {
      const pane = document.querySelector('.react-flow').getBoundingClientRect()
      const r = el.getBoundingClientRect()
      return { x: r.left + r.width / 2, y: r.top + r.height / 2, paneMidY: pane.top + pane.height / 2, inside: r.top + 20 >= pane.top && r.bottom - 20 <= pane.bottom }
    })
    if (geo.inside) break
    // 拖动方向 = 把节点中心摇向画布中心的方向（拖多少内容走多少）。
    const dy = Math.max(-220, Math.min(220, (geo.paneMidY - geo.y) * 0.8))
    const pane = page.locator('.xc-graph-body .react-flow__pane')
    const box = await pane.boundingBox()
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2)
    await page.mouse.down()
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2 + dy, { steps: 6 })
    await page.mouse.up()
    await page.waitForTimeout(120)
  }
  await node.click()
}

/** 一组元素与画布容器的边界关系：最小的四边间隙（像素，负值即被裁）。 */
async function marginsOf(page, selector) {
  return page.evaluate((sel) => {
    const pane = document.querySelector('.react-flow')?.getBoundingClientRect()
    if (!pane) return null
    const out = { left: Infinity, top: Infinity, right: Infinity, bottom: Infinity, count: 0 }
    for (const el of document.querySelectorAll(sel)) {
      const r = el.getBoundingClientRect()
      out.left = Math.min(out.left, r.left - pane.left)
      out.top = Math.min(out.top, r.top - pane.top)
      out.right = Math.min(out.right, pane.right - r.right)
      out.bottom = Math.min(out.bottom, pane.bottom - r.bottom)
      out.count++
    }
    return out
  }, selector)
}

/** 画布视口当前实际缩放。 */
async function zoomOf(page) {
  return page.locator('.react-flow__viewport').evaluate(el => {
    const t = el.style.transform || getComputedStyle(el).transform
    const matrix = /matrix\(([^)]+)\)/.exec(t)
    if (matrix) return Number(matrix[1].split(',')[0])
    const scale = /scale\(([^)]+)\)/.exec(t)
    return scale ? Number(scale[1]) : 0
  })
}

const fmtMargins = (m) => JSON.stringify(m, (k, v) => typeof v === 'number' ? Math.round(v * 10) / 10 : v)

// ══ 窄栏（2026-12-11 自适应）：视口 1440×900，舞台宽 620 → 画布与线上一致约 610px ══
// 断言每个节点的实际缩放 ≥ 0.9、节点不超出容器左右边界；竖向超出可上下拖动，不做上下断言。
{
  const { page, errors } = await openPage('stage-view@620', { width: 1440, height: 900 })
  await page.waitForTimeout(900)
  const collapsedText = await page.locator('.react-flow').innerText().catch(() => '')
  for (const label of ['方案解析', '规划物料', '生成设计', '质量检查', '人工审核', '成果交付'])
    check(`窄栏默认视图有阶段「${label}」`, collapsedText.includes(label))
  const nodeCount = await page.locator('.react-flow__node').count()
  check('窄栏默认视图恰好 6 个节点', nodeCount === 6, `got ${nodeCount}`)
  // 竖向主线：所有阶段节点 x 相同、y 从上到下递增。
  const stageBoxes = await page.locator('.react-flow__node-stage').evaluateAll(
    els => els.map(e => { const r = e.getBoundingClientRect(); return { x: Math.round(r.left), y: Math.round(r.top) } }))
  const xs = new Set(stageBoxes.map(b => b.x))
  check('窄栏阶段节点竖排（x 相同）', xs.size === 1, `x values ${JSON.stringify([...xs])}`)
  const ys = stageBoxes.map(b => b.y).sort((a, b) => a - b)
  check('窄栏阶段节点从上到下递增', ys.every((y, i) => i === 0 || y > ys[i - 1]), JSON.stringify(ys))
  // 可读性：缩放 ≥ 0.9（窄栏取景是缩放 1，不再缩小装全部）。
  const zoomCollapsed = await zoomOf(page)
  check('窄栏默认视图缩放 ≥ 0.9', zoomCollapsed >= 0.9, `zoom ${zoomCollapsed}`)
  // 横向不裁：所有节点不超出容器左右边界（2px 圆整容差）。
  const hm = await marginsOf(page, '.react-flow__node')
  check('窄栏默认视图节点不超出左右边界', !!hm && hm.count === 6 && hm.left >= -2 && hm.right >= -2, fmtMargins(hm))
  await page.screenshot({ path: join(narrowShots, 'narrow-collapsed.png') })

  // ── 窄栏展开「生成设计」：子节点 2 列网格在该阶段正下方，分组框包住 ──
  await panThenClick(page, '生成设计')
  await page.waitForTimeout(1200)
  const graphText = await page.locator('.react-flow').innerText().catch(() => '')
  check('窄栏展开态出现合并的物料节点', graphText.includes('宣传海报'), graphText.slice(0, 400))
  const groupBox = page.locator('.react-flow__node-group')
  check('窄栏展开态恰好一个分组框', await groupBox.count() === 1, `got ${await groupBox.count()}`)
  check('窄栏展开态边数 = 主线 5 + 分组线 1', await page.locator('.react-flow__edge').count() === 6,
    `got ${await page.locator('.react-flow__edge').count()}`)
  // 子节点每行最多 2 列：同一行（top 相同）最多 2 个节点。
  const childTops = await page.locator('.react-flow__node:not(.react-flow__node-group):not(.react-flow__node-stage)').evaluateAll(
    els => els.map(e => { const r = e.getBoundingClientRect(); return { top: Math.round(r.top), left: Math.round(r.left) } }))
  const rowCounts = new Map()
  for (const c of childTops) rowCounts.set(c.top, (rowCounts.get(c.top) ?? 0) + 1)
  check('窄栏子节点每行最多 2 列', childTops.length > 0 && [...rowCounts.values()].every(n => n <= 2),
    `row counts ${JSON.stringify([...rowCounts.values()])}`)
  // 分组框在「生成设计」阶段下方。
  const pos = await page.evaluate(() => {
    const stage = [...document.querySelectorAll('.react-flow__node-stage')].find(e => e.textContent?.includes('生成设计'))
    const group = document.querySelector('.react-flow__node-group')
    if (!stage || !group) return null
    return { stageY: stage.getBoundingClientRect().top, groupY: group.getBoundingClientRect().top }
  })
  // 阶段可能随取景滚动出视口但分组框跟随其后；只断言相对关系。
  check('窄栏分组框在生成设计阶段下方', !!pos && pos.groupY > pos.stageY, JSON.stringify(pos))
  const zoomExpanded = await zoomOf(page)
  check('窄栏展开态缩放 ≥ 0.9', zoomExpanded >= 0.9, `zoom ${zoomExpanded}`)
  const he = await marginsOf(page, '.react-flow__node')
  check('窄栏展开态节点不超出左右边界', !!he && he.count > 6 && he.left >= -2 && he.right >= -2, fmtMargins(he))
  await page.screenshot({ path: join(narrowShots, 'narrow-expanded.png') })
  check('窄栏页面无 JS 错误', errors.length === 0, errors.join('\n'))
  await page.close()
}

// ── 窄栏失败态 ──
{
  const { page, errors } = await openPage('stage-failed@620', { width: 1440, height: 900 })
  await page.waitForTimeout(900)
  const graphText = await page.locator('.react-flow').innerText().catch(() => '')
  check('窄栏失败阶段节点显示人话原因', /执行失败：/.test(graphText) && /生图张数/.test(graphText), graphText.slice(0, 400))
  const zoomFailed = await zoomOf(page)
  check('窄栏失败态缩放 ≥ 0.9', zoomFailed >= 0.9, `zoom ${zoomFailed}`)
  const hf = await marginsOf(page, '.react-flow__node')
  check('窄栏失败态节点不超出左右边界', !!hf && hf.left >= -2 && hf.right >= -2, fmtMargins(hf))
  // 取景对准失败（当前）阶段：生成设计在视口内可见。
  const genVisible = await graphNode(page, '生成设计').isVisible().catch(() => false)
  check('窄栏失败态取景对准失败阶段（生成设计可见）', genVisible)
  await page.screenshot({ path: join(narrowShots, 'narrow-failed.png') })
  check('窄栏失败态页面无 JS 错误', errors.length === 0, errors.join('\n'))
  await page.close()
}

// ── 宽屏对照截图（横向主线）──
{
  const { page } = await openPage('stage-view', { width: 1440, height: 900 })
  await page.waitForTimeout(900)
  const wideZoom = await zoomOf(page)
  check('宽屏默认视图缩放 ≥ 0.85（横向主线整图取景）', wideZoom >= 0.85, `zoom ${wideZoom}`)
  await page.screenshot({ path: join(narrowShots, 'wide-collapsed.png') })
  await page.close()
}

// ══ 宽屏回归（与第一轮相同断言）：横向主线 + 3 列网格 ══════════════════

// ── 1. 默认视图（录制会话已执行完，所有阶段收起）─────────────────────
{
  const { page, errors } = await openPage('stage-view', { width: 1440, height: 1000 })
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
  // 取景断言：主线六个阶段节点整体落在容器内，上下左右都留有可见边距。
  const cm = await marginsOf(page, '.react-flow__node-stage')
  check('默认视图主线节点不被裁（上下左右 ≥ 4px 边距）',
    !!cm && cm.count === 6 && cm.left >= 4 && cm.right >= 4 && cm.top >= 4 && cm.bottom >= 4, fmtMargins(cm))
  await page.screenshot({ path: join(shots, '01-collapsed.png') })

  // ── 2. 展开「生成设计」→ 分组框 + 多行网格的合并节点 ──────────────────
  await graphNode(page, '生成设计').click()
  await page.waitForTimeout(900)
  const graphText = await page.locator('.react-flow').innerText().catch(() => '')
  check('展开态出现合并的物料节点', graphText.includes('宣传海报'), graphText.slice(0, 400))
  check('展开态出现人工选择主视觉节点', graphText.includes('人工选择主视觉'), graphText.slice(0, 400))
  check('同物料多张合并出「2 张」', /2\s*张/.test(graphText), graphText.slice(0, 400))
  check('工具调用合并出次数', /3\s*次/.test(graphText), graphText.slice(0, 400))
  check('展开态节点数大于 6', await page.locator('.react-flow__node').count() > 6)
  // 分组框：阶段名 + N 项；阶段到分组一条线，不再扇出。
  const groupBox = page.locator('.react-flow__node-group')
  check('展开态恰好一个分组框', await groupBox.count() === 1, `got ${await groupBox.count()}`)
  const groupText = await groupBox.innerText().catch(() => '')
  check('分组框标题为阶段名 + N 项', /生成设计\s*·\s*\d+\s*项/.test(groupText), groupText)
  check('分组框在画面上可见', await groupBox.isVisible().catch(() => false))
  check('展开态边数 = 主线 5 + 分组线 1', await page.locator('.react-flow__edge').count() === 6,
    `got ${await page.locator('.react-flow__edge').count()}`)
  // 子节点多行排布：行的 y 取值不止一个（同一行的 top 相同）。
  const childTops = await page.locator('.react-flow__node:not(.react-flow__node-group):not(.react-flow__node-stage)').evaluateAll(
    els => els.map(e => Math.round(e.getBoundingClientRect().top)))
  const distinctRows = new Set(childTops).size
  check('子节点排成多行（至少 3 行）', distinctRows >= 3, `distinct row tops: ${JSON.stringify(childTops)}`)
  // 取景断言：阶段主线不被裁（尤其上边），分组框整体（含最后一行子节点）不被裁（尤其下边）。
  const sm = await marginsOf(page, '.react-flow__node-stage')
  check('展开视图主线节点不被裁（含上边 ≥ 4px 边距）',
    !!sm && sm.count === 6 && sm.left >= 4 && sm.right >= 4 && sm.top >= 4 && sm.bottom >= 4, fmtMargins(sm))
  const gm = await marginsOf(page, '.react-flow__node-group')
  check('展开视图分组框整体不被裁（含下边 ≥ 4px 边距）',
    !!gm && gm.count === 1 && gm.left >= 4 && gm.right >= 4 && gm.top >= 4 && gm.bottom >= 4, fmtMargins(gm))
  // 子节点（含最后一行）整体也落在画布内。
  const km = await marginsOf(page, '.react-flow__node:not(.react-flow__node-group):not(.react-flow__node-stage)')
  check('展开视图子节点整体不被裁', !!km && km.count > 0 && km.left >= 4 && km.right >= 4 && km.top >= -6 && km.bottom >= 4, fmtMargins(km))
  // 行距收紧：相邻两行的 y 间距不超过 80px（行高 66 + 间隙 12，第二轮是 96）。
  const rowTops = await page.evaluate(() => {
    const ys = [...document.querySelectorAll('.react-flow__node:not(.react-flow__node-group):not(.react-flow__node-stage)')]
      .map(e => Math.round(e.getBoundingClientRect().top)).sort((a, b) => a - b)
    return [...new Set(ys)]
  })
  let rowGap = 0
  for (let i = 1; i < rowTops.length; i++) rowGap = Math.max(rowGap, rowTops[i] - rowTops[i - 1])
  check('行距收紧（相邻行距 ≤ 80px）', rowTops.length >= 3 && rowGap <= 80, `rows ${JSON.stringify(rowTops)} max gap ${rowGap}`)
  await page.screenshot({ path: join(shots, '02-expanded.png') })
  // 04：画布区域自然状态特写（不手动缩放），证明文字可读。
  await page.locator('.xc-graph').screenshot({ path: join(shots, '04-expanded-zoom.png') })
  // 可读性旁证：自然缩放不低于 0.6（排版收紧后容器装得下时可读性下限 0.7；
  // 装不下时允许适度缩小到仍可读，但不得裁切——上面的边距断言保证不裁）。
  const zoomScale = await zoomOf(page)
  check('自然状态缩放不低于 0.6（文字可读）', zoomScale >= 0.59, `zoom ${zoomScale}`)

  // 再点一次收起，确认展开/收起可以往返。
  await graphNode(page, '生成设计').click()
  await page.waitForTimeout(700)
  check('再次点击收起后回到 6 个节点', await page.locator('.react-flow__node').count() === 6)
  const rm = await marginsOf(page, '.react-flow__node-stage')
  check('收起后主线节点不被裁（上下左右 ≥ 4px 边距）',
    !!rm && rm.count === 6 && rm.left >= 4 && rm.right >= 4 && rm.top >= 4 && rm.bottom >= 4, fmtMargins(rm))
  check('页面无 JS 错误', errors.length === 0, errors.join('\n'))
  await page.close()
}

// ── 3. 阶段失败时 ────────────────────────────────────────────────────
{
  const { page, errors } = await openPage('stage-failed', { width: 1440, height: 1000 })
  await page.waitForTimeout(600)
  const graphText = await page.locator('.react-flow').innerText().catch(() => '')
  check('失败阶段节点显示人话原因', /执行失败：/.test(graphText) && /生图张数/.test(graphText), graphText.slice(0, 400))
  check('失败阶段原因不是内部工具名', !/执行失败：study_/.test(graphText))
  // 取景断言：失败视图主线节点同样不被裁。
  const fm = await marginsOf(page, '.react-flow__node-stage')
  check('失败视图主线节点不被裁（上下左右 ≥ 4px 边距）',
    !!fm && fm.count === 6 && fm.left >= 4 && fm.right >= 4 && fm.top >= 4 && fm.bottom >= 4, fmtMargins(fm))
  await page.screenshot({ path: join(shots, '03-failed.png') })
  check('页面无 JS 错误（失败态）', errors.length === 0, errors.join('\n'))
  await page.close()
}

await browser.close()
server.close()
if (failed) { console.error(`${failed} check(s) failed`); process.exit(1) }
console.log(`all checks passed; screenshots: docs/deploy/evidence-exec-canvas-stage-view/`)
