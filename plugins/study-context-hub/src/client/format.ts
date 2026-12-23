/** 界面用的纯函数（日期、文件大小、导入字段、默认标签等），方便单测。 */
import { AUDIENCE, PRICE_STATE, priceText, yuan2, type PriceState } from '../shared/labels.ts'

export * from '../shared/labels.ts'

export type TabKey = 'suppliers' | 'references' | 'profile' | 'learning'
export const TAB_STORAGE_KEY = 'yx:context-tab'
const TABS: TabKey[] = ['suppliers', 'references', 'profile', 'learning']

/** 读取项目空间入口卡片写下的默认标签，读后删除；值不对时回落到供应商。 */
export function takeInitialTab(storage: Pick<Storage, 'getItem' | 'removeItem'> | null | undefined): TabKey {
  if (!storage) return 'suppliers'
  let value: string | null = null
  try {
    value = storage.getItem(TAB_STORAGE_KEY)
    if (value !== null) storage.removeItem(TAB_STORAGE_KEY)
  } catch { /* 浏览器禁用存储时忽略 */ }
  return TABS.includes(value as TabKey) ? (value as TabKey) : 'suppliers'
}

const pad = (n: number) => String(n).padStart(2, '0')
/** 所在地没填时从联系地址里推出省市——和研学后端 context/model.ts 的 deriveRegion 是同一套规则，保持一致。 */
const MUNICIPALITY = /^(北京市|天津市|上海市|重庆市)/
const PROVINCE_CITY = /([一-龥]{2,10}(?:省|壮族自治区|回族自治区|维吾尔自治区|自治区))\s*([一-龥]{2,10}市)?/
export function deriveRegion(region: string | null | undefined, address: string | null | undefined): string | null {
  if (region && region.trim()) return region.trim()
  const text = (address ?? '').trim()
  if (!text) return null
  const municipality = MUNICIPALITY.exec(text)
  if (municipality) return municipality[1]!
  const hit = PROVINCE_CITY.exec(text)
  if (hit) return hit[2] ? `${hit[1]}${hit[2]}` : hit[1]!
  return null
}

/** 毫秒时间戳 → 「2026-12-08 14:30」（本机时区）。 */
export function fmtDateTime(ms: number | null | undefined): string {
  if (!ms) return '—'
  const d = new Date(ms)
  if (Number.isNaN(d.getTime())) return '—'
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`
}
export function fmtDate(ms: number | null | undefined): string {
  return fmtDateTime(ms).slice(0, 10)
}

export function fileSize(bytes: number | null | undefined): string {
  if (!bytes && bytes !== 0) return '—'
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`
}

/** 价格状态对应的色调。 */
export function priceTone(state: string | null | undefined): 'green' | 'blue' | 'orange' | 'red' | 'gray' {
  if (state === 'priced') return 'green'
  if (state === 'free') return 'blue'
  if (state === 'zero_unverified') return 'orange'
  if (state === 'pending_inquiry') return 'orange'
  return 'red'
}

/** 元（用户输入）是否合法：最多两位小数的非负数。 */
export function validYuan(text: string): boolean {
  return /^\d{1,10}(\.\d{1,2})?$/.test(text.trim().replace(/[,，]/g, ''))
}

/** 分 → 输入框里的元（不带单位、不带千分位）。 */
export function minorToInput(minor: number | null | undefined): string {
  if (minor === null || minor === undefined) return ''
  const s = yuan2(minor)
  return s ? s.replace(/[, 元]/g, '') : ''
}

/** 导入字段键 → 中文名（和模板表头一致）。 */
export const IMPORT_FIELDS: { key: string; label: string; required?: boolean }[] = [
  { key: 'supplierName', label: '供应商名称', required: true }, { key: 'category', label: '类别', required: true },
  { key: 'region', label: '所在地' }, { key: 'status', label: '合作状态' }, { key: 'contactPerson', label: '联系人' },
  { key: 'phone', label: '电话' }, { key: 'address', label: '地址' }, { key: 'serviceRegions', label: '服务区域' },
  { key: 'servicePurpose', label: '用途/别称' },
  { key: 'serviceName', label: '服务名称' }, { key: 'billingUnit', label: '计价单位' },
  { key: 'priceStudent', label: '学生价' }, { key: 'priceTeacher', label: '教师价' }, { key: 'priceGroup', label: '团队价' }, { key: 'priceAny', label: '通用价' },
  { key: 'season', label: '淡旺季' }, { key: 'capacity', label: '接待上限' }, { key: 'duration', label: '时长(分钟)' },
  { key: 'ageGroups', label: '适用学段' }, { key: 'priceSource', label: '价格来源' }, { key: 'inquiredAt', label: '询价日期' },
  { key: 'validUntil', label: '有效期至' }, { key: 'discounts', label: '优惠政策' }, { key: 'payment', label: '付款方式' },
  { key: 'prepay', label: '预付要求' },
  { key: 'cancellation', label: '取消政策' }, { key: 'qualification', label: '资质' }, { key: 'qualificationValidUntil', label: '资质有效期' },
  { key: 'taxId', label: '税号/信用代码' }, { key: 'bankName', label: '开户银行' }, { key: 'bankAccount', label: '银行账号' },
  { key: 'legalPerson', label: '法定代表人' }, { key: 'otherCode', label: '其他编号' },
  { key: 'note', label: '备注' },
]
export function importFieldLabel(key: string | null | undefined): string {
  if (!key) return '不导入'
  return IMPORT_FIELDS.find(f => f.key === key)?.label ?? key
}

