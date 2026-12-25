/** 02 课程规划：按天的时间轴，课程卡片可编辑。时间冲突、超出天数由服务端确定性检查并标在条目上。 */
import { ShareControls, SharedDraftCard } from './DraftSharing.tsx'
import type { SharedSummary } from '../api.ts'
import { CourseSuggestions } from './CourseSuggestions.tsx'
import { useEffect, useState } from 'react'
import { Clock, MapPin, Plus, Sparkles } from 'lucide-react'
import { errText, planningApi, type CourseDraft, type ItineraryItem } from '../api.ts'
import { TransferCard, GroupEditor } from './Transfer.tsx'
import { KIND_LABEL, KIND_OPTIONS } from '../format.ts'
import { Chip, EditForm, Empty, IssueNotes, SectionHead, type FormField } from '../parts.tsx'
import type { DraftTarget, StudioCtx } from '../Studio.tsx'

const FIELDS: FormField[] = [
  { key: 'title', label: '名称', type: 'text', required: true, wide: true },
  { key: 'startAt', label: '开始', type: 'time', required: true },
  { key: 'endAt', label: '结束', type: 'time', required: true },
  { key: 'kind', label: '类型', type: 'select', options: KIND_OPTIONS },
  { key: 'location', label: '地点', type: 'text' },
  { key: 'objective', label: '学习目标', type: 'textarea', wide: true },
  { key: 'activity', label: '教学活动', type: 'textarea', wide: true },
  { key: 'assessment', label: '学习评价', type: 'textarea', wide: true },
  { key: 'resourceNeeds', label: '所需资源', type: 'text', wide: true },
  { key: 'risk', label: '风险提示', type: 'text', wide: true, hint: '场馆开放时间等外部信息没有核实前，请写明「待核实」' },
]
const TEXT_KEYS = ['title', 'startAt', 'endAt', 'kind', 'location', 'objective', 'activity', 'assessment', 'resourceNeeds', 'risk'] as const

const dayLabel = (startDate: unknown, day: number): string => {
  if (typeof startDate !== 'string') return ''
  const date = new Date(Date.parse(`${startDate}T00:00:00Z`) + (day - 1) * 86_400_000)
  return `${date.getUTCMonth() + 1}月${date.getUTCDate()}日 周${'日一二三四五六'[date.getUTCDay()]}`
}

