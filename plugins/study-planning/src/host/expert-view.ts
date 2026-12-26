import { courseFeedback } from './course-feedback.ts'
/** 只在已通过工具准入和业务权限检查后，按岗位缩减给模型的返回值。 */
function fields(row: any, keys: string[]) {
  return Object.fromEntries(keys.filter(key => row?.[key] === null || ['number', 'boolean', 'string'].includes(typeof row?.[key]))
    .map(key => [key, row[key]]))
}

const receiptFields = ['projectId', 'revision', 'changed', 'replayed']
const sectionFields = ['source', 'revision', 'inputRevision', 'stale', 'programFacts']

export function expertResult(data: object, lead = '') {
  return { ...data, text: [lead, JSON.stringify(data)].filter(Boolean).join('\n') }
}

// 额外遮盖被抄入叙述的已知私人资料和常见联系方式、金额。字段白名单仍是主要边界。
function protectText(values: unknown[], budgetItems: {name: string; itemId: string; unitPriceMinor: number | null}[] = [], subtotals: Record<string, number> = {}) {
  const compact = (s: string) => s.normalize('NFKC').replace(/[\s\u200b-\u200f\ufeff]/g, '')
  const known = values.filter((v): v is string => typeof v === 'string').map(compact).filter(v => v.length >= 2)
  const prices = budgetItems.map(item => ({
    name: compact(item.name), amounts: [item.unitPriceMinor, subtotals[item.itemId]],
  }))
  function containsPrice(text: string) {
    for (const match of text.matchAll(/\d+(?:,\d{3})*(?:\.\d+)?/g)) {
      if (/^(?:张|份|次|米|公里|分钟|小时|人(?!民币)|名|位|页|年|月|日)/.test(text.slice(match.index + match[0].length))) continue
      const before = text.slice(0, match.index).replace(/(?:合计|总计|预计|共计|为|约|共|每人|人民币|[:=()元,]){1,6}$/, '')
      if (/(?:报价|预算|成本|费用|总价|金额|收费|票价|团费|餐费|车费|服务费|人均|分摊)$/.test(before)) return true
      const minor = Math.round(Number(match[0].replaceAll(',', '')) * 100)
      if (prices.some(item => item.name && before.endsWith(item.name) && item.amounts.includes(minor))) return true
    }
    return false
  }
  const sensitive = /1[3-9]\d{9}|0\d{9,11}|[\w.+-]+@[\w.-]+\.[a-z]+|[¥￥$]\d|\d(?:万|千)?元(?!素)|毛利|采购价|底价|单价|成本[:：]?\d/i
  return (row: Record<string, any>, keys: string[]) => {
    for (const key of keys) {
      if (typeof row[key] !== 'string') continue
      row[key] = row[key].split('\n').map((line: string) => {
        const text = compact(line)
        return sensitive.test(text.replace(/(\d)-(?=\d)/g, '$1')) || containsPrice(text) || known.some(v => text.includes(v)) ? '（此行含敏感信息，已隐藏）' : line
      }).join('\n')
    }
    return row
  }
}

function proposalModule(module: any, includeProposal: boolean, protect: ReturnType<typeof protectText>) {
  const { key, section } = module
  // m09 自带成本表，m10 自带应急联系人和特殊照护。旧版还可能把表格写进正文。
  const includeContent = includeProposal && (!['m09', 'm10'].includes(key) || section?.programFacts === true)
  return protect({
    ...fields(module, ['key', 'title']),
    ...(includeProposal && ['m02', 'm03', 'm04', 'm06'].includes(key) ? fields(module, ['facts']) : {}),
    section: section ? protect(fields(section, includeContent ? [...sectionFields, 'content'] : sectionFields), ['content']) : null,
  }, ['facts'])
}

function costs(snap: any) {
  const budgetItems = snap.budgetItems.map((item: any) => ({
    ...fields(item, ['itemId', 'category', 'name', 'resourceId', 'quantityMilli', 'unit', 'unitPriceMinor', 'priceSource', 'validUntil']),
    ...(item.hubRef ? { hubRef: fields(item.hubRef, ['supplierId', 'serviceId', 'quoteId', 'quoteRevision']) } : {}),
  }))
  const budget = {
    ...fields(snap.budget, ['currency', 'costMinor', 'unpricedCount', 'unconfirmedCount', 'complete', 'chargedHeadcount',
      'budgetMinor', 'remainingMinor', 'costPerStudentMinor']),
    subtotals: fields(snap.budget.subtotals, snap.budgetItems.map((item: any) => item.itemId)),
  }
  return { budgetItems, budget }
}

