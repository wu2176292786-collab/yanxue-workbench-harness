/**
 * 研学手册内容模型与校验。
 *
 * 十章骨架来自 references/yanxue-manual-guide.md（封面/简介/地点/日程/每日/
 * 任务卡/安全/行前/评价/附录）。所有章节除 `meta.title` 外都可缺省：缺失章节
 * 不渲染，不会让整份手册失败；类型错误会汇总成一条可读的校验错误。
 */

export interface ManualMeta {
  title: string
  subtitle?: string
  organization?: string
  dateRange?: string
  location?: string
  audience?: string
  headcount?: string
  theme?: string
  version?: string
}

export interface ManualCover {
  title?: string
  subtitle?: string
  organization?: string
  dateRange?: string
  location?: string
  slogan?: string
  image?: string
}

export interface Objectives {
  knowledge?: string[]
  process?: string[]
  attitude?: string[]
}

export interface ManualIntro {
  background?: string
  significance?: string
  objectives?: Objectives
  overview?: string[]
  policyBasis?: string
}

export interface Destination {
  name: string
  summary?: string
  highlights?: string[]
  education?: string[]
  safety?: string
}

export interface ScheduleRow {
  time: string
  content: string
  place?: string
  lead?: string
  note?: string
}

export interface ScheduleDay {
  day: string
  date?: string
  theme?: string
  rows: ScheduleRow[]
}

export interface DailySegment {
  time: string
  title?: string
  content: string
  place?: string
  lead?: string
}

export interface DailyEvening {
  title?: string
  content?: string
  minutes?: number
  questions?: string[]
}

export interface DayPlan {
  day: string
  date?: string
  theme?: string
  goal?: string
  segments?: DailySegment[]
  taskIds?: string[]
  evening?: DailyEvening
}

export interface RubricRow {
  level: string
  criteria: string
}

export interface TaskCard {
  id: string
  title: string
  type?: string
  question?: string
  steps?: string[]
  deliverable?: string
  rubric?: RubricRow[]
  note?: string
}

export interface EmergencyContact {
  role: string
  name?: string
  phone?: string
}

export interface ManualSafety {
  principles?: string[]
  rules?: string[]
  emergency?: { contacts?: EmergencyContact[]; procedure?: string[] }
  lost?: string[]
  weather?: string
  note?: string
}

export interface ManualPacking {
  required?: string[]
  optional?: string[]
  forbidden?: string[]
  note?: string
}

export interface ManualEvaluation {
  selfCheck?: { item: string; levels?: string[] }[]
  reflection?: { questions?: string[]; linesPerQuestion?: number }
  groupReport?: { title?: string; questions?: string[] }
  summary?: string
}

export interface ManualAppendix {
  notes?: string[]
  disclaimers?: string[]
  contact?: string
}

export interface Manual {
  meta: ManualMeta
  cover?: ManualCover
  intro?: ManualIntro
  destinations?: Destination[]
  schedule?: ScheduleDay[]
  daily?: DayPlan[]
  tasks?: TaskCard[]
  safety?: ManualSafety
  packing?: ManualPacking
  evaluation?: ManualEvaluation
  appendix?: ManualAppendix
}

export interface Issue {
  path: string
  message: string
}

export class ManualValidationError extends Error {
  readonly issues: Issue[]
  readonly code = 'invalid_manual'
  constructor(issues: Issue[]) {
    super(`手册内容校验未通过：${issues.slice(0, 8).map(i => `${i.path} ${i.message}`).join('；')}${issues.length > 8 ? ` 等 ${issues.length} 项` : ''}`)
    this.name = 'ManualValidationError'
    this.issues = issues
  }
}

export interface ManualStats {
  chapters: string[]
  wordCount: number
  tableCount: number
  dayCount: number
  taskCount: number
}

const CHAPTERS = ['cover', 'intro', 'destinations', 'schedule', 'daily', 'tasks', 'safety', 'packing', 'evaluation', 'appendix'] as const
type Chapter = typeof CHAPTERS[number]

const MAX_TEXT = 20_000
const MAX_LIST = 80

