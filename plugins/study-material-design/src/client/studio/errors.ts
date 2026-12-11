/**
 * 图像工作台报错的说人话版本。
 *
 * dsh-image-gen 把网关返回体原样包成一句英文抛出来：
 *   openai-compat image request failed (422): {"error":{"message":"[YX:image_quota_exhausted] 今日生图张数已用完，明日 00:00 重置",…}}
 * 运营人员看到的是「openai-compat … failed (422): {…}」——既像程序坏了，又看不出
 * 是限额用完了。这里把前缀、JSON 外壳和机器码标记都剥掉，只留网关那句人话；限额
 * 用尽时再把已用/上限补上。
 *
 * 纯函数，不依赖 React / 浏览器，测试直接跑。
 */

export interface ParsedStudioError {
  /** 插件包在文案里的 HTTP 状态码；没有就为 null。 */
  status: number | null
  /** 网关的机器码（error.code，如 image_quota_exhausted）；识别不出为 null。 */
  code: string | null
  /** 给人看的那句话：去掉 [YX:…] 标记后的 error.message；不是网关 JSON 时就是原文。 */
  message: string
  details: Record<string, unknown>
}

/** `openai-compat image request failed (422): ` 这类前缀。 */
const FAILED_PREFIX = /^\s*[a-z0-9][a-z0-9 ._-]*\s+(?:request\s+)?failed\s*\((\d{3})\)\s*:\s*/i
/** 网关文案开头的机器码标记：`[YX:image_quota_exhausted] `。 */
const YX_TAG = /^\[YX:([a-z_]+)\]\s*/

export function parseStudioError(raw: string | null | undefined): ParsedStudioError {
  const text = (raw ?? '').trim()
  if (!text) return { status: null, code: null, message: '', details: {} }
  const prefix = FAILED_PREFIX.exec(text)
  const status = prefix ? Number(prefix[1]) : null
  const rest = (prefix ? text.slice(prefix[0].length) : text).trim()

  let body: unknown = null
  try { body = JSON.parse(rest) } catch { /* 不是 JSON：插件自己的文案 */ }
  if (body && typeof body === 'object') {
    const error = (body as { error?: unknown }).error
    if (error && typeof error === 'object') {
      const { message, code, details } = error as { message?: unknown; code?: unknown; details?: unknown }
      const text2 = typeof message === 'string' ? message.trim() : ''
      const tag = YX_TAG.exec(text2)
      return {
        status,
        code: typeof code === 'string' ? code : tag ? tag[1]! : null,
        message: (tag ? text2.slice(tag[0].length) : text2).trim(),
        details: details && typeof details === 'object' ? details as Record<string, unknown> : {},
      }
    }
  }
  return { status, code: null, message: rest, details: {} }
}

function count(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : null
}

/**
 * 面板上显示的那一句。识别不出结构时原样返回（去掉前缀），绝不吞掉错误。
 */
export function humanizeStudioError(raw: string | null | undefined): string {
  const parsed = parseStudioError(raw)
  if (!parsed.message) return ''
  if (parsed.code === 'image_quota_exhausted') {
    const limit = count(parsed.details.limit)
    const used = count(parsed.details.used)
    const tally = limit !== null && used !== null ? `（已用 ${used}/${limit} 张）` : ''
    return `今日生图张数已用完${tally}，明日 00:00 重置。`
  }
  return parsed.message
}
