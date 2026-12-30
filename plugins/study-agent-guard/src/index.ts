import type { Context } from '@deepseek-ai/cordis'
import type { ToolExecution, ToolExecutionResult, PreToolDecision, PostToolDecision } from '@deepseek-ai/dsh-tools'
import { createUserMessage } from '@deepseek-ai/dsh-llm'

declare module '@deepseek-ai/cordis' {
  interface Events {
    'study-experts/active-role'(request: {agent: object}): string | undefined
  }
}

export const name = 'dsh-study-agent-guard'
export interface Config {
  maxToolCalls?: number
  maxFailures?: number
  repeatThreshold?: number
  softWarningMs?: number
  taskTimeoutMs?: number
  repeatWarning?: number
  deterministicFailures?: number
  maxDeniedSteps?: number
  pollTools?: string[]
  ignoredFields?: Record<string, string[]>
  paidTools?: string[]
}
type Chain = { tool: string; args: unknown; successes: number; failures: number; reason?: string }
type Task = {
  warned?: boolean; recoveryCount: number; leakedTurn?: number; invalidStep?: string
  started: number; calls: number; last?: Chain; locked: Chain[]; pending: Set<Chain>
  invalidSuggestions?: number; expertDenials: number; maxPages?: number; projectRead?: Chain; projectReads: number; deniedSteps: number; denied: boolean; executed: boolean
}
type Admission = { task: Task; chain: Chain; dispatched: boolean; paidKey?: string }
const source = { kind: 'study-agent-guard' as const }
declare module '@deepseek-ai/dsh-llm' { interface MessageSourceMap { 'study-agent-guard': { kind: 'study-agent-guard' } } }

// The host snapshots and deeply freezes JSON arguments before pre-execute.
function equalArguments(left: unknown, right: unknown): boolean {
  if (left === right) return true
  if (!left || !right || typeof left !== 'object' || typeof right !== 'object') return false
  if (Array.isArray(left)) {
    if (!Array.isArray(right) || left.length !== right.length) return false
    return left.every((value, index) => equalArguments(value, right[index]))
  }
  if (Array.isArray(right)) return false
  const a = left as Record<string, unknown>, b = right as Record<string, unknown>
  const keys = Object.keys(a)
  return keys.length === Object.keys(b).length &&
    keys.every(key => Object.hasOwn(b, key) && equalArguments(a[key], b[key]))
}

// 业务规则、阶段闸门和用户确认限制不是网络抖动。分类只影响重试提示和相同调用的
// 失败预算，不会越过工具自己的拒绝；模型仍须按工具正文处理或向用户说明。
const POLICY_REJECTION = new RegExp([
  'course_(?:locked|confirmation_required|lock_state|review_conflict|review_updated|batch_closed|batch_conflict)',
  'confirmed_field|user_only|stage_not_confirmed|user_edited_section|invalid_course_draft',
  '整批课程未保存|not_approved|approval_outdated|already_dispatched|unconfirmed_row',
  '不在用户批准的生成批次里|之前的批准不算数了|已经按这份批准派发过|还没有经用户确认，不能生成|无法核对该行的有效批准',
  '阶段还没有经用户确认|用户只允许助手连续做到|不要换个办法绕过去',
  '此操作需要用户本人在策划工作台|已确认的需求只能由用户本人|已有用户手改内容',
  '课程研发师只能|仅课程研发师可单独申请|本批课程建议已处理|课程修改批次不匹配',
  '当前专家没有这项策划操作的权限|专家没有执行这项操作的权限|当前专家未声明此工具',
  '请先在工作台将当前对话关联到一个项目|只能操作当前对话已关联的项目',
].join('|'))
const PERMISSION = /permission|forbidden|eacces|unauthorized|not authorized|无权|没有(?:执行|查看|使用|访问)?[^。；\n]{0,12}权限/
const TRANSPORT = /连不上研学数据后端|研学数据后端的响应传输中断|暂时无法核对课程/
const deterministicKinds = new Set(['invalid_input', 'policy_blocked', 'permission', 'insufficient_credits', 'human_verification'])

