import { test } from 'node:test'
import assert from 'node:assert/strict'
import { observeSend } from '../src/client/metrics.ts'

test('clearing and failed sends do not count as Host-accepted messages', () => {
  for (const send of [true, false]) {
    let state = { draft: 'draft', phase: 'plain' }
    let notify = () => {}
    const reports: string[] = []
    const stop = observeSend({ getSnapshot: () => state, subscribe: f => { notify = f; return () => {} } }, e => reports.push(e))
    state.phase = 'sending'; notify()
    state.phase = 'plain'; notify()
    assert.deepEqual(reports, [])
    if (send) { state.phase = 'sending'; notify() }
    state = { draft: '', phase: 'plain' }; notify(); stop()
    assert.deepEqual(reports, [send ? 'sent' : 'discarded'])
  }
})