/** 必填字段有没有被映射上；整批指定了类别时，「类别」不算缺。 */
export function missingRequiredMapping(mapping: Record<string, string | null>, defaultCategory?: string | null): string[] {
  const mapped = new Set(Object.values(mapping).filter(Boolean))
  return IMPORT_FIELDS.filter(f => f.required && !mapped.has(f.key) && !(f.key === 'category' && defaultCategory)).map(f => f.label)
}

export interface DecisionRow {
  duplicate: unknown
  issues: { level: string }[]
  /** 这一行会新增什么（供应商 / 服务 / 报价）；库里都已有或有错误时是 null。 */
  adds?: 'supplier' | 'service' | 'quote' | null
}
/**
 * 一行导入数据可以选的处理方式：
 * - 有错误只能跳过；
 * - 没有重复：新增 / 跳过；
 * - 库里已有同名但类别不同的供应商：更新会改到另一家身上，只能另建一家或跳过；
 * - 会新增服务或报价：新增（不改动已有内容）/ 更新（补字段、追加报价版本）/ 跳过；
 * - 库里都已有：更新 / 跳过。
 */
export function decisionOptions(row: DecisionRow): ('create' | 'update' | 'skip')[] {
  if (row.issues.some(i => i.level === 'error')) return ['skip']
  if (!row.duplicate) return ['create', 'skip']
  if ((row.duplicate as { categoryDiffers?: boolean }).categoryDiffers) return ['create', 'skip']
  return row.adds ? ['create', 'update', 'skip'] : ['update', 'skip']
}
/**
 * 一行实际生效的处理方式：优先用用户选的；没选就用这一行自己的默认方式；默认方式不允许时取允许的第一项。
 * 有错误的行后端默认仍是「新增」，但界面只允许「跳过」——这里统一成「跳过」，否则提交前的汇总会把它算进新增。
 * 重复的行没选时保持后端默认的「跳过」，不会因为「更新」排在选项第一位而变成更新。
 */
export function effectiveDecision(
  row: DecisionRow & { decision?: 'create' | 'update' | 'skip' },
  chosen?: 'create' | 'update' | 'skip' | null,
): 'create' | 'update' | 'skip' {
  const options = decisionOptions(row)
  const wanted = chosen ?? row.decision
  return wanted && options.includes(wanted) ? wanted : options[0]
}
export const DECISION: Record<string, string> = { create: '新增', update: '更新（补全资料、追加新价格）', skip: '跳过' }
/** 这一行「新增」时建的是什么。 */
export const ADDS_LABEL: Record<string, string> = { supplier: '新增供应商', service: '新增服务', quote: '新增报价' }
/** 某一行的处理方式标签：库里已有供应商时，「新增」写清楚新增的是什么、不动已有内容。 */
export function decisionLabel(decision: 'create' | 'update' | 'skip', row?: Pick<DecisionRow, 'duplicate' | 'adds'>): string {
  if (decision === 'create' && row?.duplicate && row.adds) return `${ADDS_LABEL[row.adds]}（不改已有内容）`
  return DECISION[decision] ?? decision
}
export const OUTCOME: Record<string, string> = { created: '已新增', updated: '已更新', skipped: '已跳过', failed: '失败' }
export const DUPLICATE_KIND: Record<string, string> = { supplier: '供应商已存在', service: '服务已存在', quote: '报价已存在' }

export function rowPricesText(prices: { audience: string; priceState: PriceState; amountMinor: number | null }[] | undefined): string {
  if (!prices || prices.length === 0) return '—'
  return prices.map(p => `${(AUDIENCE[p.audience] ?? p.audience).replace(/价$/, '')} ${priceText(p)}`).join('；')
}

export function priceStateLabel(state: string | null | undefined): string {
  return PRICE_STATE[state as PriceState] ?? '—'
}

