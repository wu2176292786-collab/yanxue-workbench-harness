/**
 * 「学到的内容」数据层：同源请求 `/study/api/learning/*`（dsh-study-material-design 代理给研学数据后端）。
 * 撤销、置顶、锁定、恢复、开关只有用户本人能做：浏览器请求经平台签上操作证明，Agent 发的请求会被后端拒绝。
 */
import { CtxError } from './api.ts'

const BASE = '/study/api/learning'

export class CandidateConflict extends CtxError {
  readonly current: string | null
  readonly proposed: string
  constructor(message: string, current: string | null, proposed: string) {
    super(409, 'candidate_conflict', message)
    this.current = current
    this.proposed = proposed
  }
}

async function request<T>(method: string, path: string, body?: unknown): Promise<T> {
  let response: Response
  const headers: Record<string, string> = {}
  if (body !== undefined) headers['content-type'] = 'application/json'
  if (method === 'GET' && (path === 'settings' || path === 'snapshot')) headers['x-yx-learning-client'] = 'pilot-v1'
  try {
    response = await fetch(`${BASE}/${path}`, {
      method,
      headers,
      body: body === undefined ? undefined : JSON.stringify(body),
      credentials: 'same-origin',
      cache: 'no-store',
    })
  } catch {
    throw new CtxError(0, 'network', '网络连接中断，请检查网络后重试')
  }
  const json = (await response.json().catch(() => null)) as Record<string, unknown> | null
  if (!response.ok || json === null) {
    const version = typeof json?.currentVersion === 'number' ? ` 当前内容版本为 ${json.currentVersion}。` : ''
    const message = String(json?.message ?? `操作没有成功（${response.status}）`) + version
    if (response.status === 409 && json?.error === 'candidate_conflict' && typeof json.proposedContent === 'string') {
      throw new CandidateConflict(message, typeof json.currentContent === 'string' ? json.currentContent : null, json.proposedContent)
    }
    throw new CtxError(response.status, String(json?.error ?? 'error'), message)
  }
  return json as T
}

export type Scope = 'personal' | 'shared'
export type LearningMode = 'off' | 'manual' | 'shadow' | 'auto'
export type LearningType = 'preference' | 'insight' | 'method'
export type ConsentScope = 'personal' | 'org'
export interface LearningSettings {
  enabled: boolean; autoReview: boolean; dailyCap: number; usedToday: number; today: string; modelConfigured: boolean
  effectiveMode: LearningMode; maxMode: LearningMode; orgMode: LearningMode; memberMode: LearningMode
  enrolled: boolean; canManageOrg: boolean; reasonCodes: string[]; policyRevision: number; consentVersion: number
  membershipRevision: number; epoch: number; scopeKey: string; reviewToken: string; contentRevision?: string
  canSubmitReview: boolean; canAutoApply: boolean; canShare?: boolean; expiresAt: number | null
  platformTypes: LearningType[]; orgTypes: LearningType[]; memberTypes: LearningType[]; allowedTypes: LearningType[]
}
export interface Consent {
  scope: ConsentScope; mode: LearningMode; allowedTypes: LearningType[]
  policyRevision: number; reviewToken: string; requestId: string
}
export interface Candidate {
  id: string; version: number; baseVersion: number | null; type: LearningType; action: string; summary: string
  content: string; editable: boolean; source: string; createdAt: number; expiresAt: number; status: string; scope: Scope
}
export type RejectReason = 'incorrect' | 'duplicate' | 'scope' | 'one_time'
export type RollbackReason = 'correction' | 'cleanup'
export type Decision = { decision: 'accept' | 'defer' } | { decision: 'edit'; content: string } | { decision: 'reject'; reason: RejectReason }
export type Share = { reviewToken: string } & (
  | { target: 'user' | 'memory'; content: string }
  | { target: 'method'; name: string; version: number; fingerprint: string }
)
export interface PurgePreview { previewId: string; counts: Record<string, number>; expiresAt: number }
export interface PurgeReceipt { id: string; status: 'completed' | 'pending' | 'failed'; counts: Record<string, number> }
export type ReportSource = 'business' | 'test' | 'unknown'
interface Incident {
  source: ReportSource
  reason?: string
  confirmed?: boolean
}
export interface DailyMetrics {
  bySource?: Record<ReportSource, DailyMetrics>
  recovery?: (Incident & { failedAt: number; firstSuccessAt?: number; successes: number }) | null
  details?: Record<string, (Incident & { at: number; task?: number; attempts?: number })[]>
  day: string
  reviews?: { completionRate: number | null; completed: number; failed: number }
  candidates?: { coverageRate: number | null; evaluated: number; shown: number; accepted: number; edited: number; rejected: number; deferred: number }
  usage?: { jobs: number; calls: number; promptTokens: number | null; completionTokens: number | null }
  changes?: { applied: number; rolledBack: number; rollbackRate: number | null; rollbackReasons?: Record<RollbackReason | 'unknown', number> }
  cost?: { status: string; estimated: number | null; currency: string | null }
  anomalies?: { code: string; count: number }[]
}