export function CurriculumStage({ ctx, target }: { ctx: StudioCtx; target?: DraftTarget }) {
  const { snap } = ctx
  /** 正在编辑的条目编号，或 `new:<天>`。 */
  const [editing, setEditing] = useState<string | null>(null)
  const [loaded, setLoaded] = useState(false)
  const [drafts, setDrafts] = useState<CourseDraft[]>([])
  const [shared, setShared] = useState<SharedSummary[]>([])
  const [canShare, setCanShare] = useState(false)
  const [resume, setResume] = useState<CourseDraft | null>(null)
  const [expanded, setExpanded] = useState('')
  const [notice, setNotice] = useState('')
  const [working, setWorking] = useState(false)
  const [basis, setBasis] = useState(snap.revision)
  const begin = (key: string) => { setBasis(snap.revision); setEditing(key); setResume(null) }
  const project = snap.projectId
  useEffect(() => {
    if (target?.kind === 'suggestion') return
    let live = true
    void planningApi.drafts(project).then(result => {
      if (!live) return
      setDrafts(list => list.length ? list : result.drafts)
      setLoaded(true)
      if (target) return
      setShared(result.shared ?? [])
      setCanShare(result.canShare)
    })
      .catch(() => { if (live) setNotice('未能读取私有草稿，请检查登录和项目权限。') })
    return () => { live = false }
  }, [project, target])
  useEffect(() => {
    if (!drafts.length && !resume) return
    const deadline = Math.min(resume?.expiresAt ?? Infinity, ...drafts.map(d => d.expiresAt))
    let timer: ReturnType<typeof setTimeout>
    const expire = () => {
      clearTimeout(timer)
      const now = Date.now()
      if (deadline > now) {
        timer = setTimeout(expire, deadline - now)
        return
      }
      setDrafts(list => list.filter(d => d.expiresAt > now))
      setResume(current => current && current.expiresAt > now ? current : null)
      setExpanded(id => drafts.some(d => d.taskId === id && d.expiresAt > now) ? id : '')
      setNotice('有未完成的草稿已到期，已保存的课程和修改记录仍可查看。')
    }
    expire()
    document.addEventListener('visibilitychange', expire)
    return () => { clearTimeout(timer); document.removeEventListener('visibilitychange', expire) }
  }, [drafts, resume])
  const days = Math.max(snap.tripDays ?? 0, ...snap.itinerary.map(i => i.day), 1)
  const startDate = snap.requirements.startDate?.value
  const keep = (day: number, itemId?: string) => async (values: Record<string, string>) => {
    if (!ctx.isCurrent()) return false
    setWorking(true)
    setNotice('')
    try {
      const { draft } = await planningApi.keepDraft(project, { day, itemId, values, baseRevision: basis,
        taskId: resume?.taskId, version: resume?.version })
      if (!ctx.isCurrent()) return false
      setDrafts(list => [draft, ...list.filter(d => d.taskId !== draft.taskId)])
      return true
    } catch (e) { setNotice(errText(e)); return false }
    finally { setWorking(false) }
  }
  const check = async (draft: CourseDraft) => {
    const { drafts: fresh } = await planningApi.drafts(project)
    if (!ctx.isCurrent()) throw new ChangedDraft('项目已切换。')
    setDrafts(fresh)
    const current = fresh.find(d => d.taskId === draft.taskId)
    if (!current || current.expiresAt <= Date.now() || current.version !== draft.version) throw new ChangedDraft('草稿已变更或失效，请重新核对。')
    return current
  }
  const discard = async (draft: CourseDraft) => {
    await planningApi.discardDraft(project, draft)
    if (!ctx.isCurrent()) return
    setDrafts(list => list.filter(d => d.taskId !== draft.taskId))
  }
  const action = async (draft: CourseDraft, mode: Action) => {
    if (!ctx.isCurrent()) return false
    setWorking(true)
    setNotice('')
    setExpanded('')
    try {
      if (mode === 'discard') return await discard(draft)
      const current = mode === 'rebase' ? (await planningApi.rebaseDraft(project, draft, snap.revision)).draft : await check(draft)
      if (!ctx.isCurrent() || current.expiresAt <= Date.now()) return
      if (mode === 'rebase') setDrafts(list => list.map(d => d.taskId === current.taskId ? current : d))
      if (mode === 'diff') return setExpanded(expanded === current.taskId ? '' : current.taskId)
      setBasis(current.baseRevision)
      setResume(current)
    } catch (e) {
      setNotice(errText(e))
      if (!(e instanceof ChangedDraft) && ctx.isCurrent()) {
        setDrafts([])
        ctx.refreshSnapshot()
        try { const result = await planningApi.drafts(project); if (ctx.isCurrent()) setDrafts(result.drafts) } catch { /* 无权时保持隐藏 */ }
      }
    }
    finally { setWorking(false) }
  }
  const save = (day: number, itemId?: string) => async (values: Record<string, string>) => {
    if (!ctx.isCurrent()) return false
    setWorking(true)
    setNotice('')
    try {
      if (resume) {
        if (resume.expiresAt <= Date.now()) throw new ChangedDraft('草稿已到期。')
        const ok = await ctx.post('course-drafts/save', {
          taskId: resume.taskId, version: resume.version, expectedRevision: basis, values,
        })
        if (!ctx.isCurrent()) return false
        if (ok) setDrafts(list => list.filter(d => d.taskId !== resume.taskId))
        else if (['draft_unavailable', 'draft_conflict', 'forbidden', 'not_found'].includes(ctx.lastFailure()?.code ?? '')) {
          setResume(null)
          setDrafts([])
          const fresh = await planningApi.drafts(project)
          if (ctx.isCurrent()) setDrafts(fresh.drafts)
        }
        return ok
      }
      return await ctx.patch({
        expectedRevision: basis,
        itinerary: { upsert: [{ ...(itemId ? { itemId } : {}), day, ...Object.fromEntries(TEXT_KEYS.map(key => [key, values[key]?.trim() ? values[key]!.trim() : null])) }] },
      })
    } catch (e) { setNotice(errText(e)); setResume(null); setDrafts([]); return false }
    finally { setWorking(false) }
  }
  const busy = working || ctx.busy
  const ask = () => ctx.askAgent(`请按策划工作台里项目 ${snap.projectId} 已有的需求，起草一份${snap.tripDays ? ` ${snap.tripDays} 天的` : ''}课程行程填进策划工作台：按天按时段安排课程、交通和用餐，每门课程写学习目标、教学活动和学习评价。场馆开放时间等没有核实的信息请在风险提示里写明待核实。`)
  const general = snap.quality.issues.filter(i => i.stage === 'curriculum' && i.ref === null)

  const visible = target ? drafts.filter(d => d.taskId === target.taskId && d.expiresAt === target.expiresAt) : drafts
  return <section>
    {!target && <SectionHead title="课程规划" sub={snap.tripDays ? `活动共 ${snap.tripDays} 天。时间重叠和排到活动天数之外的条目会被标出来。` : '还没有起止日期，先按天排；补上日期后会核对天数。'}
      right={<button type="button" className="sp-btn" onClick={ask}><Sparkles size={14} />请 Agent 起草行程</button>} />}
    {notice && <div className="sp-callout warn" role="alert">{notice}</div>}
    {target && loaded && !visible.length && <p role="status">提醒已失效，草稿已变更或已处理。</p>}
    {target?.kind !== 'course' && <CourseSuggestions key={project} ctx={ctx} canShare={canShare} target={target} disabled={busy || !!resume || !!editing} />}
    {shared.map(d => <SharedDraftCard key={d.taskId} project={project} summary={d} fields={FIELDS} />)}
    {visible.map(d => <DraftCard key={d.taskId} draft={d} busy={busy || !!resume || !!editing}
      revision={snap.revision} item={snap.itinerary.find(i => i.itemId === d.itemId)} expanded={expanded === d.taskId} onAction={mode => void action(d, mode)}>
      {canShare && <ShareControls key={d.version} project={project} draft={d} disabled={busy || !!resume || !!editing}
        onChange={updated => setDrafts(list => list.map(item => item.taskId === updated.taskId ? updated : item))} />}
    </DraftCard>)}
    {resume && resume.expiresAt > Date.now() && <EditForm title={`继续处理第 ${resume.day} 天课程（依据第 ${basis} 版）`} fields={FIELDS} busy={busy}
      initial={resume.values} onSave={save(resume.day, resume.itemId ?? undefined)}
      onKeep={keep(resume.day, resume.itemId ?? undefined)} onCancel={() => setResume(null)} />}
    {!target && <>
    {general.map(i => <div key={i.id} className={`sp-callout ${i.severity === 'blocker' ? 'warn' : ''}`}>{i.message}</div>)}
    {Array.from({ length: days }, (_, index) => index + 1).map(day => {
      const items = snap.itinerary.filter(i => i.day === day)
      const over = snap.tripDays !== null && day > snap.tripDays
      return <div key={day} className={`sp-card sp-day${over ? ' over' : ''}`}>
        <div className="sp-day-head">
          <h4>第 {day} 天 <small>{over ? '超出活动天数' : dayLabel(startDate, day)}</small></h4>
          <button type="button" className="sp-btn small" disabled={!!resume || busy} onClick={() => begin(`new:${day}`)}><Plus size={13} />添加</button>
        </div>
        {items.length === 0 && editing !== `new:${day}` && <p className="sp-muted">这一天还没有安排。</p>}
        <ol className="sp-timeline">
          {items.map(item => editing === item.itemId
            ? <li key={item.itemId}><EditForm title={`编辑「${item.title}」`} fields={FIELDS} busy={busy} initial={toForm(item)} onKeep={item.kind === 'course' ? keep(day, item.itemId) : undefined}
                onSave={save(day, item.itemId)} onCancel={() => setEditing(null)} onDelete={() => ctx.patch({ itinerary: { remove: [item.itemId] } })} /></li>
            : <li key={item.itemId}><ItemCard item={item} ctx={ctx} onEdit={() => begin(item.itemId)} disabled={!!resume || busy} /></li>)}
        </ol>
        {editing === `new:${day}` && <EditForm title={`第 ${day} 天新增安排`} fields={FIELDS} busy={busy} onKeep={keep(day)}
          initial={{ title: '', startAt: nextStart(items), endAt: '', kind: 'course' }} onSave={save(day)} onCancel={() => setEditing(null)} />}
      </div>
    })}
    {snap.itinerary.length === 0 && editing === null && <Empty
      title={snap.stages.find(s => s.key === 'requirements')?.status === 'done' ? '需求已确认存好，这一步排每天的课程' : '还没有课程行程'}>
      {snap.stages.find(s => s.key === 'requirements')?.status === 'done'
        ? '你确认过的需求都在「需求采集」里存着，随时点上面的阶段标签回去看。这里点某一天的「添加」手动排，或者请研学 Agent 按需求起草一版，再在这里调整。'
        : '点某一天的「添加」手动排，或者请研学 Agent 按需求起草一版，再在这里调整。'}
    </Empty>}
    </>}
  </section>
}

