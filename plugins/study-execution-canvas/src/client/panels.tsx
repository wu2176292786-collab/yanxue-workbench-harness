/** Toolbar, stepper, activity timeline, tool center and tool detail drawer. */
import { ChevronRight, Columns2, Download, Ellipsis, ExternalLink, Maximize2, Minimize2, Pause, Play, RefreshCw, Rows2 } from 'lucide-react'
import { Fragment, memo, useEffect, useRef, useState, type ReactNode } from 'react'
import { toolFigure, toolMeta } from '../shared/catalog.ts'
import type { CallRecord } from '../shared/types.ts'
import { GatewayErrorText } from './GatewayError.tsx'
import { Figure, StatusGlyph } from './icons.tsx'
import { approvalText, fileUrl, formatClock, formatDuration, STAGE_STATUS_TEXT, type Stage, type TimelineItem, type ToolCard } from './model.ts'

// ---- toolbar -------------------------------------------------------------------------------

export interface ToolbarProps {
  title: string
  subtitle: string
  canPause: boolean
  canResume: boolean
  pauseHint: string
  resumeHint: string
  downloads: { label: string; url: string; file?: string }[]
  fullscreen: boolean
  compact: boolean
  onFullscreen: () => void
  onPause: () => void
  onResume: () => void
  onToggleLayout: () => void
  onRefresh: () => void
  onShowLog: () => void
  busy: boolean
}

function useDismiss(open: boolean, close: () => void) {
  const ref = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (!open) return
    const onDown = (e: PointerEvent) => { if (ref.current && !ref.current.contains(e.target as Node)) close() }
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') close() }
    document.addEventListener('pointerdown', onDown); document.addEventListener('keydown', onKey)
    return () => { document.removeEventListener('pointerdown', onDown); document.removeEventListener('keydown', onKey) }
  }, [open, close])
  return ref
}

export const WorkspaceToolbar = memo((p: ToolbarProps) => {
  const [menu, setMenu] = useState<'download' | 'more' | null>(null)
  const close = () => setMenu(null)
  const ref = useDismiss(menu !== null, close)
  return <div className="xc-card xc-glass xc-toolbar">
    <div className="xc-toolbar-title"><b className="xc-ellipsis" title={p.title}>{p.title}</b><span className="xc-ellipsis" title={p.subtitle}>{p.subtitle}</span></div>
    <div className="xc-actions" ref={ref}>
      <button type="button" className="xc-btn" onClick={p.onFullscreen} title={p.fullscreen ? '退出全屏' : '全屏查看工作区'}>{p.fullscreen ? <Minimize2 /> : <Maximize2 />}<span className="xc-lbl">{p.fullscreen ? '退出全屏' : '全屏'}</span></button>
      {p.canResume
        ? <button type="button" className="xc-btn primary" disabled={p.busy} onClick={p.onResume} title={p.resumeHint}><Play /><span className="xc-lbl">恢复</span></button>
        : <button type="button" className="xc-btn" disabled={!p.canPause || p.busy} onClick={p.onPause} title={p.pauseHint}><Pause /><span className="xc-lbl">暂停</span></button>}
      <div className="xc-pop">
        <button type="button" className="xc-btn" disabled={!p.downloads.length} aria-expanded={menu === 'download'} onClick={() => setMenu(menu === 'download' ? null : 'download')}
          title={p.downloads.length ? '下载印刷交付文件' : '还没有可下载的成果'}><Download /><span className="xc-lbl">下载</span></button>
        {menu === 'download' && <div className="xc-menu xc-card" role="menu">
          {p.downloads.map(d => <a key={d.url} role="menuitem" href={d.url} target="_blank" rel="noopener" download={d.file ?? true} onClick={close}><Download size={14} />{d.label}</a>)}
        </div>}
      </div>
      <div className="xc-pop">
        <button type="button" className="xc-btn icon" aria-label="更多操作" title="更多操作" aria-expanded={menu === 'more'} onClick={() => setMenu(menu === 'more' ? null : 'more')}><Ellipsis /></button>
        {menu === 'more' && <div className="xc-menu xc-card" role="menu">
          <button type="button" role="menuitem" onClick={() => { p.onToggleLayout(); close() }}>{p.compact ? <Rows2 size={14} /> : <Columns2 size={14} />}{p.compact ? '切换到完整布局' : '切换到紧凑布局'}</button>
          <button type="button" role="menuitem" onClick={() => { p.onRefresh(); close() }}><RefreshCw size={14} />重新读取业务数据</button>
          <hr />
          <button type="button" role="menuitem" onClick={() => { p.onShowLog(); close() }}><ExternalLink size={14} />查看执行事件记录</button>
        </div>}
      </div>
    </div>
  </div>
})

// ---- stepper -------------------------------------------------------------------------------

