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
function protectText(values: unknown[]) {
  const compact = (s: string) => s.normalize('NFKC').replace(/[\s\u200b-\u200f\ufeff]/g, '')
  const known = values.filter((v): v is string => typeof v === 'string').map(compact).filter(v => v.length >= 2)
  const sensitive = /1[3-9]\d{9}|0\d{9,11}|[\w.+-]+@[\w.-]+\.[a-z]+|[¥￥$]\d|\d(?:万|千)?元(?!素)|毛利|采购价|底价|单价|成本[:：]?\d/i
  return (row: Record<string, any>, keys: string[]) => {
    for (const key of keys) {
      if (typeof row[key] !== 'string') continue
      row[key] = row[key].split('\n').map((line: string) => {
        const text = compact(line)
        return sensitive.test(text.replace(/(\d)-(?=\d)/g, '$1')) || known.some(v => text.includes(v)) ? '（此行含敏感信息，已隐藏）' : line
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

export function expertPlan(snap: any, role: string, includeProposal: boolean) {
  const receipt = fields(snap, receiptFields)
  const plan = ['handbook-designer', 'course-designer', 'safety-reviewer', 'planning-designer'].includes(role)
  const cost = role === 'cost-estimator'
  const logistics = role === 'resource-coordinator'
  if (!plan && !cost && !logistics) return expertResult(receipt)

  const protect = protectText([snap.requirements?.contact?.value, snap.requirements?.specialCare?.value,
    ...snap.resources.map((item: any) => item.contact)])
  const keys = ['students', 'teachers', 'startDate', 'endDate', 'departure', 'destination']
  if (plan) keys.push('schoolStage', 'grade', 'theme')
  if (cost || role === 'planning-designer') keys.push('budgetPerHead', 'budgetBasis')
  if (role === 'handbook-designer' || role === 'planning-designer' || logistics) keys.push('school')
  const requirements = Object.fromEntries(keys.filter(key => snap.requirements?.[key])
    .map(key => [key, protect(fields(snap.requirements[key], ['value', 'status', 'source']), ['value'])]))
  const schedule = ['itemId', 'day', 'startAt', 'endAt', 'kind', 'title', 'location', 'source']
  if (plan) schedule.push('objective', 'activity', 'assessment', 'resourceNeeds', 'risk')
  const safety = role === 'safety-reviewer'
  const data = {
    ...receipt,
    ...protect(fields(snap, ['projectName', 'persisted', 'tripDays', 'ahead']), ['projectName']),
    requirements,
    itinerary: snap.itinerary.map((item: any) => protect(fields(item, schedule), ['title', 'location', 'objective', 'activity', 'assessment', 'resourceNeeds', 'risk'])),
    stages: snap.stages.map((stage: any) => fields(stage, ['key', 'label', 'status', 'confirmedRevision', 'draftOnly'])),
    quality: {
      ...fields(snap.quality, ['hardPass', 'checkedRevision']),
      issues: snap.quality.issues.map((issue: any) => fields(issue, ['gate', 'stage', 'severity', 'deliveryOnly'])),
    },
    ...(plan ? { proposal: snap.proposal.map((module: any) => proposalModule(module, includeProposal, protect)) } : {}),
    ...(logistics || safety || role === 'planning-designer' ? {
      resources: snap.resources.map((item: any) => protect(fields(item, ['resourceId', 'name', 'category', 'capacity', 'availability']), ['name', 'capacity'])),
    } : {}),
    ...(safety ? { emergency: {
      contactRegistered: Boolean(snap.requirements.contact?.value),
      insuranceListed: [...snap.resources, ...snap.budgetItems].some(item => item.category === 'insurance'),
    } } : {}),
    ...(cost ? costs(snap) : {}),
  }
  const money = cost || role === 'planning-designer' ? '金额单位为分，quantityMilli 为数量的千倍。缺价不能按零计算。' : ''
  return expertResult(data, '仅列岗位所需字段。缺省内容不代表原文为空。修改时请用 revision 作为 expectedRevision，用户手改内容须保留。' + money)
}

export function expertReceipt(snap: any, role: string) {
  const receipt = fields(snap, receiptFields)
  if (role === 'handbook-designer' && snap.artifact) {
    receipt.artifact = fields(snap.artifact, ['artifactId', 'type', 'version', 'inputRevision', 'handbookVersion', 'stale', 'reviewStatus'])
  }
  if (role === 'safety-reviewer' && snap.review) {
    receipt.review = fields(snap.review, ['inputRevision', 'stale'])
  }
  const route = snap.transportRoute
  if (role === 'resource-coordinator' && route) {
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
export function expertError(code: unknown, status: number) {
  switch (code) {
    case 'confirmed_field': return '已确认的需求只能由用户本人修改。'
    case 'user_only': return '此操作需要用户本人在策划工作台完成。'
    case 'user_edited_section': return '此处已有用户手改内容，不能覆盖。'
    case 'stage_not_confirmed': return '前一阶段还没有经用户确认，请先在策划工作台核对授权。'
    case 'revision_conflict': return '策划版本已变更，请重新读取后核对。'
    case 'handbook_version': return '手册正文已变更，请按当前版本重新出件。'
    case 'handbook_file': return '请选择本项目对应版本和受众的手册文件。'
    case 'handbook_private': return '学生手册含不适合公开的信息，请先修改。'
    default: return `研学数据后端拒绝了本次操作（${status}），请在策划工作台核对。`
  }
}
