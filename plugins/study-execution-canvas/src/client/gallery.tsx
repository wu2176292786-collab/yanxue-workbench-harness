/** Material showcase: one shaped preview per material, with versions and per-item actions. */
import { Download, FileText, GitCompare, Image as ImageIcon, PenLine, RotateCcw, Ruler } from 'lucide-react'
import { memo, useState } from 'react'
import { ratioOf, shapeKind, specLabel, type MaterialInfo } from '../shared/catalog.ts'
import type { ExecutionState } from '../shared/types.ts'
import { GatewayErrorText } from './GatewayError.tsx'
import { StatusGlyph } from './icons.tsx'
import { fileUrl, formatClock, TASK_STATE_TEXT, type Artifact } from './model.ts'

export interface GalleryProps {
  exec: ExecutionState | null | undefined
  artifacts: Artifact[]
  urls: Record<string, string>
  catalog: Record<string, MaterialInfo>
  plannedMaterials: string[]
  strip?: boolean
  canAct: boolean
  onFocusArtifact: (id: string) => void
  onOpenCalls: (toolName: string) => void
  onFollowup: (action: 'regenerate' | 'revise', materialId: string, instruction?: string) => Promise<void>
}

interface Piece { key: string; materialId: string | null; versions: Artifact[]; shown: Artifact | null }

export function piecesOf(exec: ExecutionState | null | undefined, artifacts: Artifact[], planned: string[]): Piece[] {
  const byMaterial = new Map<string, Artifact[]>()
  const loose: Artifact[] = []
  for (const a of artifacts) {
    if (a.materialId) byMaterial.set(a.materialId, [...byMaterial.get(a.materialId) ?? [], a])
    else loose.push(a)
  }
  const kv = exec?.decisions.keyVisual?.taskId
  const pick = (versions: Artifact[]) => versions.find(v => v.id === kv) ?? versions.filter(v => v.state === 'succeeded').at(-1) ?? versions.at(-1) ?? null
  const order = [...new Set([...planned, ...byMaterial.keys()])]
  return [
    ...order.map(materialId => { const versions = byMaterial.get(materialId) ?? []; return { key: materialId, materialId, versions, shown: pick(versions) } }),
    ...loose.map(a => ({ key: a.id, materialId: null, versions: [a], shown: a })),
  ]
}

export const MaterialGallery = memo((p: GalleryProps) => {
  const pieces = piecesOf(p.exec, p.artifacts, p.plannedMaterials)
  if (!pieces.length) return <div className="xc-empty"><span>确认物料清单并生成后，设计成果会陈列在这里。</span></div>
  return <div className={`xc-gallery${p.strip ? ' strip' : ''}`}>
    {pieces.map(piece => <PieceCard key={piece.key} piece={piece} {...p} />)}
  </div>
})

