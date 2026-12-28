import {progressOf} from './progress.ts'
import {LiveProgress,progressCss} from './LiveProgress.tsx'
/** Right-hand generation workspace: the Agent Execution Canvas for the current Session. */
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react'
import { StreamWarning } from './conversation.tsx'
import { answerCurrent, liveApproval, type PendingSource } from './approval.ts'
import { ratioOf, toolMeta, type StageId } from '../shared/catalog.ts'
import type { ExecutionState } from '../shared/types.ts'
import { backstopExecutionState } from '../shared/fold.ts'
import { AgentExecutionGraph } from './AgentExecutionGraph.tsx'
import { GatewayNoticeBanner, gatewayErrorLine } from './GatewayError.tsx'
import { latestGatewayIssue } from './gateway-state.ts'
import { postJson, useArtifactImages, useMaterialCatalog, useProject, useQuality, useRegisteredTools, useTasks, useTemplateMaterials, type ReadAttachment } from './data.ts'
import { piecesOf } from './gallery-model.ts'
import { MaterialGallery } from './gallery.tsx'
import { buildGraph, layoutForWidth, type GraphNodeData } from './graph.ts'
import { CurrentTaskInspector, PromptComparison, QualityInspection, type Focus } from './inspector.tsx'
import { artifactsOf, derive, fileUrl, formatClock, timeline, toolCards, type Artifact } from './model.ts'
import { AgentActivityTimeline, ToolDetailDrawer, ToolInvocationPanel, WorkflowStepper, WorkspaceToolbar } from './panels.tsx'

export const PROJECTION_KEY = 'studyExecution'

export interface WorkspaceProps {
  connectionState: { subscribe: PendingSource['subscribe']; getSnapshot: () => string | undefined }
  pendingInteractions: PendingSource
  sessionId: string | undefined
  useProjection: (key: string) => unknown
  cancelTurn: (sessionId: string) => Promise<void>
  readAttachment: ReadAttachment
}

type Tab = 'exec' | 'gallery' | 'tools' | 'log' | 'prompts'

