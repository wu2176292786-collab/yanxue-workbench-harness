/**
 * Wave2 云上浏览器深冒烟（从内测用户视角，走真实公网路径）。
 *
 * 覆盖冒烟脚本无法覆盖的部分：
 *   1. 公网打开注册页 → 注册 → 登录（真实浏览器 Cookie 流）
 *   2. 进入实例工作台（子域反代 + 服务端代认证 + WS 升级）
 *   3. 发送一条对话，等待模型回复（mock 链，内容固定 "mock-ok"）
 *   4. 触发一次生图（generate_image 直连网关 mock；mock-llm 的剧本化流程
 *      在 LiteLLM 翻译链上不适用，生图用实例内直连虚拟密钥验证——已在
 *      smoke.sh 的容器内断言覆盖，这里只做 UI 层的对话验证）
 *
 * 用法：
 *   node deploy/cloud/browser-smoke.mjs --base http://211.159.186.39.nip.io:9500 \
 *     --invite YX-XXXX-XXXX-XXXX --username smokeweb99 --password 'CloudSm0ke!Passw0rd-Zx9'
 *
 * 输出 JSON 摘要 + 截图到 /tmp/yx-browser-smoke/。退出码 0=通过。
 */

import fs from 'node:fs'

function argOf(name, fallback = '') {
  const i = process.argv.indexOf(`--${name}`)
  return i >= 0 ? process.argv[i + 1] : fallback
}

const base = argOf('base', 'http://211.159.186.39.nip.io:9500').replace(/\/+$/, '')
const invite = argOf('invite')
const username = argOf('username', `smkweb${Date.now().toString().slice(-6)}`)
const password = argOf('password', 'CloudSm0ke!Passw0rd-Zx9')
const shotDir = '/tmp/yx-browser-smoke'

if (!invite) {
  console.error('缺少 --invite（在云上 ./invite.sh 生成一个）')
  process.exit(2)
}
fs.mkdirSync(shotDir, { recursive: true })

async function loadPlaywright() {
  const candidates = [process.env.PLAYWRIGHT_MODULE, 'playwright', '/Users/wuliang/node_modules/playwright/index.mjs'].filter(Boolean)
  for (const c of candidates) {
    try { return await import(c) } catch { /* next */ }
  }
  throw new Error('找不到 playwright')
}

const { chromium } = await loadPlaywright()
const browser = await chromium.launch({ headless: true })
const page = await browser.newPage({ viewport: { width: 1440, height: 900 }, locale: 'zh-CN' })

const consoleErrors = []
page.on('console', (m) => { if (m.type() === 'error') consoleErrors.push(m.text().slice(0, 300)) })
const badResponses = []
page.on('response', (r) => { if (r.status() >= 400) badResponses.push(`${r.status()} ${r.url().slice(0, 140)}`) })

const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const result = { steps: {}, consoleErrors, badResponses }
const fail = (label, extra = '') => {
  result.steps[label] = 'FAIL'
  result.error = `${label}: ${extra}`
  console.log(JSON.stringify(result, null, 2))
  process.exit(1)
}

try {
  // ── 1. 注册 ──────────────────────────────────────────────────────────────
  await page.goto(`${base}/register`, { waitUntil: 'domcontentloaded', timeout: 30_000 })
  await page.waitForTimeout(1500)
  await page.screenshot({ path: `${shotDir}/1-register.png` })

  const fill = async (selector, value) => {
    const el = page.locator(selector).first()
    await el.waitFor({ state: 'visible', timeout: 10_000 })
    await el.fill(value)
  }
  // 表单字段按 name 属性定位（服务端渲染纯 HTML）
  await fill('input[name="inviteCode"]', invite)
  await fill('input[name="username"]', username)
  await fill('input[name="password"]', password)
  const display = page.locator('input[name="displayName"]').first()
  if (await display.count()) await display.fill('浏览器冒烟')
  await page.locator('button[type="submit"], input[type="submit"]').first().click()
  await page.waitForTimeout(3000)
  const afterRegText = await page.locator('body').innerText()
  if (page.url().includes('register') && /错误|失败|已存在|invalid/i.test(afterRegText)) {
    fail('register', afterRegText.slice(0, 200))
  }
  result.steps.register = 'ok'

  // ── 2. 创建/进入实例 ─────────────────────────────────────────────────────
  // 注册成功会落在账户/工作台页；调 ensure 按钮或直接 API。页面上找入口。
  await page.screenshot({ path: `${shotDir}/2-after-register.png` })
  const _bodyText0 = await page.locator('body').innerText()

  // 用页面会话调 ensure（同源 fetch，浏览器自动带 cookie）
  const ensureResult = await page.evaluate(async () => {
    const r = await fetch('/api/instances/ensure', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' })
    return { status: r.status, body: (await r.text()).slice(0, 300) }
  })
  if (ensureResult.status !== 200) fail('ensure', JSON.stringify(ensureResult))
  result.steps.ensure = 'ok'
  const instance = JSON.parse(ensureResult.body).instance ?? JSON.parse(ensureResult.body)
  const host = instance.host
  result.instanceHost = host
  if (!host) fail('instance-host-missing', ensureResult.body)

  // ── 3. 打开实例工作台（子域）────────────────────────────────────────────
  const instUrl = `http://${host}:9500/`
  await page.goto(instUrl, { waitUntil: 'domcontentloaded', timeout: 45_000 })
  await page.waitForTimeout(12_000) // dsh 前端初始化 + WS 连接
  await page.screenshot({ path: `${shotDir}/3-instance-home.png` })
  const homeText = await page.locator('body').innerText()
  if (!homeText || homeText.length < 20) fail('instance-load', '页面为空')
  if (/503|暂时不可用|连接中断/.test(homeText)) fail('instance-load', homeText.slice(0, 200))
  result.steps.instanceLoad = 'ok'

  // ── 4. 发一条对话 ────────────────────────────────────────────────────────
  const editable = page.locator('[contenteditable="true"], [contenteditable="plaintext-only"]').first()
  try {
    await editable.waitFor({ state: 'visible', timeout: 30_000 })
  } catch {
    await page.screenshot({ path: `${shotDir}/4-no-composer.png` })
    fail('composer', '找不到输入框')
  }
  await editable.click()
  await editable.fill('你好')
  await sleep(400)
  await page.keyboard.press('Enter')
  result.steps.sent = 'ok'

  // mock-ok 是 mock 上游固定回复；流式两段 "mock"+"-ok" 拼起来
  const deadline = Date.now() + 60_000
  let sawReply = false
  while (Date.now() < deadline) {
    const text = await page.locator('body').innerText()
    if (text.includes('mock-ok')) { sawReply = true; break }
    await sleep(1500)
  }
  await page.screenshot({ path: `${shotDir}/5-chat.png` })
  result.steps.chatReply = sawReply ? 'ok' : 'TIMEOUT'
  if (!sawReply) fail('chatReply', '60 秒内页面未出现 mock-ok')

  result.ok = true
  console.log(JSON.stringify(result, null, 2))
  await browser.close()
  process.exit(0)
} catch (error) {
  result.error = String(error).slice(0, 300)
  try { await page.screenshot({ path: `${shotDir}/error.png` }) } catch { /* ignore */ }
  console.log(JSON.stringify(result, null, 2))
  process.exit(1)
}
