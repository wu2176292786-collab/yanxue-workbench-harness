import { test } from 'node:test'
import assert from 'node:assert/strict'
import { EventSchemas } from '@ag-ui/core/schemas'
import { createRunTranslator } from '../src/translate.ts'

const valid = (events: any[]) => { for (const e of events) { const r = EventSchemas.safeParse(e); assert.ok(r.success, `${e.type}: ${JSON.stringify(r.error?.issues)}`) } }

test('text, tool call and interrupt map to valid AG-UI 1.0 events', () => {
  const t = createRunTranslator('s1', 'r1')
  const all = [
    ...t.session({ type: 'step/start', data: { turn: 1, step: 1 } }),
    ...t.stream({ type: 'chunk', chunk: { type: 'text-delta', text: '好的，' } }),
    ...t.stream({ type: 'chunk', chunk: { type: 'text-delta', text: '我先整理方案。' } }),
    ...t.session({ type: 'tool/call', data: { callId: 'c1', name: 'study_confirm_plan', arguments: '{"name":"黄山"}' } }),
    ...t.session({ type: 'tool/result', data: { message: { toolCallId: 'c1', content: [{ type: 'text', text: 'ok' }] }, meta: { projectId: 'p1' } } }),
    ...t.session({ type: 'step/end', data: { turn: 1, step: 1 } }),
    ...t.session({ type: 'turn/end', data: { turn: 1, reason: 'completed' } }),
  ]
  valid([{ type: 'RUN_STARTED', threadId: 's1', runId: 'r1' }, ...all])
  assert.deepEqual(all.map(e => e.type), ['STEP_STARTED', 'TEXT_MESSAGE_START', 'TEXT_MESSAGE_CONTENT', 'TEXT_MESSAGE_CONTENT', 'TEXT_MESSAGE_END',
    'TOOL_CALL_START', 'TOOL_CALL_ARGS', 'TOOL_CALL_END', 'TOOL_CALL_RESULT', 'STATE_SNAPSHOT', 'STEP_FINISHED', 'RUN_FINISHED'])
  const finished = all.at(-1) as any
  assert.equal(finished.outcome.type, 'interrupt')
  assert.equal(finished.outcome.interrupts[0].toolCallId, 'c1')
  assert.ok(t.finished)
})

test('failed turn ends with RUN_ERROR', () => {
  const t = createRunTranslator('s1', 'r2')
  const out = t.session({ type: 'turn/end', data: { turn: 2, reason: { kind: 'error' } } })
  valid(out)
  assert.equal(out[0].type, 'RUN_ERROR')
})
