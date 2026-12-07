/**
 * 积分数据的唯一入口。
 *
 * 数据来自控制面 Spawner 的实例子域积分桥 `/__yx/credits/*`：浏览器同源请求，
 * 由 Spawner 用平台会话直接应答（见 services/spawner/src/proxy/instance-proxy.ts）。
 * 工作台实例本身不持有任何控制面凭据；这里也绝不读取或传递 token。
 *
 * 拿不到数据时（本地直连 Harness 3180、或控制面尚未升级）如实降级：
 * UI 显示「积分服务暂不可用」，而不是伪造余额。
 */

export const CREDITS_API_BASE = '/__yx/credits'

export interface CreditSummary {
  balanceCredits: number
  freeRemaining: number
  freeDay: string | null
  arrearsCredits: number
  availableCredits: number
  dailyFreeCredits: number
  todayConsumedCredits: number
  todayFreeUsedCredits: number
  todayCostCny: number
  monthConsumedCredits: number
  resetAt: string
}

export interface CreditLedgerEntry {
  id: string
  kind: string
  source: string
  amountCredits: number
  priceCredits: number
  freeCredits: number
  paidCredits: number
  uncoveredCredits: number
  model: string | null
  inputTokens: number | null
  outputTokens: number | null
  imageCount: number | null
  day: string
  createdAt: string
}

export interface CreditPricing {
  cnyPerCredit: number
  dailyFreeCredits: number
  imageModels: Array<{ model: string; creditsPerImage: number }>
  textModels: Array<{ model: string; inputCreditsPerMtok: number; outputCreditsPerMtok: number }>
}

export interface CreditLinks {
  /** 主站「我的账号」页：兑换码入口在那里，也是当前唯一可靠的充值方式。 */
  accountUrl: string | null
}

export interface CreditBundle {
  summary: CreditSummary
  links: CreditLinks
}

/** 结构化错误：面板据此区分「控制面未接入」和「临时失败」。 */
export class CreditsRequestError extends Error {
  readonly status: number
  readonly code: string
  constructor(status: number, code: string, message: string) {
    super(message)
    this.name = 'CreditsRequestError'
    this.status = status
    this.code = code
  }
  get unavailable(): boolean {
    return this.status === 404 || this.status === 503
  }
}

async function request<T>(path: string, signal?: AbortSignal): Promise<T> {
  let response: Response
  try {
    response = await fetch(`${CREDITS_API_BASE}${path}`, {
      method: 'GET',
      credentials: 'same-origin',
      headers: { accept: 'application/json' },
      cache: 'no-store',
      signal,
    })
  } catch (error) {
    if ((error as Error)?.name === 'AbortError') throw error
    throw new CreditsRequestError(0, 'network', '网络暂时不可用')
  }
  const payload = await response.json().catch(() => ({})) as Record<string, any>
  if (!response.ok) {
    throw new CreditsRequestError(
      response.status,
      String(payload.error ?? `http_${response.status}`),
      String(payload.message ?? '积分服务暂时不可用'),
    )
  }
  return payload as T
}

export function fetchCreditSummary(signal?: AbortSignal): Promise<CreditBundle> {
  return request<{ summary: CreditSummary; links: CreditLinks }>('/summary', signal).then(payload => ({
    summary: payload.summary,
    links: { accountUrl: payload.links?.accountUrl ?? null },
  }))
}

export function fetchCreditTransactions(limit = 20, signal?: AbortSignal): Promise<CreditLedgerEntry[]> {
  return request<{ entries: CreditLedgerEntry[] }>(`/transactions?limit=${limit}`, signal)
    .then(payload => payload.entries)
}

export function fetchCreditPricing(signal?: AbortSignal): Promise<CreditPricing> {
  return request<{ pricing: CreditPricing }>('/pricing', signal).then(payload => payload.pricing)
}

export interface RedeemResult {
  credits: number
  summary: CreditSummary
}

/**
 * 兑换码充值：POST 到积分桥，同源携带平台会话。
 * 失败抛 CreditsRequestError，message 是服务端给的人话，可直接展示。
 */
export async function redeemCreditCode(code: string): Promise<RedeemResult> {
  let response: Response
  try {
    response = await fetch(`${CREDITS_API_BASE}/redeem`, {
      method: 'POST',
      credentials: 'same-origin',
      headers: { 'content-type': 'application/json', accept: 'application/json' },
      cache: 'no-store',
      body: JSON.stringify({ code }),
    })
  } catch {
    throw new CreditsRequestError(0, 'network', '网络暂时不可用，请稍后再试')
  }
  const payload = await response.json().catch(() => ({})) as Record<string, any>
  if (!response.ok) {
    throw new CreditsRequestError(
      response.status,
      String(payload.error ?? `http_${response.status}`),
      String(payload.message ?? '兑换失败，请检查兑换码后重试'),
    )
  }
  return payload as RedeemResult
}

// ---- 展示格式 ----------------------------------------------------------------------

/**
 * 积分显示：至少一位小数、最多两位（设计稿的 38.5 / 86.0 / 4.0 口径）。
 * 38.50 → 38.5；86.00 → 86.0；0.35 → 0.35。
 */
export function formatCredits(value: number | null | undefined): string {
  const n = typeof value === 'number' && Number.isFinite(value) ? value : 0
  const rounded = Math.round(n * 100) / 100
  return rounded.toFixed(2).replace(/0$/, '')
}

/** 带符号的积分变化：消费为负数。 */
export function formatCreditDelta(value: number): string {
  if (value > 0) return `+${formatCredits(value)}`
  if (value < 0) return `-${formatCredits(Math.abs(value))}`
  return formatCredits(0)
}

const KIND_LABEL: Record<string, string> = {
  consume: '使用',
  grant_free: '每日免费额度',
  grant_paid: '充值',
  adjust: '管理员调整',
  refund: '退款',
  expire: '过期',
}

const SOURCE_LABEL: Record<string, string> = {
  text_token: '文本对话',
  image_count: '图片生成',
  daily: '每日额度',
  redemption: '兑换码',
  admin: '管理员',
  refund: '退款',
  reconcile: '对账',
}

export function ledgerKindLabel(kind: string): string {
  return KIND_LABEL[kind] ?? kind
}

export function ledgerSourceLabel(source: string): string {
  return SOURCE_LABEL[source] ?? source
}

/** 一条流水的可读摘要：类型 + 模型/张数/token。 */
export function ledgerEntryTitle(entry: CreditLedgerEntry): string {
  const parts: string[] = [ledgerSourceLabel(entry.source)]
  if (entry.imageCount) parts.push(`${entry.imageCount} 张`)
  if (entry.model) parts.push(entry.model)
  const tokens = (entry.inputTokens ?? 0) + (entry.outputTokens ?? 0)
  if (!entry.imageCount && tokens > 0) parts.push(`${tokens.toLocaleString('zh-CN')} tokens`)
  return parts.join(' · ')
}

/** 流水对用户的积分变化：消费记负，其余记入账增量。 */
export function ledgerEntryDelta(entry: CreditLedgerEntry): number {
  if (entry.kind === 'consume') return -entry.priceCredits
  if (entry.kind === 'grant_free') return entry.freeCredits
  return entry.amountCredits
}

/** 北京时间显示（账本按 Asia/Shanghai 自然日分区）。 */
export function formatLedgerTime(iso: string): string {
  const date = new Date(iso)
  if (Number.isNaN(date.getTime())) return ''
  const shifted = new Date(date.getTime() + 8 * 3600_000)
  return shifted.toISOString().slice(5, 16).replace('T', ' ')
}
