import assert from 'node:assert/strict'
import test from 'node:test'
import { streamWatch } from '../src/client/stream-watch.ts'

test('断线立即提示，空闲不提示，内容增长重置静默计时', () => {
  const sample = streamWatch()
  assert.equal(sample(false, false, '', 0), false)
  assert.equal(sample(true, false, '', 1), true)
  assert.equal(sample(true, true, '第一段', 10), false)
  assert.equal(sample(true, true, '第二段', 89_000), false)
  assert.equal(sample(true, true, '第二段', 179_000), true)
  assert.equal(sample(false, true, '', 180_000), false)
})
