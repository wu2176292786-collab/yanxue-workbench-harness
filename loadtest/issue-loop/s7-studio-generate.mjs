/**
 * S7 图像工作台端到端：加载 → 生成请求 → 响应渲染 → 画布落图（工作包 2-4 验收用）。
 *
 * 验证点：
 *   1. 「云端生图工作台」标签页能打开，物料工作台网格（.dsh-ig-workbench）出现；
 *   2. 选一种物料（海报）、填必填内容，点「生成」；
 *   3. mock 生图端点收到一次真实请求（/v1/images/generations，零费用）；
 *   4. 返回的图在预览画布上渲染（画布/预览里出现 img），且会话/工作台不出现错误文案；
 *   5. 页面加载全程无 SyntaxError（layout 构建期补丁产物必须可执行）。
 *
 * 用法：node loadtest/issue-loop/s7-studio-generate.mjs --url "http://127.0.0.1:3185/?token=..." \
 *        --mock http://127.0.0.1:8899 --out loadtest/issue-loop/out
 *
 * mock 计数接口见 mock-llm-issue-loop.mjs 的 /mock-stats（若 mock 不支持则该检查跳过并注明）。
 */

import { loadPlaywright, openInstance, sleep, bodyText, finishScenario } from './browser.mjs'

function argOf(name, fallback = '') {
  const index = process.argv.indexOf(`--${name}`)
  return index >= 0 ? process.argv[index + 1] : fallback
}

const url = argOf('url')
const mock = argOf('mock', '')
const study = argOf('study', 'http://127.0.0.1:8897')
const outDir = argOf('out', 'loadtest/issue-loop/out')
// --skip-generate：负控运行。走完全部前置步骤但不点「生成」——门禁必须判失败
//（imageRendered=false、mockImageCalls=0），用来证明门禁不是空转也绿。
const skipGenerate = process.argv.includes('--skip-generate')
if (!url) { console.error('缺少 --url'); process.exit(2) }

const result = { scenario: 's7-studio-generate', checks: {}, ok: false }
const { chromium } = await loadPlaywright()
const browser = await chromium.launch({ headless: true })

async function clickByText(page, text, { tag = 'button,div,span,li,a', exact = false } = {}) {
  return page.evaluate(({ text, tag, exact }) => {
    const els = Array.from(document.querySelectorAll(tag))
    const el = els.find((e) => {
      const t = e.textContent.trim()
      return exact ? t === text : t.includes(text)
    })
    if (el) { el.click(); return true }
    return false
  }, { text, tag, exact })
}

