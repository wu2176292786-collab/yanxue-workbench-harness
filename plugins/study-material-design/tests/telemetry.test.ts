/** 界面埋点：发什么、失败时不影响用户操作。 */
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { PASSTHROUGH_PREFIX } from '../src/passthrough.ts'
import { track } from '../src/client/telemetry.ts'

test('上报走同源代理，只带事件名、项目编号和几个数字 / 短标识', () => {
  assert.ok(PASSTHROUGH_PREFIX.test('/study/api/telemetry/ui'))
  const seen: { url: string; init: RequestInit }[] = []
  track('ui.generate_click', 'p_1', { materialId: 'banner', fromSheet: true, smart: false }, (async (url: RequestInfo | URL, init?: RequestInit) => { seen.push({ url: String(url), init: init! }); return new Response('{}') }) as typeof fetch)
  assert.equal(seen[0]!.url, '/study/api/telemetry/ui')
  assert.deepEqual(JSON.parse(String(seen[0]!.init.body)), { event: 'ui.generate_click', projectId: 'p_1', meta: { materialId: 'banner', fromSheet: true, smart: false } })
})

test('报不上去不抛错、不等结果', () => {
  track('ui.sheet_open_row', null, { state: 'ready' }, (async () => { throw new TypeError('Failed to fetch') }) as typeof fetch)
  track('ui.sheet_open_row', null, { state: 'ready' }, (() => { throw new Error('sync failure') }) as unknown as typeof fetch)
})