export function ExecutionWorkspace({ sessionId, useProjection, cancelTurn, readAttachment, pendingInteractions, connectionState }: WorkspaceProps) {
  const ink=typeof window!=='undefined' && !!window.location && new URLSearchParams(window.location.search).get('ink')!=='0'
  const [selectedExpert,setExpert]=useState('')
  const [inspect,showTrace]=useState(false)
  const requests = useSyncExternalStore(pendingInteractions.subscribe, pendingInteractions.getSnapshot)
  const approval = liveApproval(requests, sessionId)
  const execRaw = useProjection(PROJECTION_KEY) as ExecutionState | null | undefined
  const exec = execRaw && execRaw.sessionId!==sessionId ? undefined :
    execRaw ? backstopExecutionState(execRaw, Date.now()) : execRaw
  const rootRef = useRef<HTMLDivElement>(null)
  const [tab, setTab] = useState<Tab>('exec')
  useEffect(()=>{
    const show=(e:Event)=>{
      const data=(e as CustomEvent).detail
      if(data?.sessionId===sessionId&&data?.view==='progress')setTab('exec')
    }
    setExpert('')
    showTrace(false)
    setTab('exec')
    setUserFocus(null)
    setDrawer(null)
    const role=(event:Event)=>{
      const {id,name}=(event as CustomEvent).detail??{}
      if(id===sessionId&&typeof name==='string')setExpert(name)
    }
    window.addEventListener('study:task-role',role)
    window.dispatchEvent(new Event('study:read-task-role'))
    window.addEventListener('study:task-pane',show)
    return ()=>{
      window.removeEventListener('study:task-pane',show)
      window.removeEventListener('study:task-role',role)
    }
  },[sessionId])
  const [compact, setCompact] = useState(false)
  const [fullscreen, setFullscreen] = useState(false)
  const [userFocus, setUserFocus] = useState<Focus>(null)
  const [drawer, setDrawer] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [notice, setNotice] = useState('')
  const [refresh, setRefresh] = useState(0)

  const taskIds = useMemo(() => [...new Set((exec?.calls ?? []).filter(c => c.name === 'study_generate_designs').flatMap(c => c.taskIds))], [exec?.calls])
  const { tasks, error: taskError } = useTasks(taskIds)
  const catalog = useMaterialCatalog()
  const templates = useTemplateMaterials()
  const projectEarly = useProject(exec?.projectId ?? null, `${refresh}:${exec?.decisions.planConfirmedAt ?? ''}:${exec?.calls.length ?? 0}`)
  const candidates = useMemo(() => [...new Set((projectEarly?.materials ?? []).map(m => m.materialId))].map(id => ({ id, name: catalog[id]?.name ?? id, ratio: ratioOf(catalog[id]) })), [projectEarly, catalog])
  const artifacts = useMemo(() => artifactsOf(exec, tasks, templates, candidates), [exec, tasks, templates, candidates])
  const urls = useArtifactImages(artifacts, sessionId, readAttachment)
  const expectedRatio = useCallback((a: Artifact): number | null => {
    if (a.task?.size) return a.task.size.width / a.task.size.height
    const refs = exec?.calls.find(c => c.callId === a.callId)?.refs ?? {}
    const ar = /^(\d+(?:\.\d+)?):(\d+(?:\.\d+)?)$/.exec(refs.aspect_ratio ?? '')
    if (ar) return Number(ar[1]) / Number(ar[2])
    const size = /^(\d+)x(\d+)$/.exec(refs.size ?? '')
    if (size) return Number(size[1]) / Number(size[2])
    return a.materialId ? ratioOf(catalog[a.materialId]) : null
  }, [exec?.calls, catalog])
  const quality = useQuality(artifacts, urls, expectedRatio)
  const project = projectEarly?.facts?.projectId && projectEarly.facts.projectId!==exec?.projectId ? null : projectEarly
  const registered = useRegisteredTools(sessionId)
  const derived = useMemo(() => derive(exec, artifacts, quality, project ? project.materials.length : null), [exec, artifacts, quality, project])
  // 阶段展开态：默认跟随正在运行/重试中的阶段（其它收起）；用户点过一次后尊重用户的选择。
  const autoExpanded = useMemo(() => derived.stages.find(s => s.status === 'running' || s.status === 'retrying')?.id ?? null, [derived.stages])
  const [expandOverride, setExpandOverride] = useState<{ v: StageId | null } | null>(null)
  const expandedStage = expandOverride ? expandOverride.v : autoExpanded
  // 画布容器宽度（窄栏自适应，2026-12-11）：横向排不下六个阶段到缩放 ≥0.9 时，
  // 布局改竖向主线 + 窄列网格。监听容器宽度变化（拖分栏、窗口缩放、全屏）重排。
  const [laneWidth, setLaneWidth] = useState<number | undefined>(undefined)
  useLayoutEffect(() => {
    const el = rootRef.current
    if (!el) return
    let timer: ReturnType<typeof setTimeout> | null = null
    let raf: number | null = null
    const quantize = (raw: number) => (raw >= 1150 ? 1200 : Math.max(280, Math.round(raw / 40) * 40))
    const apply = () => setLaneWidth(w => {
      const next = quantize(el.clientWidth)
      return w === next ? w : next
    })
    apply()
    const ro = new ResizeObserver(() => {
      if (timer !== null) clearTimeout(timer)
      timer = setTimeout(() => {
        timer = null
        if (raf !== null) cancelAnimationFrame(raf)
        raf = requestAnimationFrame(() => { raf = null; apply() })
      }, 80)
    })
    ro.observe(el)
    return () => {
      ro.disconnect()
      if (timer !== null) clearTimeout(timer)
      if (raf !== null) cancelAnimationFrame(raf)
    }
  }, [])
  const layout = useMemo(() => layoutForWidth(laneWidth), [laneWidth])
  const graph = useMemo(() => buildGraph(exec, derived, catalog, expandedStage, layout), [exec, derived, catalog, expandedStage, layout])
  const items = useMemo(() => timeline(exec), [exec])
  const cards = useMemo(() => toolCards(exec, registered.names), [exec, registered.names])
  // 当前挡住执行的网关错误（额度/排队）；只来自真实事件，过期的历史错误不展示。
  const gatewayIssue = useMemo(() => latestGatewayIssue(exec), [exec])

  const activeCall = (exec?.calls ?? []).findLast(c => c.status === 'running' || c.status === 'awaiting_approval')
  useEffect(() => { if (activeCall) setUserFocus(null) }, [activeCall?.callId])
  const autoFocus: Focus = activeCall ? { kind: 'call', callId: activeCall.callId }
    : derived.current?.id === 'qa' ? { kind: 'qa' }
    : exec?.calls.length ? { kind: 'call', callId: exec.calls.findLast(c => c.name !== 'study_task_status')?.callId ?? exec.calls.at(-1)!.callId } : null
  const focus = userFocus ?? autoFocus

  // Selection highlight can land on a child node when its stage is expanded; the camera
  // focus stays at stage level so small call clicks never move it.
  const focusNodeId = !focus ? null : focus.kind === 'artifact'
    ? (graph.nodes.find(n => n.data.artifactId === focus.id)?.id ?? 'stage:generate')
    : focus.kind === 'qa' ? 'stage:qa'
    : focus.kind === 'stage' ? `stage:${focus.id}`
    : (() => {
      const call = exec?.calls.find(c => c.callId === focus.callId)
      if (!call) return null
      const st = toolMeta(call.name).stage
      if (expandedStage === st) {
        const hit = graph.nodes.find(n => n.data.kind !== 'stage' && n.data.callIds.includes(call.callId))
        if (hit) return hit.id
      }
      return `stage:${st}`
    })()
  const focusStageId: string | null = !focus ? null : focus.kind === 'artifact' ? 'stage:generate'
    : focus.kind === 'qa' ? 'stage:qa'
    : focus.kind === 'stage' ? `stage:${focus.id}`
    : (() => {
      const call = exec?.calls.find(c => c.callId === focus.callId)
      return call ? `stage:${toolMeta(call.name).stage}` : null
    })()

  const onSelectNode = useCallback((data: GraphNodeData, id: string) => {
    if (id.startsWith('stage:')) {
      const sid = id.slice(6) as StageId
      setExpandOverride({ v: expandedStage === sid ? null : sid })
      setUserFocus(sid === 'qa' ? { kind: 'qa' } : { kind: 'stage', id: sid })
    } else if (data.artifactId) setUserFocus({ kind: 'artifact', id: data.artifactId })
    else if (data.callIds.length) setUserFocus({ kind: 'call', callId: data.callIds.at(-1)! })
  }, [expandedStage])

  useEffect(() => {
    if (!fullscreen) return
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape' && !document.querySelector('.xc-drawer')) setFullscreen(false) }
    document.addEventListener('keydown', onKey)
    return () => document.removeEventListener('keydown', onKey)
  }, [fullscreen])

  const followup = useCallback(async (body: Record<string, unknown>) => {
    if (!sessionId) throw new Error('请先打开一个研学对话')
    await postJson('/study-canvas/followup', { sessionId, ...body })
  }, [sessionId])

  const act = async (fn: () => Promise<void>, done: string) => {
    setBusy(true); setNotice('')
    try { await fn(); setNotice(done) } catch (e) { setNotice((e as Error).message) } finally { setBusy(false) }
  }

  const facts = project?.facts ?? {}
  const planned = [...new Set((project?.materials ?? []).map(m => m.materialId))]
  const latest=progressOf(exec)
  const title = ink?'执行进度':`批量生成全套研学物料（${planned.length || new Set(artifacts.map(a => a.materialId ?? a.id)).size} 项）`
  const stepIndex = derived.stages.findIndex(s => s === derived.current)
  const subtitle = ink?(selectedExpert?'当前选择 · '+selectedExpert+'　':'')+(approval?'等待你批准':latest.state+(activeCall?' · '+toolMeta(activeCall.name).verb:'')):!exec ? '打开一个研学对话后显示执行过程'
    : derived.running ? (activeCall?.status === 'awaiting_approval' ? `等待你在对话里批准：${activeCall.approval?.reason ?? ''}` : `研学设计 Agent 正在执行第 ${stepIndex + 1} 步：${derived.current?.label ?? ''}${activeCall ? ` · ${toolMeta(activeCall.name).verb}` : ''}`)
    : derived.interrupted ? '上一轮执行被中断，可以点「恢复」让 Agent 继续'
    : derived.current ? `${derived.current.label}：${derived.current.note || '等待处理'}`
    : derived.stages.at(-1)?.status === 'done' ? '全部完成，可下载交付文件' : String(facts.name ?? '等待用户发来策划方案')
  const label = (a: Artifact) => a.materialId ? catalog[a.materialId]?.name ?? a.materialId : '设计稿'
  const downloads = artifacts.filter(a => a.state === 'succeeded').flatMap(a => a.task?.printPdfUrl ? [{ label: `${label(a)} · 印刷 PDF`, url: fileUrl(a.task.printPdfUrl)!, file: undefined as string | undefined }]
    : urls[a.id] ? [{ label: `${label(a)} · 图片`, url: urls[a.id]!, file: `${label(a)}.${a.attachment?.svg ? 'svg' : 'png'}` }] : [])
  const graphSummary = activeCall ? `${toolMeta(activeCall.name).label} · 开始于 ${formatClock(activeCall.startedAt)}` : derived.current ? `${derived.current.label}` : ''
  const card = drawer ? cards.find(c => c.name === drawer) : undefined
  const materialName = (id: string) => catalog[id]?.name ?? id
  const focusArtifact = (id: string) => { showTrace(true); setUserFocus({ kind: 'artifact', id }); setTab('exec') }
  const inspectorProps = { exec, artifacts, urls, quality, catalog, project, expectedRatio, onFocusArtifact: focusArtifact, onFocusCall: (callId: string) => setUserFocus({ kind: 'call', callId }), stages: derived.stages }

  const pieces = piecesOf(exec, artifacts, planned, project?.materials, project?.assets)
  const gallery = (strip: boolean) => <MaterialGallery exec={exec} pieces={pieces} urls={urls} catalog={catalog} strip={strip} canAct={Boolean(sessionId)}
    onFocusArtifact={focusArtifact} onOpenCalls={name => setDrawer(name)}
    onFollowup={(action, materialId, instruction) => followup({ action, materialId, materialName: materialName(materialId), instruction })} />

  const approvalCard = approval && <section className="xc-notice" aria-label="操作审批">
      <b>操作审批</b>
      <p>{approval.displayReason?.zh || approval.reason || `请核对：${toolMeta(approval.toolName).label}`}</p>
      {(['allowed-once', 'rejected'] as const).map(decision => <button key={decision} type="button" className="xc-btn" disabled={busy}
        onClick={() => {
          void act(() => answerCurrent(pendingInteractions, approval, decision), '已答复审批请求')
        }}>{decision === 'allowed-once' ? '允许一次' : '拒绝'}</button>)}
    </section>

  return <div className="xc-root" data-ink40={ink||undefined} ref={rootRef} data-study-canvas="" data-maximized={fullscreen || undefined}>
    {ink&&<style>{progressCss}</style>}
    <StreamWarning sessionId={sessionId} connectionState={connectionState} exec={execRaw} pending={Boolean(requests.get(sessionId ?? ''))} />
    <WorkspaceToolbar title={String(facts.name ? `${facts.name} · ${title}` : title)} subtitle={subtitle} busy={busy}
      canPause={derived.running && Boolean(sessionId)} pauseHint={derived.running ? '中断当前这一轮执行' : 'Agent 没有在执行'}
      canResume={derived.interrupted && Boolean(sessionId)} resumeHint="让 Agent 从中断处继续"
      downloads={downloads} fullscreen={fullscreen} compact={compact}
      onFullscreen={() => setFullscreen(v => !v)}
      onPause={() => void act(() => cancelTurn(sessionId!), '已请求中断当前一轮')}
      onResume={() => void act(() => followup({ action: 'resume' }), '已让 Agent 继续')}
      onToggleLayout={() => setCompact(v => !v)} onRefresh={() => setRefresh(n => n + 1)} onShowLog={() => setTab('log')} />
    {(ink || tab !== 'exec' || compact) && approvalCard}
    {!ink&&<WorkflowStepper stages={derived.stages} />}
    <GatewayNoticeBanner issue={gatewayIssue} />
    {(notice || taskError) && <div className="xc-notice" role="status">{notice || `研学后端读取失败：${taskError}（会自动重试）`}</div>}
    <div className="xc-tabs" role="tablist" aria-label="工作区视图">
      {([['exec', ink?'任务进展':'AI 执行过程'], ['gallery', `设计成果 (${pieces.length})`], ['tools', '工具调用'], ['log', '运行日志'], ['prompts', '提示词（优化后）']] as [Tab, string][]).map(([id, label]) =>
        <button key={id} type="button" role="tab" className="xc-tab" aria-selected={tab === id} onClick={() => setTab(id)}>{label}</button>)}
    </div>
    {exec === undefined && sessionId && <div className="xc-card xc-empty"><b>正在读取执行记录…</b></div>}
    {tab === 'exec' && <>
      {ink&&<LiveProgress exec={exec} sessionId={sessionId} onSelect={callId=>{
        setUserFocus({kind:'call',callId})
        showTrace(true)
        requestAnimationFrame(()=>rootRef.current?.querySelector('.xc-inspector')?.scrollIntoView({block:'nearest'}))
      }}/>}
      <details className="xc-trace40" open={!ink||inspect} onToggle={e=>showTrace(e.currentTarget.open)}>
        {ink&&<summary>详细流程与工具记录</summary>}
        {ink&&planned.length>0&&<WorkflowStepper stages={derived.stages}/>}
      <AgentExecutionGraph nodes={graph.nodes} edges={graph.edges} urls={urls} selected={focusNodeId} focusId={focusStageId} expandedStageId={expandedStage} orientation={layout.orientation} onSelect={onSelectNode} live={derived.running} summary={graphSummary} />
      {!compact && <div className="xc-split">
        <AgentActivityTimeline approvalCard={ink?null:approvalCard} liveCallId={approval?.callId} items={items} selectedCall={focus?.kind === 'call' ? focus.callId : null} onSelect={callId => setUserFocus({ kind: 'call', callId })} />
        <ToolInvocationPanel cards={cards} selected={drawer} onOpen={setDrawer} descriptions={registered.descriptions} />
      </div>}
      <CurrentTaskInspector focus={focus} {...inspectorProps} />
      </details>
      {(!ink?!compact:artifacts.length>0) && <section className="xc-card xc-panel" aria-label="设计成果预览">
        <div className="xc-row" style={{ marginBottom: 8 }}><h3 className="xc-h xc-grow">设计成果预览 <small>{pieces.length ? `${pieces.length} 项` : ''}</small></h3>
          <button type="button" className="xc-btn ghost" onClick={() => setTab('gallery')}>成果展台 ›</button></div>
        {gallery(true)}
      </section>}
    </>}
    {tab === 'gallery' && <section className="xc-card xc-panel" style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
      <ReviewBar decision={exec?.decisions.review ?? null} enabled={Boolean(sessionId) && artifacts.some(a => a.state === 'succeeded') && !derived.running}
        onDecide={(action, instruction) => followup({ action, instruction })} />
      {gallery(false)}
    </section>}
    {tab === 'tools' && <>
      <ToolInvocationPanel cards={cards} selected={drawer} onOpen={setDrawer} descriptions={registered.descriptions} />
      <section className="xc-card xc-inspector"><h3 className="xc-h">质量检查</h3><QualityInspection focus={{ kind: 'qa' }} {...inspectorProps} /></section>
    </>}
    {tab === 'log' && <EventLog exec={exec} materialName={materialName} />}
    {tab === 'prompts' && <section className="xc-card xc-panel" style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
      {artifacts.length === 0 && <div className="xc-empty">还没有生成任何设计。</div>}
      {artifacts.map(a => <div key={a.id}><h3 className="xc-h" style={{ marginBottom: 6 }}>{label(a)} <small className="xc-mono">{a.id}</small></h3>
        <PromptComparison artifact={a} templateOutput={a.source === 'attachment' ? (exec?.calls ?? []).filter(c => c.name === 'study_fill_template' && c.status === 'succeeded' && c.startedAt <= a.createdAt).at(-1)?.output ?? null : null} /></div>)}
    </section>}
    {card && <ToolDetailDrawer card={card} description={registered.descriptions[card.name]} onClose={() => setDrawer(null)} materialName={materialName}
      onFocusCall={callId => { setUserFocus({ kind: 'call', callId }); showTrace(true); setTab('exec') }} />}
  </div>
}