export interface PlanningAccess {
  action?: 'suggest' | 'course' | 'handbook' | 'route' | 'review'
  plan?: boolean
  school?: boolean
  resources?: boolean
  budget?: boolean
  cost?: boolean
}

const roles = new Map<string, PlanningAccess>([
  ['planning-designer', { action: 'suggest', plan: true, school: true, resources: true, budget: true }],
  ['course-designer', { action: 'course', plan: true }],
  ['handbook-designer', { action: 'handbook', plan: true, school: true }],
  ['resource-coordinator', { action: 'route', school: true, resources: true }],
  ['cost-estimator', { budget: true, cost: true }],
  ['safety-reviewer', { action: 'review', plan: true, resources: true }],
])

export function planningAccess(role: string): PlanningAccess {
  return roles.get(role) ?? {}
}

export function expertPlan(snap: any, access: PlanningAccess, includeProposal: boolean) {
  const receipt = fields(snap, receiptFields)
  const { plan, cost, resources, budget, school } = access
  if (!plan && !cost && !resources) return expertResult(receipt)

  const protect = protectText([snap.requirements?.contact?.value, snap.requirements?.specialCare?.value,
    ...snap.resources.map((item: any) => item.contact)], snap.budgetItems, snap.budget?.subtotals)
  const keys = ['students', 'teachers', 'startDate', 'endDate', 'departure', 'destination']
  if (plan) keys.push('schoolStage', 'grade', 'theme')
  if (budget) keys.push('budgetPerHead', 'budgetBasis')
  if (school) keys.push('school')
  const requirements = Object.fromEntries(keys.filter(key => snap.requirements?.[key])
    .map(key => [key, protect(fields(snap.requirements[key], ['value', 'status', 'source']), ['value'])]))
  const schedule = ['itemId', 'day', 'startAt', 'endAt', 'kind', 'title', 'location', 'source']
  if (plan) schedule.push('objective', 'activity', 'assessment', 'resourceNeeds', 'risk')
  const data = {
    ...receipt,
    ...protect(fields(snap, ['projectName', 'persisted', 'tripDays', 'ahead']), ['projectName']),
    requirements,
    itinerary: snap.itinerary.map((item: any) => protect({
      ...fields(item, schedule),
      ...(access.action === 'course' && item.fieldSources && typeof item.fieldSources === 'object' ? {
        fieldSources: Object.fromEntries(Object.entries(item.fieldSources).filter(([key, value]) =>
          schedule.includes(key) && ['user', 'agent', 'empty'].includes(value as string))),
      } : {}),
      ...(access.action === 'course' && snap.courseLocks?.[item.itemId] ? { lockStatus: snap.courseLocks[item.itemId].status } : {}),
    }, ['title', 'location', 'objective', 'activity', 'assessment', 'resourceNeeds', 'risk'])),
    ...(access.action === 'course' ? {
      courseEditRule: '已有课程仅 fieldSources 为 agent 的 activity/assessment/objective，或来源为 empty 且当前值为 null 的这三项，可直接经版本校验写入草稿；其余字段受保护。每批最多处理 6 节课程，只处理教学环节。',
    } : {}),
    stages: snap.stages.map((stage: any) => fields(stage, ['key', 'label', 'status', 'confirmedRevision', 'draftOnly'])),
    quality: {
      ...fields(snap.quality, ['hardPass', 'checkedRevision']),
      issues: snap.quality.issues.map((issue: any) => fields(issue, ['gate', 'stage', 'severity', 'deliveryOnly'])),
    },
    ...(plan ? { proposal: snap.proposal.map((module: any) => proposalModule(module, includeProposal, protect)) } : {}),
    ...((resources || cost) && Array.isArray(snap.transport) ? {
      transport: snap.transport.map((r: any) => {
        const base = fields(r, ['routeId','mode','outdated','queriedBy','queriedAt'])
        if (r.unverified || r.outdated) return { ...base, usable: false,
          warning: r.unverified ? '输入与地图地点不符，禁止计量，请重新核对' : '路线已过期，请重新查询' }
        return { ...base, ...fields(r, ['totalBusMinutes','totalDurationSeconds','totalDistanceMeters']) }
      }),
    } : {}),
    ...(resources ? {
      resources: snap.resources.map((item: any) => protect(fields(item, ['resourceId', 'name', 'category', 'capacity', 'availability']), ['name', 'capacity'])),
    } : {}),
    ...(access.action === 'review' ? { emergency: {
      ...(snap.safetyHold?.blocked === true && { safetyHold: {
        blocked: true,
        insuranceVerified: snap.safetyHold.insuranceVerified === true,
        venueReplyVerified: snap.safetyHold.venueReplyVerified === true,
        ...(snap.safetyHold.releaseRole === 'safety_supervisor' && { releaseRole: 'safety_supervisor' }),
      } }),
      contactRegistered: Boolean(snap.requirements.contact?.value),
      insuranceListed: [...snap.resources, ...snap.budgetItems].some(item => item.category === 'insurance'),
    } } : {}),
    ...(cost ? costs(snap) : {}),
  }
  const money = budget ? '金额单位为分，quantityMilli 为数量的千倍。缺价不能按零计算。' : ''
  return expertResult(data, '仅列岗位所需字段。缺省内容不代表原文为空。修改时请用 revision 作为 expectedRevision，用户手改内容须保留。' + money)
}

