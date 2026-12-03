import { Bot, CheckCircle2, ClipboardCheck, FolderOpen } from 'lucide-react'
import { CardsSkeleton } from './States.tsx'
import type { OverviewState } from './types.ts'

interface Props {
  state: OverviewState
  /** Top-level harness sessions currently running. null = hook not readable yet. */
  runningCount: number | null
}

export function OverviewCards({ state, runningCount }: Props) {
  const data = state.data
  const failed = state.status === 'error' || state.status === 'forbidden' || state.status === 'expired'
  if (!data && !failed) return <CardsSkeleton />
  const stats = data?.stats
  const cards = [
    { key: 'active', label: '进行中项目', value: stats?.activeProjects ?? '—', tone: 'blue', icon: <FolderOpen size={21} aria-hidden /> },
    { key: 'todo', label: '待我确认', value: stats?.pendingConfirmation ?? '—', tone: 'amber', icon: <ClipboardCheck size={21} aria-hidden /> },
    { key: 'agent', label: 'Agent 执行中', value: runningCount ?? '—', tone: 'violet', icon: <Bot size={21} aria-hidden /> },
    { key: 'done', label: '今日已完成', value: stats?.doneToday ?? '—', tone: 'green', icon: <CheckCircle2 size={21} aria-hidden /> },
  ]
  return <section className="ws-ov-grid" aria-label="工作概览" data-state={failed ? 'unavailable' : 'ready'}>
    {cards.map(card => <div
      className={`ws-ov-card tone-${card.tone}`}
      key={card.key}
      title={card.key === 'agent' && runningCount === null ? '正在读取 Harness 会话状态' : undefined}
    >
      <span className="ws-ov-ic" aria-hidden>{card.icon}</span>
      <div className="ws-ov-text">
        <span className="ws-ov-label">{card.label}</span>
        <b className="ws-ov-value">{card.value}</b>
      </div>
    </div>)}
  </section>
}
