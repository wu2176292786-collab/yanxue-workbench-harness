import assert from 'node:assert/strict'
import test from 'node:test'
import { chromium } from 'playwright'
import { build } from 'tsdown'

test('全平台覆盖时仅试点企业显示学习入口，查询失败不影响原有三个入口', async t => {
  const [bundle] = await build({ config: false, entry: ['tests/context-page.tsx'], platform: 'browser', format: 'iife',
    write: false, clean: false, logLevel: 'silent', define: { 'process.env.NODE_ENV': '"production"' } })
  const browser = await chromium.launch()
  t.after(() => browser.close())
  for (const enrolled of [true, false, null]) {
    const page = await browser.newPage()
    const errors = []
    page.on('pageerror', error => errors.push(String(error)))
    await page.route('**/*', route => {
      const path = new URL(route.request().url()).pathname
      if (path === '/') return route.fulfill({ contentType: 'text/html', body: '<body></body>' })
      if (path.endsWith('/learning/settings')) return route.fulfill({ status: enrolled === null ? 503 : 200,
        json: { enrolled, effectiveMode: 'shadow', canManageOrg: true, reasonCodes: [], allowedTypes: [], orgTypes: [], memberTypes: [], platformTypes: [] } })
      if (path.endsWith('/learning/candidates')) return route.fulfill({ json: { candidates: [] } })
      return route.fulfill({ status: 503, json: { message: '暂不可用' } })
    })
    await page.goto('https://learning.test/')
    await page.evaluate(() => sessionStorage.setItem('yx:context-tab', 'learning'))
    const settings = page.waitForResponse(response => response.url().endsWith('/learning/settings'))
    await page.addScriptTag({ content: bundle.chunks.find(chunk => chunk.type === 'chunk').code })
    await (await settings).finished()
    await page.getByRole('tab', { name: /供应商资源库/ }).waitFor()
    if (enrolled) await page.getByRole('button', { name: '每日汇总' }).waitFor({ timeout: 4000 })
    else await page.getByRole('alert').first().waitFor({ timeout: 4000 })
    assert.equal(await page.getByRole('tab').count(), enrolled ? 4 : 3)
    assert.deepEqual(errors, [])
    await page.close()
  }
})
