/**
 * 企业供应商库（dsh-study-context-hub）在资源计调阶段的数据层与纯函数。
 * 契约：docs/context-hub/CONTRACT.md §1、§2.1、§2.6。全部走 study-material-design 的同源代理
 * `/study/api/context/*` 与 `/study/api/projects/:id/planning/hub-*`，前端不传任何租户编号。
 * 这里只读企业库；把服务加进策划（hub-select）和采用新报价（hub-refresh）走 Studio 的 ctx.post，
 * 和其它策划写入一样带 expectedRevision、共用冲突处理。
 */
import { PlanningApiError } from './api.ts'
import { money } from './format.ts'

export const CONTEXT_HUB_PLUGIN = 'dsh-study-context-hub'

export type PriceState = 'priced' | 'free' | 'zero_unverified' | 'pending_inquiry' | 'missing'
export type QuotePriceSource = 'reference' | 'estimate' | 'quote' | 'confirmed' | 'contract'
export type BillingUnit = 'per_person' | 'per_person_day' | 'per_vehicle' | 'per_vehicle_day' | 'per_trip' | 'per_table' | 'per_room_night' | 'per_session' | 'per_set' | 'per_day' | 'per_item'
export type Audience = 'student' | 'teacher' | 'group' | 'any'
export type Season = 'any' | 'peak' | 'off'
export type SupplierStatus = 'active' | 'paused' | 'blocked'

export interface SupplierSummary {
  supplierId: string
  name: string
  category: string
  region: string | null
  status: SupplierStatus
  contact: { person: string | null; phone: string | null; address: string | null }
  serviceRegions: string | null
  discounts: string | null
  note: string | null
  updatedAt: number
  serviceCount: number
  quoteCount: number
  expiredQuoteCount: number
  missingPriceCount: number
}

export interface QuoteRevision {
  revision: number
  priceState: PriceState
  amountMinor: number | null
  priceSource: QuotePriceSource
  inquiredAt: string | null
  validFrom: string | null
  validUntil: string | null
  status: 'pending' | 'confirmed'
  note: string | null
  createdAt: number
  createdBy: 'user' | 'import'
  batchId: string | null
}

export interface SupplierQuote {
  quoteId: string
  serviceId: string
  supplierId: string
  audience: Audience
  season: Season
  current: QuoteRevision
  expired: boolean
}

export interface SupplierService {
  serviceId: string
  supplierId: string
  name: string
  billingUnit: BillingUnit
  capacity: number | null
  capacityNote: string | null
  durationMinutes: number | null
  ageGroups: ('primary' | 'junior' | 'senior' | 'other')[]
  note: string | null
  quotes: SupplierQuote[]
}

export interface SupplierDetail {
  supplier: SupplierSummary
  services: SupplierService[]
}

export interface Categories { builtin: { key: string; label: string }[]; custom: string[] }

/** GET planning/hub-status 的一项。 */
export interface HubStatusItem {
  itemId: string
  quoteId: string | null
  snapshotRevision: number | null
  currentRevision: number | null
  snapshotAmountMinor: number | null
  currentAmountMinor: number | null
  changed: boolean
  expired: boolean
  removed: boolean
  locked: boolean
}

export const PRICE_STATE_LABEL: Record<PriceState, string> = {
  priced: '有报价', free: '免费', zero_unverified: '写的是 0，未核算', pending_inquiry: '待询价', missing: '未填价格',
}
export const QUOTE_SOURCE_LABEL: Record<QuotePriceSource, string> = {
  reference: '参考价', estimate: '估算', quote: '供应商报价', confirmed: '确认价', contract: '合同价',
}
export const BILLING_UNIT_LABEL: Record<BillingUnit, string> = {
  per_person: '按人', per_person_day: '按人天', per_vehicle: '按车', per_vehicle_day: '按车天', per_trip: '按趟', per_table: '按桌', per_room_night: '按间夜', per_session: '按场次', per_set: '按套', per_day: '按天', per_item: '按项',
}
export const AUDIENCE_LABEL: Record<Audience, string> = { student: '学生价', teacher: '教师价', group: '团队价', any: '通用' }
export const SEASON_LABEL: Record<Season, string> = { any: '', peak: '旺季', off: '淡季' }
export const SUPPLIER_STATUS_LABEL: Record<SupplierStatus, string> = { active: '合作中', paused: '暂停合作', blocked: '已停用' }
export const AGE_GROUP_LABEL: Record<string, string> = { primary: '小学', junior: '初中', senior: '高中', other: '其他' }

