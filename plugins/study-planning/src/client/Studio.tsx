import {Journey,Pace34,showInk} from './InkTrail.tsx'
import { RUN_TIMEOUT_BACKSTOP_MS } from 'dsh-study-execution-canvas/execution-state'
import type { ExecutionState } from 'dsh-study-execution-canvas/execution-state'
import { createProjectFence } from './project-fence.ts'
/**
 * 策划工作台主体：读取当前项目的策划快照，展示六阶段导航和当前阶段的画布。
 *
 * 状态规则：
 * - 阶段状态、金额、检查结果全部来自服务端快照；切换阶段只是换一个视图，不会触发任何生成或写入。
 * - 每次保存都带着读到的版本号；版本对不上（Agent 或其他窗口刚改过）时不覆盖，
 *   自动载入最新数据并提示，用户没保存的输入留在输入框里。
 * - 每 5 秒查一次版本号（页面不可见时不查），有新版本才重新取数据，所以 Agent 在对话里的修改会自己出现。
 */
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { ArrowLeft, ArrowRight, Check, CircleAlert, ChevronDown, CloudOff, History, RefreshCw, RotateCcw, Sparkles, X } from 'lucide-react'
import { PlanningApiError, errText, planningApi, type ProjectOption, type QualityIssue, type Snapshot, type StageKey, type StageView } from './api.ts'
import { STATUS_LABEL, timeAgo } from './format.ts'
import { Empty } from './parts.tsx'
import { RequirementsStage } from './stages/Requirements.tsx'
import { CurriculumStage } from './stages/Curriculum.tsx'
import { ResourcesStage } from './stages/Resources.tsx'
import { ArtifactsStage } from './stages/Artifacts.tsx'
import { ProposalStage } from './stages/Proposal.tsx'
import { DeliveryStage, deliveryReason } from './stages/Delivery.tsx'
import { track } from './telemetry.ts'
import { CourseCheckNotice } from './CourseCheckNotice.tsx'
import { Versions } from './History.tsx'

export type AskAgent = (text: string) => 'draft' | 'copied' | 'failed'

export interface StudioCtx {
  setA5Dirty?: (dirty: boolean) => void
  snap: Snapshot
  isCurrent: () => boolean
  busy: boolean
  /** 修改策划数据；返回是否已保存。 */
  patch: (body: Record<string, unknown>) => Promise<boolean>
  post: (path: string, body?: Record<string, unknown>) => Promise<boolean>
  patchArtifact: (artifactId: string, body: Record<string, unknown>) => Promise<boolean>
  refreshSnapshot: () => void
  /** 把一段话填进对话输入框，用户看过再发送；这里不会替用户发送。 */
  askAgent: (text: string) => void
  goto: (stage: StageKey) => void
  issuesFor: (ref: string) => QualityIssue[]
  /** 上一次 patch/post 没保存成功的原因（成功后清空）；弹层里据此给出就地提示。 */
  lastFailure: () => { code: string; message: string } | null
}

type SaveState = 'idle' | 'saving' | 'conflict' | 'offline'
interface Notice { tone: 'info' | 'warn' | 'error'; text: string; revision?: number }

const ORDER: StageKey[] = ['requirements', 'curriculum', 'resources', 'proposal', 'handbook', 'delivery']
const NEXT_LABEL: Record<StageKey, string> = {
  requirements: '确认需求，进入课程规划', curriculum: '确认行程，进入资源计调', resources: '确认后进入方案',
  proposal: '确认方案，进入手册', handbook: '确认手册，进入质检', delivery: '确认正式交付',
}

export type Projection = (key: string) => unknown
const toolActivity: Record<string, string> = {
  study_planning_update: '更新策划数据', study_planning_suggest: '整理策划建议',
  study_planning_record_review: '记录教学审查意见', study_planning_record_artifact: '登记交付成果',
  study_planning_write_handbook: '编写研学手册', study_generate_handbook_deck: '生成手册',
  study_generate_proposal_deck: '生成方案演示文稿',
}

