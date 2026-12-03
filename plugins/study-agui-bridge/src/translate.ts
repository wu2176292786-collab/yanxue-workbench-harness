/** Harness Session 事件 → AG-UI 1.0 事件。纯函数，单元测试直接覆盖。 */

export type AguiEvent = Record<string, unknown> & { type: string }

/** Tools whose result means "the run waits for a person"; they end the AG-UI run with an interrupt. */
const INTERRUPTING_TOOLS: Record<string, { reason: string; message: string }> = {
  study_confirm_plan: { reason: 'input_required', message: '请确认策划方案和物料清单' },
  study_request_review: { reason: 'input_required', message: '请审核设计成果' },
}

export interface RunTranslator {
  /** Durable Session event → AG-UI events. */
  session(event: { type: string; data: any }): AguiEvent[]
  /** Live assistant stream frame → AG-UI events. */
  stream(frame: { type: string; chunk?: { type: string; text?: string } }): AguiEvent[]
  /** Whether the run has ended (turn/end seen). */
  readonly finished: boolean
}

export function createRunTranslator(threadId: string, runId: string): RunTranslator {
  let finished = false
  let messageId: string | undefined
  let messageSeq = 0
  const toolNames = new Map<string, string>()
  const interrupts: { id: string; reason: string; message: string; toolCallId: string }[] = []
  const closeMessage = (): AguiEvent[] => {
    if (!messageId) return []
    const end = { type: 'TEXT_MESSAGE_END', messageId }
    messageId = undefined
    return [end]
  }
  return {
    get finished() { return finished },
    stream(frame) {
      if (frame.type !== 'chunk' || frame.chunk?.type !== 'text-delta' || !frame.chunk.text) return []
      const out: AguiEvent[] = []
      if (!messageId) {
        messageId = `${runId}-m${++messageSeq}`
        out.push({ type: 'TEXT_MESSAGE_START', messageId, role: 'assistant' })
      }
      out.push({ type: 'TEXT_MESSAGE_CONTENT', messageId, delta: frame.chunk.text })
      return out
    },
    session(event) {
      const d = event.data ?? {}
      switch (event.type) {
        case 'step/start':
          return [{ type: 'STEP_STARTED', stepName: `step-${d.turn}-${d.step}` }]
        case 'step/end':
          return [...closeMessage(), { type: 'STEP_FINISHED', stepName: `step-${d.turn}-${d.step}` }]
        case 'assistant/message':
          return closeMessage()
        case 'tool/call': {
          toolNames.set(String(d.callId), String(d.name))
          return [
            ...closeMessage(),
            { type: 'TOOL_CALL_START', toolCallId: String(d.callId), toolCallName: String(d.name) },
            ...(d.arguments ? [{ type: 'TOOL_CALL_ARGS', toolCallId: String(d.callId), delta: String(d.arguments) }] : []),
            { type: 'TOOL_CALL_END', toolCallId: String(d.callId) },
          ]
        }
        case 'tool/result': {
          const message = d.message ?? {}
          const toolCallId = String(message.toolCallId)
          const content = Array.isArray(message.content) ? message.content.map((c: any) => c.text ?? '').join('') : ''
          const name = toolNames.get(toolCallId)
          const out: AguiEvent[] = [{ type: 'TOOL_CALL_RESULT', messageId: `${toolCallId}-result`, toolCallId, content, role: 'tool' }]
          if (!message.isError && name && INTERRUPTING_TOOLS[name]) {
            interrupts.push({ id: `${toolCallId}-interrupt`, toolCallId, ...INTERRUPTING_TOOLS[name] })
            if (d.meta !== undefined) out.push({ type: 'STATE_SNAPSHOT', snapshot: { pending: { tool: name, data: d.meta } } })
          }
          return out
        }
        case 'turn/end': {
          finished = true
          const reason = typeof d.reason === 'object' && d.reason ? String(d.reason.kind ?? d.reason.type ?? 'unknown') : String(d.reason)
          if (/error|fail/i.test(reason)) {
            return [...closeMessage(), { type: 'RUN_ERROR', message: `本轮执行失败（${reason}）`, code: reason }]
          }
          const outcome = interrupts.length
            ? { type: 'interrupt', interrupts: interrupts.map(i => ({ id: i.id, reason: i.reason, message: i.message, toolCallId: i.toolCallId })) }
            : { type: 'success' }
          return [...closeMessage(), { type: 'RUN_FINISHED', threadId, runId, outcome }]
        }
        default:
          return []
      }
    },
  }
}