/** 内置分类中文名；自定义分类 custom:<名称> 显示名称本身。 */
export function categoryLabel(category: string, categories: Categories | null): string {
  if (category.startsWith('custom:')) return category.slice('custom:'.length)
  return categories?.builtin.find(c => c.key === category)?.label ?? category
}

/** 报价线一句话：「学生价 · 旺季」。 */
export function quoteLineName(quote: Pick<SupplierQuote, 'audience' | 'season'>): string {
  return [AUDIENCE_LABEL[quote.audience] ?? quote.audience, SEASON_LABEL[quote.season]].filter(Boolean).join(' · ')
}

/** 报价金额文字；只有 priced/free 才有金额，其余照实说。 */
export function quotePriceText(rev: Pick<QuoteRevision, 'priceState' | 'amountMinor'>, unit?: BillingUnit): string {
  if (rev.priceState === 'priced' && rev.amountMinor !== null) return `${money(rev.amountMinor)}${unit ? ` / ${BILLING_UNIT_LABEL[unit].slice(1)}` : ''}`
  if (rev.priceState === 'free') return '免费'
  return PRICE_STATE_LABEL[rev.priceState] ?? '未填价格'
}

/** 这条报价能直接进预算单价吗（priced / free）。 */
export const quoteHasPrice = (rev: Pick<QuoteRevision, 'priceState'>) => rev.priceState === 'priced' || rev.priceState === 'free'

export interface QuantitySuggestion { value: string; basis: string }

/**
 * 按需求里的人数给数量建议，每条都写明估算依据；算不出来就返回 null，不替用户猜。
 * - 按人 / 按人天 / 按天：直接按人数、天数算。
 * - 按车 / 按趟 / 按车天：登记了接待上限（座位数）才按人数算车数；没登记时按车天只给 1 辆车的起始值。
 * - 按桌：按每桌 10 人；按间夜：按每间 2 人、行程天数减 1 晚。
 * - 按场次 / 按套 / 按项：先按 1，实际数量由用户按行程安排改。
 * 建议值必须由用户确认后才提交。
 */
export function suggestQuantity(
  unit: BillingUnit,
  audience: Audience | null,
  facts: { students: number | null; teachers: number | null; tripDays: number | null },
  capacity: number | null = null,
): QuantitySuggestion | null {
  const { students, teachers, tripDays } = facts
  const people = audience === 'student' ? students
    : audience === 'teacher' ? teachers
    : students !== null && teachers !== null ? students + teachers
    : null
  const who = audience === 'student' ? '学生人数' : audience === 'teacher' ? '教师人数' : '师生总人数'
  const cap = typeof capacity === 'number' && Number.isFinite(capacity) && capacity > 0 ? capacity : null
  if (unit === 'per_person') return people !== null && people > 0 ? { value: String(people), basis: `按${who} ${people} 人` } : null
  if (unit === 'per_person_day') {
    if (people === null || people <= 0 || tripDays === null || tripDays <= 0) return null
    return { value: String(people * tripDays), basis: `${who} ${people} 人 × ${tripDays} 天` }
  }
  if (unit === 'per_day') return tripDays !== null && tripDays > 0 ? { value: String(tripDays), basis: `活动 ${tripDays} 天` } : null
  if (unit === 'per_vehicle_day') {
    if (tripDays === null || tripDays <= 0) return null
    if (people !== null && people > 0 && cap !== null) {
      const cars = Math.ceil(people / cap)
      return { value: String(cars * tripDays), basis: `按${who} ${people} 人 ÷ 每车 ${cap} 人，约 ${cars} 辆车 × ${tripDays} 天` }
    }
    return { value: String(tripDays), basis: `按 1 辆车 × ${tripDays} 天，几辆车就把数量乘几` }
  }
  if (unit === 'per_vehicle' || unit === 'per_trip') {
    if (people === null || people <= 0 || cap === null) return null
    const n = Math.ceil(people / cap)
    return unit === 'per_vehicle'
      ? { value: String(n), basis: `按${who} ${people} 人 ÷ 每车 ${cap} 人，约 ${n} 辆车` }
      : { value: String(n), basis: `按${who} ${people} 人 ÷ 每趟 ${cap} 人，约 ${n} 趟` }
  }
  if (unit === 'per_table') {
    if (people === null || people <= 0) return null
    const n = Math.ceil(people / 10)
    return { value: String(n), basis: `按${who} ${people} 人、每桌 10 人，约 ${n} 桌；桌数按实际餐标和座位安排调整` }
  }
  if (unit === 'per_room_night') {
    if (people === null || people <= 0 || tripDays === null || tripDays < 2) return null
    const rooms = Math.ceil(people / 2)
    const nights = tripDays - 1
    return { value: String(rooms * nights), basis: `按${who} ${people} 人、每间 2 人，约 ${rooms} 间 × ${nights} 晚（${tripDays} 天行程按 ${nights} 晚算）；按实际住宿安排调整` }
  }
  if (unit === 'per_session') return { value: '1', basis: '先按 1 场填；实际几场按行程安排' }
  if (unit === 'per_set') return { value: '1', basis: '先按 1 套填；实际几套按活动安排' }
  if (unit === 'per_item') return { value: '1', basis: '先按 1 项填；实际几项按活动安排' }
  return null
}

