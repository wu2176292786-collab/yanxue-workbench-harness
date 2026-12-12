/**
 * 执行画布第一阶段改版（2026-12-11）的分组/折叠布局回归：
 * 默认只有阶段节点；展开后同工具合并、同物料合并；边只沿主线加一分组线，
 * 不存在相邻列全连接。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { foldEvent, initialState } from '../src/shared/fold.ts'
import { artifactsOf, derive, type Artifact } from '../src/client/model.ts'
import { buildGraph, stageSummary, type GraphEdge, type GraphNode } from '../src/client/graph.ts'

const SESSION = 'session-graph-test'

const tool = (s: any, seq: number, name: string, callId: string, args: Record<string, unknown> = {}, extra: Record<string, unknown> = {}) =>
  foldEvent(s, { type: 'tool/call', seq, time: seq * 1000, data: { turn: 1, callId, name, arguments: JSON.stringify(args), ...extra } })
const ok = (s: any, seq: number, callId: string, meta: any = null) =>
  foldEvent(s, { type: 'tool/result', seq, time: seq * 1000, data: { meta, message: { toolCallId: callId, content: [{ type: 'text', text: 'ok' }] } } })
// 真实生图错误以 isError 文本返回（没有大写错误码），fold 保留原文作为失败原因。
const err = (s: any, seq: number, callId: string, text = '生图服务错误') =>
  foldEvent(s, { type: 'tool/result', seq, time: seq * 1000, data: { message: { toolCallId: callId, isError: true, content: [{ type: 'text', text }] } } })

/** Session with 8 distinct tools in the generate stage, some repeated. */
function busySession() {
  let s = initialState(SESSION)
  s = foldEvent(s, { type: 'turn/start', seq: 1, time: 1, data: { turn: 1 } })
  // 11 次调用、8 个不同工具；generate_image 第二次失败、第三次是它的重试（fold 自动识别）。
  const genTools = ['generate_image', 'generate_image', 'generate_image', 'edit_image', 'generate_images', 'decompose_image_layers', 'study_generate_manual', 'study_task_status', 'study_task_status', 'study_generate_designs', 'study_task_status', 'upscale_image']
  genTools.forEach((name, i) => {
    const callId = `g${i}`
    s = tool(s, 10 + i * 2, name, callId, name === 'generate_image' ? { prompt: `手环 ${i}` } : {})
    if (i === 1) s = err(s, 11 + i * 2, callId, '上游服务错误')
    else s = ok(s, 11 + i * 2, callId)
  })
  return s
}

test('默认视图只有六个阶段节点，主线五条边', () => {
  const s = busySession()
  const d = derive(s, artifactsOf(s, {}, {}), {}, null)
  const g = buildGraph(s, d, {})
  assert.deepEqual(g.nodes.map(n => n.id), ['stage:parse', 'stage:plan', 'stage:generate', 'stage:qa', 'stage:review', 'stage:deliver'])
  assert.ok(g.nodes.every(n => n.data.kind === 'stage'))
  assert.equal(g.edges.length, 5)
  for (let i = 0; i < 5; i++) {
    assert.equal(g.edges[i]!.source, `stage:${['parse', 'plan', 'generate', 'qa', 'review'][i]}`)
    assert.equal(g.edges[i]!.target, `stage:${['plan', 'generate', 'qa', 'review', 'deliver'][i]}`)
  }
})

test('阶段节点用中文业务名和结果摘要，不出现内部工具名', () => {
  const s = busySession()
  const d = derive(s, artifactsOf(s, {}, {}), {}, null)
  const g = buildGraph(s, d, {})
  const labels = g.nodes.map(n => n.data.label)
  assert.deepEqual(labels, ['方案解析', '规划物料', '生成设计', '质量检查', '人工审核', '成果交付'])
  for (const n of g.nodes) {
    assert.ok(!/^[a-z_]+$/.test(n.data.label), `${n.data.label} is not a raw tool name`)
    assert.ok(!n.data.sub.includes('generate_image') && !n.data.sub.includes('study_'), `sub leaks tool name: ${n.data.sub}`)
  }
  // 生成阶段有 11 次调用，摘要里出现次数与人话状态。
  const gen = d.stages.find(x => x.id === 'generate')!
  const sub = g.nodes.find(n => n.id === 'stage:generate')!.data.sub
  assert.ok(sub.length > 0)
  assert.equal(stageSummary(gen), sub)
})

