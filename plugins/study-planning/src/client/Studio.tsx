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
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { ArrowLeft, ArrowRight, Check, CircleAlert, CloudOff, RefreshCw, RotateCcw } from 'lucide-react'
import { PlanningApiError, errText, planningApi, type ProjectOption, type QualityIssue, type Snapshot, type StageKey, type StageView } from './api.ts'
import { STATUS_LABEL, timeAgo } from './format.ts'
import { Empty } from './parts.tsx'
import { RequirementsStage } from './stages/Requirements.tsx'
import { CurriculumStage } from './stages/Curriculum.tsx'
import { ResourcesStage } from './stages/Resources.tsx'
import { ArtifactsStage } from './stages/Artifacts.tsx'
import { ProposalStage } from './stages/Proposal.tsx'
import { DeliveryStage } from './stages/Delivery.tsx'

export type AskAgent = (text: string) => 'draft' | 'copied' | 'failed'

export interface StudioCtx {
  snap: Snapshot
  busy: boolean
  /** 修改策划数据；返回是否已保存。 */
  patch: (body: Record<string, unknown>) => Promise<boolean>
  post: (path: string, body?: Record<string, unknown>) => Promise<boolean>
  patchArtifact: (artifactId: string, body: Record<string, unknown>) => Promise<boolean>
  /** 把一段话填进对话输入框，用户看过再发送；这里不会替用户发送。 */
  refreshSnapshot: () => void
  askAgent: (text: string) => void
  goto: (stage: StageKey) => void
  issuesFor: (ref: string) => QualityIssue[]
  /** 上一次 patch/post 没保存成功的原因（成功后清空）；弹层里据此给出就地提示。 */
  lastFailure: () => { code: string; message: string } | null
}

type SaveState = 'idle' | 'saving' | 'conflict' | 'offline'
interface Notice { tone: 'info' | 'warn' | 'error'; text: string }

const ORDER: StageKey[] = ['requirements', 'curriculum', 'resources', 'proposal', 'handbook', 'delivery']
const NEXT_LABEL: Record<StageKey, string> = {
  requirements: '确认需求，进入课程规划', curriculum: '确认行程，进入资源计调', resources: '确认后进入方案',
  proposal: '确认方案，进入手册', handbook: '确认手册，进入质检', delivery: '确认正式交付',
}

