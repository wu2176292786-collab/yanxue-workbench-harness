import assert from 'node:assert/strict'
import test from 'node:test'
import { createProjectFence } from '../src/client/project-fence.ts'

test('a read or write started for project A is discarded after switching A→B→A', () => {
  const fence = createProjectFence()
  fence.select('a')
  const oldA = fence.capture('a')!
  fence.select('b')
  const oldB = fence.capture('b')!
  assert.equal(fence.capture('a'), null)
  assert.equal(fence.accepts(oldA, 450), false)
  fence.select('a')
  assert.equal(fence.isCurrent(oldA), false)
  assert.equal(fence.isCurrent(oldB), false)
  assert.equal(fence.accepts(fence.capture('a')!, 1), true)
})

test('a delayed response cannot replace a newer snapshot for the same selection', () => {
  const fence = createProjectFence()
  fence.select('a')
  const stamp = fence.capture('a')!
  assert.equal(fence.accepts(stamp, 2), true)
  assert.equal(fence.accepts(stamp, 1), false)
  assert.equal(fence.accepts(stamp, 2), true)
})
