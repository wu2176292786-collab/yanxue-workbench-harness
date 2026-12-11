/**
 * 质量门：文件提交时由代码检查，不通过就不落盘。
 *
 * 三层：结构（章节、字数、表格）→ 事实（与团单一致）→ 行业规则（三维目标、反思环节、
 * 师生配比、不编造价格）。每条问题都是用户看得懂的一句话，并说明怎么改。
 */

import { BRIEF_FIELDS } from './catalog.js'

const PLACEHOLDERS = [
  [/lorem ipsum/i, 'Lorem ipsum（不限大小写）'],
  [/\bTODO\b/, '独立的 TODO'],
  [/XXX+/i, '连续三个及以上的 X（不限大小写）'],
  [/某某(学校|小学|中学|机构)/, '某某学校、小学、中学或机构'],
  [/【[^】]{0,12}(占位|示例|此处)[^】]{0,12}】/, '【】内含“占位”“示例”或“此处”的短注'],
]
const pendingWords = ['待填写', '待确认', '待补充', '待定']
const PENDING = new RegExp(pendingWords.join('|'))

const pad = (n) => String(n).padStart(2, '0')

/** 一个日期在中文文件里可能的写法。 */
export function dateVariants(iso) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(iso ?? '')
  if (!m) return []
  const [, y, mo, d] = m
  const mi = Number(mo), di = Number(d)
  return [`${y}年${mi}月${di}日`, `${y}年${mo}月${d}日`, `${y} 年 ${mi} 月 ${di} 日`, `${y}-${mo}-${d}`, `${y}/${mi}/${di}`, `${y}.${mi}.${di}`, `${y}.${mo}.${d}`, `${mi}月${di}日`]
}

export function endDate(brief) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(brief.startDate ?? '')
  if (!m || !brief.days) return null
  const date = new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]) + Number(brief.days) - 1))
  return `${date.getUTCFullYear()}-${pad(date.getUTCMonth() + 1)}-${pad(date.getUTCDate())}`
}