const toForm = (item: ItineraryItem): Record<string, string> => Object.fromEntries(TEXT_KEYS.map(key => [key, item[key] ?? '']))
/** 新增时默认接在当天最后一项之后。 */
const nextStart = (items: ItineraryItem[]) => items.length ? items[items.length - 1]!.endAt : '09:00'

const protectedFields = [{ key: 'day', label: '活动日' }, ...FIELDS.filter(f => f.key !== 'kind')]

function CourseProtection({ item }: { item: ItineraryItem }) {
  const manual = protectedFields.filter(f => item.fieldSources?.[f.key] === 'user')
  const unknown = protectedFields.filter(f => !item.fieldSources?.[f.key])
  return <details className="sp-muted">
    <summary>专家修改前需确认{manual.length ? ` · 人工修改 ${manual.length} 项` : ''}{unknown.length ? ` · 来源不明 ${unknown.length} 项` : ''}</summary>
    {manual.length > 0 && <p>人工修改过的字段有{manual.map(f => f.label).join('、')}。</p>}
    {unknown.length > 0 && <p>来源不明的字段有{unknown.map(f => f.label).join('、')}。</p>}
    <p>调整活动日、起止时间、时长、地点、所需资源、名称或风险提示，都需先由你确认。</p>
  </details>
}

