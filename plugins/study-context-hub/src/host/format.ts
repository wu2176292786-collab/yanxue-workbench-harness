/**
 * 企业库数据 → 给 Agent 看的中文文字。纯函数，方便单测。
 * 原则：只说库里登记的事实；价格只显示后端给的状态与金额（元、两位小数），没有价格绝不写成 0；
 * 电话、地址一律不出现在文字里（后端对 Agent 已置空，这里再兜一层）。
 */
import {
  AGE_GROUP, AUDIENCE, BILLING_UNIT, DISCLAIMER, DOC_TYPE, INDEX_STATUS, MARGIN_NOTE, PRICE_SOURCE, PRICE_STATE, QUAL_VERIFIED, QUOTE_STATUS,
  SEASON, SUPPLIER_STATUS, categoryLabel, countsInBudget, priceText, quantityText, signedYuan, yuan2, type PriceState,
} from '../shared/labels.ts'

export { DISCLAIMER, MARGIN_NOTE }

const v = (value: unknown): string => (value === null || value === undefined || value === '' ? '' : String(value))
const label = (map: Record<string, string>, key: unknown) => map[String(key)] ?? v(key)

/** 去掉联系电话和地址：返回给模型的结构化数据也不带。 */
export function redactSupplier<T>(supplier: T): T {
  if (!supplier || typeof supplier !== 'object') return supplier
  const s = supplier as any
  if (!s.contact || typeof s.contact !== 'object') return supplier
  return { ...s, contact: { ...s.contact, phone: null, address: null }, contactRedacted: true }
}

/** 递归地把结构里所有供应商的电话、地址去掉（supplier 字段或 items[] 里的供应商）。 */
export function redactDeep(value: any): any {
  if (Array.isArray(value)) return value.map(redactDeep)
  if (!value || typeof value !== 'object') return value
  const out: any = {}
  for (const [key, item] of Object.entries(value)) {
    if (key === 'contact' && item && typeof item === 'object') out[key] = { ...(item as any), phone: null, address: null }
    else out[key] = redactDeep(item)
  }
  return out
}

/** 一条报价线（当前版本）的一行文字。 */
export function quoteLine(quote: any): string {
  const cur = quote?.current ?? {}
  const state = cur.priceState as PriceState
  const parts = [`${label(AUDIENCE, quote?.audience)} · ${label(SEASON, quote?.season)}：${priceText(cur)}`]
  if (!countsInBudget(state)) parts.push('（预算里按未核算处理）')
  // 淡旺季只有标签、没有起止日期：出行日期落在哪个季不能靠标签判断。
  if (quote?.season === 'peak' || quote?.season === 'off') parts.push('［季节起止日期未登记，出行日期落在哪个季要人工确认］')
  const meta: string[] = [label(PRICE_SOURCE, cur.priceSource) || '来源未登记', label(QUOTE_STATUS, cur.status) || '待确认']
  parts.push(`［${meta.join('，')}］`)
  if (cur.validFrom || cur.validUntil) parts.push(` 有效期 ${v(cur.validFrom) || '不限'} 至 ${v(cur.validUntil) || '不限'}`)
  else parts.push(' 有效期未登记')
  if (quote?.expired) parts.push('【已过期，需重新询价】')
  if (cur.inquiredAt) parts.push(` 询价日期 ${cur.inquiredAt}`)
  if (cur.note) parts.push(` 备注：${cur.note}`)
  parts.push(` ［报价编号 ${v(quote?.quoteId)}，第 ${v(cur.revision) || '?'} 版］`)
  return parts.join('')
}

export function serviceLine(service: any): string {
  const bits = [`「${v(service?.name)}」${label(BILLING_UNIT, service?.billingUnit)}`]
  bits.push(service?.capacity ? `接待上限 ${service.capacity} 人` : '接待上限未登记')
  if (service?.capacityNote) bits.push(service.capacityNote)
  if (service?.durationMinutes) bits.push(`时长约 ${service.durationMinutes} 分钟`)
  const ages = Array.isArray(service?.ageGroups) && service.ageGroups.length ? service.ageGroups.map((a: string) => label(AGE_GROUP, a)).join('、') : '学段未登记'
  bits.push(`适用学段：${ages}`)
  if (service?.note) bits.push(`备注：${service.note}`)
  return `${bits.join('，')}［服务编号 ${v(service?.serviceId)}］`
}

