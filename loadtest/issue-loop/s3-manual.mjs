/**
 * S3 手册生成场景（stress7 W1 回归）：模型发出的 manual 参数是末尾缺括号的双重编码
 * JSON——服务端 json-repair 修复后应一次通过，不进入「校验打回→重试→再打回」的死循环。
 *
 * 验证点：
 *   1. study_generate_manual 一次成功（mock 连续失败重试脚本不会触发第二次提交）；
 *   2. 会话里出现手册文件链接（PDF/DOCX）；
 *   3. 全文没有「生成连续失败」「校验」打回痕迹，没有反复重试的刷屏。
 *
 * 用法：node loadtest/issue-loop/s3-manual.mjs --url "http://127.0.0.1:3185/?token=..." --out loadtest/issue-loop/out
 */

import { loadPlaywright, openInstance, sendMessage, waitSettled, bodyText, finishScenario, clickNewConversation, sleep } from './browser.mjs'

function argOf(name, fallback = '') {
  const index = process.argv.indexOf(`--${name}`)
  return index >= 0 ? process.argv[index + 1] : fallback
}

const url = argOf('url')
const outDir = argOf('out', 'loadtest/issue-loop/out')
if (!url) { console.error('缺少 --url'); process.exit(2) }

const result = { scenario: 's3-manual', checks: {}, ok: false }
const { chromium } = await loadPlaywright()
const browser = await chromium.launch({ headless: true })

try {
  const { page, errors, hydrated } = await openInstance(browser, url)
  result.checks.hydrated = hydrated
  result.consoleErrors = errors.consoleErrors.slice(0, 10)

  await clickNewConversation(page).catch(() => false)
  await sleep(1500)

  const sent = await sendMessage(page, '场景-手册：请为星空探索研学生成学生手册，包含封面、日程、任务卡和安全须知。')
  result.checks.messageSent = sent
  if (!sent) throw new Error('输入框假死或消息未送达')

  const settled = await waitSettled(page, { timeoutMs: 300_000 })
  result.checks.settled = settled.settled

  const text = await bodyText(page)
  result.checks.manualGenerated = /手册已经生成/.test(text)
  result.checks.hasFileRef = /study-manual\/files|\.pdf|\.docx/i.test(text)
  result.checks.noFailureLoop = !/连续失败|没有生成|校验/.test(text)
  result.checks.notGaveUp = !/gave-up|停下来/.test(text)
  // 重试风暴检测：工具卡片「失败」出现次数
  result.checks.failureCount = (text.match(/执行失败|生成失败/g) ?? []).length
  result.checks.noRetryStorm = result.checks.failureCount <= 1
  result.tail = text.slice(-600)

  result.ok = Boolean(
    result.checks.hydrated && result.checks.messageSent && result.checks.settled
    && result.checks.manualGenerated && result.checks.noFailureLoop && result.checks.noRetryStorm,
  )
} catch (error) {
  result.error = String(error).slice(0, 400)
} finally {
  const pages = browser.contexts()[0]?.pages() ?? []
  if (pages[0]) {
    result.exitCode = await finishScenario(pages[0], outDir, 's3-manual', result)
  } else {
    console.log(`[s3-manual] ok=${result.ok}`)
    result.exitCode = result.ok ? 0 : 1
  }
  await browser.close()
}
process.exit(result.exitCode)
