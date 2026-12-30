import { ReminderList, type useDraftReminders } from './DraftReminders.tsx'
import { AlertTriangle, ChevronRight, ClipboardCheck } from 'lucide-react'
import { EmptyState, ListSkeleton } from './States.tsx'
import type { LoadStatus, WorkspaceTodoRow } from './types.ts'

const ACTION_LABEL: Record<WorkspaceTodoRow['kind'], string> = {
  方案确认: '核对方案',
  清单确认: '确认清单',
  审核: '去审核',
  交付: '查看成果',
  需求补充: '去补充',
  成本核对: '去核对',
  资源确认: '去确认',
  成果复核: '去复核',
  可导出: '去导出',
}

const KIND_TONE: Record<WorkspaceTodoRow['kind'], string> = {
  方案确认: 'blue',
  清单确认: 'amber',
  审核: 'red',
  交付: 'green',
  需求补充: 'red',
  成本核对: 'amber',
  资源确认: 'amber',
  成果复核: 'red',
  可导出: 'green',
}

interface Props {
  reminders: ReturnType<typeof useDraftReminders>
  status: LoadStatus
  todos: WorkspaceTodoRow[] | null
  sessionsOf: (projectId: string) => string[]
  onOpenProject: (projectId: string, name: string, sessionId?: string) => void
  onAllProjects: () => void
  onStartConversation: () => void
}

export function TodoPanel({ reminders, status, todos, sessionsOf, onOpenProject, onAllProjects, onStartConversation }: Props) {
  const loading = status === 'loading' || (todos === null && status !== 'error' && status !== 'forbidden' && status !== 'expired')
  const failed = todos === null && (status === 'error' || status === 'forbidden' || status === 'expired')
  const rows = (todos ?? []).slice(0, 5)
  return <section className="ws-card ws-panel" aria-labelledby="ws-todo-title">
    <header className="ws-panel-head">
      <span className="ws-panel-ic tone-blue" aria-hidden><ClipboardCheck size={17} /></span>
      <h2 id="ws-todo-title">今日待办</h2>
      {todos !== null && <b className="ws-count">{todos.length + reminders.todos.length}</b>}
      <button type="button" className="ws-link" onClick={onAllProjects}>查看全部 <ChevronRight size={13} aria-hidden /></button>
    </header>

    <ReminderList rows={reminders.todos} open={reminders.open} />
    {loading && <ListSkeleton rows={3} />}

    {failed && <EmptyState
      icon={<AlertTriangle size={18} aria-hidden />}
      title="待办暂时读不到"
      description="工作台数据服务当前不可用，恢复连接后会自动刷新。"
    />}

    {!loading && !failed && todos !== null && todos.length === 0 && !reminders.todos.length && <EmptyState
      icon={<ClipboardCheck size={18} aria-hidden />}
      title="今天没有需要确认的任务"
      description="项目方案、物料清单和交付都会在这里提醒。"
      action={<button type="button" className="ws-btn ws-btn-ghost" onClick={onStartConversation}>发起一个研学项目</button>}
    />}

    {!loading && rows.length > 0 && <ul className="ws-todo-list">
      {rows.map(todo => <li key={todo.id}>
        <button
          type="button"
          className="ws-todo"
          title={`${todo.title} · ${todo.detail}`}
          onClick={() => onOpenProject(todo.projectId, todo.projectName, sessionsOf(todo.projectId)[0])}
        >
          <span className={`ws-todo-kind tone-${KIND_TONE[todo.kind]}`}>{todo.kind}</span>
          <span className="ws-todo-title">{todo.title}</span>
          <span className="ws-todo-act">{ACTION_LABEL[todo.kind]}</span>
        </button>
      </li>)}
    </ul>}

    {!loading && todos !== null && todos.length > rows.length && <p className="ws-panel-more">还有 {todos.length - rows.length} 项待办，去项目空间查看。</p>}

    <p className="ws-panel-note">待办包含项目、物料和即将到期的草稿；审批请在项目工作区完成。</p>
  </section>
}