// Subscribe here so streaming tool events do not re-render the entire editor.
export function AgentActivity({ useProjection, sessionId, projectId, revision, onLatest }: {
  useProjection: Projection; sessionId: string; projectId: string; revision: number; onLatest: () => void
}) {
  const exec = useProjection('studyExecution') as ExecutionState | null
  const call = exec?.sessionId === sessionId && exec.activeTurn != null
    ? exec.calls.find(c => c.turn === exec.activeTurn && c.status === 'running' && c.refs?.projectId === projectId && Object.hasOwn(toolActivity, c.name))
    : undefined
  const [, refresh] = useState(0)
  const remaining = call ? call.startedAt + RUN_TIMEOUT_BACKSTOP_MS - Date.now() : 0
  useEffect(() => {
    if (remaining <= 0) return
    const timer = setTimeout(() => refresh(n => n + 1), remaining + 1)
    return () => clearTimeout(timer)
  }, [call?.startedAt])
  if (call && remaining > 0) return <div role="status" className="sp-live"><Sparkles size={14} />Agent 正在{toolActivity[call.name]}</div>
  if (exec?.sessionId !== sessionId) return null
  const update = exec.calls.findLast(c => c.refs.projectId === projectId && (
    c.name === 'study_planning_update' || c.name === 'study_planning_suggest' || c.name === 'study_planning_write_handbook'))
  if (update?.status !== 'succeeded' || !update.output) return null
  // 执行画布会压缩空白、截断长结果。只读完整的结构化回执，不从提示语提取版本。
  const start = update.output.indexOf('{')
  if (start < 0) return null
  let result
  try { result = JSON.parse(update.output.slice(start)) } catch { return null }
  if (result?.projectId !== projectId) return null
  if (update.name !== 'study_planning_update') {
    const suggestion = update.name === 'study_planning_suggest'
    if (result.draft !== (suggestion ? 'suggestion' : 'chapter')) return null
    const label = suggestion ? '方案策划师的建议' : '手册设计师的章节草稿'
    const next = suggestion ? '请在需求采集或资源计调中核对，采纳由你决定。' : '请在研学手册中核对，出件需另行操作。'
    const status = result.unverified === true ? '保存结果待核实' : !Number.isSafeInteger(result.revision) ? null
      : result.replayed === true || result.changed === true ? '已保存' : result.changed === false ? '无变化' : null
    return status && <div className="sp-notice info" role="status">{label}{status}。{next}</div>
  }
  if (result.unverified !== true && (result.replayed !== true || !Number.isSafeInteger(result.revision))) return null
  return <CourseCheckNotice key={JSON.stringify([sessionId, projectId, update.callId, result.batch, revision])}
    result={result} revision={revision} onLatest={onLatest} />
}

export interface DraftTarget { projectId: string; taskId: string; expiresAt: number; kind: 'course' | 'suggestion' }

type StudioProps = { target?: DraftTarget; sessionId?: string; askAgent: AskAgent; useProjection?: Projection }
export function PlanningStudio(props: StudioProps) {
  return <StudioSession key={JSON.stringify([props.sessionId, props.target?.projectId, props.target?.taskId])} {...props} />
}

