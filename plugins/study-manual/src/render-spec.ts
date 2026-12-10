/**
 * 手册 JSON → artifact-services Office spec 的映射层。
 *
 * 只用 DOCX 引擎支持的 7 种 block（title/heading/paragraph/list/table/image/
 * page_break）。中文字体在 defaults.east_asia_font 里显式声明，另有
 * `heading_color` 补丁避免 Word 默认主题蓝；两者都由 python-docx 落到
 * w:rFonts/@w:eastAsia，不依赖渲染机器上的默认字体。
 */
import type { DayPlan, Manual, TaskCard } from './manual-schema.ts'

export type Block =
  | { type: 'title'; text: string; alignment?: 'left' | 'center' | 'right' }
  | { type: 'heading'; level: number; text: string; alignment?: 'left' | 'center' }
  | { type: 'paragraph'; text: string; alignment?: 'left' | 'center' | 'right' | 'justify'; indent_chars?: number; line_spacing_pt?: number; space_before_pt?: number; space_after_pt?: number }
  | { type: 'paragraph'; runs: { text: string; bold?: boolean; italic?: boolean; font_size_pt?: number; color?: string }[]; alignment?: 'left' | 'center'; indent_chars?: number; space_before_pt?: number; space_after_pt?: number }
  | { type: 'list'; ordered?: boolean; items: string[] }
  | { type: 'table'; rows: (string | number | null)[][]; header?: boolean; column_widths_cm?: number[]; font_size_pt?: number }
  | { type: 'image'; path: string; width_cm?: number; caption?: string }
  | { type: 'page_break' }

export interface OfficeSpec {
  properties: Record<string, string>
  defaults: {
    font: string; east_asia_font: string; font_size_pt: number; heading_color: string; heading_east_asia_font?: string
    line_spacing_pt?: number; space_after_pt?: number
  }
  page: { orientation: 'portrait'; margins_cm: { top: number; right: number; bottom: number; left: number } }
  page_numbers: boolean
  header_text?: string
  blocks: Block[]
}

// 公文式排版（2026-12-10 排版改版）：标题纯黑不靠颜色分层、正文宋体小四、
// 固定 26pt 行距而非西式 1.5 倍行距、首行缩进 2 字符。
export const FONT = { latin: 'Times New Roman', eastAsia: '宋体', headingEastAsia: '黑体', headingColor: '000000' }
/** A4 可用正文宽度 = 21 - 左 2.8 - 右 2.4 = 15.8cm，所有表格列宽之和以此为准。 */
export const CONTENT_WIDTH_CM = 15.8

const CHAPTER_TITLES: Record<string, string> = {
  cover: '封面',
  intro: '一、活动简介',
  destinations: '二、研学目的地',
  schedule: '三、日程总表',
  daily: '四、每日课程详解',
  tasks: '五、研学任务卡',
  safety: '六、安全须知与行为规范',
  packing: '七、行前准备清单',
  evaluation: '八、评价与研学成果',
  appendix: '九、备注与声明',
}

