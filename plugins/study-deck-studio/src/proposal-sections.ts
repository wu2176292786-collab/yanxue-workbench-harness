/**
 * 策划数据（study_planning_get 的快照）→ 矢量排版引擎的输入。
 *
 * 这是一张「只翻译、不创作」的映射表：
 *   · 需求、行程、资源、成本、预算、方案正文、质检结论，全部来自快照里的真实字段；
 *   · 没有的东西不写（缺模块就不排那一章，没有价格就写「未核算」而不是 0 元）；
 *   · 不确定的东西明说（待确认的需求加「（待确认）」，过期模块在章节开头标出，草案在封面写出来）。
 *
 * 不 import backend/study 的源码：那边正在被并发修改，而且把两个包的依赖绑死没有好处。
 * 这里按快照的实际结构重新声明类型；后端自己的口径（类别名、价格来源名、成果类型名）
 * 用本地常量表镜像，tests/proposal.test.ts 会拿后端真实导出逐个比对，防止两边悄悄走样。
 */
import { DeckFileError } from './deck-file.ts'
import { bullet, heading, quantityText, section, table, yuan, type DeckSection, type DeckSource } from './deck-source.ts'

// ── 快照结构（只声明用到的那部分）───────────────────────────────

export interface PlanningFieldSpec {
  label: string
  type: string
  dep?: string
  core?: boolean
  options?: Array<{ value: string; label: string }>
}

export interface PlanningRequirement {
  value: string | number | null
  status?: string
  source?: string
  sourceRef?: string | null
}

export interface PlanningItineraryItem {
  itemId?: string
  day: number
  startAt: string
  endAt: string
  kind?: string
  title: string
  location?: string | null
  objective?: string | null
  activity?: string | null
  assessment?: string | null
  resourceNeeds?: string | null
  risk?: string | null
}

export interface PlanningResource {
  resourceId?: string
  category: string
  name: string
  provider?: string | null
  capacity?: string | null
  availability?: string
  contact?: string | null
  note?: string | null
}

export interface PlanningBudgetItem {
  itemId: string
  category: string
  name: string
  quantityMilli: number
  unit: string
  unitPriceMinor: number | null
  priceSource: string
  validUntil?: string | null
  note?: string | null
}

export interface PlanningProposalSection {
  content: string
  source?: string
  updatedAt?: number
  revision?: number
  stale?: boolean
  staleReason?: string | null
}

export interface PlanningProposalEntry {
  key: string
  title: string
  section: PlanningProposalSection | null
}

export interface PlanningArtifact {
  artifactId?: string
  type: string
  title: string
  url?: string | null
  note?: string | null
  version?: number
  inputRevision?: number
  stale?: boolean
  staleReason?: string | null
  reviewStatus?: string
}

export interface PlanningReviewIssue {
  dimension?: string
  level?: string
  location?: string | null
  problem: string
  fix?: string | null
}

export interface PlanningReview {
  inputRevision?: number
  by?: string
  summary?: string
  issues?: PlanningReviewIssue[]
  stale?: boolean
}

export interface PlanningBudgetSummary {
  currency?: string
  costMinor: number
  unpricedCount: number
  complete: boolean
  chargedHeadcount: number | null
  budgetMinor: number | null
  remainingMinor: number | null
  costPerStudentMinor: number | null
  missing: string[]
  subtotals: Record<string, number | null>
  byCategory: Array<{ category: string; label?: string; costMinor: number; items: number; unpriced: number }>
  unconfirmedCount: number
}

export interface PlanningQualityIssue {
  id?: string
  gate?: string
  severity: string
  stage?: string
  message: string
  ref?: string | null
}

export interface PlanningQualityReport {
  issues: PlanningQualityIssue[]
  hardPass: boolean
  gates: {
    G1?: { status?: string; blockers?: number; warnings?: number }
    G2?: { status?: string; note?: string; errors?: number; warnings?: number; suggestions?: number }
    G3?: { status?: string; blockers?: number; warnings?: number }
  }
  checkedRevision?: number
}

export interface PlanningStage {
  key?: string
  label: string
  status?: string
  note?: string | null
}

export interface PlanningSnapshot {
  projectId: string
  projectName: string
  revision: number
  tripDays: number | null
  fields: Record<string, PlanningFieldSpec>
  requirements: Record<string, PlanningRequirement>
  itinerary: PlanningItineraryItem[]
  resources: PlanningResource[]
  budgetItems: PlanningBudgetItem[]
  proposal: PlanningProposalEntry[]
  artifacts: PlanningArtifact[]
  review: PlanningReview | null
  budget: PlanningBudgetSummary
  quality: PlanningQualityReport
  stages: PlanningStage[]
}

