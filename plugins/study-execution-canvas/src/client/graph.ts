/**
 * Deterministic execution-graph layout. Columns follow the study workflow stages; a node
 * exists for every tool the Session actually called (grouped per tool, image batches per
 * call), every design output and every human decision. Stages without any recorded work
 * appear as one `pending` placeholder so the remaining path stays visible.
 */
import type { CallRecord, ExecutionState } from '../shared/types.ts'
import { IMAGE_TOOLS, specLabel, toolMeta, type MaterialInfo, type StageId } from '../shared/catalog.ts'
import { TASK_STATE_TEXT, type Artifact, type Derived, type StageStatus } from './model.ts'

export type NodeKind = 'agent' | 'skill' | 'tool' | 'material' | 'approval' | 'artifact'
export type NodeStatus = 'idle' | 'pending' | 'running' | 'waiting' | 'done' | 'failed' | 'retrying' | 'cancelled'

export interface GraphNodeData {
  [key: string]: unknown
  kind: NodeKind
  label: string
  sub: string
  status: NodeStatus
  icon: string
  hue: [string, string]
  callIds: string[]
  artifactId: string | null
  badge: string | null
}

export interface GraphNode { id: string; position: { x: number; y: number }; data: GraphNodeData; type: NodeKind }
export interface GraphEdge { id: string; source: string; target: string; data: { state: 'flow' | 'done' | 'pending' | 'failed' | 'retry'; label?: string }; type: 'exec' }

export const COLUMN_WIDTH = 188
export const ROW_HEIGHT = 72
const MAX_ARTIFACT_NODES = 12

const fromStage = (s: StageStatus): NodeStatus => s === 'denied' ? 'cancelled' : s === 'waiting_human' ? 'waiting' : s === 'blocked' || s === 'skipped' ? 'pending' : s

export const fromCall = (c: CallRecord): NodeStatus => c.status === 'awaiting_approval' ? 'waiting' : c.status === 'succeeded' ? 'done'
  : c.status === 'interrupted' || c.status === 'denied' ? 'cancelled' : c.status === 'running' ? (c.retryOf ? 'retrying' : 'running') : 'failed'

const fromArtifact = (a: Artifact): NodeStatus => a.state === 'succeeded' ? 'done' : a.state === 'failed' || a.state === 'submission_unknown' ? 'failed'
  : a.state === 'cancelled' || a.state === 'unavailable' ? 'cancelled' : 'running'