function ItemCard({ item, ctx, onEdit, disabled }: { disabled: boolean; item: ItineraryItem; ctx: StudioCtx; onEdit: () => void }) {
  const issues = ctx.issuesFor(item.itemId)
  return <article className={`sp-item${issues.some(i => i.severity === 'blocker') ? ' bad' : ''}`}>
    <div className="sp-item-time"><Clock size={12} />{item.startAt}–{item.endAt}</div>
    <div className="sp-item-main">
      <div className="sp-item-title">
        <Chip tone={item.kind === 'course' ? 'blue' : 'gray'}>{KIND_LABEL[item.kind]}</Chip>
        <b>{item.title}</b>
        {item.source === 'agent' && <Chip tone="gray" title="由研学 Agent 起草">Agent 起草</Chip>}
      </div>
      {item.location && <p className="sp-muted"><MapPin size={12} />{item.location}</p>}
      {item.objective && <p><span className="sp-k">目标</span>{item.objective}</p>}
      {item.activity && <p><span className="sp-k">活动</span>{item.activity}</p>}
      {item.assessment && <p><span className="sp-k">评价</span>{item.assessment}</p>}
      {item.resourceNeeds && <p><span className="sp-k">资源</span>{item.resourceNeeds}</p>}
      {item.risk && <p><span className="sp-k">风险</span>{item.risk}</p>}
      {item.kind === 'course' && <CourseLockControls ctx={ctx} itemId={item.itemId} />}
      {item.kind === 'course' && <CourseProtection item={item} />}
      <IssueNotes issues={issues} />
      {item.kind === 'course' && <PrerequisiteEditor item={item} ctx={ctx} disabled={disabled} />}
      <GroupEditor item={item} ctx={ctx} disabled={disabled} />
      {ctx.snap.venues?.filter(v => v.itemId === item.itemId).map(v => {
        const status = !v.attending || !v.capacity ? '容量待核实' : v.attending > v.capacity ? '容量不足'
          : v.conflictingLimits ? '容量依据不一致，请核实' : '容量满足'
        return <div key={v.name + v.startAt} className="sp-callout">
          <b>{v.name} · {v.date || '日期待核实'} {v.startAt}–{v.endAt}</b>
          <p>{v.attending ? `同时入场${v.incomplete ? '至少' : ''} ${v.attending} 人` : '入场人数待核实'}
            {' · '}{status}{v.capacity && `（${v.conflictingLimits ? '较低上限' : '上限'} ${v.capacity} 人）`}
            {v.attending && v.capacity && v.attending > v.capacity ? `，超出${v.incomplete ? '至少' : ''} ${v.attending - v.capacity} 人` : null}
            {' · '}{v.availability === 'confirmed' ? '档期已确认' : v.availability === 'unavailable' ? '档期不可用' : '档期待核实'}</p>
          <p>{v.reason || v.basis}</p>
          <button type="button" className="sp-btn small" disabled={disabled} onClick={() => ctx.goto('resources')}>核对场馆</button>
        </div>
      })}
      {ctx.snap.transfers?.filter(leg => leg.toId === item.itemId).map(leg =>
        <TransferCard key={leg.fromId} leg={leg} ctx={ctx} disabled={disabled} />)}
    </div>
    <button type="button" className="sp-btn small" disabled={disabled} onClick={onEdit}>编辑</button>
  </article>
}

