import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { patchPluginLoading, partitionApplication, showBootProgress } from './patch-plugin-loading.mjs'

const record = (id, byteLength) => ({ entry: { id }, bundle: { byteLength } })
const MiB = 1024 ** 2
const keep = items => [items]
test('keeps ordered native URL partitioning and bounds multi-module transfer size', () => {
  const rows = Array.from({ length: 91 }, (_, i) => record('m-' + i, i % 7 === 0 ? 2 * MiB : 270000))
  const byURL = items => items.length > 2 ? [items.slice(0,2), items.slice(2)] : [items]
  const groups = partitionApplication(rows, byURL)
  assert.deepEqual(groups.flat(), rows)
  assert.ok(groups.every(group => group.length === 1 || (group.length === 2 && group.reduce((n, r) => n + r.bundle.byteLength, 0) <= MiB)))
  assert.deepEqual(partitionApplication([], keep), [])
  assert.equal(partitionApplication([record('a', 123), record('b', MiB - 123)], keep).length, 1)
  assert.throws(() => partitionApplication([record('x', 1)], () => {throw Error('URL limit')}), /URL limit/)
})
test('frequent releases do not bust unrelated plugin caches', () => {
  for (const id of ['@deepseek-ai/dsh-study-photo-deck', 'dsh-study-radar', 'dsh-study-material-design', 'dsh-study-navigation']) {
    const plan = size => partitionApplication([record('before',1), record(id,size), record('after',1)], keep).map(group => group.map(r => r.entry.id))
    assert.deepEqual(plan(5), [['before'],[id],['after']])
    assert.deepEqual(plan(5), plan(MiB * 2))
  }
})
test('patches the pinned server only, refuses drift, leaves bootstrap alone', () => {
  const file = process.env.YX_DSH_TEST_FILE || new URL('../../../runtime/node_modules/@deepseek-ai/dsh-client-modules/lib/index.js', import.meta.url)
  const source = readFileSync(file, 'utf8')
  const patched = patchPluginLoading(source)
  assert.equal(patchPluginLoading(patched), patched)
  assert.throws(() => patchPluginLoading(source + ' '))
  assert.throws(() => patchPluginLoading(patched + ' '))
  assert.match(patched, /partitionComboRecords\(bootstrap\)/)
  assert.match(patched, /partitionApplication\(application, partitionComboRecords\)/)
  assert.doesNotMatch(showBootProgress.toString(), /<\/script|innerHTML|fetch\(|createElement\('script'/i)
})
