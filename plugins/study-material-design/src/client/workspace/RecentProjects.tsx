import { useState } from 'react'
import { AlertTriangle, ChevronRight, Star } from 'lucide-react'
import { ProjectCover } from './art.tsx'
import {inkEnabled} from '../ink.ts'
import { dateRange, progressOf, STAGE_LABEL } from './data.ts'
import { EmptyState, ListSkeleton } from './States.tsx'
import type { OverviewState, WorkspaceProjectRow } from './types.ts'

type TabKey = 'mine' | 'team' | 'starred'

const TABS: { key: TabKey; label: string }[] = [
  { key: 'mine', label: '我负责' },
  { key: 'team', label: '团队项目' },
  { key: 'starred', label: '星标项目' },
]

interface Props {
  state: OverviewState
  sessionsOf: (projectId: string) => string[]
  onOpenProject: (projectId: string, name: string, sessionId?: string) => void
  onAllProjects: () => void
  onStartConversation: () => void
  starred: Set<string>
  onToggleStar: (projectId: string) => void
}

function ProjectRow({ project, sessionId, starred, onStar, onOpen }: {
  project: WorkspaceProjectRow
  sessionId?: string
  starred: boolean
  onStar: () => void
  onOpen: () => void
}) {
  const counts = project.materialCounts
  const pct = progressOf(counts)
  const done = project.stage === 'done'
  const archived = project.stage === 'archived'
  const statusLabel = done ? '已完成' : archived ? '已归档' : project.stage === 'executing' ? '执行中' : '进行中'
  const statusTone = done ? 'done' : archived ? 'muted' : 'active'
  return <div
    className="ws-proj" data-stage={project.stage}
    role="button"
    tabIndex={0}
    title={sessionId ? '打开项目并恢复最近对话' : '打开项目'}
    aria-label={`打开项目：${project.name}`}
    onClick={onOpen}
    onKeyDown={event => { if (event.target === event.currentTarget && (event.key === 'Enter' || event.key === ' ')) { event.preventDefault(); onOpen() } }}
  >
    <button
      type="button"
      className={`ws-star${starred ? ' is-on' : ''}`}
      aria-pressed={starred}
      aria-label={starred ? '取消星标' : '加星标'}
      title={starred ? '取消星标' : '加星标'}
      onClick={event => { event.stopPropagation(); onStar() }}
    >
      <Star size={16} fill={starred ? 'currentColor' : 'none'} aria-hidden />
    </button>
    {inkEnabled?<i aria-hidden="true" className="ws-ink-spirit"/>:<ProjectCover projectId={project.projectId} />}
    <div className="ws-proj-main">
      <div className="ws-proj-title">
        <b title={project.name}>{project.name}</b>
      </div>
      <div className="ws-proj-meta">
        <span className={`ws-stage st-${project.stage}`}>{STAGE_LABEL[project.stage]}</span>
        {project.theme && project.theme !== project.name && <span className="ws-chip">{project.theme}</span>}
        <span className="ws-proj-sep" aria-hidden>·</span>
        <span className="ws-proj-date" title={project.dateAssumedYear ? '活动日期原文未注明年份，按今年显示' : project.activityDate ?? '未填写活动日期'}>
          {dateRange(project.activityStart, project.activityEnd)}
          {project.dateAssumedYear ? '（年份未注明）' : ''}
        </span>
        {pct === null
          ? <span className="ws-proj-empty">物料清单待确认</span>
          : <span className="ws-progress" aria-label={`物料完成 ${counts.done} / ${counts.total}`}>
            <span className="ws-progress-track"><span className={`ws-progress-fill${pct === 100 ? ' is-done' : ''}`} style={{ width: `${pct}%` }} /></span>
            <em>{counts.done}/{counts.total}</em>
          </span>}
        {inkEnabled&&project.school&&<span className="ws-school">{project.school}</span>}
        {!inkEnabled&&<span className="ws-members" title="成员数据尚未接入，这里只代表当前本机账号">
          <i aria-hidden>研</i><span>本机</span>
        </span>}
      </div>
    </div>
    <div className="ws-proj-right">
      <span className={`ws-status tone-${statusTone}`}>{statusLabel}</span>
      <button
        type="button"
        className={`ws-btn ${done ? 'ws-btn-primary' : archived ? 'ws-btn-ghost' : 'ws-btn-primary'}`}
        onClick={event => { event.stopPropagation(); onOpen() }}
      >
        {done ? '查看成果' : archived ? '查看项目' : '继续工作'}
      </button>
    </div>
  </div>
}

