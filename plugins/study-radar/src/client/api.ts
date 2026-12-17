/**
 * 商机雷达数据层：同源请求平台桥 `/__yx/radar/*`（Spawner 直接应答，不进实例容器）。
 * 身份由平台会话 Cookie 决定，前端不传任何用户或租户编号。
 */

export const RADAR_API_BASE = '/__yx/radar'

export class RadarApiError extends Error {
  readonly status: number
  readonly code: string
  constructor(status: number, code: string, message: string) {
    super(message)
    this.status = status
    this.code = code
  }
}

export async function radarApi<T>(path: string, body?: unknown, signal?: AbortSignal): Promise<T> {
  let response: Response
  try {
    response = await fetch(`${RADAR_API_BASE}/${path}`, {
      method: body === undefined ? 'GET' : 'POST',
      headers: body === undefined ? {} : { 'content-type': 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body),
      credentials: 'same-origin', signal,
    })
  } catch {
    throw new RadarApiError(0, 'network', '网络连接失败，请检查网络后重试。')
  }
  const json = await response.json().catch(() => null) as Record<string, any> | null
  if (!response.ok || json === null) {
    const unavailable = response.status === 404 || response.status === 503 || json === null
    throw new RadarApiError(
      response.status,
      String(json?.error ?? (unavailable ? 'radar_unavailable' : 'error')),
      String(json?.message ?? (unavailable ? '商机雷达服务暂不可用（当前环境没有接入平台后台）。' : `请求失败（${response.status}）`)),
    )
  }
  return json as T
}

export const errText = (error: unknown) => error instanceof Error ? error.message : '未知错误'

// ── 契约（与 services/spawner/src/radar 对齐） ─────────────────────

export interface FilterSpec {
  regions: string[]
  includeAny: string[]
  includeAll: string[]
  exclude: string[]
  excludeScope: 'title' | 'all'
  budgetMinCny: number | null
  budgetMaxCny: number | null
  includeUnknownBudget: boolean
  noticeTypes: string[]
  minRemainingDays: number | null
  includeUnknownDeadline: boolean
}

export type ScheduleSpec =
  | { mode: 'interval'; everyHours: number; timezone?: 'Asia/Shanghai' }
  | { mode: 'daily'; time: string; timezone?: 'Asia/Shanghai' }
  | { mode: 'weekly'; weekdays: number[]; time: string; timezone?: 'Asia/Shanghai' }

export interface RuleDraft {
  name: string
  filter: FilterSpec
  schedule: ScheduleSpec
  notification: { mode: 'instant' | 'digest' }
  enabled: boolean
}

export interface Rule extends RuleDraft {
  ruleId: string
  revision: number
  nextRunAt: string | null
  lastRunAt: string | null
  lastSuccessAt: string | null
  running: boolean
  lastRun: { status: RunStatus; errorSummary: string | null; newMatches: number; endedAt: string | null } | null
  matchCount: number
}

export type RunStatus = 'running' | 'succeeded' | 'partial' | 'failed' | 'skipped'

export interface Run {
  runId: string
  ruleId: string
  ruleName: string
  trigger: 'schedule' | 'manual'
  status: RunStatus
  startedAt: string
  endedAt: string | null
  fetched: number
  matched: number
  newMatches: number
  errorKind: string | null
  errorSummary: string | null
}

export interface MatchReason {
  keywords: string[]
  region: string | null
  budget: 'in_range' | 'unknown' | 'not_limited'
  deadline: 'ok' | 'unknown' | 'not_limited'
}

export type FollowupStatus = 'none' | 'following' | 'bidding' | 'won' | 'lost' | 'dropped'

export interface Opportunity {
  noticeId: string
  provider: string
  demo: boolean
  projectNo: string | null
  title: string
  buyer: string | null
  regionName: string | null
  noticeType: string | null
  budgetCny: number | null
  publishedAt: string | null
  detailStale: boolean
  hidden: boolean
  parseWarnings: string[]
  signupDeadlineAt: string | null
  signupDeadlineDate: string | null
  nextDeadlineKind: 'signup' | 'bid' | null
  nextRemainingDays: number | null
  bidExpired: boolean
  deadlineAt: string | null
  deadlineDate: string | null
  remainingDays: number | null
  sourceUrl: string | null
  summary: string | null
  /** 列表摘要宽松提取的电话/邮箱线索；正文截断窗口偶尔落入明文，零成本。 */
  listContacts?: { phones: string[]; emails: string[] } | null
  /** 自动化丰富管线结果：免费瀑布补齐的联系方式；budget/deadline 已并入主字段。 */
  enrichment?: { phones: string[]; hitCount: number; status: string; enrichedAt: string | null } | null
  version: number
  starred: boolean
  adoptedAt: string | null
  adoptPrice?: number
  followupStatus: FollowupStatus
  matchedAt: string | null
  rules: { ruleId: string; name: string }[]
  reason: Partial<MatchReason> | null
  note?: string | null
}

