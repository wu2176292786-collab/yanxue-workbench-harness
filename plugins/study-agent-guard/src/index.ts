import type { Context } from '@deepseek-ai/cordis'
import { createUserMessage } from '@deepseek-ai/dsh-llm'

export const name = 'dsh-study-agent-guard'
export interface Config {
  maxToolCalls?: number
  maxFailures?: number
  repeatThreshold?: number
  taskTimeoutMs?: number
  paidTools?: string[]
}
type Agent = object
type ToolExecution = any
type ToolExecutionResult = any
type PreToolDecision = any
type PostToolDecision = any
type State = { started: number; calls: number; failures: number; lastKey?: string; repeats: number; breaker?: string; paid: Map<string, string> }
const source = { kind: 'study-agent-guard' as const }
declare module '@deepseek-ai/dsh-llm' { interface MessageSourceMap { 'study-agent-guard': { kind: 'study-agent-guard' } } }

function canonical(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`
  if (value && typeof value === 'object') return `{${Object.keys(value as object).sort().map(k => `${JSON.stringify(k)}:${canonical((value as Record<string, unknown>)[k])}`).join(',')}}`
  return JSON.stringify(value)
}
function failureClass(result: ToolExecutionResult): string {
  const text = JSON.stringify(result).toLowerCase()
  if (text.includes('dns')) return 'dns'
  if (text.includes('timeout')) return 'network_timeout'
  if (text.includes('captcha')) return 'human_verification'
  if (text.includes('permission') || text.includes('forbidden')) return 'permission'
  if (text.includes('rate') || text.includes('429')) return 'rate_limit'
  if (text.includes('credit') || text.includes('quota')) return 'insufficient_credits'
  if (text.includes('unknown') || text.includes('accepted')) return 'unknown_result'
  return 'service_error'
}
function blocked(reason: string): PreToolDecision { return { kind: 'deny', reason, info: { code: 'STUDY_AGENT_GUARD', message: reason } } }

export function apply(ctx: Context, config: Config = {}): void {
  const limit = config.maxToolCalls ?? 80, maxFailures = config.maxFailures ?? 5, threshold = config.repeatThreshold ?? 3
  const timeout = config.taskTimeoutMs ?? 900000, paidTools = new Set(config.paidTools ?? [])
  const states = new WeakMap<object, State>()
  const get = (agent: Agent): State => { let state = states.get(agent); if (!state) { state = { started: Date.now(), calls: 0, failures: 0, repeats: 0, paid: new Map() }; states.set(agent, state) }; return state }
  const events = ctx as any
  events.on('agent/pre-step', ({ agent, messages }: any, next: any) => { if (messages.some((m: any) => m.source?.kind === 'user')) {
      // 一条用户消息开启一个新任务：时限和调用次数都从这里重新计。
      // 之前只清了失败计数，时限从整段对话的第一次工具调用算起，聊满 15 分钟后每个工具都会被永久熔断。
      // 已执行过的付费操作编号（paid）不清：同一个操作在整段对话里都不能重复扣费。
      const s = get(agent); s.started = Date.now(); s.calls = 0; s.failures = 0; s.repeats = 0; s.lastKey = undefined; s.breaker = undefined
    }
    return next()
  })
  events.on('tools/pre-execute', async (exec: ToolExecution, next: () => Promise<PreToolDecision>): Promise<PreToolDecision> => {
    if (!exec.agent) return next()
    const state = get(exec.agent)
    if (state.breaker) return blocked(`任务已熔断：${state.breaker}`)
    if (Date.now() - state.started > timeout) { state.breaker = '任务超时'; return blocked('任务已熔断：超过任务时间限制') }
    if (state.calls >= limit) { state.breaker = '工具调用次数超限'; return blocked('任务已熔断：工具调用次数已达上限') }
    const key = `${exec.name}:${canonical(exec.arguments)}`
    if (state.lastKey === key && ++state.repeats >= threshold) { state.breaker = `重复调用 ${exec.name}`; return blocked(`任务已熔断：检测到工具 ${exec.name} 的相同参数重复调用`) }
    state.lastKey = key
    if (paidTools.has(exec.name)) {
      const operationKey = String((exec.arguments as any)?.idempotencyKey ?? (exec.arguments as any)?.operationId ?? '')
      if (!operationKey) return blocked(`付费工具 ${exec.name} 必须提供 operationId 或 idempotencyKey`)
      const prior = state.paid.get(operationKey)
      if (prior) return blocked(`付费操作已执行或正在执行：${operationKey}`)
      state.paid.set(operationKey, 'reserved')
    }
    state.calls++
    return next()
  })
  events.on('tools/post-execute', async (exec: ToolExecution, result: ToolExecutionResult, next: () => Promise<PostToolDecision>): Promise<PostToolDecision> => {
    if (exec.agent && result.isError) { const state = get(exec.agent); state.failures++; if (state.failures >= maxFailures) state.breaker = `连续失败达到 ${maxFailures} 次` }
    const downstream = await next()
    if (!exec.agent || !result.isError) return downstream
    const kind = failureClass(result)
    const message = kind === 'unknown_result' ? '结果未知，先查询原任务状态，禁止盲目重试。' : `工具失败分类：${kind}。请根据分类决定是否更换方案。`
    return { ...downstream, additionalContexts: [createUserMessage({ content: [{ type: 'text', text: message }], source: { ...source, form: 'notice', summary: `guard:${kind}` } }), ...(downstream.additionalContexts ?? [])] }
  })
}
