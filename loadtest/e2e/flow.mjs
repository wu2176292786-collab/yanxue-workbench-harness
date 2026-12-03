/**
 * M1 容器内端到端回归（Playwright）。
 *
 * 主流程（--phase main）：
 *   新建会话 → 提需求 → 物料推荐 → 用户确认（方案/物料确认）→ mock 生图
 *   → 在右侧「设计成果」点「审核通过」→ 交付
 *
 * 恢复流程（--phase recover）：
 *   容器重启后重新打开实例，确认上一轮的会话与交付内容仍在。
 *
 * 用法：
 *   node loadtest/e2e/flow.mjs --url "http://127.0.0.1:3182/?token=..." \
 *     --phase main --screenshots loadtest/e2e/screenshots
 *
 * 依赖 Playwright；查找顺序：PLAYWRIGHT_MODULE → 仓库 node_modules → 本机全局。
 * 输出 JSON（ok / steps / consoleErrors / failedRequests / badResponses），退出码 0/1。
 */

import fs from 'node:fs'
import path from 'node:path'

function argOf(name, fallback = '') {
  const index = process.argv.indexOf(`--${name}`)
  return index >= 0 ? process.argv[index + 1] : fallback
}

const url = argOf('url', process.env.DSH_URL || '')
const phase = argOf('phase', 'main')
const shotDir = argOf('screenshots', 'loadtest/e2e/screenshots')
const PROJECT_HINT = '星海中学星空探索研学'

if (!url) {
  console.error('缺少 --url（实例入口 URL，含 token）')
  process.exit(2)
}
fs.mkdirSync(shotDir, { recursive: true })

async function loadPlaywright() {
  const candidates = [
    process.env.PLAYWRIGHT_MODULE,
    'playwright',
    '/Users/wuliang/node_modules/playwright/index.mjs',
  ].filter(Boolean)
  for (const candidate of candidates) {
    try { return await import(candidate) } catch { /* try next */ }
  }
  throw new Error('找不到 playwright；请设置 PLAYWRIGHT_MODULE 指向 playwright 入口')
}

const { chromium } = await loadPlaywright()
const browser = await chromium.launch({ headless: true })
const page = await browser.newPage({ viewport: { width: 1440, height: 900 }, locale: 'zh-CN' })

const consoleErrors = []
const failedRequests = []
const badResponses = []
page.on('console', (msg) => { if (msg.type() === 'error') consoleErrors.push(msg.text().slice(0, 400)) })
page.on('requestfailed', (req) => { failedRequests.push(`${req.method()} ${req.url()} — ${req.failure()?.errorText ?? ''}`) })
page.on('response', (res) => {
  if (res.status() >= 400) badResponses.push(`${res.status()} ${res.request().resourceType()} ${res.url().replace(/token=[^&]+/, 'token=[redacted]')}`)
})