export const WorkflowStepper = memo(({ stages }: { stages: Stage[] }) => {
  const ref = useRef<HTMLDivElement>(null)
  const current = stages.findIndex(s => s.status !== 'done' && s.status !== 'pending' && s.status !== 'blocked' && s.status !== 'skipped')
  useEffect(() => {
    const el = ref.current?.querySelector<HTMLElement>(`[data-index="${current}"]`)
    if (el && ref.current) ref.current.scrollTo({ left: Math.max(0, el.offsetLeft - ref.current.clientWidth / 2 + el.clientWidth / 2), behavior: 'smooth' })
  }, [current])
  return <nav className="xc-card xc-glass xc-stepper" ref={ref} aria-label="生产流程">
    <ol className="xc-steps" style={{ listStyle: 'none', margin: 0, padding: 0 }}>
      {stages.map((s, i) => <Fragment key={s.id}>
        {i > 0 && <li aria-hidden className="xc-link" data-s={['done', 'skipped'].includes(stages[i - 1]!.status) ? (s.status === 'done' || s.status === 'skipped' ? 'done' : s.status === 'running' || s.status === 'retrying' || s.status === 'waiting_human' ? 'flow' : 'idle') : 'idle'} />}
        <li className="xc-step" data-s={s.status} data-index={i} title={`${s.label}：${STAGE_STATUS_TEXT[s.status]}${s.note ? ` · ${s.note}` : ''}`} aria-current={i === current ? 'step' : undefined}>
          <i>{s.status === 'done' || s.status === 'failed' ? <StatusGlyph status={s.status} /> : i + 1}</i>{s.label}
          {s.status !== 'done' && s.status !== 'pending' && s.status !== 'blocked' && <span className="xc-muted" style={{ fontSize: 11, color: 'inherit', opacity: .85 }}>· {STAGE_STATUS_TEXT[s.status]}</span>}
        </li>
      </Fragment>)}
    </ol>
  </nav>
})

// ---- timeline ------------------------------------------------------------------------------

export const AgentActivityTimeline = memo(({ items, selectedCall, onSelect, approvalCard, liveCallId }: { approvalCard?: ReactNode; liveCallId?: string; items: TimelineItem[]; selectedCall: string | null; onSelect: (callId: string) => void }) => {
  const listRef = useRef<HTMLOListElement>(null)
  useEffect(() => { const el = listRef.current; if (el) el.scrollTop = el.scrollHeight }, [items.length])
  return <section className="xc-card xc-panel" aria-label="Agent 正在做什么">
    <h3 className="xc-h">Agent 正在做什么 <small>{items.length ? `${items.length} 条记录` : ''}</small></h3>
    {items.length === 0 && !approvalCard ? <div className="xc-empty"><span>Agent 还没有开始工作。把策划方案发到左侧对话里就会开始。</span></div>
      : <ol className="xc-tl" ref={listRef}>
        {items.map(item => approvalCard && item.approvalResult && item.status === 'waiting' && item.callIds.includes(liveCallId ?? '')
          ? <li key={item.key}>{approvalCard}</li> : item.approvalResult ? <li key={item.key} className="xc-tl-item" style={{ cursor: 'default' }}>
          <span className="xc-dot" data-s={item.status}><StatusGlyph status={item.status} /></span>
          <div><b>{item.label}</b><span>{item.summary}</span><span>{item.approvalResult}</span></div>
          <em>{formatDuration(item.durationMs)}</em>
        </li> : <li key={item.key}>
          <button type="button" className="xc-tl-item" data-current={item.callIds.includes(selectedCall ?? '')} onClick={() => item.callIds[0] && onSelect(item.callIds[0])} disabled={!item.callIds.length}>
            <span className="xc-dot" data-s={item.status}><StatusGlyph status={item.status} /></span>
            <span style={{ display: 'block', minWidth: 0 }}>
              <b>{item.label}</b>
              {item.summary && <span>{item.summary}</span>}
              {item.error && <GatewayErrorText error={item.error} />}
            </span>
            <em>{item.status === 'running' ? '进行中' : item.status === 'waiting' ? '等待中' : formatDuration(item.durationMs)}</em>
          </button>
        </li>)}
        {approvalCard && !items.some(item => item.approvalResult && item.status === 'waiting' && item.callIds.includes(liveCallId ?? '')) && <li>{approvalCard}</li>}
      </ol>}
  </section>
})

// ---- tool center ---------------------------------------------------------------------------

const CALL_STATUS_TEXT: Record<string, string> = { idle: '未调用', running: '执行中', awaiting_approval: '待审批', succeeded: '已完成', failed: '失败', denied: '已拒绝', interrupted: '已中断' }

