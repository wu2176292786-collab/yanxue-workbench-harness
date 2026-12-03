/**
 * 把执行状态折叠成「当前是否被网关限额/排队挡住」这一条状态。
 *
 * 只读取已经发生的事件，不估算、不插值：
 * - 最后一轮失败 → 用该轮的 `run.failed` 错误；
 * - 否则看最近一次业务调用，只有它失败且是网关错误时才成立；
 * - 后续已有成功调用就不再提示，避免把历史失败当实时状态。
 */
import type { ExecutionEvent, ExecutionState } from '../shared/types.ts'
import { gatewayNoticeExpired, parseGatewayError, type GatewayNotice } from '../shared/gateway.ts'

export interface GatewayIssue {
  notice: GatewayNotice
  at: number
  callId: string | null
  source: 'turn' | 'tool'
}

const POLL = 'study_task_status'

function lastRunFailure(exec: ExecutionState): ExecutionEvent | undefined {
  return [...exec.events].reverse().find(e => e.type === 'run.failed' && Boolean(e.error))
}

/** 当前挡住执行的网关错误；没有或已过期时返回 null。 */
export function latestGatewayIssue(exec: ExecutionState | null | undefined, now: Date = new Date()): GatewayIssue | null {
  if (!exec) return null

  const lastTurn = exec.turns.at(-1)
  if (lastTurn?.status === 'failed') {
    const event = lastRunFailure(exec)
    const notice = event?.error ? parseGatewayError(event.error) : null
    if (notice && event && !gatewayNoticeExpired(notice, event.timestamp, now)) {
      return { notice, at: event.timestamp, callId: null, source: 'turn' }
    }
    // 轮次失败原因可能只是「error」，真实网关错误在最后一笔工具调用里：继续往下看。
  }

  const lastCall = [...exec.calls].reverse().find(c => c.name !== POLL)
  if (!lastCall || lastCall.status !== 'failed' || !lastCall.error) return null
  const notice = parseGatewayError(lastCall.error)
  if (!notice || gatewayNoticeExpired(notice, lastCall.endedAt ?? lastCall.startedAt, now)) return null
  return { notice, at: lastCall.endedAt ?? lastCall.startedAt, callId: lastCall.callId, source: 'tool' }
}

/** 同一状态在画布顶部横幅与对话区提示里使用同一段文字。 */
export function gatewayIssueText(issue: GatewayIssue): string {
  return issue.notice.text
}