// ── 后端口径的本地镜像（tests/proposal.test.ts 拿后端真实导出逐个比对）──

export const CATEGORY_LABEL: Record<string, string> = {
  base: '研学基地',
  transport: '交通用车',
  lodging: '住宿',
  catering: '餐饮',
  mentor: '研学导师',
  insurance: '保险',
  materials: '物料',
  other: '其他',
}

export const PRICE_SOURCE_LABEL: Record<string, string> = {
  reference: '参考价',
  estimate: '估算',
  quote: '供应商报价',
  confirmed: '确认价',
  contract: '合同价',
  actual: '实际成本',
}

export const ARTIFACT_LABEL: Record<string, string> = {
  proposal: '研学方案',
  student_handbook: '学生手册',
  teacher_handbook: '教师带队手册',
  budget_sheet: '预算表',
  other: '其他成果',
}

const KIND_LABEL: Record<string, string> = {
  course: '课程',
  transfer: '交通',
  meal: '用餐',
  rest: '休息',
  other: '其他',
}

const AVAILABILITY_LABEL: Record<string, string> = {
  unknown: '未确认',
  pending: '待确认',
  confirmed: '已确认',
  unavailable: '不可用',
}

const STAGE_STATUS_LABEL: Record<string, string> = {
  not_started: '未开始',
  in_progress: '进行中',
  awaiting_confirm: '待确认',
  done: '已完成',
  stale: '已过期',
}

const REVIEW_LEVEL_LABEL: Record<string, string> = {
  error: '必须改',
  warning: '建议改',
  suggestion: '可以更好',
}

/** 需求字段按业务事实分组，PPT 里分三个小标题读起来才不乱。 */
const DEP_GROUP: Array<{ title: string; deps: string[] }> = [
  { title: '客户与对象', deps: ['client', 'audience', 'headcount'] },
  { title: '时间与路线', deps: ['dates', 'route', 'theme'] },
  { title: '预算与偏好', deps: ['budget', 'logistics', 'care'] },
]

// ── 校验 ────────────────────────────────────────────────────────

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function reject(message: string): never {
  throw new DeckFileError('invalid_planning', message)
}

/**
 * 快照校验：形状不对就拒收，不做「尽量凑合」的兜底。
 * 理由很实际——金额、版本号、方案正文都是要写进 PPT 的事实，猜错一个字就是错的事实。
 */