/** 解析逗号/顿号分隔的标签：去空、去重、每个 ≤20 字、最多 20 个。 */
export function parseTags(text: string): string[] {
  const out: string[] = []
  for (const raw of text.split(/[,，、;；\s]+/)) {
    const t = raw.trim().slice(0, 20)
    if (t && !out.includes(t)) out.push(t)
    if (out.length >= 20) break
  }
  return out
}

/** 今天（北京时间）YYYY-MM-DD。 */
export function todayBeijing(now = Date.now()): string {
  return new Date(now + 8 * 3600_000).toISOString().slice(0, 10)
}

export type EntryAction = 'import-suppliers' | 'upload-reference'
export const ACTION_STORAGE_KEY = 'yx:context-action'

/** 读取入口卡片写下的「直接打开」动作，读后删除；值不对时返回 null。动作隐含对应的标签。 */
export function takeEntryAction(storage: Pick<Storage, 'getItem' | 'removeItem'> | null | undefined): EntryAction | null {
  if (!storage) return null
  let value: string | null = null
  try {
    value = storage.getItem(ACTION_STORAGE_KEY)
    if (value !== null) storage.removeItem(ACTION_STORAGE_KEY)
  } catch { /* ignore */ }
  return value === 'import-suppliers' || value === 'upload-reference' ? value : null
}

/** 入口卡片写下的标签和动作合在一起：有动作时以动作对应的标签为准。 */
export function takeEntry(storage: Pick<Storage, 'getItem' | 'removeItem'> | null | undefined): { tab: TabKey; action: EntryAction | null } {
  const tab = takeInitialTab(storage)
  const action = takeEntryAction(storage)
  if (action === 'import-suppliers') return { tab: 'suppliers', action }
  if (action === 'upload-reference') return { tab: 'references', action }
  return { tab, action }
}

/** 列下标 → Excel 列字母（0 → A，25 → Z，26 → AA）。 */
export function columnLetter(index: number): string {
  return index < 26 ? String.fromCharCode(65 + index) : columnLetter(Math.floor(index / 26) - 1) + String.fromCharCode(65 + (index % 26))
}

/** 让 Agent 分析导入表格的请求（填进对话框，由用户发送）。 */
export function importAnalysisPrompt(batch: { batchId: string; fileName: string }): string {
  return `我在「企业空间 → 供应商资源库 → 导入表格」上传了「${batch.fileName}」，系统没能认出表头或必填的列。请帮我分析这份表格：表头在第几行、每一列对应哪个字段，然后用工具把建议填回导入窗口（导入批次 ${batch.batchId}）。表里没有「类别」列的话，请直接建议整批归入哪个类别，不要硬凑一列当类别。`
}

/** 交给 Agent 之后要回到这次导入：记下批次编号，回到企业空间时直接打开。 */
export const IMPORT_PENDING_KEY = 'yx:context-import-pending'
export function rememberPendingImport(storage: Pick<Storage, 'setItem'> | null | undefined, batchId: string): void {
  try { storage?.setItem(IMPORT_PENDING_KEY, batchId) } catch { /* 存不了就算了，用户自己从导入记录里打开 */ }
}
export function takePendingImport(storage: Pick<Storage, 'getItem' | 'removeItem'> | null | undefined): string | null {
  try {
    const id = storage?.getItem(IMPORT_PENDING_KEY) ?? null
    if (id) storage?.removeItem(IMPORT_PENDING_KEY)
    return id && /^ib_[A-Za-z0-9_-]{1,60}$/.test(id) ? id : null
  } catch { return null }
}

// ── 学到的内容（学习引擎） ─────────────────────────────────────

/** 台账里谁做的改动。 */
export const LEARN_ACTOR: Record<string, string> = { user: '你', agent: '研学 Agent', review: '后台复盘', lifecycle: '自动整理' }

export const METHOD_STATE: Record<string, { text: string; tone: 'green' | 'orange' | 'gray' }> = {
  active: { text: '在用', tone: 'green' }, stale: { text: '超过 14 天没用', tone: 'orange' }, archived: { text: '已归档', tone: 'gray' },
}

export const REVIEW_STATUS: Record<string, string> = { queued: '排队中', running: '复盘中', done: '已完成', failed: '没有成功', superseded: '已取消', expired: '已过期' }

/** 复盘的 token 用量写成一句话；没有用量记录时返回空串。 */
export function reviewUsageText(usage: { calls: number; promptTokens: number; completionTokens: number } | undefined | null): string {
  if (!usage || !usage.calls) return ''
  return `调用模型 ${usage.calls} 次，输入 ${usage.promptTokens.toLocaleString('zh-CN')} / 输出 ${usage.completionTokens.toLocaleString('zh-CN')} tokens（平台承担）`
}