function ReviewBar({ decision, enabled, onDecide }: { decision: ExecutionState['decisions']['review']; enabled: boolean; onDecide: (action: 'approve' | 'reject', instruction?: string) => Promise<void> }) {
  const [comment, setComment] = useState('')
  const [open, setOpen] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const run = async (action: 'approve' | 'reject') => {
    setBusy(true); setError('')
    try { await onDecide(action, comment); setOpen(false); setComment('') } catch (e) { setError((e as Error).message) } finally { setBusy(false) }
  }
  return <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
    <div className="xc-row">
      <h3 className="xc-h xc-grow">人工审核 <small>{decision ? (decision.decision === 'approve' ? `已通过 · ${formatClock(decision.at)}` : `已退回 · ${decision.comment ?? ''}`) : '审核结果会作为你的消息交给 Agent'}</small></h3>
      <button type="button" className="xc-btn" disabled={!enabled || busy} onClick={() => setOpen(v => !v)}>退回修改</button>
      <button type="button" className="xc-btn primary" disabled={!enabled || busy} onClick={() => void run('approve')}>审核通过</button>
    </div>
    {open && <div className="xc-row"><textarea className="xc-input" maxLength={300} placeholder="写下需要修改的地方" value={comment} onChange={e => setComment(e.target.value)} />
      <button type="button" className="xc-btn" disabled={busy || !comment.trim()} onClick={() => void run('reject')}>发送</button></div>}
    {error && <span className="xc-err">{error}</span>}
  </div>
}

