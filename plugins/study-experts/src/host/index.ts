import { z } from 'zod'
import type { IncomingMessage, ServerResponse } from 'node:http'
import { createHash } from 'node:crypto'
import { catalogPath } from '../shared/catalog.ts'
import { createCatalog } from './catalog.ts'

export { createCatalog }

interface Message { id: string; role: string; source: { kind: string; rpcId?: string; studyExpertProjectId?: string | null } }
interface Request { signal: AbortSignal; sessionId: string; messages: readonly Message[]; tools?: readonly {name: string}[] }
interface Session { id: string }
interface Agent { session: Session }
interface Step { agent: Agent; signal: AbortSignal; messages: readonly Message[] }
const toolKinds = ['read','write','generate'] as const
interface Authorization { sessionId: string; name: string; args: unknown; kind: typeof toolKinds[number] }

// Host-only projection. Replay restores the exact message binding, never text or attachments.
// The controller decides whether retry is allowed. Only a failed turn is resumable.
const binding = z.object({
  id: z.string(), source: z.object({ kind: z.literal('user'), rpcId: z.string().optional() }),
  projectId: z.string().nullish(),
})
const stateSchema = z.object({ current: binding.nullable(), failed: binding.nullable(), hasExpert: z.boolean() })
type BindingState = z.infer<typeof stateSchema>
type SessionEvent =
  | { type: 'turn/start' }
  | { type: 'turn/end'; data: { reason: { kind: string } } }
  | { type: 'user/message'; surfaceOp?: string; data: Message }

