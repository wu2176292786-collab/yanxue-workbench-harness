/**
 * 可重复视觉验证页。
 *
 * 用真实组件（ExecutionWorkspace / GatewayTurnError / GatewayStatusDock）渲染
 * 构造的网关错误事件或真实会话录制（tests/fixtures/winter-ski-session.jsonl），
 * 不依赖 dsh 宿主或真实网关。`#<mode>` 选择场景：
 *   normal | budget | image-quota | queue | rate-no-queue | unknown | conversation   —— TASK-2.4 网关文案
 *   stage-view | stage-failed                                                        —— 执行画布第一阶段改版（真实会话录制）
 * 阶段视图的展开/收起截图由 verify 脚本在页面上点击阶段节点完成。
 */
import { createRoot } from 'react-dom/client'
import { useEffect, useState } from 'react'
import { foldAll } from '../../src/shared/fold.ts'
import { nextShanghaiMidnight } from '../../src/shared/gateway.ts'
import type { ExecutionState } from '../../src/shared/types.ts'
import { ExecutionWorkspace } from '../../src/client/ExecutionWorkspace.tsx'
import { GatewayTurnError, GatewayStatusDock } from '../../src/client/conversation.tsx'
import { CANVAS_CSS } from '../../src/client/styles.ts'
import { XYFLOW_CSS } from '../../src/client/xyflow-css.ts'

// 场景宽度：`#stage-view@620` 模拟线上右侧栏约 610px 画布（窄栏自适应验证 2026-12-11）；
// 不带宽度后缀时用 1300px——横向主线缩放到 0.9 需要 ≥1033px，宽屏回归照此走横向布局。
const widthOverride = /@(\d+)/.exec(location.hash)
const STAGE_W = widthOverride ? Number(widthOverride[1]) : 1300

const style = document.createElement('style')
style.textContent = XYFLOW_CSS + CANVAS_CSS + `
  html, body { margin: 0; background: #ecebe7; font-family: "PingFang SC", system-ui, sans-serif }
  #app { padding: 16px; display: flex; justify-content: center }
  .stage { width: ${STAGE_W}px; height: 940px; overflow: hidden; border-radius: 18px; box-shadow: 0 24px 60px -30px rgba(0,0,0,.4); background: #f7f5f2 }
  .convo { width: 720px; display: flex; flex-direction: column; gap: 10px; padding: 22px; background: #fff; border-radius: 16px;
    box-shadow: 0 24px 60px -30px rgba(0,0,0,.35) }
  .bubble { align-self: flex-end; max-width: 70%; background: #eef3fb; border-radius: 14px; padding: 9px 13px; font-size: 13px }
  .assistant { font-size: 13px; color: #333 }
  .label { font-size: 11px; letter-spacing: .08em; text-transform: uppercase; color: #8a857d; margin: 6px 0 -4px }
`
document.head.appendChild(style)

// Stable snapshots: useSyncExternalStore requires cached references.
const MOCK_CONNECTION = { subscribe: () => () => {}, getSnapshot: () => 'connected' as string | undefined }
const MOCK_PENDING_MAP: ReadonlyMap<string, never> = new Map()
const MOCK_PENDING = { subscribe: () => () => {}, getSnapshot: () => MOCK_PENDING_MAP as any }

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

// ---- 执行画布第一阶段改版：真实会话录制 + 研学后端 mock --------------------------------

