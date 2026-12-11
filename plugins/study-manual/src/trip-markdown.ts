import { existsSync, readFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join, resolve } from 'node:path'
import type { SimpleDoc, SimpleDocSection } from './simple-doc-schema.ts'

/**
 * 团单文件（已过质量门的 Markdown）→ 公文版式文档结构。
 *
 * 为什么存在：同一份文件过去由模型「先交一份 Markdown 过质量门、再手写一份 JSON 去排版」，
 * 两份各写一遍，内容、回执、状态都会对不上。这里让排版直接读已通过检查的那份，只做格式转换，
 * 不改一个字。
 */

export class TripDocumentError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'TripDocumentError'
  }
}

/** 与 study-trip-workflow 的存储目录保持一致：DSH_HOME（缺省 ~/.dsh）下的 study-trips。 */
export function tripDataDir(env: NodeJS.ProcessEnv = process.env): string {
  return resolve(join(env.DSH_HOME ?? join(homedir(), '.dsh'), 'study-trips'))
}

const SAFE_ID = /^[\w-]+$/

/** 读取团单里已保存的某份文件。id 只允许字母数字下划线连字符，防止路径穿越。 */
export function readTripDocument(tripId: string, documentKey: string, dataDir = tripDataDir()): string {
  if (!SAFE_ID.test(tripId) || !SAFE_ID.test(documentKey)) throw new TripDocumentError('团单编号或文件名不合法。')
  const path = join(dataDir, tripId, 'docs', `${documentKey}.md`)
  if (!existsSync(path)) throw new TripDocumentError(`团单 ${tripId} 里还没有「${documentKey}」这份文件。先用 study_trip_submit_document 提交并通过检查，再排版。`)
  return readFileSync(path, 'utf8')
}

