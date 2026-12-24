import assert from 'node:assert/strict'
import { join } from 'node:path'
import { chromium } from 'playwright'
import { build } from 'esbuild'
import snapshot from '../src/snapshot.json' with { type: 'json' }

// The two rendering services are stand-ins. Run the actual distributed client in Chrome.
const runtime = await build({
  bundle: true,
  write: false,
  stdin: {
    resolveDir: process.cwd(),
    contents: `import * as React from 'react'
   import * as jsx from 'react/jsx-runtime'
   import {createRoot} from 'react-dom/client'
   window.__ModuleLoader__ = {load({id,factory}) {
     if(id !== 'dsh-study-ontology') throw Error(id)
     const plugin = factory(name => ({react:React, 'react/jsx-runtime':jsx})[name])
     const slots = {}
     let tab
     plugin.apply({effect:fn=>fn(), sidebarRightTabs:{register:t=>tab=t},
       slots:{inject:(_,fn)=>fn(), register:({name,key},component)=>{slots[name+key]=component}}})
     if(tab.title() !== '业务手册') throw Error(tab.id)
     createRoot(document.getElementById('root')).render(slots['sidebar.right.pane.tab'+tab.id]({}))
   }}`,
  },
})
const browser = await chromium.launch({ channel: process.env.CHROME_CHANNEL || 'chrome' })
try {
  const page = await browser.newPage({ viewport: { width: 380, height: 840 }, deviceScaleFactor: 2 })
  const errors = []
  page.on('pageerror', (err) => errors.push(err.message))
  page.on('request', (req) => errors.push(req.url()))
  await page.setContent('<style>body{margin:0} #root{height:100vh}</style><div id="root"></div>')
  await page.addScriptTag({ content: runtime.outputFiles[0].text })
  await page.addScriptTag({ path: join(process.env.GUIDE_PACKAGE || '.', 'lib/client.js') })
  page.setDefaultTimeout(4000)
  const guide = page.locator('article')
  await guide.waitFor()
  const search = page.getByRole('searchbox')
  const summaries = page.locator('summary')
  assert.equal(await summaries.count(), 197)
  const labels = [
    '业务规则',
    '业务对象',
    '业务行动',
    '经营指标',
    '企业设置',
    '审批与权限',
    '业务事件',
    '业务关系',
    '工作原则',
  ]
  for (const [i, count] of [33, 26, 32, 15, 1, 20, 42, 22, 6].entries()) {
    await page.getByRole('button', { name: new RegExp(labels[i]) }).click()
    assert.equal(await summaries.count(), count)
    if (i === 0) assert.equal(await summaries.filter({ hasText: '仅供参考 · advisory' }).count(), 33)
  }
  await page.getByText('重置').click()
  for (const maturity of ['planned', 'external']) {
    await page.locator('select').selectOption(maturity)
    const n = Object.values(snapshot.registry)
      .flat()
      .filter((e) => e?.maturity === maturity).length
    assert.ok(n > 0)
    assert.equal(await summaries.count(), n)
    assert.equal(await summaries.filter({ hasText: '尚未强制执行' }).count(), n)
  }
  await page.getByText('重置').click()
  await search.fill('师生比')
  assert.equal(await summaries.count(), 2)
  await summaries.filter({ hasText: '服务人员配比' }).click()
  for (const width of [285, 380]) {
    await page.setViewportSize({ width, height: 970 })
    assert.ok(await guide.evaluate((el) => el.scrollWidth <= el.clientWidth))
    const opened = await page.locator('details[open]').innerText()
    for (const part of ['10-E0007', 'LB/T 054-2025', '尚未强制执行', 'R_SERVICE_STAFF_RATIO'])
      assert.ok(opened.includes(part))
  }
  if (process.env.GUIDE_SCREENSHOT) await page.screenshot({ path: process.env.GUIDE_SCREENSHOT })
  await search.fill('不匹配的条目1234567')
  await page.getByText(/未找到相关条目/).waitFor()
  assert.deepEqual(errors, [])
  console.log('通过 · 侧栏注册、九类清单、状态、出处、搜索、窄栏、无网络请求')
} finally {
  await browser.close()
}