export function PlanningStudio({ sessionId, askAgent }: { sessionId?: string; askAgent: AskAgent }) {
  const [projectId, setProjectId] = useState<string | null | undefined>(undefined)
  const [projects, setProjects] = useState<ProjectOption[]>([])
  const [snap, setSnap] = useState<Snapshot | null>(null)
  const [loadError, setLoadError] = useState('')
  const [save, setSave] = useState<SaveState>('idle')
  const [notice, setNotice] = useState<Notice | null>(null)
  const [view, setView] = useState<StageKey | null>(null)
  const snapRef = useRef<Snapshot | null>(null)
  const saving = useRef<object | null>(null)
  const fence = useMemo(createProjectFence, [])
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
    const stamp = fence.capture(id)
    if (stamp === null) return
    try {
      const next = await planningApi.snapshot(id)
      if (next.projectId !== id || !fence.accepts(stamp, next.revision)) return
      snapRef.current = next
      setSnap(next)
      setLoadError('')
      setSave(s => (s === 'offline' ? 'idle' : s))
      setView(v => v ?? next.stages.find(s => s.status !== 'done')?.key ?? 'delivery')
    } catch (error) {
      if (!fence.isCurrent(stamp)) return
      if (error instanceof PlanningApiError && error.code === 'network') { setSave('offline'); return }
      if (!quiet || !snapRef.current) setLoadError(errText(error))
    }
  }, [fence])

  const syncProject = useCallback(async () => {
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
  }, [selectProject])

  useEffect(() => {
    void syncProject()
    planningApi.projects().then(r => setProjects(r.projects), () => { /* 项目列表只用于切换，取不到时仍可查看当前项目 */ })
    // 项目空间切换当前项目时，研学外壳在同一个 window 派发 study:workspace-changed
    // （plugins/study-material-design/src/client/shell.tsx）。此前只靠 20 秒轮询，
    // 标签页长时间显示旧项目数据，用户可能把数据改到错误项目（feature-test 问题 2）。
    const onWorkspaceChanged = () => void syncProject()
    window.addEventListener('study:workspace-changed', onWorkspaceChanged)
    return () => window.removeEventListener('study:workspace-changed', onWorkspaceChanged)
  }, [syncProject])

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
      if (!current) return
      const stamp = fence.capture(current.projectId)
      if (stamp === null) return
      planningApi.revision(current.projectId).then(r => {
        if (!fence.isCurrent(stamp)) return
        setSave(s => (s === 'offline' ? 'idle' : s))
        if (snapRef.current && snapRef.current.projectId === current.projectId && r.revision !== snapRef.current.revision) {
          void loadSnapshot(current.projectId, true)
          if (r.updatedBy === 'agent') setNotice({ tone: 'info', text: `研学 Agent 更新了策划数据（第 ${r.revision} 版）。` })
        }
      }, error => { if (fence.isCurrent(stamp) && error instanceof PlanningApiError && error.code === 'network') setSave('offline') })
    }, 5000)
    const onVisible = () => { if (!document.hidden) void syncProject() }
    document.addEventListener('visibilitychange', onVisible)
    return () => { window.clearInterval(timer); document.removeEventListener('visibilitychange', onVisible) }
  }, [fence, loadSnapshot, syncProject])

  const run = useCallback(async (fn: (snapshot: Snapshot) => Promise<Snapshot>): Promise<boolean> => {
    const current = snapRef.current
    if (!current || saving.current) return false
    const stamp = fence.capture(current.projectId)
    if (stamp === null) return false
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
      if (impact && (impact.staleStages.length || impact.staleArtifacts.length || impact.staleSections.length)) {
        const parts = [
          impact.staleStages.length ? `${impact.staleStages.map(s => s.label).join('、')}的确认已失效` : '',
          impact.staleSections.length ? `方案的${impact.staleSections.map(m => m.title).join('、')}需要核对` : '',
          impact.staleArtifacts.length ? `${impact.staleArtifacts.map(a => `「${a.title}」`).join('、')}已过期` : '',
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
  }, [fence, loadSnapshot])

  const say = useCallback((text: string) => {
    const result = askAgent(text)
    setNotice(result === 'draft' ? { tone: 'info', text: '已填入左侧对话输入框，看一下再点发送。' }
      : result === 'copied' ? { tone: 'info', text: '没有找到正在进行的对话，内容已复制，粘贴到对话里发送即可。' }
      : { tone: 'error', text: '没能把内容填入对话，请手动向研学 Agent 说明。' })
  }, [askAgent])

  const ctx = useMemo<StudioCtx | null>(() => snap && {
    snap,
    busy: save === 'saving',
    patch: body => run(s => planningApi.patch(s.projectId, { expectedRevision: s.revision, ...body })),
    post: (path, body = {}) => run(s => planningApi.post(s.projectId, path, { expectedRevision: s.revision, ...body })),
    patchArtifact: (artifactId, body) => run(s => planningApi.patchArtifact(s.projectId, artifactId, { expectedRevision: s.revision, ...body })),
    refreshSnapshot: () => {
      if (snapRef.current?.projectId === snap.projectId) void loadSnapshot(snap.projectId, true)
    },
    askAgent: say,
    goto: setView,
    issuesFor: ref => snap.quality.issues.filter(i => i.ref === ref),
    lastFailure: () => failure.current,
  }, [snap, save, run, say, loadSnapshot])

  const switchProject = async (id: string) => {
    if (focus.current.pending) return
    const serial = ++focus.current.serial
    focus.current.pending = true
    try {
      await planningApi.focusProject(id, sessionId)
      if (serial === focus.current.serial) selectProject(id)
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

  const stage = snap.stages.find(s => s.key === view)!
  const index = ORDER.indexOf(view)
  const deliveryBlocked = view === 'delivery' && !snap.quality.hardPass
  const students = snap.requirements.students?.value
  const teachers = snap.requirements.teachers?.value
  const meta = [
    snap.tripDays ? `${snap.tripDays}天${snap.tripDays > 1 ? `${snap.tripDays - 1}晚` : ''}` : '日期待定',
    `${students ?? '—'}名学生 / ${teachers ?? '—'}名教师`,
    snap.persisted ? `第 ${snap.revision} 版` : '尚未保存',
  ]
  const confirm = async () => {
    if (await ctx.post(`stages/${view}/confirm`) && index < ORDER.length - 1) setView(ORDER[index + 1]!)
  }

  return <div className="sp-root">
    <header className="sp-head">
      <div className="sp-head-top">
        <span className="sp-mark" aria-hidden="true">策</span>
        <div className="sp-head-main">
          {projects.length > 1
            ? <select className="sp-project" value={snap.projectId} aria-label="切换项目" onChange={e => void switchProject(e.target.value)}>
                {!projects.some(p => p.projectId === snap.projectId) && <option value={snap.projectId}>{snap.projectName}</option>}
                {projects.map(p => <option key={p.projectId} value={p.projectId}>{p.name}</option>)}
              </select>
            : <h2>{snap.projectName}</h2>}
          <p>{meta.join(' · ')}</p>
        </div>
        <SaveBadge save={save} snap={snap} />
      </div>
      <nav className="sp-stages" aria-label="策划阶段">
        {snap.stages.map((s, i) => <StagePill key={s.key} stage={s} index={i} active={s.key === view} onSelect={() => setView(s.key)} />)}
      </nav>
    </header>

    {notice && <div className={`sp-notice ${notice.tone}`} role={notice.tone === 'error' ? 'alert' : 'status'}>
      {notice.tone !== 'info' && <CircleAlert size={15} />}<span>{notice.text}</span>
      <button type="button" className="sp-link" onClick={() => setNotice(null)}>知道了</button>
    </div>}
    {save === 'offline' && <div className="sp-notice error" role="status"><CloudOff size={15} /><span>连接中断，正在自动重试。恢复前的修改不会保存。</span></div>}
    {stage.draftOnly && stage.status !== 'stale' && <div className="sp-notice" role="status">{stage.note}</div>}
    {stage.status === 'stale' && <div className="sp-notice warn" role="status"><CircleAlert size={15} /><span>「{stage.label}」已过期：{stage.note ?? '上游数据已修改'}。核对后需要重新确认。</span></div>}

    <main className="sp-body">
      {view === 'requirements' && <RequirementsStage ctx={ctx} />}
      {view === 'curriculum' && <CurriculumStage ctx={ctx} />}
      {view === 'resources' && <ResourcesStage ctx={ctx} />}
      {view === 'proposal' && <ProposalStage ctx={ctx} />}
      {view === 'handbook' && <ArtifactsStage ctx={ctx} />}
      {view === 'delivery' && <DeliveryStage ctx={ctx} />}
    </main>

    <footer className="sp-foot">
      <div className="sp-activity" aria-label="最近动态">
        <b>最近动态</b>
        {snap.events.length === 0
          ? <span>还没有保存过。填写或让研学 Agent 填写后，这里会显示每次修改。</span>
          : snap.events.slice(0, 2).map(e => <span key={e.seq}>{e.actor === 'agent' ? '研学 Agent' : '你'}{e.summary} · {timeAgo(e.at)}</span>)}
      </div>
      <div className="sp-foot-actions">
        <button type="button" className="sp-btn" disabled={index === 0} onClick={() => setView(ORDER[index - 1]!)}><ArrowLeft size={14} />上一步</button>
        <span className="sp-grow" />
        {stage.status === 'done'
          ? <>
              <button type="button" className="sp-btn ghost" disabled={ctx.busy} onClick={() => void ctx.post(`stages/${view}/reopen`)}><RotateCcw size={13} />撤回确认</button>
              {index < ORDER.length - 1 && <button type="button" className="sp-btn primary" onClick={() => setView(ORDER[index + 1]!)}>下一步<ArrowRight size={14} /></button>}
            </>
          : <>
              {index < ORDER.length - 1 && <button type="button" className="sp-btn" onClick={() => setView(ORDER[index + 1]!)} title="先看后面的阶段，不算完成本阶段">先看下一步</button>}
              <button type="button" className="sp-btn primary" disabled={ctx.busy || stage.status === 'not_started' || stage.draftOnly || deliveryBlocked}
                title={deliveryBlocked ? '请先处理上方需要处理的问题' : stage.draftOnly ? stage.note ?? '请先登记手册成果' : stage.status === 'not_started' ? '这个阶段还没有内容' : stage.status === 'in_progress' ? (stage.note ?? '还有问题没处理') : undefined}
                onClick={() => void confirm()}><Check size={14} />{stage.status === 'stale' ? '重新确认' : NEXT_LABEL[view]}</button>
            </>}
      </div>
    </footer>
  </div>
}

function StagePill({ stage, index, active, onSelect }: { stage: StageView; index: number; active: boolean; onSelect: () => void }) {
  return <button type="button" className={`sp-stage ${stage.status}${active ? ' active' : ''}`} aria-current={active ? 'step' : undefined}
    title={`${stage.label}：${STATUS_LABEL[stage.status]}${stage.note ? `（${stage.note}）` : ''}`} onClick={onSelect}>
    <span className="sp-stage-no">{String(index + 1).padStart(2, '0')}</span>
    <span className="sp-stage-name">{stage.label}</span>
    <span className="sp-stage-status">{STATUS_LABEL[stage.status]}</span>
  </button>
}

function SaveBadge({ save, snap }: { save: SaveState; snap: Snapshot }) {
  if (save === 'saving') return <span className="sp-save">保存中…</span>
  if (save === 'offline') return <span className="sp-save bad"><CloudOff size={13} />连接中断</span>
  if (save === 'conflict') return <span className="sp-save bad">有修改未保存</span>
  if (!snap.persisted) return <span className="sp-save">尚未保存</span>
  return <span className="sp-save ok"><Check size={13} />已保存 · {snap.updatedBy === 'agent' ? 'Agent ' : ''}{timeAgo(snap.updatedAt)}</span>
}

function Skeleton() {
  return <div className="sp-skeleton" aria-busy="true" aria-label="正在读取策划数据">
    <div style={{ height: 96 }} /><div style={{ height: 44 }} /><div style={{ height: 180 }} /><div style={{ height: 120 }} />
  </div>
}