export function parsePlanningSnapshot(raw: unknown): PlanningSnapshot {
  if (!isObject(raw)) reject('planning 需要是 study_planning_get 返回的那份策划数据对象。')

  // 最常见的误用：把手册 JSON 传进来了。
  if (!('requirements' in raw) && 'meta' in raw) {
    reject('这份看起来是研学手册 JSON（顶层是 meta）。手册请用 study_generate_deck；这里是「策划数据 → 方案 PPT」。')
  }

  const revision = raw.revision
  if (typeof revision !== 'number' || !Number.isInteger(revision) || revision < 0) {
    reject('这份策划数据里没有版本号（revision）。请先调用 study_planning_get 读到当前版本，再把它的返回结果原样传进来。')
  }

  const required: Array<[string, (value: unknown) => boolean, string]> = [
    ['projectName', (value) => typeof value === 'string' && value.trim().length > 0, '项目名称'],
    ['fields', isObject, '需求字段说明（fields）'],
    ['requirements', isObject, '需求（requirements）'],
    ['itinerary', Array.isArray, '课程行程（itinerary）'],
    ['resources', Array.isArray, '资源（resources）'],
    ['budgetItems', Array.isArray, '成本项（budgetItems）'],
    ['proposal', Array.isArray, '方案模块（proposal）'],
    ['budget', isObject, '预算汇总（budget）'],
    ['quality', isObject, '质检结果（quality）'],
  ]
  const missing = required.filter(([key, ok]) => !ok(raw[key])).map(([, , label]) => label)
  if (missing.length) {
    reject(
      `这份策划数据不完整，缺：${missing.join('、')}。` +
        '请重新调用 study_planning_get（带 includeProposal: true）并把返回结果原样传进来，不要自己删减或改写字段。'
    )
  }

  const budget = raw.budget as Record<string, unknown>
  if (typeof budget.costMinor !== 'number' || !Number.isInteger(budget.costMinor)) {
    reject('策划数据里的预算汇总（budget.costMinor）不是系统算好的金额，PPT 不能自己算钱。请重新读取策划数据。')
  }

  // ── 以下是「形状像但内容假」的拦截 ──────────────────────────────
  // 真实用户测试里，Agent 因为拿不到结构化快照，凭记忆重建了一份：字段说明没有 label、
  // 成本项用的是「元」而不是整数分、方案模块全是空的。原来的校验只看顶层键在不在，放行了，
  // 结果生成了一份 17 页、每页都写「尚未填写」的 PPT。宁可拒收，也不能把空壳当成方案交出去。
  const fields = raw.fields as Record<string, unknown>
  const badFieldSpecs = Object.entries(fields).filter(([, spec]) => !isObject(spec) || typeof spec.label !== 'string' || !spec.label.trim())
  if (Object.keys(fields).length === 0 || badFieldSpecs.length > 0) {
    reject(
      '这份策划数据里的需求字段说明（fields）不是后端给的那份：每个字段都应带 label。' +
        '不要自己拼 planning 对象——把 projectId 传给 study_generate_proposal_deck，让工具自己去后端读。'
    )
  }
  const unknownRequirementKeys = Object.keys(raw.requirements as Record<string, unknown>).filter((key) => !(key in fields))
  if (unknownRequirementKeys.length > 0) {
    reject(`需求里出现了字段说明里没有的键（${unknownRequirementKeys.join('、')}），这份数据不是后端返回的原始快照。`)
  }

  const budgetItems = raw.budgetItems as unknown[]
  const badBudgetItems = budgetItems.filter((item) => {
    if (!isObject(item)) return true
    return (
      typeof item.itemId !== 'string' ||
      typeof item.name !== 'string' ||
      typeof item.category !== 'string' ||
      typeof item.quantityMilli !== 'number' ||
      !Number.isInteger(item.quantityMilli) ||
      typeof item.unit !== 'string' ||
      typeof item.priceSource !== 'string' ||
      !(item.unitPriceMinor === null || (typeof item.unitPriceMinor === 'number' && Number.isInteger(item.unitPriceMinor)))
    )
  })
  if (badBudgetItems.length > 0) {
    reject(
      `有 ${badBudgetItems.length} 个成本项的格式不对：数量必须是整数千分之一（quantityMilli）、单价必须是整数分（unitPriceMinor），编号是 itemId。` +
        '自己拼出来的成本项会被这里拦下——请传 projectId 让工具去后端读。'
    )
  }
  if (!isObject(budget.subtotals)) reject('预算汇总里没有 subtotals（系统算好的每项小计），PPT 不能自己算钱。')

  const itinerary = raw.itinerary as unknown[]
  const badItinerary = itinerary.filter((item) => {
    if (!isObject(item)) return true
    return (
      typeof item.day !== 'number' ||
      typeof item.startAt !== 'string' ||
      typeof item.endAt !== 'string' ||
      typeof item.title !== 'string' ||
      typeof item.kind !== 'string'
    )
  })
  if (badItinerary.length > 0) reject(`有 ${badItinerary.length} 条行程的格式不对（需要 day / startAt / endAt / kind / title）。`)

  const resources = raw.resources as unknown[]
  const badResources = resources.filter((item) => !isObject(item) || typeof item.name !== 'string' || typeof item.category !== 'string' || typeof item.availability !== 'string')
  if (badResources.length > 0) reject(`有 ${badResources.length} 项资源的格式不对（需要 name / category / availability）。`)

  const proposal = raw.proposal as unknown[]
  const badProposal = proposal.filter((entry) => {
    if (!isObject(entry)) return true
    if (typeof entry.key !== 'string' || !/^m\d{2}$/.test(entry.key) || typeof entry.title !== 'string') return true
    return !(entry.section === null || (isObject(entry.section) && typeof entry.section.content === 'string'))
  })
  if (badProposal.length > 0) {
    reject('方案模块的格式不对：需要 [{key:"m01", title:"…", section:{content:"…"}|null}]。请传 projectId 让工具去后端读。')
  }

  const quality = raw.quality as Record<string, unknown>
  if (!Array.isArray(quality.issues) || typeof quality.hardPass !== 'boolean' || !isObject(quality.gates)) {
    reject('策划数据里的质检结果（quality）不完整，PPT 里不能凭空写检查结论。')
  }

  // 全空的快照没有排版的价值：生成一份每页都写「尚未填写」的 PPT 只会让人误以为方案做好了。
  const hasRequirement = Object.values(raw.requirements as Record<string, unknown>).some(
    (field) => isObject(field) && field.value !== null && field.value !== undefined
  )
  const hasModule = proposal.some((entry) => isObject(entry) && isObject(entry.section) && String((entry.section as any).content ?? '').trim())
  if (!hasRequirement && itinerary.length === 0 && resources.length === 0 && budgetItems.length === 0 && !hasModule) {
    reject('这份策划数据里没有任何内容（需求、行程、资源、成本、方案模块都是空的），没有生成 PPT。')
  }

  return {
    projectId: typeof raw.projectId === 'string' ? raw.projectId : '',
    projectName: (raw.projectName as string).trim(),
    revision,
    tripDays: typeof raw.tripDays === 'number' && Number.isInteger(raw.tripDays) ? raw.tripDays : null,
    fields: raw.fields as Record<string, PlanningFieldSpec>,
    requirements: raw.requirements as Record<string, PlanningRequirement>,
    itinerary: raw.itinerary as PlanningItineraryItem[],
    resources: raw.resources as PlanningResource[],
    budgetItems: raw.budgetItems as PlanningBudgetItem[],
    proposal: raw.proposal as PlanningProposalEntry[],
    artifacts: Array.isArray(raw.artifacts) ? (raw.artifacts as PlanningArtifact[]) : [],
    review: isObject(raw.review) ? (raw.review as PlanningReview) : null,
    budget: budget as unknown as PlanningBudgetSummary,
    quality: raw.quality as PlanningQualityReport,
    stages: Array.isArray(raw.stages) ? (raw.stages as PlanningStage[]) : [],
  }
}

