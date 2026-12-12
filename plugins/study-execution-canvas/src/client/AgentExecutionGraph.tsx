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
  onSelect: (node: GraphNodeData, id: string) => void
}

const reduceMotion = () => typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches

function Inner({ nodes, edges, urls, selected, focusId, expandedStageId, onSelect, expanded }: GraphProps & { expanded: boolean }) {
  const flow = useReactFlow()
  const extra: NodeExtras = useMemo(() => ({ selected, urls }), [selected, urls])
  const rfNodes = useMemo(() => nodes.map(n => ({
    ...n, data: { ...n.data, extra }, draggable: false, connectable: false,
    // 分组框显式给出宽高并压在子节点下层；点击穿透由 CSS 保证。
    style: n.width && n.height ? { width: n.width, height: n.height, zIndex: -1 } : undefined,
  })), [nodes, extra])
  const lastFocus = useRef<string | null>(null)
  const lastExpanded = useRef<string | null | undefined>(undefined)
  const ready = useRef(false)
  const center = (id: string | null, duration: number) => {
    const target = id ? nodes.find(n => n.id === id) : undefined
    if (target) void flow.setCenter(target.position.x + 84, target.position.y + 30, { zoom: expanded ? 0.95 : 0.8, duration })
    else void flow.fitView({ padding: 0.18, maxZoom: 0.9, minZoom: 0.7, duration })
  }
  // Focus following: only stage-level changes move the camera.
  useEffect(() => {
    if (!ready.current || !focusId || focusId === lastFocus.current) return
    lastFocus.current = focusId
    const target = nodes.find(n => n.id === focusId)
    if (!target) return
    const id = requestAnimationFrame(() => { void flow.setCenter(target.position.x + 84, target.position.y + 30, { zoom: expanded ? 0.95 : 0.78, duration: reduceMotion() ? 0 : 420 }) })
    return () => cancelAnimationFrame(id)
  }, [focusId, nodes, flow, expanded])
  // Expand/collapse framing: refit the whole graph so the group grid stays visible.
  // minZoom 0.7 keeps node text readable — content wider than that is panned, not shrunk further.
  useEffect(() => {
    if (!ready.current || expandedStageId === lastExpanded.current) return
    lastExpanded.current = expandedStageId
    const duration = reduceMotion() ? 0 : 420
    const id = requestAnimationFrame(() => { void flow.fitView({ padding: 0.14, maxZoom: expanded ? 0.95 : 0.85, minZoom: 0.7, duration }) })
    return () => cancelAnimationFrame(id)
  }, [expandedStageId, nodes, flow, expanded])
  return <ReactFlow
    nodes={rfNodes} edges={edges} nodeTypes={NODE_TYPES} edgeTypes={EDGE_TYPES}
    nodesDraggable={false} nodesConnectable={false} elementsSelectable={false}
    zoomOnScroll={false} preventScrolling={false} zoomOnPinch panOnDrag minZoom={0.3} maxZoom={1.6}
    proOptions={{ hideAttribution: true }}
    onInit={() => {
      ready.current = true
      lastFocus.current = focusId
      lastExpanded.current = expandedStageId
      // 初次进入就带着展开态时直接 fit（居中会裁掉两侧的分组），否则跟随镜头逻辑不变。
      requestAnimationFrame(() => {
        if (expandedStageId) void flow.fitView({ padding: 0.14, maxZoom: 0.95, minZoom: 0.7, duration: 0 })
        else center(focusId ?? null, 0)
      })
    }}
    onNodeClick={(_e, n) => onSelect(n.data as GraphNodeData, n.id)}
    aria-label="Agent 执行流程图"
  >
    <div className="xc-graph-tools xc-glass">
      <button type="button" className="xc-btn icon ghost" aria-label="放大" title="放大" onClick={() => void flow.zoomIn({ duration: 200 })}><ZoomIn /></button>
      <button type="button" className="xc-btn icon ghost" aria-label="缩小" title="缩小" onClick={() => void flow.zoomOut({ duration: 200 })}><ZoomOut /></button>
      <button type="button" className="xc-btn icon ghost" aria-label="显示全部节点" title="显示全部节点" onClick={() => void flow.fitView({ padding: 0.18, duration: 300 })}><Scan /></button>
      <button type="button" className="xc-btn icon ghost" aria-label="定位当前节点" title="定位当前节点" disabled={!focusId}
        onClick={() => { lastFocus.current = null; const t = nodes.find(n => n.id === focusId); if (t) void flow.setCenter(t.position.x + 84, t.position.y + 30, { zoom: 0.9, duration: 300 }) }}><Crosshair /></button>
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
