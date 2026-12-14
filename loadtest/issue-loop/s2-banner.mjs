/**
 * S2 超宽条幅场景：模型出不了 50:7，产品方案是生成宽底图 → 服务端按内容带裁切 → 登记。
 *
 * 验证点：
 *   1. 会话能走通 generate_image → study_register_asset(targetRatio 7.14) 且不报重复失败；
 *   2. 后端素材中心里出现该素材，实测宽高比 ≈ 7.14（裁切真实发生）；
 *   3. Agent 的总结如实提到裁切（诚实交付），不说「模型直接生成了 50:7」。
 *
 * 用法：node loadtest/issue-loop/s2-banner.mjs --url "http://127.0.0.1:3185/?token=..." \
 *        --study http://127.0.0.1:8897 --out loadtest/issue-loop/out
 */

import { loadPlaywright, openInstance, sendMessage, waitSettled, bodyText, finishScenario, clickNewConversation, sleep } from './browser.mjs'

function argOf(name, fallback = '') {
  const index = process.argv.indexOf(`--${name}`)
  return index >= 0 ? process.argv[index + 1] : fallback
}

const url = argOf('url')
const study = argOf('study', 'http://127.0.0.1:8897')
const outDir = argOf('out', 'loadtest/issue-loop/out')
if (!url) { console.error('缺少 --url'); process.exit(2) }

const result = { scenario: 's2-banner', checks: {}, ok: false }
const { chromium } = await loadPlaywright()
const browser = await chromium.launch({ headless: true })

try {
  const { page, errors, hydrated } = await openInstance(browser, url)
  result.checks.hydrated = hydrated
  result.consoleErrors = errors.consoleErrors.slice(0, 10)

  await clickNewConversation(page).catch(() => false)
  await sleep(1500)

  const sent = await sendMessage(page, '场景-超宽条幅：星空探索营下周开营，需要一条 50:7 的横幅，请生成并登记进素材中心。')
  result.checks.messageSent = sent
  if (!sent) throw new Error('输入框假死或消息未送达（sendMessage 验证失败）')

  const settled = await waitSettled(page, { timeoutMs: 240_000 })
  result.checks.settled = settled.settled
  result.checks.gateClicks = settled.gateClicks

  const text = await bodyText(page)
  result.checks.mentionsRegister = /素材中心/.test(text)
  result.checks.mentionsCrop = /裁切/.test(text)
  result.checks.noRetryStorm = (text.match(/登记失败/g) ?? []).length <= 1
  result.checks.honest = !/直接生成.{0,12}(50:7|7\.14)/.test(text)
  result.tail = text.slice(-600)

  // 后端断言：素材真实落库且宽高比 ≈ 7.14
  const assetsRes = await fetch(`${study}/api/assets?limit=50`).then((r) => r.json()).catch(() => null)
  const assets = Array.isArray(assetsRes?.assets) ? assetsRes.assets : Array.isArray(assetsRes) ? assetsRes : []
  const banner = assets.find((a) => String(a?.name ?? a?.filename ?? '').includes('横幅'))
  result.checks.assetRegistered = Boolean(banner)
  if (banner) {
    result.asset = { id: banner.id, filename: banner.filename, width: banner.width, height: banner.height }
    if (banner.width && banner.height) {
      const ratio = banner.width / banner.height
      result.checks.ratio = Number(ratio.toFixed(2))
      result.checks.ratioOk = ratio > 6.6 && ratio < 7.7
    }
    // url 前缀修复（T5）：登记后的 url 应能经实例代理访问
    if (banner.url) {
      result.checks.assetUrlRaw = String(banner.url).slice(0, 80)
      const proxied = String(banner.url).startsWith('/api/files/') ? `/study/files${banner.url}` : banner.url
      const base = new URL(url).origin
      const fileRes = await fetch(`${base}${proxied}`, { headers: { cookie: '' } }).catch(() => null)
      // 直接访问实例走 token 鉴权；这里只验证后端原始 url 是 /api/files 形式、前缀重写逻辑存在
      result.checks.assetUrlShape = String(banner.url).startsWith('/api/files/')
    }
  }

  result.ok = Boolean(
    result.checks.hydrated && result.checks.messageSent && result.checks.settled
    && result.checks.mentionsCrop && result.checks.noRetryStorm && result.checks.honest
    && result.checks.assetRegistered && result.checks.ratioOk,
  )
} catch (error) {
  result.error = String(error).slice(0, 400)
} finally {
  const pages = browser.contexts()[0]?.pages() ?? []
  if (pages[0]) {
    result.exitCode = await finishScenario(pages[0], outDir, 's2-banner', result)
  } else {
    console.log(`[s2-banner] ok=${result.ok}（无页面可截图）`)
    result.exitCode = result.ok ? 0 : 1
  }
  await browser.close()
}
process.exit(result.exitCode)
