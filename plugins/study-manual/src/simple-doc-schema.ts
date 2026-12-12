import { documentShape, normalizeArrays } from './array-shape.ts'
import { repairTruncatedJson } from './json-repair.ts'

/**
 * 通用公文文档（行前通知、安全预案、告家长书等）的结构 schema 与校验。
 *
 * 与研学手册十章骨架分离：通知/预案不是手册，没有封面、目录、任务卡。
 * 它们是国内机构印发的单件文件——标题居中、章节一二三、落款右对齐、
 * 可能附回执。结构刻意扁平，模型不需要学层级嵌套。
 */

export interface SimpleDocSection {
  /** 章节标题，不带编号——渲染层自动加「一、二、三」。 */
  heading: string
  /** 正文段落，每段自动首行缩进 2 字符。 */
  paragraphs?: string[]
  /** 列表。ordered 为数字编号，否则为圆点。 */
  lists?: { ordered?: boolean; items: string[] }[]
  /** 表格。宽度缺省时按内容区均分；需要控制比例时用 column_widths_cm（合计不超过 15.8）。 */
  tables?: { rows: (string | number | null)[][]; header?: boolean; column_widths_cm?: number[] }[]
}

export interface SimpleDoc {
  meta: {
    title: string
    /** 副标题/适用对象一行，如「六年级全体师生及家长」。 */
    subtitle?: string
    organization?: string
    /** 印发日期，如「2027 年 5 月 8 日」。 */
    date?: string
  }
  sections: SimpleDocSection[]
  /** 落款行，右对齐，如 ['合肥市南门小学', '2027 年 5 月 8 日']。 */
  signoff?: string[]
  /** 回执/附件页：另起一页，附裁剪线。 */
  attachment?: {
    title: string
    paragraphs?: string[]
    tables?: { rows: (string | number | null)[][]; header?: boolean; column_widths_cm?: number[] }[]
    /** 签名留白行，如「家长签名：＿＿＿＿＿＿　联系电话：＿＿＿＿＿＿」。 */
    signatureLines?: string[]
  }
}

export class SimpleDocValidationError extends Error {
  readonly issues: string[]
  constructor(issues: string[]) {
    super(`文档结构校验未通过：${issues.join('；')}`)
    this.name = 'SimpleDocValidationError'
    this.issues = issues
  }
}

const MAX_TITLE = 80
const MAX_SECTIONS = 40
const MAX_PARAGRAPHS = 30
const MAX_ITEMS = 40
const MAX_ROWS = 200
const MAX_TEXT = 4000

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function text(value: unknown): string {
  return typeof value === 'string' ? value.trim() : ''
}

function checkTable(table: unknown, label: string, issues: string[]): void {
  if (!isPlainObject(table)) { issues.push(`${label} 应为对象`); return }
  const rows = table.rows
  if (!Array.isArray(rows) || !rows.length) { issues.push(`${label}.rows 应为非空数组`); return }
  if (rows.length > MAX_ROWS) issues.push(`${label}.rows 超过 ${MAX_ROWS} 行`)
  const width = Array.isArray(rows[0]) ? rows[0].length : 0
  if (!width) { issues.push(`${label}.rows 第一行应为非空数组`); return }
  rows.forEach((row, index) => {
    if (!Array.isArray(row) || row.length !== width) issues.push(`${label}.rows 第 ${index + 1} 行单元格数与第一行不一致`)
    else row.forEach(cell => {
      if (cell !== null && typeof cell !== 'string' && typeof cell !== 'number') issues.push(`${label} 单元格只能是文字或数字`)
      if (typeof cell === 'string' && cell.length > MAX_TEXT) issues.push(`${label} 存在超过 ${MAX_TEXT} 字的单元格`)
    })
  })
  const widths = table.column_widths_cm
  if (widths !== undefined) {
    if (!Array.isArray(widths) || widths.length !== width) issues.push(`${label}.column_widths_cm 数量应与列数一致`)
    else {
      const total = widths.reduce((sum: number, w) => sum + (typeof w === 'number' ? w : 0), 0)
      if (total > 16.2) issues.push(`${label}.column_widths_cm 合计 ${total.toFixed(1)}cm 超出正文宽度（上限 15.8cm）`)
    }
  }
}

