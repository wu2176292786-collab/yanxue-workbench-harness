/**
 * Deterministic execution-graph layout, stage view (第一阶段改版 2026-12-11).
 *
 * The default view is one mainline of the six business stages — no per-call nodes.
 * Expanding a stage shows its work merged down to what a person can read:
 * one node per distinct tool (repeat calls collapse into 次数/重试 counts),
 * one node per material (repeat versions collapse into 张数, the adopted/latest
 * version represents), plus the human decision points of that stage.
 *
 * Edges: the mainline chain only, plus one grouping edge from the expanded stage
 * to each of its children. There is no invented dependency wiring and no retry
 * edges — retries are a badge on the merged node.
 */
import type { CallRecord, ExecutionState } from '../shared/types.ts'
import { specLabel, toolMeta, type MaterialInfo, type StageId } from '../shared/catalog.ts'
import { STAGE_STATUS_TEXT, TASK_STATE_TEXT, type Artifact, type Derived, type Stage, type StageStatus } from './model.ts'

export type NodeKind = 'stage' | 'agent' | 'skill' | 'tool' | 'material' | 'approval' | 'artifact' | 'group'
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
  /** Stage nodes carry an expand caret; `expanded` reflects the current expand state. */
  caret: boolean
  expanded: boolean
}

export interface GraphNode { id: string; position: { x: number; y: number }; data: GraphNodeData; type: NodeKind; width?: number; height?: number }
export interface GraphEdge {
  id: string; source: string; target: string
  sourceHandle?: string; targetHandle?: string
  data: { state: 'flow' | 'done' | 'pending' | 'failed' | 'retry'; label?: string }; type: 'exec'
}

export const COLUMN_WIDTH = 196
export const ROW_HEIGHT = 76
/** 子节点网格：每行最多 3 个（子节点 152 宽，按 176 的列距排布）。 */
export const GROUP_MAX_COLS = 3
const CHILD_COL_X = 176
/** 行距 = 子节点高 66 + 12 的紧凑均匀间隙（第二轮行距过大，整组放不进一屏）。 */
const CHILD_ROW_Y = 78
/** 子节点在分组框里的近似高度（min-height 52 的 border-box + 顶部徽标溢出 8），用于估算分组框高度。 */
const CHILD_NODE_H = 66
const GROUP_PAD_X = 14
/** 标题区高度：标题一行 14px 文字 + 上下各 6-8px。 */
const GROUP_HEAD_H = 28
const GROUP_PAD_BOTTOM = 12
const GROUP_Y = 102
/** x offset of a stage column's horizontal center (stage node is 168 wide). */
const STAGE_CENTER = 84
/** 阶段节点宽 168、最小高 60（styles.ts .xc-node.stage-node）。 */
export const STAGE_NODE_W = 168
export const STAGE_NODE_H = 60
/** 横向主线两端各留的可读边距，用于判断横向是否还排得下。 */
export const FIT_PAD = 40
/** 竖向布局行距：阶段高 60 + 竖线间隙 26。 */
const ROW_Y = 86
/** 竖向布局里分组框与上方阶段的间隙（比横向 102 紧凑，纵向主线不能被推太远）。 */
const GROUP_Y_GAP = 26
/** 横向排不下到缩放 ≥0.9 的判据：(内容宽 + 两端边距) / 容器宽 > 0.9。 */
export const FIT_ZOOM_FLOOR = 0.9

export type Orientation = 'horizontal' | 'vertical'
export interface LayoutParams { orientation: Orientation; cols: number; laneWidth: number }

/**
 * 依据画布容器宽度选布局（窄栏自适应，2026-12-11）：
 * 横向主线排进去后缩放会跌破 0.9（文字读不清）时改竖向主线；竖向时子节点网格
 * 按容器宽度取 1–2 列（宽栏横向恒为 3 列）。width 未测量到时保持横向旧行为。
 */
export function layoutForWidth(width: number | undefined): LayoutParams {
  if (!width) return { orientation: 'horizontal', cols: GROUP_MAX_COLS, laneWidth: 0 }
  const contentW = (6 - 1) * COLUMN_WIDTH + STAGE_NODE_W
  if (width / contentW >= FIT_ZOOM_FLOOR) return { orientation: 'horizontal', cols: GROUP_MAX_COLS, laneWidth: 0 }
  const laneWidth = Math.max(STAGE_NODE_W, width)
  return { orientation: 'vertical', cols: laneWidth - FIT_PAD * 2 >= 2 * CHILD_COL_X - (CHILD_COL_X - 152) + GROUP_PAD_X * 2 ? 2 : 1, laneWidth }
}