function classify(detail: string): string | undefined {
  const text = detail.slice(0, 1024).toLowerCase()
  if (/invalid_suggestion|missing_required_argument|route_unverified|invalid_planning|请先核对费用行和单位|研学数据后端拒绝了本次操作[（(](400|422)[）)]/.test(text)) return 'invalid_input'
  if (/quality_gate|没通过检查，未保存|invalid.argument|validation|找不到该物料行|查不到编号为 (?:sp_|sv_)|revision_conflict|版本已变更.*重新读取|参数无效/.test(text)) return 'invalid_input'
  if (POLICY_REJECTION.test(detail) || POLICY_REJECTION.test(text)) return 'policy_blocked'
  if (/dns|enotfound|eai_again/.test(text)) return 'dns'
  if (/connect(?:ion)?[ _-]timeout|connect[ _-]etimedout/.test(text)) return 'connect_timeout'
  if (/timeout|timed[ _-]?out/.test(text)) return 'network_timeout'
  if (/econnreset|socket hang up/.test(text)) return 'connection_lost'
  if (/econnrefused|network unavailable/.test(text) || TRANSPORT.test(detail)) return 'network'
  if (text.includes('captcha') || /人机验证|验证码/.test(detail)) return 'human_verification'
  if (PERMISSION.test(text)) return 'permission'
  if (/rate[ _-]?limit|too many requests|\b429\b/.test(text)) return 'rate_limit'
  if (/credit|quota/.test(text) || /余额不足|积分不足|额度不足/.test(detail)) return 'insufficient_credits'
  if (/unknown[ _-](result|outcome)|result[ _-]unknown|\baccepted\b/.test(text)) return 'unknown_result'
}
function failureClass(result: Extract<ToolExecutionResult, { isError: true }>): string {
  return classify(result.error?.info?.code ?? '') ??
    classify(result.error?.message ?? '') ?? 'service_error'
}
const TRANSIENT = new Set(['network_timeout', 'connect_timeout', 'network', 'connection_lost'])
function uncertain(kind: string, polling: boolean): boolean {
  return kind === 'unknown_result' || (!polling && TRANSIENT.has(kind))
}
function guidance(kind: string): string {
  if (kind === 'invalid_input') return '请按工具返回的检查结果修正文档或参数，不要原样重试。无法核实时请停止并说明。'
  if (kind === 'policy_blocked') return '当前操作受到业务规则、阶段或用户确认限制。正式写入和待确认建议须分别核实，按回执告知用户，不要原样重试或绕过限制。'
  if (kind === 'permission') return '没有执行这项操作的权限，重试不会获得授权。请停止调用并告知用户。'
  if (kind === 'insufficient_credits') return '积分或额度不足，重试不会恢复额度。请停止调用并告知用户处理。'
  if (kind === 'human_verification') return '需要用户完成人机验证，重试不会通过。请停止调用并请用户处理。'
  if (kind === 'rate_limit') return '模型或接口限流（429）。请先核对上次结果是否生效；未生效时按原参数稍后重试一次，不要连续刷屏；仍限流则告知用户稍后再试。'
  return `工具失败分类：${kind}。请先核对上次结果是否生效；确认是瞬时故障后再按原参数重试。`
}

function positive(value: number, field: string): number {
  if (!Number.isSafeInteger(value) || value < 1) throw new Error(`Invalid ${field}: ${value}`)
  return value
}

function freshTask(): Task {
  return { expertDenials: 0, projectReads: 0, recoveryCount: 0, started: Date.now(), calls: 0, locked: [], pending: new Set(), deniedSteps: 0, denied: false, executed: false }
}

