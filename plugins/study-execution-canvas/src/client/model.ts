/**
 * Pure derivations from the Session projection (`studyExecution`) and the study backend's
 * task records. Every status shown on the canvas comes from one of those two sources.
 */
import type { ArtifactRecord, CallRecord, ExecutionState } from '../shared/types.ts'
import { IMAGE_TOOLS, MATERIAL_ALIASES, toolMeta, type StageId } from '../shared/catalog.ts'

export const TERMINAL = new Set(['succeeded', 'failed', 'cancelled', 'submission_unknown', 'unavailable'])

export interface TaskDetail {
  taskId: string
  state: string
  materialId: string
  provider: string | null
  providerNote: string | null
  userPrompt: string | null
  assembledPrompt: string | null
  routingSummary: string | null
  routingHits: { id: string; kind: string; reasons: string[] }[]
  size: { width: number; height: number } | null
  textMode: string | null
  deliveryMode: string | null
  effectMode: string | null
  theme: string | null
  referenceCount: number
  previewUrl: string | null
  imageUrl: string | null
  printPdfUrl: string | null
  error: string | null
  retry: string | null
  moderation: string | null
  createdAt: number | null
  updatedAt: number | null
}

const str = (v: unknown): string | null => typeof v === 'string' && v ? v : null

/** Normalize one raw `/api/tasks/:id` record. */
export function taskDetailOf(raw: any): TaskDetail {
  const t = raw?.task ?? raw ?? {}
  const req = t.request ?? {}
  const exec = t.exec ?? {}
  const err = t.error
  return {
    taskId: String(t.taskId ?? ''),
    state: String(t.state ?? 'unknown'),
    materialId: String(req.materialId ?? exec.materialId ?? ''),
    provider: str(t.provider) ?? str(req.provider),
    providerNote: str(t.providerNote),
    userPrompt: str(req.userPrompt) ?? str(exec.prompt),
    assembledPrompt: str(req.assembledPrompt),
    routingSummary: str(req.routing?.summary),
    routingHits: Array.isArray(req.routing?.hits) ? req.routing.hits.map((h: any) => ({ id: String(h.id), kind: String(h.kind ?? ''), reasons: Array.isArray(h.reasons) ? h.reasons.map(String) : [] })) : [],
    size: req.size && Number(req.size.width) > 0 ? { width: Number(req.size.width), height: Number(req.size.height) } : null,
    textMode: str(req.textMode),
    deliveryMode: str(req.deliveryMode) ?? str(exec.deliveryMode),
    effectMode: str(req.effectMode),
    theme: str(exec.theme) ?? str(req.theme),
    referenceCount: Array.isArray(req.referenceImages) ? req.referenceImages.length : Array.isArray(req.references) ? req.references.length : 0,
    previewUrl: str(t.outputs?.previewPng) ?? str(t.outputs?.imagePng),
    imageUrl: str(t.outputs?.imagePng),
    printPdfUrl: str(t.outputs?.printPdf),
    error: err ? (typeof err === 'string' ? err : String(err.message ?? err.code ?? '生成失败')) : null,
    retry: t.submission?.retry ? JSON.stringify(t.submission.retry) : null,
    moderation: str(t.moderation?.status),
    createdAt: typeof t.createdAt === 'number' ? t.createdAt : null,
    updatedAt: typeof t.updatedAt === 'number' ? t.updatedAt : null,
  }
}

export const fileUrl = (path: string | null | undefined) => path ? (path.startsWith('/study/files/') ? path : `/study/files${path}`) : undefined

export const TASK_STATE_TEXT: Record<string, string> = {
  queued: '排队中', prepared: '准备中', submitting: '提交中', submitted: '生成中', generating: '生成中', composing: '排版中',
  rendering: '排版中', unavailable: '记录已不可用', succeeded: '已完成', failed: '失败', cancelled: '已取消', submission_unknown: '结果未知', unknown: '读取中',
}