class Ctx {
  readonly issues: Issue[] = []
  constructor(private readonly root: Record<string, unknown>) {}

  at(path: string): unknown {
    let value: any = this.root
    for (const part of path.split('.')) {
      if (value === null || typeof value !== 'object') return undefined
      value = value[part]
    }
    return value
  }

  issue(path: string, message: string): void {
    if (this.issues.length < 200) this.issues.push({ path, message })
  }

  /** 缺省返回 undefined；非字符串或空串记一条问题。 */
  text(path: string, maximum = MAX_TEXT): string | undefined {
    const raw = this.at(path)
    if (raw === undefined || raw === null) return undefined
    if (typeof raw === 'number' && Number.isFinite(raw)) return String(raw)
    if (typeof raw !== 'string') { this.issue(path, '应为文本'); return undefined }
    const value = raw.trim()
    if (!value) return undefined
    if (value.length > maximum) { this.issue(path, `文本过长（>${maximum} 字符）`); return value.slice(0, maximum) }
    return value
  }

  stringList(path: string, maximum = MAX_LIST): string[] | undefined {
    const raw = this.at(path)
    if (raw === undefined || raw === null) return undefined
    const items = Array.isArray(raw) ? raw : [raw]
    const out: string[] = []
    for (let index = 0; index < items.length && index < maximum; index += 1) {
      const item = items[index]
      if (typeof item === 'string' && item.trim()) out.push(item.trim().slice(0, MAX_TEXT))
      else if (typeof item === 'number' && Number.isFinite(item)) out.push(String(item))
      else if (item !== null && item !== undefined) this.issue(`${path}[${index}]`, '应为文本')
    }
    return out.length ? out : undefined
  }

  object(path: string): Record<string, unknown> | undefined {
    const raw = this.at(path)
    if (raw === undefined || raw === null) return undefined
    if (typeof raw !== 'object' || Array.isArray(raw)) { this.issue(path, '应为对象'); return undefined }
    return raw as Record<string, unknown>
  }

  array(path: string): unknown[] | undefined {
    const raw = this.at(path)
    if (raw === undefined || raw === null) return undefined
    if (!Array.isArray(raw)) { this.issue(path, '应为数组'); return undefined }
    return raw
  }
}

function recordAt(value: unknown): Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {}
}

function textIn(source: Record<string, unknown>, key: string, max = MAX_TEXT): string | undefined {
  const raw = source[key]
  if (raw === undefined || raw === null) return undefined
  if (typeof raw === 'number' && Number.isFinite(raw)) return String(raw)
  if (typeof raw !== 'string') return undefined
  const value = raw.trim()
  return value ? value.slice(0, max) : undefined
}

function listIn(source: Record<string, unknown>, key: string, max = MAX_LIST): string[] | undefined {
  const raw = source[key]
  if (raw === undefined || raw === null) return undefined
  const items = Array.isArray(raw) ? raw : [raw]
  const out = items.slice(0, max).map(item => typeof item === 'string' ? item.trim() : typeof item === 'number' ? String(item) : '')
    .filter(Boolean).map(item => item.slice(0, MAX_TEXT))
  return out.length ? out : undefined
}

function objectIn(source: Record<string, unknown>, key: string): Record<string, unknown> | undefined {
  const raw = source[key]
  return raw !== null && typeof raw === 'object' && !Array.isArray(raw) ? raw as Record<string, unknown> : undefined
}

function arrayIn(source: Record<string, unknown>, key: string, ctx: Ctx, path: string): unknown[] | undefined {
  const raw = source[key]
  if (raw === undefined || raw === null) return undefined
  if (!Array.isArray(raw)) { ctx.issue(path, '应为数组'); return undefined }
  return raw
}

function numberIn(source: Record<string, unknown>, key: string): number | undefined {
  const raw = source[key]
  if (typeof raw === 'number' && Number.isFinite(raw)) return raw
  if (typeof raw === 'string' && /^\d+$/.test(raw.trim())) return Number(raw.trim())
  return undefined
}