export function expertReceipt(snap: any, { action }: PlanningAccess) {
  const receipt = fields(snap, receiptFields)
  if (action === 'course') {
    const notes = courseFeedback(snap.courseChecks)
    if (notes.length) receipt.courseChecks = notes
  }
  if (action === 'course' && Number.isSafeInteger(snap.savedRevision) && snap.savedRevision > 0 &&
    snap.savedRevision <= snap.revision) receipt.savedRevision = snap.savedRevision
  if (action === 'handbook' && snap.artifact) {
    receipt.artifact = fields(snap.artifact, ['artifactId', 'type', 'version', 'inputRevision', 'handbookVersion', 'stale', 'reviewStatus'])
  }
  if (action === 'review' && snap.review) {
    receipt.review = fields(snap.review, ['inputRevision', 'stale'])
  }
  const route = snap.transportRoute
  if (action === 'route' && route) {
    receipt.transportRoute = {
      ...fields(route, ['routeId', 'mode', 'label', 'totalDistanceMeters', 'totalDurationSeconds', 'totalBusMinutes', 'tollsYuan', 'outdated']),
      stops: route.stops.map((stop: any) => fields(stop, ['name'])),
      legs: route.legs.map((leg: any) => fields(leg, ['from', 'to', 'distanceMeters', 'durationSeconds', 'tollsYuan'])),
    }
  }
  return receipt
}

export function expertBook(book: any) {
  const protect = protectText([book.facts?.contact])
  const teacher = book.audience === 'teacher'
  const chapters = Object.fromEntries(book.keys.filter((key: string) => book.chapters[key]).map((key: string) => {
    const chapter = book.chapters[key]
    const mixed = teacher && ['staffing', 'emergency'].includes(key) && !chapter.programFacts
    return [key, protect(fields(chapter, mixed ? sectionFields : [...sectionFields, 'content']), ['content'])]
  }))
  // 教师版的人员安排和应急预案含个人资料，提示已有事实块即可，出文件仍由后端填入。
  const chapterFacts = fields(book.chapterFacts, teacher ? ['schedule'] : ['intro', 'schedule'])
  protect(chapterFacts, ['intro', 'schedule'])
  if (teacher) for (const key of ['staffing', 'emergency']) {
    if (book.chapterFacts?.[key]) chapterFacts[key] = '本章事实由程序填入，涉及个人资料，正文无需重复。'
  }
  return {
    ...fields(book, [...receiptFields, 'audience', 'version', 'ready']),
    facts: protect(fields(book.facts, ['school', 'grade', 'startDate', 'endDate', 'destination', 'theme', 'students', 'teachers']), ['school', 'grade', 'destination', 'theme']),
    chapters, chapterFacts, keys: book.keys, studentA5Summary: book.studentA5Summary,
  }
}

