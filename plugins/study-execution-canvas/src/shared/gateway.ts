/**
 * 网关错误识别与展示文案（契约 §6，TASK-2.4）。
 *
 * 网关是唯一知道额度与排队状态的组件，前端只能读到：
 * - 结构化 `error.code` / `error.details`（若响应可解析）；
 * - 否则 `Error.message` 字符串里的 `[YX:<code>]` 前缀（契约保证前缀跨插件传播）；
 * - 再否则 HTTP 状态码。
 *
 * 本模块只做解析与文案映射，不推测任何数据。没有 `queue_position` 时只说
 * 「排队中」，没有 `reset_at` 时按 Asia/Shanghai 自然日说「次日 00:00」，
 * 绝不编造位置或进度。
 */
import { tr, type GatewayLocale } from './i18n.ts'

/** 契约 §6.2 的错误码枚举。 */
export const GATEWAY_CODES = [
  'invalid_request', 'invalid_api_key', 'model_not_allowed', 'budget_exhausted',
  'global_budget_exhausted', 'image_quota_exhausted', 'rate_limited', 'concurrency_limited',
  'queue_full', 'queue_timeout', 'upstream_rate_limited', 'upstream_error', 'upstream_timeout',
  'image_too_large', 'unsupported_media', 'content_policy', 'internal_error',
  'invalid_tool_arguments', 'upstream_quota_exceeded', 'context_window_exceeded',
] as const

export type GatewayCode = typeof GATEWAY_CODES[number]
const KNOWN = new Set<string>(GATEWAY_CODES)

/** LiteLLM 原生错误形状（契约 §6.4）→ 契约枚举。 */
const NATIVE_CODES: Record<string, GatewayCode> = {
  EMPTY_RESPONSE: 'upstream_error',
  QUOTA: 'upstream_quota_exceeded',
  CONTEXT_WINDOW_EXCEEDED: 'context_window_exceeded',
  INVALID_TOOL_ARGUMENTS: 'invalid_tool_arguments',
  PI_AI_ERROR: 'upstream_error',
  SERVER: 'upstream_error',
  TRANSPORT: 'upstream_error',
  TIMEOUT: 'upstream_timeout',
  RATE_LIMIT: 'upstream_rate_limited',
  INVALID_REQUEST: 'invalid_request',
  AUTH: 'invalid_api_key',
  budget_exceeded: 'budget_exhausted',
  throttling_error: 'rate_limited',
  rate_limit_error: 'rate_limited',
  token_not_found_in_db: 'invalid_api_key',
  authentication_error: 'invalid_api_key',
  model_not_found: 'model_not_allowed',
  content_policy_violation: 'content_policy',
  context_window_exceeded: 'invalid_request',
  timeout: 'upstream_timeout',
  timeout_error: 'upstream_timeout',
  api_connection_error: 'upstream_error',
  service_unavailable_error: 'upstream_error',
  internal_server_error: 'internal_error',
  api_error: 'upstream_error',
}

/** 只有这些错误可以重试；额度类要等到下一个自然日。 */
const RETRYABLE = new Set<string>([
  'rate_limited', 'concurrency_limited', 'queue_full', 'queue_timeout',
  'upstream_rate_limited', 'upstream_error', 'upstream_timeout', 'internal_error',
])

/** 契约 §6 前端识别规则第 3 条：没有 code 时按状态归类。422 有歧义，不猜。 */
const STATUS_CODES: Record<number, GatewayCode> = {
  400: 'invalid_request',
  401: 'invalid_api_key',
  402: 'image_quota_exhausted',
  403: 'model_not_allowed',
  413: 'image_too_large',
  415: 'unsupported_media',
  429: 'rate_limited',
  500: 'upstream_error',
  503: 'upstream_error',
  502: 'upstream_error',
  504: 'upstream_timeout',
}

export type GatewayTone = 'quota' | 'queue' | 'busy' | 'blocked' | 'unknown'

export interface GatewayDetails {
  scope?: string
  limit?: number
  used?: number
  remaining?: number
  reset_at?: string
  retry_after_seconds?: number
  queue_position?: number
  [key: string]: unknown
}

