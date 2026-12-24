import { z } from 'zod'
import type { IncomingMessage, ServerResponse } from 'node:http'
import { createHash } from 'node:crypto'
import { catalogPath } from '../shared/catalog.ts'
import { createCatalog } from './catalog.ts'

export { createCatalog }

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
  webServer: {
    register(route: {kind: 'exact'; path: string; handler(req: IncomingMessage, res: ServerResponse): void}): () => void
  }
  effect(setup: () => () => void, label: string): void
  logger?: {warn(message: string): void}
  sessionProjections: {
    register(projection: typeof taskProjection): PromiseLike<{ stateOf(session: Session): BindingState }>
  }
  on(name: 'agent/pre-step', callback: (step: Step, next: () => Promise<unknown>) => Promise<unknown>): void
  on(name: 'study-experts/validate', callback: (submission: {sessionId: string; rpcId: string}) => true): void
  on(name: 'study-experts/project', callback: (request: Request) => unknown): void
}

function parseSelection(sessionId: string, rpcId: string) {
  const [prefix, format, session, key, version, nonce, ...extra] = rpcId.split('/')
  if (prefix !== 'study-expert' || format !== 'v1' || session !== encodeURIComponent(sessionId) ||
      !key || !version || !nonce || extra.length) {
    throw new Error('专家任务与当前消息不匹配，请重新发送')
  }
  return {id:key, version}
}

export const inject = ['llm', 'sessionProjections', 'webServer']
export async function apply(ctx: Host, config?: {directory?: string}) {
  const catalog = createCatalog(config?.directory)
  const refresh = () => catalog.refresh(message => (ctx.logger ?? console).warn('study-experts: ' + message))
  refresh()
  ctx.effect(() => ctx.webServer.register({
    kind: 'exact', path: catalogPath,
    handler(req, res) {
      res.setHeader('Cache-Control', 'private, no-cache')
      if (req.method !== 'GET') {
        res.writeHead(405, {Allow:'GET'}).end()
        return
      }
      const body = JSON.stringify(refresh().cards)
      const etag = '"' + createHash('sha256').update(body).digest('hex') + '"'
      res.setHeader('ETag', etag)
      if (req.headers['if-none-match'] === etag) {
        res.writeHead(304).end()
        return
      }
      res.writeHead(200, {'Content-Type':'application/json; charset=utf-8'}).end(body)
    },
  }), 'study-experts: catalog')
  const tasks = await ctx.sessionProjections.register(taskProjection)
  ctx.on('study-experts/validate', ({sessionId, rpcId}) => {
    const {id, version} = parseSelection(sessionId, rpcId)
    refresh()
    catalog.active(id, version)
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
    const {id, version} = parseSelection(sessionId, rpcId)
    const {card, instructions} = catalog.forTask(id, version)
    return {
      source: { kind: 'study-expert', expert: id, version, messageId: message.id },
      content: [{ type: 'text', text: '本次任务的专业角色为' + card.name + '。\n' + instructions + '\n' +
        '仅提供建议或草稿，遵守原有权限、审批与费用确认要求。' }],
    }
  })
}