/** 校验并归一化手册 JSON；失败抛出 ManualValidationError。 */
export function validateManual(input: unknown): { manual: Manual; stats: ManualStats } {
  // 模型偶尔会把对象再 JSON 字符串化一次；在这里解一层，比让它重写整份手册便宜。
  if (typeof input === 'string') {
    try { input = JSON.parse(input) } catch {
      throw new ManualValidationError([{ path: '$', message: '手册应是 JSON 对象，收到的是无法解析的字符串' }])
    }
  }
  if (input === null || typeof input !== 'object' || Array.isArray(input)) {
    throw new ManualValidationError([{ path: '$', message: '手册应为 JSON 对象' }])
  }
  const root = input as Record<string, unknown>
  const ctx = new Ctx(root)
  const metaSource = objectIn(root, 'meta')
  if (!metaSource) ctx.issue('meta', '缺少 meta 对象')
  const meta: ManualMeta = {
    title: (metaSource && textIn(metaSource, 'title', 120)) || '',
    ...optional({
      subtitle: metaSource && textIn(metaSource, 'subtitle', 160),
      organization: metaSource && textIn(metaSource, 'organization', 120),
      dateRange: metaSource && textIn(metaSource, 'dateRange', 120),
      location: metaSource && textIn(metaSource, 'location', 120),
      audience: metaSource && textIn(metaSource, 'audience', 120),
      headcount: metaSource && textIn(metaSource, 'headcount', 40),
      theme: metaSource && textIn(metaSource, 'theme', 200),
      version: metaSource && textIn(metaSource, 'version', 40),
    }),
  }
  if (!meta.title) ctx.issue('meta.title', '不能为空')

  const coverSource = objectIn(root, 'cover')
  const cover: ManualCover | undefined = coverSource ? optional({
    title: textIn(coverSource, 'title', 120), subtitle: textIn(coverSource, 'subtitle', 200),
    organization: textIn(coverSource, 'organization', 120), dateRange: textIn(coverSource, 'dateRange', 120),
    location: textIn(coverSource, 'location', 120), slogan: textIn(coverSource, 'slogan', 200),
    image: textIn(coverSource, 'image', 600),
  }) : undefined

  const introSource = objectIn(root, 'intro')
  let intro: ManualIntro | undefined
  if (introSource) {
    const objectiveSource = objectIn(introSource, 'objectives')
    intro = optional({
      background: textIn(introSource, 'background'), significance: textIn(introSource, 'significance'),
      overview: listIn(introSource, 'overview', 20), policyBasis: textIn(introSource, 'policyBasis', 600),
      objectives: objectiveSource ? optional({
        knowledge: listIn(objectiveSource, 'knowledge', 12),
        process: listIn(objectiveSource, 'process', 12),
        attitude: listIn(objectiveSource, 'attitude', 12),
      }) : undefined,
    })
  }

  const destinations: Destination[] = []
  for (const [index, item] of (arrayIn(root, 'destinations', ctx, 'destinations') ?? []).entries()) {
    const source = recordAt(item)
    const name = textIn(source, 'name', 120)
    if (!name) { ctx.issue(`destinations[${index}].name`, '不能为空'); continue }
    destinations.push({ name, ...optional({
      summary: textIn(source, 'summary'), highlights: listIn(source, 'highlights'), education: listIn(source, 'education'),
      safety: textIn(source, 'safety'),
    }) })
  }

  const schedule: ScheduleDay[] = []
  for (const [dayIndex, item] of (arrayIn(root, 'schedule', ctx, 'schedule') ?? []).entries()) {
    const source = recordAt(item)
    const rows: ScheduleRow[] = []
    for (const [rowIndex, rawRow] of (Array.isArray(source.rows) ? source.rows : []).entries()) {
      const row = recordAt(rawRow)
      const time = textIn(row, 'time', 60)
      const content = textIn(row, 'content', 2000)
      if (!time || !content) { ctx.issue(`schedule[${dayIndex}].rows[${rowIndex}]`, 'time 与 content 不能为空'); continue }
      rows.push({ time, content, ...optional({ place: textIn(row, 'place', 200), lead: textIn(row, 'lead', 120), note: textIn(row, 'note', 400) }) })
    }
    if (!rows.length && !textIn(source, 'theme', 200)) { ctx.issue(`schedule[${dayIndex}]`, '缺少 rows 与 theme'); continue }
    schedule.push({ day: textIn(source, 'day', 20) ?? `第${dayIndex + 1}天`, ...optional({
      date: textIn(source, 'date', 40), theme: textIn(source, 'theme', 200),
    }), rows })
  }

  const daily: DayPlan[] = []
  for (const [dayIndex, item] of (arrayIn(root, 'daily', ctx, 'daily') ?? []).entries()) {
    const source = recordAt(item)
    const segments: DailySegment[] = []
    for (const [segmentIndex, rawSegment] of (Array.isArray(source.segments) ? source.segments : []).entries()) {
      const segment = recordAt(rawSegment)
      const time = textIn(segment, 'time', 60)
      const content = textIn(segment, 'content', 4000)
      if (!time || !content) { ctx.issue(`daily[${dayIndex}].segments[${segmentIndex}]`, 'time 与 content 不能为空'); continue }
      segments.push({ time, content, ...optional({ title: textIn(segment, 'title', 120), place: textIn(segment, 'place', 200), lead: textIn(segment, 'lead', 120) }) })
    }
    const eveningSource = objectIn(source, 'evening')
    daily.push({
      day: textIn(source, 'day', 20) ?? `第${dayIndex + 1}天`,
      ...optional({
        date: textIn(source, 'date', 40), theme: textIn(source, 'theme', 200), goal: textIn(source, 'goal', 2000),
        taskIds: listIn(source, 'taskIds', 20), segments: segments.length ? segments : undefined,
        evening: eveningSource ? optional({
          title: textIn(eveningSource, 'title', 120), content: textIn(eveningSource, 'content'),
          minutes: numberIn(eveningSource, 'minutes'), questions: listIn(eveningSource, 'questions', 20),
        }) : undefined,
      }),
    })
  }

  const tasks: TaskCard[] = []
  for (const [index, item] of (arrayIn(root, 'tasks', ctx, 'tasks') ?? []).entries()) {
    const source = recordAt(item)
    const id = textIn(source, 'id', 40) ?? `T${index + 1}`
    const title = textIn(source, 'title', 200)
    if (!title) { ctx.issue(`tasks[${index}].title`, '不能为空'); continue }
    const rubric: RubricRow[] = []
    for (const [rubricIndex, rawRow] of (Array.isArray(source.rubric) ? source.rubric : []).entries()) {
      const row = recordAt(rawRow)
      const level = textIn(row, 'level', 60)
      const criteria = textIn(row, 'criteria', 600)
      if (!level || !criteria) { ctx.issue(`tasks[${index}].rubric[${rubricIndex}]`, 'level 与 criteria 不能为空'); continue }
      rubric.push({ level, criteria })
    }
    tasks.push({ id, title, ...optional({
      type: textIn(source, 'type', 60), question: textIn(source, 'question', 2000), steps: listIn(source, 'steps', 30),
      deliverable: textIn(source, 'deliverable', 2000), rubric: rubric.length ? rubric : undefined, note: textIn(source, 'note', 2000),
    }) })
  }

  const safetySource = objectIn(root, 'safety')
  let safety: ManualSafety | undefined
  if (safetySource) {
    const emergencySource = objectIn(safetySource, 'emergency')
    const contacts: EmergencyContact[] = []
    for (const [index, item] of (Array.isArray(emergencySource?.contacts) ? emergencySource!.contacts as unknown[] : []).entries()) {
      const row = recordAt(item)
      const role = textIn(row, 'role', 80)
      if (!role) { ctx.issue(`safety.emergency.contacts[${index}].role`, '不能为空'); continue }
      contacts.push({ role, ...optional({ name: textIn(row, 'name', 80), phone: textIn(row, 'phone', 60) }) })
    }
    safety = optional({
      principles: listIn(safetySource, 'principles', 20), rules: listIn(safetySource, 'rules', 40),
      emergency: emergencySource ? optional({ contacts: contacts.length ? contacts : undefined, procedure: listIn(emergencySource, 'procedure', 20) }) : undefined,
      lost: listIn(safetySource, 'lost', 20), weather: textIn(safetySource, 'weather', 1000), note: textIn(safetySource, 'note', 2000),
    })
  }

  const packingSource = objectIn(root, 'packing')
  const packing: ManualPacking | undefined = packingSource ? optional({
    required: listIn(packingSource, 'required', 40), optional: listIn(packingSource, 'optional', 40),
    forbidden: listIn(packingSource, 'forbidden', 40), note: textIn(packingSource, 'note', 2000),
  }) : undefined

  const evaluationSource = objectIn(root, 'evaluation')
  let evaluation: ManualEvaluation | undefined
  if (evaluationSource) {
    const selfCheck: { item: string; levels?: string[] }[] = []
    for (const [index, item] of (Array.isArray(evaluationSource.selfCheck) ? evaluationSource.selfCheck as unknown[] : []).entries()) {
      const row = recordAt(item)
      const label = textIn(row, 'item', 200)
      if (!label) { ctx.issue(`evaluation.selfCheck[${index}].item`, '不能为空'); continue }
      selfCheck.push({ item: label, ...optional({ levels: listIn(row, 'levels', 8) }) })
    }
    const reflectionSource = objectIn(evaluationSource, 'reflection')
    const groupSource = objectIn(evaluationSource, 'groupReport')
    evaluation = optional({
      selfCheck: selfCheck.length ? selfCheck : undefined,
      reflection: reflectionSource ? optional({ questions: listIn(reflectionSource, 'questions', 20), linesPerQuestion: numberIn(reflectionSource, 'linesPerQuestion') }) : undefined,
      groupReport: groupSource ? optional({ title: textIn(groupSource, 'title', 200), questions: listIn(groupSource, 'questions', 20) }) : undefined,
      summary: textIn(evaluationSource, 'summary', 4000),
    })
  }

  const appendixSource = objectIn(root, 'appendix')
  const appendix: ManualAppendix | undefined = appendixSource ? optional({
    notes: listIn(appendixSource, 'notes', 30), disclaimers: listIn(appendixSource, 'disclaimers', 30), contact: textIn(appendixSource, 'contact', 600),
  }) : undefined

  if (ctx.issues.length) throw new ManualValidationError(ctx.issues)

  const manual: Manual = {
    meta,
    ...optional({ cover, intro, destinations: destinations.length ? destinations : undefined,
      schedule: schedule.length ? schedule : undefined, daily: daily.length ? daily : undefined,
      tasks: tasks.length ? tasks : undefined, safety, packing, evaluation, appendix }),
  }

  const chapters = CHAPTERS.filter(chapter => {
    if (chapter === 'cover') return Boolean(cover && Object.keys(cover).length)
    return Boolean(manual[chapter as Exclude<Chapter, 'cover'>])
  })
  return { manual, stats: { chapters, ...measure(manual) } }
}

function optional<T extends Record<string, unknown>>(source: T): { [K in keyof T]?: Exclude<T[K], undefined> } {
  const out: Record<string, unknown> = {}
  for (const [key, value] of Object.entries(source)) if (value !== undefined) out[key] = value
  return out as { [K in keyof T]?: Exclude<T[K], undefined> }
}

function measure(manual: Manual): Omit<ManualStats, 'chapters'> {
  const json = JSON.stringify(manual)
  const wordCount = (json.match(/[一-鿿]/g) ?? []).length
  let tableCount = 0
  if (manual.intro?.objectives) tableCount += 1
  if (manual.schedule?.some(day => day.rows.length)) tableCount += 1
  tableCount += (manual.daily ?? []).filter(day => day.segments?.length).length
  tableCount += (manual.tasks ?? []).filter(task => task.rubric?.length).length
  if (manual.safety?.emergency?.contacts?.length) tableCount += 1
  if (manual.evaluation?.selfCheck?.length) tableCount += 1
  return { wordCount, tableCount, dayCount: manual.daily?.length ?? manual.schedule?.length ?? 0, taskCount: manual.tasks?.length ?? 0 }
}
