/**
 * 策划数据 ↔ 给模型看的文字。纯函数，不依赖宿主，方便单测。
 * 金额在后端是整数「分」，这里和「元」互转时只做字符串/整数运算，不经过浮点。
 */

export function yuanToMinor(input: unknown, what: string): number {
  const text = typeof input === 'number' ? (Number.isFinite(input) ? String(input) : '') : typeof input === 'string' ? input.trim().replace(/[,，¥￥元\s]/g, '') : ''
  const match = /^(\d{1,10})(?:\.(\d{1,2}))?$/.exec(text)
  if (!match) throw new Error(`${what}需要是金额（元），例如 1500 或 4500.50，最多两位小数`)
  return Number(match[1]) * 100 + Number(((match[2] ?? '') + '00').slice(0, 2))
}

export function yuan(minor: number | null | undefined): string {
  if (minor === null || minor === undefined) return '未核算'
  const abs = Math.abs(minor)
  const whole = String(Math.trunc(abs / 100)).replace(/\B(?=(\d{3})+(?!\d))/g, ',')
  const cents = abs % 100
  return `${minor < 0 ? '-' : ''}${whole}${cents ? `.${String(cents).padStart(2, '0')}` : ''} 元`
}

export function quantityText(quantityMilli: number): string {
  const fraction = String(quantityMilli % 1000).padStart(3, '0').replace(/0+$/, '')
  return fraction ? `${Math.trunc(quantityMilli / 1000)}.${fraction}` : String(Math.trunc(quantityMilli / 1000))
}

const STAGE_STATUS: Record<string, string> = { not_started: '未开始', in_progress: '进行中', awaiting_confirm: '待用户确认', done: '已确认', stale: '待重新确认' }
const SOURCE: Record<string, string> = { project: '项目资料', user: '用户填写', agent: 'Agent 填写', document: '文件提取' }
const PRICE_SOURCE: Record<string, string> = { reference: '参考价', estimate: '估算', quote: '供应商报价', confirmed: '确认价', contract: '合同价', actual: '实际成本' }
const AVAILABILITY: Record<string, string> = { unknown: '档期未知', pending: '档期待确认', confirmed: '档期已确认', unavailable: '档期不可用' }
const KIND: Record<string, string> = { course: '课程', transfer: '交通', meal: '用餐', rest: '休息', other: '其他' }
const ARTIFACT: Record<string, string> = { proposal: '研学方案', student_handbook: '学生手册', teacher_handbook: '教师带队手册', budget_sheet: '预算表', other: '其他成果' }

/** Agent gets progress only. Rebuild the allowlist even if a future backend
 * adds fields; an A5 content check does not prove that a file was exported. */
export function a5Progress(input: any) {
  if (!input || !Number.isSafeInteger(input.draftRevision) || input.draftRevision < 1 ||
      !Number.isInteger(input.stationCount) || input.stationCount < 0 || input.stationCount > 5 ||
      typeof input.stale !== 'boolean' || typeof input.contentReady !== 'boolean') return
  const { draftRevision, stationCount, stale } = input
  const contentReady = !stale && input.contentReady === true
  const status = stale ? '旧稿，需按当前方案核对' : contentReady ? '正文核对通过' : '正文待核对'
  return { draftRevision, stationCount, stale, contentReady,
    note: 'A5 学生手册草稿第 ' + draftRevision + ' 版，' + stationCount + ' 站，' + status +
      '。不代表已出件。与分章版独立，助手只能查看进度，需本人在策划工作台核对、配图和导出。' }
}

const km = (meters: number): string => `${(meters / 1000).toFixed(meters < 10_000 ? 1 : 0)} 公里`
const clockText = (mins: number): string => (mins < 60 ? `${mins} 分钟` : `${Math.floor(mins / 60)} 小时${mins % 60 ? ` ${mins % 60} 分钟` : ''}`)

/** 一条路线查询结果的文字口径：大巴时间始终是估算，以车队和踩点为准。 */
export function transportRouteText(route: any): string {
  const chain = route.stops.map((s: any) => s.name).join(' → ')
  const minutes = Math.ceil(route.totalDurationSeconds / 60)
  const head = `${route.label ? `「${route.label}」` : ''}${chain}：全程 ${km(route.totalDistanceMeters)}，${route.mode === 'driving' ? `小客车约 ${clockText(minutes)}，大巴按 ${clockText(route.totalBusMinutes ?? minutes)} 安排` : `步行约 ${clockText(minutes)}`}${route.tollsYuan !== null && route.tollsYuan !== undefined ? `，过路费约 ${route.tollsYuan} 元` : ''}`
  const legs = route.legs.map((leg: any, n: number) => `  ${n + 1}. ${leg.from} → ${leg.to}：${km(leg.distanceMeters)}${route.mode === 'driving' ? `，小客车约 ${clockText(Math.ceil(leg.durationSeconds / 60))}` : `，步行约 ${clockText(Math.ceil(leg.durationSeconds / 60))}`}`).join('\n')
  return `${head}\n${legs}`
}