const _PROJECT_ID = 'p_080b556b047d4c558894'
const MATERIALS = [
  { id: 'banner', name: '研学条幅', aspectLabel: '4:1', physicalMm: { width: 4000, height: 1000 } },
  { id: 'poster', name: '宣传海报', aspectLabel: '2:3', physicalMm: { width: 600, height: 900 } },
  { id: 'badge', name: '营员胸牌', aspectLabel: '2:3', physicalMm: { width: 90, height: 130 } },
  { id: 'flag', name: '分队队旗', aspectLabel: '3:2', physicalMm: { width: 1440, height: 960 } },
  { id: 'handbook', name: '研学手册', aspectLabel: null, physicalMm: { width: 210, height: 297 } },
  { id: 'certificate', name: '结营证书', aspectLabel: '1.414:1', physicalMm: { width: 297, height: 210 } },
]
const TASK_META: Record<string, { materialId: string; width: number; height: number }> = {
  t_2c3b87312bd64feb8ef2: { materialId: 'poster', width: 1024, height: 1536 },
  t_9becd4895b8e4393a50d: { materialId: 'poster', width: 1024, height: 1536 },
  t_74a68c2966334bcbb03e: { materialId: 'banner', width: 2118, height: 742 },
  t_c876312dd119459e8072: { materialId: 'badge', width: 1024, height: 1536 },
  t_011ff2baadd746f6a412: { materialId: 'handbook', width: 1240, height: 1754 },
  t_67fc179d711b4d979ad0: { materialId: 'flag', width: 1536, height: 1024 },
  t_8ebbbe8f64aa4e308b74: { materialId: 'certificate', width: 1754, height: 1240 },
}
const PROMPTS: Record<string, string> = {
  t_2c3b87312bd64feb8ef2: '竖版2:3宣传海报主画面，撕纸拼贴风格，冬季滑雪研学',
  t_9becd4895b8e4393a50d: '竖版2:3宣传海报主画面，撕纸拼贴风格，雪山晨光',
  t_74a68c2966334bcbb03e: '横版4:1研学条幅主画面，沿用撕纸拼贴风格，按物料比例裁切',
  t_c876312dd119459e8072: '竖版2:3营员胸牌背景画面，撕纸拼贴风格',
  t_011ff2baadd746f6a412: '竖版研学手册封面，撕纸拼贴风格',
  t_67fc179d711b4d979ad0: '横版3:2分队队旗画面，撕纸拼贴风格',
  t_8ebbbe8f64aa4e308b74: '横版1.414:1结营证书主画面，撕纸拼贴风格',
}

function mockTask(taskId: string) {
  const meta = TASK_META[taskId]
  if (!meta) return null
  return {
    task: {
      taskId, state: 'succeeded', provider: 'openai-compat',
      request: {
        materialId: meta.materialId, provider: 'openai-compat', userPrompt: PROMPTS[taskId], assembledPrompt: `${PROMPTS[taskId]}（提示词引擎优化后）`,
        size: { width: meta.width, height: meta.height }, textMode: 'textless', effectMode: 'compose',
      },
      outputs: { previewPng: `/api/files/preview/${taskId}.png`, imagePng: `/api/files/preview/${taskId}.png`, printPdf: `/api/files/print/${taskId}.pdf` },
      moderation: { status: 'pass' }, createdAt: 1796206900000, updatedAt: 1796207000000,
    },
  }
}

function installStudyMock() {
  const nativeFetch = window.fetch.bind(window)
  window.fetch = (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const url = String(typeof input === 'string' ? input : input instanceof URL ? input.href : input.url)
    const json = (body: unknown, status = 200) => Promise.resolve(new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } }))
    const taskMatch = /\/study\/api\/tasks\/(t_[A-Za-z0-9]+)/.exec(url)
    if (taskMatch) {
      const task = mockTask(taskMatch[1]!)
      return task ? json(task) : json({}, 404)
    }
    if (url.includes('/study/api/materials')) return json({ materials: MATERIALS })
    if (url.includes('/study/api/templates')) return json({ templates: [] })
    if (url.includes('/study/api/assets')) return json({ assets: [] })
    if (url.includes('/study/api/projects/')) return json({
      project: { name: '2026 冬季滑雪研学实践营', school: '崇礼实验小学', activityDate: '2026-01-20 至 2026-01-24', location: '崇礼滑雪度假区', audience: '五年级学生', headcount: 120 },
      materials: MATERIALS.map(m => ({ materialId: m.id, quantity: 1, status: 'done' })),
    })
    if (url.includes('/study-canvas/tools')) return json({ tools: [] })
    if (url.startsWith('/study/files') || url.endsWith('/fixture.jsonl')) return nativeFetch(url, init)
    return json({})
  }
}

