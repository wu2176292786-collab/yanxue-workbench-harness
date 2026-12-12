/** Interactive execution graph: deterministic layout, pan and zoom, node selection. */
import { BaseEdge, EdgeLabelRenderer, getBezierPath, ReactFlow, ReactFlowProvider, useReactFlow, type EdgeProps } from '@xyflow/react'
import { Crosshair, Maximize, Minimize2, Scan, ZoomIn, ZoomOut } from 'lucide-react'
import { memo, useEffect, useMemo, useRef, useState } from 'react'
import type { GraphEdge, GraphNode, GraphNodeData } from './graph.ts'
import { NODE_TYPES, type NodeExtras } from './nodes.tsx'

const EDGE_COLOR = { flow: '#ff7a1a', done: '#1fa877', pending: '#cfc8c0', failed: '#e5484d', retry: '#e5484d' } as const

const ExecEdge = memo(({ id, sourceX, sourceY, targetX, targetY, sourcePosition, targetPosition, data }: EdgeProps) => {
  const state = ((data as GraphEdge['data'] | undefined)?.state ?? 'pending') as keyof typeof EDGE_COLOR
  const retry = state === 'retry'
  const [path, labelX, labelY] = getBezierPath({ sourceX, sourceY, targetX, targetY, sourcePosition, targetPosition, curvature: retry ? 0.9 : 0.3 })
  return <>
    <BaseEdge id={id} path={path} className={state === 'flow' || retry ? 'xc-edge-flow' : undefined}
      style={{ stroke: EDGE_COLOR[state], strokeWidth: state === 'pending' ? 1.4 : 2, strokeDasharray: state === 'pending' ? '4 4' : undefined, opacity: state === 'pending' ? 0.8 : 1 }} />
    {retry && <EdgeLabelRenderer><span className="xc-edge-label" style={{ left: labelX, top: labelY }}>{(data as GraphEdge['data']).label}</span></EdgeLabelRenderer>}
  </>
})

const EDGE_TYPES = { exec: ExecEdge }

export interface GraphProps {
  nodes: GraphNode[]
  edges: GraphEdge[]
  urls: Record<string, string>
  selected: string | null
  /** Stage node the camera follows (focus changes and expand/collapse). Child clicks never move the camera. */
  focusId: string | null
  /** Stage currently expanded, or null when everything is collapsed. */
  expandedStageId: string | null
  /** 布局方向：容器窄时竖向主线，相机按可读缩放取景而不是整图缩小。 */
  orientation: 'horizontal' | 'vertical'
  onSelect: (node: GraphNodeData, id: string) => void
}

const reduceMotion = () => typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches

/**
 * 自写取景：fitView 的缩放被 minZoom 钳住后平移仍按未钳缩放计算，
 * 会把内容移出中心、上下贴边裁切（2026-12-11 截图实证）。这里自己算：
 * 内容整体居中、四周保留 PAD 像素边距；能塞进容器就缩到 padding 内全显，
 * 文字可读性下限 0.7 优先保留——保留后仍放不下才继续缩小，但绝不裁内容。
 */
const FIT_PAD = 40
const FIT_MIN_ZOOM = 0.7

