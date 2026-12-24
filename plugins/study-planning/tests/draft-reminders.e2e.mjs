import { test } from 'node:test'
import assert from 'node:assert/strict'
import { resolve } from 'node:path'
import { build } from 'esbuild'
import { chromium } from 'playwright'

test('今日待办和站内消息各显示一条，只读打开相同草稿，改期后旧入口失效', async t => {
  const bundle = await build({ bundle: true, write: false, jsx: 'automatic', platform: 'browser',
    alias: { react: resolve('node_modules/react'), 'react-dom': resolve('node_modules/react-dom') },
    stdin: { resolveDir: process.cwd(), loader: 'tsx', contents: `
      import { createRoot } from 'react-dom/client'
      import { WorkspacePage } from '../study-material-design/src/client/workspace/WorkspacePage.tsx'
      import { apply } from './src/client/index.tsx'
      apply({effect:f=>f(), sidebarRightTabs:{register(){}}, slots:{inject(){}}})
      createRoot(document.getElementById('app')).render(<WorkspacePage useSessionList={f=>f({ids:[],byId:{}})} />)
    ` } })
  const browser = await chromium.launch({ executablePath: process.env.PLAYWRIGHT_EXECUTABLE_PATH })
  t.after(() => browser.close())
  const page = await browser.newPage()
  page.setDefaultTimeout(3000)
  const summary = { projectId: 'p', projectName: '湿地营', taskId: 't', expiresAt: Date.now() + 600000, kind: 'course' }
  const draft = { ...summary, values: { title: '私有目标' }, original: { title: '原值' }, day: 1, version: 'one' }
  const writes = []
  await page.route('http://studio.test/**', route => {
    const req = route.request()
    if (req.method() !== 'GET') writes.push(req.url())
    const path = new URL(req.url()).pathname
    if (path === '/') return route.fulfill({ contentType: 'text/html', body: '<div id="app"></div>' })
    if (path.endsWith('/draft-reminders')) return route.fulfill({ json: {
      todos: [{ ...summary, id: 'todo' }], messages: [{ ...summary, id: 'message' }],
    } })
    if (path.endsWith('/planning')) return route.fulfill({ json: {
      projectId: 'p', revision: 1, requirements: {}, tripDays: 1, stages: [], quality: { issues: [] }, itinerary: [],
    } })
    if (path.endsWith('/course-drafts')) return route.fulfill({ json: {
      drafts: [draft, { ...draft, taskId: 'other', values: { title: '无关草稿' } }], shared: [],
    } })
    if (path.endsWith('/overview')) return route.fulfill({ json: { stats: {}, projects: [], todos: [], schedule: { items: [] } } })
    return route.fulfill({ json: { plugins: [], projects: [] } })
  })
  await page.goto('http://studio.test/')
  await page.addScriptTag({ content: bundle.outputFiles[0].text })
  const todo = page.locator('section[aria-labelledby="ws-todo-title"] button').filter({ hasText: '湿地营' })
  const panel = page.getByRole('dialog')
  await todo.waitFor()
  for (const channel of ['todo', 'message']) {
    if (channel === 'message') await page.getByRole('button', { name: '站内消息' }).click()
    const row = channel === 'todo' ? todo : panel.getByRole('button', { name: /湿地营/ })
    await row.waitFor()
    assert.equal(await row.count(), 1)
    assert.doesNotMatch(await row.innerText(), /私有目标|原值/)
    await row.click()
    await panel.getByText('继续处理').waitFor()
    assert.match(await panel.innerText(), /私有目标/)
    assert.doesNotMatch(await panel.innerText(), /无关草稿|继续处理第/)
    await panel.getByText('关闭').click()
    await panel.waitFor({ state: 'detached' })
  }
  draft.expiresAt += 6 * 86400000
  await todo.click()
  await panel.getByText(/提醒已失效/).waitFor()
  assert.doesNotMatch(await panel.innerText(), /私有目标|无关草稿/)
  assert.deepEqual(writes, [])
})
