/**
 * Playwright verification for TASK-2.4.
 *
 * Renders the preview page (real canvas + conversation components, mocked
 * fetch) for each gateway case, asserts the visible copy, and writes
 * screenshots to docs/deploy/task-2.4-shots/.
 *
 * Run: node scripts/preview/build.mjs && node scripts/preview/verify.mjs
 */
import { createServer } from 'node:http'
import { createRequire } from 'node:module'
import { readFile, mkdir } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import { dirname, extname, join, resolve } from 'node:path'

const require = createRequire(import.meta.url)
function loadPlaywright() {
  try { return require('playwright') } catch {
    return require('/Users/wuliang/.npm-global/lib/node_modules/@playwright/cli/node_modules/playwright')
  }
}

const here = dirname(fileURLToPath(import.meta.url))
const repo = resolve(here, '../../../..')
const shots = join(repo, 'docs/deploy/task-2.4-shots')
const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8' }

const server = createServer(async (req, res) => {
  const path = decodeURIComponent(new URL(req.url ?? '/', 'http://x').pathname)
  const file = join(here, path === '/' ? 'index.html' : path)
  if (!file.startsWith(here)) { res.writeHead(403).end(); return }
  try {
    const body = await readFile(file)
    res.writeHead(200, { 'content-type': TYPES[extname(file)] ?? 'application/octet-stream' }).end(body)
  } catch { res.writeHead(404).end('not found') }
})
await new Promise(r => server.listen(0, '127.0.0.1', r))
const base = `http://127.0.0.1:${server.address().port}/index.html`

const CASES = [
  { mode: 'normal', canvas: true, expect: [], forbid: ['今日额度已用完', '排队中'] },
  { mode: 'budget', canvas: true, expect: ['今日额度已用完', '次日 00:00（北京时间）恢复'] },
  { mode: 'image-quota', canvas: true, expect: ['今日生图张数已用完', '次日 00:00（北京时间）恢复'] },
  { mode: 'queue', canvas: true, expect: ['排队中', '第 2 位'] },
  { mode: 'rate-no-queue', canvas: true, expect: ['请求太频繁，请稍后再试'], forbid: ['第 2 位', '第 1 位'] },
  { mode: 'unknown', canvas: true, expect: ['生成服务暂时不可用，请稍后重试', '错误代码：YX:some_new_limit'] },
  { mode: 'conversation', canvas: false, expect: ['今日额度已用完', '今日生图张数已用完', '第 2 位', '错误代码：YX:some_new_limit'] },
]

const pw = loadPlaywright()
let browser
try { browser = await pw.chromium.launch({ channel: 'chrome', headless: true }) }
catch { browser = await pw.chromium.launch({ headless: true }) }
await mkdir(shots, { recursive: true })

let failed = 0
for (const item of CASES) {
  const page = await browser.newPage({ viewport: { width: 900, height: 1060 }, deviceScaleFactor: 2 })
  const errors = []
  page.on('pageerror', e => errors.push(String(e)))
  page.on('console', m => { if (m.type() === 'error') errors.push(m.text()) })
  await page.goto(`${base}#${item.mode}`, { waitUntil: 'networkidle' })
  await page.waitForSelector(item.canvas ? '[data-study-canvas]' : '[data-study-gateway-turn-error]', { timeout: 15000 })
  await page.waitForTimeout(400)
  const text = await page.locator('body').innerText()
  const missing = item.expect.filter(t => !text.includes(t))
  const forbidden = (item.forbid ?? []).filter(t => text.includes(t))
  const fake = /(\d{1,3})\s*%/.test(text) && item.canvas ? 'unexpected percentage' : null
  if (errors.length || missing.length || forbidden.length || fake) {
    failed++
    console.error(`✗ ${item.mode}`, { errors, missing, forbidden, fake })
  } else {
    console.log(`✓ ${item.mode}`)
  }
  await page.screenshot({ path: join(shots, `${item.mode}.png`), fullPage: true })
  await page.close()
}

await browser.close()
server.close()
if (failed) { console.error(`${failed} case(s) failed`); process.exit(1) }
console.log(`all ${CASES.length} cases passed; screenshots: docs/deploy/task-2.4-shots/`)
