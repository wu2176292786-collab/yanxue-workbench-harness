/**
 * 通用公文文档 → Office spec 的映射层。
 *
 * 版式目标是「学校教务处印发的正式文件」：标题黑体居中、正文仿宋/宋体
 * 首行缩进、章节一二三黑体、落款右对齐、回执附裁剪线另起一页。
 * 没有封面、没有目录——通知不是书。
 */
import { chineseOrdinal, type SimpleDoc, type SimpleDocSection } from './simple-doc-schema.ts'
import { CONTENT_WIDTH_CM, FONT, type Block, type OfficeSpec } from './render-spec.ts'

function tableBlock(table: { rows: (string | number | null)[][]; header?: boolean; column_widths_cm?: number[] }): Block {
  const columns = Array.isArray(table.rows[0]) ? table.rows[0].length : 1
  return {
    type: 'table',
    rows: table.rows,
    header: table.header ?? true,
    font_size_pt: 11,
    column_widths_cm: table.column_widths_cm ?? Array.from({ length: columns }, () => Math.round((CONTENT_WIDTH_CM / columns) * 10) / 10),
  }
}

function sectionBlocks(blocks: Block[], section: SimpleDocSection, index: number): void {
  const heading = section.heading.replace(/^\s*[一二三四五六七八九十百]+、\s*/u, '')
  blocks.push({ type: 'heading', level: 2, text: `${chineseOrdinal(index)}、${heading}` })
  for (const paragraph of section.paragraphs ?? []) {
    blocks.push({ type: 'paragraph', text: paragraph, indent_chars: 2 })
  }
  for (const list of section.lists ?? []) {
    if (list.ordered) {
      blocks.push({ type: 'list', ordered: true, items: list.items })
    } else {
      for (const item of list.items) blocks.push({ type: 'paragraph', text: item, indent_chars: 2 })
    }
  }
  for (const table of section.tables ?? []) {
    blocks.push(tableBlock(table))
  }
}

function receiptLines(lines: string[] = []): string[] {
  return lines.flatMap(line => line.split(/\r?\n/)).filter(line => line.trim() && !/^[\s＿_]+$/.test(line))
}

export function buildSimpleOfficeSpec(doc: SimpleDoc, options: { eastAsiaFont?: string } = {}): OfficeSpec {
  const blocks: Block[] = []

  // ---- 文件头：标题黑体居中 + 可选副标题 --------------------------------
  blocks.push({ type: 'paragraph', text: ' ' })
  blocks.push({ type: 'title', text: doc.meta.title, alignment: 'center' })
  if (doc.meta.subtitle) {
    blocks.push({ type: 'paragraph', runs: [{ text: doc.meta.subtitle, font_size_pt: 14 }], alignment: 'center' })
  }
  if (doc.meta.organization || doc.meta.date) {
    const line = [doc.meta.organization, doc.meta.date].filter(Boolean).join('　')
    blocks.push({ type: 'paragraph', runs: [{ text: line, font_size_pt: 12, color: '595959' }], alignment: 'center' })
  }
  blocks.push({ type: 'paragraph', text: ' ' })

  // ---- 正文章节 ----------------------------------------------------------
  doc.sections.forEach((section, index) => sectionBlocks(blocks, section, index + 1))

  // ---- 落款（右对齐，公文格式） ------------------------------------------
  if (doc.signoff?.length) {
    blocks.push({ type: 'paragraph', text: ' ' })
    for (const line of doc.signoff) {
      blocks.push({ type: 'paragraph', text: line, alignment: 'right' })
    }
  }

  // ---- 回执/附件：另起一页，顶部裁剪线 -----------------------------------
  if (doc.attachment) {
    blocks.push({ type: 'page_break' })
    blocks.push({ type: 'paragraph', runs: [{ text: '— — — — — — — — 沿此线裁剪 — — — — — — — —', font_size_pt: 10.5, color: '8C8C8C' }], alignment: 'center' })
    blocks.push({ type: 'paragraph', text: ' ' })
    blocks.push({ type: 'heading', level: 1, text: doc.attachment.title, alignment: 'center' })
    for (const paragraph of receiptLines(doc.attachment.paragraphs)) {
      blocks.push({ type: 'paragraph', text: paragraph, indent_chars: 2 })
    }
    for (const table of doc.attachment.tables ?? []) {
      blocks.push(tableBlock(table))
    }
    blocks.push({ type: 'paragraph', text: ' ' })
    for (const line of receiptLines(doc.attachment.signatureLines)) {
      blocks.push({ type: 'paragraph', text: line.replace(/[＿_]{4,}/g, '＿＿＿').replace(/　{2,}/g, '　'), line_spacing_pt: 32 })
    }
  }

  return {
    properties: {
      title: doc.meta.title,
      ...(doc.meta.organization ? { author: doc.meta.organization } : {}),
      keywords: '研学,通知,文件',
    },
    defaults: {
      font: FONT.latin,
      east_asia_font: options.eastAsiaFont?.trim() || FONT.eastAsia,
      font_size_pt: 14,
      heading_color: FONT.headingColor,
      heading_east_asia_font: FONT.headingEastAsia,
      line_spacing_pt: 28,
      space_after_pt: 2,
    },
    page: { orientation: 'portrait', margins_cm: { top: 2.5, right: 2.6, bottom: 2.5, left: 2.8 } },
    page_numbers: true,
    blocks,
  }
}
