import { test } from 'node:test'
import assert from 'node:assert/strict'
import { build } from 'esbuild'
import { chromium } from 'playwright'

test('创建者选择成员后确认分享，接收人只能看差异，撤销后重开旧入口不展示正文', async t => {
  const bundle = await build({ bundle: true, write: false, jsx: 'automatic', platform: 'browser',
    stdin: { resolveDir: process.cwd(), loader: 'tsx', contents: `
      import { createRoot } from 'react-dom/client'
      import { CurriculumStage } from './src/client/stages/Curriculum.tsx'
      const snap = {projectId:'p', revision:1, requirements:{}, tripDays:1, stages:[], quality:{issues:[]}, itinerary:[]}
      createRoot(document.getElementById('app')).render(<CurriculumStage ctx={{ snap, issuesFor:()=>[] }} />)
    ` } })
  const browser = await chromium.launch({ executablePath: process.env.PLAYWRIGHT_EXECUTABLE_PATH })
  t.after(() => browser.close())
  const summary = { taskId: 'course', day: 1, expiresAt: Date.now() + 60000 }
  const content = { ...summary, values: { title: '观察候鸟' }, original: { title: '鸟类' }, itemId: 'i', baseRevision: 1, editedAt: Date.now() }
  let draft = { ...content, version: '1' }
  let shared = false
  const enter = async owner => {
    const page = await browser.newPage()
    page.setDefaultTimeout(3000)
    await page.route('http://studio.test/**', route => {
      const request = route.request()
      const url = new URL(request.url())
      if (url.pathname === '/') return route.fulfill({ contentType: 'text/html', body: '<div id="app"></div>' })
      if (url.pathname.endsWith('/suggestions')) return route.fulfill({ json: { suggestions: [] } })
      if (url.pathname.endsWith('/course-drafts')) return route.fulfill({ json: {
        canShare: true, drafts: owner ? [draft] : [], shared: !owner && shared ? [summary] : [],
      } })
      if (owner && url.pathname.endsWith('/share')) {
        if (request.method() === 'GET') return route.fulfill({ json: { members: [{ name: '小林', userId: 'b', shared }] } })
        assert.deepEqual(request.postDataJSON(), { taskId: 'course', version: draft.version, userId: 'b', grant: !shared })
        shared = !shared
        draft = { ...draft, version: draft.version + '1', shares: shared ? [{ userId: 'b' }] : [] }
        return route.fulfill({ json: { draft } })
      }
      if (!owner && shared && url.pathname.endsWith('/shared/course')) return route.fulfill({ json: { draft: content } })
      return route.fulfill({ status: 404, json: { error: 'draft_unavailable' } })
    })
    await page.goto('http://studio.test/')
    await page.addScriptTag({ content: bundle.outputFiles[0].text })
    return page
  }
  const owner = await enter(true)
  await owner.getByText('分享草稿', { exact: true }).click()
  await owner.getByLabel('选择项目成员').selectOption('b')
  assert.equal(shared, false)
  await owner.getByText('确认分享').click()
  await owner.getByText('管理分享').waitFor()
  const recipient = await enter(false)
  await recipient.getByText('查看共享差异').click()
  await recipient.getByText(/原值 鸟类.*观察候鸟/).waitFor()
  assert.doesNotMatch(await recipient.locator('body').innerText(), /放弃草稿|继续处理|管理分享|分享草稿/)
  await recipient.getByText('收起共享差异').click()
  await owner.getByText('管理分享').click()
  await owner.getByText('撤销分享').click()
  await owner.getByText('分享草稿', { exact: true }).waitFor()
  await recipient.getByText('查看共享差异').click()
  await recipient.getByText(/分享已失效/).waitFor()
  assert.doesNotMatch(await recipient.locator('body').innerText(), /观察候鸟|原值 鸟类/)
})
