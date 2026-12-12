/**
 * 手册数据 → 矢量排版引擎的输入。
 *
 * 手册模型直接复用 study-manual 的 `Manual`（单一事实源，不在这里另立一套）。
 * 输出是「章节 markdown」，拼装零件和硬规矩见 `deck-source.ts`。
 */
import type { Manual } from '../../study-manual/src/manual-schema.ts'
import { bullet, group, heading, section, table, type DeckSection, type DeckSource } from './deck-source.ts'

function buildIntro(manual: Manual): DeckSection | null {
  const intro = manual.intro
  if (!intro) return null
  const objectives = intro.objectives ?? {}
  return section('课程简介', [
    intro.background ? heading('课程背景') : null,
    intro.background ? bullet(intro.background) : null,
    intro.significance ? heading('课程意义') : null,
    intro.significance ? bullet(intro.significance) : null,
    ...group('课程目标 · 知识与理解', objectives.knowledge),
    ...group('课程目标 · 过程与方法', objectives.process),
    ...group('课程目标 · 情感态度与价值观', objectives.attitude),
    ...group('行程概览', intro.overview),
    intro.policyBasis ? heading('政策依据') : null,
    intro.policyBasis ? bullet(intro.policyBasis) : null,
  ])
}

function buildDestinations(manual: Manual): DeckSection | null {
  const destinations = manual.destinations ?? []
  const blocks: string[] = []
  for (const destination of destinations) {
    blocks.push(heading(destination.name))
    if (destination.summary) blocks.push(bullet(destination.summary))
    for (const highlight of destination.highlights ?? []) blocks.push(bullet(`看点｜${highlight}`))
    for (const point of destination.education ?? []) blocks.push(bullet(`教育点｜${point}`))
    if (destination.safety) blocks.push(bullet(`安全提示｜${destination.safety}`))
  }
  return section('研学地点', blocks)
}

function buildScheduleTable(manual: Manual): DeckSection | null {
  const rows: string[][] = []
  for (const day of manual.schedule ?? []) {
    const label = [day.day, day.date, day.theme].filter(Boolean).join(' · ')
    for (const row of day.rows ?? []) {
      rows.push([label, row.time, row.content, row.place ?? '', row.lead ?? '', row.note ?? ''])
    }
  }
  if (rows.length === 0) {
    // 没有日程总表时，用每日详情里的时段兜底——同样是真实数据，不是编的。
    for (const day of manual.daily ?? []) {
      const label = [day.day, day.date, day.theme].filter(Boolean).join(' · ')
      for (const segment of day.segments ?? []) {
        rows.push([label, segment.time, [segment.title, segment.content].filter(Boolean).join('：'), segment.place ?? '', segment.lead ?? '', ''])
      }
    }
  }
  if (rows.length === 0) return null
  return section('日程总表', [table(['日期', '时间', '内容', '地点', '负责人', '备注'], rows)])
}

function buildDaily(manual: Manual): DeckSection | null {
  const blocks: string[] = []
  for (const day of manual.daily ?? []) {
    const title = [day.day, day.date, day.theme].filter(Boolean).join(' · ')
    blocks.push(heading(title))
    if (day.goal) blocks.push(bullet(`当日目标｜${day.goal}`))
    for (const segment of day.segments ?? []) {
      const body = [segment.title, segment.content].filter(Boolean).join('：')
      const where = [segment.place, segment.lead].filter(Boolean).join('｜')
      blocks.push(bullet(`${segment.time}｜${body}${where ? `（${where}）` : ''}`))
    }
    if (day.taskIds?.length) blocks.push(bullet(`关联任务卡｜${day.taskIds.join('、')}`))
    if (day.evening) {
      const evening = day.evening
      const head = [evening.title, evening.minutes ? `${evening.minutes} 分钟` : ''].filter(Boolean).join(' · ')
      if (head || evening.content) blocks.push(bullet(`晚间${head ? `（${head}）` : ''}｜${evening.content ?? ''}`))
      for (const question of evening.questions ?? []) blocks.push(bullet(`晚间讨论｜${question}`))
    }
  }
  return section('每日详情', blocks)
}

function buildTasks(manual: Manual): DeckSection | null {
  const blocks: string[] = []
  for (const task of manual.tasks ?? []) {
    const title = [task.id, task.title, task.type ? `（${task.type}）` : ''].join(' ').trim()
    blocks.push(heading(title))
    if (task.question) blocks.push(bullet(`核心问题｜${task.question}`))
    for (const [index, step] of (task.steps ?? []).entries()) blocks.push(bullet(`步骤 ${index + 1}｜${step}`))
    if (task.deliverable) blocks.push(bullet(`成果｜${task.deliverable}`))
    for (const row of task.rubric ?? []) blocks.push(bullet(`评价量规｜${row.level}——${row.criteria}`))
    if (task.note) blocks.push(bullet(`备注｜${task.note}`))
  }
  return section('任务卡', blocks)
}