export const STAGE_LABEL: Record<StageId, string> = {
  parse: '方案解析', plan: '规划物料', generate: '生成设计', qa: '质量检查', review: '人工审核', deliver: '成果交付',
}
const STAGE_ICON: Record<StageId, string> = { parse: 'clipboard', plan: 'wand', generate: 'image', qa: 'scan', review: 'shield', deliver: 'package' }
const STAGE_HUE: Record<StageId, [string, string]> = {
  parse: ['#5aa9ff', '#2f7cf6'], plan: ['#5ccfd6', '#1d9aa6'], generate: ['#36c68f', '#159a6a'],
  qa: ['#ffcf5a', '#f5a524'], review: ['#ff8a6a', '#f2553a'], deliver: ['#9aa8ff', '#5b6cf0'],
}

export const fromStage = (s: StageStatus): NodeStatus => s === 'denied' ? 'cancelled' : s === 'waiting_human' ? 'waiting' : s === 'blocked' || s === 'skipped' ? 'pending' : s

export const fromCall = (c: CallRecord): NodeStatus => c.status === 'awaiting_approval' ? 'waiting' : c.status === 'succeeded' ? 'done'
  : c.status === 'interrupted' || c.status === 'denied' ? 'cancelled' : c.status === 'running' ? (c.retryOf ? 'retrying' : 'running') : 'failed'

const fromArtifact = (a: Artifact): NodeStatus => a.state === 'succeeded' ? 'done' : a.state === 'failed' || a.state === 'submission_unknown' ? 'failed'
  : a.state === 'cancelled' || a.state === 'unavailable' ? 'cancelled' : 'running'

const CALL_STATUS_TEXT: Record<CallRecord['status'], string> = {
  running: '执行中', awaiting_approval: '等待审批', succeeded: '已完成', failed: '失败', denied: '已拒绝', interrupted: '已中断',
}

const oneLine = (text: string, limit = 38): string => {
  const line = text.replace(/\s+/g, ' ').trim()
  return line.length > limit ? `${line.slice(0, limit - 1)}…` : line
}

/** One readable result line for a stage node, per the spec's examples. */
export function stageSummary(st: Stage): string {
  const retries = st.calls.filter(c => c.retryOf).length
  if (st.status === 'failed' || st.status === 'cancelled') {
    const failed = [...st.calls].reverse().find(c => c.error)
    if (failed?.error) return `${STAGE_STATUS_TEXT[st.status]}：${oneLine(failed.error)}`
  }
  if (st.note) return retries ? `${st.note} · 重试 ${retries} 次` : st.note
  const parts: string[] = []
  if (st.calls.length) parts.push(`${st.calls.length} 次工具调用`)
  if (retries) parts.push(`重试 ${retries} 次`)
  parts.push(STAGE_STATUS_TEXT[st.status])
  return parts.join(' · ')
}

function node(id: string, kind: NodeKind, data: Pick<GraphNodeData, 'label' | 'sub' | 'status'> & Partial<Omit<GraphNodeData, 'label' | 'sub' | 'status'>>): GraphNode {
  return { id, type: kind, position: { x: 0, y: 0 }, data: { kind, callIds: [], artifactId: null, badge: null, caret: false, expanded: false, icon: 'sparkle', hue: ['#ffb547', '#ff8a1f'], ...data } }
}