// ── 字段格式化 ──────────────────────────────────────────────────

/** 需求值 → 显示文本；没有值返回 null（不写占位）。待确认的值如实标注。 */
export function requirementText(snapshot: PlanningSnapshot, key: string): string | null {
  const field = snapshot.requirements[key]
  const spec = snapshot.fields[key]
  if (!field || field.value === null || field.value === undefined) return null
  const raw = field.value
  let text: string
  if (spec?.type === 'enum' && spec.options?.length) {
    text = spec.options.find((option) => option.value === String(raw))?.label ?? String(raw)
  } else if (spec?.type === 'money' && typeof raw === 'number') {
    // 字段名里已经带了「元」就不再重复写单位。
    text = spec.label.includes('元') ? yuan(raw) : `${yuan(raw)} 元`
  } else {
    text = String(raw)
  }
  return field.status === 'pending' ? `${text}（待确认）` : text
}

/** 需求原值（不加「待确认」），用于算日期这类不能带后缀的地方。 */
function requirementRaw(snapshot: PlanningSnapshot, key: string): string | null {
  const value = snapshot.requirements[key]?.value
  if (value === null || value === undefined) return null
  return String(value)
}

/** 起始日期 + 第几天 → 真实日期；起点缺失或格式不对就不加日期，只写「第 N 天」。 */
function dayLabel(startDate: string | null, day: number): string {
  const match = startDate ? /^(\d{4})-(\d{2})-(\d{2})$/.exec(startDate) : null
  if (!match) return `第 ${day} 天`
  const base = Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3]))
  const date = new Date(base + (day - 1) * 86_400_000).toISOString().slice(0, 10)
  return `第 ${day} 天（${date}）`
}

function categoryLabel(snapshot: PlanningSnapshot, category: string): string {
  return snapshot.budget.byCategory?.find((item) => item.category === category)?.label ?? CATEGORY_LABEL[category] ?? category
}

// ── 各章节 ──────────────────────────────────────────────────────

function buildOverview(snapshot: PlanningSnapshot): DeckSection | null {
  const buckets = new Map<string, string[]>()
  const missing: string[] = []
  const pending: string[] = []
  for (const [key, spec] of Object.entries(snapshot.fields)) {
    const label = spec?.label ?? key
    const text = requirementText(snapshot, key)
    if (text === null) {
      missing.push(label)
      continue
    }
    if (snapshot.requirements[key]?.status === 'pending') pending.push(label)
    const groupTitle = DEP_GROUP.find((group) => group.deps.includes(spec?.dep ?? ''))?.title ?? '其他信息'
    buckets.set(groupTitle, [...(buckets.get(groupTitle) ?? []), bullet(`${label}｜${text}`)])
  }
  const blocks: string[] = []
  for (const group of [...DEP_GROUP.map((item) => item.title), '其他信息']) {
    const items = buckets.get(group)
    if (items?.length) blocks.push(heading(group), ...items)
  }
  if (missing.length) blocks.push(heading('尚未填写'), bullet(missing.join('、')))
  if (pending.length) blocks.push(heading('还没有确认'), bullet(`${pending.join('、')}——这些值在工作台里核实之前，PPT 里都标着「待确认」。`))
  return section('项目概况', blocks)
}