function PieceCard({ piece, catalog, exec, urls, strip, canAct, onFocusArtifact, onOpenCalls, onFollowup }: { piece: Piece } & GalleryProps) {
  const [shownId, setShownId] = useState<string | null>(null)
  const [panel, setPanel] = useState<'spec' | 'compare' | 'revise' | null>(null)
  const [instruction, setInstruction] = useState('')
  const [busy, setBusy] = useState(false)
  const [message, setMessage] = useState('')
  const info = piece.materialId ? catalog[piece.materialId] : undefined
  const kind = shapeKind(piece.materialId ?? '')
  const shown = piece.versions.find(v => v.id === shownId) ?? piece.shown
  const img = shown?.state === 'succeeded' ? urls[shown.id] : undefined
  const ratio = shown?.width && shown.height ? shown.width / shown.height : ratioOf(info) ?? 0.75
  const title = info?.name ?? (piece.materialId || '设计稿')
  const pdf = shown?.task?.state === 'succeeded' ? shown.task.printPdfUrl : null
  const toolName = shown ? exec?.calls.find(c => c.callId === shown.callId)?.name ?? 'generate_image' : 'generate_image'
  const reviewed = exec?.decisions.review?.decision === 'approve'
  const status = !shown ? 'pending' : shown.state === 'succeeded' ? 'done' : shown.state === 'failed' ? 'failed' : 'running'
  const run = async (action: 'regenerate' | 'revise') => {
    setBusy(true); setMessage('')
    try { await onFollowup(action, piece.materialId ?? title, instruction); setMessage('已作为你的消息发给 Agent。'); setPanel(null); setInstruction('') }
    catch (e) { setMessage((e as Error).message) } finally { setBusy(false) }
  }
  return <article className="xc-piece" data-wide={!strip && (kind === 'ultrawide' || kind === 'wide')}>
    <button type="button" className="xc-stage" onClick={() => shown && onFocusArtifact(shown.id)} disabled={!shown} aria-label={`查看${title}的生成详情`}>
      {img ? <div className="xc-frame" data-k={kind} style={{ '--r': String(ratio), backgroundImage: `url("${img}")` } as React.CSSProperties} />
        : <div className="xc-frame empty" data-k={kind} style={{ '--r': String(ratio) } as React.CSSProperties}>{shown ? TASK_STATE_TEXT[shown.state] ?? shown.state : '待生成'}</div>}
    </button>
    <div className="xc-piece-meta">
      <span className="xc-dot" data-s={status}><StatusGlyph status={status} /></span>
      <b className="xc-ellipsis">{title}</b>
      <small className="xc-ellipsis">{specLabel(info) || (shown?.width ? `${shown.width}×${shown.height}` : '')}</small>
      {piece.versions.length > 1 && <small>· {piece.versions.length} 版</small>}
      {reviewed && status === 'done' && <span className="xc-pill" data-s="done" title="整套成果已在对话卡片中审核通过">已审核</span>}
    </div>
    {shown?.state === 'failed' && shown.task?.error && <div style={{ padding: '0 2px' }}><GatewayErrorText error={shown.task.error} /></div>}
    {!strip && <>
      <div className="xc-piece-actions">
        {img && <a className="xc-btn" href={shown!.task?.imageUrl ? fileUrl(shown!.task.imageUrl) : img} target="_blank" rel="noopener" title="查看原图（效果图）"><ImageIcon />原图</a>}
        {pdf && <a className="xc-btn" href={fileUrl(pdf)} target="_blank" rel="noopener" download title="下载交付用印刷 PDF"><Download />交付 PDF</a>}
        {img && !pdf && <a className="xc-btn" href={img} download={`${title}.png`} title="下载生成的图片（不含印刷排版）"><Download />下载图片</a>}
        {shown && <button type="button" className="xc-btn" onClick={() => onFocusArtifact(shown.id)} title="设计策略与生图提示词"><FileText />提示词</button>}
        <button type="button" className="xc-btn" onClick={() => onOpenCalls(toolName)} title="查看生图工具的调用记录">调用记录</button>
        <button type="button" className="xc-btn" aria-pressed={panel === 'spec'} onClick={() => setPanel(panel === 'spec' ? null : 'spec')}><Ruler />规格</button>
        {piece.versions.length > 1 && <button type="button" className="xc-btn" aria-pressed={panel === 'compare'} onClick={() => setPanel(panel === 'compare' ? null : 'compare')}><GitCompare />版本对比</button>}
        <button type="button" className="xc-btn" disabled={!canAct || busy} title={canAct ? '让 Agent 修改文字或调整设计' : '对话未连接'} onClick={() => setPanel(panel === 'revise' ? null : 'revise')}><PenLine />修改</button>
        <button type="button" className="xc-btn" disabled={!canAct || busy || !shown} title={canAct ? '让 Agent 单独重新生成这一项' : '对话未连接'} onClick={() => void run('regenerate')}><RotateCcw />重新生成</button>
      </div>
      {piece.versions.length > 1 && <div className="xc-versions" aria-label="版本">
        {piece.versions.map((v, i) => <button key={v.id} type="button" aria-pressed={v.id === shown?.id} title={`第 ${i + 1} 版 · ${formatClock(v.createdAt)}${v.id === exec?.decisions.keyVisual?.taskId ? ' · 已选定' : ''}`}
          style={{ backgroundImage: urls[v.id] ? `url("${urls[v.id]}")` : undefined }} onClick={() => setShownId(v.id)} />)}
      </div>}
      {panel === 'spec' && <dl className="xc-kv">
        <dt>成品尺寸</dt><dd>{specLabel(info) || '—'}</dd>
        <dt>画布</dt><dd>{shown?.width ? `${shown.width} × ${shown.height} px` : '—'}</dd>
        <dt>生图模型</dt><dd>{shown?.provider ?? '—'}{shown?.model ? ` / ${shown.model}` : ''}</dd>
        <dt>交付文件</dt><dd>{pdf ? '印刷 PDF（含排版文字）' : '没有印刷文件：只有生成的图片，文字需后期排版'}</dd>
        <dt>预览图</dt><dd>效果预览，不是交付文件</dd>
      </dl>}
      {panel === 'compare' && <div className="xc-compare">
        {piece.versions.slice(-2).map((v, i) => <figure key={v.id}><img src={urls[v.id]} alt={`版本 ${i + 1}`} /><figcaption>{formatClock(v.createdAt)} · {TASK_STATE_TEXT[v.state]}{v.id === exec?.decisions.keyVisual?.taskId ? ' · 已选定' : ''}</figcaption></figure>)}
      </div>}
      {panel === 'revise' && <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
        <textarea className="xc-input" maxLength={300} placeholder="例如：把标题改成「冰雪少年 研学启航」，背景再亮一些" value={instruction} onChange={e => setInstruction(e.target.value)} />
        <div className="xc-row"><span className="xc-grow xc-muted" style={{ fontSize: 11 }}>会作为你的消息发给 Agent</span>
          <button type="button" className="xc-btn primary" disabled={busy || !instruction.trim()} onClick={() => void run('revise')}>发送给 Agent</button></div>
      </div>}
      {message && <span className="xc-muted" style={{ fontSize: 11.5 }}>{message}</span>}
    </>}
  </article>
}