function qualificationsText(list: any[] | undefined): string {
  if (!Array.isArray(list) || list.length === 0) return '未登记资质'
  return list.map(q => `${v(q?.name)}（${q?.validUntil ? `有效期至 ${q.validUntil}` : '有效期未登记'}，${label(QUAL_VERIFIED, q?.verified) || '未核验'}）`).join('；')
}

function supplierHeader(s: any): string {
  return `${v(s?.name)}（${categoryLabel(s?.category)}${s?.region ? `，${s.region}` : ''}，${label(SUPPLIER_STATUS, s?.status)}）［供应商编号 ${v(s?.supplierId)}］`
}

export function supplierListText(res: any, filters: Record<string, unknown> = {}): string {
  const items: any[] = Array.isArray(res?.items) ? res.items : []
  const cond = Object.entries(filters).filter(([, val]) => val !== undefined && val !== null && val !== '').map(([k, val]) => `${k}=${String(val)}`).join('，')
  if (items.length === 0) return [`企业供应商库里没有查到${cond ? `符合条件（${cond}）的` : ''}供应商。不要编造供应商；如需要，请让用户在「企业空间 → 供应商资源库」里登记或导入。`, DISCLAIMER].join('\n')
  const lines = [`企业供应商库查到 ${v(res?.total ?? items.length)} 家${cond ? `（条件：${cond}）` : ''}，本次列出 ${items.length} 家：`]
  for (const s of items) {
    const flags: string[] = [`${v(s?.serviceCount ?? 0)} 项服务`, `${v(s?.quoteCount ?? 0)} 条报价`]
    if (s?.expiredQuoteCount) flags.push(`${s.expiredQuoteCount} 条报价已过期`)
    if (s?.missingPriceCount) flags.push(`${s.missingPriceCount} 条没有可用价格`)
    lines.push(`- ${supplierHeader(s)}：${flags.join('，')}`)
  }
  lines.push('用 study_list_supplier_services 查看服务编号，再用 study_get_supplier_quotes 核对报价。', DISCLAIMER)
  return lines.join('\n')
}

export function supplierDetailText(res: any): string {
  const s = res?.supplier
  if (!s) return `企业供应商库里查不到这家供应商。\n${DISCLAIMER}`
  const lines = [`供应商：${supplierHeader(s)}`]
  lines.push(`- 联系人：${v(s.contact?.person) || '未登记'}（电话和地址不对助手开放，需要时请用户在企业空间查看）`)
  if (s.serviceRegions) lines.push(`- 服务区域：${s.serviceRegions}`)
  if (s.purpose) lines.push(`- 用途/别称：${s.purpose}`)
  lines.push(`- 资质：${qualificationsText(s.qualifications)}`)
  const c = s.commercial ?? {}
  if (c.payment || c.prepay || c.cancellation) lines.push(`- 商务条款：${[c.payment && `付款 ${c.payment}`, c.prepay && `预付 ${c.prepay}`, c.cancellation && `取消 ${c.cancellation}`].filter(Boolean).join('；')}`)
  if (s.discounts) lines.push(`- 优惠政策：${s.discounts}`)
  if (s.history) lines.push(`- 合作记录：${s.history}`)
  if (s.note) lines.push(`- 备注：${s.note}`)
  const services: any[] = Array.isArray(res?.services) ? res.services : []
  lines.push(`【服务与报价】${services.length} 项`)
  if (services.length === 0) lines.push('- 这家供应商还没有登记服务和报价。')
  for (const sv of services) {
    lines.push(`- ${serviceLine(sv)}`)
    const quotes: any[] = Array.isArray(sv?.quotes) ? sv.quotes : []
    if (quotes.length === 0) lines.push('  · 没有登记报价（预算里按未核算处理）')
    for (const q of quotes) lines.push(`  · ${quoteLine(q)}`)
  }
  lines.push(DISCLAIMER)
  return lines.join('\n')
}

