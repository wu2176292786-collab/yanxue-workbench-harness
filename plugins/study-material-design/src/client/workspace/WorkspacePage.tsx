import { useState as useInkState } from 'react'
import {CreateProjectModal} from '../pages/Projects.tsx'
import {deskVisible} from '../desk/api.ts'
import {inkEnabled} from '../ink.ts'
import { useDraftReminders } from './DraftReminders.tsx'
/**
 * Mission Control workspace (首页工作台).
 *
 * Reads one aggregate endpoint and renders status, entry points, resumable
 * projects, todos, live agent activity and the project calendar. All deep work
 * routes back into the existing conversation / project / template workspace.
 */
import { useProjectIndex } from '../shell.tsx'
import { ToastHost } from '../pages/kit.tsx'
import { useOverview, usePluginCaps, useStarredProjects } from './data.ts'
import { AgentActivity } from './AgentActivity.tsx'
import { OverviewCards } from './OverviewCards.tsx'
import { ProjectCalendar } from './ProjectCalendar.tsx'
import { QuickActions, type QuickActionKey } from './QuickActions.tsx'
import { RecentProjects } from './RecentProjects.tsx'
import { DataFailure, StaleBanner } from './States.tsx'
import { TodoPanel } from './TodoPanel.tsx'
import { WelcomeBanner } from './WelcomeBanner.tsx'
import { WorkspaceTopBar } from './WorkspaceTopBar.tsx'

interface SessionMeta { title?: string; updatedAt: number; blank: boolean; running: boolean; parentSessionId?: string }
interface SessionList { ids: string[]; byId: Record<string, SessionMeta> }
type SessionListHook = <T>(select: (list: SessionList) => T) => T

export interface WorkspacePageProps {
  useSessionList: SessionListHook
  openProject: (projectId: string, name: string, sessionId?: string) => void
  openSession: (sessionId: string) => void
  newSession: () => void
  startPrompt: (prompt: string) => void
  select: (panelId: string | null) => void
}

const START_PROMPT = '帮我为 12 月 12 日的自然探索活动做一套物料（海报和胸牌）：先问我学校、年级、人数、场地和风格，再列出物料清单与预计费用，我确认后再生成。'

const PROMPTS: Partial<Record<QuickActionKey, string>> = {
  plan: '帮我策划一次研学活动：请先问我学校、年级、人数、主题和日期，再给出活动方案与物料清单。',
  batch: '我要批量生成研学物料：请先读取当前项目的物料清单，再按清单逐项用模板展开提示词并生成图片；生成前先和我确认费用。',
  manual: '请帮我编写本次研学活动的研学手册：先读取项目事实与课程安排，再按手册模板生成。',
}