export interface NoticeDetail {
  notice: Opportunity
  versions: { version: number; changeKind: string; changedFields: string[]; createdAt: string }[]
}

/** 采用后可见的完整内容（平台缓存自数据源详情接口，缺失字段一律为空）。 */
export interface FullDetail {
  projectName: string | null
  projectScope: string | null
  sourceUrl: string | null
  budgetCny: number | null
  winAmountCny: number | null
  signupDeadlineAt: string | null
  signupDeadlineDate?: string | null
  bidDeadlineDate?: string | null
  parseWarnings?: string[]
  bidDeadlineAt: string | null
  openAt: string | null
  openDate?: string | null
  contractDate?: string | null
  contractAt: string | null
  buyerType: string | null
  buyerAddress: string | null
  contentText: string
  /** 保留原公告排版的版本（后端已清洗）；较早采用的公告没有。 */
  contentHtml?: string
}

export interface AdoptedDetail extends NoticeDetail {
  detail: FullDetail
  detailVersion: number
  detailFetchedAt: string
  adoptedAt: string
  /** 数据源对该公告只返回了「点击查看公告来源」桩文本（无正文/预算/截止），桩详情不扣积分。 */
  stub?: boolean
  /** 公告正文宽松提取的电话/邮箱线索；提示性质，与官方核验结果分开展示。 */
  detailContacts?: { phones: string[]; emails: string[] } | null
}

export interface Overview {
  provider: { id: string; label: string; configured: boolean; demo: boolean; lastSuccessAt: string | null }
  counts: { todayNew: number; total: number; closingSoon: number; starred: number; following: number }
  unread: number
  limits: { maxRules: number; minIntervalHours: number; manualRunsPerDay: number }
  now: string
}

export interface OpportunityPage {
  items: Opportunity[]
  total: number
  typeCounts: Record<string, number>
  demo: boolean
}

export interface Notification {
  id: string
  eventType: 'new' | 'changed' | 'digest' | 'run_failed'
  noticeId: string | null
  title: string
  body: string
  read: boolean
  createdAt: string
}

export interface Templates {
  templates: { id: string; name: string; description: string; filter: FilterSpec }[]
  keywords: { group: string; words: string[] }[]
  noticeTypes: string[]
  defaultNoticeTypes?: string[]
}

export interface ContactCheck {
  version: number
  status: 'verified' | 'review' | 'missing' | 'unavailable' | 'pending' | 'limited' | 'disabled'
  provider?: 'official' | 'jianyu-enterprise'
  checkedAt?: string
  sourceUrl?: string | null
  contacts?: { role: 'buyer' | 'agency' | 'project'; person: string | null; organization: string | null; phone: string }[]
}

/** 免费瀑布抓取的结果：公开网页上提取的机构联系方式线索。 */
export interface EnrichedContacts {
  noticeId: string
  hits: { phones: string[]; emails: string[]; source: string; channel: 'serp' | 'page' }[]
  attempts: { channel: string; ok: boolean; note: string }[]
  fetchedAt: string
}

/** 已解锁的公告必须等当前版详情返回后才可挂载核验卡。列表可能先于详情得知变更。 */
export function contactVisibility(n: Opportunity, full: AdoptedDetail | null, listed?: Opportunity, provider?: Overview['provider']) {
  if (!n.adoptedAt || n.demo || n.hidden || listed?.hidden) return 'hidden'
  if (provider && (!provider.configured || provider.demo || provider.id !== n.provider)) return 'disabled'
  if (n.detailStale || (listed && listed.version > n.version)) return 'stale'
  if (!full || full.notice.noticeId !== n.noticeId || !full.notice.adoptedAt || full.notice.hidden || full.notice.demo) return 'hidden'
  if (full.detailVersion !== n.version || full.notice.version !== n.version || full.notice.detailStale) return 'stale'
  return 'current'
}