test('展开一个阶段后出现合并后的调用节点；同工具多次调用合成一个节点并显示次数与重试', () => {
  const s = busySession()
  const d = derive(s, artifactsOf(s, {}, {}), {}, null)
  const g = buildGraph(s, d, {}, 'generate')
  const tools = g.nodes.filter(n => n.data.kind === 'tool' || n.data.kind === 'skill')
  const names = tools.map(n => n.id)
  // 8 个不同工具各一个节点；generate_image 的 3 次调用合并。
  assert.ok(names.includes('tool:generate_image'))
  assert.equal(tools.filter(n => n.id === 'tool:generate_image').length, 1)
  const image = tools.find(n => n.id === 'tool:generate_image')!
  assert.deepEqual(image.data.callIds, ['g0', 'g1', 'g2'])
  assert.match(image.data.sub, /3 次/)
  assert.match(image.data.badge ?? '', /重试 ×1/)
  const status = tools.find(n => n.id === 'tool:study_task_status')!
  assert.deepEqual(status.data.callIds.length, 3)
  // 节点标题是业务名不是内部名。
  assert.equal(image.data.label, '图像生成')
})

test('同一物料的多张生成结果合成一个节点并显示张数', () => {
  let s = initialState(SESSION)
  s = foldEvent(s, { type: 'turn/start', seq: 1, time: 1, data: { turn: 1 } })
  // 手环三个版本（多次修改重生成），海报一次。
  const attach = (id: string, prompt: string) => ({ kind: 'dsh-image-gen', attachment: { attachmentId: id, mediaType: 'image/png', bytes: 1, width: 4040, height: 505 }, provider: 'p', model: 'm', prompt })
  s = tool(s, 2, 'generate_image', 'w0', { prompt: '手环', aspect_ratio: '8:1' })
  s = ok(s, 3, 'w0', attach('aw0', '手环'))
  s = tool(s, 4, 'edit_image', 'w1', { prompt: '手环改一版颜色', aspect_ratio: '8:1' })
  s = ok(s, 5, 'w1', attach('aw1', '手环改一版颜色'))
  s = tool(s, 6, 'edit_image', 'w2', { prompt: '手环再改一版文字', aspect_ratio: '8:1' })
  s = ok(s, 7, 'w2', attach('aw2', '手环再改一版文字'))
  s = tool(s, 8, 'generate_image', 'p0', { prompt: '海报' })
  s = ok(s, 9, 'p0', { kind: 'dsh-image-gen', attachment: { attachmentId: 'ap0', mediaType: 'image/png', bytes: 1, width: 1024, height: 1536 }, provider: 'p', model: 'm', prompt: '海报' })
  const artifacts = artifactsOf(s, {}, {}, [{ id: 'wristband', name: '分队手环', ratio: 8 }, { id: 'poster', name: '海报', ratio: 2 / 3 }])
  assert.equal(artifacts.filter(a => a.materialId === 'wristband').length, 3)
  const d = derive(s, artifacts, {}, null)
  const catalog = {
    wristband: { id: 'wristband', name: '分队手环', aspectLabel: '8:1', widthMm: null, heightMm: null },
    poster: { id: 'poster', name: '海报', aspectLabel: '2:3', widthMm: null, heightMm: null },
  }
  const g = buildGraph(s, d, catalog, 'generate')
  const materials = g.nodes.filter(n => n.type === 'material')
  // 三张手环合成一个节点显示 3 张；海报一个节点。
  const band = materials.filter(n => n.data.label === '分队手环')
  assert.equal(band.length, 1)
  assert.match(band[0]!.data.sub, /3 张/)
  // 默认展示最终采用（最新成功）的那张。
  assert.equal(band[0]!.data.artifactId, 'aw2')
  assert.equal(materials.filter(n => n.data.label === '海报').length, 1)
})

test('边数量随阶段线性增长，不存在相邻列全连接（8 个工具展开 ≤ 5+8）', () => {
  const s = busySession()
  const d = derive(s, artifactsOf(s, {}, {}), {}, null)
  const g = buildGraph(s, d, {}, 'generate')
  const children = g.nodes.filter(n => n.data.kind !== 'stage').length
  assert.ok(children <= 8 + 2, `expected at most 8 merged children, got ${children}`)
  // 5 条主线边 + 每个子节点至多一条分组线。
  assert.ok(g.edges.length <= 5 + 8, `edge count ${g.edges.length} exceeds 5+8`)
  // 没有子节点之间的交叉线：所有非主线边都来自展开的阶段本身。
  const mainline = (e: (typeof g.edges)[number]) => e.id.startsWith('stage:')
  const group = (e: (typeof g.edges)[number]) => e.id.startsWith('grp:') && e.source === 'stage:generate'
  assert.equal(g.edges.filter(e => !mainline(e) && !group(e)).length, 0)
  // 也没有任何 retry 边。
  assert.ok(!g.edges.some(e => e.data.state === 'retry'))
})