/** 提示词里显式写出的比例/像素尺寸（如「按 3:1 生成」「2048x1024」）。 */
export function promptRatios(prompt: string | null): number[] {
  if (!prompt) return []
  const out: number[] = []
  for (const m of prompt.matchAll(/(\d+(?:\.\d+)?)\s*[:：]\s*(\d+(?:\.\d+)?)/g)) {
    const a = Number(m[1]), b = Number(m[2])
    if (a > 0 && b > 0 && a / b > 0.1 && a / b < 20) out.push(a / b)
  }
  for (const m of prompt.matchAll(/(\d{3,5})\s*[x×]\s*(\d{3,5})/gi)) {
    const a = Number(m[1]), b = Number(m[2])
    if (b > 0) out.push(a / b)
  }
  return out
}

/** 提示词里带裁切/重排指引时，位图本身不是成品比例，比例检查不适用。 */
export function promptExpectsCrop(prompt: string | null): boolean {
  return Boolean(prompt && /裁切|重排|延展|拼版/.test(prompt))
}

// ---- artifacts ---------------------------------------------------------------------------

/** One design output, from a study backend task or an image attached by an image tool. */
export interface Artifact {
  id: string
  source: 'task' | 'attachment'
  callId: string
  materialId: string | null
  /** How the material was determined: the backend task, the expanded template, or the prompt/aspect the Agent sent. */
  materialBy: 'task' | 'template' | 'prompt' | 'aspect' | null
  prompt: string | null
  provider: string | null
  model: string | null
  width: number | null
  height: number | null
  state: string
  createdAt: number
  task: TaskDetail | null
  attachment: ArtifactRecord | null
}

/**
 * Every artifact of the Session in call order. Attached images inherit the material of the
 * template the Agent expanded just before (study_fill_template), when there is one.
 */
export function artifactsOf(exec: ExecutionState | null | undefined, tasks: Record<string, TaskDetail>, templateMaterial: Record<string, string>,
  candidates: { id: string; name: string; ratio: number | null }[] = []): Artifact[] {
  const byName = [...candidates].sort((a, b) => b.name.length - a.name.length)
  const guess = (prompt: string | null, aspect: number | null): { id: string; by: 'prompt' | 'aspect' } | null => {
    const hits = prompt ? byName.filter(m => prompt.includes(m.name) || (MATERIAL_ALIASES[m.id] ?? []).some(w => prompt.includes(w))) : []
    if (hits.length === 1) return { id: hits[0]!.id, by: 'prompt' }
    const shaped = aspect ? candidates.filter(m => m.ratio && Math.abs(m.ratio - aspect) / aspect < 0.03) : []
    return shaped.length === 1 ? { id: shaped[0]!.id, by: 'aspect' } : null
  }
  const out: Artifact[] = []
  let lastTemplateMaterial: string | null = null
  for (const c of exec?.calls ?? []) {
    if (c.name === 'study_fill_template' && c.status === 'succeeded') lastTemplateMaterial = templateMaterial[c.refs.templateId ?? ''] ?? null
    for (const id of c.taskIds) {
      if (c.name !== 'study_generate_designs') continue
      const t = tasks[id]
      const p = c.prompts.find(x => x.taskId === id)
      out.push({ id, source: 'task', callId: c.callId, materialId: t?.materialId || p?.materialId || null, materialBy: 'task', prompt: t?.userPrompt ?? p?.prompt ?? null,
        provider: t?.provider ?? c.provider, model: null, width: t?.size?.width ?? null, height: t?.size?.height ?? null, state: t?.state ?? 'unknown',
        createdAt: t?.createdAt ?? c.startedAt, task: t ?? null, attachment: null })
    }
    const ar = /^(\d+(?:\.\d+)?):(\d+(?:\.\d+)?)$/.exec(c.refs.aspect_ratio ?? '') ?? /^(\d+)x(\d+)$/.exec(c.refs.size ?? '')
    const aspect = ar ? Number(ar[1]) / Number(ar[2]) : null
    for (const a of c.artifacts ?? []) {
      const g = lastTemplateMaterial ? null : guess(a.prompt, aspect)
      out.push({
      id: a.attachmentId, source: 'attachment', callId: c.callId, materialId: lastTemplateMaterial ?? g?.id ?? null,
      materialBy: lastTemplateMaterial ? 'template' : g?.by ?? null, prompt: a.prompt, provider: a.provider, model: a.model,
      width: a.width || null, height: a.height || null, state: 'succeeded', createdAt: c.endedAt ?? c.startedAt, task: null, attachment: a,
      })
    }
  }
  return out
}