/** 校验并归一化。模型常犯的错误（字符串化、包外层、章节缺标题）给出可操作的报错。 */
export function validateSimpleDoc(input: unknown): { doc: SimpleDoc; warnings: string[] } {
  const warnings: string[] = []
  const issues: string[] = []
  let raw: unknown = input
  if (typeof raw === 'string') {
    try { raw = JSON.parse(raw) } catch {
      // 与手册同一根因：尾部缺收尾括号/被截断时内容完好，先修复再退回原文案。
      const repaired = repairTruncatedJson(raw as string)
      if (!repaired) throw new SimpleDocValidationError(['参数被截断或不是合法 JSON，这次调用没有执行。请把文档内容精简后，重新提交一次完整的工具调用（减少章节或缩短正文）。不要拆成多次调用，每次调用都会生成一份独立文件。'])
      raw = repaired.value
      warnings.push(
        `文档 JSON 尾部不完整（末尾缺收尾括号或被截断），已按最后一个完整部分补齐生成` +
        `${repaired.droppedChars > 0 ? `，尾部 ${repaired.droppedChars} 个未完成字符被丢弃` : ''}。请检查最后几节内容是否完整。`,
      )
    }
  }
  if (!isPlainObject(raw)) throw new SimpleDocValidationError(['文档参数必须是 JSON 对象'])
  let value: Record<string, any> = raw
  // 常见错误：多包一层 document/manual/doc——自动解开并提醒，不直接打回。
  for (const wrapper of ['document', 'doc', 'notice']) {
    if (isPlainObject(value[wrapper]) && Object.keys(value).length <= 2) {
      value = value[wrapper] as Record<string, any>
      warnings.push(`检测到内容被多包了一层 ${wrapper}，已自动解开；顶层直接就是 meta 与 sections，不要再套。`)
    }
  }

  value = normalizeArrays(value, documentShape) as Record<string, any>
  for (const key of Object.keys(value)) {
    if (['meta', 'sections', 'attachment', 'signoff'].includes(key)) continue
    const location = ['title', 'subtitle', 'organization', 'date'].includes(key) ? `meta.${key}`
      : ['heading', 'paragraphs', 'lists', 'tables'].includes(key) ? `sections[].${key}`
      : key === 'signatureLines' ? 'attachment.signatureLines' : 'sections[]，用 heading 写章名、paragraphs 写内容'
    warnings.push(`忽略了未知顶层字段 ${key}，请将其内容放入 ${location}。`)
  }
  const meta = value.meta
  if (!isPlainObject(meta)) issues.push('缺少 meta 对象（至少要有 meta.title）')
  else if (!text(meta.title)) issues.push('meta.title 必填且非空')
  else if (text(meta.title).length > MAX_TITLE) issues.push(`meta.title 超过 ${MAX_TITLE} 字`)

  const sections = value.sections
  if (!Array.isArray(sections) || !sections.length) {
    issues.push('sections 应为非空数组——按「一、二、三」的顺序各放一个章节对象 {heading, paragraphs/lists/tables}')
  } else {
    if (sections.length > MAX_SECTIONS) issues.push(`sections 超过 ${MAX_SECTIONS} 个——通知/预案类文件通常 4-8 个章节`)
    sections.forEach((section, index) => {
      const label = `sections[${index + 1}]`
      if (!isPlainObject(section)) { issues.push(`${label} 应为对象`); return }
      if (!text(section.heading)) issues.push(`${label}.heading 必填（章节标题，不要带编号，编号由排版自动加）`)
      const paragraphs = section.paragraphs
      if (paragraphs !== undefined) {
        if (!Array.isArray(paragraphs)) issues.push(`${label}.paragraphs 应为字符串数组`)
        else {
          if (paragraphs.length > MAX_PARAGRAPHS) issues.push(`${label}.paragraphs 超过 ${MAX_PARAGRAPHS} 段`)
          paragraphs.forEach(p => {
            if (typeof p !== 'string' || !p.trim()) issues.push(`${label}.paragraphs 存在空段或非字符串`)
            else if (p.length > MAX_TEXT) issues.push(`${label}.paragraphs 存在超过 ${MAX_TEXT} 字的长段（应拆段）`)
          })
        }
      }
      const lists = section.lists
      if (lists !== undefined) {
        if (!Array.isArray(lists)) issues.push(`${label}.lists 应为数组`)
        else lists.forEach((list, listIndex) => {
          if (!isPlainObject(list) || !Array.isArray(list.items) || !list.items.length) issues.push(`${label}.lists[${listIndex + 1}] 需要非空 items 数组`)
          else if (list.items.some(item => typeof item !== 'string' || !item.trim())) issues.push(`${label} 的列表项应为非空文字`)
          else if (list.items.length > MAX_ITEMS) issues.push(`${label}.lists[${listIndex + 1}].items 超过 ${MAX_ITEMS} 条`)
        })
      }
      const tables = section.tables
      if (tables !== undefined) {
        if (!Array.isArray(tables)) issues.push(`${label}.tables 应为数组`)
        else tables.forEach((table, tableIndex) => checkTable(table, `${label}.tables[${tableIndex + 1}]`, issues))
      }
      if (!(Array.isArray(paragraphs) && paragraphs.length) && !(Array.isArray(lists) && lists.length) && !(Array.isArray(tables) && tables.length)) {
        issues.push(`${label} 没有任何内容（paragraphs/lists/tables 至少一个非空）`)
      }
    })
  }

  const signoff = value.signoff
  if (signoff !== undefined && (!Array.isArray(signoff) || signoff.some(line => typeof line !== 'string'))) {
    issues.push('signoff 应为字符串数组（落款行，如单位名、日期）')
  }

  const attachment = value.attachment
  if (attachment !== undefined) {
    if (!isPlainObject(attachment)) issues.push('attachment 应为对象')
    else {
      if (!text(attachment.title)) issues.push('attachment.title 必填（如「行前通知回执」）')
      for (const field of ['paragraphs', 'signatureLines']) {
        const lines = attachment[field]
        if (lines !== undefined && (!Array.isArray(lines) || lines.some(line => typeof line !== 'string'))) issues.push('回执的段落与签名行应为文字')
      }
      if (attachment.tables !== undefined) {
        if (!Array.isArray(attachment.tables)) issues.push('attachment.tables 应为数组')
        else attachment.tables.forEach((table, index) => checkTable(table, `attachment.tables[${index + 1}]`, issues))
      }
    }
  }

  if (issues.length) throw new SimpleDocValidationError([...issues, ...warnings])
  return { doc: value as unknown as SimpleDoc, warnings }
}

/** 章节自动编号用的一二三…（支持到 20，超出回退阿拉伯数字）。 */
export function chineseOrdinal(index: number): string {
  const digits = ['一', '二', '三', '四', '五', '六', '七', '八', '九', '十']
  if (index <= 10) return digits[index - 1]!
  if (index < 20) return `十${digits[index - 11]}`
  if (index === 20) return '二十'
  return String(index)
}