function buildSafety(manual: Manual): DeckSection | null {
  const safety = manual.safety
  if (!safety) return null
  const blocks: string[] = [
    ...group('安全原则', safety.principles),
    ...group('安全守则', safety.rules),
    ...group('走失应对', safety.lost),
  ]
  if (safety.weather) blocks.push(heading('天气预案'), bullet(safety.weather))
  const contacts = safety.emergency?.contacts ?? []
  if (contacts.length) {
    blocks.push(heading('应急联络'))
    for (const contact of contacts) {
      blocks.push(bullet([contact.role, contact.name, contact.phone].filter(Boolean).join('｜')))
    }
  }
  blocks.push(...group('应急处置流程', safety.emergency?.procedure))
  if (safety.note) blocks.push(heading('补充说明'), bullet(safety.note))
  return section('安全须知', blocks)
}

function buildPacking(manual: Manual): DeckSection | null {
  const packing = manual.packing
  if (!packing) return null
  const blocks = [
    ...group('必带物品', packing.required),
    ...group('选带物品', packing.optional),
    ...group('禁止携带', packing.forbidden),
  ]
  if (packing.note) blocks.push(heading('补充说明'), bullet(packing.note))
  return section('行前准备', blocks)
}

function buildSelfCheck(manual: Manual): DeckSection | null {
  const selfCheck = manual.evaluation?.selfCheck ?? []
  if (selfCheck.length === 0) return null
  const levelCount = Math.max(1, ...selfCheck.map((item) => item.levels?.length ?? 0))
  const header = ['评价项', ...Array.from({ length: levelCount }, (_, index) => `等级 ${index + 1}`)]
  const rows = selfCheck.map((item) => [
    item.item,
    ...Array.from({ length: levelCount }, (_, index) => item.levels?.[index] ?? ''),
  ])
  return section('自我评价', [table(header, rows)])
}

function buildReflection(manual: Manual): DeckSection | null {
  const evaluation = manual.evaluation
  if (!evaluation) return null
  const blocks: string[] = [
    ...group('个人反思', evaluation.reflection?.questions),
    ...group(evaluation.groupReport?.title || '小组汇报', evaluation.groupReport?.questions),
  ]
  if (evaluation.summary) blocks.push(heading('学习总结'), bullet(evaluation.summary))
  return section('评价与反思', blocks)
}

function buildAppendix(manual: Manual): DeckSection | null {
  const appendix = manual.appendix
  if (!appendix) return null
  const blocks = [
    ...group('补充说明', appendix.notes),
    ...group('免责与声明', appendix.disclaimers),
  ]
  if (appendix.contact) blocks.push(heading('联络方式'), bullet(appendix.contact))
  return section('附录', blocks)
}

function extractPhone(text: string | undefined): string | undefined {
  if (!text) return undefined
  const match = text.match(/\d[\d\-\s]{6,}\d/)
  return match ? match[0].trim() : undefined
}

export function manualToDeckSource(manual: Manual): DeckSource {
  const meta = manual.meta
  const warnings: string[] = []

  const sections = [
    buildIntro(manual),
    buildDestinations(manual),
    buildScheduleTable(manual),
    buildDaily(manual),
    buildTasks(manual),
    buildSafety(manual),
    buildPacking(manual),
    buildSelfCheck(manual),
    buildReflection(manual),
    buildAppendix(manual),
  ].filter((item): item is DeckSection => Boolean(item))

  const missing: string[] = []
  if (!manual.intro) missing.push('课程简介')
  if (!manual.destinations?.length) missing.push('研学地点')
  if (!manual.schedule?.length && !manual.daily?.length) missing.push('日程')
  if (!manual.daily?.length) missing.push('每日详情')
  if (!manual.tasks?.length) missing.push('任务卡')
  if (!manual.safety) missing.push('安全须知')
  if (!manual.packing) missing.push('行前准备')
  if (!manual.evaluation) missing.push('评价')
  if (missing.length) warnings.push(`手册里没有这些内容，PPT 也没有对应页：${missing.join('、')}。`)

  const days = manual.daily?.length || manual.schedule?.length || 0
  const taglineParts = [meta.location, meta.theme, days ? `${days} 日研学实践` : ''].filter(Boolean)
  const coverFacts: Array<[string, string]> = []
  if (meta.audience) coverFacts.push(['适用对象', meta.audience])
  if (meta.headcount) coverFacts.push(['团组规模', meta.headcount])
  if (meta.dateRange) coverFacts.push(['出行日期', meta.dateRange])
  if (meta.organization) coverFacts.push(['编制单位', meta.organization])

  return {
    title: meta.title,
    name: meta.title,
    // 主题词决定配色与矢量场景；手册没写主题时用中性词，不影响封面文案。
    theme: meta.theme || '研学实践',
    destination: meta.location,
    coverTagline: taglineParts.length ? taglineParts.join(' · ') : undefined,
    coverFacts,
    orgName: meta.organization,
    contactPhone: extractPhone(manual.appendix?.contact),
    sections,
    warnings,
  }
}
