type Decision = 'allowed-once' | 'rejected'

interface PendingInteraction {
  kind: string
  sessionId: string
}

export interface LiveApproval extends PendingInteraction {
  kind: 'approval'
  reason?: string
  displayReason?: { zh?: string }
  toolName: string
  callId?: string
  answerable: boolean
  answer: (decision: Decision) => Promise<void>
}

export interface PendingSource {
  subscribe: (notify: () => void) => () => void
  getSnapshot: () => ReadonlyMap<string, PendingInteraction>
}

export function liveApproval(snapshot: ReturnType<PendingSource['getSnapshot']>, sessionId?: string): LiveApproval | null {
  const request = sessionId && snapshot.get(sessionId)
  if (!request || request.sessionId !== sessionId || request.kind !== 'approval') return null
  const approval = request as LiveApproval
  return approval.answerable ? approval : null
}

export async function answerCurrent(source: PendingSource, request: LiveApproval, decision: Decision) {
  if (liveApproval(source.getSnapshot(), request.sessionId) !== request) throw new Error('这条审批请求已结束，请查看最新状态。')
  await request.answer(decision)
}
