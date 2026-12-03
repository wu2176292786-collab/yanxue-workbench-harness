/** React Flow node renderers for the execution graph. */
import { Handle, Position, type NodeProps } from '@xyflow/react'
import { memo } from 'react'
import type { GraphNodeData } from './graph.ts'
import { Tile, StatusGlyph } from './icons.tsx'
export interface NodeExtras { selected: string | null; urls: Record<string, string> }

function Shell({ id, data, extra, className, children }: { id: string; data: GraphNodeData; extra?: NodeExtras; className?: string; children?: React.ReactNode }) {
  const glyph = data.status === 'idle' || data.status === 'pending' ? null : <StatusGlyph status={data.status} />
  return <div className={`xc-node ${className ?? data.kind}`} data-s={data.status} data-selected={extra?.selected === id} title={`${data.label} · ${data.sub}`}>
    <Handle type="target" position={Position.Left} isConnectable={false} />
    {children}
    <div className="xc-grow"><b>{data.label}</b><small>{data.sub}</small></div>
    {data.badge && <span className="xc-badge">{data.badge}</span>}
    {glyph && <span className="xc-state" aria-hidden>{glyph}</span>}
    <Handle type="source" position={Position.Right} isConnectable={false} />
  </div>
}

type Props = NodeProps & { data: GraphNodeData & { extra?: NodeExtras } }

export const AgentNode = memo(({ id, data }: Props) => <Shell id={id} data={data} extra={data.extra} className="agent"><Tile icon="bot" hue={['#ff9a45', '#f2553a']} large /></Shell>)
export const SkillNode = memo(({ id, data }: Props) => <Shell id={id} data={data} extra={data.extra}><Tile icon={data.icon} hue={data.hue} /></Shell>)
export const ToolNode = memo(({ id, data }: Props) => <Shell id={id} data={data} extra={data.extra}><Tile icon={data.icon} hue={data.hue} /></Shell>)
export const ApprovalNode = memo(({ id, data }: Props) => <Shell id={id} data={data} extra={data.extra}><Tile icon={data.icon} hue={['#ffcf7a', '#f5a524']} /></Shell>)
export const ArtifactNode = memo(({ id, data }: Props) => <Shell id={id} data={data} extra={data.extra}><Tile icon={data.icon} hue={data.hue} /></Shell>)
export const MaterialNode = memo(({ id, data }: Props) => {
  const thumb = data.artifactId ? data.extra?.urls[data.artifactId] : undefined
  return <Shell id={id} data={data} extra={data.extra} className="material">
    {thumb ? <img className="xc-thumb" src={thumb} alt="" loading="lazy" /> : <Tile icon="image" hue={data.hue} />}
  </Shell>
})

export const NODE_TYPES = { agent: AgentNode, skill: SkillNode, tool: ToolNode, approval: ApprovalNode, artifact: ArtifactNode, material: MaterialNode }