function StudioSession({ sessionId, askAgent, useProjection, target }: StudioProps) {
  const [projectId, setProjectId] = useState<string | null | undefined>(undefined)
  const [projects, setProjects] = useState<ProjectOption[]>([])
  const [snap, setSnap] = useState<Snapshot | null>(null)
  const [loadError, setLoadError] = useState('')
  const [a5Dirty, setA5Dirty] = useState(false)
  const [save, setSave] = useState<SaveState>('idle')
  const [notice, setNotice] = useState<Notice | null>(null)
  const [pass,setPass]=useState({id:'',from:-1,label:'',stamp:0})
  const [view, setView] = useState<StageKey | null>(null)
  const viewRef = useRef<StageKey | null>(null)
  // 用户停在哪个阶段：每次切换记一条，用来看各阶段的停留和折返。
  useEffect(() => { viewRef.current = view; if (view && projectId && !target) track('ui.stage_view', projectId, { stage: view }) }, [view, projectId, target])
  const history = useRef<HTMLDetailsElement>(null)
  const body = useRef<HTMLElement>(null)
  const destination = useRef<EventItem | null>(null)
  const [visit, setVisit] = useState(0)
  useEffect(() => {
    if (body.current) body.current.scrollTop = 0
    if (history.current) history.current.open = false
    const jump = destination.current
    destination.current = null
    if (!jump || !body.current) return
    const field = jump.type === 'requirements' && changedFields(body.current, jump.summary)[0]
    const target = field || body.current.querySelector<HTMLElement>(
      jump.type === 'review' ? '[data-gate="G2"]' : jump.type === 'artifact' ? '.sp-files' : 'section')
    if (target) {
      target.scrollIntoView({ block: 'start' })
      target.classList.add('sp-flash')
      target.querySelector<HTMLElement>('button, input, select, a')?.focus({ preventScroll: true })
      const timer = setTimeout(() => target.classList.remove('sp-flash'), 1800)
      return () => { clearTimeout(timer); target.classList.remove('sp-flash') }
    }
  }, [visit, view])
  useEffect(() => {
    if (!notice?.revision) return
    const timer = setTimeout(() => setNotice(null), 9000)
    return () => clearTimeout(timer)
  }, [notice])
  useEffect(() => {
    if (!notice?.revision || !body.current || view !== 'requirements') return
    const fields = changedFields(body.current, notice.text)
    fields.forEach(el => el.classList.add('sp-flash'))
    return () => fields.forEach(el => el.classList.remove('sp-flash'))
  }, [notice, view])
  const snapRef = useRef<Snapshot | null>(null)
  const saving = useRef<object | null>(null)
  /** 正在加载快照的项目编号：同一项目的加载在途时不叠发（悬挂请求由 api.ts 的 15 秒超时兜底释放）。 */
  const loading = useRef<string | null>(null)
  /** projectId 的镜像，给轮询闭包读（轮询的依赖里不放 projectId，否则每次切换都重建计时器）。 */
  const projectIdRef = useRef<string | null | undefined>(undefined)
  const fence = useMemo(createProjectFence, [])
  useLayoutEffect(() => () => { fence.select(null); snapRef.current = null }, [fence])
  const focus = useRef({ serial: 0, pending: false })
  const selectProject = useCallback((id: string | null) => {
    if (!fence.select(id)) return
    snapRef.current = null
    saving.current = null
    failure.current = null
    setProjectId(id)
  }, [fence])
  const failure = useRef<{ code: string; message: string } | null>(null)

  const loadSnapshot = useCallback(async (id: string, quiet = false) => {
    if (loading.current === id) return
    const stamp = fence.capture(id)
    if (stamp === null) return
    loading.current = id
    try {
      const next = await planningApi.snapshot(id)
      if (next.projectId !== id || !fence.accepts(stamp, next.revision)) return
      const previous = snapRef.current
      if (quiet && previous && next.updatedBy === 'agent' && next.revision > previous.revision) {
        const event = next.events.find(e => e.revision === next.revision && e.actor === 'agent')
        setNotice(n => n && n.tone !== 'info' ? n : { tone: 'info', revision: next.revision, text: 'Agent ' + (event?.summary ?? '更新了策划数据') })
      }
      snapRef.current = next
      setSnap(next)
      setLoadError('')
      setSave(s => (s === 'offline' ? 'idle' : s))
      setView(v => v ?? next.stages.find(s => s.status !== 'done')?.key ?? 'delivery')
    } catch (error) {
      if (!fence.isCurrent(stamp)) return
      if (error instanceof PlanningApiError && error.code === 'network') {
        setSave('offline')
        // 首次加载就断网不能只标离线——那时屏幕上只有骨架屏，什么都不说用户会以为数据丢了
        // （2026-12-18 白板事故）。给出带重试按钮的错误页；轮询仍会继续自动重试，成功后自动消失。
        if (!snapRef.current) setLoadError('网络连接中断，策划数据还没有读出来。可以点「重试」，或者等它自动重试。')
        return
      }
      if (!quiet || !snapRef.current) setLoadError(errText(error))
    } finally {
      if (loading.current === id) loading.current = null
    }
  }, [fence])

  const syncProject = useCallback(async () => {
    if (target) return selectProject(target.projectId)
    if (focus.current.pending) return
    const serial = ++focus.current.serial
    try {
      const { projectId: current } = await planningApi.currentProject()
      if (serial !== focus.current.serial) return
      selectProject(current)
      setLoadError('')
    } catch (error) {
      if (serial === focus.current.serial && snapRef.current === null) setLoadError(errText(error))
    }
  }, [selectProject, target])

  useEffect(() => {
    void syncProject()
    if (target) return
    let serial = 0
    const refreshList = () => {
      const request = ++serial
      void planningApi.projects().then(r => { if (request === serial) setProjects(r.projects) }, () => { /* 不打断当前项目 */ })
    }
    refreshList()
    window.addEventListener('study:projects-changed', refreshList)
    // 项目空间切换当前项目时，研学外壳在同一个 window 派发 study:workspace-changed
    // （plugins/study-material-design/src/client/shell.tsx）。此前只靠 20 秒轮询，
    // 标签页长时间显示旧项目数据，用户可能把数据改到错误项目（feature-test 问题 2）。
    const onWorkspaceChanged = () => void syncProject()
    window.addEventListener('study:workspace-changed', onWorkspaceChanged)
    return () => {
      ++serial
      window.removeEventListener('study:projects-changed', refreshList)
      window.removeEventListener('study:workspace-changed', onWorkspaceChanged)
    }
  }, [syncProject, target])

  useEffect(() => { projectIdRef.current = projectId }, [projectId])

  useEffect(() => {
    if (!projectId) { setSnap(null); return }
    setSnap(null); setView(null); setNotice(null); setSave('idle')
    void loadSnapshot(projectId)
  }, [projectId, loadSnapshot])

  // 轮询：版本号每 5 秒一次，当前项目每 20 秒一次；页面不可见或正在保存时跳过。
  useEffect(() => {
    let tick = 0
    const timer = window.setInterval(() => {
      if (document.hidden || saving.current) return
      tick += 1
      if (tick % 4 === 0) void syncProject()
      const current = snapRef.current
      if (!current) {
        // 快照是空的（首载失败、或写入级联把面板清空后重载没完成）时由轮询兜底重试——
        // 此前这里直接 return，一旦首载失败就永远不会再有加载尝试，
        // 用户只能手动刷新页面才能逃脱骨架屏（2026-12-18 白板事故）。
        if (projectIdRef.current) void loadSnapshot(projectIdRef.current)
        return
      }
      const stamp = fence.capture(current.projectId)
      if (stamp === null) return
      planningApi.revision(current.projectId).then(r => {
        if (!fence.isCurrent(stamp)) return
        setSave(s => (s === 'offline' ? 'idle' : s))
        if (snapRef.current && snapRef.current.projectId === current.projectId && r.revision !== snapRef.current.revision) {
          void loadSnapshot(current.projectId, true)
        }
      }, error => { if (fence.isCurrent(stamp) && error instanceof PlanningApiError && error.code === 'network') setSave('offline') })
    }, 5000)
    const onVisible = () => { if (!document.hidden) void syncProject() }
    document.addEventListener('visibilitychange', onVisible)
    return () => { window.clearInterval(timer); document.removeEventListener('visibilitychange', onVisible) }
  }, [fence, loadSnapshot, syncProject])

  const stamp = snap && fence.capture(snap.projectId)
  const isCurrent = useCallback(() => stamp !== null && fence.isCurrent(stamp) && !focus.current.pending, [fence, stamp])
  const run = useCallback(async (fn: (snapshot: Snapshot) => Promise<Snapshot>): Promise<boolean> => {
    const current = snapRef.current
    if (!current || saving.current || stamp === null || !isCurrent()) return false
    const attempt = {}
    saving.current = attempt
    setSave('saving')
    try {
      const next = await fn(current)
      if (next.projectId !== current.projectId || !fence.isCurrent(stamp)) return false
      if (!fence.accepts(stamp, next.revision)) { setSave('idle'); return true }
      failure.current = null
      snapRef.current = next
      setSnap(next)
      setSave('idle')
      const impact = next.impact
      if (impact && (impact.staleStages.length || impact.staleArtifacts.length || impact.staleSections.length || impact.refreshedSections?.length)) {
        const parts = [
          impact.staleStages.length ? `${impact.staleStages.map(s => s.label).join('、')}需要重新确认` : '',
          impact.staleSections.length ? `方案的${impact.staleSections.map(m => m.title).join('、')}需要核对` : '',
          impact.refreshedSections?.length ? `方案${impact.refreshedSections.map(m => m.title).join('、')}里的数据已自动更新，正文不用改` : '',
          impact.staleArtifacts.length ? `${impact.staleArtifacts.map(a => `「${a.title}」`).join('、')}需按新数据重做` : '',
        ].filter(Boolean)
        setNotice({ tone: 'warn', text: `已保存。这次修改影响了下游：${parts.join('；')}。旧成果仍然保留，需要时再重做。` })
      } else if (next.projectSync?.failed) {
        setNotice({ tone: 'warn', text: '策划数据已保存，但同步到「项目数据」没有成功，下次保存时会再试。' })
      } else if (next.projectSync?.updated.length) {
        setNotice({ tone: 'info', text: `已保存，并把${next.projectSync.updated.join('、')}同步到「项目数据」。` })
      } else setNotice(null)
      return true
    } catch (error) {
      if (!fence.isCurrent(stamp)) return false
      failure.current = { code: error instanceof PlanningApiError ? error.code : 'error', message: errText(error) }
      if (error instanceof PlanningApiError && error.code === 'revision_conflict') {
        setSave('conflict')
        setNotice({ tone: 'error', text: '数据刚被更新过（研学 Agent 或另一个窗口），你这次修改没有保存。已载入最新数据——你的输入还在，核对后再保存一次。' })
        void loadSnapshot(current.projectId, true)
      } else if (error instanceof PlanningApiError && error.code === 'network') {
        setSave('offline')
        setNotice({ tone: 'error', text: '网络中断，这次修改没有保存。恢复后请再保存一次。' })
      } else {
        setSave('idle')
        setNotice({ tone: 'error', text: errText(error) })
      }
      return false
    } finally {
      if (saving.current === attempt) saving.current = null
    }
  }, [fence, loadSnapshot, stamp, isCurrent])

  const say = useCallback((text: string) => {
    const result = askAgent(text)
    // 「请 Agent 做」之后是填进了输入框、只复制到了剪贴板，还是失败了。
    track('ui.ask_agent', snapRef.current?.projectId, { stage: viewRef.current ?? 'none', result })
    setNotice(result === 'draft' ? { tone: 'info', text: '已填入左侧对话输入框，看一下再点发送。' }
      : result === 'copied' ? { tone: 'info', text: '没有找到正在进行的对话，内容已复制，粘贴到对话里发送即可。' }
      : { tone: 'error', text: '没能把内容填入对话，请手动向研学 Agent 说明。' })
  }, [askAgent])

  const ctx = useMemo<StudioCtx | null>(() => snap && {
    snap,
    setA5Dirty,
    isCurrent,
    busy: save === 'saving',
    patch: body => run(s => planningApi.patch(snap.projectId, { expectedRevision: s.revision, ...body })),
    post: (path, body = {}) => run(s => planningApi.post(snap.projectId, path, { expectedRevision: s.revision, ...body })),
    patchArtifact: (artifactId, body) => run(s => planningApi.patchArtifact(s.projectId, artifactId, { expectedRevision: s.revision, ...body })),
    refreshSnapshot: () => {
      if (snapRef.current?.projectId === snap.projectId) void loadSnapshot(snap.projectId, true)
    },
    askAgent: say,
    goto: setView,
    issuesFor: ref => snap.quality.issues.filter(i => i.ref === ref),
    lastFailure: () => failure.current,
  }, [snap, save, run, say, loadSnapshot, isCurrent])

  const switchProject = async (id: string) => {
    if (focus.current.pending) return
    // 由外壳在项目自己的对话中打开，独立运行时只切换项目，不把旧草稿关联给新项目。
    const project = projects.find(p => p.projectId === id)
    if (project && !window.dispatchEvent(new CustomEvent('study:open-planning-project', {
      cancelable: true, detail: { projectId: id, name: project.name },
    }))) return
    const serial = ++focus.current.serial
    focus.current.pending = true
    try {
      await planningApi.focusProject(id)
      if (serial === focus.current.serial) {
        selectProject(id)
        window.dispatchEvent(new Event('study:workspace-changed'))
      }
    } catch (error) {
      if (serial === focus.current.serial) setNotice({ tone: 'error', text: errText(error) })
    } finally {
      if (serial === focus.current.serial) focus.current.pending = false
    }
  }

  if (projectId === undefined && !loadError) return <div className="sp-root"><Skeleton /></div>
  if (loadError && !snap) {
    return <div className="sp-root"><Empty title="策划工作台暂时打不开" action={<button type="button" className="sp-btn" onClick={() => { setLoadError(''); void syncProject(); if (projectId) void loadSnapshot(projectId) }}><RefreshCw size={14} />重试</button>}>{loadError}</Empty></div>
  }
  if (projectId === null) {
    return <div className="sp-root"><Empty title="还没有研学项目">
      策划工作台按项目保存数据。先在对话里把活动的基本情况告诉研学 Agent（学校、年级、人数、日期、目的地），它会建好项目；或者到「研学项目」里新建一个。
    </Empty></div>
  }
  if (!snap || snap.projectId !== projectId || !ctx || !view) return <div className="sp-root"><Skeleton /></div>

  if (target) return <div className="sp-root" style={{ height: 'auto', padding: 12 }}>
    {notice && <p role="status">{notice.text}</p>}
    <CurriculumStage ctx={ctx} target={target} />
  </div>
  const stage = snap.stages.find(s => s.key === view)!
  const index = ORDER.indexOf(view)
  const students = snap.requirements.students?.value
  const teachers = snap.requirements.teachers?.value
  const extra = projects.find(p => p.projectId === snap.projectId)?.extra
  const type = extra?.projectType ?? extra?.activityType
  const reason = view === 'delivery' ? deliveryReason(snap, stage) : ''
  const meta = [
    typeof type === 'string' && type.trim() ? type : '研学项目',
    snap.tripDays ? `${snap.tripDays}天${snap.tripDays > 1 ? `${snap.tripDays - 1}晚` : ''}` : '日期待定',
    `${students ?? '—'}名学生 / ${teachers ?? '—'}名教师`,
    snap.persisted ? `第 ${snap.revision} 版` : '尚未保存',
  ]
  const confirm = async () => {
    if (reason) return
    if (await ctx.post(`stages/${view}/confirm`)) {
      if(showInk){
        setPass({id:snap.projectId,from:index,label:stage.label,stamp:Date.now()})
        window.dispatchEvent(new CustomEvent('study:stage-confirmed',{detail:{projectId:snap.projectId,stage:index}}))
      }
      if(index < ORDER.length - 1) setView(ORDER[index + 1]!)
    }
  }

  return <div className="sp-root" data-ink-project={showInk?snap.projectId:undefined} key={snap.projectId}>
    <header className="sp-head">
      <div className="sp-head-top">
        <div className="sp-head-main">
          {showInk&&<button type="button" className="inkReplay" onClick={()=>window.dispatchEvent(new CustomEvent('study:stage-confirmed',{detail:{preview:true,projectId:snap.projectId,stage:index,rev:snap.revision}}))}>▷ 交接预览</button>}
          {projects.length > 1
            ? <select title={snap.projectName} className="sp-project" value={snap.projectId} aria-label="切换项目" onChange={e => void switchProject(e.target.value)}>
                {!projects.some(p => p.projectId === snap.projectId) && <option value={snap.projectId}>{snap.projectName}</option>}
                {projects.map(p => <option key={p.projectId} value={p.projectId}>{p.name}</option>)}
              </select>
            : <h2 title={snap.projectName}>{snap.projectName}</h2>}
          <p>{meta.join(' · ')}</p>
        </div>
        {view === 'handbook' && a5Dirty
          ? <span className="sp-save bad" role="status">A5 未保存</span>
          : <SaveBadge save={save} snap={snap} />}
      </div>
      {showInk && <Journey stages={snap.stages} jump={i=>{setPass(p=>({...p,stamp:0}));setView(snap.stages[i]!.key)}} index={index} from={pass.from} label={pass.label} stamp={pass.id===snap.projectId?pass.stamp:0}/>}
      <nav className="sp-stages" aria-label="策划阶段">
        {snap.stages.map((s, i) => <StagePill key={s.key} stage={s} index={i} active={s.key === view} onSelect={() => { setPass(p=>({...p,stamp:0})); setView(s.key) }} />)}
      </nav>
    </header>

    {sessionId && useProjection && <AgentActivity sessionId={sessionId} projectId={snap.projectId} useProjection={useProjection}
      revision={snap.revision} onLatest={() => { ctx.refreshSnapshot(); ctx.goto('curriculum') }} />}
    {notice && <div className={`sp-notice ${notice.tone}`} role={notice.tone === 'error' ? 'alert' : 'status'}>
      {notice.revision ? <Sparkles size={15} /> : notice.tone !== 'info' && <CircleAlert size={15} />}
      <span title={notice.text} className={notice.revision ? 'sp-truncate' : ''}>{notice.revision && `第 ${notice.revision} 版 · `}{notice.text}</span>
      {notice.revision && <button type="button" className="sp-link" onClick={() => {
        const el = history.current
        if (el) { el.open = true; el.querySelector('summary')?.focus(); el.querySelector('ol')?.scrollTo(0, 0) }
        setNotice(null)
      }}>查看变更</button>}
      <button type="button" className="sp-link" aria-label="关闭通知" onClick={() => setNotice(null)}><X size={15} /></button>
    </div>}
    {save === 'offline' && <div className="sp-notice error" role="status"><CloudOff size={15} /><span>连接中断，正在自动重试。恢复前的修改不会保存。</span></div>}
    {/* 默认助手做完一个阶段就等用户确认。用户想让它连着往下做，在这里选做到哪个阶段——这个开关助手自己打不开。 */}
     {showInk ? <Pace34 value={snap.ahead??''} busy={ctx.busy} choose={through=>void ctx.post('ahead',{through:through||null})}/> : <div className="sp-notice" role="group" aria-label="助手的工作节奏">
      <label style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
        <span>助手的节奏</span>
        <select aria-label="允许助手连续做到" value={snap.ahead ?? ''} disabled={ctx.busy}
          onChange={e => void ctx.post('ahead', { through: e.target.value || null })}>
          <option value="">做完一个阶段就等我确认</option>
          <option value="curriculum">不用等我，连续做到「课程规划」</option>
          <option value="resources">不用等我，连续做到「资源计调」</option>
          <option value="proposal">不用等我，连续做到「研学方案」</option>
          <option value="handbook">不用等我，连续做到「研学手册」</option>
        </select>
      </label>
      {snap.ahead && <span>每个阶段仍需要你核对后确认；你确认或撤回任一阶段后，恢复为逐步确认。</span>}
    </div>}
    {!a5Dirty && stage.draftOnly && stage.status !== 'stale' && <div className="sp-notice" role="status">{stage.note}</div>}
    {stage.status === 'stale' && <div className="sp-notice warn" role="status"><CircleAlert size={15} /><span>「{stage.label}」需要重新确认：{stage.note ?? '上游数据已修改'}。之前的内容都还在，核对一遍没问题，再点一次「确认」就行。</span></div>}

    <main ref={body} className="sp-body">
      {view === 'requirements' && <RequirementsStage ctx={ctx} />}
      {view === 'curriculum' && <CurriculumStage key={snap.projectId} ctx={ctx} />}
      {view === 'resources' && <ResourcesStage ctx={ctx} />}
      {view === 'proposal' && <ProposalStage ctx={ctx} />}
      {view === 'handbook' && <ArtifactsStage ctx={ctx} />}
      {view === 'delivery' && <DeliveryStage ctx={ctx} reason={reason} />}
    </main>

    <footer className="sp-foot">
      <details className="sp-activity" ref={history}>
        <summary><History size={15} /><b>最近动态</b>
          <span className="sp-truncate">{snap.events[0] ? eventText(snap.events[0]) : '暂无保存记录'}</span><ChevronDown size={15} />
        </summary>
        <Versions key={snap.revision} ctx={ctx} />
        <ol>{snap.events.map(e => {
          const dest = eventStage(e, snap)
          return <li key={e.seq}><small>第 {e.revision} 版</small><span>{eventText(e)}</span>
            {dest && <button className="sp-link" type="button" onClick={() => {
              destination.current = e; setView(dest); setVisit(n => n + 1)
            }}>定位到{snap.stages.find(s => s.key === dest)?.label}</button>}
          </li>
        })}</ol>
      </details>
      <div className="sp-foot-actions">
        <button type="button" className="sp-btn" disabled={index === 0} onClick={() => setView(ORDER[index - 1]!)}><ArrowLeft size={14} />上一步</button>
        <span className="sp-grow" />
        {reason && stage.status !== 'done' && <small className="sp-why">{reason}</small>}
        {stage.status === 'done'
          ? <>
              <button type="button" className="sp-btn ghost" disabled={ctx.busy} onClick={() => void ctx.post(`stages/${view}/reopen`)}><RotateCcw size={13} />撤回确认</button>
              {index < ORDER.length - 1 && <button type="button" className="sp-btn primary" onClick={() => setView(ORDER[index + 1]!)}>下一步<ArrowRight size={14} /></button>}
            </>
          : <>
              {index < ORDER.length - 1 && <button type="button" className="sp-btn" onClick={() => setView(ORDER[index + 1]!)} title="先看后面的阶段，不算完成本阶段">先看下一步</button>}
              <button type="button" className="sp-btn primary" disabled={a5Dirty || ctx.busy || !!reason || stage.status === 'not_started' || stage.draftOnly}
                title={reason || (stage.draftOnly ? stage.note ?? '请先登记手册成果' : stage.status === 'not_started' ? '这个阶段还没有内容' : stage.status === 'in_progress' ? (stage.note ?? '还有问题没处理') : undefined)}
                onClick={() => void confirm()}><Check size={14} />{stage.status === 'stale' ? '重新确认' : NEXT_LABEL[view]}</button>
            </>}
      </div>
    </footer>
  </div>
}

