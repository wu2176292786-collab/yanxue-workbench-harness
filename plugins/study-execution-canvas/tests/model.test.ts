import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { foldAll, foldEvent, initialState } from '../src/shared/fold.ts'
import { artifactsOf, derive, fileUrl, timeline, toolCards } from '../src/client/model.ts'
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
  // Default view: only the six stage nodes on one mainline.
  const g = buildGraph(exec, d, {})
  assert.deepEqual(g.nodes.map(n => n.id), d.stages.map(s => `stage:${s.id}`))
  assert.equal(g.edges.length, 5)
  // Expanding a stage reveals its human decisions and merged material nodes.
  const parse = buildGraph(exec, d, {}, 'parse')
  assert.ok(parse.nodes.some(n => n.id === 'human:plan'))
  const gen = buildGraph(exec, d, {}, 'generate')
  assert.ok(gen.nodes.some(n => n.id === 'human:kv'))
  // 7 artifacts collapse into 6 material groups (the two poster candidates share a material).
  assert.equal(gen.nodes.filter(n => n.type === 'material').length, 6)
  assert.ok(gen.edges.every(e => gen.nodes.some(n => n.id === e.source) && gen.nodes.some(n => n.id === e.target)))
  assert.ok(gen.nodes.every((a, i) => gen.nodes.every((b, j) => i === j || a.position.x !== b.position.x || a.position.y !== b.position.y)), 'no overlapping nodes')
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
  // Stage view: the three failures and the retry merge into one tool node; retries are a badge, not an edge.
  let g = buildGraph(s, d, {}, 'generate')
  const merged = g.nodes.find(n => n.id === 'tool:generate_image')!
  assert.ok(merged)
  assert.deepEqual(merged.data.callIds.length, 4)
  assert.match(merged.data.badge ?? '', /重试/)
  assert.ok(!g.edges.some(e => e.data.state === 'retry'))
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

test('已归档资产的展示 URL 走 /study/files 镜像桥而不是裸拼接 /study', () => {
  // 回归：卡片曾用 `/study${asset.url}` 拼成 /study/api/files/…（404），
  // 唯一服务通道是 /study/files/api/files/…（后台桥）。素材中心用同一 fileUrl。
  assert.equal(fileUrl('/api/files/tenants/t_x/assets/a_1.png'), '/study/files/api/files/tenants/t_x/assets/a_1.png')
})

test('SVG 修正版替代旧手环，保留其他物料和未分类成果的检查', () => {
  let s = initialState(SESSION)
  for (const [n, prompt] of ['手环', '手环', '海报', '其他'].entries()) {
    const callId = 'image' + n
    s = foldEvent(s, { type: 'tool/call', seq: 2*n+1, data: { turn: 1, callId, name: 'generate_image', arguments: JSON.stringify({ prompt }) } })
    const meta = n === 1 ? { kind: 'dsh-image-gen-svg', prompt, svg: '<svg viewBox="0 0 4040 505"/>' }
      : { kind: 'dsh-image-gen', prompt, attachment: { attachmentId: callId } }
    s = foldEvent(s, { type: 'tool/result', seq: 2*n+2, data: { meta, message: { toolCallId: callId } } })
  }
  const artifacts = artifactsOf(s, {}, {}, [{ id: 'wristband', name: '手环', ratio: 8 }, { id: 'poster', name: '海报', ratio: 1 }])
  assert.equal(artifacts.length, 4)
  const quality = Object.fromEntries(artifacts.map((a, i) => [a.id, { id: a.id, fileOk: true, pdfOk: null, width: null, height: null, ratioOk: i === 1 || i === 2 }]))
  const stage = () => derive(s, artifacts, quality, null).stages.find(s => s.id === 'qa')!
  assert.match(stage().note, /3\/3 张，有 1 张/)
  quality.image3!.ratioOk = true
  assert.equal(stage().status, 'done')
  delete quality[artifacts[1]!.id]
  assert.equal(stage().status, 'running')
})

