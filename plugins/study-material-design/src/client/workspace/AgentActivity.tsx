import { useState } from 'react'
import { ChevronRight, Clock3, Loader2, Sparkles } from 'lucide-react'
import { relTime } from './data.ts'
import { EmptyState } from './States.tsx'

/** Structural copy of the harness session-list hook (shell.tsx keeps it private). */
interface SessionMeta { title?: string; updatedAt: number; blank: boolean; running: boolean; parentSessionId?: string }
type SessionList = { ids: string[]; byId: Record<string, SessionMeta> }
type SessionListHook = <T>(select: (list: SessionList) => T) => T

interface Props {
  useSessionList: SessionListHook
  onOpenSession: (sessionId: string) => void
}

export function AgentActivity({ useSessionList, onOpenSession }: Props) {
  const [expanded, setExpanded] = useState(false)
  const list = useSessionList(current => current)
  const rows = list.ids
    .map(id => ({ id, ...list.byId[id]! }))
    .filter(row => row && !row.parentSessionId && !row.blank)
    .sort((a, b) => Number(b.running) - Number(a.running) || b.updatedAt - a.updatedAt)
  const running = rows.filter(row => row.running).length
  const visible = expanded ? rows.slice(0, 12) : rows.slice(0, 3)

  return <section className="ws-card ws-panel" aria-labelledby="ws-agent-title">
    <header className="ws-panel-head">
      <span className="ws-panel-ic tone-violet" aria-hidden><Sparkles size={17} /></span>
      <h2 id="ws-agent-title">Agent 动态</h2>
      <span className={`ws-live${running > 0 ? ' is-on' : ''}`}>
        <i aria-hidden />{running > 0 ? `正在运行 ${running} 个任务` : '当前没有运行中的任务'}
      </span>
    </header>

    {rows.length === 0 && <EmptyState
      icon={<Sparkles size={18} aria-hidden />}
      title="Agent 还没有执行记录"
      description="在对话里发起研学任务后，真实的执行状态会出现在这里。"
    />}

    {visible.length > 0 && <ul className="ws-agent-list">
      {visible.map(row => <li key={row.id}>
        <button type="button" className={`ws-agent-row${row.running ? ' is-running' : ''}`} onClick={() => onOpenSession(row.id)}>
          <span className="ws-agent-ic" aria-hidden>
            {row.running ? <Loader2 size={15} className="ws-spin" /> : <Clock3 size={15} />}
          </span>
          <span className="ws-agent-main">
            <b title={row.title || '未命名对话'}>{row.title || '未命名对话'}</b>
            <small>{row.running ? '执行中' : '最近更新'} · {relTime(row.updatedAt)}</small>
          </span>
          <ChevronRight size={15} className="ws-agent-chev" aria-hidden />
        </button>
      </li>)}
    </ul>}

    {rows.length > 4 && <button type="button" className="ws-more-btn" onClick={() => setExpanded(value => !value)}>
      {expanded ? '收起' : `展开全部 ${rows.length} 个会话`}
    </button>}

    <p className="ws-panel-note">状态来自 Harness 会话，不显示未确认的进度与预计时间。</p>
  </section>
}
