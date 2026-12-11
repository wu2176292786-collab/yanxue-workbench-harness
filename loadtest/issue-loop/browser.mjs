/**
 * issue-loop 场景驱动的公共浏览器层（Playwright）。
 *
 * 修复了 stress7 驱动器已确认的两个 bug：
 *   1. 审批点击计数跨步骤累计——approveGates 返回当次点击数，调用方按步骤归零；
 *   2. 输入框假死被误判为步骤完成——sendMessage 必须验证「文本离开输入框且进入会话」，
 *      未验证通过即判失败，绝不当成功上报。
 *
 * 每个场景拿到的 page 已经：登录（token URL 换 cookie）、选择工作区、 hydration 完成。
 */

import fs from 'node:fs'
import path from 'node:path'

export async function loadPlaywright() {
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

export const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

export async function openInstance(browser, url, { viewportWidth = 1440 } = {}) {
  const page = await browser.newPage({ viewport: { width: viewportWidth, height: 900 }, locale: 'zh-CN' })
  const errors = { consoleErrors: [], failedRequests: [], badResponses: [] }
  page.on('console', (msg) => { if (msg.type() === 'error') errors.consoleErrors.push(msg.text().slice(0, 300)) })
  page.on('requestfailed', (req) => { errors.failedRequests.push(`${req.method()} ${req.url().replace(/token=[^&]+/, 'token=[redacted]')} — ${req.failure()?.errorText ?? ''}`) })
  page.on('response', (res) => {
    if (res.status() >= 400) errors.badResponses.push(`${res.status()} ${res.url().replace(/token=[^&]+/, 'token=[redacted]')}`)
  })

  await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 60_000 })
  await sleep(5000)

  // 工作区选择器（compose 注入了默认工作区，正常不该出现；出现就点掉）
  const pickerOpen = await page.evaluate(() => /选择工作区目录|选择一个工作区开始/.test(document.body.innerText))
  if (pickerOpen) {
    await page.evaluate(() => {
      const el = Array.from(document.querySelectorAll('button, div, li, span')).find((e) => e.textContent.trim() === '主目录' && e.children.length < 5)
      if (el) el.click()
    })
    await sleep(800)
    await page.evaluate(() => {
      const el = Array.from(document.querySelectorAll('button')).find((e) => e.textContent.trim() === '打开')
      if (el) el.click()
    })
    await sleep(4000)
  }

  // hydration 沉降：输入框可 echo 为止（最多 90s，覆盖 W2 重试窗口的一部分）
  let hydrated = false
  const deadline = Date.now() + 90_000
  while (Date.now() < deadline) {
    const st = await page.evaluate(() => {
      const el = document.querySelector('[role=textbox]')
      const disabled = !el || el.getAttribute('contenteditable') === 'false'
        || el.closest('[data-disabled], [disabled]') !== null || el.getAttribute('aria-disabled') === 'true'
      const bodyText = document.body.innerText
      return {
        hasBox: Boolean(el), disabled,
        errorHint: /会话加载失败/.test(bodyText),
        loadingHint: /正在加载，请稍候/.test(bodyText),
      }
    }).catch(() => ({ hasBox: false, disabled: true }))
    if (st.hasBox && !st.disabled && !st.loadingHint) { hydrated = true; break }
    await sleep(1500)
  }
  return { page, errors, hydrated }
}

export function bodyText(page) {
  return page.evaluate(() => document.body.innerText)
}

/**
 * 发消息并验证送达。返回 true = 文本已离开输入框并出现在会话里；
 * 返回 false = 输入框假死或未送达——调用方必须把场景判失败（stress7 驱动 bug 2 的修复）。
 */
