import { useEffect, useRef, useState, type ReactNode } from 'react'
import { request } from '../pages/api.ts'

interface Reminder {
  id: string
  projectId: string
  projectName: string
  taskId: string
  kind: 'course' | 'suggestion'
  expiresAt: number
}
interface Channels { todos: Reminder[]; messages: Reminder[] }

export function ReminderList({ rows, open }: { rows: Reminder[]; open: (row: Reminder) => void }) {
  if (!rows.length) return null
  return <ul className="ws-todo-list" style={{ maxHeight: '40vh', overflowY: 'auto' }}>
    {rows.map(row => <li key={row.id}>
      <button type="button" className="ws-todo" onClick={() => open(row)}>
        <span className="ws-todo-kind tone-amber">{row.kind === 'course' ? '课程草稿' : '课程建议'}</span>
        <span className="ws-todo-title">{row.projectName}<br />
          <small>{new Date(row.expiresAt).toLocaleString('zh-CN')} 到期</small>
        </span>
        <span className="ws-todo-act">查看</span>
      </button>
    </li>)}
  </ul>
}

// 每次首页刷新都重新读取。权限变化、改期和到期后，已打开的旧入口也立即失效。
export function useDraftReminders() {
  const [data, setData] = useState<Channels>({ todos: [], messages: [] })
  const [error, setError] = useState(false)
  const [reload, setReload] = useState(0)
  const [panel, setPanel] = useState<{ row: Reminder; content: ReactNode } | 'messages' | null>(null)
  const dialog = useRef<HTMLDialogElement>(null)
  useEffect(() => {
    let live = true
    let timer: ReturnType<typeof setTimeout>
    const refresh = () => setReload(n => n + 1)
    const onVisible = () => { if (!document.hidden) refresh() }
    document.addEventListener('visibilitychange', onVisible)
    void request<Channels>('/api/workspace/draft-reminders').then(next => {
      if (live) { setData(next); setError(false) }
    }, () => {
      if (live) { setData({ todos: [], messages: [] }); setError(true) }
    }).finally(() => { if (live) timer = setTimeout(refresh, 30_000) })
    return () => {
      live = false
      clearTimeout(timer)
      document.removeEventListener('visibilitychange', onVisible)
    }
  }, [reload])
  useEffect(() => {
    if (!data.todos.length) return
    const timer = setTimeout(() => {
      const active = (row: Reminder) => row.expiresAt > Date.now()
      setData({ todos: data.todos.filter(active), messages: data.messages.filter(active) })
    }, Math.max(0, Math.min(...data.todos.map(row => row.expiresAt)) - Date.now()))
    return () => clearTimeout(timer)
  }, [data])
  useEffect(() => {
    if (panel && !dialog.current?.open) dialog.current?.showModal()
  }, [panel])
  const open = (row: Reminder) => {
    // 策划插件提供同一套核对和编辑动作，首页不切换会话或绑定项目。
    const detail = { row, content: null as ReactNode }
    window.dispatchEvent(new CustomEvent('study:review-course-draft', { detail }))
    setPanel(detail)
  }
  const messages = panel === 'messages'
  const valid = panel && !messages && [...data.todos, ...data.messages].some(row => row.id === panel.row.id)
  return {
    todos: data.todos, open,
    count: data.messages.length,
    showMessages: () => { setReload(n => n + 1); setPanel('messages') },
    dialog: panel && <dialog ref={dialog} aria-label={messages ? '站内消息' : '草稿到期提醒'}
      style={{ width: 'min(92vw, 640px)', maxHeight: '80vh', margin: 'auto', padding: 20, border: 0, borderRadius: 18 }}
      onClose={() => { setPanel(null); setReload(n => n + 1) }}>
      <header className="ws-panel-head">
        <h2>{messages ? '站内消息' : panel.row.projectName + ' · 草稿到期提醒'}</h2>
        <button type="button" className="ws-link" onClick={() => dialog.current?.close()}>关闭</button>
      </header>
      {messages ? data.messages.length ? <ReminderList rows={data.messages} open={open} />
        : <p>{error ? '暂时无法读取草稿提醒。' : '暂无草稿到期提醒。'}</p>
        : valid ? panel.content ?? <p>请在策划工作台的课程规划中核对草稿。</p>
          : <p role="status">提醒已失效或暂时无法核对，请刷新后重试。</p>}
    </dialog>,
  }
}