function factPresent(field, brief, text, compact) {
  const value = brief[field]
  if (value === undefined || value === null || value === '') return true
  if (field === 'startDate') {
    return dateVariants(value).some(variant => {
      const date = variant.replace(/\s+/g, '')
      // A standalone month/day is accepted, but never as the tail of another year or month.
      if (/^\d{1,2}月/.test(date)) return new RegExp(`(?<![年\\d])${date}`).test(compact)
      return compact.includes(date)
    })
  }
  if (field === 'headcount' || field === 'days') return new RegExp(`(^|[^\\d])${value}([^\\d]|$)`).test(text)
  const main = String(value).split(/[（(]/, 1)[0].replace(/\s+/g, '')
  if (main && compact.includes(main)) return true
  // Only accept a whole, explicitly delimited phrase. Never guess a school from a shared suffix.
  return main.split(/[：:—·]/).some(part => part.length >= 4 && compact.includes(part))
}

const EXTRA = {
  table: { matches: text => /^\s*\|.+\|\s*$/m.test(text) && /^\s*\|[\s:|-]+\|\s*$/m.test(text), rule: '需要用表格呈现（Markdown 表格）。' },
  threeGoals: { matches: text => [/知识/, /能力|方法|过程/, /情感|态度|价值/].every((re) => re.test(text)), rule: '课程目标要写成三个维度：知识、能力（过程与方法）、情感态度价值观。' },
  reflection: { matches: text => /反思|复盘|分享|成果展示|总结交流/.test(text), rule: '写出反思或成果产出环节，使用“反思、复盘、分享、成果展示、总结交流”之一。' },
  staffRatio: { matches: text => /\d+\s*[:：比]\s*\d+|每\s*\d+\s*名?学生|师生比|配比/.test(text), rule: '写明师生（工作人员）配比，例如 1:10。' },
  travelTimeSource: { matches: text => /地图|待核实/.test(text), rule: '行程表要写明车程数据的来源：用地图工具查到的写「地图查询」，查不到的写「车程待核实」。不能只写一个凭印象估的时间。' },
  noInventedPrice: { matches: text => !/[¥￥]\s*\d|\d+(\.\d+)?\s*元/.test(text), rule: '报价单禁止出现具体金额。单价和合计必须由用户按真实供应商价格填写，请改成「待填写」。' },
}

export function documentRules(doc) {
  if (doc.external) return [doc.brief]
  return [
    `正文去空白后至少 ${doc.minChars} 字，注释与链接定义不计入检查。`,
    ...(doc.sections ?? []).map(group => `正文至少出现其一：${group.join('、')}。`),
    `请原样使用团单事实：${(doc.facts ?? []).map(key => BRIEF_FIELDS[key].label).join('、')}。名称可用括号前主名，复合名称可用冒号、破折号或间隔号分开的至少四字完整片段。日期可用中文写法，空格不影响识别。`,
    `禁止使用占位内容：${PLACEHOLDERS.map(([, label]) => label).join('、')}。`,
    `${doc.allowPending ? '交付前须补全' : '禁止出现'}：${pendingWords.join('、')}。`,
    ...(doc.extra ?? []).map(name => EXTRA[name].rule),
    '活动日期范围以外的日期会提醒核对。',
  ]
}

/**
 * 检查一份文件。
 * @returns {{ ok: boolean, issues: string[], warnings: string[], stats: { chars: number } }}
 */
export function checkDocument(doc, brief, markdown) {
  const text = String(markdown ?? '')
    .replace(/<!--[\s\S]*?(?:-->|$)/g, '')
    .replace(/^[ \t]{0,3}\[(?:\\.|[^\]\\\r\n])+\]:[ \t]*\S[^\r\n]*$/gm, '')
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
    if (!factPresent(field, brief, text, compact)) issues.push(`正文里没有出现团单上的「${BRIEF_FIELDS[field]?.label ?? field}」：${brief[field]}。请原样使用团单信息。`)
  }
  // 需要用户审核的文件，标题不能自称「定稿/终稿」：状态由系统和用户决定，不是模型自己宣布的。
  if (doc.review) {
    const title = /^[ \t]{0,3}#[ \t]+(.+)$/m.exec(text)?.[1] ?? ''
    const claim = /定稿|终稿|最终版|正式版/.exec(title)
    if (claim) issues.push(`标题里写了「${claim[0]}」，但这份文件还要用户本人审核，现在只是草稿。请把标题里的「${claim[0]}」去掉，定稿由用户审核通过后由系统标记。`)
  }
  for (const [re] of PLACEHOLDERS) {
    const hit = re.exec(text)
    if (hit) issues.push(`出现了占位内容「${hit[0]}」，请换成真实信息或删除。`)
  }
  if (!doc.allowPending && PENDING.test(text)) {
    issues.push('文件里还有「待确认/待填写」的内容。请先向用户确认这些信息，或在团单里补全后再提交。')
  }
  for (const name of doc.extra ?? []) {
    const { matches, rule } = EXTRA[name]
    if (!matches(text)) issues.push(rule)
  }

  // 日期越界只提醒不拦截：正文可能引用政策文件发布日期等。
  const end = endDate(brief)
  if (brief.startDate && end) {
    const year = brief.startDate.slice(0, 4)
    for (const m of compact.matchAll(new RegExp(`${year}年(\\d{1,2})月(\\d{1,2})日`, 'g'))) {
      const iso = `${year}-${pad(m[1])}-${pad(m[2])}`
      if (iso < brief.startDate || iso > end) { warnings.push(`正文出现了活动日期范围之外的日期：${m[0]}，请核对。`); break }
    }
  }
  if (doc.allowPending && PENDING.test(text)) warnings.push('文件里有「待填写/待确认」项，交付前需要用户补全。')

  return { ok: issues.length === 0, issues, warnings, stats: { chars: compact.length } }
}