export function buildOfficeSpec(manual: Manual, options: { eastAsiaFont?: string } = {}): OfficeSpec {
  const blocks: Block[] = []
  const cover = manual.cover
  const title = cover?.title || manual.meta.title

  // ---- 封面 -------------------------------------------------------------------------
  blocks.push({ type: 'paragraph', text: ' ' }, { type: 'paragraph', text: ' ' }, { type: 'paragraph', text: ' ' })
  blocks.push({ type: 'title', text: title, alignment: 'center' })
  blocks.push({ type: 'paragraph', text: ' ' })
  const subtitle = cover?.subtitle || manual.meta.subtitle || manual.meta.theme
  if (subtitle) blocks.push(centered(subtitle, 14))
  const org = cover?.organization || manual.meta.organization
  const dateRange = cover?.dateRange || manual.meta.dateRange
  const location = cover?.location || manual.meta.location
  for (const line of [org, [dateRange, location].filter(Boolean).join(' · '), manual.meta.audience]) {
    if (line) blocks.push(centered(line, 12))
  }
  if (cover?.slogan) {
    blocks.push({ type: 'paragraph', text: ' ' })
    blocks.push({ type: 'paragraph', runs: [{ text: cover.slogan, italic: true, font_size_pt: 12, color: '666666' }], alignment: 'center' })
  }
  blocks.push({ type: 'paragraph', text: ' ' })
  blocks.push({ type: 'paragraph', runs: [{ text: '研学实践 · 学习手册', font_size_pt: 10.5, color: '8C8C8C' }], alignment: 'center' })
  blocks.push({ type: 'page_break' })

  // ---- 目录 -------------------------------------------------------------------------
  blocks.push({ type: 'heading', level: 1, text: '目录' })
  const contents: string[] = []
  contents.push('封面')
  for (const chapter of ['intro', 'destinations', 'schedule', 'daily', 'tasks', 'safety', 'packing', 'evaluation', 'appendix'] as const) {
    const present = chapter === 'destinations' ? Boolean(manual.destinations?.length)
      : chapter === 'schedule' ? Boolean(manual.schedule?.length)
      : chapter === 'daily' ? Boolean(manual.daily?.length)
      : chapter === 'tasks' ? Boolean(manual.tasks?.length)
      : Boolean(manual[chapter])
    if (present) contents.push(CHAPTER_TITLES[chapter])
  }
  blocks.push({ type: 'list', ordered: false, items: contents })
  if (manual.meta.version || manual.meta.organization) {
    blocks.push({ type: 'paragraph', runs: [
      { text: '编制：', bold: true }, { text: manual.meta.organization ?? '研学实践宝' },
      ...(manual.meta.version ? [{ text: `　版本：${manual.meta.version}` }] : []),
    ] })
  }

  // ---- 一、活动简介 ------------------------------------------------------------------
  if (manual.intro && hasContent(manual.intro)) {
    page(blocks)
    blocks.push({ type: 'heading', level: 1, text: CHAPTER_TITLES.intro })
    if (manual.intro.background) {
      section(blocks, '（一）背景与意义')
      blocks.push(body(manual.intro.background))
    }
    if (manual.intro.significance) {
      section(blocks, '（二）课程价值')
      blocks.push(body(manual.intro.significance))
    }
    const objectives = manual.intro.objectives
    if (objectives && (objectives.knowledge?.length || objectives.process?.length || objectives.attitude?.length)) {
      section(blocks, '（三）课程目标')
      const rows: (string | null)[][] = [
        ['目标维度', '具体目标'],
        ['知识与技能', bulletText(objectives.knowledge)],
        ['过程与方法', bulletText(objectives.process)],
        ['情感态度与价值观', bulletText(objectives.attitude)],
      ]
      blocks.push({ type: 'table', header: true, rows, font_size_pt: 11, column_widths_cm: [3.2, 12.6] })
    }
    if (manual.intro.overview?.length) {
      section(blocks, '（四）内容概览')
      blocks.push({ type: 'list', ordered: true, items: manual.intro.overview })
    }
    if (manual.intro.policyBasis) {
      blocks.push({ type: 'paragraph', runs: [
        { text: '政策依据：', bold: true }, { text: manual.intro.policyBasis, italic: true },
      ], indent_chars: 2 })
    }
  }

  // ---- 二、研学目的地 ----------------------------------------------------------------
  if (manual.destinations?.length) {
    page(blocks)
    blocks.push({ type: 'heading', level: 1, text: CHAPTER_TITLES.destinations })
    for (const [index, destination] of manual.destinations.entries()) {
      blocks.push({ type: 'heading', level: 2, text: `${index + 1}. ${destination.name}` })
      if (destination.summary) labeled(blocks, '基本情况', destination.summary)
      if (destination.education?.length) labeledList(blocks, '教育意义', destination.education)
      if (destination.highlights?.length) labeledList(blocks, '观察重点', destination.highlights)
      if (destination.safety) labeled(blocks, '安全与配套', destination.safety)
    }
  }

  // ---- 三、日程总表 ------------------------------------------------------------------
  if (manual.schedule?.length) {
    page(blocks)
    blocks.push({ type: 'heading', level: 1, text: CHAPTER_TITLES.schedule })
    blocks.push({ type: 'paragraph', text: '时间颗粒度为半天；出发前请以带队教师最终通知为准，现场可能按天气与客流做顺序微调。' })
    const rows: (string | null)[][] = [['日期', '时间', '课程内容', '地点', '负责人', '备注']]
    for (const day of manual.schedule) {
      if (!day.rows.length) {
        rows.push([`${day.day}${day.date ? `（${day.date}）` : ''}`, '全天', day.theme ?? '', '', '', ''])
        continue
      }
      for (const [index, row] of day.rows.entries()) {
        rows.push([
          index === 0 ? `${day.day}${day.date ? `（${day.date}）` : ''}` : '',
          row.time, row.content, row.place ?? '', row.lead ?? '', row.note ?? '',
        ])
      }
    }
    blocks.push({ type: 'table', header: true, rows, font_size_pt: 11, column_widths_cm: [2.7, 2.1, 4.9, 2.6, 2.0, 1.5] })
  }

  // ---- 四、每日课程详解 --------------------------------------------------------------
  if (manual.daily?.length) {
    page(blocks)
    blocks.push({ type: 'heading', level: 1, text: CHAPTER_TITLES.daily })
    for (const day of manual.daily) dailyChapter(blocks, day, manual.tasks ?? [])
  }

  // ---- 五、研学任务卡 ----------------------------------------------------------------
  if (manual.tasks?.length) {
    page(blocks)
    blocks.push({ type: 'heading', level: 1, text: CHAPTER_TITLES.tasks })
    blocks.push({ type: 'paragraph', text: '任务卡是本次研学的学习主线。每张卡在行前选定、行中完成、行后结题；小组长负责保管，辅导员每晚指导完善。' })
    for (const task of manual.tasks) taskChapter(blocks, task)
  }

  // ---- 六、安全须知 ------------------------------------------------------------------
  if (manual.safety && hasContent(manual.safety)) {
    page(blocks)
    blocks.push({ type: 'heading', level: 1, text: CHAPTER_TITLES.safety })
    if (manual.safety.principles?.length) {
      section(blocks, '（一）安全原则')
      blocks.push({ type: 'list', ordered: true, items: manual.safety.principles })
    }
    if (manual.safety.rules?.length) {
      section(blocks, '（二）行为规范')
      blocks.push({ type: 'list', ordered: false, items: manual.safety.rules })
    }
    if (manual.safety.lost?.length) {
      section(blocks, '（三）走散与突发情况')
      blocks.push({ type: 'list', ordered: true, items: manual.safety.lost })
    }
    if (manual.safety.emergency?.contacts?.length) {
      section(blocks, '（四）紧急联系')
      blocks.push({ type: 'table', header: true, font_size_pt: 11, column_widths_cm: [4.0, 4.0, 7.8],
        rows: [['角色', '姓名', '联系电话'], ...manual.safety.emergency.contacts.map(contact => [contact.role, contact.name ?? '', contact.phone ?? ''])] })
    }
    if (manual.safety.emergency?.procedure?.length) {
      section(blocks, '（五）应急处理流程')
      blocks.push({ type: 'list', ordered: true, items: manual.safety.emergency.procedure })
    }
    if (manual.safety.weather) labeled(blocks, '天气与着装', manual.safety.weather)
    if (manual.safety.note) labeled(blocks, '特别提醒', manual.safety.note)
  }

  // ---- 七、行前准备 ------------------------------------------------------------------
  if (manual.packing && hasContent(manual.packing)) {
    page(blocks)
    blocks.push({ type: 'heading', level: 1, text: CHAPTER_TITLES.packing })
    checklist(blocks, '（一）必带物品', manual.packing.required, '□ ')
    checklist(blocks, '（二）可选物品', manual.packing.optional, '□ ')
    checklist(blocks, '（三）禁止携带', manual.packing.forbidden, '× ')
    if (manual.packing.note) labeled(blocks, '打包提醒', manual.packing.note)
  }

  // ---- 八、评价与成果 ----------------------------------------------------------------
  if (manual.evaluation && hasContent(manual.evaluation)) {
    page(blocks)
    blocks.push({ type: 'heading', level: 1, text: CHAPTER_TITLES.evaluation })
    const evaluation = manual.evaluation
    if (evaluation.selfCheck?.length) {
      section(blocks, '（一）自我评价')
      const levels = evaluation.selfCheck.find(item => item.levels?.length)?.levels ?? ['优秀', '良好', '待提升']
      const shortLevels = levels.slice(0, 4).map(level => level.split(/[：:]/, 1)[0])
      if (levels.slice(0, 4).some((level, i) => level !== shortLevels[i])) {
        blocks.push({ type: 'paragraph', runs: [{ text: '评价标准：', bold: true }, { text: levels.slice(0, 4).join('；') }], indent_chars: 2 })
      }
      const rows: (string | null)[][] = [['评价项', ...shortLevels]]
      for (const item of evaluation.selfCheck) rows.push([item.item, ...shortLevels.map(() => '□')])
      blocks.push({ type: 'table', header: true, rows, font_size_pt: 11, column_widths_cm: [9.2, 2.2, 2.2, 2.2] })
    }
    if (evaluation.reflection?.questions?.length) {
      section(blocks, '（二）研学感悟（学生工作页）')
      const lines = Math.max(1, Math.min(10, evaluation.reflection.linesPerQuestion ?? 4))
      for (const [index, question] of evaluation.reflection.questions.entries()) {
        blocks.push({ type: 'paragraph', runs: [{ text: `${index + 1}. ${question}`, bold: true }] })
        for (let line = 0; line < lines; line += 1) blocks.push({ type: 'paragraph', text: '_'.repeat(46), line_spacing_pt: 28 })
      }
    }
    if (evaluation.groupReport) {
      section(blocks, `（三）${evaluation.groupReport.title ?? '小课题结题报告'}`)
      const questions = evaluation.groupReport.questions ?? ['课题名称：', '小组成员与分工：', '探究过程与主要发现：', '结论与建议：']
      for (const question of questions) {
        blocks.push({ type: 'paragraph', runs: [{ text: question, bold: true }] })
        blocks.push({ type: 'paragraph', text: '_'.repeat(46), line_spacing_pt: 28 })
      }
    }
    if (evaluation.summary) labeled(blocks, '综合评价说明', evaluation.summary)
  }

  // ---- 九、备注与声明 ----------------------------------------------------------------
  if (manual.appendix && hasContent(manual.appendix)) {
    page(blocks)
    blocks.push({ type: 'heading', level: 1, text: CHAPTER_TITLES.appendix })
    if (manual.appendix.notes?.length) {
      section(blocks, '（一）行程备注')
      blocks.push({ type: 'list', ordered: true, items: manual.appendix.notes })
    }
    if (manual.appendix.disclaimers?.length) {
      section(blocks, '（二）声明')
      blocks.push({ type: 'list', ordered: true, items: manual.appendix.disclaimers })
    }
    if (manual.appendix.contact) labeled(blocks, '联系方式', manual.appendix.contact)
  }

  return {
    properties: {
      title: manual.meta.title,
      ...(manual.meta.organization ? { author: manual.meta.organization } : {}),
      ...(manual.meta.theme ? { subject: manual.meta.theme } : {}),
      keywords: '研学手册,研学实践,课程手册',
    },
    defaults: {
      font: FONT.latin, east_asia_font: options.eastAsiaFont?.trim() || FONT.eastAsia,
      font_size_pt: 12, heading_color: FONT.headingColor, heading_east_asia_font: FONT.headingEastAsia,
      line_spacing_pt: 26, space_after_pt: 2,
    },
    // 公文页边距：左侧留装订位。
    page: { orientation: 'portrait', margins_cm: { top: 2.5, right: 2.4, bottom: 2.5, left: 2.8 } },
    page_numbers: true,
    header_text: `${manual.meta.title}${manual.meta.organization ? `　${manual.meta.organization}` : ''}`,
    blocks,
  }
}