function buildItineraryTable(snapshot: PlanningSnapshot): DeckSection | null {
  if (snapshot.itinerary.length === 0) return null
  const start = requirementRaw(snapshot, 'startDate')
  const sorted = [...snapshot.itinerary].sort((a, b) => a.day - b.day || String(a.startAt).localeCompare(String(b.startAt)))
  const rows = sorted.map((item) => [
    dayLabel(start, item.day),
    `${item.startAt}–${item.endAt}`,
    KIND_LABEL[item.kind ?? 'other'] ?? item.kind ?? '',
    item.title ?? '',
    item.location ?? '',
    item.objective ?? '',
  ])
  return section('课程行程', [table(['日期', '时间', '类型', '安排', '地点', '学习目标'], rows)])
}

/** 行程表放不下的执行细节（活动、考核、资源需求、风险）单独成一节要点，不塞进表格。 */
function buildItineraryNotes(snapshot: PlanningSnapshot): DeckSection | null {
  const start = requirementRaw(snapshot, 'startDate')
  const blocks: string[] = []
  const sorted = [...snapshot.itinerary].sort((a, b) => a.day - b.day || String(a.startAt).localeCompare(String(b.startAt)))
  for (const item of sorted) {
    const parts: string[] = []
    if (item.activity) parts.push(`活动：${item.activity}`)
    if (item.assessment) parts.push(`考核：${item.assessment}`)
    if (item.resourceNeeds) parts.push(`资源：${item.resourceNeeds}`)
    if (item.risk) parts.push(`风险：${item.risk}`)
    if (!parts.length) continue
    blocks.push(heading(`${dayLabel(start, item.day)} ${item.startAt} ${item.title}`))
    for (const part of parts) blocks.push(bullet(part))
  }
  return section('行程执行要点', blocks)
}

function buildResourcesTable(snapshot: PlanningSnapshot): DeckSection | null {
  if (snapshot.resources.length === 0) return null
  const rows = snapshot.resources.map((resource) => [
    categoryLabel(snapshot, resource.category),
    resource.name ?? '',
    resource.provider ?? '',
    resource.capacity ?? '',
    AVAILABILITY_LABEL[resource.availability ?? 'unknown'] ?? resource.availability ?? '',
    [resource.contact, resource.note].filter(Boolean).join('；'),
  ])
  return section('资源配置', [table(['类别', '资源', '供应商', '规格', '档期', '联络与备注'], rows)])
}

function buildCostTable(snapshot: PlanningSnapshot): DeckSection | null {
  if (snapshot.budgetItems.length === 0) return null
  const rows = snapshot.budgetItems.map((item) => {
    const subtotal = snapshot.budget.subtotals?.[item.itemId]
    const source = PRICE_SOURCE_LABEL[item.priceSource] ?? item.priceSource
    return [
      categoryLabel(snapshot, item.category),
      item.name ?? '',
      `${quantityText(item.quantityMilli)} ${item.unit ?? ''}`.trim(),
      item.unitPriceMinor === null || item.unitPriceMinor === undefined ? '未核算' : yuan(item.unitPriceMinor),
      subtotal === null || subtotal === undefined ? '未核算' : yuan(subtotal),
      item.validUntil ? `${source}（至 ${item.validUntil}）` : source,
    ]
  })
  return section('成本明细', [table(['类别', '成本项目', '数量', '单价（元）', '小计（元）', '价格来源'], rows)])
}

function buildCostNotes(snapshot: PlanningSnapshot): DeckSection | null {
  const blocks: string[] = []
  for (const item of snapshot.budgetItems) {
    if (!item.note) continue
    blocks.push(bullet(`${item.name}｜${item.note}`))
  }
  return section('成本备注', blocks)
}

