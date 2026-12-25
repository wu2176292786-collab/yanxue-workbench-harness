import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { foldAll, foldEvent, initialState, sanitize } from '../src/shared/fold.ts'

const SESSION = 'session-766d7923-60c0-4f39-9849-737165fc32fb'
const events = readFileSync(new URL('./fixtures/winter-ski-session.jsonl', import.meta.url), 'utf8').trim().split('\n').map(l => JSON.parse(l))

test('real winter-ski session folds into calls, approvals and turns', () => {
  const s = foldAll(SESSION, events)
  assert.equal(s.projectId, 'p_080b556b047d4c558894')
  assert.deepEqual([...new Set(s.calls.map(c => c.name))].sort(), ['skill', 'study_confirm_plan', 'study_generate_designs', 'study_list_materials', 'study_request_review', 'study_task_status'])
  const gens = s.calls.filter(c => c.name === 'study_generate_designs')
  assert.equal(gens.length, 3)
  assert.deepEqual(gens.map(g => g.approval?.outcome), ['allowed-once', 'allowed-once', 'allowed-once'])
  assert.deepEqual(gens.map(g => g.taskIds.length), [2, 4, 1])
  assert.ok(gens.every(g => g.status === 'succeeded' && g.provider === 'mock'))
  assert.deepEqual(gens[0]!.roles, ['key_visual'])
  assert.equal(s.turns.find(t => t.turn === 3)?.status, 'interrupted')
  assert.ok(s.events.some(e => e.type === 'task.resumed'))
  assert.equal(s.activeTurn, null)
})

test('replay is idempotent: re-delivered events do not duplicate', () => {
  const once = foldAll(SESSION, events)
  let twice = once
  for (const e of events) twice = foldEvent(twice, e)
  assert.equal(twice, once)
})

test('unrelated events keep the state reference', () => {
  const s = initialState(SESSION)
  assert.equal(foldEvent(s, { type: 'assistant/message', seq: 1, data: {} }), s)
})

test('pending approval and denial', () => {
  let s = initialState(SESSION)
  s = foldEvent(s, { type: 'turn/start', seq: 1, time: 1, data: { turn: 1 } })
  s = foldEvent(s, { type: 'tool/call', seq: 2, time: 2, data: { turn: 1, callId: 'c1', name: 'study_generate_designs', arguments: '{"items":[{"materialId":"poster","role":"key_visual"}]}' } })
  s = foldEvent(s, { type: 'approval/asked', seq: 3, time: 3, data: { id: 'a1', callId: 'c1', toolName: 'study_generate_designs', reason: 'x' } })
  assert.equal(s.calls[0]!.status, 'awaiting_approval')
  s = foldEvent(s, { type: 'approval/decided', seq: 4, time: 4, data: { id: 'a1', outcome: 'denied' } })
  assert.equal(s.calls[0]!.status, 'denied')
  s = foldEvent(s, { type: 'tool/call', seq: 5, time: 5, data: { turn: 1, callId: 'c2', name: 'study_generate_designs', arguments: '{"items":[{"materialId":"poster"}]}' } })
  assert.equal(s.calls[1]!.retryOf, 'c1')
  s = foldEvent(s, { type: 'tool/result', seq: 6, time: 6, data: { message: { toolCallId: 'c2', isError: true, content: [{ type: 'text', text: 'provider_timeout' }] } } })
  assert.equal(s.calls[1]!.status, 'failed')
  assert.equal(s.calls[1]!.error, 'provider_timeout')
  s = foldEvent(s, { type: 'turn/end', seq: 7, time: 7, data: { turn: 1, reason: { kind: 'completed' } } })
  assert.equal(s.events.at(-1)!.type, 'run.completed')
})

test('secrets and personal identifiers are redacted', () => {
  const out = sanitize('key sk-abcdefghijklmnop Bearer abc.def 联系 13812345678 身份证 11010119900101123X')
  assert.ok(!out.includes('abcdefghijklmnop') && !out.includes('13812345678') && !out.includes('11010119900101123X') && !out.includes('abc.def'))
})

test('human decisions from the business cards are recorded', () => {
  const s = foldAll(SESSION, events)
  assert.ok(s.decisions.planConfirmedAt)
  assert.equal(s.decisions.keyVisual?.taskId, 't_9becd4895b8e4393a50d')
  assert.equal(s.decisions.review?.decision, 'approve')
})