function Inner({ nodes, edges, urls, selected, focusId, expandedStageId, orientation, onSelect, expanded }: GraphProps & { expanded: boolean }) {
  const flow = useReactFlow()
  const narrow = orientation === 'vertical'
  const extra: NodeExtras = useMemo(() => ({ selected, urls }), [selected, urls])
  const rfNodes = useMemo(() => nodes.map(n => ({
    ...n, data: { ...n.data, extra }, draggable: false, connectable: false,
    // 分组框显式给出宽高并压在子节点下层；点击穿透由 CSS 保证。
    style: n.width && n.height ? { width: n.width, height: n.height, zIndex: -1 } : undefined,
  })), [nodes, extra])
  const lastFocus = useRef<string | null>(null)
  const lastExpanded = useRef<string | null | undefined>(undefined)
  const lastNarrow = useRef<boolean | null>(null)
  const ready = useRef(false)

  /**
   * 竖向窄栏取景：内容高度必然超出 280px 的画布，不能再整图缩小（文字会读不清）。
   * 缩放到 1 对准焦点（或第一个）阶段：水平居中车道，竖直放在视口上部约 1/3 处，
   * 让展开的分组框尽量多地出现在下方，其余内容上下拖动查看。
   */
  const narrowFrame = (duration: number) => {
    const pane = document.querySelector<HTMLElement>('.xc-graph-body .react-flow')
    if (!pane) return
    const zoom = 1
    const target = nodes.find(n => n.id === focusId) ?? nodes.find(n => n.data.kind === 'stage')
    if (!target) return
    const x = pane.clientWidth / 2 - (target.position.x + 84) * zoom
    const y = pane.clientHeight / 3 - (target.position.y + 30) * zoom
    void flow.setViewport({ x, y, zoom }, { duration })
  }

  /** 整图取景：全部节点居中落在容器内，四周至少 FIT_PAD 像素可见边距。 */
  const fitGraph = (duration: number, maxZoom: number) => {
    const pane = document.querySelector<HTMLElement>('.xc-graph-body .react-flow')
    if (!pane) return
    const mine = flow.getNodes()
    if (!mine.length) return
    // 分组框在测居前用显式宽高；普通节点按 CSS 宽度兜底（初次 onInit 还没测完）。
    const dim = (n: { measured?: { width?: number; height?: number }; width?: number; height?: number; type?: string }) =>
      ({ w: n.measured?.width ?? n.width ?? (n.type === 'stage' ? 168 : 152), h: n.measured?.height ?? n.height ?? 52 })
    let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity
    for (const n of mine) {
      const { w, h } = dim(n)
      minX = Math.min(minX, n.position.x); minY = Math.min(minY, n.position.y)
      maxX = Math.max(maxX, n.position.x + w); maxY = Math.max(maxY, n.position.y + h)
    }
    const cw = maxX - minX, ch = maxY - minY
    const vw = pane.clientWidth, vh = pane.clientHeight
    if (!cw || !ch || !vw || !vh) return
    let zoom = Math.min((vw - FIT_PAD * 2) / cw, (vh - FIT_PAD * 2) / ch, maxZoom)
    // 可读性下限：0.7 放不下时允许继续缩小（仍不裁内容），否则钳在 0.7。
    if (zoom < FIT_MIN_ZOOM) {
      const zoomAtFloor = FIT_MIN_ZOOM
      const tightZoom = Math.min((vw - 24) / cw, (vh - 24) / ch, maxZoom)
      if (tightZoom < zoomAtFloor) zoom = tightZoom
      else zoom = zoomAtFloor
    }
    const x = (vw - cw * zoom) / 2 - minX * zoom
    const y = (vh - ch * zoom) / 2 - minY * zoom
    void flow.setViewport({ x, y, zoom }, { duration })
  }

  // Focus following: only stage-level changes move the camera.
  useEffect(() => {
    if (!ready.current || !focusId || focusId === lastFocus.current) return
    lastFocus.current = focusId
    const target = nodes.find(n => n.id === focusId)
    if (!target) return
    const id = requestAnimationFrame(() => {
      if (narrow) narrowFrame(reduceMotion() ? 0 : 420)
      else void flow.setCenter(target.position.x + 84, target.position.y + 30, { zoom: expanded ? 0.95 : 0.78, duration: reduceMotion() ? 0 : 420 })
    })
    return () => cancelAnimationFrame(id)
  }, [focusId, nodes, flow, expanded, narrow])
  // Expand/collapse framing: wide mode refits the whole graph so the group grid stays visible;
  // narrow mode keeps zoom at 1 and re-centers the focus stage (its group opens right below).
  useEffect(() => {
    if (!ready.current || expandedStageId === lastExpanded.current) return
    lastExpanded.current = expandedStageId
    const duration = reduceMotion() ? 0 : 420
    const id = requestAnimationFrame(() => {
      if (narrow) narrowFrame(duration)
      else fitGraph(duration, expandedStageId ? 0.95 : 0.85)
    })
    return () => cancelAnimationFrame(id)
  }, [expandedStageId, nodes, flow, expanded, narrow])
  // 布局方向切换（拖动分栏、窗口缩放、全屏进出）：节点坐标换了一套体系，必须重新取景。
  useEffect(() => {
    if (!ready.current) return
    if (lastNarrow.current === narrow) return
    const was = lastNarrow.current
    lastNarrow.current = narrow
    if (was === null) return // 初次记录方向，初始取景由 onInit 负责
    const duration = reduceMotion() ? 0 : 420
    const id = requestAnimationFrame(() => {
      if (narrow) narrowFrame(duration)
      else fitGraph(duration, expandedStageId ? 0.95 : 0.85)
    })
    return () => cancelAnimationFrame(id)
  }, [narrow, nodes, flow, expandedStageId])
  return <ReactFlow
    nodes={rfNodes} edges={edges} nodeTypes={NODE_TYPES} edgeTypes={EDGE_TYPES}
    nodesDraggable={false} nodesConnectable={false} elementsSelectable={false}
    zoomOnScroll={false} preventScrolling={false} zoomOnPinch panOnDrag minZoom={0.3} maxZoom={1.6}
    proOptions={{ hideAttribution: true }}
    onInit={() => {
      ready.current = true
      lastFocus.current = focusId
      lastExpanded.current = expandedStageId
      // 初次进入：宽栏统一整图取景（主线六节点的跨度超过容器宽，居中跟随会把两端裁出去）；
      // 窄栏竖向整图必然超出一屏，缩放到 1 对准当前焦点（或第一个）阶段，其余上下拖动查看。
      requestAnimationFrame(() => { if (narrow) narrowFrame(0); else fitGraph(0, expandedStageId ? 0.95 : 0.85) })
    }}
    onNodeClick={(_e, n) => onSelect(n.data as GraphNodeData, n.id)}
    aria-label="Agent 执行流程图"
  >
    <div className="xc-graph-tools xc-glass">
      <button type="button" className="xc-btn icon ghost" aria-label="放大" title="放大" onClick={() => void flow.zoomIn({ duration: 200 })}><ZoomIn /></button>
      <button type="button" className="xc-btn icon ghost" aria-label="缩小" title="缩小" onClick={() => void flow.zoomOut({ duration: 200 })}><ZoomOut /></button>
      <button type="button" className="xc-btn icon ghost" aria-label="显示全部节点" title="显示全部节点" onClick={() => fitGraph(300, 1.1)}><Scan /></button>
      <button type="button" className="xc-btn icon ghost" aria-label="定位当前节点" title="定位当前节点" disabled={!focusId}
        onClick={() => { lastFocus.current = null; const t = nodes.find(n => n.id === focusId); if (t) { if (narrow) narrowFrame(300); else void flow.setCenter(t.position.x + 84, t.position.y + 30, { zoom: 0.9, duration: 300 }) } }}><Crosshair /></button>
    </div>
  </ReactFlow>
}

export function AgentExecutionGraph(props: GraphProps & { live: boolean; summary: string }) {
  const [expanded, setExpanded] = useState(false)
  return <section className="xc-card xc-graph" data-expanded={expanded} aria-label="Agent 执行画布">
    <div className="xc-graph-head">
      <h3 className="xc-h">Agent 执行流程 <span className="xc-live" data-on={props.live}><i />{props.live ? '实时' : '空闲'}</span></h3>
      <span className="xc-grow xc-muted xc-ellipsis" style={{ fontSize: 12 }}>{props.summary}</span>
      <button type="button" className="xc-btn icon ghost" aria-label={expanded ? '收起画布' : '展开画布'} title={expanded ? '收起画布' : '展开画布'} onClick={() => setExpanded(v => !v)}>{expanded ? <Minimize2 /> : <Maximize />}</button>
    </div>
    <div className="xc-graph-body"><ReactFlowProvider><Inner {...props} expanded={expanded} /></ReactFlowProvider></div>
  </section>
}
