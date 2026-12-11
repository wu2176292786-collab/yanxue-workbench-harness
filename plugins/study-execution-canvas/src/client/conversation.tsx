/**
 * 对话区里的网关状态（TASK-2.4）。
 *
 * 1. `turn-error`：一轮被网关拒绝（例如文本模型 422 budget_exhausted）时，用与
 *    画布相同的文案替换原始的 `[YX:code]` 长字符串；非网关错误保持原文。
 * 2. `conversation.composer.dock`：输入框上方的状态条，展示当前仍未恢复的
 *    额度/排队状态（生图工具失败也覆盖）。状态来自会话投影里的真实事件，
 *    过期即隐藏，不估算进度。
 *
 * 两个入口都是增量或等价替换；不接管图片工具的成果卡片。
 */
import { useEffect, useState, useSyncExternalStore } from 'react'
import { streamWatch } from './stream-watch.ts'
import type { ExecutionState } from '../shared/types.ts'
import { backstopExecutionState } from '../shared/fold.ts'
import { GATEWAY_NAMESPACE, tr } from '../shared/i18n.ts'
import { parseGatewayError } from '../shared/gateway.ts'
import { latestGatewayIssue } from './gateway-state.ts'
import { GatewayUnknownCode } from './GatewayError.tsx'

type SlotComponentProps = Record<string, any>

const codeStyle: Record<string, string | number> = {
  fontFamily: 'ui-monospace, "SF Mono", Menlo, monospace', fontSize: 10.5, opacity: .7,
  background: 'rgba(127,127,127,.12)', borderRadius: 5, padding: '1px 5px',
}

/** 一轮失败：网关错误给出标题 + 真实恢复/排队信息；其他错误保留原文。 */
export function GatewayTurnError(props: SlotComponentProps) {
  const data = props?.node?.data ?? {}
  const code = typeof data.code === 'string' ? data.code : undefined
  const message = typeof data.message === 'string' ? data.message : ''
  const stopped = code === 'ACCOUNT_SIGNED_OUT' || code === 'INTERRUPTED'
  const notice = stopped ? null : parseGatewayError({ message, code })
  const title = stopped ? tr('zh', 'conversation.turn_error.stopped') : notice?.title ?? tr('zh', 'conversation.turn_error.title')
  const body = stopped ? (message || '') : notice ? notice.detail ?? '' : (message || '请稍后再试')
  const rawCode = notice?.code === 'unknown' ? null : (code ?? null) && code !== 'INTERRUPTED' && code !== 'ACCOUNT_SIGNED_OUT' ? code : null
  return <div role="status" data-study-gateway-turn-error="" data-tone={notice?.tone ?? 'error'} style={{
    display: 'flex', alignItems: 'flex-start', gap: 8, margin: '6px 0', padding: '9px 12px', borderRadius: 12,
    border: '1px solid var(--dsw-alias-state-error-line, rgba(229,72,77,.25))',
    background: 'var(--dsw-alias-state-error-fill, rgba(229,72,77,.06))',
    color: 'var(--dsw-alias-state-error-primary, #e5484d)', fontSize: 13, lineHeight: 1.45,
  }}>
    <span aria-hidden style={{ width: 7, height: 7, borderRadius: 999, background: 'currentColor', marginTop: 6, flex: 'none' }} />
    <span style={{ display: 'flex', flexDirection: 'column', gap: 2, minWidth: 0, flex: 1 }}>
      <b style={{ fontWeight: 600 }}>{title}</b>
      {body && <span style={{ fontSize: 12, color: 'var(--dsw-alias-label-secondary, #6b6b6b)', overflowWrap: 'anywhere' }}>{body}</span>}
    </span>
    {notice && <GatewayUnknownCode notice={notice} />}
    {rawCode && <code style={codeStyle}>{rawCode}</code>}
  </div>
}

/** 输入框上方的一条当前网关状态；没有未恢复的错误时不渲染。 */
export function GatewayStatusDock(props: SlotComponentProps) {
  const useProjection = props?.useProjection
  // list 槽位的会话作用域 runtime 会提供 useProjection；没有它时安静地不渲染。
  const execRaw = typeof useProjection === 'function' ? useProjection('studyExecution') as ExecutionState | null | undefined : undefined
  const exec = execRaw ? backstopExecutionState(execRaw, Date.now()) : execRaw
  const issue = latestGatewayIssue(exec)
  if (!issue) return null
  const notice = issue.notice
  const color = notice.tone === 'queue' || notice.tone === 'busy' ? 'var(--dsw-alias-state-warning-primary, #a15c00)' : 'var(--dsw-alias-state-error-primary, #e5484d)'
  return <div role="status" aria-live="polite" data-study-gateway-status="" data-tone={notice.tone} title={notice.text} style={{
    display: 'flex', alignItems: 'center', gap: 7, alignSelf: 'flex-start', maxWidth: '100%', margin: '2px 0 6px',
    padding: '5px 10px', borderRadius: 999, fontSize: 12, color,
    background: 'rgba(127,127,127,.06)', border: '1px solid rgba(127,127,127,.18)',
  }}>
    <span aria-hidden style={{ width: 6, height: 6, borderRadius: 999, background: 'currentColor', flex: 'none' }} />
    <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
      {notice.title}{notice.detail ? ` · ${notice.detail}` : ''}
    </span>
    <GatewayUnknownCode notice={notice} />
  </div>
}

export function StreamWarning({ sessionId, connectionState, exec, pending }: {
  sessionId?: string
  connectionState: { subscribe: (listener: () => void) => () => void; getSnapshot: () => string | undefined }
  exec?: ExecutionState | null
  pending: boolean
}) {
  const status = useSyncExternalStore(connectionState.subscribe, connectionState.getSnapshot)
  const [warn, setWarn] = useState(false)
  const turn = exec?.activeTurn
  const seq = exec?.lastSeq
  useEffect(() => {
    const watch = streamWatch()
    const sample = () => {
      const running = document.querySelector('[data-chat-running]:not([data-holding])')
      const chat = running?.closest('[data-chat-following-tail]')
      const text = Array.from(chat?.querySelectorAll('[data-streaming="true"]') ?? [], node => node.textContent).join('')
      const disconnected = status === 'disconnected' || status === 'connecting'
      const generating = Boolean(sessionId && (running || turn != null) && (!pending || disconnected))
      setWarn(watch(generating, !disconnected, text, Date.now()))
    }
    sample()
    const timer = setInterval(sample, 5000)
    return () => clearInterval(timer)
  }, [sessionId, turn, seq, status, pending])
  return warn ? <div role="status" className="xc-notice">
    连接可能已中断，请刷新页面后继续。已保存的内容不会丢失。
    <button type="button" onClick={() => window.location.reload()}>刷新页面</button>
  </div> : null
}

/** 注册对话区入口；由 client/index.tsx 调用。 */
export function registerConversation(ctx: any): void {
  ctx.slots.inject('conversation.chat.node', () => ctx.slots.register(
    { name: 'conversation.chat.node', key: 'turn-error', priority: -100, locale: GATEWAY_NAMESPACE },
    GatewayTurnError,
  ))
  ctx.slots.inject('conversation.composer.dock', () => ctx.slots.register(
    { name: 'conversation.composer.dock', id: 'study-gateway-status', order: 2, locale: GATEWAY_NAMESPACE },
    GatewayStatusDock,
  ))
}