/** 今天（北京时间）YYYY-MM-DD，用于标出快照里已过期的有效期。 */
export function todayBeijing(now = Date.now()): string {
  return new Date(now + 8 * 3_600_000).toISOString().slice(0, 10)
}

/** 成本表里企业库项的状态说明（来自 hub-status）。返回 null 表示没有要提醒的。 */
export function hubStatusText(status: HubStatusItem): { tone: 'orange' | 'red' | 'gray'; text: string } | null {
  if (status.removed) return { tone: 'red', text: '供应商或服务已从企业库删除，这一项保留原来的价格' }
  if (status.changed) {
    const was = status.snapshotAmountMinor === null ? '未核算' : `${money(status.snapshotAmountMinor).slice(1)} 元`
    const now = status.currentAmountMinor === null ? '未核算' : `${money(status.currentAmountMinor).slice(1)} 元`
    return { tone: 'orange', text: `报价已更新：原 ${was} → 现 ${now}` }
  }
  if (status.expired) return { tone: 'orange', text: '报价已过期，签约前请重新询价' }
  return null
}

const BASE = '/study/api'

async function get<T>(path: string, signal?: AbortSignal): Promise<T> {
  let response: Response
  try {
    response = await fetch(`${BASE}/${path}`, { credentials: 'same-origin', signal })
  } catch (error) {
    if ((error as Error)?.name === 'AbortError') throw error
    throw new PlanningApiError(0, 'network', '网络连接中断')
  }
  const json = await response.json().catch(() => null) as Record<string, unknown> | null
  if (!response.ok || json === null) {
    const fallback = response.status === 404 || response.status === 503 || response.status === 502 ? '企业供应商库暂时用不了' : response.status === 403 ? '没有权限查看企业供应商库' : `请求失败（${response.status}）`
    throw new PlanningApiError(response.status, String(json?.error ?? 'error'), String(json?.message ?? fallback))
  }
  return json as T
}

/** 企业库「用不了」的情况：没装插件、后端没这个接口（404）、服务暂不可用（502/503）、网络中断。 */
export function isHubUnavailable(error: unknown): boolean {
  return error instanceof PlanningApiError && (error.status === 0 || error.status === 404 || error.status === 502 || error.status === 503)
}

export const hubApi = {
  /** 当前工作台装没装企业库插件（插件清单来自 study-material-design 的 /study/api/plugins）。 */
  installed: async (): Promise<boolean> => {
    const r = await get<{ plugins?: { name: string }[] }>('plugins')
    return Array.isArray(r.plugins) && r.plugins.some(p => p.name === CONTEXT_HUB_PLUGIN)
  },
  categories: (signal?: AbortSignal) => get<Categories>('context/categories', signal),
  suppliers: (query: { q?: string; category?: string; limit?: number; offset?: number }, signal?: AbortSignal) => {
    const params = new URLSearchParams()
    if (query.q?.trim()) params.set('q', query.q.trim())
    if (query.category) params.set('category', query.category)
    params.set('limit', String(query.limit ?? 50))
    if (query.offset) params.set('offset', String(query.offset))
    return get<{ items: SupplierSummary[]; total: number }>(`context/suppliers?${params}`, signal)
  },
  supplier: (supplierId: string, signal?: AbortSignal) => get<SupplierDetail>(`context/suppliers/${encodeURIComponent(supplierId)}`, signal),
  status: (projectId: string, signal?: AbortSignal) => get<{ items: HubStatusItem[] }>(`projects/${encodeURIComponent(projectId)}/planning/hub-status`, signal),
}