export async function sendMessage(page, text, { timeoutMs = 12_000 } = {}) {
  // echo 探针：输入框必须能回显字符才继续
  let ready = false
  for (let probe = 0; probe < 5; probe++) {
    await page.evaluate(() => { const el = document.querySelector('[role=textbox]'); if (el) el.focus() })
    await page.keyboard.insertText('·')
    await sleep(350)
    const echoed = await page.evaluate(() => {
      const el = document.querySelector('[role=textbox]')
      return Boolean(el && el.textContent.includes('·'))
    })
    if (echoed) {
      await page.evaluate(() => {
        const el = document.querySelector('[role=textbox]')
        if (el) { el.textContent = ''; el.dispatchEvent(new InputEvent('input', { bubbles: true })) }
      })
      ready = true
      break
    }
    await sleep(2500)
  }
  if (!ready) return false

  await page.evaluate(() => { const el = document.querySelector('[role=textbox]'); if (el) el.focus() })
  await page.keyboard.insertText(text)
  await sleep(600)
  await page.keyboard.press('Enter')

  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    await sleep(1500)
    const st = await page.evaluate((head) => {
      const el = document.querySelector('[role=textbox]')
      return {
        composerEmpty: !el || el.textContent.trim().length === 0,
        inBody: document.body.innerText.includes(head),
      }
    }, text.slice(0, 18))
    if (st.composerEmpty && st.inBody) return true
  }
  return false
}

/** 点击「允许一次」审批门。返回本次点击数——调用方按步骤累计，不跨步骤（stress7 驱动 bug 1 的修复）。 */
export async function approveGates(page) {
  return page.evaluate(() => {
    const btns = Array.from(document.querySelectorAll('button')).filter((b) => !b.disabled && b.textContent.trim() === '允许一次')
    for (const b of btns) b.click()
    return btns.length
  })
}

/** 等正文出现 needle；期间自动点审批门。返回 { found, gateClicks, text }。 */
export async function waitForText(page, needle, { timeoutMs = 120_000, approve = true, label = needle } = {}) {
  const deadline = Date.now() + timeoutMs
  let gateClicks = 0
  let text = ''
  while (Date.now() < deadline) {
    text = await bodyText(page).catch(() => '')
    if (text.includes(needle)) return { found: true, gateClicks, text }
    if (approve) {
      const n = await approveGates(page).catch(() => 0)
      gateClicks += n
    }
    await sleep(2500)
  }
  return { found: false, gateClicks, text, timeout: label }
}

/** 会话是否空闲（不在「深度求索中」且正文长度两轮不变）。 */
export async function waitSettled(page, { timeoutMs = 180_000, approve = true } = {}) {
  const deadline = Date.now() + timeoutMs
  let lastLen = -1
  let stable = 0
  let gateClicks = 0
  while (Date.now() < deadline) {
    const st = await page.evaluate(() => ({
      seeking: /深度求索中/.test(document.body.innerText),
      len: document.body.innerText.length,
    })).catch(() => ({ seeking: true, len: -1 }))
    if (!st.seeking) {
      if (st.len === lastLen) stable += 1
      else stable = 0
      if (stable >= 3) return { settled: true, gateClicks }
    } else {
      stable = 0
    }
    lastLen = st.len
    if (approve) gateClicks += await approveGates(page).catch(() => 0)
    await sleep(4000)
  }
  return { settled: false, gateClicks }
}

export async function clickNewConversation(page) {
  return page.evaluate(() => {
    const el = Array.from(document.querySelectorAll('button, a, div')).find((e) => e.textContent.trim() === '新建对话' && e.children.length < 4)
    if (el) { el.click(); return true }
    return false
  })
}

export function writeResult(outDir, name, result) {
  fs.mkdirSync(outDir, { recursive: true })
  const file = path.join(outDir, `${name}.json`)
  fs.writeFileSync(file, JSON.stringify(result, null, 2))
  return file
}

/** 标准场景收尾：截图 + 结果 JSON + 退出码。 */
export async function finishScenario(page, outDir, name, result) {
  try {
    await page.screenshot({ path: path.join(outDir, `${name}.png`) })
  } catch { /* 截图失败不掩盖结论 */ }
  const file = writeResult(outDir, name, result)
  console.log(`[${name}] ok=${result.ok} -> ${file}`)
  return result.ok ? 0 : 1
}
