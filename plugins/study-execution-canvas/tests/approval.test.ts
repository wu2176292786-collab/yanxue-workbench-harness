import test from 'node:test'
import assert from 'node:assert/strict'
import { answerCurrent, liveApproval, type LiveApproval } from '../src/client/approval.ts'

test('画布与聊天共享一次性答复，已答、换会话及已撤回请求不能提交', async () => {
  const decisions: string[] = []
  const request: LiveApproval = {
    kind: 'approval', sessionId: 's', answerable: true, toolName: 'lock',
    async answer(outcome) { this.answerable = false; decisions.push(outcome) },
  }
  const map = new Map([['s', request]])
  const source = { getSnapshot: () => map, subscribe: () => () => {} }
  assert.equal(liveApproval(map, 'other'), null)
  assert.equal(liveApproval(map, 's'), request)
  await answerCurrent(source, request, 'allowed-once')
  await assert.rejects(answerCurrent(source, request, 'rejected'))
  const replacement = { ...request, answerable: true }
  map.set('s', replacement)
  await assert.rejects(answerCurrent(source, request, 'allowed-once'))
  map.clear()
  await assert.rejects(answerCurrent(source, replacement, 'allowed-once'))
  assert.deepEqual(decisions, ['allowed-once'])
})