/** 把快照写成模型能直接用的文字：带上每条数据的编号，修改和删除时要用。 */
export function snapshotText(snap: any, lead = '', options: { includeProposal?: boolean } = {}): string {
  const lines: string[] = []
  if (lead) lines.push(lead)
  lines.push(`项目「${snap.projectName}」（${snap.projectId}）策划数据：第 ${snap.revision} 版${snap.persisted ? '' : '（还没保存过，以下只是项目资料里已有的信息）'}。下次修改时 expectedRevision 填 ${snap.revision}。`)

  // 助手能做到哪一步：让模型不用试错就知道该在哪停下。
  const AHEAD: Record<string, string> = { curriculum: '课程规划', resources: '资源计调', proposal: '研学方案', handbook: '研学手册' }
  lines.push(snap.ahead && AHEAD[snap.ahead]
    ? `【工作节奏】用户允许你不等逐步确认，连续做到「${AHEAD[snap.ahead]}」为止。做到这里就停下汇报，不要做更后面的阶段，也不要去做用户没提的物料。每个阶段仍然要用户自己确认。`
    : '【工作节奏】一次只做一个阶段：前一个阶段用户确认了，才能写下一个阶段的内容。用户说「确认」「下一步」时，提醒用户在工作台里点确认，然后停下来等。')

  const locked = Object.entries(snap.fields as Record<string, any>).filter(([key]) => snap.requirements[key]?.status === 'confirmed').map(([, spec]) => spec.label)
  if (locked.length) lines.push(`【用户已确认，只有用户能改】${locked.join('、')}。用户明确要求改其中某项时，用 study_planning_suggest 提交建议，由用户在工作台里采纳；用户只是在问，就只回答，不提交修改。`)

  if (snap.suggestions?.length) {
    lines.push('【待核对建议，不是已采纳事实，不能用于计算或交付】')
    for (const row of snap.suggestions) lines.push(`- ${row.label}（${row.field ?? row.itemId}）${row.stale ? '原资料已变' : '待用户处理，请勿重复提交'}`)
  }
  lines.push('【需求】')
  const missing: string[] = []
  for (const [key, spec] of Object.entries(snap.fields as Record<string, any>)) {
    const field = snap.requirements[key]
    if (!field || field.value === null) { if (spec.core) missing.push(spec.label); continue }
    const value = spec.type === 'money' ? yuan(field.value) : spec.type === 'enum' ? (spec.options.find((o: any) => o.value === field.value)?.label ?? field.value) : field.value
    lines.push(`- ${spec.label}（${key}）：${value}［${field.status === 'confirmed' ? '用户已确认' : '待确认'}·${SOURCE[field.source] ?? field.source}］`)
  }
  if (missing.length) lines.push(`- 还缺核心信息：${missing.join('、')}`)

  lines.push(`【课程行程】${snap.itinerary.length} 条${snap.tripDays ? `，活动共 ${snap.tripDays} 天` : ''}`)
  for (const item of snap.itinerary) lines.push(`- 第 ${item.day} 天 ${item.startAt}–${item.endAt} ${KIND[item.kind] ?? item.kind}「${item.title}」${item.location ? ` @${item.location}` : ''}${item.objective ? ` 目标：${item.objective}` : ''}［${item.itemId}］`)

  const routes = Array.isArray(snap.transport) ? snap.transport : null
  if (routes !== null) lines.push(`【路线车程】${routes.length} 条${routes.length ? '（真实地图查询结果，不是估算；大巴时间按小客车 ×1.2 估，不含上下车集合和大巴限行，最终以车队和踩点为准）' : snap.mapConfigured ? '（还没有查过。排行程、核交通成本前用 study_planning_query_route 查真实车程，不要凭印象估）' : '（地图服务未配置，查不了；车程写「待核实」并如实告诉用户）'}`)
  for (const r of routes ?? []) lines.push(r.unverified ? '地点不符，原路线不可用于核价和排期，请核实后重新查询。' : `- ${r.label ? `「${r.label}」` : ''}${r.stops.map((s: any) => s.name).join(' → ')}：${km(r.totalDistanceMeters)}${r.mode === 'driving' ? `，大巴约 ${clockText(r.totalBusMinutes ?? 0)}` : `，步行约 ${clockText(Math.ceil(r.totalDurationSeconds / 60))}`}${r.tollsYuan != null ? `，过路费约 ${r.tollsYuan} 元` : ''}${r.outdated ? '，⚠️ 查询后出发地/目的地已变更，可能不再是这趟行程' : ''}［${r.routeId}］`)

  lines.push(`【资源】${snap.resources.length} 个`)
  for (const r of snap.resources) lines.push(`- ${r.name}（${r.category}，${AVAILABILITY[r.availability] ?? r.availability}）${r.provider ? ` 供应方：${r.provider}` : ''}［${r.resourceId}］`)

  lines.push(`【成本预算】${snap.budgetItems.length} 项（金额由系统计算，不要自己重算或改写）`)
  for (const item of snap.budgetItems) {
    const sub = snap.budget.subtotals[item.itemId]
    lines.push(`- ${item.name}：${quantityText(item.quantityMilli)} ${item.unit} × ${item.unitPriceMinor === null ? '未核算' : yuan(item.unitPriceMinor)} = ${yuan(sub)}（${item.hubRef ? '企业库·' : ''}${PRICE_SOURCE[item.priceSource] ?? item.priceSource}）［${item.itemId}］`)
  }
  const b = snap.budget
  lines.push(`- 项目预算：${b.budgetMinor === null ? `算不出来，缺 ${b.missing.join('、')}` : yuan(b.budgetMinor)}；已核算成本：${yuan(b.costMinor)}${b.unpricedCount ? `（另有 ${b.unpricedCount} 项未核算，这不是完整成本）` : ''}；${b.remainingMinor === null ? '' : `${b.complete ? '剩余' : '暂时剩余'}：${yuan(b.remainingMinor)}；`}${b.costPerStudentMinor === null ? '' : `每名学生分摊成本：${yuan(b.costPerStudentMinor)}`}`)

  const modules: any[] = snap.proposal ?? []
  const written = modules.filter(m => m.section)
  lines.push(`【方案正文】12 个模块已写 ${written.length} 个（写入或修改用 proposalSections，key 是 m01–m12）`)
  for (const m of modules) {
    const section = m.section
    lines.push(`- ${m.key} ${m.title}：${!section ? '未撰写' : `${section.content.length} 字，${section.source === 'user' ? '用户改过（覆盖前要征得同意）' : 'Agent 撰写'}${section.stale ? `，需核对重写（${section.staleReason}）` : ''}`}`)
  }
  const auto = modules.filter(m => m.facts)
  if (auto.length) lines.push(`这些模块的事实由程序从策划数据生成、自动放在正文前面：${auto.map(m => m.key).join('、')}。写这些模块时只写叙述，不要再写一遍人数、日期、行程表、预算表、联系人；数据变了它们会自己更新。`)
  if (options.includeProposal) for (const m of modules) {
    if (m.facts) lines.push(`--- ${m.key} ${m.title} 程序生成的事实（不用写、改不了，改数据才会变）---`, m.facts)
    if (m.section) lines.push(`--- ${m.key} ${m.title} 正文 ---`, m.section.content)
  }

  lines.push(`【成果】${snap.artifacts.length} 份`)
  for (const a of snap.artifacts) lines.push(`- ${ARTIFACT[a.type] ?? a.type}「${a.title}」第 ${a.version} 版，依据策划第 ${a.inputRevision} 版，${a.stale ? `需重做（${a.staleReason}）` : '有效'}，${a.reviewStatus === 'approved' ? '用户已审核' : '未审核'}${a.url ? ` ${a.url}` : ''}`)

  lines.push(`【阶段】${snap.stages.map((s: any) => `${s.label}=${STAGE_STATUS[s.status] ?? s.status}`).join('；')}`)
  const a5 = a5Progress(snap.studentA5Summary)
  if (a5) lines.push('【学生手册】' + a5.note)
  const blockers = snap.quality.issues.filter((i: any) => i.severity === 'blocker')
  const warnings = snap.quality.issues.filter((i: any) => i.severity === 'warning')
  const review = snap.review
  lines.push(`【检查】系统确定性检查：阻断 ${blockers.length} 项，提醒 ${warnings.length} 项。教学质量审查（G2）：${!review ? '还没有做过' : `已有一份依据第 ${review.inputRevision} 版的审查意见（${review.issues.length} 条）${review.stale ? '，之后数据又改过，需重新审查' : ''}；这是审查意见，不是系统判定`}。`)
  for (const issue of blockers) lines.push(`- 阻断：${issue.message}`)
  for (const issue of warnings.slice(0, 8)) lines.push(`- 提醒：${issue.message}`)
  return lines.join('\n')
}

export function impactText(impact: any): string {
  if (!impact) return ''
  const parts: string[] = []
  if (impact.staleStages?.length) parts.push(`这些阶段的确认已失效，需要用户重新确认：${impact.staleStages.map((s: any) => s.label).join('、')}`)
  if (impact.refreshedSections?.length) parts.push(`方案这些模块里的数据已由程序自动更新，正文没有提到改掉的内容，不用重写：${impact.refreshedSections.map((m: any) => m.title).join('、')}`)
  if (impact.staleSections?.length) parts.push(`方案的这些模块需要核对后重写：${impact.staleSections.map((m: any) => m.title).join('、')}`)
  if (impact.reviewStale) parts.push('之前的教学质量审查意见需重新审查')
  if (impact.staleArtifacts?.length) parts.push(`这些成果需要按新版本重做：${impact.staleArtifacts.map((a: any) => `「${a.title}」`).join('、')}`)
  return parts.length ? `本次修改的影响：${parts.join('；')}。请把影响告诉用户，重做成果前先征得同意。` : ''
}
