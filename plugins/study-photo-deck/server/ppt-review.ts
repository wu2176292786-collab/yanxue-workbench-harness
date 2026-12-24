import { priceReason, ReviewError, type Facts, type Stop } from '../src/school-copy.ts'
import { rules } from '../src/ppt-rules.ts'
import type { GeneratedContent } from './content-gen.ts'
import type { SlideSpec } from '../src/deck-builder.ts'

const studentLabel = /^(?:参加|参与|参团|研学|全体|随行|本次)?(?:学生|学员|同学)(?:总?人数|数量|总数)?$|^(?:参与人数|参加人数|研学人数|学生规模|人数)$/
const plain = (text: string) => text.normalize('NFKC').replace(/\s/g, '').replace(/(\d),(?=\d{3}\b)/g, '$1')
function counts(text: string) {
  const s = plain(text)
  const re = /(?:学生|同学|学员)(?:总?人数|总数|数量)?(?:共计|共|为|有|约|:|计|达)*(\d+)(?=名|人|位|$|[。,:；])|(?<!每组|每班|每队|每车|每|\d)(\d+)(?:名|位|个|人)(?:参加研学的|参加活动的|小|中|初中|高中)?(?:学生|学员|同学)/g
  return Array.from(s.matchAll(re), m => Number(m[1] ?? m[2]))
}

// Only known labels and array positions may reach the client. Never
// reproduce user/model values or untrusted object keys in a rejection.
const fields = new Map(Object.entries({
  title: '标题', heading: '标题', subtitle: '副标题', kicker: '栏目名', intro: '导语',
  body: '正文', note: '备注', footnote: '脚注', photoScene: '配图说明', caption: '说明',
  value: '数值', label: '标签', detail: '说明', time: '时间',
}))
function checkedText(page: unknown, where: string) {
  const text: string[] = []
  function visit(value: unknown, position = '', key = '') {
    if (typeof value === 'string') {
      const reason = priceReason(value)
      if (reason) {
        const location = position + (fields.get(key) ?? '') || '页面内容'
        throw new ReviewError(where + '的' + location + '含' + reason + '。请确认校方稿中没有内部价格或未核准金额。', rules.privacy)
      }
      text.push(value)
    } else if (Array.isArray(value)) {
      const label = key === 'cards' ? '张卡片' : key === 'entries' ? '条行程' : '项'
      value.forEach((item,i) => visit(item, '第 ' + (i + 1) + ' ' + label))
    } else if (value && typeof value === 'object') {
      for (const [name, item] of Object.entries(value)) visit(item, position, name)
    }
  }
  visit(page)
  return text
}

// Prefer structured facts. Narrative contradictions must be reviewed, never
// replace arbitrary numbers in dates, groups, teacher counts or ratios.
export function useFacts(content: GeneratedContent, facts: Facts) {
  if (content.cost) content.cost = {
    heading: '费用说明', cards: [{ title: '费用与退改', body: '具体安排请向学校核实。' }],
  }
  const days = facts.stops.reduce((max, s) => Math.max(max, s.day), 1)
  if (days > 1) {
    const duration = days + '天'
    content.cover.title = content.cover.title.replace(/(?:一|1)[天日](?=研学|往返|游|活动|课程|$)(?:往返|游)?/g, duration)
    content.cover.facts = [duration, ...content.cover.facts.filter(s => !/^(?:[一二三四五六七八九十]+|\d+)[日天](?:往返|游)?$/.test(plain(s)))]
    content.stats.heading = '行程速览'
    for (const stat of content.stats.stats) if (/课程时长|行程天数|活动天数/.test(stat.label)) {
      stat.value = duration
      stat.caption = '每日安排见分日行程'
    }
  }
  const n = facts.students
  if (n === undefined) return
  const retained = content.cover.facts.filter(s => !counts(s).length && !/^\d+人$/.test(plain(s)))
  content.cover.facts = [n + '名学生', ...retained]
  for (const stat of content.stats.stats) {
    if (studentLabel.test(plain(stat.label))) stat.value = n + '人'
  }
}