function page(blocks: Block[]): void {
  blocks.push({ type: 'page_break' })
}

/** 公文正文段落：两端对齐继承 Normal，首行缩进 2 字符。 */
function body(text: string): Block {
  return { type: 'paragraph', text, indent_chars: 2 }
}

function centered(text: string, size: number, italic = false): Block {
  return { type: 'paragraph', runs: [{ text, font_size_pt: size, ...(italic ? { italic: true } : {}) }], alignment: 'center' }
}

function section(blocks: Block[], title: string): void {
  blocks.push({ type: 'heading', level: 2, text: title })
}

function labeled(blocks: Block[], label: string, text: string): void {
  blocks.push({ type: 'paragraph', runs: [{ text: `${label}：`, bold: true }, { text }], indent_chars: 2 })
}

function labeledList(blocks: Block[], label: string, items: string[]): void {
  blocks.push({ type: 'paragraph', runs: [{ text: `${label}：`, bold: true }] })
  blocks.push({ type: 'list', ordered: false, items })
}

function bulletText(items: string[] | undefined): string {
  if (!items?.length) return '—'
  return items.join('；')
}

function checklist(blocks: Block[], title: string, items: string[] | undefined, mark: string): void {
  if (!items?.length) return
  section(blocks, title)
  // 清单用独立段落而不是项目符号列表：勾选框本身已经是标记，再套一层圆点会变成「• □ 物品」。
  for (const item of items) blocks.push({ type: 'paragraph', text: `${mark}${item}` })
}

