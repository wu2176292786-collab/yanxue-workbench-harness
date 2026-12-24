import { rules } from './ppt-rules.ts'

// Local PPT policy derived from the redacted-read principle. The project data
// model has no trusted public-price field here. Do not infer one from budget.
const compact = (s: string) => s.normalize('NFKC').replace(/[\s\u200b-\u200f\ufeff]/g, '')
// Match business terms and money on the entire field first. An activity
// quantity or a word boundary must never whitelist the rest of a sentence.
export function priceReason(text: string) {
  const value = compact(text)
  if (/毛利|净利|利润|返佣|返点|佣金|预算|报价|单价|采购金额|采购费/.test(value) ||
      /(?:拿货|进货|含税|净|差|折扣|渠道|底|进|批发|内部|结算|协议|采购)价|内部.{0,6}(?:金额|价格|费用)|供应商.{0,6}价/.test(value)) {
    return '内部经营信息'
  }
  // “完成 / 本次” crosses a word boundary. Keep every other 成本, even
  // another occurrence in the very same field.
  const prose = value.replace(/完成本(?=次|组|页|节|课|轮|项|单元|阶段)/g, '完成这')
  if (prose.includes('成本')) return '内部经营信息'
  if (/[¥$€]|[0-9零一二三四五六七八九十百千万两]+(?:万元|元|块钱)|\d+\/(?:人|车|份|天)/i.test(value) ||
      /(?:车费|人民币|收费|价格|费用|RMB|CNY|采购|供应商|结算|另收|另付)[:约为含]*\d/i.test(value)) {
    return '金额或计价单位'
  }

  // Only clearly counted items/time qualify. Ambiguous amounts, decimal
  // prices, money context and additional bare numbers still require review.
  const perPerson = /(?:人均|每人)[:约为含]*\d/
  if (prose === value && !perPerson.test(value)) return null
  const rest = prose.replace(/(?:人均|每人)[:约为含]*\d+(?:分钟|小时|秒|次|份|张|支|本|瓶|个|项|条|页|册|套|种|组|幅|件|只|枚|台|双|袋|根|把|段|道|处)/g, '')
  // Host prompts combine day, time, numbered activity and description.
  // Allow those identifiers without discarding an unrelated bare amount.
  const unclassified = rest
    .replace(/\b(?:[01]?\d|2[0-3]):[0-5]\d\b/g, '')
    .replace(/(?:环节|任务|活动|观察点?|站点|小组|课程|实验|步骤)\d{1,2}(?![\d.])/g, '')
    .replace(/\d+(?:名|人|位|组|次|分钟|小时|天|年级|页|项|条|张|份|种)/g, '')
  const financial = /(?<!评)价|费|款|币|钱|返现|收取|另收|另付|支付|补贴|补助|采购|供应商|结算|总计|合计|人民币|RMB|CNY/i
  if (perPerson.test(rest) || financial.test(value) || /\d/.test(unclassified)) {
    return '疑似金额，请核对数字和单位'
  }
  return null
}

export function privatePrice(s: string) {
  return priceReason(s) !== null
}

// Remove the entire fragment, not just the label in front of a price.
export function schoolText(text: string): string {
  return text.split(/[\n；;。]/).flatMap(line => {
    if (!privatePrice(line)) return [line]
    // Keep unrelated instructions such as the intended audience.
    return line.split('，').filter(part => !privatePrice(part) && !/\d/.test(part))
  }).join('\n').trim()
}

export class ReviewError extends Error {
  status = 422
  rule: typeof rules.facts | typeof rules.privacy
  constructor(message: string, rule: ReviewError['rule'] = rules.facts) {
    super(message)
    this.rule = rule
  }
}

export type Stop = { day: number; time: string; title: string; detail: string }
export type Facts = { students?: number; stops: Stop[] }
function field(value: unknown) {
  return typeof value === 'string' ? value.trim().replace(/[\r\n|]/g, ' ') : ''
}
export function validateFacts(input: unknown): Facts {
  if (!input || typeof input !== 'object') throw new ReviewError('请重新读取项目资料。')
  const { students, stops } = input as Facts
  if (students != null && (!Number.isSafeInteger(students) || students <= 0)) {
    throw new ReviewError('请在项目需求中填写正确的学生人数。')
  }
  if (!Array.isArray(stops)) throw new ReviewError('请重新读取项目行程。')
  const rows = stops.map((s, i) => {
    if (!s || !Number.isSafeInteger(s.day) || s.day < 1 || !field(s.title)) {
      throw new ReviewError('请核对第 ' + (i + 1) + ' 条行程的天数和标题。')
    }
    const row = { day: s.day, time: field(s.time), title: field(s.title), detail: field(s.detail) }
    if (privatePrice(row.title) || privatePrice(row.time) || privatePrice(row.detail)) {
      throw new ReviewError('第 ' + (i + 1) + ' 条行程含价格信息，请从公开行程中移除。', rules.privacy)
    }
    return row
  })
  return { students: students ?? undefined, stops: rows }
}

export function projectFacts(snap: any): Facts {
  const raw = snap.requirements?.students
  const count = raw && typeof raw === 'object' ? raw.value : raw
  if (count != null && count !== '' && !/^\d+$/.test(String(count).trim())) {
    throw new ReviewError('请核对项目中的学生人数。')
  }
  const items = snap.itinerary ?? []
  if (!Array.isArray(items)) throw new ReviewError('项目行程格式已变化，请重新读取。')
  const stops = items.map((it: any) => ({
    day: Number(it.day ?? 1), time: [field(it.startAt), field(it.endAt)].filter(Boolean).join('–'),
    title: field(it.title), detail: [field(it.location), field(it.activity)].filter(Boolean).join(' · '),
  }))
  const facts = validateFacts({ students: count == null || count === '' ? undefined : Number(count), stops })
  facts.stops.sort((a, b) => a.day - b.day || a.time.localeCompare(b.time))
  return facts
}