/** 解析后的展示数据；`code` 为 `unknown` 时保留 `rawCode` 供小字展示。 */
export interface GatewayNotice {
  code: GatewayCode | 'unknown'
  /** 原始机器码（`[YX:xxx]` 或结构化 code），仅未知错误时展示。 */
  rawCode: string | null
  status: number | null
  title: string
  detail: string | null
  /** 单行文本，供时间线、按钮提示、aria 文案使用。 */
  text: string
  tone: GatewayTone
  retryable: boolean
  queuePosition: number | null
  resetAt: string | null
  retryAfterSeconds: number | null
}

export interface GatewayErrorInput {
  message?: string | null
  code?: string | null
  status?: number | null
  details?: GatewayDetails | null
}

// ---- Asia/Shanghai 自然日 ---------------------------------------------------------------

const SHANGHAI_OFFSET_MS = 8 * 3600_000
const DAY_MS = 24 * 3600_000

/** 今天 00:00（Asia/Shanghai）对应的绝对时间。 */
export function shanghaiDayStart(now: Date = new Date()): Date {
  return new Date(Math.floor((now.getTime() + SHANGHAI_OFFSET_MS) / DAY_MS) * DAY_MS - SHANGHAI_OFFSET_MS)
}

/** 下一个 00:00（Asia/Shanghai）对应的绝对时间。 */
export function nextShanghaiMidnight(now: Date = new Date()): Date {
  return new Date(shanghaiDayStart(now).getTime() + DAY_MS)
}

const pad2 = (n: number) => String(n).padStart(2, '0')

/**
 * 额度恢复时间的用户文案。
 * 服务端给了 `reset_at` 就按它说明；对不上自然日边界（±1 分钟）时展示具体
 * 北京时间，不把它伪装成「次日 00:00」。
 */
export function resetLabel(resetAt: string | null | undefined, locale: GatewayLocale, now: Date = new Date()): string {
  const midnight = nextShanghaiMidnight(now)
  if (resetAt) {
    const at = Date.parse(resetAt)
    if (Number.isFinite(at)) {
      if (Math.abs(at - midnight.getTime()) <= 60_000) return tr(locale, 'gateway.reset.next_midnight')
      const wall = new Date(at + SHANGHAI_OFFSET_MS) // 用 UTC 字段读北京时间墙钟
      return tr(locale, 'gateway.reset.at', {
        month: wall.getUTCMonth() + 1, day: wall.getUTCDate(), time: `${pad2(wall.getUTCHours())}:${pad2(wall.getUTCMinutes())}`,
      })
    }
  }
  return tr(locale, 'gateway.reset.next_midnight')
}

// ---- 解析 --------------------------------------------------------------------------------

function isRecord(value: unknown): value is Record<string, any> {
  return typeof value === 'object' && value !== null
}

/** 从错误字符串里找出夹带的 JSON 错误体（dsh-image-gen 会把响应体拼进 message）。 */
function embeddedJson(text: string): Record<string, any> | null {
  const trimmed = text.trim()
  if (trimmed.startsWith('{')) {
    try { return JSON.parse(trimmed) } catch { /* fall through to the first-brace slice */ }
  }
  const start = text.indexOf('{')
  const end = text.lastIndexOf('}')
  if (start >= 0 && end > start) {
    try {
      const parsed: unknown = JSON.parse(text.slice(start, end + 1))
      return isRecord(parsed) ? parsed : null
    } catch { return null }
  }
  return null
}

function codeFrom(body: Record<string, any> | null): string | null {
  if (!body) return null
  const error = isRecord(body.error) ? body.error : null
  const value = error?.code ?? body.code
  return typeof value === 'string' ? value : null
}

function typeFrom(body: Record<string, any> | null): string | null {
  if (!body) return null
  const error = isRecord(body.error) ? body.error : null
  const value = error?.type ?? body.type
  return typeof value === 'string' ? value : null
}

function detailsFrom(body: Record<string, any> | null): GatewayDetails | null {
  if (!body) return null
  const error = isRecord(body.error) ? body.error : null
  const value = error?.details ?? body.details
  return isRecord(value) ? value as GatewayDetails : null
}