function dailyChapter(blocks: Block[], day: DayPlan, tasks: TaskCard[]): void {
  blocks.push({ type: 'heading', level: 2, text: `${day.day}${day.date ? `｜${day.date}` : ''}${day.theme ? `｜${day.theme}` : ''}` })
  if (day.goal) labeled(blocks, '今日目标', day.goal)
  if (day.segments?.length) {
    const rows: (string | null)[][] = [['时间', '环节', '课程内容', '地点', '负责人']]
    for (const segment of day.segments) rows.push([segment.time, segment.title ?? '', segment.content, segment.place ?? '', segment.lead ?? ''])
    blocks.push({ type: 'table', header: true, rows, font_size_pt: 11, column_widths_cm: [2.2, 2.9, 5.4, 2.6, 2.7] })
  }
  if (day.taskIds?.length) {
    const titles = day.taskIds.map(id => {
      const task = tasks.find(item => item.id === id)
      return task ? `${id} ${task.title}` : id
    })
    labeled(blocks, '关联任务卡', titles.join('；'))
  }
  const evening = day.evening
  if (evening && (evening.content || evening.questions?.length)) {
    blocks.push({ type: 'heading', level: 3, text: evening.title ?? '晚间：研学手册指导' })
    if (evening.content) blocks.push(body(evening.content))
    if (evening.minutes) blocks.push({ type: 'paragraph', runs: [{ text: '建议时长：', bold: true }, { text: `${evening.minutes} 分钟` }] })
    if (evening.questions?.length) blocks.push({ type: 'list', ordered: true, items: evening.questions })
  } else if (day.segments?.length) {
    // 行业标配：每晚都有辅导员指导完成手册的环节，内容模型没写时也要保留。
    blocks.push({ type: 'heading', level: 3, text: '晚间：研学手册指导' })
    blocks.push(body('辅导员组织小组复盘当天观察记录，指导完成手册对应页面，答疑解惑。建议 40 分钟。'))
  }
}