function deny(task: Task, reason: string): PreToolDecision {
  task.denied = true
  reason += ' 如无法继续，可让用户补充要求或结束本轮。'
  return { kind: 'deny', reason, info: { name: 'StudyAgentGuard', code: 'STUDY_AGENT_GUARD', reason } }
}

function notice(summary: string, text: string) {
  return createUserMessage({ content: [{ type: 'text', text }], source: { ...source, form: 'notice', summary } })
}

export function apply(ctx: Context, config: Config = {}): void {
  const limit = positive(config.maxToolCalls ?? 80, 'maxToolCalls')
  const timeout = positive(config.taskTimeoutMs ?? 900000, 'taskTimeoutMs')
  const softWarning = positive(config.softWarningMs ?? 180000, 'softWarningMs')
  const repeat = positive(config.repeatThreshold ?? 8, 'repeatThreshold')
  const warning = positive(config.repeatWarning ?? 6, 'repeatWarning')
  const failures = positive(config.maxFailures ?? 5, 'maxFailures')
  const deterministic = positive(config.deterministicFailures ?? 2, 'deterministicFailures')
  const stall = positive(config.maxDeniedSteps ?? 3, 'maxDeniedSteps')
  const polling = new Set(config.pollTools ?? ['study_trip_status', 'job_output', 'wait_agent'])
  const ignored = new Map(Object.entries(config.ignoredFields ?? { bash: ['description'] }))
  const paid = new Set(config.paidTools ?? [])
  const paidKeys = new WeakMap<object, Set<string>>()
  const tasks = new WeakMap<object, Task>()
  const admissions = new WeakMap<ToolExecution, Admission>()

  ctx.on('agent/pre-step', ({ agent, messages }, next) => {
    const task = tasks.get(agent)
    if (messages.some(m => m.source.kind === 'user')) tasks.set(agent, freshTask())
    else if (task) {
      task.projectRead = undefined
      task.deniedSteps = task.denied && !task.executed ? task.deniedSteps + 1 : 0
      task.denied = task.executed = false
      if (task.expertDenials >= stall || task.deniedSteps >= stall) return Promise.resolve({ kind: 'reject' as const })
    }
    return next()
  })

  ctx.on('agent/assistant-stream', ({ agent, frame }) => {
    const task = tasks.get(agent)
    if (!task) return
    if (frame.type === 'start') task.leakedTurn = undefined
    if (frame.type !== 'end' || frame.outcome.kind !== 'committed') return
    const event = agent.session.eventAt(frame.outcome.seq)
    if (event?.type === 'assistant/attempt') {
      const last = event.data.stream.at(-1)
      const reason = last?.type === 'chunk' && last.chunk.type === 'finish' ? last.chunk.reason : undefined
      if (reason?.kind === 'error' && reason.failure.code === 'INVALID_TOOL_ARGUMENTS' &&
          /^Tool call "study_generate_(?:manual|document)":/.test(reason.failure.message)) {
        task.invalidStep = `${event.data.turn}/${event.data.step}`
      }
      return
    }
    if (event?.type !== 'assistant/message' || event.data.interrupted) return
    const blocks = event.data.message.content
    if (!blocks.some(block => block.type === 'tool-call') &&
        blocks.some(block => block.type === 'text' && /\]<\]minimax\[>\[?<invoke(?=\s|>)/.test(block.text))) {
      task.leakedTurn = event.data.turn
    }
  })

  ctx.on('agent/turn-stopping', ({ agent, turn, signal }) => {
    const task = tasks.get(agent)
    if (!task || task.leakedTurn !== turn || signal.aborted) return
    task.leakedTurn = undefined
    if (task.recoveryCount >= 2 || task.calls >= limit || Date.now() - task.started >= timeout) return
    task.recoveryCount++
    agent.steer(notice('guard:invoke', '刚才的工具调用写在回复正文里，没有执行。请通过结构化工具调用重新提交，并根据工具结果确认文件是否生成。'))
  })

  // A same-step retry skips pre-step and rebuilds its request from the session surface.
  ctx.on('agent/request', ({ agent, turn, step, signal }, next) => {
    const task = tasks.get(agent)
    if (task?.invalidStep === `${turn}/${step}` && !signal.aborted) {
      task.invalidStep = undefined
      agent.session.append('user/message', notice('guard:arguments', '参数被截断或不是合法 JSON，这次调用没有执行。请把文档内容精简后，重新提交一次完整的工具调用（减少章节或缩短正文）。不要拆成多次调用，每次调用都会生成一份独立文件。'), { surfaceOp: 'append' })
    }
    return next()
  })

  ctx.on('tools/pre-execute', async (exec, next) => {
    if (!exec.agent) return next()
    let task = tasks.get(exec.agent)
    if (!task) tasks.set(exec.agent, task = freshTask())
    if (task.expertDenials >= stall) return deny(task, '连续越权尝试已达上限，本轮已停止。')
    if (exec.name === 'study_planning_suggest' && (task.invalidSuggestions ?? 0) >= stall)
      return deny(task, '本轮建议已多次未通过校验。请停止试探其他字段，汇报原因并等待用户核对。')
    const elapsed = Date.now() - task.started
    if (elapsed >= timeout) return deny(task, `本轮已运行约 ${Math.round(elapsed / 60000)} 分钟，达到时间上限。请汇总已有结果。`)
    if (task.calls >= limit) return deny(task, `本轮已调用 ${task.calls} 次工具，达到次数上限。请汇总已有结果。`)
    let args = exec.arguments
    const fields = ignored.get(exec.name)
    if (fields?.length && args && typeof args === 'object' && !Array.isArray(args)) {
      args = Object.fromEntries(Object.entries(args).filter(([key]) => !fields.includes(key)))
    }
    if (exec.name === 'study_generate_document' && ctx.bail('study-experts/active-role', {agent:exec.agent}) === 'cost-estimator') {
      const pages = (args as {maxPages?:number} | null)?.maxPages
      if (task.maxPages && (!Number.isSafeInteger(pages) || !pages || pages > task.maxPages))
        return deny(task, '本轮报价须保留 maxPages 上限 ' + task.maxPages + '，请压缩正文。放宽上限需用户另行确认。')
      if (pages && Number.isSafeInteger(pages) && pages > 0) task.maxPages = pages
    }
    const matches = (c: Chain) => c.tool === exec.name && equalArguments(c.args, args)
    if (task.projectRead && matches(task.projectRead))
      return deny(task, '本步已读取该项目，请使用本步结果。')
    const locked = task.locked.find(matches)
    if (locked?.reason) return deny(task, locked.reason)
    for (const pending of task.pending) {
      if (matches(pending)) return deny(task, '相同操作正在处理。请等待已有调用返回或查询状态。')
    }
    let paidKey: string | undefined
    if (paid.has(exec.name)) {
      const input = exec.arguments as { idempotencyKey?: string; operationId?: string } | null
      paidKey = input?.idempotencyKey ?? input?.operationId
      if (!paidKey) return deny(task, '付费操作缺少操作编号，请先核对原任务。')
      let keys = paidKeys.get(exec.agent)
      if (!keys) paidKeys.set(exec.agent, keys = new Set())
      if (keys.has(paidKey)) return deny(task, '该付费操作已提交或正在处理，请查询原任务状态。')
      keys.add(paidKey)
    }
    const chain = task.last && matches(task.last) ? task.last : { tool: exec.name, args, successes: 0, failures: 0 }
    if (exec.name === 'study_get_project' && ctx.bail('study-experts/active-role', {agent:exec.agent}) === 'material-designer') {
      task.projectRead = chain
      task.projectReads++
      if (task.projectReads > 2) return deny(task, '已核对过物料清单。缺少证据请报告无法核实，禁止换工具探测。')
    }
    task.pending.add(chain)
    task.calls++ // Expert policy denials consume budget even before dispatch.
    admissions.set(exec, { task, chain, dispatched: false, paidKey })
    return next()
  })

  ctx.on('tools/execute', (exec, next) => {
    const admission = admissions.get(exec)
    if (admission) {
      if (admission.task.expertDenials < stall) admission.task.expertDenials = 0
      admission.dispatched = true
      admission.task.executed = true
      admission.task.last = admission.chain
    }
    return next()
  })

  ctx.on('tools/post-execute', async (exec, result, next): Promise<PostToolDecision> => {
    const decision = await next()
    const admission = admissions.get(exec)
    if (!admission?.dispatched) return decision
    const { chain } = admission
    const contexts = [...(decision.additionalContexts ?? [])]
    const task = admission.task
    const remaining = timeout - (Date.now() - task.started)
    if (!task.warned && remaining > 0 && remaining <= softWarning) {
      task.warned = true
      contexts.push(notice('guard:deadline', `本轮还剩约 ${Math.ceil(remaining / 60000)} 分钟，请先把已经写好的内容生成文件并保存，不要再开始新的大段写作。`))
    }
    let message: string, summary: string
    if (result.isError) {
      const kind = failureClass(result)
      summary = `guard:${kind}`
      if (uncertain(kind, polling.has(exec.name))) {
        message = '操作结果未确认。先查询原任务状态，避免重复提交；确认未生效后再按原参数重试一次，仍失败请告知用户稍后再试。'
      } else message = guidance(kind)
    } else if (!polling.has(exec.name) && chain.successes + 1 === warning && warning < repeat) {
      summary = 'guard:repeat'
      message = '相同操作已多次成功。请使用已有结果、查询进度或汇总给用户。'
    } else return contexts.length ? { ...decision, additionalContexts: contexts } : decision
    return { ...decision, additionalContexts: [notice(summary, message), ...contexts] }
  })

  ctx.on('tools/result', (exec, result) => {
    const entry = admissions.get(exec)
    if (!entry) return
    admissions.delete(exec)
    const { task, chain } = entry
    task.pending.delete(chain)
    if (!entry.dispatched) {
      if (result.isError && result.error?.info?.code === 'STUDY_EXPERT_DENIED') {
        task.expertDenials++
        task.denied = true
        task.last = chain
        chain.successes = 0
        if (++chain.failures >= deterministic) {
          chain.reason = '该操作已被专家权限多次拒绝，请说明缺少的权限并结束核对。'
          task.locked.push(chain)
        }
      } else task.calls--
      if (entry.paidKey && exec.agent) paidKeys.get(exec.agent)?.delete(entry.paidKey)
      return
    }
    if (result.isError) {
      chain.successes = 0
      chain.failures++
      const kind = failureClass(result)
      if (exec.name === 'study_planning_suggest' && kind === 'invalid_input')
        task.invalidSuggestions = (task.invalidSuggestions ?? 0) + 1
      const ambiguous = uncertain(kind, polling.has(exec.name))
      const cap = deterministicKinds.has(kind) ? deterministic : failures
      if (ambiguous) chain.reason = '上次操作结果未确认。请查询原任务状态；仍无法确认时，请用户决定是否继续。'
      else if (chain.failures >= cap && deterministicKinds.has(kind)) chain.reason = '这项限制不会因重复提交而改变。请停止相同调用，按原错误处理或询问用户。'
      else if (chain.failures >= cap) chain.reason = '相同操作多次失败。请按原错误修正参数、查询状态或询问用户。'
    } else {
      chain.failures = 0
      if (polling.has(exec.name)) {
        if (task.last === chain) task.last = undefined
      } else if (++chain.successes >= repeat) {
        chain.reason = '相同操作已多次成功。请使用已有结果、查询状态或汇总给用户。'
      }
    }
    if (chain.reason) task.locked.push(chain)
  })
}
