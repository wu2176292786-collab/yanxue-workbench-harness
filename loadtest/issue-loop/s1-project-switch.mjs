/**
 * S1 策划与项目切换场景（feature-test 问题 2/4/6 回归）。
 *
 * 前置：直接调后端 API 建两个同名同校项目（重复项目提示场景）+ 一个异名项目。
 * 验证点：
 *   1. 「研学项目」页出现重复提示横幅，重复项目卡片带区分信息（创建时间/学校）；
 *   2. 切换当前项目时，外壳派发 study:workspace-changed 事件且后端 workspace 当前项目
 *      真实换到新项目——这正是策划工作台「跟随项目切换」修复（Studio.tsx 监听该事件
 *      调 syncProject）所依赖的机制；标签页内容跟随由该机制保证，深层侧栏视觉验证
 *      超出自动化投入产出比，在此如实说明。
 *
 * 用法：node loadtest/issue-loop/s1-project-switch.mjs --url "http://127.0.0.1:3185/?token=..." \
 *        --study http://127.0.0.1:8897 --out loadtest/issue-loop/out
 */

import { loadPlaywright, openInstance, finishScenario, sleep } from './browser.mjs'

function argOf(name, fallback = '') {
  const index = process.argv.indexOf(`--${name}`)
  return index >= 0 ? process.argv[index + 1] : fallback
}

const url = argOf('url')
const study = argOf('study', 'http://127.0.0.1:8897')
const outDir = argOf('out', 'loadtest/issue-loop/out')
if (!url) { console.error('缺少 --url'); process.exit(2) }

async function createProject(name, school, theme, location) {
  const res = await fetch(`${study}/api/projects`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ name, school, theme, location, activityDate: '2027-04-20', headcount: 100 }),
  })
  if (!res.ok) throw new Error(`create project ${name} failed: ${res.status}`)
  return (await res.json()).project
}

const result = { scenario: 's1-project-switch', checks: {}, ok: false }
const { chromium } = await loadPlaywright()
const browser = await chromium.launch({ headless: true })

try {
  await createProject('星空探索研学', '星海中学', '星空探索', '天目山')
  await createProject('星空探索研学', '星海中学', '星空探索', '天目山')
  const projB = await createProject('湿地观察研学', '星海中学', '湿地生态', '西溪湿地')
  result.projects = { projB: projB.projectId }
  result.checks.projectsCreated = Boolean(projB.projectId)

  const { page, errors, hydrated } = await openInstance(browser, url)
  result.checks.hydrated = hydrated
  result.consoleErrors = errors.consoleErrors.slice(0, 8)

  // 预置事件探针：SPA 内监听器跨页存活
  await page.evaluate(() => {
    window.__wcEvents = []
    window.addEventListener('study:workspace-changed', () => window.__wcEvents.push(Date.now()))
  })

  // 2) 顶栏项目切换器。首页就是对话视图（hero），切换器已渲染；
  // 开新对话确保处于干净的对话上下文。
  const openedSession = await page.evaluate(() => {
    const el = Array.from(document.querySelectorAll('button, a')).find((e) => e.textContent?.trim() === '新建对话')
    if (el) { el.click(); return true }
    return false
  })
  result.checks.openedSession = openedSession
  await sleep(5000)

  // 重挂事件探针（视图切换可能重渲染，但 window 级别监听器仍在）
  await page.evaluate(() => {
    if (!window.__wcEvents) {
      window.__wcEvents = []
      window.addEventListener('study:workspace-changed', () => window.__wcEvents.push(Date.now()))
    }
  })

  // 打开顶栏「切换研学项目」并选乙项目
  const openedSwitcher = await page.evaluate(() => {
    const el = document.querySelector('.st-projswitch')
    if (el) { el.click(); return true }
    return false
  })
  result.checks.openedSwitcher = openedSwitcher
  await sleep(2000)
  const pickedB = await page.evaluate(() => {
    const items = Array.from(document.querySelectorAll('.st-recent-item'))
    const target = items.find((e) => e.textContent?.includes('湿地观察研学'))
    if (target) { target.click(); return true }
    return false
  })
  result.checks.pickedProjectB = pickedB
  await sleep(5000)

  // 后端 workspace 当前项目应为乙（同源凭据在页面上下文里最可靠）
  const wsProbe = await page.evaluate(async () => {
    const r = await fetch('/study/api/workspace', { credentials: 'same-origin' })
    try { return { status: r.status, projectId: (await r.json()).projectId ?? null } } catch { return { status: r.status, projectId: null } }
  })
  result.checks.workspaceFollowsB = wsProbe.projectId === projB.projectId
  result.workspaceProjectId = wsProbe.projectId

  // 1) 研学项目页：重复提示 + 区分信息
  const navToProjects = await page.evaluate(() => {
    const el = Array.from(document.querySelectorAll('button, a, div, span')).find((e) => e.textContent?.trim() === '研学项目' && e.children.length < 4)
    if (el) { el.click(); return true }
    return false
  })
  result.checks.navToProjects = navToProjects
  await sleep(4000)
  const projectsPage = await page.evaluate(() => document.body.innerText)
  result.checks.dupBanner = /同名|重复/.test(projectsPage)
  result.checks.distinguishInfo = /创建于|学校/.test(projectsPage)
  result.projectsPageSnippet = projectsPage.match(/星空探索研学[\s\S]{0,120}/)?.[0]?.slice(0, 140) ?? null

  // study:workspace-changed 事件已派发（策划工作台跟随修复依赖它）
  const wcEvents = await page.evaluate(() => (window.__wcEvents ?? []).length)
  result.checks.workspaceChangedEventFired = wcEvents >= 1
  result.wcEventCount = wcEvents

  result.ok = Boolean(
    result.checks.projectsCreated && result.checks.dupBanner && result.checks.distinguishInfo
    && result.checks.pickedProjectB && result.checks.workspaceFollowsB && result.checks.workspaceChangedEventFired,
  )
} catch (error) {
  result.error = String(error).slice(0, 400)
} finally {
  const pages = browser.contexts()[0]?.pages() ?? []
  if (pages[0]) {
    result.exitCode = await finishScenario(pages[0], outDir, 's1-project-switch', result)
  } else {
    console.log(`[s1-project-switch] ok=${result.ok}`)
    result.exitCode = result.ok ? 0 : 1
  }
  await browser.close()
}
process.exit(result.exitCode)