const plain = (s: string) => s.replace(/\*\*([^*]+)\*\*/g, '$1').replace(/`([^`]+)`/g, '$1').trim()
const cells = (line: string) => line.trim().replace(/^\||\|$/g, '').split('|').map(c => plain(c))
const isTableRule = (line: string) => /^\s*\|?[\s:|-]+\|[\s:|-]*$/.test(line) && line.includes('-')
const LIST_ITEM = /^\s*([-*+]|\d+[.、)])\s+(.*)$/
/** 章节标题里已有的中文序号，排版会自动重编，要去掉避免「二重编号」。 */
const stripNumber = (heading: string) => plain(heading).replace(/^(?:第[一二三四五六七八九十]+[章节部分]|[一二三四五六七八九十]+[、.．]|\d+[、.．)])\s*/, '')
const isReceipt = (heading: string) => /回执/.test(heading)

interface Block { kind: 'p' | 'ul' | 'ol' | 'table'; text?: string; items?: string[]; rows?: string[][] }

function toBlocks(lines: string[]): Block[] {
  const blocks: Block[] = []
  let i = 0
  while (i < lines.length) {
    const line = lines[i]!
    if (!line.trim() || /^\s*(-{3,}|\*{3,})\s*$/.test(line)) { i++; continue }
    if (line.trim().startsWith('|') && i + 1 < lines.length && isTableRule(lines[i + 1]!)) {
      const rows = [cells(line)]
      i += 2
      while (i < lines.length && lines[i]!.trim().startsWith('|')) rows.push(cells(lines[i++]!))
      const width = rows[0]!.length
      blocks.push({ kind: 'table', rows: rows.map(r => Array.from({ length: width }, (_, n) => r[n] ?? '')) })
      continue
    }
    const first = LIST_ITEM.exec(line)
    if (first) {
      const ordered = /\d/.test(first[1]!)
      const items: string[] = []
      while (i < lines.length) {
        const m = LIST_ITEM.exec(lines[i]!)
        if (!m || /\d/.test(m[1]!) !== ordered) break
        items.push(plain(m[2]!.replace(/^\[( |x|X)\]\s+/, '')))
        i++
      }
      blocks.push({ kind: ordered ? 'ol' : 'ul', items })
      continue
    }
    // 源文件里的每一行各成一段：网页版就是按行断开的（回执的填写栏尤其如此），排版保持一致。
    blocks.push({ kind: 'p', text: plain(line.replace(/^>\s?/, '')) })
    i++
  }
  return blocks
}

function fill(target: { paragraphs?: string[]; lists?: { ordered?: boolean; items: string[] }[]; tables?: { rows: (string | number | null)[][]; header?: boolean }[] }, blocks: Block[]) {
  for (const b of blocks) {
    if (b.kind === 'p') (target.paragraphs ??= []).push(b.text!)
    else if (b.kind === 'table') (target.tables ??= []).push({ rows: b.rows!, header: true })
    else (target.lists ??= []).push({ ordered: b.kind === 'ol', items: b.items! })
  }
}

/**
 * 转换规则：# 为标题；## 为章节（含「回执」的章节转成回执页）；### 及以下并入正文段落；
 * 第一个 ## 之前的文字放进「说明」章节；最后一个章节之后若有「单位 + 日期」两行短文字，不识别为落款。
 */
export function tripMarkdownToSimpleDoc(markdown: string, fallbackTitle = ''): SimpleDoc {
  const lines = String(markdown).replace(/\r\n?/g, '\n').replace(/<!--[\s\S]*?-->/g, '').split('\n')
  let title = ''
  const preamble: string[] = []
  const chapters: { heading: string; lines: string[] }[] = []
  for (const line of lines) {
    const h1 = /^#\s+(.*)$/.exec(line)
    const h2 = /^##\s+(.*)$/.exec(line)
    const deeper = /^#{3,6}\s+(.*)$/.exec(line)
    if (h1 && !title) { title = plain(h1[1]!); continue }
    if (h2) { chapters.push({ heading: plain(h2[1]!), lines: [] }); continue }
    const current = chapters[chapters.length - 1]
    // 三级及以下标题保留为一行短段落，不丢内容。
    const text = deeper ? `**${plain(deeper[1]!)}**` : line
    if (current) current.lines.push(text)
    else preamble.push(text)
  }
  if (!title) title = plain(fallbackTitle)
  if (!title) throw new TripDocumentError('这份文件的 Markdown 没有一级标题（# 标题），无法排版。')

  const sections: SimpleDocSection[] = []
  const pre = toBlocks(preamble)
  if (pre.length) { const s: SimpleDocSection = { heading: '说明' }; fill(s, pre); sections.push(s) }
  let attachment: SimpleDoc['attachment']
  for (const chapter of chapters) {
    const blocks = toBlocks(chapter.lines)
    if (isReceipt(chapter.heading)) {
      const att: NonNullable<SimpleDoc['attachment']> = { title: stripNumber(chapter.heading) }
      const rest: Block[] = []
      for (const b of blocks) {
        // 回执里「姓名：＿＿」这类填写行是签名留白行，其余当说明文字。
        if (b.kind === 'p' && /[：:]\s*[＿_]{2,}|[＿_]{3,}/.test(b.text!)) (att.signatureLines ??= []).push(b.text!)
        else if ((b.kind === 'ul' || b.kind === 'ol') && b.items!.every(it => /[＿_]{2,}/.test(it))) (att.signatureLines ??= []).push(...b.items!)
        else rest.push(b)
      }
      fill(att, rest)
      attachment = att
      continue
    }
    const section: SimpleDocSection = { heading: stripNumber(chapter.heading) || chapter.heading }
    fill(section, blocks)
    // 完全没有内容的章节不补编文字，直接略过（排版要求每章至少有一项内容）。
    if (!section.paragraphs?.length && !section.lists?.length && !section.tables?.length) continue
    sections.push(section)
  }
  if (!sections.length) throw new TripDocumentError('这份文件的 Markdown 没有二级标题（## 章节），无法排版。')
  return { meta: { title }, sections, ...(attachment ? { attachment } : {}) }
}
