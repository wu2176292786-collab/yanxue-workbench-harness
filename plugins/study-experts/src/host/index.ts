import { z } from 'zod'
import { experts, type ExpertId } from '../shared/catalog.ts'

const instructions: Record<ExpertId, string> = {
  'handbook-designer': '依据已确认的活动方案，按学段设计行前、行中、行后的观察和记录任务。区分学生版与教师版，缺失事实先询问，不披露内部报价。',
  'resource-coordinator': '先核对学生、教师与随行人员总数和每场限额，再安排分批、车辆及轮转。未核实的档期、车价和容量明确标为待确认。',
}

interface Message { id: string; source: { kind: string; rpcId?: string } }
interface Request { signal: AbortSignal; sessionId: string; messages: readonly Message[] }
interface Session { id: string }
interface Step extends Omit<Request, 'sessionId'> { agent: { session: Session }; turn: number }

// Host-only projection. Replay restores the exact message binding, never text or attachments.
// The controller decides whether retry is allowed. Only a failed turn is resumable.
const binding = z.object({ id: z.string(), source: z.object({ kind: z.literal('user'), rpcId: z.string().optional() }) })
const stateSchema = z.object({ current: binding.nullable(), failed: binding.nullable() })
type BindingState = z.infer<typeof stateSchema>
type SessionEvent =
  | { type: 'turn/start' }
  | { type: 'turn/end'; data: { reason: { kind: string } } }
  | { type: 'user/message'; surfaceOp?: string; data: Message }

const taskProjection = {
  key: 'studyExpertTask', stateVersion: 1, stateSchema,
  init: (): BindingState => ({ current: null, failed: null }),
  apply(state: BindingState, event: SessionEvent): BindingState {
    if (event.type === 'turn/start') return { current: null, failed: state.failed }
    if (event.type === 'turn/end') {
      return { current: null, failed: event.data.reason.kind === 'error' ? state.current : null }
    }
    if (event.type !== 'user/message' || event.surfaceOp !== 'append') return state
    const {id, source} = event.data
    if (source.kind === 'retry') return { current: state.failed, failed: null }
    if (source.kind !== 'user') return state
    return { current: {id, source: {kind: 'user', rpcId: source.rpcId}}, failed: null }
  },
}

interface Host {
  sessionProjections: {
    register(projection: typeof taskProjection): PromiseLike<{ stateOf(session: Session): BindingState }>
  }
  on(name: 'agent/pre-step', callback: (step: Step, next: () => Promise<unknown>) => Promise<unknown>): void
  on(name: 'study-experts/validate', callback: (submission: {sessionId: string; rpcId: string}) => true): void
  on(name: 'study-experts/project', callback: (request: Request) => unknown): void
}

function resolveExpert(sessionId: string, rpcId: string) {
  const [prefix, format, session, key, version, nonce, ...extra] = rpcId.split('/')
  if (prefix !== 'study-expert' || format !== 'v1' || session !== encodeURIComponent(sessionId) ||
      !Object.hasOwn(experts, key) || !nonce || extra.length) {
    throw new Error('专家任务与当前消息不匹配，请重新发送')
  }
  const id = key as ExpertId
  if (experts[id].version !== version) throw new Error('专家版本不可用，请刷新工作台')
  return {id, version}
}

export const inject = ['llm', 'sessionProjections']
export async function apply(ctx: Host) {
  const tasks = await ctx.sessionProjections.register(taskProjection)
  ctx.on('study-experts/validate', ({sessionId, rpcId}) => {
    resolveExpert(sessionId, rpcId)
    return true
  })
  // A driver can reuse its signal across queued turns. Rebind only on a new turn or new input.
  const active = new WeakMap<AbortSignal, { turn: number; session: string; message?: Message }>()
  ctx.on('agent/pre-step', async ({agent, messages, signal, turn}, next) => {
    const decision = await next()
    const input = messages.findLast(m => m.source.kind === 'user' || m.source.kind === 'retry')
    let message = input
    if (input?.source.kind === 'retry') {
      const original = tasks.stateOf(agent.session).failed
      if (!original) throw new Error('无法恢复原任务，请重新发送')
      message = original
    }
    if (message || active.get(signal)?.turn !== turn) {
      active.set(signal, {turn, session: agent.session.id, message})
    }
    return decision
  })
  ctx.on('study-experts/project', ({signal, sessionId, messages}) => {
    const current = active.get(signal)
    const message = current?.message
    const rpcId = message?.source.rpcId
    if (!message || !rpcId?.startsWith('study-expert/')) return
    if (current.session !== sessionId ||
        !messages.some(m => m.id === message.id && m.source.rpcId === rpcId)) {
      throw new Error('专家任务与当前消息不匹配，请重新发送')
    }
    const {id, version} = resolveExpert(sessionId, rpcId)
    return {
      source: { kind: 'study-expert', expert: id, version, messageId: message.id },
      content: [{ type: 'text', text: '本次任务的专业角色为' + experts[id].name + '。' + instructions[id] +
        '仅提供建议或草稿，遵守原有权限、审批与费用确认要求。' }],
    }
  })
}