export function WorkspacePage({ useSessionList, openProject, openSession, newSession, startPrompt, select }: WorkspacePageProps) {
  const overview = useOverview()
  const [creating,setCreating]=useInkState(false)
  const showSection=(id:string)=>{
    const el=document.getElementById(id)
    if(!el)return
    el.tabIndex=-1
    el.focus({preventScroll:true})
    el.scrollIntoView({block:'center',behavior:matchMedia('(prefers-reduced-motion:reduce)').matches?'instant':'smooth'})
  }
  const recent = overview.data?.projects ?? []
  const latestInk = recent.find(p=>p.stage!=='archived' && p.name && p.name!=='新建研学活动' && (p.school || p.activityDate || p.headcount))
    ?? recent.find(p=>p.stage!=='archived' && p.name && p.name!=='新建研学活动') ?? recent.find(p=>p.stage!=='archived')
  const reminders = useDraftReminders()
  const caps = usePluginCaps()
  const { starred, toggle } = useStarredProjects()
  const { sessionsOf } = useProjectIndex(useSessionList, true)
  const sessions = useSessionList(list => list)
  const runningCount = sessions.ids.filter(id => {
    const meta = sessions.byId[id]
    return meta !== undefined && meta.running && !meta.parentSessionId && !meta.blank
  }).length

  const openConversation = (sessionId: string) => { select(null); openSession(sessionId) }
  const openWithSession = (projectId: string, name: string) => openProject(projectId, name, sessionsOf(projectId)[0])
  const hardFailure = overview.data === null && (overview.status === 'error' || overview.status === 'forbidden' || overview.status === 'expired')

  const onQuick = (key: QuickActionKey) => {
    if(inkEnabled&&key==='design'){
      const signal=AbortSignal.timeout(5000)
      void deskVisible(signal).then(ok=>select(ok?'study-material-studio':'study-templates'),()=>select('study-templates'))
      return
    }
    if(inkEnabled&&key==='schedule'){showSection('ws-cal-title');return}
    if (key === 'design') { select('study-templates'); return }
    if (key === 'schedule') return
    const prompt = PROMPTS[key]
    if (prompt) startPrompt(prompt)
  }

  return <div className="study-page-host ws-host" data-study-pages="" data-study-page="workspace">
    <div className="ws-shell">
      {creating&&<CreateProjectModal onClose={()=>setCreating(false)} onCreated={p=>{setCreating(false);overview.reload();openWithSession(p.projectId,p.name)}}/>}
      <WorkspaceTopBar onCreate={()=>setCreating(true)} projects={overview.data?.projects} openProject={openWithSession} openTeam={()=>select('study-team')} messages={reminders.count} showMessages={reminders.showMessages} />
      {reminders.dialog}

      <StaleBanner status={overview.status} lastSuccessAt={overview.lastSuccessAt} onRetry={overview.reload} />
      {hardFailure && <DataFailure status={overview.status} message={overview.error} onRetry={overview.reload} />}

      <div className="ws-grid">
        <main className="ws-main">
          {inkEnabled?<section className="ws-welcome">
 <div className="ws-welcome-copy"><span className="ws-kicker">{latestInk?"最近项目":"研学活动"}</span><h1>{latestInk?.name||'开始新的研学活动'}</h1>
 <p className="meta27">{[latestInk?.school,latestInk?.activityDate,latestInk?.headcount?latestInk.headcount+" 名学生":null].filter(Boolean).map((text,i)=><span key={i}>{text}</span>)}</p>
 <div className="hero27actions">{latestInk?.projectId&&<button className="mainBtn" onClick={()=>openWithSession(latestInk.projectId,latestInk.name)}>{({plan:'继续策划',material:'继续设计',executing:'查看执行',done:'查看项目',archived:'查看项目'})[latestInk.stage] || '继续工作'} →</button>}
 {!latestInk?.projectId&&<button className="ws-btn" onClick={()=>setCreating(true)}>新建活动</button>}
 <button className="ws-btn" onClick={()=>showSection('ws-agent-title')}>执行进度</button>{caps.templates&&<button className="ws-btn" onClick={()=>select("study-templates")}>模板中心</button>}</div></div></section>:<WelcomeBanner onStart={() => startPrompt(START_PROMPT)} />}
          <OverviewCards state={overview} runningCount={runningCount} />
          <QuickActions caps={caps} onAction={onQuick} />
          <RecentProjects
            state={overview}
            sessionsOf={sessionsOf}
            onOpenProject={openProject}
            onAllProjects={() => select('study-projects')}
            onStartConversation={() => newSession()}
            starred={starred}
            onToggleStar={toggle}
          />
        </main>
        <aside className="ws-side" aria-label="动态与日程">
          <TodoPanel
            reminders={reminders}
            status={overview.status}
            todos={overview.data?.todos ?? null}
            sessionsOf={sessionsOf}
            onOpenProject={openProject}
            onAllProjects={() => select('study-projects')}
            onStartConversation={() => newSession()}
          />
          <AgentActivity useSessionList={useSessionList} onOpenSession={openConversation} />
          <ProjectCalendar
            status={overview.status}
            items={overview.data?.schedule.items ?? null}
            onOpenProject={openWithSession}
          />
        </aside>
      </div>

      {!inkEnabled&&<footer className="ws-foot">
        <span>{overview.data?.dataNote ?? '统计只来自你的项目与物料状态；没有数据来源的模块会明确留空。'}</span>
        {overview.lastSuccessAt !== null && <span className="ws-foot-time">每 30 秒刷新 · 最近刷新 {new Date(overview.lastSuccessAt).toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit' })}</span>}
      </footer>}
    </div>
    <ToastHost />
  </div>
}