test('拒绝锁团单保留中性历史，后续成功更新阶段和工具节点', () => {
  const name = 'study_trip_lock_brief'
  for (const approvalEvents of [true, false]) {
    let s = foldEvent(initialState(SESSION), { type: 'tool/call', seq: 1, data: { name, callId: 'first' } })
    if (approvalEvents) {
      s = foldEvent(s, { type: 'approval/asked', seq: 2, data: { id: 'a', callId: 'first' } })
      s = foldEvent(s, { type: 'approval/decided', seq: 3, data: { id: 'a', outcome: 'rejected' } })
    }
    s = foldEvent(s, { type: 'tool/result', seq: 4, data: { error: { code: 'APPROVAL_REJECTED' }, message: { toolCallId: 'first', isError: true } } })
    const rejected = derive(s, [], {}, null)
    assert.equal(rejected.stages.find(x => x.id === 'parse')?.status, 'denied')
    assert.equal(rejected.stages.find(x => x.id === 'generate')?.status, 'pending')
    assert.equal(s.events.at(-1)?.type, 'tool.denied')
    assert.equal(s.calls[0]?.output, '你已拒绝这次操作')
    assert.ok(!timeline(s).some(item => item.status === 'failed'))
    assert.ok(!buildGraph(s, rejected, {}).nodes.some(node => node.data.status === 'failed'))
    s = foldEvent(s, { type: 'tool/call', seq: 5, data: { name, callId: 'second' } })
    s = foldEvent(s, { type: 'tool/result', seq: 6, data: { message: { toolCallId: 'second' } } })
    const finished = derive(s, [], {}, null)
    assert.equal(finished.stages.find(x => x.id === 'parse')?.status, 'done')
    const node = buildGraph(s, finished, {}, 'parse').nodes.find(x => x.id === `tool:${name}`)!
    assert.equal(node.data.status, 'done')
    assert.deepEqual(node.data.callIds, ['first', 'second'])
    assert.equal(toolCards(s, null)[0]?.failures, 0)
    assert.equal(timeline(s)[0]?.status, 'denied')
  }
})

test('成果展台的七张卡片包含一份归档手册和六项待生成物料', () => {
  const planned = ['handbook', 'banner', 'poster', 'badge', 'flag', 'bag', 'card']
  const cards = piecesOf(null, [], planned, [{ materialId: 'handbook', quantity: 1, status: 'done', assetId: 'a' }],
    [{ id: 'a', contentType: 'application/pdf', filename: '手册.pdf', url: '/manual.pdf' }])
  const workspace = readFileSync(new URL('../src/client/ExecutionWorkspace.tsx', import.meta.url), 'utf8')
  assert.ok(workspace.includes('设计成果 (${pieces.length})') && workspace.includes('pieces={pieces}'))
  assert.equal(cards.length, 7)
  assert.equal(cards.filter(card => card.asset).length, 1)
  assert.equal(cards.filter(card => !card.asset && !card.shown).length, 6)
})

test('审批记录区分问题、待答和已答结果', () => {
  let state = foldEvent(initialState(SESSION), { type: 'tool/call', seq: 1, time: 1, data: { callId: 'lock', name: 'study_trip_lock_brief' } })
  state = foldEvent(state, { type: 'approval/asked', seq: 2, time: 2, data: { id: 'a', callId: 'lock', reason: '锁定团单？' } })
  assert.equal(timeline(state).at(-1)?.approvalResult, '尚无审批结果')
  state = foldEvent(state, { type: 'approval/decided', seq: 3, time: 4, data: { id: 'a', outcome: 'allowed-once' } })
  const row = timeline(state).at(-1)!
  assert.deepEqual([row.label, row.summary, row.approvalResult, row.durationMs], ['操作审批', '锁定团单？', '审批结果：允许一次', 2])
})