try {
  const statsBefore = mock
    ? await fetch(`${mock}/mock-stats`).then((r) => r.json()).catch(() => null)
    : null

  // 0) 物料工作台必须有当前项目才渲染物料表单：先建项目，再在 UI 里选中它。
  //    项目名带时间戳：同一数据卷反复回归时不会因重名选到旧项目。
  const projectName = `湿地观鸟研学营-${Date.now().toString(36)}`
  const createRes = await fetch(`${study}/api/projects`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      name: projectName, school: '阳光实验小学', theme: '湿地生态与候鸟观察',
      activityDate: '2027-04-12', location: '崇明东滩湿地公园', audience: '小学四年级', headcount: 120,
    }),
  })
  if (!createRes.ok) throw new Error(`建项目失败: ${createRes.status}`)
  const created = (await createRes.json()).project
  result.projectId = created?.projectId ?? null
  result.checks.projectCreated = Boolean(result.projectId)

  const { page, errors, hydrated } = await openInstance(browser, url)
  result.checks.hydrated = hydrated
  result.consoleErrors = errors.consoleErrors.slice(0, 10)
  result.checks.noSyntaxError = !errors.consoleErrors.some((line) => /SyntaxError|Invalid or unexpected token/.test(line))

  // 用顶栏项目切换器选中刚建的项目（与 s1 同机制）
  const openedSwitcher = await page.evaluate(() => {
    const el = document.querySelector('.st-projswitch')
    if (el) { el.click(); return true }
    return false
  })
  await sleep(2500)
  const pickedProject = await page.evaluate((name) => {
    const items = Array.from(document.querySelectorAll('.st-recent-item'))
    const target = items.find((e) => e.textContent?.includes(name))
    if (target) { target.click(); return true }
    return false
  }, projectName)
  result.checks.projectPicked = openedSwitcher && pickedProject
  await sleep(3000)

  // 1) 打开生图工作台：studio 由输入框旁的图像快捷钮（aria-label「打开图像工作台」，
  //    class dsh-image-quick-button）开关；「生图」胶囊只是模型选择器，点它会弹模型菜单。
  let opened = false
  for (let attempt = 0; attempt < 6 && !opened; attempt++) {
    opened = await page.evaluate(() => Boolean(document.querySelector('.dsh-ig-workbench')))
    if (opened) break
    const clicked = await page.evaluate(() => {
      const btn = document.querySelector('button.dsh-image-quick-button')
        ?? document.querySelector('button[aria-label="打开图像工作台"]')
      if (!btn || btn.disabled) return false
      btn.click()
      return true
    })
    if (!clicked) {
      // 回退：部分版本快捷钮 aria-label 为英文
      await page.evaluate(() => {
        const btn = Array.from(document.querySelectorAll('button'))
          .find((b) => /image studio|图像工作台/i.test(b.getAttribute('aria-label') ?? ''))
        if (btn) btn.click()
      })
    }
    await sleep(2000)
    opened = await page.evaluate(() => Boolean(document.querySelector('.dsh-ig-workbench')))
  }
  result.checks.workbenchLoaded = opened
  if (!opened) {
    result.openDebug = await page.evaluate(() => ({
      quickButton: Boolean(document.querySelector('button.dsh-image-quick-button')),
      ariaCandidates: Array.from(document.querySelectorAll('button[aria-label]'))
        .map((b) => b.getAttribute('aria-label')).filter(Boolean).slice(0, 20),
    }))
    throw new Error('找不到生图工作台网格（.dsh-ig-workbench）')
  }

  // 2) 物料工作台模式：选择「宣传海报」物料，填必填项。
  //    窄布局下物料库收在顶部选择器菜单里：先点开 .yx-ms-picker，再点菜单里的物料项。
  await sleep(2000)
  const gridState = await page.evaluate(() => ({
    narrow: document.querySelector('[data-yx-narrow]')?.getAttribute('data-yx-narrow') ?? null,
    mode: document.querySelector('[data-yx-mode]')?.getAttribute('data-yx-mode') ?? null,
    view: document.querySelector('[data-yx-view]')?.getAttribute('data-yx-view') ?? null,
  }))
  result.gridState = gridState

  if (gridState.narrow === '1') {
    await page.evaluate(() => document.querySelector('.yx-ms-picker')?.click())
    await sleep(800)
  }
  const materialClicked = await page.evaluate(() => {
    const candidates = Array.from(document.querySelectorAll('.yx-ms-item'))
    const visible = candidates.filter((el) => el.offsetParent !== null)
    const target = visible.find((el) => el.querySelector('.yx-ms-item-name')?.textContent?.trim() === '宣传海报')
    if (!target) return { clicked: false, visibleCount: visible.length, names: visible.map((e) => e.textContent?.trim()).slice(0, 20) }
    target.click()
    return { clicked: true }
  })
  result.checks.materialClicked = Boolean(materialClicked.clicked)
  result.materialDebug = materialClicked
  await sleep(1500)

  // 填必填输入框：界面上标红的必填项；用 placeholder/label 无法通用，直接填所有空文本输入
  const filled = await page.evaluate(() => {
    let count = 0
    const inputs = Array.from(document.querySelectorAll('input[type=text], input:not([type]), textarea'))
    for (const el of inputs) {
      if (el.offsetParent === null) continue
      if (el.value && el.value.trim()) continue
      const label = (el.closest('label')?.textContent ?? '') + (el.placeholder ?? '') + (el.getAttribute('aria-label') ?? '')
      if (/主视觉|参考|搜索/.test(label)) continue
      if (!/必|必填/.test(label) && inputs.length > 6) continue
      el.focus()
      el.value = '湿地观鸟研学营'
      el.dispatchEvent(new Event('input', { bubbles: true }))
      el.dispatchEvent(new Event('change', { bubbles: true }))
      count++
    }
    return count
  })
  result.checks.fieldsFilled = filled

  // 3) 点「生成」——限定在物料工作台的作用域里找（评审 P2-3：全页面找首个 /^生成/
  //    会把别的生成入口误当成功）；渲染基线快照也在点击前采，渲染判定只认新增的图。
  await sleep(600)
  const baselineImgs = await page.evaluate(() => {
    const bench = document.querySelector('.dsh-ig-workbench')
    if (!bench) return []
    return Array.from(bench.querySelectorAll('img')).map((img) => img.currentSrc || img.src)
  })
  const generateClicked = skipGenerate
    ? await page.evaluate(() => {
        // 负控：确认按钮存在但故意不点——门禁必须因没有新图/没有 mock 调用而判失败。
        const bench = document.querySelector('.dsh-ig-workbench')
        return Boolean(bench && Array.from(bench.querySelectorAll('button'))
          .find((b) => !b.disabled && b.offsetParent !== null && /^生成/.test(b.textContent.trim())))
      })
    : await page.evaluate(() => {
        const bench = document.querySelector('.dsh-ig-workbench')
        if (!bench) return false
        const buttons = Array.from(bench.querySelectorAll('button'))
        const el = buttons.find((b) => !b.disabled && b.offsetParent !== null && /^生成/.test(b.textContent.trim()))
        if (el) { el.click(); return true }
        return false
      })
  result.checks.generateClicked = generateClicked
  result.negativeControl = skipGenerate
  if (!generateClicked) throw new Error('物料工作台内找不到可用的「生成」按钮')

  // 4) 等出图：只认「这次点击之后新增」的已完成图像（评审 P2-3：任意旧 img 也会假性满足）。
  //    判定：src 不在点击前快照里，且 complete && naturalWidth>0（真实解码完成）。
  const deadline = Date.now() + (skipGenerate ? 10_000 : 90_000)
  let rendered = false
  while (Date.now() < deadline) {
    rendered = await page.evaluate((before) => {
      const bench = document.querySelector('.dsh-ig-workbench')
      if (!bench) return false
      const baseline = new Set(before)
      return Array.from(bench.querySelectorAll('img')).some((img) => {
        const src = img.currentSrc || img.src
        if (!src || baseline.has(src)) return false
        if (!(src.startsWith('blob:') || src.startsWith('data:') || src.startsWith('http'))) return false
        return img.complete && img.naturalWidth > 0
      })
    }, baselineImgs)
    if (rendered) break
    await sleep(2000)
  }
  result.checks.imageRendered = rendered

  // 5) mock 端确实被调用。mock 模式（--mock 提供时）下这是硬门禁：
  //    读不到 /mock-stats 或计数没涨都判失败，不允许「跳过即绿」（评审 P2-3）。
  if (mock) {
    if (!statsBefore) {
      result.checks.mockCalled = false
      result.checks.mockStatsNote = 'mock-stats 读不到（接口不通或无 imageGenerations 字段），mock 模式下不得判 ok'
    } else {
      const statsAfter = await fetch(`${mock}/mock-stats`).then((r) => r.json()).catch(() => null)
      if (statsAfter && typeof statsBefore.imageGenerations === 'number' && typeof statsAfter.imageGenerations === 'number') {
        result.checks.mockImageCalls = statsAfter.imageGenerations - statsBefore.imageGenerations
        result.checks.mockCalled = result.checks.mockImageCalls >= 1
      } else {
        result.checks.mockCalled = false
        result.checks.mockStatsNote = 'mock-stats 无 imageGenerations 字段，mock 模式下不得判 ok'
      }
    }
  } else {
    result.checks.mockStatsNote = '未提供 --mock：非 mock 模式运行，mock 计数不参与判定'
  }

  const text = await bodyText(page)
  result.checks.noErrorCopy = !/生成设计执行失败|积分服务暂时不可用/.test(text)
  result.tail = text.slice(-400)

  result.ok = Boolean(
    result.checks.hydrated && result.checks.noSyntaxError && result.checks.workbenchLoaded
    && result.checks.materialClicked && result.checks.generateClicked && result.checks.imageRendered
    && result.checks.noErrorCopy
    && (!mock || result.checks.mockCalled === true),
  )
} catch (error) {
  result.error = String(error).slice(0, 400)
} finally {
  const pages = browser.contexts()[0]?.pages() ?? []
  if (pages[0]) {
    result.exitCode = await finishScenario(pages[0], outDir, 's7-studio-generate', result)
  } else {
    console.log(`[s7-studio-generate] ok=${result.ok}（无页面可截图）`)
    result.exitCode = result.ok ? 0 : 1
  }
  await browser.close()
}
process.exit(result.exitCode)
