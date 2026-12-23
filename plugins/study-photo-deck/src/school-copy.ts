import { rules } from './ppt-rules.ts'

// Local PPT policy derived from the redacted-read principle. The project data
// model has no trusted public-price field here. Do not infer one from budget.
const compact = (s: string) => s.normalize('NFKC').replace(/[\s\u200b-\u200f\ufeff]/g, '')
export function privatePrice(s: string) {
  const value = compact(s)
  return /成本|毛利|净利|利润|返佣|返点|佣金|预算|报价|单价|采购金额|采购费/.test(value) ||
    /(?:拿货|进货|含税|净|差|折扣|渠道|底|进|批发|内部|结算|协议|采购)价|内部.{0,6}(?:金额|价格|费用)|供应商.{0,6}价/.test(value) ||
    /[¥$€]|(?:车费|人民币|人均|每人|收费|价格|费用|RMB|CNY)[:约为含]*\d|[0-9零一二三四五六七八九十百千万两]+(?:万元|元|块钱)|\d+\/(?:人|车|份|天)/i.test(value)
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