// 后端拒绝修改已确认项时可能回显原值。只按错误码说明下一步。
function courseConfirmation(restricted: unknown, locked = false) {
  const fields = new Map(Object.entries({
    day: '活动日', startAt: '开始时间', endAt: '结束时间', location: '地点', resourceNeeds: '所需资源',
    title: '课程名称', risk: '风险提示', activity: '教学活动', objective: '学习目标', assessment: '学习评价',
  }))
  const reasons = new Map(Object.entries({
    manual: '用户已修改', unknown: '原字段来源不明', schedule: '影响行程或时长', confirm: '需核对',
  }))
  const details: string[] = []
  for (const row of Array.isArray(restricted) ? restricted : []) {
    if (typeof row?.itemId !== 'string' || !/^[A-Za-z0-9_-]{1,40}$/.test(row.itemId)) continue
    if (row.reason === 'locked') {
      details.push(`${row.itemId}（整课已锁定）`)
      continue
    }
    const field = fields.get(row.field), reason = reasons.get(row.reason)
    if (field && reason) details.push(`${row.itemId} 的${field}（${reason}）`)
  }
  return '整批课程未保存。' + (details.length ? details.join('、') + '。' : '') + (locked
    ? '锁定课程只能单独通过 requestUnlock 申请解锁。混合批次请用户在工作台改选，不要自行拆批或重试。'
    : '正式策划未写入。待用户确认的课程建议可能已保存，请用户到工作台的课程规划中核对，未见回执前不判断建议是否保存，不要自行拆批或重试。')
}

export function expertError(code: unknown, status: number, restricted?: unknown, checks?: unknown, candidate?: unknown) {
  switch (code) {
    case 'invalid_suggestion': return 'invalid_suggestion 建议未保存。正文用 proposal、key 和 content，核对来源、原文及是否重复，勿改填主题或费用。'
    case 'route_unverified': {
      const { position, name, city } = (candidate ?? {}) as Record<string, unknown>
      const place = (s: unknown) => typeof s === 'string' && /^[\p{L}0-9· （）()-]{1,60}$/u.test(s) && !/\d{6}/.test(s) ? s : ''
      const detail = typeof position === 'number' && Number.isInteger(position) && position >= 1 && position <= 10
        ? '第 ' + position + ' 站候选「' + (place(city) + place(name) || '名称待核对') + '」。' : ''
      return 'route_unverified 地图候选与输入地点不符，未保存。' + detail + '请用户核实完整地点和城市后再查询，不能用于计量。'
    }
    case 'course_infeasible': return '整批课程未保存。' + courseFeedback(checks).join('') + '请在工作台核对后调整，不要自动拆批。'
    case 'invalid_course_draft': return '课程研发师只能新增课程、修改已有课程和教学内容。'
    case 'course_batch_closed': return '本批课程建议已处理或已到期，请勿重新提交。'
    case 'course_batch_conflict': return '课程修改批次不匹配，请核对原修改内容与版本。'
    case 'course_locked': return courseConfirmation(restricted, true)
    case 'course_lock_state': return '锁定状态已变化，请重新核对课程。'
    case 'course_review_conflict': return '同一字段或课程状态已变化，请用户在工作台核对当前值后重新勾选可用建议。'
    case 'course_review_updated': return '项目其他内容已变化，请用户在工作台按最新版本核对后采纳。'
    case 'course_confirmation_required': return courseConfirmation(restricted)
    case 'confirmed_field': return '已确认的需求只能由用户本人修改。'
    case 'user_only': return '此操作需要用户本人在策划工作台完成。'
    case 'user_edited_section': return '此处已有用户手改内容，不能覆盖。'
    case 'stage_not_confirmed': return '前一阶段还没有经用户确认，本次未写入。请核对阶段状态并告知用户在工作台确认，勿重试、拆章节或绕过。写教学章节前须先确认课程规划。'
    case 'revision_conflict': return '策划版本已变更，请重新读取后核对。'
    case 'handbook_version': return '手册正文已变更，请按当前版本重新出件。'
    case 'handbook_file': return '请选择本项目对应版本和受众的手册文件。'
    case 'handbook_private': return '学生手册含不适合公开的信息，请先修改。'
    default: return `研学数据后端拒绝了本次操作（${status}），请在策划工作台核对。`
  }
}