/** 数字字段只接受真实数字或纯数字字符串；其他一律当作没有数据。 */
function readNumber(value: unknown): number | null {
  if (typeof value === 'number' && Number.isFinite(value)) return value
  if (typeof value === 'string' && /^\d+(?:\.\d+)?$/.test(value.trim())) return Number(value)
  return null
}

/** 某些错误只在 message 里保留字段（JSON 被截断时）。 */
function detailsFromText(text: string): GatewayDetails {
  const details: GatewayDetails = {}
  const queue = /"?queue_position"?\s*[:=]\s*(\d+)/.exec(text)
  if (queue) details.queue_position = Number(queue[1])
  const reset = /"?reset_at"?\s*[:=]\s*"([^"]+)"/.exec(text)
  if (reset) details.reset_at = reset[1]
  const retry = /"?retry_after_seconds"?\s*[:=]\s*(\d+)/.exec(text) ?? /retry-after\s*[:=]\s*(\d+)/i.exec(text)
  if (retry) details.retry_after_seconds = Number(retry[1])
  const remaining = /"?remaining"?\s*[:=]\s*(\d+(?:\.\d+)?)/.exec(text)
  if (remaining) details.remaining = Number(remaining[1])
  return details
}

function statusFromText(text: string): number | null {
  const image = /image request failed\s*\(\s*(\d{3})\s*\)/i.exec(text) ?? /\bHTTP\s+(\d{3})\b/.exec(text)
  return image ? Number(image[1]) : null
}

function knownOrNative(value: string | null): GatewayCode | null {
  if (!value) return null
  if (KNOWN.has(value)) return value as GatewayCode
  return Object.hasOwn(NATIVE_CODES, value) ? NATIVE_CODES[value]! : null
}

function toneOf(code: GatewayCode): GatewayTone {
  if (code === 'upstream_quota_exceeded' || code === 'budget_exhausted' || code === 'global_budget_exhausted' || code === 'image_quota_exhausted') return 'quota'
  if (code === 'queue_full' || code === 'queue_timeout' || code === 'rate_limited' || code === 'concurrency_limited') return 'queue'
  if (code === 'upstream_rate_limited' || code === 'upstream_error' || code === 'upstream_timeout' || code === 'internal_error') return 'busy'
  return 'blocked'
}

/** 是否为网关错误字符串（供调用方快速判断，不改变原文）。 */
export function isGatewayErrorText(text: string | null | undefined): boolean {
  return typeof text === 'string' && /\[YX:[a-z_]+\]/.test(text)
}

/**
 * 解析一条错误（字符串或结构化对象）。
 * @returns 网关错误 → 展示数据；非网关错误 → null（调用方保留原文展示）。
 */
export function parseGatewayError(
  input: string | GatewayErrorInput | null | undefined,
  locale: GatewayLocale = 'zh',
  now: Date = new Date(),
): GatewayNotice | null {
  if (input == null) return null
  const raw: GatewayErrorInput = typeof input === 'string' ? { message: input } : input
  const message = typeof raw.message === 'string' ? raw.message : ''
  const body = embeddedJson(message)

  const prefixed = /\[YX:([a-z_]+)\]/.exec(message)?.[1] ?? null
  const structured = typeof raw.code === 'string' ? raw.code : null
  const bodyCode = codeFrom(body)
  const bodyType = typeFrom(body)

  const code = knownOrNative(prefixed) ?? knownOrNative(structured) ?? knownOrNative(bodyCode) ?? knownOrNative(bodyType)
  const status = readNumber(raw.status) ?? statusFromText(message) ?? readNumber(body?.status) ?? readNumber(body?.error?.status)
  const details: GatewayDetails = {
    ...detailsFromText(message),
    ...(detailsFrom(body) ?? {}),
    ...(raw.details ?? {}),
  }

  // 未知的 [YX:code]：仍按网关错误展示，但只给通用文案 + 原始 code 小字。
  if (!code) {
    if (prefixed) return buildNotice('unknown', `YX:${prefixed}`, status, details, locale, now)
    // 非 [YX:] 的结构化 code（例如工具层的 NO_KEY）不是网关错误；只有状态码兜底时才算。
    if (structured && !/^\d{3}$/.test(structured)) return null
    if (status == null) return null
    const fallback = STATUS_CODES[status]
    // 422 可能是预算也可能是内容策略，契约要求不得只按状态码猜。
    return fallback ? buildNotice(fallback, null, status, details, locale, now) : null
  }
  return buildNotice(code, null, status, details, locale, now)
}

