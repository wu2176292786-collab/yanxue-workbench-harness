import assert from 'node:assert/strict'
import { chromium } from 'playwright'
import { build } from 'tsdown'

// 直接加载真实组件和样式。拦截页面所有请求，不启动端口，不访问外部网络。
const [bundle] = await build({ config: false, entry: ['tests/learning-page.tsx'], platform: 'browser', format: 'iife',
  write: false, clean: false, logLevel: 'silent', define: { 'process.env.NODE_ENV': '"production"' } })
const script = bundle.chunks.find(chunk => chunk.type === 'chunk').code

export async function openLearning(t, respond, width = 1024) {
  const browser = await chromium.launch()
  const page = await browser.newPage({ viewport: { width, height: 940 } })
  const errors = [], requests = []
  page.setDefaultTimeout(4000)
  page.on('pageerror', e => errors.push(String(e)))
  t.after(async () => {
    await browser.close()
    assert.deepEqual(errors, [])
  })
  const root = 'https://learning.test/'
  await page.route('**/*', async route => {
    const req = route.request()
    if (req.url() === root) return route.fulfill({ contentType: 'text/html', body: '<!doctype html><html lang="zh"><body style="margin:0"></body></html>' })
    const prefix = root + 'study/api/learning/'
    if (!req.url().startsWith(prefix)) { errors.push(req.url()); return route.abort() }
    const call = { method: req.method(), path: req.url().slice(prefix.length), body: req.postDataJSON(), client: req.headers()['x-yx-learning-client'] }
    requests.push(call)
    try {
      const { status = 200, json } = await respond(call)
      await route.fulfill({ status, json })
    } catch (e) { errors.push(String(e)); await route.abort() }
  })
  await page.goto(root)
  await page.addScriptTag({ content: script })
  const button = (name, parent = page) => parent.getByRole('button', { name, exact: true })
  const see = (text, parent = page) => parent.getByText(text, { exact: typeof text === 'string' }).first().waitFor()
  const click = (name, parent) => button(name, parent).click()
  const modal = page.getByRole('dialog')
  const noOverflow = async () => assert.deepEqual(await page.evaluate(() => Array.from(document.querySelectorAll('body,[data-ctx],.cx-learning,.cx-pane-body,.cx-modal')).filter(el => el.scrollWidth > el.clientWidth + 1).map(el => el.className)), [])
  await page.getByText('学到的内容', { exact: true }).or(page.getByRole('alert')).first().waitFor()
  return { page, requests, click, button, see, modal, noOverflow }
}
