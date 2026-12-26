import { expertTool, type ModelTool } from './tool-view.ts'
import { pilotKind, pilotTask, promptDigest, type PilotBinding } from './pilot.ts'
import { z } from 'zod'
import type { IncomingMessage, ServerResponse } from 'node:http'
import { createHash } from 'node:crypto'
import { catalogPath } from '../shared/catalog.ts'
import { createCatalog } from './catalog.ts'

export { createCatalog }

interface Message { content?: readonly { type: string; text?: string }[]; id: string; role: string; source: { kind: string; sections?: {name:string; text:string}[]; rpcId?: string; studyExpertProjectId?: string | null } }
interface Request { signal: AbortSignal; sessionId: string; messages: readonly Message[]; tools?: readonly ModelTool[] }
interface Session { id: string; deriveMessages(): readonly Message[] }
interface Agent { session: Session }
interface Step { agent: Agent; signal: AbortSignal; messages: readonly Message[] }
const toolKinds = ['read','write','generate'] as const
interface Authorization { sessionId: string; name: string; args: unknown; kind: typeof toolKinds[number] }

// Host-only projection. Replay restores the exact message binding, never text or attachments.
// The controller decides whether retry is allowed. Only a failed turn is resumable.
const binding = z.object({
  id: z.string(), source: z.object({ kind: z.literal('user'), rpcId: z.string().optional() }),
  projectId: z.string().nullish(), digest: z.string().optional(), imageRow: z.string().optional(),
})
const stateSchema = z.object({ current: binding.nullable(), failed: binding.nullable(), firstId: z.string().optional(), hasExpert: z.boolean() })
type BindingState = z.infer<typeof stateSchema>
type SessionEvent =
  | { type: 'turn/start' }
  | { type: 'turn/end'; data: { reason: { kind: string } } }
  | { type: 'user/message'; surfaceOp?: string; data: Message }