// ---- stages ------------------------------------------------------------------------------

export type StageStatus = 'pending' | 'blocked' | 'running' | 'done' | 'waiting_human' | 'failed' | 'retrying' | 'cancelled' | 'denied' | 'skipped'

export const STAGE_STATUS_TEXT: Record<StageStatus, string> = {
  pending: '未开始', blocked: '等待依赖', running: '正在执行', done: '已完成', waiting_human: '等待人工确认',
  failed: '执行失败', retrying: '正在重试', cancelled: '已中断', denied: '用户已拒绝', skipped: '本次未执行',
}

export const STAGES: { id: StageId; label: string }[] = [
  { id: 'parse', label: '解析方案' }, { id: 'plan', label: '规划物料' }, { id: 'generate', label: '生成设计' },
  { id: 'qa', label: '质量检查' }, { id: 'review', label: '审核确认' }, { id: 'deliver', label: '交付归档' },
]

export interface Stage { id: StageId; label: string; status: StageStatus; note: string; calls: CallRecord[] }

/** Result of the checks the browser actually ran on one finished design. */
export interface QualityResult {
  id: string
  fileOk: boolean | null
  pdfOk: boolean | null
  width: number | null
  height: number | null
  ratioOk: boolean | null
}

export interface Derived {
  calls: CallRecord[]
  artifacts: Artifact[]
  stages: Stage[]
  current: Stage | null
  interrupted: boolean
  running: boolean
}

const isActive = (c: CallRecord) => c.status === 'running' || c.status === 'awaiting_approval'

function callStageStatus(calls: CallRecord[], laterStarted: boolean, turnRunning: boolean, interrupted: boolean): StageStatus {
  if (calls.some(c => c.status === 'awaiting_approval')) return 'waiting_human'
  if (calls.some(c => c.status === 'running')) return calls.some(c => c.status === 'running' && c.retryOf) ? 'retrying' : 'running'
  if (!calls.length) return 'pending'
  const last = calls.at(-1)!
  if (last.status === 'denied') return 'denied'
  if (!laterStarted && last.status === 'failed') return 'failed'
  if (!laterStarted && (last.status === 'interrupted' || interrupted)) return 'cancelled'
  return laterStarted || !turnRunning ? 'done' : 'running'
}

export function currentFinishedVersions(finished: Artifact[]): Artifact[] {
  // Artifacts arrive in call order. Keep independent outputs from the same batch.
  const latestCall = new Map<string, string>()
  for (const a of finished) if (a.materialId) latestCall.set(a.materialId, a.callId)
  return finished.filter(a => !a.materialId || latestCall.get(a.materialId) === a.callId)
}