function buildNotice(
  code: GatewayCode | 'unknown', rawCode: string | null, status: number | null,
  details: GatewayDetails, locale: GatewayLocale, now: Date,
): GatewayNotice {
  const queuePosition = (() => {
    const value = readNumber(details.queue_position)
    return value !== null && Number.isInteger(value) && value > 0 ? value : null
  })()
  const retryAfterSeconds = readNumber(details.retry_after_seconds)
  const resetAt = typeof details.reset_at === 'string' && details.reset_at ? details.reset_at : null
  // 排队信号只来自响应的 details；没有就是没有，不按 429 猜位置。
  const queued = queuePosition !== null || (typeof details.scope === 'string' && /queue/i.test(details.scope))

  let title: string
  let detail: string | null = null
  let tone: GatewayTone
  let retryable = false

  if (code === 'unknown') {
    title = tr(locale, 'gateway.unknown.title')
    // 原始 code 由组件以小字单独展示；detail 留空避免重复。
    detail = null
    tone = 'unknown'
  } else {
    tone = toneOf(code)
    retryable = RETRYABLE.has(code)
    if (code === 'budget_exhausted' || code === 'image_quota_exhausted') {
      title = tr(locale, `gateway.${code}.title`)
      detail = tr(locale, `gateway.${code}.detail`, { reset: resetLabel(resetAt, locale, now) })
    } else if (code === 'global_budget_exhausted') {
      title = tr(locale, `gateway.${code}.title`)
      detail = tr(locale, `gateway.${code}.detail`)
    } else if (code === 'rate_limited' && queued) {
      // 有真实位置才说第 N 位；没有数据只说「排队中」。
      title = tr(locale, 'gateway.queue.title')
      detail = queuePosition !== null ? tr(locale, 'gateway.queue.position', { position: queuePosition }) : null
      retryable = true
    } else {
      title = tr(locale, `gateway.${code}.title`)
      const retry = retryAfterSeconds !== null && retryAfterSeconds > 0
        ? tr(locale, 'gateway.retry.after', { seconds: retryAfterSeconds }) : null
      if ((code === 'queue_full' || code === 'queue_timeout') && queuePosition !== null) {
        detail = [tr(locale, 'gateway.queue.position', { position: queuePosition }), retry].filter(Boolean).join(' · ')
      } else {
        detail = retry
      }
    }
  }

  const text = detail ? `${title} · ${detail}`
    : code === 'unknown' && rawCode ? `${title} · ${tr(locale, 'gateway.unknown.code', { code: rawCode })}`
      : title
  return {
    code, rawCode, status, title, detail, text,
    tone, retryable, queuePosition, resetAt, retryAfterSeconds,
  }
}

/**
 * 聊天工具失败卡里的一行人话摘要：网关错误 → parseGatewayError 的单行文案；
 * 识别不出来返回 null，调用方保留原文。被 deploy/images/harness/patch-tool-output.mjs
 * 内联进宿主工具输出渲染器（T2：失败卡不再直出 [YX:code] 与 yanxue_gateway_error JSON）。
 */
export function plainGatewayErrorText(text: string | null | undefined, now: Date = new Date()): string | null {
  const notice = parseGatewayError(text, 'zh', now)
  return notice ? notice.text : null
}

/**
 * 一条历史错误是否已经过期，不应再作为「当前状态」展示。
 * - 额度类：跨过 Asia/Shanghai 自然日即失效（次日 00:00 重置）；
 * - 排队/限流等瞬时错误：5 分钟内有效；
 * - 未知错误：10 分钟内有效。
 */
export function gatewayNoticeExpired(notice: GatewayNotice, at: number | null | undefined, now: Date = new Date()): boolean {
  if (at == null || !Number.isFinite(at)) return true
  const age = now.getTime() - at
  if (age < 0) return false // 时钟偏差时不提前隐藏
  if (notice.tone === 'quota') return at < shanghaiDayStart(now).getTime()
  if (notice.tone === 'unknown') return age > 10 * 60_000
  return age > 5 * 60_000
}
