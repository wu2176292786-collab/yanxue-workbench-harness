import { test } from 'node:test'
import assert from 'node:assert/strict'
import { build } from 'esbuild'
import { chromium } from 'playwright'

test('工作台关联先修课程，定位逆序提示，编辑讲解时间后按新版本重新核对', async t => {
  const bundle = await build({ bundle: true, write: false, jsx: 'automatic', platform: 'browser',
    stdin: { resolveDir: process.cwd(), loader: 'tsx', contents: `
      import { createRoot } from 'react-dom/client'
      import { CurriculumStage } from './src/client/stages/Curriculum.tsx'
      const root = createRoot(document.getElementById('app'))
      window.render = snap => root.render(<CurriculumStage ctx={{ snap, isCurrent: () => snap.projectId === "p_test",
        issuesFor: id => snap.quality.issues.filter(issue => issue.ref === id),
        patch: async body => { window.render(await window.patchProject(body)); return true }
      }} />)
    ` } })
  const browser = await chromium.launch({ executablePath: process.env.PLAYWRIGHT_EXECUTABLE_PATH })
  t.after(() => browser.close())
  const page = await browser.newPage()
  page.setDefaultTimeout(3000)
  await page.route('http://studio.test/**', route => route.request().url().endsWith('/')
    ? route.fulfill({ contentType: 'text/html', body: '<div id="app"></div>' })
    : route.fulfill({ json: { drafts: [], suggestions: [] } }))
  await page.goto('http://studio.test/')
  const snap = { projectId: 'p_test', revision: 1, requirements: {}, tripDays: 1, quality: { issues: [] },
    itinerary: [
      { itemId: 'it_a', kind: 'course', day: 1, title: '实践', startAt: '09:00', endAt: '10:00' },
      { itemId: 'it_b', kind: 'course', day: 1, title: '安全讲解', startAt: '10:00', endAt: '11:00' },
    ] }
  await page.exposeFunction('patchProject', body => {
    assert.equal(body.expectedRevision, snap.revision)
    const [row] = body.itinerary.upsert
    if (snap.revision === 1) {
      assert.deepEqual(row, { itemId: 'it_a', prerequisite: { courseId: 'it_b', status: 'verified', basis: '校方安全要求' } })
      snap.quality.issues = [{ id: 'G1-1', severity: 'blocker', ref: 'it_a', message: '先修课「安全讲解」结束过晚，请调整顺序' }]
    } else {
      assert.equal(row.itemId, 'it_b')
      assert.equal(row.endAt, '09:00')
      snap.quality.issues = []
    }
    Object.assign(snap.itinerary.find(i => i.itemId === row.itemId), row)
    snap.revision++
    return snap
  })
  await page.addScriptTag({ content: bundle.outputFiles[0].text })
  await page.evaluate(value => window.render(value), snap)
  const practice = page.locator('article').filter({ hasText: '实践' })
  await practice.getByRole('button', { name: '设置先修' }).click()
  await practice.getByLabel('先修课程').selectOption('it_b')
  await practice.getByLabel('核实状态').selectOption('verified')
  await practice.getByLabel('先修要求及依据').fill('校方安全要求')
  const save = () => page.getByRole('button', { name: '保存', exact: true }).click()
  await save()
  await practice.getByText(/结束过晚/).waitFor()
  await page.locator('article').filter({ hasText: /安全讲解/, hasNotText: '实践' }).getByText('编辑').click()
  await page.getByLabel(/^开始/).fill('08:00')
  await page.getByLabel(/^结束/).fill('09:00')
  await save()
  await practice.getByText(/结束过晚/).waitFor({ state: 'detached' })
  await practice.getByText(/校方安全要求/).waitFor()
  assert.equal(snap.revision, 3)
})
