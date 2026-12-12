/** React Flow node renderers for the execution graph. */
import { Handle, Position, type NodeProps } from '@xyflow/react'
import { ChevronDown, ChevronRight } from 'lucide-react'
import { memo } from 'react'
import type { GraphNodeData } from './graph.ts'
import { Tile, StatusGlyph } from './icons.tsx'
export interface NodeExtras { selected: string | null; urls: Record<string, string> }

function Shell({ id, data, extra, className, children, caret }: { id: string; data: GraphNodeData; extra?: NodeExtras; className?: string; children?: React.ReactNode; caret?: boolean }) {
  const glyph = data.status === 'idle' || data.status === 'pending' ? null : <StatusGlyph status={data.status} />
  return <div className={`xc-node ${className ?? data.kind}`} data-s={data.status} data-selected={extra?.selected === id} title={`${data.label} · ${data.sub}`}>
    <Handle id="l" type="target" position={Position.Left} isConnectable={false} />
    <Handle id="t" type="target" position={Position.Top} isConnectable={false} />
    {children}
    <div className="xc-grow"><b>{data.label}</b><small>{data.sub}</small></div>
    {data.badge && <span className="xc-badge">{data.badge}</span>}
    {caret && <span className="xc-caret" aria-hidden>{data.expanded ? <ChevronDown strokeWidth={2.4} /> : <ChevronRight strokeWidth={2.4} />}</span>}
    {glyph && <span className="xc-state" aria-hidden>{glyph}</span>}
    <Handle id="r" type="source" position={Position.Right} isConnectable={false} />
    <Handle id="b" type="source" position={Position.Bottom} isConnectable={false} />
  </div>
}

type Props = NodeProps & { data: GraphNodeData & { extra?: NodeExtras } }

export const StageNode = memo(({ id, data }: Props) => <Shell id={id} data={data} extra={data.extra} className="stage-node" caret><Tile icon={data.icon} hue={data.hue} large /></Shell>)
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

/** 分组框：包住一个展开阶段的全部子节点，只显示标题，内部不画线。 */
export const GroupNode = memo(({ data }: Props) => <div className="xc-group" aria-hidden>
  <span className="xc-group-title">{data.label}</span>
  <Handle id="t" type="target" position={Position.Top} isConnectable={false} />
</div>)

export const NODE_TYPES = { stage: StageNode, agent: AgentNode, skill: SkillNode, tool: ToolNode, approval: ApprovalNode, artifact: ArtifactNode, material: MaterialNode, group: GroupNode }