export function RecentProjects({ state, sessionsOf, onOpenProject, onAllProjects, onStartConversation, starred, onToggleStar }: Props) {
  const [tab, setTab] = useState<TabKey>('mine')
  const data = state.data
  const projects = data?.projects ?? []
  const loading = !data && (state.status === 'loading' || state.status === 'offline' || state.status === 'stale')
  const failed = !data && (state.status === 'error' || state.status === 'forbidden' || state.status === 'expired')
  const sorted = [...projects].sort((a, b) => b.updatedAt - a.updatedAt)
  const visible = tab === 'starred' ? sorted.filter(p => starred.has(p.projectId)) : tab === 'mine' ? sorted : []
  const rows = inkEnabled ? visible : visible.slice(0, 6)

  return <section className="ws-section ws-card" aria-labelledby="ws-recent-title">
    <header className="ws-section-head ws-recent-head">
      <h2 id="ws-recent-title">{inkEnabled?'最近项目':'继续工作'}</h2>
      <div className="ws-tabs" role="tablist" aria-label="项目范围">
        {TABS.map(item => <button
          key={item.key}
          type="button"
          role="tab"
          aria-selected={tab === item.key}
          className="ws-tab"
          onClick={() => setTab(item.key)}
        >{item.label}{item.key === 'starred' && starred.size > 0 && <b>{starred.size}</b>}</button>)}
      </div>
      <button type="button" className="ws-link" onClick={onAllProjects}>全部项目 <ChevronRight size={13} aria-hidden /></button>
    </header>

    {loading && <ListSkeleton rows={3} />}
    {failed && <EmptyState
      icon={<AlertTriangle size={18} aria-hidden />}
      title="项目暂时读不到"
      description={state.error || '工作台数据服务当前不可用，恢复连接后会自动刷新。'}
    />}
    {!loading && !failed && tab === 'team' && <EmptyState
      icon={<span className="ws-empty-glyph" aria-hidden>团</span>}
      title="团队项目还没有数据来源"
      description="团队协作与成员数据尚未接入；接入前这里不会展示任何虚构项目。"
    />}
    {!loading && !failed && tab !== 'team' && rows.length === 0 && (tab === 'starred'
      ? <EmptyState
        icon={<Star size={18} aria-hidden />}
        title="还没有星标项目"
        description="在「我负责」里点项目左侧的星标，就能把常用项目固定到这里。"
      />
      : <EmptyState
        icon={<span className="ws-empty-glyph" aria-hidden>研</span>}
        title="还没有项目"
        description="把策划方案发给研学 Agent，确认后项目会出现在这里。"
        action={<button type="button" className="ws-btn ws-btn-primary" onClick={onStartConversation}>去对话发起项目</button>}
      />)}
    {!loading && !failed && rows.length > 0 && <div key={tab} className="ws-proj-list" role="region" aria-label="项目记录" tabIndex={0}>
      {rows.map(project => <ProjectRow
        key={project.projectId}
        project={project}
        sessionId={sessionsOf(project.projectId)[0]}
        starred={starred.has(project.projectId)}
        onStar={() => onToggleStar(project.projectId)}
        onOpen={() => onOpenProject(project.projectId, project.name, sessionsOf(project.projectId)[0])}
      />)}
    </div>}
    {!loading && !failed && visible.length > rows.length && <p className="ws-list-more">还有 {visible.length - rows.length} 个项目，去「全部项目」查看。</p>}
  </section>
}
