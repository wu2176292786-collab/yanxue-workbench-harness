import { test } from 'node:test'
import assert from 'node:assert/strict'
import { build } from 'esbuild'
import { chromium } from 'playwright'

test('工作台人工核实后展示转场阻断，修正时长后只解除本项限制', async t => {
  const bundle = await build({ bundle: true, write: false, jsx: 'automatic', platform: 'browser',
    stdin: { resolveDir: process.cwd(), loader: 'tsx', contents: `
      import { createRoot } from 'react-dom/client'
      import { CurriculumStage } from './src/client/stages/Curriculum.tsx'
      const root = createRoot(document.getElementById('app'))
      const leg = { fromId:'it_a', toId:'it_b', origin:'甲馆', destination:'乙馆', available:20, reason:'缺少车程依据' }
      const snap = { projectId:'p_test', revision:1, requirements:{}, tripDays:1, quality:{issues:[]}, transfers:[leg],
        itinerary:[{day:1, itemId:'it_a', kind:'course', title:'观鸟', startAt:'09:00', endAt:'10:00'},
          {day:1, itemId:'it_b', kind:'course', title:'标本', startAt:'10:20', endAt:'11:30'}] }
      function render() {
        root.render(<CurriculumStage ctx={{ snap, issuesFor:()=>[], patch:async body=>{
          window.submitted=body
          snap.revision++
          leg.evidence=body.transferEvidence
          leg.reason=null
          render()
          return true
        } }} />)
      }
      render()
    ` } })
  const browser = await chromium.launch({ executablePath: process.env.PLAYWRIGHT_EXECUTABLE_PATH })
  t.after(() => browser.close())
  const page = await browser.newPage()
  page.setDefaultTimeout(3000)
  await page.route('http://studio.test/**', route => route.request().url().endsWith('/')
    ? route.fulfill({ contentType: 'text/html', body: '<div id="app"></div>' })
    : route.fulfill({ json: { drafts: [] } }))
  await page.goto('http://studio.test/')
  await page.addScriptTag({ content: bundle.outputFiles[0].text })
  await page.getByText('转场待核实', { exact: true }).waitFor()
  for (const minutes of [30, 20]) {
    await page.getByRole('button', { name: '核对车程' }).click()
    await page.getByLabel('所需分钟').fill(String(minutes))
    await page.getByLabel('核实依据').fill('车队踏勘')
    await page.getByLabel('有效至').fill('2099-12-31')
    await page.getByLabel('核实状态').selectOption('verified')
    await page.getByRole('button', { name: '保存', exact: true }).click()
    await page.getByText(minutes === 30 ? '转场阻断' : '转场时间充足', { exact: true }).waitFor()
    assert.deepEqual(await page.evaluate(() => window.submitted.transferEvidence), {
      fromId: 'it_a', toId: 'it_b', status: 'verified', minutes, validUntil: '2099-12-31', basis: '车队踏勘',
    })
  }
})
