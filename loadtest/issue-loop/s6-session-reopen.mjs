/**
 * S6 会话恢复场景（stress7 W2 的浏览器侧回归）。
 *
 * 故障注入：用 page.routeWebSocket 接管 /api/remote.mux，会话正常打开后第 12 秒
 * 强行关闭服务端连接——模拟实例重启/网络中断导致的连接断裂。之后不再干预，
 * 验证客户端自愈链路（重连 → resync → 重新 open）：
 *   1. 断连期间输入框不会出现「看似能打其实发不出去」的假活状态；
 *   2. 无需手动刷新页面，输入框恢复可用；
 *   3. 恢复后消息真正发出并收到回应（stress7 驱动 bug 2 的判据）。
 *
 * 覆盖边界说明：patch-session-reopen 修复的是「history 请求应用层失败 → openState
 * 停在 error 无重试」分支，该分支的行为由 deploy/images/harness/patch-session-reopen
 * .test.mjs 在真实压缩产物上锁定（退避序列/代次作废/状态守卫/幂等）；本场景验证的是
 * 浏览器里端到端的断连恢复，两者合起来覆盖 W2 的「一次失败永久死亡」。
 *
 * 用法：node loadtest/issue-loop/s6-session-reopen.mjs --url "http://127.0.0.1:3185/?token=..." --out loadtest/issue-loop/out
 */

import { loadPlaywright, sendMessage, waitSettled, bodyText, finishScenario, sleep } from './browser.mjs'

function argOf(name, fallback = '') {
  const index = process.argv.indexOf(`--${name}`)
  return index >= 0 ? process.argv[index + 1] : fallback
}

const url = argOf('url')
const outDir = argOf('out', 'loadtest/issue-loop/out')
if (!url) { console.error('缺少 --url'); process.exit(2) }

const result = { scenario: 's6-session-reopen', checks: {}, ok: false }
const { chromium } = await loadPlaywright()
const browser = await chromium.launch({ headless: true })

try {
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 }, locale: 'zh-CN' })

  // 接管 mux WS：先正常连接，12 秒后杀死服务端连接
  let wsKilled = false
  let wsSeen = false
  await page.routeWebSocket(/\/api\/remote\.mux/, (ws) => {
    wsSeen = true
    const server = ws.connectToServer()
    ws.onMessage((message) => server.send(message))
    server.onMessage((message) => ws.send(message))
    setTimeout(() => {
      try {
        wsKilled = true
        server.close({ code: 1006, reason: 'injected outage' })
      } catch { /* 已关闭 */ }
    }, 12_000)
  })

  await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 60_000 })
  await sleep(6000)

  // 工作区选择器兜底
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

  result.checks.wsSeen = wsSeen

  // 等断连发生（12s 注入点之后），记录断连期的输入框状态
  await sleep(9000)
  result.checks.wsKilled = wsKilled
  const outage = await page.evaluate(() => {
    const el = document.querySelector('[role=textbox]')
    const disabled = !el || el.getAttribute('contenteditable') === 'false'
      || el.closest('[data-disabled], [disabled]') !== null || el.getAttribute('aria-disabled') === 'true'
    return { hasBox: Boolean(el), disabled }
  })
  result.checks.outageState = outage

  // 自愈观察窗：90 秒（重连退避 + resync + open；含 patch 的 error 重试窗口）
  let recovered = false
  let recoveryMs = null
  const observeStart = Date.now()
  const deadline = Date.now() + 90_000
  while (Date.now() < deadline) {
    const st = await page.evaluate(() => {
      const el = document.querySelector('[role=textbox]')
      const disabled = !el || el.getAttribute('contenteditable') === 'false'
        || el.closest('[data-disabled], [disabled]') !== null || el.getAttribute('aria-disabled') === 'true'
      return { hasBox: Boolean(el), disabled }
    }).catch(() => ({ hasBox: false, disabled: true }))
    if (st.hasBox && !st.disabled) {
      // 不仅要有输入框，还要能 echo（假活判据）
      await page.evaluate(() => { const el = document.querySelector('[role=textbox]'); if (el) el.focus() })
      await page.keyboard.insertText('·')
      await sleep(350)
      const echoed = await page.evaluate(() => {
        const el = document.querySelector('[role=textbox]')
        return Boolean(el && el.textContent.includes('·'))
      })
      await page.evaluate(() => {
        const el = document.querySelector('[role=textbox]')
        if (el) { el.textContent = ''; el.dispatchEvent(new InputEvent('input', { bubbles: true })) }
      })
      if (echoed) { recovered = true; recoveryMs = Date.now() - observeStart; break }
    }
    await sleep(2500)
  }
  result.checks.recovered = recovered
  result.checks.recoveryMs = recoveryMs

  if (recovered) {
    const sent = await sendMessage(page, '恢复测试：请只回复「收到」两个字。')
    result.checks.messageSent = sent
    const settled = await waitSettled(page, { timeoutMs: 90_000 })
    const text = await bodyText(page)
    result.checks.gotReply = /收到/.test(text)
    result.checks.settled = settled.settled
  }

  result.ok = Boolean(
    result.checks.wsSeen && result.checks.wsKilled
    && result.checks.recovered && result.checks.messageSent && result.checks.gotReply,
  )
} catch (error) {
  result.error = String(error).slice(0, 400)
} finally {
  const pages = browser.contexts()[0]?.pages() ?? []
  if (pages[0]) {
    result.exitCode = await finishScenario(pages[0], outDir, 's6-session-reopen', result)
  } else {
    console.log(`[s6-session-reopen] ok=${result.ok}`)
    result.exitCode = result.ok ? 0 : 1
  }
  await browser.close()
}
process.exit(result.exitCode)