test('主线阶段之间只有一条链：折叠态没有全连接', () => {
  const s = busySession()
  const d = derive(s, artifactsOf(s, {}, {}), {}, null)
  for (const expanded of [null, 'parse', 'plan', 'qa', 'review', 'deliver'] as const) {
    const g: { nodes: GraphNode[]; edges: GraphEdge[] } = buildGraph(s, d, {}, expanded)
    const mainline = g.edges.filter(e => e.id.startsWith('stage:'))
    assert.equal(mainline.length, 5)
    // 每对相邻阶段之间恰好一条边。
    const pairs = new Set(mainline.map(e => `${e.source}->${e.target}`))
    assert.equal(pairs.size, 5)
    // 边的两端都真实存在。
    const ids = new Set(g.nodes.map(n => n.id))
    assert.ok(g.edges.every(e => ids.has(e.source) && ids.has(e.target)))
  }
})

test('失败阶段节点显示一句人话失败原因', () => {
  let s = initialState(SESSION)
  s = foldEvent(s, { type: 'turn/start', seq: 1, time: 1, data: { turn: 1 } })
  s = tool(s, 2, 'generate_image', 'f0', { prompt: '海报' })
  s = err(s, 3, 'f0', '今日生图张数已用完，次日 00:00 恢复')
  s = foldEvent(s, { type: 'turn/end', seq: 4, time: 4, data: { turn: 1, reason: { kind: 'completed' } } })
  const d = derive(s, artifactsOf(s, {}, {}), {}, null)
  assert.equal(d.stages.find(x => x.id === 'generate')!.status, 'failed')
  const g = buildGraph(s, d, {})
  const n = g.nodes.find(x => x.id === 'stage:generate')!
  assert.equal(n.data.status, 'failed')
  assert.match(n.data.sub, /执行失败：/)
  assert.match(n.data.sub, /生图/)
})

test('再次传入 null 收起后子节点消失', () => {
  const s = busySession()
  const d = derive(s, artifactsOf(s, {}, {}), {}, null)
  assert.ok(buildGraph(s, d, {}, 'generate').nodes.length > 6)
  const g = buildGraph(s, d, {}, null)
  assert.equal(g.nodes.length, 6)
  assert.equal(g.edges.length, 5)
})

test('展开的阶段节点带有展开态标记，其余收起', () => {
  const s = busySession()
  const d = derive(s, artifactsOf(s, {}, {}), {}, null)
  const g = buildGraph(s, d, {}, 'generate')
  for (const n of g.nodes.filter(x => x.data.kind === 'stage')) {
    assert.equal(n.data.caret, true)
    assert.equal(n.data.expanded, n.id === 'stage:generate')
  }
})

test('位置不重叠：子节点在主线下面一排', () => {
  const s = busySession()
  const d = derive(s, artifactsOf(s, {}, {}), {}, null)
  const g = buildGraph(s, d, {}, 'generate')
  assert.ok(g.nodes.every((a, i) => g.nodes.every((b, j) => i === j || a.position.x !== b.position.x || a.position.y !== b.position.y)), 'no overlapping nodes')
  assert.ok(g.nodes.filter(n => n.data.kind === 'stage').every(n => n.position.y === 0))
  assert.ok(g.nodes.filter(n => n.data.kind !== 'stage').every(n => n.position.y > 0))
})

test('artifactsOf fixture 形态：未归类批次按调用成组', () => {
  // 两次调用各生成一张没有物料归属的图：它们不属于同一物料，不能合并成一个假物料节点。
  let s = initialState(SESSION)
  s = foldEvent(s, { type: 'turn/start', seq: 1, time: 1, data: { turn: 1 } })
  s = tool(s, 2, 'generate_image', 'u0', { prompt: '一张草图' })
  s = ok(s, 3, 'u0', { kind: 'dsh-image-gen', attachment: { attachmentId: 'au0', mediaType: 'image/png', bytes: 1, width: 100, height: 100 }, prompt: '一张草图' })
  s = tool(s, 4, 'generate_image', 'u1', { prompt: '另一张草图' })
  s = ok(s, 5, 'u1', { kind: 'dsh-image-gen', attachment: { attachmentId: 'au1', mediaType: 'image/png', bytes: 1, width: 100, height: 100 }, prompt: '另一张草图' })
  const artifacts = artifactsOf(s, {}, {}) as Artifact[]
  assert.equal(artifacts.filter(a => !a.materialId).length, 2)
  const d = derive(s, artifacts, {}, null)
  const g = buildGraph(s, d, {}, 'generate')
  assert.equal(g.nodes.filter(n => n.type === 'material').length, 2)
})
