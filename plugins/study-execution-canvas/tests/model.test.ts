import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { foldAll, foldEvent, initialState } from '../src/shared/fold.ts'
import { artifactsOf, derive, timeline, toolCards } from '../src/client/model.ts'
import { buildGraph } from '../src/client/graph.ts'
import { piecesOf } from '../src/client/gallery-model.ts'

const SESSION = 'session-766d7923-60c0-4f39-9849-737165fc32fb'
const events = readFileSync(new URL('./fixtures/winter-ski-session.jsonl', import.meta.url), 'utf8').trim().split('\n').map(l => JSON.parse(l))

test('stages of the recorded business-card session', () => {
  const exec = foldAll(SESSION, events)
  const artifacts = artifactsOf(exec, {}, {})
  assert.equal(artifacts.length, 7)
  const d = derive(exec, artifacts, {}, 6)
  assert.deepEqual(d.stages.map(s => s.status), ['done', 'done', 'running', 'blocked', 'done', 'done'])
  const g = buildGraph(exec, d, {})
  const ids = g.nodes.map(n => n.id)
  assert.ok(ids.includes('human:kv') && ids.includes('human:plan'))
  assert.equal(g.nodes.filter(n => n.type === 'material').length, 7)
  assert.ok(g.edges.every(e => ids.includes(e.source) && ids.includes(e.target)))
  assert.ok(g.nodes.every((a, i) => g.nodes.every((b, j) => i === j || a.position.x !== b.position.x || a.position.y !== b.position.y)), 'no overlapping nodes')
})

test('pending tool shows waiting; image failures collapse with a retry edge', () => {
  let s = initialState(SESSION)
  s = foldEvent(s, { type: 'turn/start', seq: 1, time: 1, data: { turn: 1 } })
  for (let i = 0; i < 3; i++) {
    s = foldEvent(s, { type: 'tool/call', seq: 2 + i * 2, time: 2 + i, data: { turn: 1, callId: `f${i}`, name: 'generate_image', arguments: `{"prompt":"海报 ${i}"}` } })
    s = foldEvent(s, { type: 'tool/result', seq: 3 + i * 2, time: 3 + i, data: { error: { code: 'NO_KEY', reason: 'missing key' }, message: { toolCallId: `f${i}`, isError: true, content: [{ type: 'text', text: 'missing key' }] } } })
  }
  s = foldEvent(s, { type: 'tool/call', seq: 20, time: 20, data: { turn: 1, callId: 'ok', name: 'generate_image', arguments: '{"prompt":"宣传海报","provider":"openai-compat"}' } })
  let d = derive(s, artifactsOf(s, {}, {}), {}, null)
  assert.equal(d.stages.find(x => x.id === 'generate')!.status, 'retrying')
  let g = buildGraph(s, d, {})
  assert.ok(g.nodes.some(n => n.id === 'failed:generate' && n.data.callIds.length === 3))
  assert.ok(g.edges.some(e => e.source === 'failed:generate' && e.target === 'call:ok' && e.data.state === 'retry'))
  s = foldEvent(s, { type: 'tool/result', seq: 21, time: 30, data: { meta: { kind: 'dsh-image-gen', attachment: { attachmentId: 'a1', mediaType: 'image/png', bytes: 1, width: 1024, height: 1536 }, provider: 'openai-compat', model: 'm', output: 'png', prompt: '宣传海报' }, message: { toolCallId: 'ok', content: [{ type: 'text', text: 'ok' }] } } })
  s = foldEvent(s, { type: 'turn/end', seq: 22, time: 31, data: { turn: 1, reason: { kind: 'completed' } } })
  const artifacts = artifactsOf(s, {}, {}, [{ id: 'poster', name: '宣传海报', ratio: 2 / 3 }, { id: 'banner', name: '研学条幅', ratio: 4 }])
  assert.equal(artifacts[0]!.materialId, 'poster')
  d = derive(s, artifacts, { a1: { id: 'a1', fileOk: true, pdfOk: null, width: 1024, height: 1536, ratioOk: true } }, 2)
  assert.deepEqual(d.stages.map(x => x.status), ['pending', 'skipped', 'done', 'done', 'waiting_human', 'blocked'])
  assert.equal(timeline(s).filter(i => i.status === 'failed').length, 3)
  assert.equal(toolCards(s, ['generate_image', 'study_list_templates']).find(c => c.name === 'study_list_templates')!.status, 'idle')
})

test('已归档手册物料行会在画布中显示完成态并保留文档资产', () => {
  const pieces = piecesOf(null, [], ['handbook'], [{ materialId: 'handbook', quantity: 1, status: 'done', assetId: 'a_manual' }], [{ id: 'a_manual', contentType: 'application/pdf', filename: '手册.pdf', url: '/api/files/uploads-assets/a_manual.pdf' }])
  assert.equal(pieces[0]!.material?.assetId, 'a_manual')
  assert.equal(pieces[0]!.asset?.contentType, 'application/pdf')
})