export function derive(exec: ExecutionState | null | undefined, artifacts: Artifact[], quality: Record<string, QualityResult>, projectMaterials: number | null): Derived {
  const calls = exec?.calls ?? []
  const lastTurn = exec?.turns.at(-1)
  const running = exec?.activeTurn != null
  const interrupted = !running && lastTurn?.status === 'interrupted'
  const decisions = exec?.decisions
  const byStage = (id: StageId) => calls.filter(c => toolMeta(c.name).stage === id)
  const order: StageId[] = ['parse', 'plan', 'generate', 'qa', 'review']
  const started = (id: StageId) => byStage(id).length > 0
  const laterStarted = (id: StageId) => order.slice(order.indexOf(id) + 1).some(started)

  const status: Partial<Record<StageId, StageStatus>> = {}
  const note: Partial<Record<StageId, string>> = {}
  for (const id of ['parse', 'plan', 'generate'] as StageId[]) status[id] = callStageStatus(byStage(id), laterStarted(id), running, interrupted)
  if (status.parse === 'pending' && running && !calls.length) status.parse = 'running'

  // Earlier business-card flow: the plan waits for a person to confirm the material list.
  const confirm = calls.findLast(c => c.name === 'study_confirm_plan')
  if (confirm?.status === 'succeeded' && !decisions?.planConfirmedAt && !(projectMaterials ?? 0)) { status.plan = 'waiting_human'; note.plan = '请在对话卡片里确认物料清单' }
  const project = calls.findLast(c => (c.name === 'study_create_project' || c.name === 'study_confirm_plan') && c.status === 'succeeded')
  note.parse = project?.input ?? (calls.length ? '' : '等待用户发来方案')
  if (status.plan === 'pending' && decisions?.planConfirmedAt) { status.plan = 'done'; note.plan = '你已确认物料清单' }
  else if (status.plan === 'pending' && status.generate !== 'pending') { status.plan = 'skipped'; note.plan = '没有调用模板或提示词工具' }
  else if (!note.plan && projectMaterials) note.plan = `项目里有 ${projectMaterials} 行物料`

  const taskStates = artifacts.filter(a => a.source === 'task').map(a => a.state)
  if (taskStates.some(s => !TERMINAL.has(s))) status.generate = status.generate === 'waiting_human' ? 'waiting_human' : 'running'
  const latestByMaterial = new Map<string, string>()
  for (const a of artifacts) if (a.materialId) latestByMaterial.set(a.materialId, a.state)
  if (status.generate === 'done' && [...latestByMaterial.values()].some(s => s === 'failed' || s === 'submission_unknown')) status.generate = 'failed'
  const kvCalls = calls.filter(c => c.name === 'study_generate_designs' && c.roles.includes('key_visual'))
  if (status.generate === 'done' && kvCalls.length && !decisions?.keyVisual && !calls.some(c => c.name === 'study_generate_designs' && c.roles.includes('suite'))) { status.generate = 'waiting_human'; note.generate = '请在对话卡片里选择主视觉' }
  const finished = artifacts.filter(a => a.state === 'succeeded')
  // 数量按物料去重：同一物料的重试版本只算最新一件，不带物料归属的按件数。
  // 否则「重试 3 次后全部成功」会同时显示「执行失败 3」与「8/8 张已完成」，
  // 而画布上实际只有 5 件成品（feature-test 问题 7 的同屏矛盾）。
  if (!note.generate) {
    const latest = new Map<string, Artifact>()
    const unowned: Artifact[] = []
    for (const a of artifacts) {
      if (!a.materialId) { unowned.push(a); continue }
      latest.set(a.materialId, a)
    }
    const currentAll = [...latest.values(), ...unowned]
    const currentDone = currentAll.filter(a => a.state === 'succeeded').length
    note.generate = currentAll.length ? `${currentDone}/${currentAll.length} 张已完成` : ''
  }

  const gate = (prev: StageStatus, own: () => StageStatus): StageStatus => prev === 'done' || prev === 'skipped' ? own() : prev === 'pending' ? 'pending' : 'blocked'
  const currentVersions = currentFinishedVersions(finished)
  const checked = currentVersions.filter(a => quality[a.id] && quality[a.id]!.fileOk !== null)
  const qFailed = checked.some(a => quality[a.id]!.fileOk === false || quality[a.id]!.pdfOk === false || quality[a.id]!.ratioOk === false)
  status.qa = gate(status.generate!, () => !currentVersions.length ? 'pending' : checked.length < currentVersions.length ? 'running' : qFailed ? 'failed' : 'done')
  const ratioFailed = checked.filter(a => quality[a.id]!.fileOk === true && quality[a.id]!.ratioOk === false).length
  note.qa = currentVersions.length
    ? ratioFailed
      ? `已自动检查 ${checked.length}/${currentVersions.length} 张，有 ${ratioFailed} 张画面比例与要求不符——可回到对话让 Agent 按物料比例重新生成`
      : qFailed
        ? `已自动检查 ${checked.length}/${currentVersions.length} 张，有文件未通过检查——可在成果展台重新生成`
        : `已自动检查 ${checked.length}/${currentVersions.length} 张`
    : artifacts.length && artifacts.every(a => a.state === 'unavailable') ? '成果记录已不可用，无法检查' : ''

  const reviewCall = calls.findLast(c => c.name === 'study_request_review')
  status.review = decisions?.review?.decision === 'approve' ? 'done' : decisions?.review?.decision === 'revise' ? 'failed'
    : gate(status.qa === 'failed' ? 'done' : status.qa!, () => reviewCall && isActive(reviewCall) ? 'running' : running ? 'blocked' : 'waiting_human')
  note.review = decisions?.review?.comment ?? (status.review === 'waiting_human' ? (reviewCall ? '请在对话卡片里审核' : '请在成果展台审核') : '')
  status.deliver = status.review === 'done' ? 'done' : status.review === 'pending' ? 'pending' : 'blocked'
  note.deliver = status.deliver === 'done' ? '审核通过，可下载交付文件' : ''

  const halt = (s: StageStatus): StageStatus => interrupted && (s === 'running' || s === 'retrying') ? 'cancelled' : s
  const stages: Stage[] = STAGES.map(s => ({ ...s, status: halt(status[s.id] ?? 'pending'), note: note[s.id] ?? '', calls: byStage(s.id) }))
  const current = stages.find(s => s.status !== 'done' && s.status !== 'pending' && s.status !== 'blocked' && s.status !== 'skipped') ?? null
  return { calls, artifacts, stages, current, interrupted, running }
}

