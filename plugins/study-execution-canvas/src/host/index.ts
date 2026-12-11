/**
 * 研学执行画布 Host 插件。
 * - Session 投影 `studyExecution`：把会话里已提交的轮次、工具调用、审批事件归并为执行状态，
 *   客户端经 Harness 原生投影快照与变更流接收；刷新、断线和服务重启后由会话日志重放恢复。
 * - HTTP：会话真实可见的工具清单；画布上的「继续」「重新生成」「修改」以用户消息交给该会话的 Agent。
 */
import type { IncomingMessage, ServerResponse } from 'node:http'
import type { Context } from '@deepseek-ai/cordis'
import { createUserMessage } from '@deepseek-ai/dsh-llm'
import { z } from 'zod'
import { foldEvent, initialState, sanitize } from '../shared/fold.ts'
import type { ExecutionState } from '../shared/types.ts'

export const name = 'dsh-study-execution-canvas'
export const inject = ['sessionProjections', 'webServer', 'tools', 'sessionController']

export interface Config {
  /** 画布发给 Agent 的一条指令的最大字数 */
  followupMaxChars: number
}

export const PROJECTION_KEY = 'studyExecution'

const stateSchema = z.object({
  sessionId: z.string(),
  projectId: z.string().nullable(),
  lastSeq: z.number(),
  activeTurn: z.number().nullable(),
  turns: z.array(z.looseObject({ turn: z.number(), status: z.string() })),
  calls: z.array(z.looseObject({ callId: z.string(), name: z.string(), status: z.string() })),
  events: z.array(z.looseObject({ eventId: z.string(), sequence: z.number(), type: z.string() })),
  decisions: z.looseObject({ planConfirmedAt: z.number().nullable() }),
}) as unknown as z.ZodType<ExecutionState>

class CanvasError extends Error {
  constructor(readonly status: number, readonly code: string, message: string) { super(message) }
}

function json(res: ServerResponse, status: number, body: unknown): void {
  res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' })
  res.end(JSON.stringify(body))
}

async function readJson(req: IncomingMessage): Promise<Record<string, any>> {
  const chunks: Buffer[] = []
  let size = 0
  for await (const chunk of req) {
    size += (chunk as Buffer).length
    if (size > 16 * 1024) throw new CanvasError(413, 'body_too_large', '请求体过大')
    chunks.push(chunk as Buffer)
  }
  const text = Buffer.concat(chunks).toString('utf8')
  try { return text ? JSON.parse(text) : {} } catch { throw new CanvasError(400, 'bad_json', '请求格式不正确') } // Malformed bodies become a typed 400.
}

const ACTIONS = {
  resume: () => '请从当前研学项目上次中断的地方继续。请核对已完成的操作，需要审批的未完成操作请重新发起审批。',
  regenerate: (b: Record<string, any>) => `请重新生成「${sanitize(String(b.materialName ?? b.materialId), 40)}」这一项设计，沿用已选主视觉风格。`,
  revise: (b: Record<string, any>) => `请修改「${sanitize(String(b.materialName ?? b.materialId), 40)}」：${String(b.instruction ?? '')}`,
  // Same wording as the study review card, so the execution projection records the decision.
  approve: () => '审核通过，可以交付（来自成果展台）。',
  reject: (b: Record<string, any>) => `审核未通过，需要修改：${String(b.instruction ?? '')}`,
  inspire: (b: Record<string, any>) => String(b.text ?? ''),
} as const

/** Inspiration directives carry a case prompt, which is longer than a chat instruction. */
const INSPIRE_MAX = 1800

export async function apply(ctx: Context, config: Config): Promise<void> {
  const c = ctx as any
  const limit = config?.followupMaxChars ?? 500

  await c.sessionProjections.register({
    key: PROJECTION_KEY,
    stateSchema,
    stateVersion: 5,
    init: (header: { id: string }) => initialState(String(header.id)),
    apply: foldEvent,
    wire: { viewSchema: stateSchema, view: (state: ExecutionState) => state, summary: false },
  })

  const agentOf = async (sessionId: string) => {
    const resolved = sessionId ? await c.sessionController.resolveAgent(sessionId) : undefined
    const agent = resolved && 'agent' in resolved ? resolved.agent : undefined
    if (!agent) throw new CanvasError(409, 'session_not_active', '找不到这个对话，请回到对话页面后再操作')
    return agent
  }

  const routes: Record<string, (req: IncomingMessage, url: URL) => Promise<unknown>> = {
    'GET /study-canvas/tools': async (_req, url) => {
      const agent = await agentOf(String(url.searchParams.get('sessionId') ?? ''))
      const tools = (c.tools.getAll(agent) as { name: string; description?: string }[])
        .map(t => ({ name: t.name, description: sanitize(String(t.description ?? ''), 160) }))
      return { tools }
    },
    'POST /study-canvas/followup': async req => {
      const body = await readJson(req)
      const action = ACTIONS[String(body.action) as keyof typeof ACTIONS]
      if (!action) throw new CanvasError(400, 'unknown_action', '不支持的操作')
      if ((body.action === 'revise' || body.action === 'reject') && !String(body.instruction ?? '').trim()) throw new CanvasError(400, 'empty_instruction', '请写下要修改的内容')
      const cap = body.action === 'inspire' ? INSPIRE_MAX : limit
      const text = action(body).slice(0, cap)
      const agent = await agentOf(String(body.sessionId ?? ''))
      agent.followup(createUserMessage({ content: [{ type: 'text', text }], source: { kind: 'user' } }) as any)
      return { ok: true }
    },
  }

  ctx.effect(() => c.webServer.register({
    kind: 'prefix',
    path: '/study-canvas',
    handler: async (req: IncomingMessage, res: ServerResponse) => {
      const url = new URL(req.url ?? '/', 'http://localhost')
      const route = routes[`${req.method} ${url.pathname}`]
      if (!route) return json(res, 404, { error: 'not_found', message: '没有这个接口' })
      try {
        json(res, 200, await route(req, url))
      } catch (error) {
        if (error instanceof CanvasError) return json(res, error.status, { error: error.code, message: error.message })
        c.logger.warn(`study-canvas: ${String(error)}`)
        json(res, 500, { error: 'internal', message: '画布服务出错，请稍后再试' })
      }
    },
  }), 'study-canvas: routes')
}
