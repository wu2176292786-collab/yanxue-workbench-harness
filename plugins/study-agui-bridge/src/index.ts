/**
 * 研学 AG-UI 桥（验证用）：POST /agui/run 接收 AG-UI RunAgentInput，把用户消息交给 Harness 会话，
 * 并以 text/event-stream 返回 AG-UI 事件，直到该轮结束。
 */
import type { IncomingMessage, ServerResponse } from 'node:http'
import type { Context } from '@deepseek-ai/cordis'
import { createUserMessage } from '@deepseek-ai/dsh-llm'
import { createRunTranslator, type AguiEvent } from './translate.ts'

export const name = 'dsh-study-agui-bridge'
export const inject = ['webServer', 'agents', 'sessionController']

export interface Config {
  /** 验证用 Bearer 令牌 */
  bridgeToken: string
  /** 单次 run 的最长等待（毫秒） */
  runTimeoutMs?: number
}

async function readJson(req: IncomingMessage): Promise<any> {
  const chunks: Buffer[] = []
  let size = 0
  for await (const chunk of req) {
    size += (chunk as Buffer).length
    if (size > 64 * 1024) throw new Error('body too large')
    chunks.push(chunk as Buffer)
  }
  return JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}')
}

export function apply(ctx: Context, config: Config): void {
  if (!config?.bridgeToken) throw new Error('dsh-study-agui-bridge: config.bridgeToken is required')
  const c = ctx as any
  /** Live runs keyed by Session id; each receives that Session's events. */
  const runs = new Map<string, Set<(kind: 'session' | 'stream', payload: any) => void>>()

  ctx.on('session/event' as any, (session: any, event: any) => {
    for (const listener of runs.get(String(session.id)) ?? []) listener('session', event)
  })
  ctx.on('agent/assistant-stream' as any, ({ agent, frame }: any) => {
    for (const listener of runs.get(String(agent.id)) ?? []) listener('stream', frame)
  })

  const handler = async (req: IncomingMessage, res: ServerResponse) => {
    if (req.headers.authorization !== `Bearer ${config.bridgeToken}`) {
      res.writeHead(401, { 'content-type': 'application/json' }); res.end('{"error":"unauthorized"}'); return
    }
    if (req.method !== 'POST') { res.writeHead(405); res.end(); return }
    let input: any
    try { input = await readJson(req) } catch { res.writeHead(400); res.end('{"error":"bad json"}'); return }
    const threadId = String(input.threadId ?? '')
    const runId = String(input.runId ?? `run-${Date.now()}`)
    const resolved = threadId ? await c.sessionController.resolveAgent(threadId) : undefined
    const agent = resolved && 'agent' in resolved ? resolved.agent : undefined
    const last = Array.isArray(input.messages) ? [...input.messages].reverse().find((m: any) => m.role === 'user') : undefined
    const resume = Array.isArray(input.resume) ? input.resume : []
    const text = last?.content ? String(last.content)
      : resume.length ? `（来自小程序）${resume.map((r: any) => r.status === 'resolved' ? `已处理：${JSON.stringify(r.payload ?? {})}` : '已取消').join('；')}`
      : ''

    res.writeHead(200, { 'content-type': 'text/event-stream; charset=utf-8', 'cache-control': 'no-cache', connection: 'keep-alive', 'x-accel-buffering': 'no' })
    const send = (event: AguiEvent) => { res.write(`data: ${JSON.stringify({ ...event, timestamp: Date.now() })}\n\n`) }
    send({ type: 'RUN_STARTED', threadId, runId })
    if (!agent) { send({ type: 'RUN_ERROR', message: '找不到这个对话', code: String(resolved?.error?.code ?? 'thread_not_found') }); res.end(); return }
    if (!text) { send({ type: 'RUN_ERROR', message: '没有收到要发送的内容', code: 'empty_input' }); res.end(); return }

    const translator = createRunTranslator(threadId, runId)
    let settle: () => void = () => {}
    const done = new Promise<void>(resolve => { settle = resolve })
    let turnSeen = false
    const listener = (kind: 'session' | 'stream', payload: any) => {
      if (kind === 'session' && payload.type === 'turn/start') turnSeen = true
      if (!turnSeen) return
      for (const event of kind === 'session' ? translator.session(payload) : translator.stream(payload)) send(event)
      if (translator.finished) settle()
    }
    const set = runs.get(threadId) ?? new Set()
    set.add(listener); runs.set(threadId, set)
    const timer = setTimeout(() => { send({ type: 'RUN_ERROR', message: '等待超时', code: 'timeout' }); settle() }, config.runTimeoutMs ?? 600_000)
    req.on('close', settle)
    try {
      agent.followup(createUserMessage({ content: [{ type: 'text', text }], source: { kind: 'user' } }) as any)
      await done
    } finally {
      clearTimeout(timer)
      set.delete(listener)
      if (!set.size) runs.delete(threadId)
      res.end()
    }
  }

  ctx.effect(() => c.webServer.register({ kind: 'exact', path: '/agui/run', auth: 'anonymous', handler }))
}