function changedFields(body: HTMLElement, summary: string) {
  const names = summary.match(/需求（([^）]+)）/)?.[1].split('、') ?? []
  return Array.from(body.querySelectorAll<HTMLElement>('.sp-field')).filter(el =>
    names.includes(el.querySelector('label')?.firstChild?.textContent?.trim() ?? ''))
}

type EventItem = Snapshot['events'][number]
const eventText = (e: EventItem) => (e.actor === 'agent' ? 'Agent ' : '你') + e.summary + ' · ' + timeAgo(e.at)
const destinations: Partial<Record<string, StageKey>> = {
  created: 'requirements', requirements: 'requirements', itinerary: 'curriculum', resources: 'resources', budget: 'resources',
  proposal: 'proposal', handbook: 'handbook', review: 'delivery', artifact: 'delivery',
}
function eventStage(e: EventItem, snap: Snapshot) {
  return e.type.startsWith('stage_') ? snap.stages.find(s => e.summary.includes('「' + s.label + '」'))?.key : destinations[e.type]
}

function StagePill({ stage, index, active, onSelect }: { stage: StageView; index: number; active: boolean; onSelect: () => void }) {
  return <button type="button" className={`sp-stage ${stage.status}${active ? ' active' : ''}`} aria-current={active ? 'step' : undefined}
    aria-label={`${index + 1} ${stage.label}，${STATUS_LABEL[stage.status]}`} title={`${stage.label}：${STATUS_LABEL[stage.status]}${stage.note ? `（${stage.note}）` : ''}`} onClick={onSelect}>
    <span className="sp-stage-no">{stage.status === 'done' ? <Check size={14} strokeWidth={2.5} /> : String(index + 1).padStart(2, '0')}</span>
    <span className="sp-stage-name">{stage.label}</span>
  </button>
}

function SaveBadge({ save, snap }: { save: SaveState; snap: Snapshot }) {
  if (save === 'saving') return <span className="sp-save">保存中…</span>
  if (save === 'offline') return <span className="sp-save bad"><CloudOff size={13} />连接中断</span>
  if (save === 'conflict') return <span className="sp-save bad">有修改未保存</span>
  if (!snap.persisted) return <span className="sp-save">尚未保存</span>
  return <span className="sp-save ok"><Check size={13} />已保存<span>· {snap.updatedBy === 'agent' ? 'Agent ' : ''}{timeAgo(snap.updatedAt)}</span></span>
}

function Skeleton() {
  return <div className="sp-skeleton" aria-busy="true" aria-label="正在读取策划数据">
    <div style={{ height: 96 }} /><div style={{ height: 44 }} /><div style={{ height: 180 }} /><div style={{ height: 120 }} />
  </div>
}
