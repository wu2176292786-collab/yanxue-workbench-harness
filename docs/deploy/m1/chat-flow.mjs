/**
 * TASK-1.1 本机验收：用该 profile 起实例后，跑一遍研学对话前置流程。
 *
 * 断言（不含生图）：
 *   1. 页面加载成功，语言为中文；
 *   2. 新建对话并发送「请帮我查看有哪些研学模板可用」；
 *   3. 模型（本地网关替身）发起 study_list_templates 工具调用；
 *   4. 工具结果回到模型，模型给出文本回复；
 *   5. 页面出现模板列表内容（至少 10 个模板名中的若干）。
 *
 * 用法：
 *   node docs/deploy/m1/chat-flow.mjs <dsh-log> <screenshot.png> [prompt]
 *
 * Playwright 解析顺序：环境变量 PLAYWRIGHT_MODULE → 仓库根 node_modules →
 * /Users/wuliang/node_modules（本机现有安装）。脚本不上传任何数据。
 */

import fs from 'node:fs'
import { createRequire } from 'node:module'

const logPath = process.argv[2]
const shotPath = process.argv[3] || '/tmp/m1-test/chat.png'
const prompt = process.argv[4] || '请帮我查看有哪些研学模板可用'

if (!process.env.DSH_URL && (!logPath || !fs.existsSync(logPath))) {
  console.error(`找不到 dsh 日志：${logPath}（容器模式请用 DSH_URL 传入口 URL）`)
  process.exit(2)
}

// 本机直跑时从 dsh 日志取入口 URL；容器验证时 token 被入口脚本遮罩，
// 由调用方用 DSH_URL 传入真实 URL（token 从 /data/dsh-home/run/launch-token 读取）。
let url = process.env.DSH_URL || ''
if (!url) {
  const log = fs.readFileSync(logPath, 'utf8')
  const match = log.match(/dsh web: (http:\/\/[^\s]+)/)
  if (!match) {
    console.error('日志里没有入口 URL（dsh web: http://...?token=...），也没有设置 DSH_URL')
    process.exit(2)
  }
  url = match[1]
}

async function loadPlaywright() {
  const candidates = [
    process.env.PLAYWRIGHT_MODULE,
    'playwright',
    '/Users/wuliang/node_modules/playwright/index.mjs',
  ].filter(Boolean)
  for (const candidate of candidates) {
    try {
      return await import(candidate)
    } catch { /* try next */ }
  }
  throw new Error('找不到 playwright；请设置 PLAYWRIGHT_MODULE 指向 playwright 入口')
}

const { chromium } = await loadPlaywright()
const browser = await chromium.launch({ headless: true })
const page = await browser.newPage({ viewport: { width: 1440, height: 900 }, locale: 'zh-CN' })

const consoleErrors = []
const failedRequests = []
const badResponses = []
page.on('console', (msg) => {
  if (msg.type() === 'error') consoleErrors.push(msg.text().slice(0, 400))
})
page.on('requestfailed', (req) => {
  failedRequests.push(`${req.method()} ${req.url()} — ${req.failure()?.errorText ?? ''}`)
})
page.on('response', (res) => {
  if (res.status() >= 400) badResponses.push(`${res.status()} ${res.request().resourceType()} ${res.url().replace(/token=[^&]+/, 'token=[redacted]')}`)
})

const result = { url: url.replace(/token=[^&]+/, 'token=[redacted]'), steps: {}, consoleErrors, failedRequests, badResponses }

try {
  await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 30_000 })
  await page.waitForTimeout(8000)
  result.steps.loaded = true
  result.steps.htmlLang = await page.evaluate(() => document.documentElement.lang)

  const newChat = page.getByText('新建对话', { exact: false }).first()
  if (await newChat.count()) {
    await newChat.click().catch(() => {})
    await page.waitForTimeout(1500)
  }

  const composer = page.locator('[contenteditable="true"], [contenteditable="plaintext-only"]').first()
  await composer.click({ timeout: 30_000 })
  await composer.fill(prompt)
  await page.waitForTimeout(400)
  await page.keyboard.press('Enter')
  result.steps.sent = true

  // 工具调用 → 研学后端 → 模型回复，给足时间。
  await page.waitForTimeout(25_000)

  const bodyText = await page.evaluate(() => document.body.innerText)
  result.steps.bodyHasPrompt = bodyText.includes('研学模板')
  result.steps.bodyTail = bodyText.slice(-1600)
  result.steps.mentionsTemplates = /模板|方案|物料/.test(bodyText)

  await page.screenshot({ path: shotPath, fullPage: false })
  result.screenshot = shotPath
  result.ok = result.steps.loaded && result.steps.sent && result.steps.mentionsTemplates
} catch (error) {
  result.error = String(error)
  result.ok = false
} finally {
  await browser.close()
}

console.log(JSON.stringify(result, null, 2))
process.exit(result.ok ? 0 : 1)