// ---- timeline ----------------------------------------------------------------------------

export interface TimelineItem {
  approvalResult?: string
  key: string
  label: string
  status: 'running' | 'waiting' | 'done' | 'failed' | 'denied' | 'interrupted'
  startedAt: number
  durationMs: number | null
  summary: string
  error: string | null
  callIds: string[]
}

export function timeline(exec: ExecutionState | null | undefined): TimelineItem[] {
  if (!exec) return []
  const items: TimelineItem[] = []
  for (const c of exec.calls) {
    const meta = toolMeta(c.name)
    const status: TimelineItem['status'] = c.status === 'running' ? 'running' : c.status === 'awaiting_approval' ? 'waiting'
      : c.status === 'succeeded' ? 'done' : c.status === 'denied' ? 'denied' : c.status === 'interrupted' ? 'interrupted' : 'failed'
    const last = items.at(-1)
    // Consecutive progress polls collapse into one row.
    if (c.name === 'study_task_status' && last && last.callIds.length && exec.calls.find(x => x.callId === last.callIds[0])?.name === 'study_task_status') {
      last.callIds.push(c.callId)
      last.label = `${meta.verb}（${last.callIds.length} 次）`
      last.status = status
      last.durationMs = c.endedAt ? c.endedAt - last.startedAt : null
      last.summary = c.output ?? last.summary
      continue
    }
    let label = meta.verb
    if (c.name === 'study_generate_designs') label = `${c.roles.includes('key_visual') ? '生成主视觉候选' : '生成套图'}（${c.materialIds.length || c.taskIds.length} 项）`
    if (IMAGE_TOOLS.has(c.name)) label = `${meta.verb}（${c.prompts.length || 1} 张）`
    if (c.retryOf) label += ' · 重试'
    items.push({
      key: c.callId, label, status, startedAt: c.startedAt, durationMs: c.endedAt ? c.endedAt - c.startedAt : null,
      summary: c.status === 'awaiting_approval' ? `等待审批：${c.approval?.reason ?? ''}` : c.error ? c.input : c.output ?? c.input, error: c.error, callIds: [c.callId],
    })
    if (c.approval) items.push({
      key: `${c.callId}:approval`, label: '操作审批', status: c.approval.decidedAt === null ? (status === 'waiting' ? 'waiting' : 'interrupted') : c.approval.outcome?.startsWith('allowed') ? 'done' : c.approval.outcome === 'rejected' ? 'denied' : 'interrupted',
      startedAt: c.approval.askedAt, durationMs: c.approval.decidedAt === null ? null : c.approval.decidedAt - c.approval.askedAt, summary: c.approval.reason,
      approvalResult: c.approval.outcome ? `审批结果：${approvalText(c.approval.outcome)}` : '尚无审批结果', error: null, callIds: [c.callId],
    })
  }
  const d = exec.decisions
  const human = (key: string, label: string, at: number | null | undefined, summary: string) => { if (at) items.push({ key, label, status: 'done', startedAt: at, durationMs: null, summary, error: null, callIds: [] }) }
  human('plan', '你确认了方案和物料清单', d.planConfirmedAt, '物料清单已写入研学项目')
  human('kv', '你选定了主视觉', d.keyVisual?.at, d.keyVisual?.taskId ?? '')
  human('review', d.review?.decision === 'approve' ? '你审核通过了设计成果' : '你退回了设计成果', d.review?.at, d.review?.comment ?? '')
  for (const t of exec.turns) if (t.status === 'interrupted' || t.status === 'failed') items.push({
    key: `turn:${t.turn}`, label: t.status === 'interrupted' ? `第 ${t.turn} 轮被中断` : `第 ${t.turn} 轮执行失败`, status: 'interrupted',
    startedAt: t.endedAt ?? t.startedAt, durationMs: null, summary: t.status === 'interrupted' ? '可以点「恢复」让 Agent 继续' : '', error: null, callIds: [],
  })
  return items.sort((a, b) => a.startedAt - b.startedAt)
}