const taskProjection = {
  key: 'studyExpertTask', stateVersion: 4, stateSchema,
  init: (): BindingState => ({ current: null, failed: null, hasExpert: false }),
  apply(state: BindingState, event: SessionEvent): BindingState {
    if (event.type === 'turn/start') return { ...state, current: null }
    if (event.type === 'turn/end') {
      return { ...state, current: null, failed: event.data.reason.kind === 'error' ? state.current : null }
    }
    if (event.type !== 'user/message' || event.surfaceOp !== 'append') return state
    const {id, source} = event.data
    if (source.kind === 'retry') return { ...state, current: state.failed && {...state.failed, imageRow: undefined}, failed: null }
    if (source.kind !== 'user') return state
    const content = event.data.content
    const digest = content?.length === 1 && content[0]?.type === 'text' && content[0].text
      ? promptDigest(content[0].text) : undefined
    // Only an entire, single-block user command can authorize one project row.
    const command = digest && content?.[0]?.text?.trim().match(/^确认生成 (p_[A-Za-z0-9]+) (pm_[A-Za-z0-9]+)$/)
    const imageRow = command && command[1] === source.studyExpertProjectId ? command[2] : undefined
    return { firstId:state.firstId ?? id, hasExpert: state.hasExpert || !!source.rpcId?.startsWith('study-expert/'), current: {
      id, digest, imageRow, source: {kind: 'user', rpcId: source.rpcId}, projectId: source.studyExpertProjectId ?? null,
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
  tools: {guard(check: (exec: {agent?: Agent; name: string; arguments: unknown}) => {reason:string; info:{name:string; code:string}} | undefined): void}
  bail(name: 'study-experts/bound-project', input: {sessionId: string}): string | undefined
  bail(name: 'study-experts/attachment-access', input: { sessionId: string; projectId: string; signal: AbortSignal }): Promise<boolean> | undefined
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

function projectHint(id: string) {
  return '当前任务关联的项目编号为 ' + JSON.stringify(id) + '，只能使用此编号。'
}

function roleScope(rpcId?: string) {
  return rpcId?.startsWith('study-expert/') ? rpcId.slice(0, rpcId.lastIndexOf('/')) : undefined
}

function hasProjectFiles(messages: readonly Message[], projectId: string, rpcId?: string) {
  const role = roleScope(rpcId)
  return messages.some(m => m.source.kind === 'user' && m.source.studyExpertProjectId === projectId &&
    roleScope(m.source.rpcId) === role && m.content?.some(block => block.type !== 'text'))
}

// A checkpoint can mix roles and replace the original user messages. Remember that
// this session used experts even after compaction, and only replay attributable turns.
function projectHistory(messages: readonly Message[], current: BindingState['current'], moved: boolean, inaccessible: boolean) {
  const active = roleScope(current?.source.rpcId)
  let visible = false
  return messages.flatMap((message): Message[] => {
    const {role, source} = message
    if (role === 'system' || role === 'developer') return [message]
    if (source.kind === 'user') {
      // Failed attachment checks hide earlier replies, but the live turn still needs its tool results.
      visible = !moved && (!inaccessible || message.id === current?.id) && roleScope(source.rpcId) === active &&
        (source.studyExpertProjectId ?? null) === (current?.projectId ?? null)
      // Keep only authored text outside the live project and role. Never edit the log.
      if (visible && !inaccessible && (current?.projectId || (!active && message.id === current?.id))) return [message]
      const content = message.content?.filter(block => block.type === 'text')
        .map(({text}) => ({type:'text', text}))
      return content?.length ? [{...message, content}] : []
    }
    if (active && source.kind === 'runtime-context' && source.sections) {
      if (!visible) return []
      const sections = source.sections.filter(s => !['study:image-routing','study:archive-discipline'].includes(s.name) &&
        !s.name.startsWith('dsh-image-gen:'))
      if (!sections.length) return []
      const text = '<system-reminder>\n' + sections.map(s => s.text).join('\n\n') + '\n</system-reminder>'
      return [{...message,source:{...source,sections},content:[{type:'text',text}]}]
    }
    if (active && ['skill-catalog','repeat-tool-reminder'].includes(source.kind)) return []
    if (source.kind === 'compact-checkpoint') visible = false
    return visible ? [message] : []
  })
}

export const inject = ['llm', 'tools', 'sessionProjections', 'webServer']
export async function apply(ctx: Host, config?: {directory?: string; pilot?: PilotBinding[]}) {
  if (process.env.YX_EXPERT_PROFILE === 'study-production' &&
      (config?.pilot !== undefined || config?.directory !== undefined || process.env.YX_EXPERT_PILOT_BINDINGS !== undefined))
    throw Error('生产工作台只允许内置专家，不接受试点评测配置')
  const pilot: PilotBinding[] | undefined = process.env.YX_EXPERT_PROFILE === 'study-experts'
    ? JSON.parse(process.env.YX_EXPERT_PILOT_BINDINGS || '[]') : config?.pilot
  if (process.env.YX_EXPERT_PROFILE === 'study-experts' || pilot) {
    const rows = z.array(z.object({
      session:z.string().min(1), project:z.string().min(1), task:z.string().regex(/^[a-f0-9]{64}$/), expires:z.number().int(),
      role:z.enum(['material-designer','cost-estimator','resource-coordinator','planning-designer',
        'course-designer','handbook-designer','safety-reviewer']), expert:z.string().nullable(),
    }).strict()).max(28).parse(pilot)
    for (const key of ['session','project','task'] as const)
      if (new Set(rows.map(b => b[key])).size !== rows.length) throw Error('评测配置存在重复授权')
  }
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
  const verifiedFiles = new WeakMap<AbortSignal, string>()
  // Retry uses the same user message. Remember exposure, never attachment contents.
  const fileTurn = new WeakMap<Session, { id: string; exposed: boolean }>()
  const offered = new WeakMap<Session, Set<string>>()
  ctx.on('agent/pre-step', async ({agent, messages, signal}, next) => {
    const decision = await next()
    const input = messages.findLast(m => m.source.kind === 'user' || m.source.kind === 'retry')
    if (input?.source.kind === 'retry' && !tasks.stateOf(agent.session).failed) {
      throw new Error('无法恢复原任务，请重新发送')
    }
    offered.delete(agent.session)
    sessions.set(signal, agent.session)
    verifiedFiles.delete(signal)
    // The incoming turn has not been appended to the session yet.
    const state = tasks.stateOf(agent.session)
    const prior = input?.source.kind === 'retry' ? state.failed : state.current
    const user = input?.source.kind === 'user' ? input.source : undefined
    const projectId = user ? user.studyExpertProjectId : prior?.projectId
    const rpcId = user ? user.rpcId : prior?.source.rpcId
    if (!pilot && projectId && (hasProjectFiles(messages, projectId, rpcId) ||
        hasProjectFiles(agent.session.deriveMessages(), projectId, rpcId))) {
      try {
        const allowed = await ctx.bail('study-experts/attachment-access', {
          sessionId: agent.session.id, projectId, signal: AbortSignal.any([signal, AbortSignal.timeout(3000)]),
        })
        if (allowed === true) verifiedFiles.set(signal, projectId)
      } catch { /* Fail closed, without exposing project errors to the model. */ }
    }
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
    if (!kind) return '当前专家未声明此工具，不能执行。仅使用本轮工具，缺少信息请直接说明，禁止猜测工具名。'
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
  function pilotRole(session: Session) {
    const {current:message,firstId} = tasks.stateOf(session)
    const card = currentTask(session)?.pack.card
    const role = card?.id ?? null
    const match = pilot?.find(b => b.session === session.id)
    if (match && message?.projectId && match.project === message.projectId &&
        message.source.rpcId && message.id === firstId && message.digest &&
        pilotTask(session.id, message.projectId, role, card?.version ?? null, message.digest) === match.task &&
        match.expert === role && (!role || match.role === role) &&
        Number.isSafeInteger(match.expires) && match.expires > Date.now() &&
        !projectHasChanged(session.id, message.projectId)) return match.role
  }
  function pilotDenial(agent: Agent | undefined, name: string, args: unknown) {
    if (!pilot) return
    const error = '评测任务未授权此操作。'
    if (!agent || !offered.get(agent.session)?.has(name)) return error
    const session = agent.session
    const role = pilotRole(session)
    const kind = role && pilotKind(role, name)
    if (!kind || !args || typeof args !== 'object' || 'requestUnlock' in args) return error
    if (kind !== 'generate' && (!('projectId' in args) ||
        args.projectId !== tasks.stateOf(session).current?.projectId)) return error
    if (ctx.bail('study-experts/authorize-tool', {sessionId:session.id,name,args,kind}) !== true) return error
  }
  ctx.tools.guard(({agent, name, arguments:args}) => {
    const blocked = pilotDenial(agent, name, args)
    const reject = (reason:string) => ({reason,info:{name:'StudyExpertPolicy',code:'STUDY_EXPERT_DENIED'}})
    if (blocked) return reject(blocked)
    if (name === 'study_generate_approved_image') {
      if (!agent) return reject('生成缺少用户任务。')
      const current = tasks.stateOf(agent.session).current
      if (!current?.imageRow || !current.projectId || !args || typeof args !== 'object' ||
          !('rowId' in args) || args.rowId !== current.imageRow || !('projectId' in args) ||
          args.projectId !== current.projectId || projectHasChanged(agent.session.id, current.projectId))
        return reject('本轮未授权生成该行。批准清单后，请用户单独发送「确认生成 项目编号 行编号」。')
    }
    if (!agent) return
    const task = currentTask(agent.session)
    const reason = task && denied(agent, task, name, args)
    if (reason) return reject(reason)
  })
  // 恢复只重发已授权的请求。工具执行期间仍需核对原消息、岗位工具和工作台项目。
  ctx.on('study-experts/draft-task', ({agent, name, args}) => {
    const task = currentTask(agent.session)
    if (task && !pilotDenial(agent, name, args) && !denied(agent, task, name, args)) return task.message.id
  })
  ctx.on('study-experts/project', ({signal, sessionId, messages, tools:requestTools = []}) => {
    const session = sessions.get(signal)
    if (!session) return
    const state = tasks.stateOf(session)
    if (!pilot && !state.hasExpert && !messages.some(m => m.source.studyExpertProjectId ||
        (m.source.kind === 'user' && m.id !== state.current?.id && m.content?.some(b => b.type !== 'text')))) return
    const moved = projectHasChanged(sessionId, state.current?.projectId)
    const role = pilot && session.id === sessionId && pilotRole(session)
    const inaccessible = !!state.current?.projectId && verifiedFiles.get(signal) !== state.current.projectId &&
      hasProjectFiles(messages, state.current.projectId, state.current.source.rpcId)
    if (!pilot && state.current?.projectId) {
      const id = state.current.id
      const previous = fileTurn.get(session)
      if (!moved && verifiedFiles.get(signal) === state.current.projectId) {
        fileTurn.set(session, { id, exposed: true })
      } else if (inaccessible || (previous?.id === id && previous.exposed)) {
        // After a session reload, existing calls may already contain extracted text.
        const index = messages.findIndex(m => m.id === id)
        const exposed = previous?.id === id ? previous.exposed : index < 0 ||
          messages.slice(index + 1).some(m => m.role === 'assistant' || m.role === 'tool')
        if (exposed) throw new Error('附件读取权限已变化，请核对已执行的操作后重新发送。')
        fileTurn.set(session, { id, exposed: false })
      }
    }
    const history = projectHistory(messages, state.current, moved || (!!pilot && !role), inaccessible)
    const task = currentTask(session)
    if (pilot) {
      requestTools = role ? requestTools.filter(tool => pilotKind(role, tool.name)) : []
      offered.set(session, new Set(requestTools.map(tool => tool.name)))
      if (!task) {
        // Project only the verified binding. Do not change the signed prompt, log or role.
        const current = state.current
        if (role && current?.projectId) {
          const hint = {type:'text', text:'\n' + projectHint(current.projectId)}
          const projected = history.map(m => m.id === current.id && m.source.kind === 'user' &&
            m.source.rpcId === current.source.rpcId ? {...m, content:[...m.content ?? [], hint]} : m)
          return {messages:projected, tools:requestTools}
        }
        return {messages:history, tools:requestTools}
      }
    }
    if (!task) return {messages:history}
    const {message, pack} = task
    if (session.id !== sessionId ||
        !messages.some(m => m.id === message.id && m.source.rpcId === message.source.rpcId)) {
      throw new Error('专家任务与当前消息不匹配，请重新发送')
    }
    const {card, instructions, manifest} = pack
    const allowed = new Set(Object.values(manifest.tools).flat())
    if (!message.imageRow) allowed.delete('study_generate_approved_image')
    const installed = ctx.events.dispatch('bail', ['study-experts/authorize-tool']).length > 0
    const project = moved ? projectChanged : message.projectId
      ? projectHint(message.projectId)
      : '当前未关联项目，可先咨询。如需保存，请用户在工作台关联项目后重新发送。'
    const tools = installed && !moved ? requestTools.filter(tool => allowed.has(tool.name)).map(expertTool) : []
    offered.set(session, new Set(tools.map(tool => tool.name)))
    return {
      messages:history, tools,
      source: { kind: 'study-expert', expert: card.id, version: card.version, messageId: message.id },
      content: [{ type: 'text', text: '本次任务的专业角色为' + card.name + '。\n' + instructions + '\n' +
        project + '\n本轮可用工具仅有 ' + (tools.map(t => t.name).join('、') || '无') +
        '。不得猜测工具或编号，不加载技能。空结果直接说明缺项，禁止重复探测。' +
        (card.id === 'material-designer' ? '只读核对一次。不提供账单，无法核实扣款。空清单不能推断派单、失败或费用。生成须清单已批准且用户单独发送「确认生成 项目编号 行编号」。' : '') +
        (card.id === 'course-designer' ? '先读取阶段。课程规划待确认时只写 itinerary.upsert 课程行程，新增课程只填有依据的内容。已有课程按 fieldSources 区分可直写与待确认字段。被拒后不拆批重试。保存行程后请用户确认课程规划，确认后才能写 m05、m07、m08、m11、m12。' : '') +
        (card.id === 'handbook-designer' ? '先读阶段和版本。前置阶段未确认时只在对话交付待写入草稿，未获成功回执不得称已写入。' : '') +
        '\n仅提供建议或草稿，遵守原有权限、审批与费用确认要求。' }],
    }
  })
}