function EventLog({ exec, materialName }: { exec: ExecutionState | null | undefined; materialName: (id: string) => string }) {
  const events = exec?.events ?? []
  return <section className="xc-card xc-panel" aria-label="运行日志">
    <h3 className="xc-h" style={{ marginBottom: 8 }}>执行事件 <small>来自 Harness 会话日志 · {events.length} 条 · 会话 {exec?.sessionId ?? '—'}</small></h3>
    <div className="xc-table-wrap"><table className="xc-table">
      <thead><tr><th>序号</th><th>时间</th><th>事件</th><th>工具</th><th>状态</th><th>摘要</th></tr></thead>
      <tbody>{[...events].reverse().map(e => <tr key={e.eventId}>
        <td className="xc-mono">{e.sequence}</td><td>{formatClock(e.timestamp)}</td><td className="xc-mono">{e.type}</td>
        <td className="xc-mono">{e.toolName ? toolMeta(e.toolName).label : '—'}</td><td>{e.status}</td>
        <td>{[e.inputSummary, e.outputSummary, e.materialIds.length ? e.materialIds.map(materialName).join('、') : null, gatewayErrorLine(e.error)].filter(Boolean).join(' · ') || '—'}</td>
      </tr>)}</tbody>
    </table></div>
  </section>
}