test('dsh-image-gen results become artifacts and create_project sets the project', () => {
  let s = initialState(SESSION)
  s = foldEvent(s, { type: 'turn/start', seq: 1, time: 1, data: { turn: 1 } })
  s = foldEvent(s, { type: 'tool/call', seq: 2, time: 2, data: { turn: 1, callId: 'p1', name: 'study_create_project', arguments: '{"name":"冬季研学","materials":[{"materialId":"banner","quantity":2}]}' } })
  s = foldEvent(s, { type: 'tool/result', seq: 3, time: 3, data: { message: { toolCallId: 'p1', content: [{ type: 'text', text: '已保存项目「冬季研学」（p_abc123），物料 1 项：研学条幅×2。' }] } } })
  assert.equal(s.projectId, 'p_abc123')
  s = foldEvent(s, { type: 'tool/call', seq: 4, time: 4, data: { turn: 1, callId: 'g1', name: 'generate_images', arguments: '{"prompts":["雪山条幅 sk-secretsecret123","胸牌"],"aspect_ratio":"4:1"}' } })
  assert.equal(s.calls[1]!.prompts.length, 2)
  assert.ok(!s.calls[1]!.prompts[0]!.prompt.includes('secretsecret'))
  assert.equal(s.calls[1]!.refs.aspect_ratio, '4:1')
  s = foldEvent(s, { type: 'tool/result', seq: 5, time: 9, data: { meta: { kind: 'dsh-image-gen-batch', images: [
    { kind: 'dsh-image-gen', attachment: { attachmentId: 'att1', mediaType: 'image/png', bytes: 10, width: 1600, height: 400 }, provider: 'google', model: 'gemini-x', output: 'png', prompt: '雪山条幅' },
    { kind: 'dsh-image-gen', attachment: { attachmentId: 'att2', mediaType: 'image/png', bytes: 10, width: 800, height: 1200 }, provider: 'google', model: 'gemini-x', output: 'png', prompt: '胸牌' },
  ] }, message: { toolCallId: 'g1', content: [{ type: 'text', text: 'ok' }] } } })
  assert.deepEqual(s.calls[1]!.artifacts.map(a => a.attachmentId), ['att1', 'att2'])
  assert.equal(s.calls[1]!.provider, 'google')
  assert.ok(s.events.some(e => e.type === 'artifact.created' && e.taskIds.includes('att2')))
})

test('a user stop (aborted turn) pauses the run and the next turn resumes it', () => {
  let s = initialState(SESSION)
  s = foldEvent(s, { type: 'turn/start', seq: 1, time: 1, data: { turn: 6 } })
  s = foldEvent(s, { type: 'tool/call', seq: 2, time: 2, data: { turn: 6, callId: 'q1', name: 'study_list_projects', arguments: '{}' } })
  s = foldEvent(s, { type: 'turn/end', seq: 3, time: 3, data: { turn: 6, reason: { kind: 'aborted', reason: { kind: 'user' } } } })
  assert.equal(s.turns.at(-1)!.status, 'interrupted')
  assert.equal(s.calls[0]!.status, 'interrupted')
  assert.equal(s.events.at(-1)!.type, 'task.paused')
  s = foldEvent(s, { type: 'turn/start', seq: 4, time: 4, data: { turn: 7 } })
  assert.ok(s.events.some(e => e.type === 'task.resumed'))
})

test('工具结果和日志使用中文错误说明，未知代码显示操作未完成', () => {
  for (const [code, label] of [['APPROVAL_CANCELLED', '这次审批已取消'], ['APPROVAL_UNAVAILABLE', '当前无法发起审批'], ['NEW_ERROR_CODE', '操作未完成']]) {
    const call = foldEvent(initialState(SESSION), { type: 'tool/call', seq: 1, data: { name: 'generate_image', callId: 'c' } })
    const result = foldEvent(call, { type: 'tool/result', seq: 2, data: { error: { code }, message: { toolCallId: 'c', isError: true } } })
    assert.equal(result.calls[0]?.output, label)
    assert.equal(result.calls[0]?.error, label)
    assert.equal(result.events.at(-1)?.outputSummary, label)
  }
})

test('实时与回放的策划记录只保留项目和回执信息，不展示未采纳的课程正文', () => {
  const args = { projectId: 'p_1', courseReason: '私有理由', itinerary: { upsert: [{ activity: '私有活动' }] }, prompt: '私有内容' }
  const receipt = { projectId: 'p_1', revision: 8, savedRevision: 8, changed: true }
  const stream = [
    { seq: 1, type: 'tool/call', data: { callId: 'c1', name: 'study_planning_update', arguments: JSON.stringify(args) } },
    { seq: 2, type: 'tool/result', data: { message: { toolCallId: 'c1', content: [
      { type: 'text', text: '已保存。\n' + JSON.stringify({ ...receipt, extra: '私有备注' }) },
    ] } } },
  ]
  const live = foldEvent(initialState(SESSION), stream[0]!)
  assert.doesNotMatch(JSON.stringify(live), /私有/)
  const replay = foldAll(SESSION, stream)
  assert.doesNotMatch(JSON.stringify(replay), /私有/)
  assert.equal(replay.calls[0]!.refs.projectId, 'p_1')
  assert.deepEqual(JSON.parse(replay.calls[0]!.output!), receipt)
})
