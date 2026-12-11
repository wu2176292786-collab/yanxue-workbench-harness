/**
 * Execution view model shared by the Host projection and the Client canvas.
 * Every record is derived from committed Harness Session events; nothing here is
 * produced by timers or by the model's private reasoning.
 */

/** Study-internal execution event names. They are not Harness event names. */
export type ExecutionEventType =
  | 'workflow.started'
  | 'run.started'
  | 'run.completed'
  | 'run.failed'
  | 'task.paused'
  | 'task.resumed'
  | 'tool.started'
  | 'tool.completed'
  | 'tool.denied'
  | 'tool.failed'
  | 'approval.requested'
  | 'approval.resolved'
  | 'artifact.created'

export interface ExecutionEvent {
  /** `${sessionId}:${harnessSeq}` — stable across replays, so duplicates collapse. */
  eventId: string
  /** Harness Session seq of the causing event; strictly increasing within a Session. */
  sequence: number
  /** Single-tenant validation build: always `local`. A SaaS gateway would stamp the real tenant. */
  tenantId: string
  projectId: string | null
  sessionId: string
  /** Harness turn number. */
  runId: number
  /** Business task ids this event touches (generation task ids). */
  taskIds: string[]
  toolCallId: string | null
  toolName: string | null
  type: ExecutionEventType
  status: string
  timestamp: number
  inputSummary: string | null
  outputSummary: string | null
  materialIds: string[]
  error: string | null
}

export type CallStatus = 'running' | 'awaiting_approval' | 'succeeded' | 'failed' | 'denied' | 'interrupted'

export interface CallRecord {
  callId: string
  seq: number
  turn: number
  name: string
  status: CallStatus
  startedAt: number
  endedAt: number | null
  input: string
  output: string | null
  error: string | null
  materialIds: string[]
  taskIds: string[]
  /** `key_visual` / `suite` roles when the call generated designs. */
  roles: string[]
  /** Prompts the Agent wrote for each generated task (from the tool's persisted presentation data). */
  prompts: { taskId: string; materialId: string; role: string; prompt: string }[]
  provider: string | null
  approval: { id: string; reason: string; askedAt: number; decidedAt: number | null; outcome: string | null } | null
  /** Small set of identifying arguments (template, project, size…), sanitized. */
  refs: Record<string, string>
  /** Images the tool attached to the conversation (dsh-image-gen presentation data). */
  artifacts: ArtifactRecord[]
  /** Earlier failed calls of the same tool on the same materials, i.e. this call is a retry. */
  retryOf: string | null
}

export interface ArtifactRecord {
  attachmentId: string
  svg?: string
  mediaType: string
  bytes: number
  width: number
  height: number
  name: string | null
  provider: string | null
  model: string | null
  prompt: string | null
  savedTo: string | null
}

export interface TurnRecord {
  turn: number
  status: 'running' | 'completed' | 'interrupted' | 'failed'
  startedAt: number
  endedAt: number | null
}

/** Human decisions taken on the study business cards; each one reaches the Session as a user message. */
export interface HumanDecisions {
  planConfirmedAt: number | null
  keyVisual: { taskId: string; at: number } | null
  review: { decision: 'approve' | 'revise'; at: number; comment: string | null } | null
}

export interface ExecutionState {
  sessionId: string
  projectId: string | null
  lastSeq: number
  activeTurn: number | null
  turns: TurnRecord[]
  calls: CallRecord[]
  events: ExecutionEvent[]
  decisions: HumanDecisions
}
