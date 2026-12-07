/**
 * 质量门：文件提交时由代码检查，不通过就不落盘。
 *
 * 三层：结构（章节、字数、表格）→ 事实（与团单一致）→ 行业规则（三维目标、反思环节、
 * 师生配比、不编造价格）。每条问题都是用户看得懂的一句话，并说明怎么改。
 */

import { BRIEF_FIELDS } from './catalog.js'

const PLACEHOLDERS = [/lorem ipsum/i, /\bTODO\b/, /XXX+/i, /某某(学校|小学|中学|机构)/, /【[^】]{0,12}(占位|示例|此处)[^】]{0,12}】/]
const PENDING = /待填写|待确认|待补充|待定/

const pad = (n) => String(n).padStart(2, '0')

/** 一个日期在中文文件里可能的写法。 */
export function dateVariants(iso) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(iso ?? '')
  if (!m) return []
  const [, y, mo, d] = m
  const mi = Number(mo), di = Number(d)
  return [`${y}年${mi}月${di}日`, `${y}年${mo}月${d}日`, `${y}-${mo}-${d}`, `${y}/${mi}/${di}`, `${y}.${mi}.${di}`, `${y}.${mo}.${d}`, `${mi}月${di}日`]
}

export function endDate(brief) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(brief.startDate ?? '')
  if (!m || !brief.days) return null
  const date = new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]) + Number(brief.days) - 1))
  return `${date.getUTCFullYear()}-${pad(date.getUTCMonth() + 1)}-${pad(date.getUTCDate())}`
}

function factPresent(field, brief, text) {
  const value = brief[field]
  if (value === undefined || value === null || value === '') return true
  if (field === 'startDate') return dateVariants(value).some((v) => text.includes(v))
  if (field === 'headcount' || field === 'days') return new RegExp(`(^|[^\\d])${value}([^\\d]|$)`).test(text)
  return text.includes(String(value))
}

const EXTRA = {
  table: (text) => /^\s*\|.+\|\s*$/m.test(text) && /^\s*\|[\s:|-]+\|\s*$/m.test(text)
    ? null : '需要用表格呈现（Markdown 表格）。',
  threeGoals: (text) => [/知识/, /能力|方法|过程/, /情感|态度|价值/].every((re) => re.test(text))
    ? null : '课程目标要写成三个维度：知识、能力（过程与方法）、情感态度价值观。',
  reflection: (text) => /反思|复盘|分享|成果展示|总结交流/.test(text)
    ? null : '缺少反思或成果产出环节。只有体验没有反思，会被认为是旅游而不是研学。',
  staffRatio: (text) => /\d+\s*[:：比]\s*\d+|每\s*\d+\s*名?学生|师生比|配比/.test(text)
    ? null : '没有写明师生（工作人员）配比。',
  travelTimeSource: (text) => /地图|待核实/.test(text)
    ? null : '行程表要写明车程数据的来源：用地图工具查到的写「地图查询」，查不到的写「车程待核实」。不能只写一个凭印象估的时间。',
  noInventedPrice: (text) => /[¥￥]\s*\d|\d+(\.\d+)?\s*元/.test(text)
    ? '报价单里出现了具体金额。单价和合计必须由用户按真实供应商价格填写，请改成「待填写」。' : null,
}

/**
 * 检查一份文件。
 * @returns {{ ok: boolean, issues: string[], warnings: string[], stats: { chars: number } }}
 */
export function checkDocument(doc, brief, markdown) {
  const text = String(markdown ?? '')
  const compact = text.replace(/\s+/g, '')
  const issues = []
  const warnings = []

  if (doc.minChars && compact.length < doc.minChars) {
    issues.push(`内容太短（${compact.length} 字），这类文件至少要 ${doc.minChars} 字才写得清楚。`)
  }
  for (const group of doc.sections ?? []) {
    if (!group.some((word) => text.includes(word))) issues.push(`缺少「${group[0]}」相关内容。`)
  }
  for (const field of doc.facts ?? []) {
    if (!factPresent(field, brief, text)) issues.push(`正文里没有出现团单上的「${BRIEF_FIELDS[field]?.label ?? field}」：${brief[field]}。请原样使用团单信息。`)
  }
  for (const re of PLACEHOLDERS) {
    const hit = re.exec(text)
    if (hit) issues.push(`出现了占位内容「${hit[0]}」，请换成真实信息或删除。`)
  }
  if (!doc.allowPending && PENDING.test(text)) {
    issues.push('文件里还有「待确认/待填写」的内容。请先向用户确认这些信息，或在团单里补全后再提交。')
  }
  for (const name of doc.extra ?? []) {
    const problem = EXTRA[name]?.(text)
    if (problem) issues.push(problem)
  }

  // 日期越界只提醒不拦截：正文可能引用政策文件发布日期等。
  const end = endDate(brief)
  if (brief.startDate && end) {
    const year = brief.startDate.slice(0, 4)
    for (const m of text.matchAll(new RegExp(`${year}年(\\d{1,2})月(\\d{1,2})日`, 'g'))) {
      const iso = `${year}-${pad(m[1])}-${pad(m[2])}`
      if (iso < brief.startDate || iso > end) { warnings.push(`正文出现了活动日期范围之外的日期：${m[0]}，请核对。`); break }
    }
  }
  if (doc.allowPending && PENDING.test(text)) warnings.push('文件里有「待填写/待确认」项，交付前需要用户补全。')

  return { ok: issues.length === 0, issues, warnings, stats: { chars: compact.length } }
}
