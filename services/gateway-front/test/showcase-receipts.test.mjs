import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { DatabaseSync } from 'node:sqlite'
import { crc32, deflateSync } from 'node:zlib'
import { createShowcaseReceiptStore as open } from '../src/showcase-receipts.ts'

const scope = { tenantId:'tenant', instanceId:'instance', requestKey:'page1', requestSha:'a'.repeat(64) }
function ledger(t) {
  const dir = mkdtempSync(join(tmpdir(), 'showcase-receipt-'))
  const path = join(dir, 'db')
  const store = open(path)
  t.after(() => { store.close(); rmSync(dir, { recursive:true, force:true }) })
  return { store, path }
}
function chunk(name, data) {
  const b = Buffer.alloc(12 + data.length)
  b.writeUInt32BE(data.length)
  b.write(name, 4)
  data.copy(b, 8)
  b.writeUInt32BE(crc32(b.subarray(4,-4)), b.length - 4)
  return b
}
function image(width=640, len=(width*3+1)*360) {
  const header = Buffer.alloc(13)
  header.writeUInt32BE(width)
  header.writeUInt32BE(360,4)
  header[8] = 8
  header[9] = 2
  return Buffer.concat([Buffer.from('89504e470d0a1a0a','hex'), chunk('IHDR',header),
    chunk('IDAT',deflateSync(Buffer.alloc(len))), chunk('IEND',Buffer.alloc(0))])
}

test('a second connection on the same volume cannot reclaim; late result survives reopen', t => {
  const { store, path } = ledger(t)
  const second = open(path)
  assert.equal(store.claim(scope).claimed, true)
  assert.equal(second.claim(scope).claimed, false)
  second.markUnknown(scope)
  second.close()
  assert.equal(store.claim(scope).receipt.state,'unknown')
  assert.equal(store.claim(scope).claimed,false)
  assert.throws(() => store.markNotDispatched(scope))
  const done = store.complete(scope,image())
  assert.throws(() => store.markUnknown(scope))
  assert.throws(() => store.complete(scope,image(641)))
  const recovered = open(path)
  try {
    assert.deepEqual(recovered.claim(scope), { claimed:false, receipt:done })
    assert.deepEqual(recovered.lookup(scope).png,image())
  } finally { recovered.close() }
})

test('scope and payload mismatch hide results; conflict cannot create a second claim', t => {
  const { store } = ledger(t)
  store.claim(scope)
  store.complete(scope,image())
  for (const other of [{tenantId:'other'}, {instanceId:'other'}, {requestKey:'page2'}, {requestSha:'b'.repeat(64)}]) {
    assert.equal(store.lookup({...scope,...other}),null)
    assert.throws(() => store.markUnknown({...scope,...other}))
  }
  assert.throws(() => store.claim({...scope,requestSha:'b'.repeat(64)}),/conflict/)
  assert.throws(() => store.claim({...scope,tenantId:'tenant\0other'}))
  assert.throws(() => open(':memory:'))
})

test('only reserved can be marked definitely not dispatched; next attempt requires a distinct key', t => {
  const { store } = ledger(t)
  assert.equal(store.lookup(scope),null)
  assert.throws(() => store.markNotDispatched(scope))
  store.claim(scope)
  assert.equal(store.markNotDispatched(scope).state,'not-dispatched')
  assert.equal(store.claim(scope).claimed,false)
  assert.throws(() => store.complete(scope,image()))
  assert.equal(store.claim({...scope,requestKey:'next'}).claimed,true)
})

test('reject malformed, wrong aspect, oversized, truncated, inflated and corrupt PNG', t => {
  const { store, path } = ledger(t)
  store.claim(scope)
  const corrupt = image()
  corrupt[48] ^= 4
  for (const b of [corrupt, image(700), Buffer.alloc(8*1024*1024+1), image().subarray(0,-1),
    image(640,10), image(640,700000)]) assert.throws(() => store.complete(scope,b))
  assert.equal(store.lookup(scope).state,'reserved')
  store.complete(scope,image())
  const db = new DatabaseSync(path)
  try { db.prepare('UPDATE showcase_receipts SET png=?').run(image(641)) } finally { db.close() }
  assert.throws(() => store.lookup(scope),/corrupt/)
  assert.throws(() => store.claim(scope),/corrupt/)
})