export function servicesText(res: any): string {
  const s = res?.supplier
  if (!s) return `企业供应商库里查不到这家供应商。\n${DISCLAIMER}`
  const services: any[] = Array.isArray(res?.services) ? res.services : []
  const lines = [`${supplierHeader(s)} 登记了 ${services.length} 项服务：`]
  if (services.length === 0) lines.push('- 还没有登记服务。')
  for (const sv of services) lines.push(`- ${serviceLine(sv)}；${Array.isArray(sv?.quotes) ? sv.quotes.length : 0} 条报价`)
  lines.push('要看某项服务的报价，用 study_get_supplier_quotes。', DISCLAIMER)
  return lines.join('\n')
}

export function quotesText(supplier: any, service: any): string {
  if (!service) return `这家供应商下查不到这项服务。\n${DISCLAIMER}`
  const quotes: any[] = Array.isArray(service?.quotes) ? service.quotes : []
  const lines = [`${v(supplier?.name)} 的服务 ${serviceLine(service)}`, `【报价】${quotes.length} 条`]
  if (quotes.length === 0) lines.push('- 没有登记报价。预算里按未核算处理，需要向供应商询价。')
  for (const q of quotes) {
    lines.push(`- ${quoteLine(q)}`)
    const older = Array.isArray(q?.revisions) ? q.revisions.filter((r: any) => r?.revision !== q?.current?.revision) : []
    if (older.length) lines.push(`  · 历史版本 ${older.length} 个：${older.slice(-3).map((r: any) => `第 ${r.revision} 版 ${priceText(r)}`).join('；')}`)
  }
  lines.push('只有「已定价」和「免费」的报价能作为预算单价；要把报价放进项目预算，只能用 study_planning_add_supplier_resource。', DISCLAIMER)
  return lines.join('\n')
}

const FIT_CAPACITY: Record<string, string> = { ok: '容量满足', insufficient: '容量不足', unknown: '容量未登记', not_checked: '容量未筛选' }
const FIT_REGION: Record<string, string> = { ok: '地区符合', unknown: '地区未登记', mismatch: '地区不符', not_checked: '地区未筛选' }
const FIT_AGE: Record<string, string> = { ok: '学段符合', unknown: '学段未登记', mismatch: '学段不符', not_checked: '学段未筛选' }

export function matchText(res: any, args: Record<string, unknown> = {}): string {
  const items: any[] = Array.isArray(res?.items) ? res.items : []
  const cond = [args.category && `类别 ${categoryLabel(String(args.category))}`, args.region && `地区 ${args.region}`, args.headcount && `${args.headcount} 人`, args.ageGroup && `学段 ${label(AGE_GROUP, args.ageGroup)}`].filter(Boolean).join('，')
  const without = Number(res?.suppliersWithoutServices) || 0
  const withoutLine = without ? `另有 ${without} 家供应商没有登记服务，没有参与这次匹配；要看看有哪些，用 study_list_suppliers。` : ''
  if (items.length === 0) return [`企业供应商库里没有找到${cond ? `符合（${cond}）的` : ''}服务。不要编造供应商；可以请用户补充登记，或放宽条件再查。`, withoutLine, DISCLAIMER].filter(Boolean).join('\n')
  const lines = [`按条件（${cond || '不限'}）在企业供应商库里筛到 ${items.length} 项服务（按登记信息确定性筛选，不是推荐打分；没给条件的维度显示「未筛选」，不代表满足）：`]
  for (const item of items) {
    const fit = item?.fit ?? {}
    const fits = [label(FIT_CAPACITY, fit.capacity), label(FIT_REGION, fit.region), label(FIT_AGE, fit.ageGroup)].filter(Boolean).join('、')
    lines.push(`- ${supplierHeader(item?.supplier)} · ${serviceLine(item?.service)}`)
    lines.push(`  · 匹配情况：${fits || '未判断'}`)
    const quotes: any[] = Array.isArray(item?.quotes) ? item.quotes : []
    if (quotes.length === 0) lines.push('  · 没有登记报价（预算里按未核算处理）')
    for (const q of quotes) lines.push(`  · ${quoteLine(q)}`)
  }
  if (withoutLine) lines.push(withoutLine)
  lines.push(DISCLAIMER)
  return lines.join('\n')
}

