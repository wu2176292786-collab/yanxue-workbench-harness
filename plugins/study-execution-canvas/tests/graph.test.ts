/**
 * 执行画布第一阶段改版（2026-12-11）的分组/折叠布局回归：
 * 默认只有阶段节点；展开后同工具合并、同物料合并；边只沿主线加一分组线，
 * 不存在相邻列全连接。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { foldEvent, initialState } from '../src/shared/fold.ts'
import { artifactsOf, derive, type Artifact } from '../src/client/model.ts'
import { buildGraph, stageSummary, layoutForWidth, COLUMN_WIDTH, GROUP_MAX_COLS, STAGE_NODE_W, type GraphEdge, type GraphNode } from '../src/client/graph.ts'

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

test('展开态边数 = 主线 5 + 分组线 1：阶段到子节点不再扇出，不存在全连接', () => {
  const s = busySession()
  const d = derive(s, artifactsOf(s, {}, {}), {}, null)
  const g = buildGraph(s, d, {}, 'generate')
  const children = g.nodes.filter(n => n.data.kind !== 'stage' && n.data.kind !== 'group')
  assert.ok(children.length >= 8, `expected at least 8 merged children, got ${children.length}`)
  // 5 条主线边 + 恰好一条阶段到分组框的连线。
  assert.equal(g.edges.length, 6, `edge count ${g.edges.length} != 5+1`)
  const groupEdges = g.edges.filter(e => e.id.startsWith('grp:'))
  assert.equal(groupEdges.length, 1)
  assert.equal(groupEdges[0]!.source, 'stage:generate')
  assert.equal(groupEdges[0]!.target, 'group:generate')
  // 没有任何边直接连到子节点：所有边的两端都不是子节点。
  const childIds = new Set(children.map(n => n.id))
  assert.ok(g.edges.every(e => !childIds.has(e.target)), 'no fan-out edges into children')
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

test('子节点按行排布：每行最多列数上限、同行 y 相同、整组居中于展开阶段正下方', () => {
  const s = busySession()
  const d = derive(s, artifactsOf(s, {}, {}), {}, null)
  const g = buildGraph(s, d, {}, 'generate')
  // 位置不重叠，阶段节点在 y=0，子节点与分组框都在主线下面。
  const group = g.nodes.find(n => n.data.kind === 'group')!
  assert.equal(group.id, 'group:generate')
  assert.match(group.data.label, /生成设计 · \d+ 项/)
  const others = g.nodes.filter(n => n.id !== group.id)
  assert.ok(others.every((a, i) => others.every((b, j) => i === j || a.position.x !== b.position.x || a.position.y !== b.position.y)), 'no overlapping nodes')
  assert.ok(g.nodes.filter(n => n.data.kind === 'stage').every(n => n.position.y === 0))
  const children = g.nodes.filter(n => n.data.kind !== 'stage' && n.data.kind !== 'group')
  assert.ok(children.every(n => n.position.y > 0))
  // 行结构：同一行 y 完全相同，每行不超过列数上限；行间 y 固定递增。
  const rows = new Map<number, typeof children>()
  for (const c of children) {
    const list = rows.get(c.position.y) ?? []
    list.push(c)
    rows.set(c.position.y, list)
  }
  const ys = [...rows.keys()].sort((a, b) => a - b)
  assert.ok(ys.length >= 3, `expected at least 3 rows for ${children.length} children, got ${ys.length}`)
  for (const y of ys) assert.ok(rows.get(y)!.length <= GROUP_MAX_COLS, `row at y=${y} has ${rows.get(y)!.length} nodes > ${GROUP_MAX_COLS}`)
  assert.ok(ys.every((y, i) => i === 0 || y - ys[i - 1]! === ys[1]! - ys[0]!), 'uniform row spacing')
  // 行内 x 单调递增，且相邻两节点列距一致。
  for (const row of rows.values()) {
    const xs = row.map(n => n.position.x).sort((a, b) => a - b)
    for (let i = 1; i < xs.length; i++) assert.equal(xs[i]! - xs[i - 1]!, xs[1]! - xs[0]!)
  }
  // 分组框包住全部子节点，且整组水平居中于「生成设计」阶段（索引 2）正下方。
  const stageCx = 2 * COLUMN_WIDTH + 84
  const groupCx = group.position.x + (group.width ?? 0) / 2
  assert.ok(Math.abs(groupCx - stageCx) < 1, `group center ${groupCx} should align with stage center ${stageCx}`)
  for (const c of children) {
    assert.ok(c.position.x >= group.position.x && c.position.x + 152 <= group.position.x + (group.width ?? 0), `child ${c.id} inside group horizontally`)
    assert.ok(c.position.y >= group.position.y && c.position.y + 64 <= group.position.y + (group.height ?? 0), `child ${c.id} inside group vertically`)
  }
  // 分组宽度不超出主线太多：整组宽度小于主线总宽度。
  assert.ok((group.width ?? 0) < COLUMN_WIDTH * (6 - 1), 'group not wider than the mainline span')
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

// ── 窄栏自适应竖向布局（2026-12-11）────────────────────────────────────
// 右侧栏画布宽约 610px，横向六个阶段排进去缩放只剩约 0.5，文字读不清。
// 宽度排不下（缩放跌破 0.9）时改竖向主线，缩放保持 1，上下拖动查看。

test('layoutForWidth：窄容器竖向、宽容器横向，网格列数随宽度收窄', () => {
  // 610px 是线上右侧栏的真实画布宽：竖向 + 2 列网格。
  assert.deepEqual(layoutForWidth(610), { orientation: 'vertical', cols: 2, laneWidth: 610 })
  // 宽度足够放下横向主线（缩放 ≥ 0.9）：主线宽 5×196+168 = 1148 → w ≥ 1033。
  assert.equal(layoutForWidth(1060).orientation, 'horizontal')
  assert.equal(layoutForWidth(1060).cols, GROUP_MAX_COLS)
  assert.equal(layoutForWidth(1034).orientation, 'horizontal')
  assert.equal(layoutForWidth(1030).orientation, 'vertical')
  // 更窄时子节点网格降到 1 列。
  const slim = layoutForWidth(420)
  assert.equal(slim.orientation, 'vertical')
  assert.equal(slim.cols, 1)
  // 未测量到宽度时保持横向旧行为。
  assert.equal(layoutForWidth(undefined).orientation, 'horizontal')
  assert.equal(layoutForWidth(0).orientation, 'horizontal')
})

test('竖向布局：六个阶段从上到下排，x 相同、y 等差递增，连线改竖直方向', () => {
  const s = busySession()
  const d = derive(s, artifactsOf(s, {}, {}), {}, null)
  const g = buildGraph(s, d, {}, null, layoutForWidth(610))
  const stages = g.nodes.filter(n => n.data.kind === 'stage')
  assert.equal(stages.length, 6)
  const xs = new Set(stages.map(n => n.position.x))
  assert.equal(xs.size, 1, `stage x values differ: ${JSON.stringify([...xs])}`)
  // x 是车道居中位置，且全部落在 610 宽的容器内。
  const x = stages[0]!.position.x
  assert.ok(x >= 0 && x + STAGE_NODE_W <= 610, `stage lane x ${x} outside container`)
  const ys = stages.map(n => n.position.y)
  for (let i = 1; i < ys.length; i++) assert.ok(ys[i]! > ys[i - 1]!, `stage ${i} not below previous`)
  assert.ok(ys.every((y, i) => i === 0 || y - ys[i - 1]! === ys[1]! - ys[0]!), 'uniform vertical spacing')
  // 主线五条边都从底部到顶部（竖线连接）。
  assert.equal(g.edges.length, 5)
  for (const e of g.edges) {
    assert.equal(e.sourceHandle, 'b')
    assert.equal(e.targetHandle, 't')
  }
  // 内容宽度不超出容器：所有节点右边界 ≤ 610。
  for (const n of g.nodes) {
    const w = n.width ?? (n.data.kind === 'stage' ? STAGE_NODE_W : 152)
    assert.ok(n.position.x >= 0 && n.position.x + w <= 610, `node ${n.id} overflows horizontally`)
  }
})

test('竖向展开：子节点放在该阶段正下方、每行最多 2 列，后面的阶段顺次下移', () => {
  const s = busySession()
  const d = derive(s, artifactsOf(s, {}, {}), {}, null)
  const layout = layoutForWidth(610)
  const g = buildGraph(s, d, {}, 'generate', layout)
  const stages = g.nodes.filter(n => n.data.kind === 'stage')
  const generate = stages.find(n => n.id === 'stage:generate')!
  const qa = stages.find(n => n.id === 'stage:qa')!
  const group = g.nodes.find(n => n.data.kind === 'group')!
  const children = g.nodes.filter(n => n.data.kind !== 'stage' && n.data.kind !== 'group')
  // 分组框在生成设计阶段正下方，中心对齐。
  assert.ok(group.position.y > generate.position.y + 52, 'group below the expanded stage')
  const stageCx = generate.position.x + STAGE_NODE_W / 2
  assert.ok(Math.abs(group.position.x + (group.width ?? 0) / 2 - stageCx) < 1, 'group centered under the stage')
  // 每行最多 2 列（窄栏）。
  const rows = new Map<number, number>()
  for (const c of children) rows.set(c.position.y, (rows.get(c.position.y) ?? 0) + 1)
  for (const [y, count] of rows) assert.ok(count <= 2, `row at y=${y} has ${count} nodes > 2`)
  // 后面的阶段（qa/review/deliver）在分组框下方顺次下移，不与分组重叠。
  const groupBottom = group.position.y + (group.height ?? 0)
  for (const id of ['stage:qa', 'stage:review', 'stage:deliver']) {
    const n = stages.find(x => x.id === id)!
    assert.ok(n.position.y >= groupBottom, `${id} not pushed below the group`)
  }
  // 前面的阶段不受影响，等差间距保持。
  const parse = stages.find(n => n.id === 'stage:parse')!
  const plan = stages.find(n => n.id === 'stage:plan')!
  assert.equal(plan.position.y - parse.position.y, generate.position.y - plan.position.y)
  void qa
  // 所有节点横向不超出容器。
  for (const n of g.nodes) {
    const w = n.width ?? (n.data.kind === 'stage' ? STAGE_NODE_W : 152)
    assert.ok(n.position.x >= 0 && n.position.x + w <= 610, `node ${n.id} overflows horizontally`)
  }
})

test('竖向布局边数不变：主线 5 + 分组线 1，主线仍是竖线', () => {
  const s = busySession()
  const d = derive(s, artifactsOf(s, {}, {}), {}, null)
  const g = buildGraph(s, d, {}, 'generate', layoutForWidth(610))
  assert.equal(g.edges.length, 6)
  const mainline = g.edges.filter(e => e.id.startsWith('stage:'))
  assert.equal(mainline.length, 5)
  assert.ok(mainline.every(e => e.sourceHandle === 'b' && e.targetHandle === 't'))
  const grp = g.edges.filter(e => e.id.startsWith('grp:'))
  assert.equal(grp.length, 1)
  assert.equal(grp[0]!.sourceHandle, 'b')
})