class ChangedDraft extends Error {}

type Action = 'resume' | 'diff' | 'discard' | 'rebase'
export function DraftCard({ draft, expanded, busy, onAction, children, item, revision }: {
  item?: ItineraryItem; revision?: number
  children?: React.ReactNode
  draft: CourseDraft; expanded: boolean; busy: boolean; onAction: (action: Action) => void
}) {
  if (draft.expiresAt <= Date.now()) return null
  const stale = revision !== undefined && draft.baseRevision !== revision
  const unavailable = draft.itemId && (item?.kind !== 'course' || item.day !== draft.day)
  const latest = item ? toForm(item) : {}
  const differences = FIELDS.filter(({ key }) => draft.original[key] !== draft.values[key] ||
    (stale && (latest[key] ?? '') !== (draft.original[key] ?? '')))
  const conflict = unavailable || differences.some(({ key }) => draft.values[key] !== draft.original[key] &&
    (latest[key] ?? '') !== (draft.original[key] ?? ''))
  return <article className="sp-card">
    <b>第 {draft.day} 天 · {draft.values.title || '未命名课程'} · {draft.shares?.length ? '已分享草稿' : '私有草稿'}</b>
    <p className="sp-muted">最后编辑后保留七天，{new Date(draft.expiresAt).toLocaleString('zh-CN')} 到期</p>
    {stale && <p>草稿依据第 {draft.baseRevision} 版，项目已更新至第 {revision} 版。请先查看差异。</p>}
    {expanded && differences.map(({ key, label }) =>
      <p key={key}><b>{label}</b>　原值 {draft.original[key] || '空'}
        {stale && <>　当前值 {latest[key] || '空'}</>}　草稿 {draft.values[key] || '空'}</p>)}
    {stale ? expanded && (conflict
      ? <p role="alert">{unavailable ? '原课程已删除、改期或改为其他行程。' : '同一字段已被修改。'}请对照最新课程另行编辑。</p>
      : <button type="button" className="sp-btn primary" disabled={busy} onClick={() => onAction('rebase')}>确认合并到第 {revision} 版草稿并继续处理</button>)
      : <button type="button" className="sp-btn primary" disabled={busy} onClick={() => onAction('resume')}>继续处理</button>}
    <button type="button" className="sp-btn" disabled={busy} onClick={() => onAction('diff')}>{expanded ? '收起差异' : '查看差异'}</button>
    <button type="button" className="sp-btn danger" disabled={busy} onClick={() => onAction('discard')}>放弃草稿</button>
    {children}
  </article>
}

