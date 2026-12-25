import { test } from 'node:test'
import assert from 'node:assert/strict'
import { setImmediate as settle } from 'node:timers/promises'
import { getCreditsSnapshot, refreshCredits, subscribeLedger, watchCreditUpdates } from '../src/client/credits/store.ts'

test('积分明细跨扣费、关闭重开和标签页切换时与余额同步，多入口共用轮询', async t => {
  t.mock.timers.enable({ apis: ['setInterval'] })
  const doc = Object.assign(new EventTarget(), { hidden: false })
  Object.defineProperty(globalThis, 'document', { value: doc, configurable: true })
  t.after(() => { Reflect.deleteProperty(globalThis, 'document') })
  let balance = 37
  let summaries = 0, ledgers = 0, broken = false
  const first = Promise.withResolvers<void>()
  t.mock.method(globalThis, 'fetch', async (path: string, init: RequestInit) => {
    assert.equal(init.cache, 'no-store')
    if (path.endsWith('/summary')) {
      if (++summaries === 1) await first.promise
      return Response.json({ summary: { availableCredits: balance } })
    }
    assert.ok(path.endsWith('/transactions?limit=20'))
    ledgers++
    if (broken) return Response.json({}, { status: 500 })
    return Response.json({ entries: [{ id: String(balance) }] })
  })
  const stopA = watchCreditUpdates()
  const stopB = watchCreditUpdates()
  const request = refreshCredits()
  let last = '', status = ''
  const open = () => subscribeLedger(state => {
    status = state.status
    last = state.entries[0]?.id ?? ''
  })
  let close = open()
  first.resolve()
  await request
  await settle()
  const read = () => [getCreditsSnapshot().bundle?.summary.availableCredits, last, status, ledgers]
  assert.deepEqual(read(), [37, '37', 'ready', 1])
  balance = 27
  const tick = async (ms: number) => { t.mock.timers.tick(ms); await settle() }
  await tick(10_000)
  assert.deepEqual(read(), [27, '27', 'ready', 2])
  stopA()
  doc.hidden = true
  balance = 17
  await tick(60_000)
  assert.equal(ledgers, 2)
  doc.hidden = false
  doc.dispatchEvent(new Event('visibilitychange'))
  await settle()
  assert.deepEqual(read(), [17, '17', 'ready', 3])
  broken = true
  await tick(10_000)
  assert.deepEqual(read(), [17, '17', 'error', 4])
  broken = false
  await tick(10_000)
  assert.deepEqual(read(), [17, '17', 'ready', 5])
  close()
  balance = 7
  await tick(60_000)
  assert.equal(getCreditsSnapshot().bundle?.summary.availableCredits, 7)
  assert.equal(ledgers, 5)
  close = open()
  await settle()
  assert.deepEqual(read(), [7, '7', 'ready', 6])
  close()
  stopB()
  const before = summaries
  await tick(60_000)
  doc.dispatchEvent(new Event('visibilitychange'))
  assert.equal(summaries, before)
})
