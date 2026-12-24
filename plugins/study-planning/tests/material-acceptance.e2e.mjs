// Isolated plugin + backend + Chrome. Only the image host, pricing and reference image are fixtures.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { build } from 'esbuild'
import { chromium } from 'playwright'
import { closeOcr } from '../../../study-mock/server/src/studio/compositor/ocr.ts'
import { apply } from '../../study-material-design/src/index.ts'

const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+ip1sAAAAASUVORK5CYII=', 'base64')

test('物料验收由用户逐张确认，保留未验收的素材并支持返回素材中心完成', {timeout: 60000}, async t => {
  const dir = mkdtempSync(join(tmpdir(), 'material-acceptance-'))
  const original = process.env
  process.env = { ...original, NODE_ENV: 'test', DSH_HOME: dir, YX_DATA_DIR: dir, DATABASE_URL: '',
    AUTH_REQUIRED: 'false', TENANT_AUTH_MODE: 'off', YX_LOCAL_TRUST_BROWSER: '1', YX_TELEMETRY: 'off',
    // 这条用例只测验收归档。印前核对（核对印刷稿）有自己的测试，这里关掉，条幅直接进验收。
    YX_STUDIO_ARTWORK: 'off' }
  for (const key of ['YX_TENANT_TOKEN', 'YX_TENANT_TOKEN_FILE', 'YX_TENANT_ID']) delete process.env[key]
  let browser, server, backend
  t.after(async () => {
    await browser?.close()
    server?.closeAllConnections(); server?.close()
    await backend?.close()
    await closeOcr()
    process.env = original
    rmSync(dir, { recursive: true, force: true })
  })
  const { buildApp } = await import('../../../study-mock/server/src/app.ts')
  const { JsonlProjectStore } = await import('../../../study-mock/server/src/projects/store.ts')
  const { JsonlAssetStore } = await import('../../../study-mock/server/src/assets/store.ts')
  const { MemoryAuthStore } = await import('../../../study-mock/server/src/auth/store.ts')
  const { LocalStorageDriver } = await import('../../../study-mock/server/src/storage/index.ts')
  const projectStore = new JsonlProjectStore(join(dir, 'projects.jsonl'))
  backend = buildApp({ projectStore, assetStore: new JsonlAssetStore(join(dir, 'assets.jsonl')),
    authStore: new MemoryAuthStore(), storage: new LocalStorageDriver(), drivers: { storage: 'local', authStore: 'memory' } })
  const host = '127.0.0.1'
  const studyApiBase = await backend.listen({ host, port: 0 })
  const project = (await backend.inject({ method: 'POST', url: '/api/projects', payload: { name: '研学素材验收' } })).json().project
  const id = project.projectId
  const rows = (await backend.inject({ method: 'POST', url: `/api/projects/${id}/studio/sheet/items`, payload: {
    items: ['观察白鹭', '记录鸟鸣', '测量潮汐'].map(title => ({ materialId: 'banner', values: { title } })),
  } })).json().added
  assert.equal(rows.length, 3)
  let handler
  apply({ on() {}, inject() {}, effect: f => f(), tools: { register() {} }, systemPrompt: { context() {} }, skills: { register() {} },
    webServer: { register: route => { handler = route.handler } } }, { studyApiBase, stateFile: join(dir, 'state.json') })
  const modules = resolve('node_modules')
  const bundle = await build({ write: false, bundle: true, platform: 'browser', jsx: 'automatic', define: { __COLLAB_DEMO__: 'false' },
    alias: { react: join(modules, 'react'), 'react-dom': join(modules, 'react-dom') },
    stdin: { resolveDir: process.cwd(), loader: 'tsx', contents: `
      import { createRoot } from 'react-dom/client'
      import { useState } from 'react'
      import { AssetsPage } from '../study-material-design/src/client/pages/Assets.tsx'
      import { PAGE_CSS } from '../study-material-design/src/client/page-css.ts'
      import { BATCH_CSS } from '../study-material-design/src/client/studio/batch.css.ts'
      import { BatchDialog } from '../study-material-design/src/client/studio/BatchDialog.tsx'
      import { entryFor } from '../study-material-design/src/client/studio/batch.ts'
      import { DEFAULT_STATE } from '../study-material-design/src/client/studio/store.ts'
      import { MATERIAL_BY_ID } from '../study-material-design/src/client/studio/materials.ts'
      const css = document.createElement('style'); css.textContent = PAGE_CSS + BATCH_CSS; document.head.append(css)
      const scope = { projectId: '${id}', facts: { name: '研学素材验收' }, signal: new AbortController().signal }
      const entries = ${JSON.stringify(rows)}.map(row => entryFor(MATERIAL_BY_ID.get('banner'), DEFAULT_STATE, {}, row))
      let n = 0
      const api = { referenceModel: 'test-model', models: [], ratios: ['3:2'], quality: 'high', canReference: true,
        configured: true, generating: false, showPreview() {}, selected: null,
        generate(prompt) { api.selected = { id: String(++n), prompt, projectId: scope.projectId } },
        selectedBlob: () => fetch('/study/files/fixture.png').then(r => r.blob()),
      }
      function Page() {
        const [batch, setBatch] = useState(location.pathname !== '/assets')
        return batch ? <BatchDialog api={api} scope={scope} entries={entries} state={DEFAULT_STATE} onChange={() => {}}
          onClose={() => setBatch(false)} onReload={() => {}} /> : <div data-study-pages=""><AssetsPage /></div>
      }
      createRoot(document.getElementById('app')).render(<Page />)
    ` } })
  let uploads = 0, accepts = 0
  server = createServer((req, res) => {
    if (req.url === '/' || req.url === '/assets') return res.end('<!doctype html><meta charset="utf-8"><div id="app"></div><script src="/app.js"></script>')
    if (req.url === '/app.js') return res.end(bundle.outputFiles[0].contents)
    if (req.url === '/study/files/fixture.png') return res.writeHead(200, { 'content-type': 'image/png' }).end(png)
    if (req.url === '/__yx/credits/pricing') return res.end(JSON.stringify({ pricing: { imageModels: [{ model: 'test-model', creditsPerImage: 0 }] } }))
    if (req.url.endsWith('/visual')) return res.end(JSON.stringify({ spec: null, hero: { assetId: 'test', url: '/study/files/fixture.png', setAt: 1 } }))
    if (req.url === '/study/api/assets/upload') uploads++
    if (req.url.endsWith('/complete')) accepts++
    return handler(req, res)
  })
  await new Promise(ok => server.listen(0, host, ok))
  const url = `http://${host}:${server.address().port}`
  browser = await chromium.launch({ executablePath: original.PLAYWRIGHT_EXECUTABLE_PATH })
  const page = await browser.newPage({ viewport: {width: 1080, height: 800} })
  page.setDefaultTimeout(8000)
  const errors = []
  page.on('pageerror', e => errors.push(e.message))
  await page.route('**/*', route => new URL(route.request().url()).origin === url ? route.continue() : route.abort())
  t.after(() => { if (errors.length) console.error(errors) })
  await page.goto(url)
  const button = name => page.getByRole('button', {name, exact: true})
  const status = async () => (await projectStore.listMaterials(id)).map(r => r.status)
  const risk = page.getByRole('checkbox', {name: /接受这些风险/})
  const accept = button('确认验收并归档')
  const review = page.getByRole('dialog', { name: '验收物料' })
  await page.getByRole('button', { name: /确认生成 3 张/ }).click()
  await page.getByRole('button', { name: /逐项核对与验收/ }).click()
  await risk.waitFor()
  assert.equal(await accept.isDisabled(), true)
  assert.equal(uploads, 1)
  assert.equal(accepts, 0)
  await button('暂不验收').click()
  await button('继续验收').waitFor()
  await page.getByRole('button', { name: /逐项核对与验收/ }).click()
  await risk.check()
  if (original.PROJECT_SCREENSHOTS) await page.screenshot({ path: join(original.PROJECT_SCREENSHOTS, 'material-review.png') })
  await accept.click()
  await review.getByText(/查看原图.*记录鸟鸣/).waitFor()
  assert.equal(uploads, 2)
  assert.deepEqual(await status(), ['done', 'pending', 'pending'])
  assert.equal(await risk.isChecked(), false)
  assert.equal(await accept.isDisabled(), true)
  await page.keyboard.press('Escape')
  await review.waitFor({state: 'hidden'})
  await button('完成').click()
  await page.setViewportSize({ width: 360, height: 700 })
  await button('验收物料 研学条幅-记录鸟鸣.png').click()
  await risk.waitFor()
  assert.equal(await risk.isChecked(), false)
  const bounds = await review.boundingBox()
  assert.ok(bounds && bounds.x >= 0 && bounds.x + bounds.width <= 360)
  await risk.check()
  await accept.click()
  await review.waitFor({state: 'hidden'})
  assert.equal(uploads, 2)
  assert.equal(accepts, 2)
  assert.deepEqual(await status(), ['done', 'done', 'pending'])
  await page.goto(url + '/assets')
  await button('验收物料 研学条幅-记录鸟鸣.png').click()
  await review.getByText('用户已接受自检风险。').waitFor()
  assert.equal(await accept.count(), 0)
  assert.deepEqual(errors, [])
})
