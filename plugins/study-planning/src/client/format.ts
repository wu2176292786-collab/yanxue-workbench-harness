/** 显示用的格式化与输入解析。金额：后端是整数「分」，这里只做整数/字符串运算，不经过浮点。 */
import type { ArtifactType, Availability, Category, PriceSource, Snapshot, StageStatus } from './api.ts'

/** 分 → ¥270,000 或 ¥1,006.11。 */
export function money(minor: number | null | undefined): string {
  if (minor === null || minor === undefined) return '—'
  const abs = Math.abs(minor)
  const whole = String(Math.trunc(abs / 100)).replace(/\B(?=(\d{3})+(?!\d))/g, ',')
  const cents = abs % 100
  return `${minor < 0 ? '-' : ''}¥${whole}${cents ? `.${String(cents).padStart(2, '0')}` : ''}`
}

/** 分 → 输入框里的「1500」或「4500.50」。 */
export function minorToInput(minor: number | null | undefined): string {
  if (minor === null || minor === undefined) return ''
  const cents = minor % 100
  return `${Math.trunc(minor / 100)}${cents ? `.${String(cents).padStart(2, '0')}` : ''}`
}

/** 输入的元 → 分；格式不对返回 null。 */
export function inputToMinor(text: string): number | null {
  const match = /^(\d{1,10})(?:\.(\d{1,2}))?$/.exec(text.trim().replace(/[,，¥￥\s]/g, ''))
  if (!match) return null
  return Number(match[1]) * 100 + Number(((match[2] ?? '') + '00').slice(0, 2))
}

export function quantityText(quantityMilli: number): string {
  const fraction = String(quantityMilli % 1000).padStart(3, '0').replace(/0+$/, '')
  return fraction ? `${Math.trunc(quantityMilli / 1000)}.${fraction}` : String(Math.trunc(quantityMilli / 1000))
}

export function timeAgo(at: number, now = Date.now()): string {
  const seconds = Math.max(0, Math.round((now - at) / 1000))
  if (seconds < 60) return '刚刚'
  if (seconds < 3600) return `${Math.floor(seconds / 60)} 分钟前`
  if (seconds < 86400) return `${Math.floor(seconds / 3600)} 小时前`
  return new Date(at).toLocaleDateString('zh-CN', { month: 'numeric', day: 'numeric' })
}

export const STATUS_LABEL: Record<StageStatus, string> = { not_started: '未开始', in_progress: '进行中', awaiting_confirm: '待确认', done: '已确认', stale: '待重新确认' }
export const SOURCE_LABEL: Record<string, string> = { project: '项目资料', user: '手动填写', agent: 'Agent 填写', document: '文件提取' }
export const KIND_LABEL: Record<string, string> = { course: '课程', transfer: '交通', meal: '用餐', rest: '休息', other: '其他' }
export const CATEGORY_LABEL: Record<Category, string> = { base: '研学基地', transport: '交通用车', lodging: '住宿', catering: '餐饮', mentor: '研学导师', insurance: '保险', materials: '物料', other: '其他' }
export const CATEGORIES = Object.keys(CATEGORY_LABEL) as Category[]
export const AVAILABILITY_LABEL: Record<Availability, string> = { unknown: '档期未知', pending: '档期待确认', confirmed: '档期已确认', unavailable: '档期不可用' }
export const PRICE_SOURCE_LABEL: Record<PriceSource, string> = { reference: '参考价', estimate: '估算', quote: '供应商报价', confirmed: '确认价', contract: '合同价', actual: '实际成本' }
export const ARTIFACT_LABEL: Record<ArtifactType, string> = { proposal: '研学方案', student_handbook: '学生手册', teacher_handbook: '教师带队手册', budget_sheet: '预算表', other: '其他成果' }

const options = <T extends string>(labels: Record<T, string>) => (Object.keys(labels) as T[]).map(value => ({ value, label: labels[value] }))
export const KIND_OPTIONS = options(KIND_LABEL)
export const CATEGORY_OPTIONS = options(CATEGORY_LABEL)
export const AVAILABILITY_OPTIONS = options(AVAILABILITY_LABEL)
export const PRICE_SOURCE_OPTIONS = options(PRICE_SOURCE_LABEL)

/** 下载只生成当前版本的文件，交付仍需用户确认。 */
export function exportDraftReason(snap: Snapshot): string {
  if (snap.quality?.checkedRevision !== snap.revision) return '当前版本尚未检查'
  if (!snap.quality.hardPass) return '系统检查未通过'
  return snap.stages.some(s => s.key === 'delivery' && s.status === 'done') ? '' : '尚未确认交付'
}