export function approvalText(outcome: string | null | undefined): string {
  if (!outcome) return '待审批'
  if (outcome === 'unavailable') return '审批通道不可用'
  if (outcome === 'cancelled') return '审批已取消'
  if (outcome === 'allowed-once') return '允许一次'
  if (outcome.startsWith('allowed')) return '已允许'
  return '已拒绝'
}

// ---- tool cards --------------------------------------------------------------------------

export interface ToolCard {
  name: string
  registered: boolean
  calls: CallRecord[]
  status: CallRecord['status'] | 'idle'
  firstAt: number | null
  lastAt: number | null
  totalMs: number
  retries: number
  failures: number
  materialIds: string[]
}

export function toolCards(exec: ExecutionState | null | undefined, registered: string[] | null): ToolCard[] {
  const calls = exec?.calls ?? []
  const names = [...new Set([...(registered ?? []), ...calls.map(c => c.name)])]
  return names.map(name => {
    const own = calls.filter(c => c.name === name)
    const last = own.at(-1)
    return {
      name, registered: registered ? registered.includes(name) : true, calls: own, status: (last?.status ?? 'idle') as ToolCard['status'],
      firstAt: own[0]?.startedAt ?? null, lastAt: last ? last.endedAt ?? last.startedAt : null,
      totalMs: own.reduce((sum, c) => sum + (c.endedAt ? c.endedAt - c.startedAt : 0), 0),
      retries: own.filter(c => c.retryOf).length, failures: own.filter(c => c.status === 'failed').length,
      materialIds: [...new Set(own.flatMap(c => c.materialIds))],
    }
  }).sort((a, b) => (a.firstAt ?? Infinity) - (b.firstAt ?? Infinity))
}

export function formatDuration(ms: number | null): string {
  if (ms == null) return '—'
  if (ms < 1000) return `${ms} ms`
  const s = ms / 1000
  if (s < 60) return `${s.toFixed(1)} s`
  return `${Math.floor(s / 60)} 分 ${Math.round(s % 60)} 秒`
}

export function formatClock(at: number | null | undefined): string {
  if (!at) return '—'
  const d = new Date(at)
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}:${String(d.getSeconds()).padStart(2, '0')}`
}