export const ToolInvocationPanel = memo(({ cards, selected, onOpen, descriptions }: { cards: ToolCard[]; selected: string | null; onOpen: (name: string) => void; descriptions: Record<string, string> }) => {
  const used = cards.filter(c => c.calls.length).length
  const total = cards.reduce((n, c) => n + c.calls.length, 0)
  return <section className="xc-card xc-panel" aria-label="工具调用">
    <h3 className="xc-h">工具调用 <small>共 {cards.length} 个工具，已用 {used} 个，调用 {total} 次</small></h3>
    <div className="xc-tools">
      {cards.map(card => {
        const meta = toolMeta(card.name)
        return <button key={card.name} type="button" className="xc-tool" data-s={card.status} data-selected={selected === card.name} onClick={() => onOpen(card.name)}
          title={descriptions[card.name] ?? meta.label}>
          <span className="xc-count">{card.calls.length ? `×${card.calls.length}` : ''}</span>
          <Figure glyph={toolFigure(card.name)} hue={meta.hue} />
          <b>{meta.label}</b>
          <span className="xc-muted">{meta.verb}</span>
          <span className="xc-row xc-tool-foot">
            <span className="xc-pill" data-s={card.status}><StatusGlyph status={card.status} />{CALL_STATUS_TEXT[card.status]}</span>
            {card.retries > 0 && <span className="xc-pill" data-s="retrying">重试 {card.retries}</span>}
            {!card.registered && <span className="xc-pill" title="当前会话的工具清单里没有它，只出现在历史记录中">已下线</span>}
            {card.calls.length > 0 && <span className="xc-muted xc-tool-dur">{formatDuration(card.totalMs)}</span>}
          </span>
        </button>
      })}
    </div>
  </section>
})

export function ToolDetailDrawer({ card, description, onClose, onFocusCall, materialName }: { card: ToolCard; description?: string; onClose: () => void; onFocusCall: (callId: string) => void; materialName: (id: string) => string }) {
  const meta = toolMeta(card.name)
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose() }
    document.addEventListener('keydown', onKey)
    return () => document.removeEventListener('keydown', onKey)
  }, [onClose])
  return <>
    <div className="xc-drawer-backdrop" onClick={onClose} />
    <aside className="xc-drawer" role="dialog" aria-label={`${meta.label}调用详情`}>
      <header><Figure glyph={toolFigure(card.name)} hue={meta.hue} /><div className="xc-grow"><b style={{ fontSize: 15 }}>{meta.label}</b><div className="xc-muted">{meta.verb}</div></div>
        <button type="button" className="xc-btn" onClick={onClose}>关闭</button></header>
      <section>
        {description && <p style={{ margin: 0, color: 'var(--xc-ink-2)', fontSize: 12 }}>{description}</p>}
        <dl className="xc-kv">
          <dt>调用次数</dt><dd>{card.calls.length}{card.failures ? `（失败 ${card.failures}）` : ''}</dd>
          <dt>首次调用</dt><dd>{formatClock(card.firstAt)}</dd>
          <dt>最近结束</dt><dd>{formatClock(card.lastAt)}</dd>
          <dt>累计耗时</dt><dd>{formatDuration(card.totalMs)}<span className="xc-muted">（含等待审批）</span></dd>
          <dt>关联物料</dt><dd>{card.materialIds.length ? card.materialIds.map(materialName).join('、') : '—'}</dd>
          <dt>重试</dt><dd>{card.retries}</dd>
        </dl>
        {card.calls.length === 0 && <div className="xc-empty">这个工具在本次对话里还没有被调用。</div>}
        {[...card.calls].reverse().map(c => <CallBlock key={c.callId} call={c} onFocus={() => { onFocusCall(c.callId); onClose() }} materialName={materialName} />)}
      </section>
    </aside>
  </>
}

function CallBlock({ call, onFocus, materialName }: { call: CallRecord; onFocus: () => void; materialName: (id: string) => string }) {
  return <div className="xc-call">
    <div className="xc-row"><span className="xc-pill" data-s={call.status}><StatusGlyph status={call.status} />{CALL_STATUS_TEXT[call.status]}</span>
      <span className="xc-muted xc-grow" style={{ fontSize: 11 }}>第 {call.turn} 轮 · {formatClock(call.startedAt)} → {formatClock(call.endedAt)} · {formatDuration(call.endedAt ? call.endedAt - call.startedAt : null)}</span>
      <button type="button" className="xc-btn ghost" onClick={onFocus}>详情<ChevronRight /></button></div>
    <dl className="xc-kv">
      <dt>输入摘要</dt><dd>{call.input || '—'}</dd>
      <dt>输出摘要</dt><dd>{call.output ?? '—'}</dd>
      {call.materialIds.length > 0 && <><dt>物料</dt><dd>{call.materialIds.map(materialName).join('、')}</dd></>}
      {call.approval && <><dt>费用审批</dt><dd>{call.approval.reason} · {approvalText(call.approval.outcome)}{call.approval.decidedAt ? `（等待 ${formatDuration(call.approval.decidedAt - call.approval.askedAt)}）` : ''}</dd></>}
      {call.error && <><dt>错误</dt><dd><GatewayErrorText error={call.error} block /></dd></>}
      {call.retryOf && <><dt>重试自</dt><dd className="xc-mono">{call.retryOf}</dd></>}
      <dt>调用 ID</dt><dd className="xc-mono">{call.callId}</dd>
    </dl>
  </div>
}

export { fileUrl }