const taskProjection = {
  key: 'studyExpertTask', stateVersion: 3, stateSchema,
  init: (): BindingState => ({ current: null, failed: null, hasExpert: false }),
  apply(state: BindingState, event: SessionEvent): BindingState {
    if (event.type === 'turn/start') return { ...state, current: null }
    if (event.type === 'turn/end') {
      return { ...state, current: null, failed: event.data.reason.kind === 'error' ? state.current : null }
    }
    if (event.type !== 'user/message' || event.surfaceOp !== 'append') return state
    const {id, source} = event.data
    if (source.kind === 'retry') return { ...state, current: state.failed, failed: null }
    if (source.kind !== 'user') return state
    return { hasExpert: state.hasExpert || !!source.rpcId?.startsWith('study-expert/'), current: {
      id, source: {kind: 'user', rpcId: source.rpcId}, projectId: source.studyExpertProjectId ?? null,
    }, failed: null }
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
  events: {dispatch(type: 'bail', args: string[]): unknown[]}
  tools: {guard(check: (exec: {agent?: Agent; name: string; arguments: unknown}) => string | undefined): void}
  bail(name: 'study-experts/bound-project', input: {sessionId: string}): string | undefined
  bail(name: 'study-experts/authorize-tool', input: Authorization): unknown
  on(name: 'study-experts/draft-task', callback: (input: {agent: Agent; name: string; args: unknown}) => string | undefined): void
  on(name: 'study-experts/active-role', callback: (input: {agent: Agent}) => string | undefined): void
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

// A checkpoint can mix roles and replace the original user messages. Remember that
// this session used experts even after compaction, and only replay attributable turns.
function projectHistory(messages: readonly Message[], current: BindingState['current']) {
  const scope = (rpcId?: string) => rpcId?.startsWith('study-expert/') ? rpcId.slice(0, rpcId.lastIndexOf('/')) : undefined
  const active = scope(current?.source.rpcId)
  let visible = false
  return messages.filter(({role, source}) => {
    if (role === 'system' || role === 'developer') return true
    if (source.kind === 'user') {
      visible = scope(source.rpcId) === active &&
        (source.studyExpertProjectId ?? null) === (current?.projectId ?? null)
      return true
    }
    if (source.kind === 'compact-checkpoint') visible = false
    return visible
  })
}

export const inject = ['llm', 'tools', 'sessionProjections', 'webServer']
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
  // Read the same admitted message for both model dispatch and execution. A driver
  // may reuse a signal across turns, so only use it to locate the owning session.
  const sessions = new WeakMap<AbortSignal, Session>()
  const offered = new WeakMap<Session, Set<string>>()
  ctx.on('agent/pre-step', async ({agent, messages, signal}, next) => {
    const decision = await next()
    const input = messages.findLast(m => m.source.kind === 'user' || m.source.kind === 'retry')
    if (input?.source.kind === 'retry' && !tasks.stateOf(agent.session).failed) {
      throw new Error('无法恢复原任务，请重新发送')
    }
    offered.delete(agent.session)
    sessions.set(signal, agent.session)
    return decision
  })
  function currentTask(session: Session) {
    const message = tasks.stateOf(session).current
    const rpcId = message?.source.rpcId
    if (!message || !rpcId?.startsWith('study-expert/')) return
    const {id, version} = parseSelection(session.id, rpcId)
    return {message, pack:catalog.forTask(id, version)}
  }
  const projectChanged = '项目关联已变化，请确认项目后重新发送。'
  function projectHasChanged(sessionId: string, projectId?: string | null) {
    return (ctx.bail('study-experts/bound-project', {sessionId}) ?? null) !== (projectId ?? null)
  }
  ctx.on('study-experts/active-role', ({agent}) => currentTask(agent.session)?.pack.card.id)
  function denied(agent: Agent, task: NonNullable<ReturnType<typeof currentTask>>, name: string, args: unknown) {
    const kind = toolKinds.find(k => task.pack.manifest.tools[k].includes(name))
    if (!kind) return '当前专家未声明此工具，不能执行。'
    const sessionId = agent.session.id
    const unavailable = '专家工具授权不可用，请先咨询。'
    try {
      if (projectHasChanged(sessionId, task.message.projectId)) return projectChanged
      if (!offered.get(agent.session)?.has(name)) return unavailable
      const decision = ctx.bail('study-experts/authorize-tool', {sessionId, name, args, kind})
      if (decision !== true) return typeof decision === 'string' && decision ? decision : unavailable
    } catch {
      return unavailable
    }
  }
  ctx.tools.guard(({agent, name, arguments:args}) => {
    if (!agent) return
    const task = currentTask(agent.session)
    if (task) return denied(agent, task, name, args)
  })
  // 恢复只重发已授权的请求。工具执行期间仍需核对原消息、岗位工具和工作台项目。
  ctx.on('study-experts/draft-task', ({agent, name, args}) => {
    const task = currentTask(agent.session)
    if (task && !denied(agent, task, name, args)) return task.message.id
  })
  ctx.on('study-experts/project', ({signal, sessionId, messages, tools:requestTools = []}) => {
    const session = sessions.get(signal)
    if (!session) return
    const state = tasks.stateOf(session)
    if (!state.hasExpert) return
    const history = projectHistory(messages, state.current)
    const task = currentTask(session)
    if (!task) return {messages:history}
    const {message, pack} = task
    if (session.id !== sessionId ||
        !messages.some(m => m.id === message.id && m.source.rpcId === message.source.rpcId)) {
      throw new Error('专家任务与当前消息不匹配，请重新发送')
    }
    const {card, instructions, manifest} = pack
    const allowed = new Set(Object.values(manifest.tools).flat())
    const installed = ctx.events.dispatch('bail', ['study-experts/authorize-tool']).length > 0
    const moved = projectHasChanged(sessionId, message.projectId)
    const project = moved ? projectChanged : message.projectId
      ? '当前任务关联的项目编号为 ' + JSON.stringify(message.projectId) + '，只能使用此编号。'
      : '当前未关联项目，可先咨询。如需保存，请用户在工作台关联项目后重新发送。'
    const tools = installed && !moved ? requestTools.filter(tool => allowed.has(tool.name)) : []
    offered.set(session, new Set(tools.map(tool => tool.name)))
    return {
      messages:history, tools,
      source: { kind: 'study-expert', expert: card.id, version: card.version, messageId: message.id },
      content: [{ type: 'text', text: '本次任务的专业角色为' + card.name + '。\n' + instructions + '\n' +
        project + '\n仅提供建议或草稿，遵守原有权限、审批与费用确认要求。' }],
    }
  })
}