export function searchText(res: any): string {
  const hits: any[] = Array.isArray(res?.hits) ? res.hits : []
  if (hits.length === 0) return `方案参考库里没有搜到和「${v(res?.query)}」相关的内容。不要编造参考方案。`
  const lines = [`方案参考库搜到 ${hits.length} 处和「${v(res?.query)}」相关的内容（引用时要写出处：文档名 + 位置）：`]
  for (const h of hits) lines.push(`- 《${v(h?.title)}》${h?.version ? `（${h.version}）` : ''} ${v(h?.locator)}：${v(h?.snippet)}［文档编号 ${v(h?.documentId)}，段落编号 ${v(h?.chunkId)}］`)
  lines.push('要看上下文，用 study_get_reference_plan 读取对应段落。')
  return lines.join('\n')
}

export function referenceText(res: any, chunkIds?: string[], max = 12): { text: string; chunks: any[] } {
  const d = res?.document
  if (!d) return { text: '方案参考库里查不到这份文档。', chunks: [] }
  const all: any[] = Array.isArray(res?.chunks) ? res.chunks : []
  const wanted = Array.isArray(chunkIds) && chunkIds.length ? all.filter(c => chunkIds.includes(c?.chunkId)) : all
  const chunks = wanted.slice(0, max)
  const meta = d.meta ?? {}
  const metaText = [meta.stage && `学段 ${meta.stage}`, meta.region && `地区 ${meta.region}`, meta.days && `${meta.days} 天`, meta.scale && `${meta.scale} 人`, meta.courseType && `课程类型 ${meta.courseType}`, meta.version && `版本 ${meta.version}`].filter(Boolean).join('，')
  const lines = [`参考文档《${v(d.title)}》（${label(DOC_TYPE, d.docType) || '未分类'}，文件 ${v(d.fileName)}${d.tags?.length ? `，标签：${d.tags.join('、')}` : ''}${metaText ? `，${metaText}` : ''}）${d.confirmed ? '' : '［分类和标签还没经用户核对］'}［文档编号 ${v(d.documentId)}］`]
  if (d.indexStatus !== 'indexed') lines.push(`这份文档${label(INDEX_STATUS, d.indexStatus)}${d.indexError ? `：${d.indexError}` : ''}，没有可读的正文。`)
  else if (chunks.length === 0) lines.push(chunkIds?.length ? '没有找到指定的段落。' : '这份文档没有可读的正文。')
  for (const c of chunks) lines.push(`--- ${v(c?.locator)}［${v(c?.chunkId)}］---`, v(c?.text))
  if (wanted.length > chunks.length) lines.push(`（共 ${wanted.length} 段，本次只返回前 ${chunks.length} 段；需要其他段落请带 chunkIds 指定。）`)
  lines.push(`引用时写明出处：《${v(d.title)}》+ 段落位置。参考方案是本企业的历史资料，不能直接当成本次项目的事实。`)
  return { text: lines.join('\n'), chunks }
}

const PROFILE_FIELDS: [string, string][] = [
  ['companyName', '企业名称'], ['businessScope', '业务范围'], ['serviceRegions', '服务区域'], ['strengths', '优势特色'],
  ['qualifications', '企业资质'], ['serviceStandards', '服务标准'], ['quoteRules', '报价规则'], ['docFormatRules', '文档格式要求'],
]

