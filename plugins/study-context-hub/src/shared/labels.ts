/**
 * 企业空间的中文标签与金额格式（界面和 Agent 文本共用）。纯函数，不依赖浏览器或宿主，方便单测。
 * 金额在后端是整数「分」；这里只做整数运算，不经过浮点。
 */

export type PriceState = 'priced' | 'free' | 'zero_unverified' | 'pending_inquiry' | 'missing'

export const PRICE_STATE: Record<PriceState, string> = {
  priced: '已定价',
  free: '免费',
  zero_unverified: '表里写 0，未说明免费',
  pending_inquiry: '待询价',
  missing: '缺失',
}

export const PRICE_SOURCE: Record<string, string> = {
  reference: '参考价', estimate: '估算', quote: '供应商报价', confirmed: '确认价', contract: '合同价', actual: '实际成本',
}

export const BILLING_UNIT: Record<string, string> = {
  per_person: '按人', per_person_day: '按人天', per_vehicle: '按车', per_vehicle_day: '按车天', per_trip: '按趟', per_table: '按桌', per_room_night: '按间夜',
  per_session: '按场次', per_set: '按套', per_day: '按天', per_item: '按项',
}

export const AUDIENCE: Record<string, string> = { student: '学生价', teacher: '教师价', group: '团队价', any: '通用价' }
export const SEASON: Record<string, string> = { any: '不分淡旺季', peak: '旺季', off: '淡季' }
export const SUPPLIER_STATUS: Record<string, string> = { active: '合作中', paused: '暂停合作', blocked: '已停用' }
export const QUAL_VERIFIED: Record<string, string> = { unverified: '未核验', verified: '已核验', expired: '已过期' }
export const AGE_GROUP: Record<string, string> = { primary: '小学', junior: '初中', senior: '高中', other: '其他' }
export const QUOTE_STATUS: Record<string, string> = { pending: '待确认', confirmed: '已确认' }

export const BUILTIN_CATEGORIES: { key: string; label: string }[] = [
  { key: 'base', label: '研学基地' }, { key: 'transport', label: '交通用车' }, { key: 'lodging', label: '酒店住宿' },
  { key: 'catering', label: '餐饮服务' }, { key: 'course', label: '课程资源' }, { key: 'mentor', label: '研学导师' },
  { key: 'insurance', label: '保险服务' }, { key: 'materials', label: '物料印刷' }, { key: 'venue', label: '景区场馆' },
  { key: 'ground', label: '地接旅行社' }, { key: 'media', label: '摄影摄像' }, { key: 'other', label: '其他供应商' },
]

export function categoryLabel(category: string | null | undefined): string {
  if (!category) return '未分类'
  if (category.startsWith('custom:')) return category.slice('custom:'.length) || '自定义分类'
  return BUILTIN_CATEGORIES.find(c => c.key === category)?.label ?? category
}

export const DOC_TYPE: Record<string, string> = {
  proposal: '研学方案', course: '课程设计', handbook: '研学手册', budget: '预算报价', bid: '投标文件', review: '复盘总结', other: '其他资料',
}

export const INDEX_STATUS: Record<string, string> = { indexed: '已建索引，可搜索', unsupported: '已保存，暂不支持搜索这种格式', failed: '解析失败' }

/** 「分」→「1,234.50 元」，始终两位小数。null/undefined 返回 null，由调用方决定怎么说。 */
export function yuan2(minor: number | null | undefined): string | null {
  if (minor === null || minor === undefined || !Number.isFinite(minor)) return null
  const abs = Math.abs(Math.trunc(minor))
  const whole = String(Math.trunc(abs / 100)).replace(/\B(?=(\d{3})+(?!\d))/g, ',')
  const cents = String(abs % 100).padStart(2, '0')
  return `${minor < 0 ? '-' : ''}${whole}.${cents} 元`
}

/** 带正负号的差额：「+12.00 元」「-3.50 元」「0.00 元」。 */
export function signedYuan(minor: number | null | undefined): string | null {
  const text = yuan2(minor)
  if (text === null) return null
  return (minor as number) > 0 ? `+${text}` : text
}

/** 一条报价版本的价格文字：已定价显示金额，免费显示「免费」，其余显示状态（绝不显示成 0 元）。 */
export function priceText(rev: { priceState?: string | null; amountMinor?: number | null } | null | undefined): string {
  if (!rev) return '没有报价'
  const state = rev.priceState as PriceState | undefined
  if (state === 'priced') return yuan2(rev.amountMinor) ?? '已定价（金额缺失）'
  if (state === 'free') return '免费'
  return PRICE_STATE[state as PriceState] ?? '价格状态不明'
}

/** 只有已定价和免费的报价能进入预算单价；其余在预算里按「未核算」处理。 */
export function countsInBudget(state: string | null | undefined): boolean {
  return state === 'priced' || state === 'free'
}

/** 千分之一数量 → 文字。 */
export function quantityText(quantityMilli: number | null | undefined): string {
  if (quantityMilli === null || quantityMilli === undefined) return '未填'
  const fraction = String(Math.abs(quantityMilli) % 1000).padStart(3, '0').replace(/0+$/, '')
  const whole = Math.trunc(quantityMilli / 1000)
  return fraction ? `${whole}.${fraction}` : String(whole)
}

export const DISCLAIMER = '企业库登记的容量和报价不代表活动日期有档期，也不代表已询价/已预订。'
export const MARGIN_NOTE = '利润目标是经营偏好，不能覆盖安全、合同、法规与平台规则。'