export function buildGraph(exec: ExecutionState | null | undefined, derived: Derived, catalog: Record<string, MaterialInfo>): { nodes: GraphNode[]; edges: GraphEdge[] } {
  const columns: GraphNode[][] = []
  const explicit: GraphEdge[] = []
  const node = (id: string, kind: NodeKind, data: Pick<GraphNodeData, 'label' | 'sub' | 'status'> & Partial<Omit<GraphNodeData, 'label' | 'sub' | 'status'>>): GraphNode =>
    ({ id, type: kind, position: { x: 0, y: 0 }, data: { kind, callIds: [], artifactId: null, badge: null, icon: 'sparkle', hue: ['#ffb547', '#ff8a1f'], ...data } })
  const stage = (id: StageId) => derived.stages.find(s => s.id === id)!
  const calls = exec?.calls ?? []
  const decisions = exec?.decisions

  const awaiting = calls.some(c => c.status === 'awaiting_approval') || derived.stages.some(s => s.status === 'waiting_human')
  columns.push([node('agent', 'agent', {
    label: '研学设计 Agent', sub: derived.running ? (awaiting ? '等待审批' : '执行中') : derived.interrupted ? '已中断' : awaiting ? '等待你确认' : '空闲',
    status: derived.running ? (awaiting ? 'waiting' : 'running') : derived.interrupted ? 'cancelled' : awaiting ? 'waiting' : 'idle', icon: 'bot',
  })])

  /** One node per distinct tool of a stage, in first-call order. */
  const toolNodes = (id: StageId, placeholder: string): GraphNode[] => {
    const own = stage(id).calls
    const names = [...new Set(own.map(c => c.name))]
    if (!names.length) return [node(`stage:${id}`, 'tool', { label: placeholder, sub: STAGE_TEXT[stage(id).status], status: fromStage(stage(id).status), icon: STAGE_ICON[id] })]
    return names.map(name => {
      const mine = own.filter(c => c.name === name)
      const meta = toolMeta(name)
      return node(`tool:${name}`, name === 'skill' ? 'skill' : 'tool', {
        label: meta.label, sub: `${name} · ${mine.length} 次`, status: fromCall(mine.at(-1)!), callIds: mine.map(c => c.callId), icon: meta.icon, hue: meta.hue,
        badge: mine.some(c => c.retryOf) ? '重试' : null,
      })
    })
  }

  columns.push(toolNodes('parse', '方案解析'))
  if (calls.some(c => c.name === 'study_confirm_plan')) {
    const plan = stage('plan')
    columns.push([node('human:plan', 'approval', { label: '人工确认物料清单', sub: decisions?.planConfirmedAt ? '已确认' : plan.note || '等待确认', status: decisions?.planConfirmedAt ? 'done' : fromStage(plan.status), icon: 'user' })])
  }
  const planCalls = stage('plan').calls
  if (planCalls.length || !calls.some(c => c.name === 'study_confirm_plan')) columns.push(toolNodes('plan', '模板与提示词'))

  // Generation: one node per generating call (batches and retries stay distinct); artifacts fan out from
  // their call. Key-visual candidates form their own segment, followed by the person's choice.
  const genCalls = stage('generate').calls
  const producing = genCalls.filter(c => IMAGE_TOOLS.has(c.name) || c.name === 'study_generate_designs')
  const helpers = genCalls.filter(c => !producing.includes(c))
  const kvCalls = producing.filter(c => c.roles.includes('key_visual'))
  const rest = producing.filter(c => !kvCalls.includes(c))
  const genNode = (c: CallRecord) => {
    const meta = toolMeta(c.name)
    return node(`call:${c.callId}`, 'tool', {
      label: c.name === 'study_generate_designs' ? (c.roles.includes('key_visual') ? '主视觉候选生成' : '套图生产') : meta.label,
      sub: `${c.taskIds.length || c.artifacts.length || c.prompts.length || 1} 张 · ${c.provider ?? '生图服务'}`,
      status: fromCall(c), callIds: [c.callId], icon: meta.icon, hue: meta.hue,
      badge: c.status === 'denied' ? '已拒绝' : c.approval ? (c.approval.outcome ? (c.approval.outcome.startsWith('allowed') ? '已审批' : '已拒绝') : '待审批') : c.retryOf ? '重试' : null,
    })
  }
  const artifactColumn = (segment: CallRecord[]) => {
    const ids = new Set(segment.map(c => c.callId))
    const all = derived.artifacts.filter(a => ids.has(a.callId))
    const shown = all.slice(-MAX_ARTIFACT_NODES)
    const hidden = all.length - shown.length
    if (shown.length) columns.push(shown.map(a => {
      const info = a.materialId ? catalog[a.materialId] : undefined
      explicit.push(edge(`call:${a.callId}`, `art:${a.id}`))
      return node(`art:${a.id}`, 'material', {
        label: info?.name ?? (a.materialId || '设计稿'), sub: `${specLabel(info) || (a.width ? `${a.width}×${a.height}` : '')} · ${TASK_STATE_TEXT[a.state] ?? a.state}`,
        status: fromArtifact(a), artifactId: a.id, callIds: [a.callId],
        badge: decisions?.keyVisual?.taskId === a.id ? '已选定' : hidden && a === shown[0] ? `+${hidden}` : null, icon: 'image', hue: ['#5bd0a0', '#1fa877'],
      })
    }))
  }
  if (kvCalls.length) {
    columns.push(kvCalls.map(genNode))
    artifactColumn(kvCalls)
    const picked = decisions?.keyVisual
    columns.push([node('human:kv', 'approval', { label: '人工选择主视觉', sub: picked ? '已选定' : '请在对话卡片里选择', status: picked ? 'done' : 'waiting', icon: 'user' })])
  }
  // Failed attempts without output collapse into one node; the attempt that follows keeps a retry edge from it.
  const failedAttempts = rest.filter(c => c.status === 'failed' && !c.artifacts.length && !c.taskIds.length)
  const live = rest.filter(c => !failedAttempts.includes(c))
  const genColumn: GraphNode[] = []
  if (failedAttempts.length) {
    // 失败尝试之后如有任何一次重试成功，成品已在成品列里——失败节点如实降级为
    // 「曾失败，已重试成功」的历史信息，不再以 failed 红态与成品列同屏矛盾。
    // 沿 retryOf 链传递查找：链上任何一次成功就算这批失败已补救。
    const recovered = failedAttempts.some(c => {
      let cur: string | undefined = c.callId
      for (let depth = 0; depth < 20 && cur; depth += 1) {
        const next = rest.find(x => x.retryOf === cur)
        if (!next) return false
        if (next.status === 'succeeded') return true
        cur = next.callId
      }
      return false
    })
    const tried = [...new Set(failedAttempts.map(c => c.provider ?? '默认通道'))]
    columns.push([node('failed:generate', 'tool', {
      label: recovered ? `${toolMeta(failedAttempts[0]!.name).label} · 曾失败 ×${failedAttempts.length}` : `${toolMeta(failedAttempts[0]!.name).label} · 失败 ×${failedAttempts.length}`,
      sub: recovered ? `尝试过：${tried.join('、')}；后续重试已成功` : `尝试过：${tried.join('、')}`,
      status: recovered ? 'done' : 'failed',
      callIds: failedAttempts.map(c => c.callId), icon: 'image', hue: ['#ff8a8a', '#e5484d'],
    })])
  }
  genColumn.push(...live.map(genNode))
  for (const name of [...new Set(helpers.map(c => c.name))]) {
    const mine = helpers.filter(c => c.name === name)
    const meta = toolMeta(name)
    genColumn.push(node(`tool:${name}`, 'tool', { label: meta.label, sub: `${name} · ${mine.length} 次`, status: fromCall(mine.at(-1)!), callIds: mine.map(c => c.callId), icon: meta.icon, hue: meta.hue }))
  }
  if (genColumn.length || (!kvCalls.length && !failedAttempts.length)) columns.push(genColumn.length ? genColumn : [node('stage:generate', 'tool', { label: '生成设计', sub: STAGE_TEXT[stage('generate').status], status: fromStage(stage('generate').status), icon: 'image', hue: ['#36c68f', '#159a6a'] })])
  artifactColumn(rest)

  const qa = stage('qa')
  const qaTools = qa.calls
  columns.push([node('qa', 'tool', { label: '质量检查', sub: qa.note || STAGE_TEXT[qa.status], status: fromStage(qa.status), icon: 'scan', hue: ['#ffcf5a', '#f5a524'], callIds: qaTools.map(c => c.callId) })])
  const review = stage('review')
  columns.push([node('review', 'approval', { label: '人工审核', sub: review.note || STAGE_TEXT[review.status], status: fromStage(review.status), callIds: review.calls.map(c => c.callId), icon: 'shield' })])
  const deliver = stage('deliver')
  columns.push([node('deliver', 'artifact', { label: '成果交付', sub: deliver.note || STAGE_TEXT[deliver.status], status: fromStage(deliver.status), icon: 'package', hue: ['#9aa8ff', '#5b6cf0'] })])

  // Retry edges only between distinct columns' nodes; repeats of one tool show a 重试 badge instead.
  const columnOf = new Map(columns.flatMap((col, x) => col.map(n => [n.id, x] as const)))
  for (const c of calls) if (c.retryOf && calls.some(x => x.callId === c.retryOf)) {
    const from = producing.some(x => x.callId === c.retryOf) ? `call:${c.retryOf}` : `tool:${calls.find(x => x.callId === c.retryOf)!.name}`
    const to = producing.some(x => x.callId === c.callId) ? `call:${c.callId}` : `tool:${c.name}`
    if (from !== to && columnOf.has(from) && columnOf.has(to) && columnOf.get(from) !== columnOf.get(to)) explicit.push({ id: `retry:${c.callId}`, source: from, target: to, type: 'exec', data: { state: 'retry', label: '重试' } })
  }

  const nodes: GraphNode[] = []
  columns.forEach((col, x) => col.forEach((n, i) => {
    n.position = { x: x * COLUMN_WIDTH, y: (i - (col.length - 1) / 2) * ROW_HEIGHT }
    nodes.push(n)
  }))
  const byId = new Map(nodes.map(n => [n.id, n]))
  const linked = new Set(explicit.filter(e => e.data.state !== 'retry').map(e => e.target))
  const edges: GraphEdge[] = explicit.filter(e => byId.has(e.source) && byId.has(e.target))
  for (let i = 0; i + 1 < columns.length; i++) {
    for (const target of columns[i + 1]!) {
      if (linked.has(target.id)) continue
      for (const source of columns[i]!) edges.push(edge(source.id, target.id))
    }
  }
  for (const e of edges) {
    if (e.source === 'failed:generate' && byId.get(e.target)?.id.startsWith('call:')) e.data = { state: 'retry', label: '重试' }
    else if (e.data.state !== 'retry') e.data.state = edgeState(byId.get(e.source)!.data.status, byId.get(e.target)!.data.status)
  }
  return { nodes, edges }
}

const STAGE_TEXT: Record<StageStatus, string> = { pending: '未开始', blocked: '等待依赖', running: '正在执行', done: '已完成', waiting_human: '等待人工确认', failed: '执行失败', retrying: '正在重试', cancelled: '已中断', denied: '用户已拒绝', skipped: '本次未执行' }
const STAGE_ICON: Record<StageId, string> = { parse: 'clipboard', plan: 'wand', generate: 'image', qa: 'scan', review: 'shield', deliver: 'package' }

function edge(source: string, target: string): GraphEdge {
  return { id: `${source}->${target}`, source, target, type: 'exec', data: { state: 'pending' } }
}

function edgeState(source: NodeStatus, target: NodeStatus): GraphEdge['data']['state'] {
  if (target === 'failed' || source === 'failed') return 'failed'
  if (target === 'running' || target === 'retrying' || target === 'waiting') return source === 'pending' ? 'pending' : 'flow'
  if (target === 'done' && source !== 'pending') return 'done'
  return 'pending'
}