function taskChapter(blocks: Block[], task: TaskCard): void {
  blocks.push({ type: 'heading', level: 2, text: `任务卡 ${task.id}｜${task.title}` })
  if (task.type) labeled(blocks, '任务类型', task.type)
  if (task.question) labeled(blocks, '探究问题', task.question)
  if (task.steps?.length) {
    blocks.push({ type: 'paragraph', runs: [{ text: '完成步骤：', bold: true }] })
    blocks.push({ type: 'list', ordered: true, items: task.steps })
  }
  if (task.deliverable) labeled(blocks, '成果要求', task.deliverable)
  if (task.rubric?.length) {
    blocks.push({ type: 'paragraph', runs: [{ text: '评价量表：', bold: true }] })
    blocks.push({ type: 'table', header: true, font_size_pt: 11, column_widths_cm: [2.6, 13.2], rows: [['等级', '标准'], ...task.rubric.map(row => [row.level, row.criteria])] })
  }
  if (task.note) labeled(blocks, '安全与提示', task.note)
  blocks.push({ type: 'paragraph', text: ' ' })
  blocks.push({ type: 'paragraph', text: '小组记录：____________________________________________　记录人：____________' })
}

function hasContent(value: object): boolean {
  return Object.values(value).some(item => {
    if (item === undefined || item === null) return false
    if (Array.isArray(item)) return item.length > 0
    if (typeof item === 'object') return hasContent(item)
    return String(item).trim().length > 0
  })
}