type Entry = GeneratedContent['schedule']['entries'][number]
export function timelines(entries: Entry[], facts: Facts) {
  const rows: Stop[] = facts.stops.length ? facts.stops : entries.map(e => ({
    day: 1, title: e.title, time: e.time, detail: e.detail ?? '',
  }))
  const pages: Array<{kind: 'timeline'; heading: string; kicker: string; entries: Entry[]}> = []
  const days = Map.groupBy(rows, r => r.day)
  for (const [day, group] of days) {
    const total = Math.ceil(group.length / 11)
    const chunk = Math.ceil(group.length / total)
    for (let i = 0; i < total; i++) {
      const label = days.size > 1 || day !== 1 ? '第' + day + '天日程' : '当天日程'
      pages.push({ kind: 'timeline', kicker: '日程安排',
        heading: label + (total > 1 ? '（' + (i + 1) + '/' + total + '）' : ''),
        entries: group.slice(i * chunk, (i + 1) * chunk).map(({time,title,detail}) => ({time,title,detail})),
      })
    }
  }
  return pages
}

export function checkCapacity(timelineCount: number, requested = 40) {
  // Four reserved pages: cover, practice, safety, closing.
  if (timelineCount + 4 > requested) {
    const need = timelineCount + 4
    throw new ReviewError('保留完整行程、任务和安全须知至少需要 ' + need +
      ' 页。' + (need > 40 ? '请分册制作。' : '请增加页数后重试。'))
  }
}

// Store a non-secret reference alongside the pages, never in the model prompt.
// Enforce on export as well: a locally edited draft may have diverged.
export function review(pages: readonly unknown[], facts?: Facts) {
  const slides = pages as SlideSpec[]
  let n = facts?.students
  const expected = facts?.stops.length ? timelines([], facts) : []
  let row = 0
  for (const [i, page] of slides.entries()) {
    const where = '第 ' + (i + 1) + ' 页'
    const seen = checkedText(page, where).flatMap(counts)
    if (page.kind === 'cover') {
      for (const fact of page.facts) {
        const match = plain(fact).match(/^(?:学生人数:?)?(\d+)人$/)
        if (match) seen.push(Number(match[1]))
      }
      if (facts?.students && !page.facts.some(f => counts(f).includes(facts.students!))) {
        throw new ReviewError(where + '请保留项目人数“' + facts.students + '名学生”。')
      }
    }
    if (page.kind === 'stats') for (const stat of page.stats) {
      if (!stat.label || !stat.value) throw new ReviewError(where + '有未填写的统计项，请补全。')
      if (studentLabel.test(plain(stat.label))) {
        const match = plain(stat.value).match(/^(\d+)(?:名|位|人)?$/)
        if (!match) throw new ReviewError(where + '的学生人数不明确，请核对。')
        seen.push(Number(match[1]))
      }
    }
    for (const value of seen) {
      n ??= value
      if (n !== value) throw new ReviewError(where + '学生人数不一致，应为 ' + n + ' 人，请核对。')
    }
    if (page.kind === 'timeline') {
      if (page.entries.length > 11) throw new ReviewError(where + '行程超过 11 条，请分到续页。')
      if (expected.length) {
        const ref = expected[row++]
        if (!ref || ref.heading !== page.heading || ref.entries.length !== page.entries.length ||
            ref.entries.some((e,j) => e.time !== (page.entries[j]?.time ?? '') || e.title !== page.entries[j]?.title ||
              (e.detail || '') !== (page.entries[j]?.detail || ''))) {
          throw new ReviewError(where + '与原行程不一致，请核对日期、顺序和每一项内容。')
        }
      }
    }
  }
  if (row !== expected.length) throw new ReviewError('日程页缺失，请按项目资料恢复完整行程。')
}

export function reviewNotice(facts?: Facts) {
  if (!facts?.students || !facts.stops.length) return '缺少完整项目依据，请人工核对学生人数和全部行程。'
  return '已按生成时的项目资料核对 ' + facts.students + ' 名学生、' + facts.stops.length + ' 条行程。'
}