/** Merged child nodes of one expanded stage: tools → materials → human decisions, in first-use order. */
export function childrenOf(st: Stage, derived: Derived, catalog: Record<string, MaterialInfo>, exec: ExecutionState | null | undefined): GraphNode[] {
  const children: GraphNode[] = []
  const decisions = exec?.decisions

  const byName = new Map<string, CallRecord[]>()
  for (const c of st.calls) {
    const list = byName.get(c.name) ?? []
    list.push(c)
    byName.set(c.name, list)
  }
  for (const [name, mine] of byName) {
    const meta = toolMeta(name)
    const last = mine.at(-1)!
    const retries = mine.filter(c => c.retryOf).length
    const parts: string[] = []
    if (mine.length > 1) parts.push(`${mine.length} 次`)
    if (last.status === 'awaiting_approval') parts.push(`等待审批：${oneLine(last.approval?.reason ?? '', 24)}`)
    else if (last.status === 'failed' && last.error) parts.push(oneLine(last.error, 30))
    else parts.push(CALL_STATUS_TEXT[last.status])
    children.push(node(`tool:${name}`, name === 'skill' ? 'skill' : 'tool', {
      label: meta.label, sub: parts.join(' · '), status: fromCall(last),
      callIds: mine.map(c => c.callId), icon: meta.icon, hue: meta.hue,
      badge: retries ? `重试 ×${retries}` : mine.some(c => c.status === 'denied') && last.status !== 'denied' ? '曾被拒绝' : null,
    }))
  }

  if (st.id === 'generate') {
    const own = new Set(st.calls.map(c => c.callId))
    const groups = new Map<string, Artifact[]>()
    for (const a of derived.artifacts) {
      if (!own.has(a.callId)) continue
      const key = a.materialId ?? `unowned:${a.callId}`
      const list = groups.get(key) ?? []
      list.push(a)
      groups.set(key, list)
    }
    for (const [key, list] of groups) {
      const picked = decisions?.keyVisual ? list.find(a => a.id === decisions.keyVisual!.taskId) : undefined
      const rep = picked ?? [...list].reverse().find(a => a.state === 'succeeded') ?? list.at(-1)!
      const info = rep.materialId ? catalog[rep.materialId] : undefined
      const spec = specLabel(info) || (rep.width ? `${rep.width}×${rep.height}` : '')
      const parts: string[] = []
      if (list.length > 1) parts.push(`${list.length} 张`)
      if (spec) parts.push(spec)
      parts.push(TASK_STATE_TEXT[rep.state] ?? rep.state)
      children.push(node(`mat:${key}`, 'material', {
        label: info?.name ?? rep.materialId ?? '未归类设计稿', sub: parts.join(' · '), status: fromArtifact(rep),
        artifactId: rep.id, callIds: [...new Set(list.map(a => a.callId))],
        badge: picked ? '已选定' : null, icon: 'image', hue: ['#5bd0a0', '#1fa877'],
      }))
    }

    const kv = st.calls.some(c => c.roles.includes('key_visual')) || decisions?.keyVisual
    if (kv) {
      const picked = decisions?.keyVisual
      children.push(node('human:kv', 'approval', {
        label: '人工选择主视觉', sub: picked ? '已选定' : st.status === 'waiting_human' ? '请在对话卡片里选择' : '未进行',
        status: picked ? 'done' : st.status === 'waiting_human' ? 'waiting' : 'pending', icon: 'user',
      }))
    }
  }

  if (st.id === 'parse' && st.calls.some(c => c.name === 'study_confirm_plan')) {
    const confirmed = decisions?.planConfirmedAt
    children.push(node('human:plan', 'approval', {
      label: '人工确认物料清单', sub: confirmed ? '已确认' : st.note || '等待确认',
      status: confirmed ? 'done' : st.status === 'waiting_human' ? 'waiting' : fromStage(st.status), icon: 'user',
    }))
  }

  if (st.id === 'review' && decisions?.review) {
    children.push(node('human:review', 'approval', {
      label: '人工审核决定', sub: decisions.review.decision === 'approve' ? '已通过' : `已退回${decisions.review.comment ? `：${oneLine(decisions.review.comment, 20)}` : ''}`,
      status: decisions.review.decision === 'approve' ? 'done' : 'failed', icon: 'user',
    }))
  }

  return children
}

