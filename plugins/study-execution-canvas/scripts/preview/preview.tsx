/**
 * TASK-2.4 的可重复视觉验证页。
 *
 * 用真实组件（ExecutionWorkspace / GatewayTurnError / GatewayStatusDock）渲染
 * 构造的网关错误事件，不依赖 dsh 宿主或真实网关。`#<mode>` 选择场景：
 *   normal | budget | image-quota | queue | rate-no-queue | unknown | conversation
 */
import { createRoot } from 'react-dom/client'
import { foldAll } from '../../src/shared/fold.ts'
import { nextShanghaiMidnight } from '../../src/shared/gateway.ts'
import type { ExecutionState } from '../../src/shared/types.ts'
import { ExecutionWorkspace } from '../../src/client/ExecutionWorkspace.tsx'
import { GatewayTurnError, GatewayStatusDock } from '../../src/client/conversation.tsx'
import { CANVAS_CSS } from '../../src/client/styles.ts'
import { XYFLOW_CSS } from '../../src/client/xyflow-css.ts'

const style = document.createElement('style')
style.textContent = XYFLOW_CSS + CANVAS_CSS + `
  html, body { margin: 0; background: #ecebe7; font-family: "PingFang SC", system-ui, sans-serif }
  #app { padding: 16px; display: flex; justify-content: center }
  .stage { width: 820px; height: 940px; overflow: hidden; border-radius: 18px; box-shadow: 0 24px 60px -30px rgba(0,0,0,.4); background: #f7f5f2 }
  .convo { width: 720px; display: flex; flex-direction: column; gap: 10px; padding: 22px; background: #fff; border-radius: 16px;
    box-shadow: 0 24px 60px -30px rgba(0,0,0,.35) }
  .bubble { align-self: flex-end; max-width: 70%; background: #eef3fb; border-radius: 14px; padding: 9px 13px; font-size: 13px }
  .assistant { font-size: 13px; color: #333 }
  .label { font-size: 11px; letter-spacing: .08em; text-transform: uppercase; color: #8a857d; margin: 6px 0 -4px }
`
document.head.appendChild(style)

const envelope = (code: string, details: Record<string, unknown>, status: number) => JSON.stringify({
  error: { message: `[YX:${code}] 测试消息`, type: 'yanxue_gateway_error', code, request_id: 'req_preview', details },
}) + ` (${status})`

const midnight = nextShanghaiMidnight().toISOString()

const CASES: Record<string, { error?: string; status?: string }> = {
  normal: {},
  budget: { error: `openai-compat image request failed (422): ${envelope('budget_exhausted', { scope: 'user_daily_budget', remaining: 0, reset_at: midnight }, 422)}` },
  'image-quota': { error: `openai-compat image request failed (402): ${envelope('image_quota_exhausted', { scope: 'user_daily_images', reset_at: midnight }, 402)}` },
  queue: { error: `openai-compat image request failed (429): ${envelope('rate_limited', { scope: 'user_queue', queue_position: 2, retry_after_seconds: 3 }, 429)}` },
  'rate-no-queue': { error: `openai-compat image request failed (429): ${envelope('rate_limited', {}, 429)}` },
  unknown: { error: 'openai-compat image request failed (429): [YX:some_new_limit] 新的限制' },
}

function execOf(mode: string): ExecutionState {
  const now = Date.now() - 30_000
  const base = [
    { type: 'turn/start', seq: 1, time: now, data: { turn: 1 } },
    { type: 'tool/call', seq: 2, time: now + 100, data: { turn: 1, callId: 'c1', name: mode === 'normal' ? 'study_list_materials' : 'generate_image', arguments: mode === 'normal' ? '{}' : '{"prompt":"冬季研学海报","size":"1024x1536"}' } },
  ]
  const result = mode === 'normal'
    ? { type: 'tool/result', seq: 3, time: now + 900, data: { message: { toolCallId: 'c1', content: [{ type: 'text', text: '12 种可选物料' }] } } }
    : { type: 'tool/result', seq: 3, time: now + 900, data: { message: { toolCallId: 'c1', isError: true, content: [{ type: 'text', text: CASES[mode]!.error! }] } } }
  return foldAll('preview-session', [...base, result, { type: 'turn/end', seq: 4, time: now + 1000, data: { turn: 1, reason: { kind: mode === 'normal' ? 'completed' : 'error' } } }])
}

function mockFetch(input: RequestInfo | URL): Promise<Response> {
  const url = String(typeof input === 'string' ? input : input instanceof URL ? input.href : input.url)
  const body = url.includes('/study/api/materials') ? { materials: [] }
    : url.includes('/study/api/projects/') ? { project: { name: '冬季研学实践营' }, materials: [] }
      : url.includes('/study/api/templates') ? { templates: [] }
        : url.includes('/study-canvas/tools') ? { tools: [] }
          : {}
  const payload = JSON.stringify(body)
  return Promise.resolve(new Response(url.includes('/study/api/tasks/') ? '{}' : payload, {
    status: url.includes('/study/api/tasks/') ? 404 : 200, headers: { 'content-type': 'application/json' },
  }))
}
;(window as any).fetch = mockFetch

function CanvasCase({ mode }: { mode: string }) {
  const exec = execOf(mode)
  return <div className="stage">
    <ExecutionWorkspace sessionId="preview-session" useProjection={() => exec}
      cancelTurn={async () => {}} readAttachment={async () => ''} />
  </div>
}

function ConversationCase() {
  const quota = execOf('budget')
  const imageQuota = execOf('image-quota')
  const queue = execOf('queue')
  const unknown = execOf('unknown')
  const turnMessage = { error: { message: '[YX:budget_exhausted] 今日额度已用完，明日 00:00 重置', code: 'budget_exhausted' } }
  return <div className="convo">
    <div className="label">对话区 · 本轮执行失败（文本模型 422）</div>
    <div className="bubble">帮我生成全套物料</div>
    <div className="assistant">Agent 准备调用模型继续执行。</div>
    <GatewayTurnError node={{ data: { message: turnMessage.error.message, code: turnMessage.error.code } }} />
    <div className="label">对话区 · 输入框上方状态（文本额度）</div>
    <GatewayStatusDock useProjection={() => quota} />
    <div className="label">对话区 · 输入框上方状态（生图额度）</div>
    <GatewayStatusDock useProjection={() => imageQuota} />
    <div className="label">对话区 · 输入框上方状态（排队第 2 位）</div>
    <GatewayStatusDock useProjection={() => queue} />
    <div className="label">对话区 · 未知网关错误码</div>
    <GatewayTurnError node={{ data: { message: 'openai-compat image request failed (429): [YX:some_new_limit] 新的限制', code: undefined } }} />
    <div className="label">对话区 · 未知错误的状态条</div>
    <GatewayStatusDock useProjection={() => unknown} />
  </div>
}

const mode = location.hash.replace(/^#/, '') || 'normal'
createRoot(document.getElementById('app')!).render(mode === 'conversation' ? <ConversationCase /> : <CanvasCase mode={mode} />)
