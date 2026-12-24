/**
 * Pure fold from committed Harness Session events to the study execution state.
 * Runs inside the Session projection registry: synchronous, deterministic, no I/O,
 * and returns the same state reference for events it does not consume.
 */
import { toolErrorLabel } from './tool-error.ts'
import type { ArtifactRecord, CallRecord, CallStatus, ExecutionEvent, ExecutionEventType, ExecutionState, TurnRecord } from './types.ts'

export const MAX_CALLS = 200
export const MAX_EVENTS = 400
export const MAX_TURNS = 100
export const SUMMARY_LIMIT = 280
export const PROMPT_LIMIT = 1200

/** Minimal shape of a committed Session event the fold reads. */
export interface FoldEvent {
  type: string
  seq: number
  time?: number
  data?: any
}

const SECRET_PATTERNS: [RegExp, string][] = [
  [/sk-[A-Za-z0-9_-]{8,}/g, 'sk-***'],
  [/Bearer\s+[A-Za-z0-9._~+/=-]+/gi, 'Bearer ***'],
  [/([?&](?:token|key|api[_-]?key|secret)=)[^&\s"]+/gi, '$1***'],
  // Personal data that must not appear in an execution log: mainland mobile numbers and ID card numbers.
  [/(?<!\d)1[3-9]\d{9}(?!\d)/g, '1**********'],
  [/(?<!\d)\d{17}[\dXx](?!\d)/g, '******************'],
]

/** Redact credentials and personal identifiers, then bound the length. */
export function sanitize(text: string, limit = SUMMARY_LIMIT): string {
  let out = text
  for (const [pattern, replacement] of SECRET_PATTERNS) out = out.replace(pattern, replacement)
  out = out.replace(/\s+/g, ' ').trim()
  return out.length > limit ? `${out.slice(0, limit - 1)}…` : out
}

// Messages the study business cards send when a person decides (dsh-study-material-design).
const PLAN_CONFIRMED = '我确认了策划方案和物料清单'
const KEY_VISUAL = /^我选择主视觉候选 (t_[A-Za-z0-9]+)/
const REVIEW_APPROVED = '审核通过，可以交付'
const REVIEW_REVISE = '审核未通过，需要修改：'

export function initialState(sessionId: string): ExecutionState {
  return { sessionId, projectId: null, lastSeq: -1, activeTurn: null, turns: [], calls: [], events: [], decisions: { planConfirmedAt: null, keyVisual: null, review: null } }
}

function parseArgs(raw: unknown): any {
  if (typeof raw !== 'string') return raw && typeof raw === 'object' ? raw : {}
  try { return JSON.parse(raw) } catch { return {} } // A truncated or non-JSON argument string summarizes as empty.
}

function strings(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((v): v is string => typeof v === 'string') : []
}

function uniq(values: string[]): string[] {
  return [...new Set(values)]
}

/** Prompts the Agent passed to an image tool (generate_image / generate_images / edit_image). */
function imagePrompts(args: any): CallRecord['prompts'] {
  const list = typeof args.prompt === 'string' ? [args.prompt] : Array.isArray(args.prompts) ? args.prompts.filter((p: unknown) => typeof p === 'string') : []
  return list.map((prompt: string, i: number) => ({ taskId: `#${i + 1}`, materialId: '', role: 'image', prompt: sanitize(prompt, PROMPT_LIMIT) }))
}

// 策划工具的参数可能是还未采纳、随后会到期的草稿。投影与重放只保留定位信息和回执。
const planningUpdate = 'study_planning_update'
const safeProject = (value: unknown) => typeof value === 'string' && /^p_[A-Za-z0-9]{1,40}$/.test(value) ? value : undefined

function planningReceipt(text: string, projectId?: string) {
  const raw = parseArgs(text.slice(text.indexOf('{')))
  if (!projectId || raw?.projectId !== projectId) return '请在策划工作台核对结果'
  const receipt: Record<string, unknown> = { projectId }
  for (const key of ['revision', 'savedRevision']) {
    if (Number.isSafeInteger(raw[key]) && raw[key] >= 0) receipt[key] = raw[key]
  }
  for (const key of ['changed', 'replayed', 'unverified']) {
    if (typeof raw[key] === 'boolean') receipt[key] = raw[key]
  }
  if (typeof raw.batch === 'string' && /^update:[a-f0-9]{40}$/.test(raw.batch)) receipt.batch = raw.batch
  return JSON.stringify(receipt)
}

function summarizeInput(name: string, args: any): string {
  switch (name) {
    case planningUpdate: return '更新策划数据'
    case 'study_confirm_plan': {
      const count = Array.isArray(args.materials) ? args.materials.length : 0
      return sanitize(`${args.name ?? '未命名项目'} · ${args.school ?? '学校未填'} · 物料 ${count} 项`)
    }
    case 'study_generate_designs': {
      const items = Array.isArray(args.items) ? args.items : []
      return sanitize(`${items.length} 张：${items.map((i: any) => `${i.materialId}${i.role ? `/${i.role}` : ''}`).join('、')}`)
    }
    case 'study_task_status': return `${strings(args.taskIds).length} 个任务`
    case 'study_request_review': return sanitize(String(args.summary ?? ''))
    case 'study_list_materials': return '全部物料类型'
    case 'skill': return `技能 ${String(args.name ?? '')}`
    case 'generate_image':
    case 'edit_image': return sanitize(String(args.prompt ?? ''), 120)
    case 'generate_images': return `${Array.isArray(args.prompts) ? args.prompts.length : 0} 张：${sanitize(String(args.prompts?.[0] ?? ''), 80)}`
    case 'study_create_project': return sanitize(`${args.name ?? '未命名项目'} · ${args.school ?? '学校未填'} · 物料 ${Array.isArray(args.materials) ? args.materials.length : 0} 项`)
    case 'study_fill_template': return `模板 ${String(args.templateId ?? '')}`
    default: return sanitize(JSON.stringify(args))
  }
}

function resultText(message: any): string {
  const content = Array.isArray(message?.content) ? message.content : []
  return content.filter((c: any) => c?.type === 'text').map((c: any) => String(c.text ?? '')).join('\n')
}

function summarizeOutput(name: string, text: string): string {
  if (name === 'skill') return `已加载技能说明（${text.length} 字）`
  if (name === 'study_fill_template') return sanitize(text, PROMPT_LIMIT)
  if (name === 'study_list_materials') {
    try { return `${(JSON.parse(text) as unknown[]).length} 种可选物料` } catch { return sanitize(text) } // Non-JSON output keeps its text.
  }
  if (name === 'study_task_status') {
    try {
      const tasks = JSON.parse(text) as { state?: string }[]
      const by = new Map<string, number>()
      for (const t of tasks) by.set(String(t.state), (by.get(String(t.state)) ?? 0) + 1)
      return [...by].map(([state, n]) => `${state} ×${n}`).join('，')
    } catch { return sanitize(text) } // Non-JSON output keeps its text.
  }
  return sanitize(text)
}

const REF_KEYS = ['templateId', 'projectId', 'materialId', 'material', 'size', 'aspect_ratio', 'image_size', 'provider', 'model', 'output_format', 'name', 'query']

function refsOf(args: any): Record<string, string> {
  const refs: Record<string, string> = {}
  for (const key of REF_KEYS) {
    const v = args?.[key]
    if (typeof v === 'string' || typeof v === 'number') refs[key] = sanitize(String(v), 80)
  }
  return refs
}

function artifactOf(meta: any, id: string): ArtifactRecord | null {
  const svg = meta?.kind === 'dsh-image-gen-svg' && typeof meta.svg === 'string' ? meta.svg : null
  const a = svg ? { attachmentId: id, mediaType: 'image/svg+xml' } : meta?.attachment
  if (!a || typeof a.attachmentId !== 'string') return null
  return {
    ...(svg ? { svg } : {}),
    attachmentId: a.attachmentId, mediaType: String(a.mediaType ?? ''), bytes: Number(a.bytes ?? 0), width: Number(a.width ?? 0), height: Number(a.height ?? 0),
    name: typeof a.name === 'string' ? a.name : null, provider: typeof meta.provider === 'string' ? meta.provider : null,
    model: typeof meta.model === 'string' ? meta.model : null, prompt: typeof meta.prompt === 'string' ? sanitize(meta.prompt, PROMPT_LIMIT) : null,
    // Only the file name: a local path would reveal the host user's directories.
    savedTo: typeof meta.savedTo === 'string' ? sanitize(meta.savedTo.split(/[\\/]/).pop() ?? '', 120) : null,
  }
}

/** Images carried by a tool result's presentation data: one attachment or a batch. */
function artifactsOf(meta: any, callKey: string): ArtifactRecord[] {
  if (!meta || typeof meta !== 'object') return []
  if (Array.isArray(meta.images)) return meta.images.map((image: unknown, index: number) => artifactOf(image, `${callKey}:${index}`)).filter((x: ArtifactRecord | null): x is ArtifactRecord => x !== null)
  const one = artifactOf(meta, callKey)
  return one ? [one] : []
}

function cap<T>(list: T[], limit: number): T[] {
  return list.length > limit ? list.slice(list.length - limit) : list
}

function replaceCall(calls: CallRecord[], callId: string, patch: (c: CallRecord) => CallRecord): CallRecord[] {
  const index = calls.findIndex(c => c.callId === callId)
  if (index < 0) return calls
  const next = calls.slice()
  next[index] = patch(calls[index]!)
  return next
}

function replaceTurn(turns: TurnRecord[], turn: number, patch: (t: TurnRecord) => TurnRecord): TurnRecord[] {
  const index = turns.findIndex(t => t.turn === turn)
  if (index < 0) return turns
  const next = turns.slice()
  next[index] = patch(turns[index]!)
  return next
}

/** Advance the state by one committed Session event. */
export function foldEvent(state: ExecutionState, event: FoldEvent): ExecutionState {
  if (event.seq <= state.lastSeq) return state
  const time = event.time ?? 0
  const data = event.data ?? {}
  const emit = (type: ExecutionEventType, fields: Partial<ExecutionEvent>): ExecutionEvent => ({
    eventId: `${state.sessionId}:${event.seq}`, sequence: event.seq, tenantId: 'local', projectId: state.projectId,
    sessionId: state.sessionId, runId: state.activeTurn ?? 0, taskIds: [], toolCallId: null, toolName: null, type,
    status: '', timestamp: time, inputSummary: null, outputSummary: null, materialIds: [], error: null, ...fields,
  })
  const withEvents = (next: Omit<ExecutionState, 'events' | 'lastSeq'> & Partial<ExecutionState>, ...events: ExecutionEvent[]): ExecutionState =>
    ({ ...next, lastSeq: event.seq, events: cap([...state.events, ...events], MAX_EVENTS) } as ExecutionState)

  switch (event.type) {
    case 'turn/start': {
      const turn = Number(data.turn)
      const previous = state.turns.at(-1)
      const events = [emit(state.turns.length ? 'run.started' : 'workflow.started', { runId: turn, status: 'running' })]
      if (previous?.status === 'interrupted') events.push(emit('task.resumed', { runId: turn, status: 'running' }))
      return withEvents({ ...state, activeTurn: turn, turns: cap([...state.turns, { turn, status: 'running', startedAt: time, endedAt: null }], MAX_TURNS) }, ...events)
    }
    case 'turn/end': {
      const turn = Number(data.turn)
      const kind = String(data.reason?.kind ?? 'completed')
      const status: TurnRecord['status'] = kind === 'completed' ? 'completed' : kind === 'interrupted' || kind === 'cancelled' || kind === 'aborted' ? 'interrupted' : 'failed'
      const calls = state.calls.map(c => c.turn === turn && (c.status === 'running' || c.status === 'awaiting_approval')
        ? { ...c, status: 'interrupted' as CallStatus, endedAt: time } : c)
      const type: ExecutionEventType = status === 'completed' ? 'run.completed' : status === 'interrupted' ? 'task.paused' : 'run.failed'
      return withEvents({ ...state, activeTurn: null, calls, turns: replaceTurn(state.turns, turn, t => ({ ...t, status, endedAt: time })) },
        emit(type, { runId: turn, status: kind, error: status === 'failed' ? sanitize(String(data.reason?.message ?? kind)) : null }))
    }
    case 'tool/call': {
      const name = String(data.name ?? '')
      const parsed = parseArgs(data.arguments)
      const args = name === planningUpdate ? { projectId: safeProject(parsed?.projectId) } : parsed
      const materialIds = uniq([
        ...(Array.isArray(args.items) ? args.items.map((i: any) => String(i.materialId)) : []),
        ...(Array.isArray(args.materials) ? args.materials.map((m: any) => String(m.materialId)) : []),
      ])
      const taskIds = strings(args.taskIds)
      const previousFailure = [...state.calls].reverse().find(c => c.name === name && (c.status === 'failed' || c.status === 'denied')
        && (materialIds.length === 0 || c.materialIds.some(m => materialIds.includes(m))))
      const record: CallRecord = {
        callId: String(data.callId), seq: event.seq, turn: Number(data.turn ?? state.activeTurn ?? 0), name, status: 'running',
        startedAt: time, endedAt: null, input: summarizeInput(name, args), output: null, error: null, materialIds, taskIds,
        roles: uniq(Array.isArray(args.items) ? args.items.map((i: any) => String(i.role ?? 'suite')) : []),
        prompts: imagePrompts(args), provider: typeof args.provider === 'string' ? args.provider : null, approval: null,
        refs: refsOf(args), artifacts: [], retryOf: previousFailure?.callId ?? null,
      }
      const projectId = typeof args.projectId === 'string' ? args.projectId : state.projectId
      return withEvents({ ...state, projectId, calls: cap([...state.calls, record], MAX_CALLS) },
        emit('tool.started', { projectId, toolCallId: record.callId, toolName: name, runId: record.turn, status: 'running', inputSummary: record.input, materialIds, taskIds }))
    }
    case 'approval/asked': {
      const callId = String(data.callId)
      const call = state.calls.find(c => c.callId === callId)
      if (!call) return state
      const approval = { id: String(data.id), reason: call.name === planningUpdate ? '更新策划数据' : sanitize(String(data.reason ?? '')), askedAt: time, decidedAt: null, outcome: null }
      return withEvents({ ...state, calls: replaceCall(state.calls, callId, c => ({ ...c, status: 'awaiting_approval', approval })) },
        emit('approval.requested', { toolCallId: callId, toolName: String(data.toolName ?? ''), status: 'pending', inputSummary: approval.reason }))
    }
    case 'approval/decided': {
      const id = String(data.id)
      const call = state.calls.find(c => c.approval?.id === id)
      if (!call) return state
      const outcome = String(data.outcome ?? '')
      const allowed = outcome.startsWith('allowed')
      return withEvents({
        ...state,
        calls: replaceCall(state.calls, call.callId, c => ({ ...c, status: allowed ? 'running' : outcome === 'cancelled' ? 'interrupted' : outcome === 'unavailable' ? 'failed' : 'denied', endedAt: allowed ? null : time, approval: { ...c.approval!, decidedAt: time, outcome } })),
      }, emit('approval.resolved', { toolCallId: call.callId, toolName: call.name, status: outcome, materialIds: call.materialIds }))
    }
    case 'tool/result': {
      const message = data.message ?? {}
      const callId = String(message.toolCallId ?? message.source?.callId ?? '')
      const call = state.calls.find(c => c.callId === callId)
      if (!call) return state
      const planning = call.name === planningUpdate
      const text = resultText(message)
      const failed = message.isError === true || Boolean(data.error)
      const errorText = data.error ? `${data.error.code ?? data.error.name ?? 'error'}${data.error.reason ? `：${data.error.reason}` : ''}` : text
      const meta = !planning && data.meta && typeof data.meta === 'object' ? data.meta : null
      const metaTasks: any[] = Array.isArray(meta?.tasks) ? meta.tasks : []
      const prompts = metaTasks.map(t => ({ taskId: String(t.taskId), materialId: String(t.materialId), role: String(t.role ?? 'suite'), prompt: sanitize(String(t.prompt ?? ''), PROMPT_LIMIT) }))
      const taskIds = uniq([...call.taskIds, ...prompts.map(p => p.taskId)])
      const materialIds = uniq([...call.materialIds, ...prompts.map(p => p.materialId)])
      const resultCode = data.error?.code ?? text.trim()
      const code = failed && /^[A-Z][A-Z0-9_]*$/.test(resultCode) ? resultCode : null
      const denied = call.status === 'denied' || code === 'APPROVAL_REJECTED'
      const status: CallStatus = denied ? 'denied' : failed ? 'failed' : 'succeeded'
      const artifacts = artifactsOf(meta, `svg:${state.sessionId}:${callId}`)
      const error = failed && !denied ? (planning ? '请在策划工作台核对结果' : code ? toolErrorLabel(code) : sanitize(errorText)) : null
      const output = denied ? toolErrorLabel('APPROVAL_REJECTED') : planning ? planningReceipt(text, call.refs.projectId) : code ? toolErrorLabel(code)
        : artifacts.length ? `${artifacts.length} 张图片 · ${artifacts[0]!.provider ?? ''}/${artifacts[0]!.model ?? ''}` : summarizeOutput(call.name, text)
      const projectId = typeof meta?.projectId === 'string' ? meta.projectId
        : (!failed && call.name === 'study_create_project' && /（(p_[A-Za-z0-9]+)）/.exec(text)?.[1]) || state.projectId
      const next = replaceCall(state.calls, callId, c => ({
        ...c, status, endedAt: time, output, error, taskIds, materialIds,
        prompts: prompts.length ? prompts : c.prompts, provider: typeof meta?.provider === 'string' ? meta.provider : artifacts[0]?.provider ?? c.provider, artifacts,
        roles: prompts.length ? uniq(prompts.map(p => p.role)) : c.roles,
      }))
      const events = [emit(status === 'denied' ? 'tool.denied' : failed ? 'tool.failed' : 'tool.completed', {
        projectId, toolCallId: callId, toolName: call.name, runId: call.turn, status, outputSummary: output, taskIds, materialIds, error,
      })]
      if (!failed && prompts.length) events.push(emit('artifact.created', { projectId, toolCallId: callId, toolName: call.name, runId: call.turn, status: 'submitted', taskIds: prompts.map(p => p.taskId), materialIds }))
      if (!failed && artifacts.length) events.push(emit('artifact.created', { projectId, toolCallId: callId, toolName: call.name, runId: call.turn, status: 'attached', taskIds: artifacts.map(a => a.attachmentId), outputSummary: output }))
      return withEvents({ ...state, projectId, calls: next }, ...events)
    }
    case 'user/message': {
      if (data.source?.kind !== 'user') return state
      const text = resultText(data)
      const d = state.decisions
      const resolved = (status: string, fields: Partial<ExecutionEvent> = {}) => emit('approval.resolved', { status, ...fields })
      if (text.startsWith(PLAN_CONFIRMED)) {
        const projectId = /（项目 (p_[A-Za-z0-9]+)）/.exec(text)?.[1] ?? state.projectId
        return withEvents({ ...state, projectId, decisions: { ...d, planConfirmedAt: time } }, resolved('plan_confirmed', { projectId }))
      }
      const kv = KEY_VISUAL.exec(text)
      if (kv) return withEvents({ ...state, decisions: { ...d, keyVisual: { taskId: kv[1]!, at: time } } }, resolved('key_visual_selected', { taskIds: [kv[1]!] }))
      if (text.startsWith(REVIEW_APPROVED)) return withEvents({ ...state, decisions: { ...d, review: { decision: 'approve', at: time, comment: null } } }, resolved('review_approved'))
      if (text.startsWith(REVIEW_REVISE)) {
        const comment = sanitize(text.slice(REVIEW_REVISE.length))
        return withEvents({ ...state, decisions: { ...d, review: { decision: 'revise', at: time, comment } } }, resolved('review_revise', { inputSummary: comment }))
      }
      return state
    }
    default:
      return state
  }
}

export function foldAll(sessionId: string, events: Iterable<FoldEvent>): ExecutionState {
  let state = initialState(sessionId)
  for (const event of events) state = foldEvent(state, event)
  return state
}

/**
 * 超时兜底（P-D 保险2，2026-12-06）：纯推导、不写回。
 *
 * turn/call 的状态由事件流折叠而来；事件流中断（崩溃/断网/插件崩）时
 * 不会产生新事件，状态永远卡在 running——前端永远转圈。
 * 这里在读取侧补救：running 且心跳（最近事件时间或 turn 开始时间，取较新者）
 * 距今超过阈值，即推导为 interrupted。真活着的任务有心跳事件不会误伤。
 * 阈值 = guard 任务超时（15min）+ 1 分钟余量。
 */
export const RUN_TIMEOUT_BACKSTOP_MS = 16 * 60_000

export function backstopExecutionState<S extends ExecutionState>(state: S, nowMs: number): S {
  const beatCandidates: number[] = []
  for (const turn of state.turns) if (turn.startedAt) beatCandidates.push(turn.startedAt)
  for (const event of state.events) if (event.timestamp) beatCandidates.push(event.timestamp)
  const lastBeat = beatCandidates.length ? Math.max(...beatCandidates) : 0
  if (!lastBeat || nowMs - lastBeat < RUN_TIMEOUT_BACKSTOP_MS) return state
  let changed = false
  const turns = state.turns.map(t => {
    if (t.status !== 'running') return t
    changed = true
    return { ...t, status: 'interrupted' as const }
  })
  const calls = state.calls.map(c => {
    if (c.status !== 'running' && c.status !== 'awaiting_approval') return c
    changed = true
    return { ...c, status: 'interrupted' as const }
  })
  return changed ? { ...state, turns, calls, activeTurn: null } : state
}