test('失败重试成功后失败节点降级为历史信息，不再与成品同屏矛盾（问题 7 回归）', () => {
  let s = initialState(SESSION)
  s = foldEvent(s, { type: 'turn/start', seq: 1, time: 1, data: { turn: 1 } })
  for (let i = 0; i < 3; i++) {
    s = foldEvent(s, { type: 'tool/call', seq: 2 + i * 2, time: 2 + i, data: { turn: 1, callId: `f${i}`, name: 'generate_image', arguments: `{"prompt":"手环 ${i}"}` } })
    s = foldEvent(s, { type: 'tool/result', seq: 3 + i * 2, time: 3 + i, data: { error: { code: 'UPSTREAM', reason: 'upstream' }, message: { toolCallId: `f${i}`, isError: true, content: [{ type: 'text', text: 'upstream' }] } } })
  }
  // f2 的重试成功。
  s = foldEvent(s, { type: 'tool/call', seq: 20, time: 20, data: { turn: 1, callId: 'r2', name: 'generate_image', arguments: '{"prompt":"手环"}', retryOf: 'f2' } })
  s = foldEvent(s, { type: 'tool/result', seq: 21, time: 30, data: { meta: { kind: 'dsh-image-gen', attachment: { attachmentId: 'a9', mediaType: 'image/png', bytes: 1, width: 1500, height: 563 }, provider: 'p', model: 'm', output: 'png', prompt: '手环' }, message: { toolCallId: 'r2', content: [{ type: 'text', text: 'ok' }] } } })
  s = foldEvent(s, { type: 'turn/end', seq: 22, time: 31, data: { turn: 1, reason: { kind: 'completed' } } })
  const d = derive(s, artifactsOf(s, {}, {}), {}, null)
  // Stage view: no separate failed-attempt node exists; the merged tool node ends in the
  // retry's success and carries the retry badge, so it never contradicts the finished artifact.
  const g = buildGraph(s, d, {}, 'generate')
  assert.ok(!g.nodes.some(n => n.id === 'failed:generate'))
  const merged = g.nodes.find(n => n.id === 'tool:generate_image')!
  assert.ok(merged)
  assert.equal(merged.data.status, 'done')
  assert.match(merged.data.badge ?? '', /重试/)
})

test('生成数量按物料去重：重试版本不多算（问题 7 回归）', () => {
  let s = initialState(SESSION)
  s = foldEvent(s, { type: 'turn/start', seq: 1, time: 1, data: { turn: 1 } })
  // 同一物料 banner 先生成失败版（无产出），重试成功；计数应为 1/1 而不是 1/2。
  s = foldEvent(s, { type: 'tool/call', seq: 2, time: 2, data: { turn: 1, callId: 'b0', name: 'generate_image', arguments: '{"prompt":"条幅","aspect_ratio":"3:1"}' } })
  s = foldEvent(s, { type: 'tool/result', seq: 3, time: 3, data: { error: { code: 'UPSTREAM', reason: 'x' }, message: { toolCallId: 'b0', isError: true, content: [{ type: 'text', text: 'x' }] } } })
  s = foldEvent(s, { type: 'tool/call', seq: 4, time: 4, data: { turn: 1, callId: 'b1', name: 'generate_image', arguments: '{"prompt":"条幅","aspect_ratio":"3:1"}', retryOf: 'b0' } })
  s = foldEvent(s, { type: 'tool/result', seq: 5, time: 5, data: { meta: { kind: 'dsh-image-gen', attachment: { attachmentId: 'ab', mediaType: 'image/png', bytes: 1, width: 2118, height: 742 }, provider: 'p', model: 'm', output: 'png', prompt: '研学条幅 按 3:1 生成' }, message: { toolCallId: 'b1', content: [{ type: 'text', text: 'ok' }] } } })
  s = foldEvent(s, { type: 'turn/end', seq: 6, time: 6, data: { turn: 1, reason: { kind: 'completed' } } })
  const artifacts = artifactsOf(s, {}, {}, [{ id: 'banner', name: '研学条幅', ratio: 3 }])
  assert.equal(artifacts.length, 1)
  const d = derive(s, artifacts, {}, null)
  assert.equal(d.stages.find(x => x.id === 'generate')!.note, '1/1 张已完成')
})

test('比例检查辅助：提示词比例命中则不误报，裁切指引跳过检查（问题 7 回归）', async () => {
  const { promptRatios, promptExpectsCrop } = await import('../src/client/model.ts')
  // f1 批量生图：提示词写 1:1 徽章，refs 是批级 3:2——成品 1:1 命中提示词。
  assert.ok(promptRatios('做一张 1:1 的徽章草图').some(r => Math.abs(r - 1) < 0.01))
  assert.ok(promptRatios('按 3:1（3072x1024 px）生成').some(r => Math.abs(r - 3) < 0.01))
  assert.ok(promptRatios('按 3:1（3072x1024 px）生成').some(r => Math.abs(r - 3) < 0.03))
  assert.equal(promptRatios('没有比例的提示词').length, 0)
  assert.ok(promptExpectsCrop('交付前按 8:1 裁切（裁掉上下，保留约 37% 画面高度）'))
  assert.ok(promptExpectsCrop('成品需按 10:1 重排'))
  assert.equal(promptExpectsCrop('普通的物料提示词'), false)
})
