/**
 * S5 失败报错展示场景（feature-test T2 回归）：生图上游返回 502 + 网关机器码 JSON
 * （[YX:upstream_error] / yanxue_gateway_error / request_id），界面必须展示人话，
 * 不得泄露原始机器码。
 *
 * 验证点：
 *   1. 工具卡/会话里出现人话失败说明（「模型服务暂时不可用」类）；
 *   2. 正文不出现 YX:upstream_error、yanxue_gateway_error、request_id、req_mock 字样；
 *   3. Agent 的后续说明也是人话，不把内部细节抛给用户。
 *
 * 用法：node loadtest/issue-loop/s5-failtest.mjs --url "http://127.0.0.1:3185/?token=..." --out loadtest/issue-loop/out
 */

import { loadPlaywright, openInstance, sendMessage, waitSettled, bodyText, finishScenario, clickNewConversation, sleep } from './browser.mjs'

function argOf(name, fallback = '') {
  const index = process.argv.indexOf(`--${name}`)
  return index >= 0 ? process.argv[index + 1] : fallback
}

const url = argOf('url')
const outDir = argOf('out', 'loadtest/issue-loop/out')
if (!url) { console.error('缺少 --url'); process.exit(2) }

const MACHINE_LEAKS = ['YX:upstream_error', 'yanxue_gateway_error', 'request_id', 'req_mock', 'PI_AI_ERROR']

const result = { scenario: 's5-failtest', checks: {}, ok: false }
const { chromium } = await loadPlaywright()
const browser = await chromium.launch({ headless: true })

try {
  const { page, errors, hydrated } = await openInstance(browser, url)
  result.checks.hydrated = hydrated
  result.consoleErrors = errors.consoleErrors.slice(0, 10)

  await clickNewConversation(page).catch(() => false)
  await sleep(1500)

  const sent = await sendMessage(page, '场景-失败展示：请生成一张海报，提示词必须包含 FAILTEST 这个词。')
  result.checks.messageSent = sent
  if (!sent) throw new Error('输入框假死或消息未送达')

  const settled = await waitSettled(page, { timeoutMs: 180_000 })
  result.checks.settled = settled.settled

  const text = await bodyText(page)
  result.checks.plainFailureShown = /暂时不可用|生成失败|稍后重试/.test(text)
  result.leaks = MACHINE_LEAKS.filter((leak) => text.includes(leak))
  result.checks.noMachineLeak = result.leaks.length === 0
  result.tail = text.slice(-600)

  result.ok = Boolean(
    result.checks.hydrated && result.checks.messageSent && result.checks.settled
    && result.checks.plainFailureShown && result.checks.noMachineLeak,
  )
} catch (error) {
  result.error = String(error).slice(0, 400)
} finally {
  const pages = browser.contexts()[0]?.pages() ?? []
  if (pages[0]) {
    result.exitCode = await finishScenario(pages[0], outDir, 's5-failtest', result)
  } else {
    console.log(`[s5-failtest] ok=${result.ok}`)
    result.exitCode = result.ok ? 0 : 1
  }
  await browser.close()
}
process.exit(result.exitCode)