/** A recorded real session (winter ski camp), or a synthetic session whose generation stage failed. */
async function fixtureSession(failCase: boolean): Promise<ExecutionState> {
  const text = await (await window.fetch('/fixture.jsonl')).text()
  const events = text.trim().split('\n').map(l => JSON.parse(l))
  if (!failCase) return foldAll('preview-session', events)
  // 合成会话：方案已确认，生成阶段两张图先失败、重试仍失败——阶段停在 failed。
  const t0 = Date.now() - 90_000
  const ev = (type: string, seq: number, time: number, data: Record<string, unknown>) => ({ type, seq, time, data })
  const ok = (seq: number, time: number, callId: string, out: string) => ev('tool/result', seq, time, { message: { toolCallId: callId, content: [{ type: 'text', text: out }] } })
  return foldAll('preview-session', [
    ev('turn/start', 1, t0, { turn: 1 }),
    ev('tool/call', 2, t0 + 100, { turn: 1, callId: 'c-skill', name: 'skill', arguments: '{"name":"yanxue-material-design"}' }),
    ok(3, t0 + 200, 'c-skill', '已加载技能'),
    ev('tool/call', 4, t0 + 300, { turn: 1, callId: 'c-mats', name: 'study_list_materials', arguments: '{}' }),
    ok(5, t0 + 500, 'c-mats', '12 种可选物料'),
    ev('tool/call', 6, t0 + 600, { turn: 1, callId: 'c-plan', name: 'study_confirm_plan', arguments: '{"name":"2026 冬季滑雪研学实践营","school":"崇礼实验小学","projectId":"p_080b556b047d4c558894"}' }),
    ok(7, t0 + 900, 'c-plan', '已记录'),
    ev('turn/end', 8, t0 + 1000, { turn: 1, reason: { kind: 'completed' } }),
    ev('turn/start', 9, t0 + 5000, { turn: 2 }),
    { type: 'user/message', seq: 10, time: t0 + 5000, data: { content: [{ type: 'text', text: '我确认了策划方案和物料清单（项目 p_080b556b047d4c558894）' }], source: { kind: 'user' } } },
    ev('tool/call', 11, t0 + 5100, { turn: 2, callId: 'c-tpl', name: 'study_fill_template', arguments: '{"templateId":"tpl-banner"}' }),
    ok(12, t0 + 5600, 'c-tpl', '提示词包'),
    ev('tool/call', 13, t0 + 6000, { turn: 2, callId: 'c-img1', name: 'generate_image', arguments: '{"prompt":"横版4:1研学条幅主画面","aspect_ratio":"4:1"}' }),
    ev('tool/result', 14, t0 + 46_000, { message: { toolCallId: 'c-img1', isError: true, content: [{ type: 'text', text: '今日生图张数已用完，次日 00:00（北京时间）恢复' }] } }),
    ev('tool/call', 15, t0 + 47_000, { turn: 2, callId: 'c-img2', name: 'generate_image', arguments: '{"prompt":"横版4:1研学条幅主画面（重试）","aspect_ratio":"4:1"}' }),
    ev('tool/result', 16, t0 + 82_000, { message: { toolCallId: 'c-img2', isError: true, content: [{ type: 'text', text: '今日生图张数已用完，次日 00:00（北京时间）恢复' }] } }),
    ev('turn/end', 17, t0 + 83_000, { turn: 2, reason: { kind: 'completed' } }),
  ])
}

function StageCase({ mode }: { mode: string }) {
  const [exec, setExec] = useState<ExecutionState | null>(null)
  useEffect(() => { void fixtureSession(mode === 'stage-failed').then(setExec) }, [mode])
  if (!exec) return <div className="stage" />
  return <div className="stage">
    <ExecutionWorkspace sessionId="preview-session" useProjection={() => exec}
      cancelTurn={async () => {}} readAttachment={async () => ''}
      connectionState={MOCK_CONNECTION}
      pendingInteractions={MOCK_PENDING} />
  </div>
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

function CanvasCase({ mode }: { mode: string }) {
  const exec = execOf(mode)
  return <div className="stage">
    <ExecutionWorkspace sessionId="preview-session" useProjection={() => exec}
      cancelTurn={async () => {}} readAttachment={async () => ''}
      connectionState={MOCK_CONNECTION}
      pendingInteractions={MOCK_PENDING} />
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

const mode = location.hash.replace(/^#/, '').replace(/@\d+$/, '') || 'normal'
if (mode === 'stage-view' || mode === 'stage-failed') {
  installStudyMock()
  createRoot(document.getElementById('app')!).render(<StageCase mode={mode} />)
} else {
  ;(window as any).fetch = mockFetch
  createRoot(document.getElementById('app')!).render(mode === 'conversation' ? <ConversationCase /> : <CanvasCase mode={mode} />)
}