const lockActions = { lock: '锁定整课', request: '申请解锁', reject: '拒绝申请', unlock: '解除锁定' }
const lockStates = { locked: '整课已锁定', pending: '解锁申请待处理', rejected: '申请已拒绝，整课仍锁定', unlocked: '整课已解锁' }

function CourseLockControls({ ctx, itemId }: { ctx: StudioCtx; itemId: string }) {
  const lock = ctx.snap.courseLocks?.[itemId]
  if (!lock) return null
  const pending = lock.status === 'pending'
  const history = lock.history ?? []
  const button = (action: keyof typeof lockActions, label = lockActions[action]) =>
    <button type="button" className="sp-btn small" disabled={ctx.busy}
      onClick={() => void ctx.post('course-lock', { itemId, action })}>{label}</button>
  return <div>
    {(lock.status !== 'unlocked' || history.length > 0) && <p><b>{lockStates[lock.status]}</b>
      {lock.status !== 'unlocked' && ' · 专家不能修改此课。解锁后仍保留字段保护，草稿需另行提交。'}</p>}
    {lock.canLock && button('lock')}
    {lock.canUnlock && button('unlock', pending ? '同意解锁' : '解除锁定')}
    {lock.canUnlock && pending && button('reject')}
    {history.length > 0 && <details className="sp-muted">
      <summary>锁定记录</summary>
      {history.slice().reverse().map((e, i) => <p key={i}>
        {new Date(e.at).toLocaleString('zh-CN')} · {e.actor === 'agent' ? '专家' : '用户'}（{e.by}）· {lockActions[e.action]}
      </p>)}
    </details>}
  </div>
}

function PrerequisiteEditor({ item, ctx, disabled }: { item: ItineraryItem; ctx: StudioCtx; disabled: boolean }) {
  const [revision, setRevision] = useState<number | null>(null)
  const rule = item.prerequisite
  const courses = ctx.snap.itinerary.filter(i => i.kind === 'course' && i.itemId !== item.itemId)
  const prior = courses.find(i => i.itemId === rule?.courseId)
  if (revision === null) return <>
    {rule && <p>先修课 · {prior?.title ?? '未关联'} · {rule.status === 'verified' ? '要求已核实' : '待核实'} · {rule.basis}</p>}
    <button type="button" className="sp-btn small" disabled={disabled} onClick={() => setRevision(ctx.snap.revision)}>
      {rule ? '核对先修' : '设置先修'}
    </button>
  </>
  return <EditForm title={`核对「${item.title}」的先修要求`} busy={disabled} onCancel={() => setRevision(null)}
    fields={[
      { key: 'courseId', label: '先修课程', type: 'select', wide: true, options: [
        { value: '', label: '尚未安排或关联' },
        ...courses.map(i => ({ value: i.itemId, label: `第 ${i.day} 天 ${i.startAt}–${i.endAt} · ${i.title}` })),
      ] },
      { key: 'status', label: '核实状态', type: 'select', wide: true, options: [
        { value: 'pending', label: '待核实' }, { value: 'verified', label: '已核实，必须先完成' },
        { value: 'none', label: '无先修要求（清除记录）' },
      ] },
      { key: 'basis', label: '先修要求及依据', type: 'text', wide: true, hint: '有先修要求时请填写课程名称和依据，如校方要求先完成安全讲解。请勿填写联系方式。' },
    ]}
    initial={{ courseId: prior?.itemId ?? '', status: rule?.status ?? 'pending', basis: rule?.basis ?? '' }}
    onSave={v => ctx.patch({ expectedRevision: revision, itinerary: { upsert: [{
      itemId: item.itemId, prerequisite: v.status === 'none' ? null : { ...v, courseId: v.courseId || null },
    }] } })} />
}