export function profileText(res: any): string {
  const p = res?.profile
  if (!p || !p.revision) return `企业经营档案还没有填写。不要假设企业的资质、优势或利润目标；需要时请用户在「企业空间 → 企业经营档案」里填写。\n${MARGIN_NOTE}`
  const lines = [`企业经营档案（第 ${p.revision} 版）：`]
  for (const [key, name] of PROFILE_FIELDS) if (p[key]) lines.push(`- ${name}：${p[key]}`)
  const b = p.brand ?? {}
  if (b.colors || b.fonts || b.logoNote) lines.push(`- 品牌规范：${[b.colors && `颜色 ${b.colors}`, b.fonts && `字体 ${b.fonts}`, b.logoNote && `标志 ${b.logoNote}`].filter(Boolean).join('；')}`)
  lines.push(`- 利润目标：${p.marginTargetPercent === null || p.marginTargetPercent === undefined ? '未填写' : `${p.marginTargetPercent}%`}（${MARGIN_NOTE}）`)
  const policies: any[] = Array.isArray(p.policies) ? p.policies : []
  const hard = policies.filter(x => x?.kind === 'hard_rule')
  const pref = policies.filter(x => x?.kind !== 'hard_rule')
  if (hard.length) {
    lines.push('【硬性规范】必须遵守，不能被关闭或绕过：')
    for (const x of hard) lines.push(`- ${v(x.title)}：${v(x.content)}${x.source ? `（来源：${x.source}${x.version ? ` ${x.version}` : ''}）` : ''}`)
  }
  if (pref.length) {
    lines.push('【经营偏好】尽量照顾，但不能压过安全、合同、法规与平台规则：')
    for (const x of pref) lines.push(`- ${v(x.title)}：${v(x.content)}`)
  }
  const empty = PROFILE_FIELDS.filter(([key]) => !p[key]).map(([, name]) => name)
  if (empty.length) lines.push(`未填写：${empty.join('、')}（不要替企业编）。`)
  return lines.join('\n')
}

export function addResourceText(snap: any, serviceId: string): string {
  const items: any[] = Array.isArray(snap?.budgetItems) ? snap.budgetItems : []
  const added = [...items].reverse().find(i => i?.hubRef?.serviceId === serviceId)
  const lines = [snap?.replayed ? '这次添加之前已经保存过，没有重复写入。' : `已把企业库里的服务加入项目的资源和成本预算，策划数据现在是第 ${v(snap?.revision)} 版。下次修改时 expectedRevision 填 ${v(snap?.revision)}。`]
  if (added) {
    const shot = added.hubRef?.snapshot ?? {}
    lines.push(`- 成本项「${v(added.name)}」：${quantityText(added.quantityMilli)} ${v(added.unit)} × ${added.unitPriceMinor === null || added.unitPriceMinor === undefined ? '未核算' : yuan2(added.unitPriceMinor)}（${label(PRICE_SOURCE, added.priceSource)}；企业库价格状态：${label(PRICE_STATE, shot.priceState) || '没有报价'}${shot.validUntil ? `，有效期至 ${shot.validUntil}` : ''}）［${v(added.itemId)}］`)
    if (!countsInBudget(shot.priceState)) lines.push('- 这项没有可用价格，预算里是未核算，需要询价后再补。')
  }
  lines.push('- 资源档期一律是「未知」，需要用户向供应商确认。', DISCLAIMER)
  return lines.join('\n')
}

export function dependenciesText(res: any): string {
  const items: any[] = Array.isArray(res?.items) ? res.items : []
  if (items.length === 0) return `这个项目的成本预算里没有来自企业供应商库的项目。\n${DISCLAIMER}`
  const lines = [`项目里有 ${items.length} 个成本项引用了企业供应商库：`]
  let attention = 0
  for (const it of items) {
    const notes: string[] = []
    if (it?.removed) notes.push('企业库里的这条报价已被删除')
    if (it?.changed) notes.push(`企业库已有新版本（项目用的是第 ${v(it.snapshotRevision)} 版，库里是第 ${v(it.currentRevision)} 版：${yuan2(it.snapshotAmountMinor) ?? '未核算'} → ${yuan2(it.currentAmountMinor) ?? '未核算'}）`)
    if (it?.expired) notes.push('报价已过期')
    if (notes.length) attention++
    const lock = it?.locked ? '［已确认，不会自动改价］' : ''
    lines.push(`- 成本项 ${v(it?.itemId)}（报价 ${v(it?.quoteId) || '无'}）：${notes.length ? notes.join('；') : '和企业库一致'}${lock}`)
  }
  if (attention) lines.push(`有 ${attention} 项需要用户关注。更新到最新报价只能由用户在策划工作台里操作；已确认的项不会自动改价。`)
  lines.push(DISCLAIMER)
  return lines.join('\n')
}

/** 报价变更影响（界面也用同一份文字逻辑的数据，这里给测试和将来的工具用）。 */
export function impactDeltaText(p: any): string {
  if (p?.deltaMinor === null || p?.deltaMinor === undefined) return '差额无法计算（有一边没有价格）'
  return `单价差 ${signedYuan(p.deltaMinor)}，合计差 ${signedYuan(p.deltaTotalMinor) ?? '无法计算'}`
}