function buildBudgetOverview(snapshot: PlanningSnapshot): DeckSection | null {
  const budget = snapshot.budget
  if (snapshot.budgetItems.length === 0) return null
  const blocks: string[] = []
  blocks.push(
    heading('成本与预算'),
    bullet(
      budget.complete
        ? `已核算成本合计：${yuan(budget.costMinor)} 元`
        : `已核算成本合计：${yuan(budget.costMinor)} 元（不含 ${budget.unpricedCount} 个未核算项）`
    )
  )
  if (!budget.complete) blocks.push(bullet(`未核算成本项：${budget.unpricedCount} 项（没有单价，不按 0 元计）`))
  blocks.push(
    bullet(
      budget.budgetMinor === null
        ? `项目预算：未能计算（缺：${budget.missing?.join('、') || '收费口径或人数'}）`
        : `项目预算：${yuan(budget.budgetMinor)} 元`
    )
  )
  if (budget.remainingMinor !== null) {
    if (budget.remainingMinor < 0) blocks.push(bullet(`已核算成本超出项目预算：${yuan(-budget.remainingMinor)} 元`))
    else blocks.push(bullet(`${budget.complete ? '剩余预算' : '暂时剩余（还有未核算项）'}：${yuan(budget.remainingMinor)} 元`))
  }
  if (budget.costPerStudentMinor !== null) blocks.push(bullet(`每名学生分摊成本：${yuan(budget.costPerStudentMinor)} 元`))
  if (budget.chargedHeadcount !== null) {
    const basis = snapshot.requirements.budgetBasis?.value
    const basisText = basis === 'students' ? '按学生人数收费' : basis === 'all' ? '按师生总人数收费' : ''
    blocks.push(bullet(`收费人数：${budget.chargedHeadcount} 人${basisText ? `（${basisText}）` : ''}`))
  }
  if (budget.unconfirmedCount > 0) blocks.push(bullet(`还没到确认价的成本项：${budget.unconfirmedCount} 项`))

  if (budget.byCategory?.length) {
    blocks.push(heading('分类小计'))
    for (const category of budget.byCategory) {
      blocks.push(
        bullet(
          `${category.label ?? CATEGORY_LABEL[category.category] ?? category.category}｜${yuan(category.costMinor)} 元（${category.items} 项${
            category.unpriced ? `，其中 ${category.unpriced} 项未核算` : ''
          }）`
        )
      )
    }
  }
  blocks.push(heading('说明'), bullet('本表是成本测算，不是对外报价；估算与参考价需要核实后才能用于签约。'))
  return section('预算概览', blocks)
}

