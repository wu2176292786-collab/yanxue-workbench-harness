/**
 * 排版引擎的输入契约，以及两种数据源（手册 / 策划数据）共用的 markdown 拼装零件。
 *
 * 引擎吃的是「章节 markdown」，所以两种数据源都只需要把自己翻译成这种中间形态：
 *   · `### 标题` 会被排成小标题；
 *   · 普通行会被排成要点，超长自动按标点拆段、分页；
 *   · `|表格|` 会被排成原生表格页。
 *
 * 两条硬规矩（两种数据源都适用）：
 *   ① 引擎一旦在某一节里发现表格，就只把前两条要点当导语，其余要点会被压到页面底部的小框里。
 *      所以「有表格的节」和「有要点的节」必须分开建，一节只放一种。
 *   ② 没有数据就不写。封面信息卡、人数、金额都只来自真实存在的字段，
 *      缺了就少一项，不填「待定」「0 人」这类占位。
 */

export interface DeckSection {
  title: string
  content: string
}

export interface DeckSource {
  title: string
  name: string
  theme: string
  destination?: string
  coverTagline?: string
  coverFacts: Array<[string, string]>
  orgName?: string
  contactPhone?: string
  sections: DeckSection[]
  warnings: string[]
}

/** 目录页最多列出的章节数（排版引擎的版式上限，横版 10、竖版 8）。 */
export const TOC_LIMIT = {
  landscape_16_9: 10,
  portrait_a4: 8,
  portrait_a5: 8,
} as const

export function heading(text: string): string {
  return `### ${text}`
}

export function bullet(text: string): string {
  return `- ${text.replace(/\s*\n\s*/g, ' ').trim()}`
}

/** 表格单元格里的竖线和换行会破坏 markdown 表格，先归一化。 */
export function cell(value: string | undefined): string {
  return (value ?? '').replace(/\|/g, '／').replace(/\s*\n\s*/g, ' ').trim()
}

export function table(header: string[], rows: string[][]): string {
  const lines = [`| ${header.map(cell).join(' | ')} |`, `| ${header.map(() => '---').join(' | ')} |`]
  for (const row of rows) lines.push(`| ${row.map(cell).join(' | ')} |`)
  return lines.join('\n')
}

export function section(title: string, blocks: Array<string | null | undefined>): DeckSection | null {
  const content = blocks.filter((block): block is string => Boolean(block && block.trim())).join('\n')
  return content.trim() ? { title, content } : null
}

export function group(title: string, items: string[] | undefined): string[] {
  if (!items?.length) return []
  return [heading(title), ...items.map(bullet)]
}

/**
 * 分 → 「1234.50」形式的元（纯字符串运算，不经过浮点）。
 * 与 backend/study 的 `yuan` 同口径；不在这里 import 后端源码，避免把两个包的依赖绑死。
 */
export function yuan(minor: number): string {
  const sign = minor < 0 ? '-' : ''
  const abs = Math.abs(minor)
  return `${sign}${Math.trunc(abs / 100)}.${String(abs % 100).padStart(2, '0')}`
}

/** 千分之一数量 → 去掉多余 0 的十进制文本。 */
export function quantityText(quantityMilli: number): string {
  const whole = Math.trunc(quantityMilli / 1000)
  const fraction = String(quantityMilli % 1000).padStart(3, '0').replace(/0+$/, '')
  return fraction ? `${whole}.${fraction}` : String(whole)
}