export interface MemoryView { scope?: Scope; target: 'user' | 'memory'; entries: string[]; chars: number; limit: number; usage: string }
export interface MethodUsage { useCount: number; viewCount: number; patchCount: number; lastUsedAt: number | null; lastViewedAt: number | null; lastPatchedAt: number | null; archivedAt: number | null }
export interface MethodSummary {
  scope?: Scope
  fingerprint?: string // 旧版非试点服务可能没有此字段
  name: string; title: string; description: string; state: 'active' | 'stale' | 'archived'; pinned: boolean; locked: boolean
  createdBy: string; createdAt: number; updatedAt: number; version: number; source: string | null
  files: { path: string; chars: number; source: string | null }[]; usage: MethodUsage
}
export interface MethodRecord extends Omit<MethodSummary, 'files' | 'source'> { body: string; source?: string; files: { path: string; content: string; original?: boolean; source?: string }[] }
export interface LedgerEntry { scope?: Scope; id: string; at: number; actor: string; action: string; target: { kind: 'memory' | 'method'; id: string }; summary: string; jobId?: string; rollbackOf?: string }
export interface ReviewItem {
  scope?: Scope
  id: string; sessionId: string; status: string; reviewMemory: boolean; reviewSkills: boolean; attempts: number; createdAt: number; finishedAt?: number
  lines?: string[]; note?: string; rejected?: string[]; error?: string; usage?: { model: string; calls: number; promptTokens: number; completionTokens: number; durationMs: number }
}

const id = encodeURIComponent

type MethodAction = 'pin' | 'lock' | 'archive' | 'restore'
type MethodAccess = Pick<LearningSettings, 'enrolled' | 'membershipRevision' | 'reviewToken'>

/** 已退出试点的成员仍需校验所属企业。只有未迁移的旧账号可省略两项。 */
export function methodBinding(s: MethodAccess, m: Pick<MethodSummary, 'fingerprint'>) {
  if (s.reviewToken && m.fingerprint) return { reviewToken: s.reviewToken, fingerprint: m.fingerprint }
  return s.enrolled || s.membershipRevision > 0 ? null : {}
}

/** 试点操作只能使用所选行的指纹与当时的授权版本，不能按名称重取后自动重试。 */
async function changeMethod(action: MethodAction, m: Pick<MethodSummary, 'name' | 'pinned' | 'locked' | 'fingerprint'>, s: MethodAccess) {
  const flags = action === 'pin' ? { pinned: !m.pinned } : action === 'lock' ? { locked: !m.locked } : {}
  const binding = methodBinding(s, m)
  if (!binding) {
    throw new CtxError(409, 'revision_conflict', '缺少授权或方法版本，请刷新后重试。')
  }
  return request<{ method: MethodSummary }>('POST', `methods/${id(m.name)}/${action}`, { ...flags, ...binding })
}

export const learnApi = {
  settings: () => request<LearningSettings>('GET', 'settings'),
  snapshot: () => request<Omit<LearningSettings, 'dailyCap' | 'usedToday' | 'today'> & {
    prompt: string; memory: MemoryView[]; sharedMemory: MemoryView[]; methods: MethodSummary[]
  }>('GET', 'snapshot'),
  setEnabled: (enabled: boolean) => request<{ enabled: boolean }>('PATCH', 'settings', { enabled }),
  consent: (body: Consent) => request<unknown>('POST', 'consent', body),
  candidates: (cursor?: string) => request<{ candidates: Candidate[]; nextCursor?: string | null }>('GET', cursor ? `candidates?cursor=${id(cursor)}` : 'candidates'),
  decide: ({ id: candidateId, version, baseVersion }: Candidate, choice: Decision, requestId: string) =>
    request<unknown>('POST', `candidates/${id(candidateId)}/decision`, { requestId, version, baseVersion, ...choice }),
  share: async (item: Share, requestId: string) => {
    if (!item.reviewToken || (item.target === 'method' && !item.fingerprint)) {
      throw new CtxError(409, 'revision_conflict', '共享版本缺失，请刷新后重新选择。')
    }
    return request<unknown>('POST', 'share', { ...item, confirm: true, requestId })
  },
  preview: (scope: Scope) => request<PurgePreview>('POST', 'purge/preview', { scope }),
  purge: (scope: Scope, previewId: string, requestId: string) =>
    request<PurgeReceipt>('POST', 'purge', { previewId, scope, requestId, confirm: true }),
  receipt: (receiptId: string) => request<PurgeReceipt>('GET', `purge/${id(receiptId)}`),
  metrics: (day: string) => request<DailyMetrics>('GET', `metrics?day=${id(day)}`),
  memory: () => request<{ memory: MemoryView[]; sharedMemory?: MemoryView[] }>('GET', 'memory'),
  methods: () => request<{ methods: MethodSummary[] }>('GET', 'methods?state=all'),
  method: (name: string) => request<{ method: MethodRecord }>('GET', `methods/${id(name)}?full=1`),
  changeMethod,
  ledger: (scope: Scope = 'personal') => request<{ entries: LedgerEntry[] }>('GET', scope === 'shared' ? 'ledger?scope=shared' : 'ledger?limit=100'),
  rollback: (entryId: string, scope: Scope = 'personal', reason?: RollbackReason) =>
    request<{ entry: LedgerEntry }>('POST', `ledger/${id(entryId)}/rollback${scope === 'shared' ? '?scope=shared' : ''}`, reason ? { reason } : {}),
  reviews: () => request<{ reviews: ReviewItem[] }>('GET', 'reviews'),
}