export function buildGraph(exec: ExecutionState | null | undefined, derived: Derived, catalog: Record<string, MaterialInfo>, expanded: StageId | null = null, layout: LayoutParams = { orientation: 'horizontal', cols: GROUP_MAX_COLS, laneWidth: 0 }): { nodes: GraphNode[]; edges: GraphEdge[] } {
  const nodes: GraphNode[] = []
  const edges: GraphEdge[] = []
  const stages = derived.stages
  const vertical = layout.orientation === 'vertical'
  // 竖向布局：把被展开阶段的位置提前到分组计算——后面的阶段要在分组框下面顺次下移。
  const expandedSt = vertical && expanded ? stages.find(s => s.id === expanded) : undefined
  const expandedChildren = expandedSt ? childrenOf(expandedSt, derived, catalog, exec) : []
  const cols = Math.max(1, layout.cols)
  const gridOf = (count: number) => {
    const fc = Math.min(count, cols)
    const w = fc ? fc * CHILD_COL_X - (CHILD_COL_X - 152) + GROUP_PAD_X * 2 : 0
    const rs = Math.ceil(count / cols)
    const h = rs ? GROUP_HEAD_H + rs * CHILD_NODE_H + (rs - 1) * (CHILD_ROW_Y - CHILD_NODE_H) + GROUP_PAD_BOTTOM : 0
    return { w, h, fc }
  }
  const pre = gridOf(expandedChildren.length)
  // 竖向车道居中：构图宽度取阶段列宽与分组框宽的较大者，在容器内居中。
  const laneW = Math.max(layout.laneWidth, pre.w, STAGE_NODE_W)

  stages.forEach((st, i) => {
    const n = node(`stage:${st.id}`, 'stage', {
      label: STAGE_LABEL[st.id], sub: stageSummary(st), status: fromStage(st.status),
      icon: STAGE_ICON[st.id], hue: STAGE_HUE[st.id],
      caret: true, expanded: expanded === st.id, callIds: st.calls.map(c => c.callId),
    })
    if (!vertical) n.position = { x: i * COLUMN_WIDTH, y: 0 }
    else {
      let y = i * ROW_Y
      if (expandedSt) {
        const ei = stages.indexOf(expandedSt)
        if (expandedChildren.length && i > ei) y = ei * ROW_Y + STAGE_NODE_H + GROUP_Y_GAP + pre.h + ROW_Y + (i - ei - 1) * ROW_Y
      }
      n.position = { x: (laneW - STAGE_NODE_W) / 2, y }
    }
    nodes.push(n)
  })
  for (let i = 0; i + 1 < stages.length; i++) {
    const a = stages[i]!
    const b = stages[i + 1]!
    edges.push({
      id: `stage:${a.id}->stage:${b.id}`, source: `stage:${a.id}`, target: `stage:${b.id}`,
      sourceHandle: vertical ? 'b' : 'r', targetHandle: vertical ? 't' : 'l', type: 'exec',
      data: { state: edgeState(fromStage(a.status), fromStage(b.status)) },
    })
  }

  const st = expanded ? stages.find(s => s.id === expanded) : undefined
  if (st) {
    const children = childrenOf(st, derived, catalog, exec)
    if (children.length) {
      // 多行网格：每行最多 cols 个（横向宽栏 3、竖向窄栏 2 或 1），整组水平居中于
      // 被展开阶段的正下方；不足一整行的行在组内居中。分组框包住全部子节点，阶段到框只连一条线。
      const grid = gridOf(children.length)
      const groupW = grid.w
      const groupH = grid.h
      const fullRowW = grid.fc * CHILD_COL_X - (CHILD_COL_X - 152)
      const stageIdx = stages.indexOf(st)
      const stageCx = vertical ? laneW / 2 : stageIdx * COLUMN_WIDTH + STAGE_CENTER
      const groupX = stageCx - groupW / 2
      const groupY = vertical ? stageIdx * ROW_Y + STAGE_NODE_H + GROUP_Y_GAP : GROUP_Y
      const group = node(`group:${st.id}`, 'group', {
        label: `${STAGE_LABEL[st.id]} · ${children.length} 项`, sub: '', status: 'idle',
      })
      group.position = { x: groupX, y: groupY }
      group.width = groupW
      group.height = groupH
      nodes.push(group)
      const stStatus = fromStage(st.status)
      edges.push({
        id: `grp:${st.id}`, source: `stage:${st.id}`, target: group.id,
        sourceHandle: 'b', targetHandle: 't', type: 'exec',
        data: { state: edgeState(stStatus, stStatus) },
      })
      children.forEach((child, i) => {
        const row = Math.floor(i / cols)
        const rowLen = Math.min(children.length - row * cols, cols)
        const rowW = rowLen * CHILD_COL_X - (CHILD_COL_X - 152)
        const x = groupX + GROUP_PAD_X + (fullRowW - rowW) / 2 + (i % cols) * CHILD_COL_X
        child.position = { x, y: groupY + GROUP_HEAD_H + row * CHILD_ROW_Y }
        nodes.push(child)
      })
    }
  }
  return { nodes, edges }
}

function edgeState(source: NodeStatus, target: NodeStatus): GraphEdge['data']['state'] {
  if (target === 'failed' || source === 'failed') return 'failed'
  if (target === 'running' || target === 'retrying' || target === 'waiting') return source === 'pending' ? 'pending' : 'flow'
  if (target === 'done' && source !== 'pending') return 'done'
  return 'pending'
}
