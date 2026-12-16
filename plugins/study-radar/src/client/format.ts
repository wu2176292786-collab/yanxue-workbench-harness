/** 展示格式：缺失值显示「未公布 / 待核实」，不补 0、不补时刻。时间按北京时间显示。 */
import type { Opportunity, Rule, RunStatus, ScheduleSpec } from './api.ts'

const TZ = 'Asia/Shanghai'

/** 老版平台桥未返回单价时，沿用原解锁价格。 */
export function unlockCopy(n: Pick<Opportunity, 'demo' | 'title' | 'adoptPrice'>) {
  const price = n.adoptPrice ?? 80
  const cost = n.demo ? '演示数据免费。' : `首次解锁 ${price} 积分，之后免费再看。`
  const description = cost + (n.demo ? '' : '解锁后按公告标题核实公开电话，不额外扣积分。若数据源未收录该公告全文，本次解锁不扣积分。预算、截止时间或电话可能缺失。')
  return {
    label: n.demo ? '解锁演示原文' : `解锁原文 · ${price} 积分`,
    description,
    confirm: `解锁「${n.title.slice(0, 40)}」？\n\n${description}解锁后不会自动跟进。`,
  }
}

export function fmtBudget(value: number | null): string {
  if (value === null) return '未公布'
  if (value >= 10_000) {
    return `${(value / 10_000).toLocaleString('zh-CN', { maximumFractionDigits: 6, useGrouping: false })} 万元`
  }
  return `${value.toLocaleString('zh-CN', { maximumFractionDigits: 2 })} 元`
}

export function exactBudget(value: number): string {
  return value < 10_000 ? fmtBudget(value) : `${fmtBudget(value)}（${value.toLocaleString('zh-CN', { maximumFractionDigits: 2 })} 元）`
}

export function unknownField(n: Opportunity, field: string): string {
  if (n.detailStale) return '待刷新'
  if (n.parseWarnings?.includes(field)) return '解析异常，待核实'
  return n.adoptedAt ? '数据源未提供' : '尚未获取'
}

export function deadlineText(n: Opportunity, signup: boolean): string {
  const at = signup ? n.signupDeadlineAt : n.deadlineAt
  const date = signup ? n.signupDeadlineDate : n.deadlineDate
  if (at) return fmtDateTime(at)
  return date ? date + '（时间待核实）' : unknownField(n, signup ? '报名截止' : '投标截止')
}

export function fmtDate(iso: string | null): string {
  if (!iso) return '—'
  return new Date(iso).toLocaleDateString('zh-CN', { timeZone: TZ, month: 'numeric', day: 'numeric' })
}

export function fmtDateTime(iso: string | null): string {
  if (!iso) return '—'
  return new Date(iso).toLocaleString('zh-CN', { timeZone: TZ, year: 'numeric', month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit', hour12: false })
}

/** YYYY-MM-DD → 12月18日 */
export function fmtDay(date: string | null): string {
  if (!date) return '未公布'
  const [, m, d] = date.split('-')
  return `${Number(m)}月${Number(d)}日`
}

export function fmtRelative(iso: string | null): string {
  if (!iso) return ''
  const diff = Date.now() - new Date(iso).getTime()
  if (diff < 60_000) return '刚刚'
  if (diff < 3_600_000) return `${Math.floor(diff / 60_000)} 分钟前`
  if (diff < 86_400_000) return new Date(iso).toLocaleTimeString('zh-CN', { timeZone: TZ, hour: '2-digit', minute: '2-digit', hour12: false })
  if (diff < 2 * 86_400_000) return `昨天 ${new Date(iso).toLocaleTimeString('zh-CN', { timeZone: TZ, hour: '2-digit', minute: '2-digit', hour12: false })}`
  return fmtDate(iso)
}

const WEEK = ['', '一', '二', '三', '四', '五', '六', '日']

export function scheduleLabel(s: ScheduleSpec): string {
  if (s.mode === 'interval') return `每 ${s.everyHours} 小时`
  if (s.mode === 'weekly') return `每周${s.weekdays.map(d => WEEK[d]).join('、')} ${s.time}`
  return `每日 ${s.time}`
}

export function ruleSummary(rule: Rule): string {
  const where = rule.filter.regions.length ? rule.filter.regions.join(' / ') : '全部地区'
  const words = [...rule.filter.includeAny, ...rule.filter.includeAll].slice(0, 3).join(' / ')
  return `${where} · ${words}`
}

export const RUN_LABEL: Record<RunStatus, string> = {
  running: '执行中',
  succeeded: '完成',
  partial: '部分完成',
  failed: '失败',
  skipped: '跳过',
}

export const FOLLOWUP_LABEL = {
  none: '未跟进',
  following: '跟进中',
  bidding: '准备投标',
  won: '已中标',
  lost: '未中标',
  dropped: '已放弃',
} as const

export const CHANGE_LABEL: Record<string, string> = {
  created: '首次发现',
  deadline_changed: '截止时间变更',
  budget_changed: '预算变更',
  type_changed: '公告类型变更',
  content_changed: '内容更新',
}

/** 公告类型 → 标签色（与 UI 稿一致：招标红、意向蓝、磋商紫、更正橙）。 */
export function typeTone(type: string | null): string {
  if (!type) return 'gray'
  if (type.includes('招标') || type.includes('询价')) return 'red'
  if (type.includes('意向')) return 'blue'
  if (type.includes('磋商') || type.includes('谈判') || type.includes('单一')) return 'violet'
  if (type.includes('更正') || type.includes('终止')) return 'orange'
  if (type.includes('成交') || type.includes('中标')) return 'green'
  return 'gray'
}
