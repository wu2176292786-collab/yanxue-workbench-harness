import { test } from 'node:test'
import assert from 'node:assert/strict'
import { build } from 'esbuild'
import { chromium } from 'playwright'

test('待核实批次只读查看差异、最新课程、退出和权限失效', async t => {
  const bundle = await build({ bundle: true, write: false, jsx: 'automatic', platform: 'browser',
    stdin: { resolveDir: process.cwd(), loader: 'tsx', contents: `
      import { createRoot } from 'react-dom/client'
      import { AgentActivity } from './src/client/Studio.tsx'
      const projectId = 'p_1'
      const output = JSON.stringify({ projectId, batch: 'update:0123456789', unverified: true })
      const calls = [{ name: 'study_planning_update', status: 'succeeded', refs: { projectId }, output }]
      createRoot(document.getElementById('app')).render(<AgentActivity sessionId="s" projectId={projectId} revision={7}
        onLatest={() => window.opened = true} useProjection={() => ({ sessionId: 's', calls })} />)
    ` } })
  const browser = await chromium.launch({ executablePath: process.env.PLAYWRIGHT_EXECUTABLE_PATH })
  t.after(() => browser.close())
  const page = await browser.newPage()
  page.setDefaultTimeout(2000)
  const requests = []
  let revoked = false
  await page.route('http://studio.test/**', route => {
    const req = route.request()
    if (req.url().endsWith('/')) return route.fulfill({ contentType: 'text/html', body: '<div id="app"></div>' })
    requests.push(req.method() + ' ' + new URL(req.url()).pathname)
    if (revoked) return route.fulfill({ status: 403, json: { message: '私密错误' } })
    return route.fulfill({ json: { projectId: 'p_1', revision: 9, unverified: true, expiresAt: Date.now() + 60_000,
      changes: [{ label: '课程目标', proposed: '记录三种候鸟', current: '观察鸟群' }], latest: [] } })
  })
  await page.goto('http://studio.test/')
  await page.addScriptTag({ content: bundle.outputFiles[0].text })
  const click = name => page.getByRole('button', { name, exact: true }).click()
  await click('查看差异')
  await page.getByText('记录三种候鸟', { exact: true }).waitFor()
  assert.match(await page.locator('body').innerText(), /保存结果待核实[\s\S]*观察鸟群/)
  await click('取消处理')
  assert.doesNotMatch(await page.locator('body').innerText(), /记录三种候鸟/)
  await click('查看最新内容')
  await page.waitForFunction(() => window.opened)
  await click('查看差异')
  await page.getByText('记录三种候鸟', { exact: true }).waitFor()
  revoked = true
  await click('重新核对')
  await page.getByText('当前无法继续处理这项修改。').waitFor()
  assert.doesNotMatch(await page.locator('body').innerText(), /观察鸟群|记录三种候鸟|私密错误|查看差异/)
  assert.ok(requests.length >= 3 && requests.every(r => r === 'GET /study/api/projects/p_1/planning/course-check/update%3A0123456789'))
})