/** 模块正文里的一级/二级标题会被排版引擎直接丢掉，这里统一降成小标题，正文意图才不丢。 */
function normalizeModuleMarkdown(content: string, moduleTitle: string): string {
  const bare = moduleTitle.replace(/^[一二三四五六七八九十]+、/, '').trim()
  const lines = content.replace(/\r\n/g, '\n').split('\n')
  const out: string[] = []
  for (const [index, line] of lines.entries()) {
    const headingMatch = /^(#{1,6})\s+(.*)$/.exec(line.trim())
    if (!headingMatch) {
      out.push(line)
      continue
    }
    const text = headingMatch[2].trim()
    // 正文开头重复了模块自己的大标题：不重复排一遍。
    if (index <= 1 && text.includes(bare)) continue
    out.push(`### ${text}`)
  }
  return out.join('\n')
}

/** 把模块正文拆成「要点」和「表格」两种节：引擎遇到表格会把其余要点压到页面底部的小框里。 */
function splitModuleContent(markdown: string): { prose: string; tables: string[] } {
  const lines = markdown.split('\n')
  const prose: string[] = []
  const tables: string[][] = []
  let current: string[] | null = null
  for (const line of lines) {
    if (line.trim().startsWith('|')) {
      if (!current) {
        current = []
        tables.push(current)
      }
      current.push(line)
      continue
    }
    current = null
    if (line.trim()) prose.push(line)
  }
  return { prose: prose.join('\n'), tables: tables.map((block) => block.join('\n')) }
}

function buildProposalModules(snapshot: PlanningSnapshot): DeckSection[] {
  const sections: DeckSection[] = []
  for (const entry of snapshot.proposal) {
    const module = entry.section
    if (!module?.content?.trim()) continue
    const markdown = normalizeModuleMarkdown(module.content, entry.title)
    const staleLine = module.stale
      ? bullet(`【已过期】${module.staleReason ?? '依据的数据已修改'}，本模块内容需要核对。`)
      : null
    const { prose, tables } = splitModuleContent(markdown)
    const proseBlocks = [staleLine, prose].filter((block): block is string => Boolean(block && block.trim()))
    const proseSection = section(entry.title, proseBlocks)
    if (proseSection) sections.push(proseSection)
    tables.forEach((tableMarkdown, index) => {
      const suffix = tables.length > 1 ? ` · 表格 ${index + 1}/${tables.length}` : ' · 表格'
      const tableSection = section(`${entry.title}${suffix}`, [tableMarkdown])
      if (tableSection) sections.push(tableSection)
    })
  }
  return sections
}

function buildQuality(snapshot: PlanningSnapshot, generatedAt: number): DeckSection | null {
  const quality = snapshot.quality
  const issues = Array.isArray(quality.issues) ? quality.issues : []
  const blockers = issues.filter((issue) => issue.severity === 'blocker')
  const warnings = issues.filter((issue) => issue.severity === 'warning')
  const blocks: string[] = []

  blocks.push(
    heading('系统检查'),
    bullet(
      quality.hardPass
        ? '确定性检查（结构、日期、金额、安全前提）没有发现阻断问题。'
        : `确定性检查还有 ${blockers.length} 个阻断问题，这份 PPT 是草案，不能当成定稿对外发。`
    )
  )
  for (const issue of blockers) blocks.push(bullet(`阻断｜${issue.message}`))
  const WARNING_LIMIT = 10
  for (const issue of warnings.slice(0, WARNING_LIMIT)) blocks.push(bullet(`提醒｜${issue.message}`))
  if (warnings.length > WARNING_LIMIT) blocks.push(bullet(`另有 ${warnings.length - WARNING_LIMIT} 条提醒没有列出来。`))

  const g2 = quality.gates?.G2
  blocks.push(heading('教学质量审查'))
  if (!g2 || g2.status === 'not_run') {
    blocks.push(bullet(g2?.note ?? '教学质量、适龄性和内容一致性需要专业审查，这里没有执行。'))
  } else {
    blocks.push(
      bullet(
        `${g2.status === 'stale' ? '已过期的审查意见' : '已审查'}：必须改 ${g2.errors ?? 0} 条，建议改 ${g2.warnings ?? 0} 条，可以更好 ${g2.suggestions ?? 0} 条。`
      )
    )
    if (g2.note) blocks.push(bullet(g2.note))
  }
  const review = snapshot.review
  if (review) {
    if (review.summary) blocks.push(bullet(`总体意见｜${review.summary}`))
    for (const issue of review.issues ?? []) {
      const where = issue.location ? `（${issue.location}）` : ''
      const fix = issue.fix ? ` → 建议：${issue.fix}` : ''
      blocks.push(bullet(`${REVIEW_LEVEL_LABEL[issue.level ?? ''] ?? '意见'}｜${issue.dimension ?? '其他'}${where}｜${issue.problem}${fix}`))
    }
  }

  if (snapshot.stages.length) {
    blocks.push(heading('阶段状态'))
    for (const stage of snapshot.stages) {
      blocks.push(bullet(`${stage.label}｜${STAGE_STATUS_LABEL[stage.status ?? ''] ?? stage.status ?? '未知'}${stage.note ? `（${stage.note}）` : ''}`))
    }
  }

  blocks.push(heading('已登记成果'))
  if (snapshot.artifacts.length === 0) {
    blocks.push(bullet('还没有登记任何成果。'))
  } else {
    for (const artifact of snapshot.artifacts) {
      const parts = [
        `${ARTIFACT_LABEL[artifact.type] ?? artifact.type}「${artifact.title}」`,
        `第 ${artifact.version ?? 1} 版`,
        artifact.reviewStatus === 'approved' ? '已审核' : '草稿',
      ]
      if (artifact.stale) parts.push(`已过期：${artifact.staleReason ?? '上游数据已修改'}`)
      if (artifact.url) parts.push(artifact.url)
      blocks.push(bullet(parts.join('｜')))
    }
  }

  blocks.push(
    heading('本文件'),
    bullet(`依据策划数据第 ${snapshot.revision} 版生成，生成日期 ${new Date(generatedAt + 8 * 3_600_000).toISOString().slice(0, 10)}。`),
    bullet('文字、表格和图形都是可编辑的原生元素；改一处不需要重做整份文件。')
  )
  return section('质检与交付', blocks)
}

// ── 入口 ────────────────────────────────────────────────────────

export interface ProposalDeckSource extends DeckSource {
  /** 这份 PPT 依据的策划版本，登记成果时要用同一个版本号。 */
  inputRevision: number
  /** 草案：方案缺模块或有过期模块。 */
  draft: boolean
  writtenModules: number
  totalModules: number
}

export function proposalToDeckSource(snapshot: PlanningSnapshot, generatedAt: number): ProposalDeckSource {
  const warnings: string[] = []

  const written = snapshot.proposal.filter((entry) => entry.section?.content?.trim())
  const missingModules = snapshot.proposal.filter((entry) => !entry.section?.content?.trim()).map((entry) => entry.title)
  const staleModules = written.filter((entry) => entry.section?.stale).map((entry) => entry.title)
  const draft = missingModules.length > 0 || staleModules.length > 0

  const pendingFields = Object.entries(snapshot.requirements)
    .filter(([key, field]) => field && field.value !== null && field.value !== undefined && field.status === 'pending' && snapshot.fields[key])
    .map(([key]) => snapshot.fields[key]!.label)
  const blockers = (snapshot.quality.issues ?? []).filter((issue) => issue.severity === 'blocker')

  if (missingModules.length) warnings.push(`方案还缺 ${missingModules.length} 个模块（${missingModules.join('、')}），PPT 里没有这些章节。`)
  if (staleModules.length) warnings.push(`有 ${staleModules.length} 个模块已过期（${staleModules.join('、')}），已在对应章节开头标出，需要核对。`)
  if (pendingFields.length) warnings.push(`有 ${pendingFields.length} 项需求还没有确认（${pendingFields.join('、')}），PPT 里已标「待确认」。`)
  if (!snapshot.budget.complete) warnings.push(`有 ${snapshot.budget.unpricedCount} 个成本项没有单价，PPT 里写的是「未核算」，合计不是完整成本。`)
  if (blockers.length) warnings.push(`系统检查还有 ${blockers.length} 个阻断问题，这份 PPT 是草案。`)
  if (snapshot.revision < 1) warnings.push('这份策划数据还没有保存过（版本 0），生成的是草稿，不能登记为正式成果。')

  const startDate = requirementText(snapshot, 'startDate')
  const endDate = requirementText(snapshot, 'endDate')
  const dates =
    startDate && endDate && startDate !== endDate ? `${startDate} 至 ${endDate}` : startDate ?? endDate ?? null

  const stage = requirementText(snapshot, 'schoolStage')
  const grade = requirementText(snapshot, 'grade')
  const students = requirementText(snapshot, 'students')
  const teachers = requirementText(snapshot, 'teachers')
  const headcount = students ? `学生 ${students} 人${teachers ? `，带队教师 ${teachers} 人` : ''}` : teachers ? `带队教师 ${teachers} 人` : null
  const destination = requirementText(snapshot, 'destination')
  const theme = requirementText(snapshot, 'theme')

  const coverFacts: Array<[string, string]> = []
  const school = requirementText(snapshot, 'school')
  if (school) coverFacts.push(['学校', school])
  if (stage || grade) coverFacts.push(['年级', [stage, grade].filter(Boolean).join(' · ')])
  if (headcount) coverFacts.push(['参加人数', headcount])
  if (dates) coverFacts.push(['活动日期', dates])
  coverFacts.push([
    '方案状态',
    `已写 ${written.length}/${snapshot.proposal.length} 个模块${draft ? ' · 草案' : ''}`,
  ])

  const taglineParts = [destination, theme, snapshot.tripDays ? `${snapshot.tripDays} 日研学实践` : ''].filter(Boolean)

  const sections = [
    buildOverview(snapshot),
    buildItineraryTable(snapshot),
    buildItineraryNotes(snapshot),
    buildResourcesTable(snapshot),
    buildCostTable(snapshot),
    buildCostNotes(snapshot),
    buildBudgetOverview(snapshot),
    ...buildProposalModules(snapshot),
    buildQuality(snapshot, generatedAt),
  ].filter((item): item is DeckSection => Boolean(item))

  return {
    title: snapshot.projectName,
    name: snapshot.projectName,
    // 主题词决定配色与矢量场景；需求里没写主题时用中性词，不影响封面文案。
    theme: theme ?? '研学实践',
    destination: destination ?? undefined,
    coverTagline: taglineParts.length ? taglineParts.join(' · ') : undefined,
    coverFacts,
    // 策划数据里没有「编制单位」和应急电话这两个字段：不传，尾页就不显示，不编造。
    sections,
    warnings,
    inputRevision: snapshot.revision,
    draft,
    writtenModules: written.length,
    totalModules: snapshot.proposal.length,
  }
}
