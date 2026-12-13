import { DeckFileError } from './deck-file.ts'
import { bullet, type DeckSection } from './deck-source.ts'
import { requirementText, type PlanningSnapshot, type ProposalDeckSource } from './proposal-sections.ts'
import { SCHOOL_PAGES } from './showcase-policy.ts'

// Keep a long programme representative, not just the first morning.
function sample<T>(rows: T[], max: number): T[] {
  if (rows.length <= max) return rows
  return Array.from({ length: max }, (_, i) => rows[Math.round(i * (rows.length - 1) / (max - 1))])
}

/** Deterministic school review draft. Never copy a module wholesale or send it to another model.
 * One section = one slide. Skip unverified prose, avoid prices, contacts and supplier details.
 * Operator review is still necessary: free text cannot be certified anonymous by a filter. */
export function schoolBrief(snapshot: PlanningSnapshot): ProposalDeckSource {
  const { requirements, itinerary, resources, proposal, quality } = snapshot
  const compact = (s: string) => s.normalize('NFKC').replace(/[\s\u200b-\u200f\ufeff]/g, '').toLowerCase()
  const privateValues = [
    requirements.contact?.value, requirements.specialCare?.value,
    ...resources.flatMap(r => [r.contact, r.provider]),
  ].filter((s): s is string => typeof s === 'string' && compact(s).length >= 2).map(compact)
  const privatePattern = /成本|供应商|预算|报价|毛利|分摊|底价|联系人|电话|特殊照护|单价|总价|含税|收款|结算|定金|付款|经费|费用|采购|车牌|身份证|手机号|学生姓名|家长姓名|过敏史|病史|微信|[¥￥$]|\d+(?:\.\d+)?(?:万|千)?元(?!素)|1[3-9]\d{9}|0\d{2,3}-?\d{7,8}|@|https?:\/\//
  let omitted = false
  function text(value: string | null | undefined, max = 68) {
    if (!value?.trim()) return ''
    const s = value.replace(/\*\*|__/g, '').replace(/\s+/g, ' ').trim()
    const normalized = compact(s)
    if (s.length > max || /[|<>]/.test(s) || privatePattern.test(normalized) || privateValues.some(v => normalized.includes(v))) {
      omitted = true
      return ''
    }
    return s
  }
  const fact = (key: string) => text(requirementText(snapshot, key), 48)
  const school = fact('school'), grade = fact('grade'), theme = fact('theme'), place = fact('destination')
  const name = theme || text(snapshot.projectName, 48)
  const items = [...itinerary].sort((a, b) => a.day - b.day || a.startAt.localeCompare(b.startAt))
  const courses = items.filter(item => item.kind === 'course' && text(item.title, 32))
  if (!name || !courses.length) {
    throw new DeckFileError('brief_incomplete', '请核对项目主题，并至少安排一项有简短课程名称的研学活动，再制作校方汇报精简版。')
  }

  const simulated = /仿真|虚构|模拟项目|演练/.test([snapshot.projectName, school, place, theme].join(' '))
  const written = proposal.filter(row => row.section?.content.trim())
  const confirmed = snapshot.stages.some(s => s.key === 'proposal' && s.status === 'done')
  const warnings = ['校方汇报稿只提炼方案与行程要点，不附成本表或联络表。对外发送前请逐页核对。']
  if (!confirmed) warnings.push('方案尚未确认，未引用方案正文，只整理已保存的需求与行程草案。')
  if (written.length !== 12 || written.some(row => row.section?.stale) || !quality.hardPass) {
    warnings.push('完整方案有缺项、过期模块或未通过检查。本稿不代替完整方案，不能作为执行依据。')
  }
  if (simulated) warnings.push('仿真项目，不代表已落实的学校、场地或活动安排。')
  const students = fact('students'), teachers = fact('teachers')
  const count = (value: string, unit: string) => value ? value.replace(/（待确认）$/, '') + unit + (value.endsWith('（待确认）') ? '（待确认）' : '') : ''
  const start = fact('startDate'), end = fact('endDate')
  const date = start && end && start !== end ? start + ' 至 ' + end : start || end
  const coverFacts: Array<[string, string]> = []
  if (school) coverFacts.push(['学校', school])
  if (grade) coverFacts.push(['年级', grade])
  if (students) coverFacts.push(['学生人数', count(students, ' 人')])
  if (teachers) coverFacts.push(['带队教师', count(teachers, ' 人')])
  if (date) coverFacts.push(['日期', date])
  coverFacts.push(['用途', simulated ? '仿真演练 · 草案' : '校方沟通 · 草案'])

  // Only accept known labels, headings and columns from current, confirmed proposal modules.
  function lines(key: string) {
    const section = proposal.find(row => row.key === key)?.section
    return !confirmed || !section || section.stale ? [] :
      section.content.split(/\r?\n/).map(s => s.replace(/\*\*/g, '').trim()).filter(Boolean)
  }
  function labeled(key: string, label: string) {
    const prefix = new RegExp('^(?:[-*]|#{1,6})?\\s*(?:' + label + ')\\s*[:：]\\s*')
    return text(lines(key).find(v => prefix.test(v))?.replace(prefix, ''))
  }
  function paragraph(key: string, heading: string, max = 80) {
    const block = lines(key)
    const i = block.findIndex(v => /^#+\s/.test(v) && v.endsWith(heading))
    return i >= 0 && !/^#/.test(block[i + 1] ?? '') ? text(block[i + 1], max) : ''
  }
  const outcomes = lines('m05').filter(line => /^\|.+\|$/.test(line)).map(line => line.slice(1,-1).split('|').map(c => c.trim()))
  function column(label: string) {
    const header = outcomes.findIndex(row => row.includes(label))
    if (header < 0) return []
    const index = outcomes[header].indexOf(label)
    return outcomes.slice(header + 1).filter(row => row.length === outcomes[header].length &&
      !/^:?-{2,}:?$/.test(row[index])).map(row => text(row[index])).filter(Boolean)
  }

  const sections: DeckSection[] = []
  function card(title: string, rows: string[], max = 3) {
    const unique = [...new Set(rows.filter(Boolean))]
    if (!unique.length) return
    const selected = sample(unique, max)
    if (selected.length < unique.length) warnings.push(title + '选列 ' + selected.length + '/' + unique.length + ' 项，详见完整方案。')
    sections.push({ title, content: selected.map(bullet).join('\n') })
  }
  const label = (key: string, value: string) => value ? key + '　' + value : ''
  const pending = resources.some(r => r.availability !== 'confirmed')
  const people = [grade, count(students, ' 名学生'), count(teachers, ' 名带队教师')].filter(Boolean).join(' · ')
  card('本次研学面向谁，在哪里开展', [label('学校', school), people, label('地点', place), label('日期', date), pending ? '部分资源档期尚未确认' : ''], 5)
  card('带着什么问题出发', [labeled('m03', '驱动性?问题') || labeled('m07', '驱动性?问题')])
  const goals = column('学习结果')
  if (!goals.length) goals.push(...['知识与理解','过程与方法','情感态度'].map(k => labeled('m05', k)).filter(Boolean))
  card('学生要学会什么', goals.length ? goals : courses.map(c => text(c.objective)))
  card('怎样看出学生学会了', column('可观察行为'))

  const oneDay = items.every(i => i.day === 1)
  // A confirmed station rotation can contain one group's station names as
  // schedule shortcuts. The timetable slide must describe the entire cohort.
  const rotationTime = new Map<string, string>()
  const rotation = lines('m06').flatMap(line => {
    const cols = line.split('|').slice(1, -1).map(c => c.trim())
    const label = /^第\s*(\d+)\s*轮\s+(\d{2}:\d{2})$/.exec(cols[0] ?? '')
    const stations = cols.slice(1)
    return label && stations.length >= 3 && stations.length <= 8 &&
      stations.every(x => /^S[1-8]$/.test(x)) && new Set(stations).size === stations.length
      ? [{ no:Number(label[1]), start:label[2], stations }] : []
  })
  if (oneDay && rotation.length >= 3 && rotation.length === rotation[0].stations.length &&
      rotation.every((row,i)=>row.no===i+1 && row.stations.slice().sort().join()===rotation[0].stations.slice().sort().join() &&
        items.some(t=>t.kind==='course' && t.startAt===row.start && /^第[^：:]{1,4}轮探究[：:]/.test(t.title))) &&
      rotation[0].stations.every((_,column)=>new Set(rotation.map(row=>row.stations[column])).size===rotation.length)) {
    for (const row of rotation) rotationTime.set(row.start, '第 ' + row.no + ' 轮分组探究')
  }
  const period = (item: typeof items[number]) => Number.isInteger(item.day) &&
    /^\d{2}:\d{2}$/.test(item.startAt) && /^\d{2}:\d{2}$/.test(item.endAt)
    ? (oneDay ? '' : '第 ' + item.day + ' 天 · ') + item.startAt + '–' + item.endAt : ''
  const timed = (item: typeof items[number]) => label(period(item), rotationTime.get(item.startAt) || text(item.title, 32)).trim()
  const bounds = [items[0], items.at(-1)!]
  card('行程起止与学习节奏', [timed(bounds[0]), '共安排 ' + courses.length + ' 个课程环节', timed(bounds[1])])
  const schedule = items.filter(i => i.kind !== 'transfer' && /^\d{2}:\d{2}$/.test(i.startAt))
  if (oneDay) {
    card('上午行程', schedule.filter(i => i.startAt < '12:00').map(timed), 5)
    card('下午及晚间行程', schedule.filter(i => i.startAt >= '12:00').map(timed), 5)
  } else {
    card('多日课程选览', schedule.map(timed), 5)
  }
  card('实践任务怎么开展', [rotationTime.size ? '各组从不同站点出发，按轮转表完成 '+rotationTime.size+' 站' : '', labeled('m07', '核心实践活动'), labeled('m07', '操作流程')])

  const roles = courses.find(c => /安全与分组|分组与安全|开营/.test(c.title))
  const wrap = courses.find(c => /总结与点名|闭营/.test(c.title))
  const main = courses.filter(c => c !== roles && c !== wrap)
  const activity = (item: typeof courses[number]) => {
    const title = text(rotationTime.has(item.startAt) ? item.title.replace(/^第[^：:]{1,4}轮探究[：:]\s*/, '') : item.title, 32)
    card(title, [
      label('学习目标', text(item.objective)), label('现场任务', text(item.activity)),
      label('成果检验', text(item.assessment)), label('安全提示', text(item.risk)),
    ], 4)
  }
  // Reserve the final cards for assessment, handoff, safety, alternatives and school decisions.
  const available = Math.max(5, SCHOOL_PAGES.max - 1 - sections.length - 8)
  const selected = sample(main, available)
  if (selected.length < main.length) warnings.push('课程探究选列 ' + selected.length + '/' + main.length + ' 项，完整内容请查看策划工作台。')
  selected.forEach(activity)
  const evidence = [labeled('m07', '成果标准'), paragraph('m11', '评价证据')].filter(Boolean)
  card('学生带回哪些学习成果', evidence.length ? evidence : column('评价证据'))
  const evaluation = paragraph('m11', '三类主体职责', 200)
  card('学生、小组和教师如何评价', evaluation ? evaluation.split(/[；;]/).map(v => text(v)) : [])
  card('分组与现场分工', [labeled('m07', '分组与角色'), text(roles?.activity), text(roles?.assessment)])
  const handoff = bounds.filter(i => i.kind === 'transfer' && /点名|交接|集合/.test(i.title + i.activity))
  card('集合、点名与交接', [text(wrap?.activity), ...handoff.flatMap(i => [text(i.activity), text(i.assessment)])], 5)
  const safety = labeled('m07', '安全边界')
  const alt = labeled('m07', '备选方案|雨天预案').replace(/按第([一二三四五六七八九十\d]+)节/g, '按方案第$1节')
  const weather = /雨天|暴雨|雷电|天气|高温|大风/
  card('现场安全边界', safety ? safety.split(/[；;]/) : items.map(i => text(i.risk)).filter(v => !weather.test(v)), 4)
  card('天气变化与备选安排', alt ? alt.split(/[；;]/) : items.map(i => text(i.risk)).filter(v => weather.test(v)))
  if (!alt && !items.some(i => weather.test(text(i.risk)))) warnings.push('未提取到可核实的天气预案，请补充或人工核对。')
  card('请校方核对的事项', [
    people || date ? '参加年级、师生人数与活动日期是否符合校方安排？' : '',
    '课程目标与学生的学习基础是否匹配？',
    handoff.length ? '集合点、交接方式和带队分工是否需要调整？' : '',
    alt ? '天气不适合户外活动时，是否采用上述备选安排？' : '',
  ], 4)
  const reflection = paragraph('m11', '反馈与课程改进')
  card('活动后的反馈与改进', reflection ? reflection.split(/[；;]/) : [])

  if (omitted) warnings.push('已跳过过长或可能涉及内部信息的字段，请核对汇报内容。')
  if (Object.values(requirements).some(r => r?.status === 'pending')) warnings.push('有需求尚未确认，请在工作台中核实。')
  if (pending) warnings.push('仍有资源档期未确认，不能视作预订。')
  return {
    title: '校方汇报精简版 · ' + name,
    name, theme: [name, place].join(' '), destination: place || undefined,
    coverTagline: simulated ? '仿真演练 · 非实际出行安排' : '交流草案 · 非出行通知',
    coverFacts, sections, warnings, draft: true, inputRevision: snapshot.revision,
    writtenModules: written.length, totalModules: proposal.length,
  }
}