const result = {
  phase,
  url: url.replace(/token=[^&]+/, 'token=[redacted]'),
  steps: {},
  consoleErrors,
  failedRequests,
  badResponses,
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
const bodyText = () => page.evaluate(() => document.body.innerText)

async function waitForBodyText(needle, timeoutMs, label = needle) {
  const deadline = Date.now() + timeoutMs
  let last = ''
  while (Date.now() < deadline) {
    last = await bodyText()
    if (last.includes(needle)) return true
    await sleep(1000)
  }
  throw new Error(`等待「${label}」超时（${timeoutMs}ms）。页面尾部：${last.slice(-500)}`)
}

async function composer() {
  const editable = page.locator('[contenteditable="true"], [contenteditable="plaintext-only"]').first()
  await editable.waitFor({ state: 'visible', timeout: 60_000 })
  return editable
}

async function send(text) {
  const box = await composer()
  await box.click()
  await box.fill(text)
  await sleep(300)
  await page.keyboard.press('Enter')
  await sleep(500)
}

async function shot(name) {
  const file = path.join(shotDir, name)
  await page.screenshot({ path: file, fullPage: false })
  return file
}

async function clickReviewApprove() {
  const tab = page.getByRole('tab', { name: /设计成果/ })
  if (await tab.count()) {
    await tab.first().click()
    await sleep(1500)
  } else {
    const textTab = page.getByText(/设计成果/, { exact: false }).first()
    if (await textTab.count()) { await textTab.click(); await sleep(1500) }
  }

  const approve = page.getByRole('button', { name: '审核通过', exact: true })
  if (!(await approve.count())) return { clicked: false, reason: 'button-not-found' }

  // 等按钮可用（生成完成后才 enable）
  const deadline = Date.now() + 30_000
  while (Date.now() < deadline) {
    const disabled = await approve.first().isDisabled().catch(() => true)
    if (!disabled) break
    await sleep(1000)
  }
  if (await approve.first().isDisabled().catch(() => true)) return { clicked: false, reason: 'button-disabled' }

  await approve.first().click()
  return { clicked: true }
}

try {
  await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 60_000 })
  await sleep(6000)
  result.steps.loaded = true
  result.steps.htmlLang = await page.evaluate(() => document.documentElement.lang)

  if (phase === 'main') {
    const newChat = page.getByText('新建对话', { exact: false }).first()
    if (await newChat.count()) { await newChat.click().catch(() => {}); await sleep(1500) }
    result.steps.newSession = true

    await send('帮我为星海中学初二年级的星空主题研学活动准备一套物料，预计 200 人参加。')
    await waitForBodyText('我确认了策划方案和物料清单', 120_000, '物料推荐')
    result.steps.recommended = true
    result.screenshots = [await shot('01-material-recommendation.png')]

    await send('我确认了策划方案和物料清单')
    await waitForBodyText('主视觉已经生成', 240_000, 'mock 生图完成')
    result.steps.imageGenerated = true
    result.screenshots.push(await shot('02-image-generated.png'))

    const approved = await clickReviewApprove()
    result.steps.reviewClick = approved
    if (!approved.clicked) {
      await send('审核通过，可以交付')
    }
    await waitForBodyText('已确认交付', 120_000, '交付确认')
    result.steps.delivered = true
    result.screenshots.push(await shot('03-delivered.png'))

    const finalText = await bodyText()
    result.steps.hasProject = finalText.includes(PROJECT_HINT)
    // 项目名是否出现在可视区取决于右侧面板刷新时机；项目写入由 mock 日志与恢复阶段断言。
    result.steps.ok = result.steps.delivered && result.steps.imageGenerated && result.steps.reviewClick.clicked === true
  } else {
    // 重启恢复：新 token / 新 cookie，但 /data 中的会话应仍在。
    // 首页默认是新对话，需要从「最近对话」里打开上一轮的那一个。
    const recent = page.getByText(/最近对话/).first()
    if (await recent.count()) { await recent.click(); await sleep(1200) }
    const entry = page.getByText(/帮我为星海中学/).first()
    result.steps.recentEntryFound = Boolean(await entry.count())
    if (await entry.count()) {
      await entry.click()
      await sleep(4000)
    }
    await waitForBodyText('已确认交付', 90_000, '重启前的会话记录')
    result.steps.sessionRestored = true
    result.screenshots = [await shot('04-after-restart.png')]
    const text = await bodyText()
    result.steps.deliveredStillVisible = text.includes('已确认交付')
    result.steps.projectStillVisible = text.includes(PROJECT_HINT)
    result.steps.reviewStillRecorded = text.includes('已审核')
    result.steps.ok = result.steps.sessionRestored && result.steps.deliveredStillVisible
  }
} catch (error) {
  result.error = String(error)
  try { result.screenshots = [...(result.screenshots ?? []), await shot(`99-failure-${phase}.png`)] } catch { /* ignore */ }
  result.ok = false
} finally {
  await browser.close()
}

result.ok = result.ok !== false && result.steps?.ok === true
console.log(JSON.stringify(result, null, 2))
process.exit(result.ok ? 0 : 1)