/** 导入表格的结构预览 → 给模型看的文字：列字母 + 前几行（已脱敏）+ 每列填充情况 + 可选字段。 */
export function importSheetText(res: any): string {
  const rows: { rowNo: number; cells: string[] }[] = Array.isArray(res?.rows) ? res.rows : []
  const stats: { letter: string; nonEmpty: number; maxLength: number; numeric: number }[] = Array.isArray(res?.stats) ? res.stats : []
  const letters = stats.map((s) => s.letter)
  const lines: string[] = [
    `文件「${v(res?.fileName)}」${res?.sheetName ? `，工作表「${res.sheetName}」` : ''}：共 ${v(res?.totalRows)} 行非空，${v(res?.columnCount)} 列${letters.length ? `（${letters[0]}–${letters[letters.length - 1]}）` : ''}。`,
    '下面是其中几行，第一列是 Excel 行号；数字、编号已隐去，长文本只留开头：',
  ]
  const head = `行号 | ${letters.join(' | ')}`
  lines.push(head, '-'.repeat(head.length))
  if (rows.length === 0) lines.push('（这个范围内没有非空行）')
  for (const row of rows) lines.push(`${row.rowNo} | ${row.cells.map((c) => c || '（空）').join(' | ')}`)
  lines.push('', '每一列的填充情况（统计的是整张表，不只是上面几行）：')
  for (const s of stats) lines.push(`${s.letter}：${s.nonEmpty} 格有内容，最长 ${s.maxLength} 字${s.numeric ? `，其中 ${s.numeric} 格是数字或编号` : ''}`)
  const fields = (Array.isArray(res?.fields) ? res.fields : []).map((f: any) => `${f.key}（${f.label}${f.required ? '，必填' : ''}）`).join('、')
  lines.push('', `可以导入的字段：${fields}。`)
  if (res?.notice) lines.push(res.notice)
  lines.push('请判断表头在第几行、每一列对应哪个字段，然后用 study_import_propose_mapping 填回导入窗口。拿不准的列写 null（不导入），不要猜。')
  lines.push('表里没有「类别」列时，不要硬凑一列当类别：用 defaultCategory 建议整批归入哪个类别。「用途/别称」是 servicePurpose（这家供应商是干什么用的），不是服务名称。')
  return lines.join('\n')
}

/** 表头建议生效后的结果 → 给模型看的话。 */
export function proposalText(res: any): string {
  const s = res?.summary ?? {}
  const entries = Object.entries(res?.mapping ?? {}) as [string, string | null][]
  const mapped = entries.filter(([, key]) => key).map(([column, key]) => `「${column}」→ ${key}`)
  const unmapped = entries.filter(([, key]) => !key).map(([column]) => `「${column}」`)
  const missing = ['supplierName', 'category'].filter((key) => !entries.some(([, k]) => k === key) && !(key === 'category' && res?.defaultCategory)).map((key) => (key === 'supplierName' ? '供应商名称' : '类别'))
  const lines = [
    `建议已填回导入窗口：表头在第 ${v(res?.proposal?.headerRow)} 行，共 ${v(s.total)} 行数据，${v(s.valid)} 行可导入，${v(s.errors)} 行有错误，${v(s.warnings)} 行有提醒，${v(s.duplicates)} 行与库里已有资料重复。`,
    `已对应：${mapped.join('、') || '无'}。`,
  ]
  if (unmapped.length) lines.push(`不导入：${unmapped.join('、')}。`)
  if (res?.defaultCategory) lines.push(`整批类别：${categoryLabel(res.defaultCategory)}（表里没有类别列或类别列为空时，整批按这个类别导入）。`)
  if (missing.length) lines.push(`还缺必填的「${missing.join('、')}」没有对应到任何列：表格里确实没有能当它的列就如实告诉用户，不要硬凑；用户也可以在导入窗口里自己选。`)
  lines.push('这只是建议，导入窗口里的对应关系和每一行都要由用户核对。请让用户回到「企业空间 → 供应商资源库 → 导入表格」查看，确认无误后由用户点「确认导入」；你不能替用户导入。')
  return lines.join('\n')
}
