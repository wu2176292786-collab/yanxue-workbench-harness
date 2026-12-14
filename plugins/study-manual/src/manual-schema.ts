import { manualShape, normalizeArrays } from './array-shape.ts'
import { repairTruncatedJson } from './json-repair.ts'

/**
 * 研学手册内容模型与校验。
 *
 * 十章骨架来自 references/yanxue-manual-guide.md（封面/简介/地点/日程/每日/
 * 任务卡/安全/行前/评价/附录）。任务卡、安全须知和评价页必填；其他缺失章节
 * 不渲染，类型错误会汇总成一条可读的校验错误。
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
  /** How to write this field correctly — carried into the model-facing error. */
  hint?: string
}

export class ManualValidationError extends Error {
  readonly issues: Issue[]
  readonly code = 'invalid_manual'
  constructor(issues: Issue[], warnings: string[] = []) {
    // 结构纠偏警告必须随失败一起暴露：模型看不见就会再次「人工加层」对抗想象中的 bug
    // （2026-12-09 云上实证：Agent 误以为存在参数少剥一层，主动双层包装导致校验永远失败）。
    const warn = warnings.length ? `。结构提醒：${warnings.join('；')}` : ''
    super(`手册内容校验未通过：${issues.slice(0, 8).map(i => `${i.path} ${i.message}${i.hint ? `——${i.hint}` : ''}`).join('；')}${issues.length > 8 ? ` 等 ${issues.length} 项` : ''}${warn}`)
    this.name = 'ManualValidationError'
    this.issues = issues
  }
}

/**
 * Field-level repair guidance. A bare "不能为空" makes the model guess again;
 * naming the expected shape lets it fix the payload on the next call.
 */
function hintFor(path: string): string | undefined {
  if (path === 'meta') return '顶层缺少 meta 对象，最小合法结构 {"meta":{"title":"…"}}——meta 与各章节直接放在 JSON 顶层，不要包进任何外层键'
  if (path === 'meta.title') return '在 meta 里写非空 title，例如 {"title":"探秘喀斯特·地质研学 3 日"}'
  if (path === 'manual') return '完整手册至少包含 meta 和若干章节；只传了 meta 说明内容被截断了，请继续补全 cover、intro、schedule、daily、tasks 等章节'
  if (/^evaluation\.selfCheck\[\d+\]\.item$/.test(path)) return 'selfCheck 是对象数组：[{"item":"课前准备","levels":["优秀","合格","待提升"]}]，每项都要有非空 item'
  if (/^destinations\[\d+\]\.name$/.test(path)) return '每个目的地写成 {"name":"小七孔景区","summary":"…"}，name 必填'
  if (/^tasks\[\d+\]\.title$/.test(path)) return '每张任务卡写成 {"id":"T1","title":"…","question":"…"}，title 必填'
  if (/^schedule\[\d+\]\.rows\[\d+\]$/.test(path)) return '每行写成 {"time":"上午","content":"…","place":"…","lead":"…"}，time 与 content 必填'
  if (/^daily\[\d+\]\.segments\[\d+\]$/.test(path)) return '每段写成 {"time":"上午","title":"…","content":"…"}，time 与 content 必填'
  if (/^safety\.emergency\.contacts\[\d+\]\.role$/.test(path)) return '每个联系人写成 {"role":"带队教师","name":"待填","phone":"待填"}，role 必填'
  return undefined
}

function issueWithHint(path: string, message: string): Issue {
  const hint = hintFor(path)
  return hint ? { path, message, hint } : { path, message }
}

export interface ManualStats {
  chapters: string[]
  wordCount: number
  tableCount: number
  dayCount: number
  taskCount: number
}

const CHAPTERS = ['cover', 'intro', 'destinations', 'schedule', 'daily', 'tasks', 'safety', 'packing', 'evaluation', 'appendix'] as const
const chapterFieldLocations: Record<string, string> = {
  background: 'intro.background', significance: 'intro.significance', objectives: 'intro.objectives',
  knowledge: 'intro.objectives.knowledge', process: 'intro.objectives.process', attitude: 'intro.objectives.attitude',
  overview: 'intro.overview', highlights: 'destinations[].highlights', rows: 'schedule[].rows',
  segments: 'daily[].segments', taskIds: 'daily[].taskIds', rubric: 'tasks[].rubric', steps: 'tasks[].steps',
  emergency: 'safety.emergency', contacts: 'safety.emergency.contacts', rules: 'safety.rules',
  required: 'packing.required', optional: 'packing.optional', forbidden: 'packing.forbidden',
  selfCheck: 'evaluation.selfCheck', reflection: 'evaluation.reflection', groupReport: 'evaluation.groupReport',
  summary: 'evaluation.summary（学习总结）或 destinations[].summary（地点简介）', item: 'evaluation.selfCheck[].item（自评条目）',
  materialId: '素材登记工具 study_register_asset 的 materialId 参数', materialRowId: '素材登记工具 study_register_asset 的 materialRowId 参数',
  notes: 'appendix.notes', disclaimers: 'appendix.disclaimers', contact: 'appendix.contact',
}

type Chapter = typeof CHAPTERS[number]

const MAX_TEXT = 20_000
const MAX_LIST = 80

class Ctx {
  readonly issues: Issue[] = []
  // 不用参数属性：Node 直接跑 TS（node --test）时只做类型剥离，参数属性会报
  // ERR_UNSUPPORTED_TYPESCRIPT_SYNTAX，导致本文件和复用它的插件测试都跑不起来。
  private readonly root: Record<string, unknown>

  constructor(root: Record<string, unknown>) {
    this.root = root
  }

  at(path: string): unknown {
    let value: any = this.root
    for (const part of path.split('.')) {
      if (value === null || typeof value !== 'object') return undefined
      value = value[part]
    }
    return value
  }

  issue(path: string, message: string): void {
    if (this.issues.length < 200) this.issues.push(issueWithHint(path, message))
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

/**
 * The wrapper mistake the tool contract itself induces: the parameter is named
 * `manual` and old guidance showed a top-level {"manual": {...}} shape, so models
 * wrap the whole document in a `manual` key — sometimes twice. Unwrap idempotently:
 * the content is unambiguous because a real manual never has a top-level `manual` field.
 */
function unwrapManualWrapper(root: Record<string, unknown>, warnings: string[]): void {
  let layers = 0
  while (layers < 3) {
    const inner = root.manual
    if (inner === null || typeof inner !== 'object' || Array.isArray(inner)) break
    const keys = Object.keys(root).filter(k => k !== 'manual')
    // 若 manual 与 meta/章节并存，说明 manual 键是误写的多余层，仍然以 manual 里的内容为准——
    // 模型包层时总是把完整内容包进去，外层残留的通常是残缺草稿。
    const innerKeys = Object.keys(inner as Record<string, unknown>)
    const looksLikeManual = innerKeys.some(k => k === 'meta' || (CHAPTERS as readonly string[]).includes(k)) || (innerKeys.length === 1 && innerKeys[0] === 'manual')
    if (!looksLikeManual) break
    for (const key of keys) delete root[key]
    delete root.manual
    Object.assign(root, inner)
    layers += 1
  }
  if (layers) warnings.push(`检测到整份手册被多包了 ${layers} 层 manual，已自动解开，不需要人工加层、无需重试；正确结构顶层就是 meta 与各章节，不要再套 manual。`)
}

/** Fields that belong under `meta`; models sometimes place them at the root. */
const META_FIELDS = ['title', 'subtitle', 'organization', 'dateRange', 'location', 'audience', 'headcount', 'theme', 'version'] as const

/**
 * Models occasionally flatten `meta` and write title/organization/… directly
 * on `manual`. The intent is unambiguous — collect them under meta instead of
 * rejecting the whole manual and forcing a full regeneration.
 */
function liftLooseMeta(root: Record<string, unknown>, warnings: string[]): void {
  const meta = root.meta
  const hasMeta = meta !== null && typeof meta === 'object' && !Array.isArray(meta)
  if (hasMeta) return
  const loose = META_FIELDS.filter(key => root[key] !== undefined)
  if (!loose.length) return
  const collected: Record<string, unknown> = {}
  for (const key of loose) {
    collected[key] = root[key]
    delete root[key]
  }
  root.meta = collected
  warnings.push(`检测到 ${loose.join('、')} 散落在顶层，已归入 meta 对象；正确写法是 {"meta":{"title":"…","organization":"…"}}。`)
}

/**
 * Repair the one nesting mistake models actually make: chapters written inside
 * `intro.objectives` instead of at the top level. Without this the extra keys
 * are silently ignored and the manual renders as a 3-page shell.
 */
function liftMisnestedChapters(root: Record<string, unknown>, warnings: string[]): void {
  const intro = root.intro
  if (intro === null || typeof intro !== 'object' || Array.isArray(intro)) return
  const objectives = (intro as Record<string, unknown>).objectives
  if (objectives === null || typeof objectives !== 'object' || Array.isArray(objectives)) return
  const lifted: string[] = []
  for (const chapter of CHAPTERS) {
    if (root[chapter] !== undefined) continue
    const value = (objectives as Record<string, unknown>)[chapter]
    if (value === undefined) continue
    root[chapter] = value
    lifted.push(chapter)
  }
  if (!lifted.length) return
  const objectivesCopy = { ...(objectives as Record<string, unknown>) }
  for (const chapter of lifted) delete objectivesCopy[chapter]
  root.intro = { ...(intro as Record<string, unknown>), objectives: objectivesCopy }
  warnings.push(`检测到 ${lifted.join('、')} 被错误嵌套在 intro.objectives 里，已自动提升为手册顶层章节；正确结构是 meta 与各章节平级。`)
}

/**
 * meta written inside `intro` or `intro.objectives` instead of at the top level:
 * same nesting mistake as the chapters, but meta is the one mandatory object.
 */
function liftNestedMeta(root: Record<string, unknown>, warnings: string[]): void {
  const existing = root.meta
  if (existing !== null && typeof existing === 'object' && !Array.isArray(existing)) return
  const intro = root.intro
  if (intro === null || typeof intro !== 'object' || Array.isArray(intro)) return
  const introRecord = intro as Record<string, unknown>
  const objectives = introRecord.objectives
  const objectivesRecord = objectives !== null && typeof objectives === 'object' && !Array.isArray(objectives)
    ? objectives as Record<string, unknown> : undefined
  const nested = introRecord.meta ?? objectivesRecord?.meta
  if (nested === null || typeof nested !== 'object' || Array.isArray(nested)) return
  root.meta = nested
  if (introRecord.meta !== undefined) {
    const introCopy = { ...introRecord }
    delete introCopy.meta
    root.intro = introCopy
  }
  if (objectivesRecord?.meta !== undefined) {
    const objectivesCopy = { ...objectivesRecord }
    delete objectivesCopy.meta
    root.intro = { ...(root.intro as Record<string, unknown>), objectives: objectivesCopy }
  }
  warnings.push('检测到 meta 被错误嵌套在 intro 里，已自动提升为手册顶层字段；正确结构是 {"meta":{"title":"…"}} 与各章节平级。')
}

/**
 * intro scalar/list fields (`overview`、`policyBasis`、`significance`、`background`)
 * models write into `intro.objectives`; the schema reads them from `intro` itself,
 * so without hoisting the content is silently dropped.
 */
function liftMisplacedIntroFields(root: Record<string, unknown>, warnings: string[]): void {
  const intro = root.intro
  if (intro === null || typeof intro !== 'object' || Array.isArray(intro)) return
  const introRecord = intro as Record<string, unknown>
  const objectives = introRecord.objectives
  if (objectives === null || typeof objectives !== 'object' || Array.isArray(objectives)) return
  const objectivesRecord = objectives as Record<string, unknown>
  const lifted: string[] = []
  const introCopy = { ...introRecord }
  const objectivesCopy = { ...objectivesRecord }
  for (const field of ['background', 'significance', 'overview', 'policyBasis']) {
    if (introCopy[field] !== undefined) continue
    if (objectivesCopy[field] === undefined) continue
    introCopy[field] = objectivesCopy[field]
    delete objectivesCopy[field]
    lifted.push(field)
  }
  if (!lifted.length) return
  root.intro = { ...introCopy, objectives: objectivesCopy }
  warnings.push(`检测到 ${lifted.join('、')} 被错误写进 intro.objectives，已自动归位到 intro；正确结构是这些字段与 objectives 平级。`)
}

export function cleanTitle(value: string): string {
  return value.replace(/\[([^\]]+)\]\([^)]*\)/g, '$1').replace(/[>#*`\[\]]/g, '').trim()
}

/** 校验并归一化手册 JSON；失败抛出 ManualValidationError。fallbackTitle 用于在 meta 完全缺失或 title 为空时合成最小 meta。 */
export function validateManual(input: unknown, fallbackTitle?: string): { manual: Manual; stats: ManualStats; warnings: string[] } {
  // 模型偶尔会把对象再 JSON 字符串化一次；在这里解一层，比让它重写整份手册便宜。
  // W1：巨型手册双重编码字符串常在结尾缺收尾括号或中途截断——内容完好、缺的只是
  // 收尾结构符，重写 9 次也补不齐。JSON.parse 失败时先做尾部修复，修复成功照常使用
  // 并在 warnings 里如实记下，仍然失败才退回原文案。
  const warnings: string[] = []
  if (typeof input === 'string') {
    try { input = JSON.parse(input) } catch {
      const repaired = repairTruncatedJson(input as string)
      if (!repaired) {
        throw new ManualValidationError([{ path: '$', message: '参数被截断或不是合法 JSON，这次调用没有执行。请把文档内容精简后，重新提交一次完整的工具调用（减少章节或缩短正文）。不要拆成多次调用，每次调用都会生成一份独立文件。' }])
      }
      input = repaired.value
      warnings.push(
        `手册 JSON 尾部不完整（末尾缺收尾括号或被截断），已按最后一个完整章节内容补齐${repaired.closers ? `收尾符 ${repaired.closers}` : '结构'}生成` +
        `${repaired.droppedChars > 0 ? `，尾部 ${repaired.droppedChars} 个未完成字符被丢弃` : ''}。请检查最后一章内容是否完整，缺失时只需补写该章。`,
      )
    }
  }
  if (input === null || typeof input !== 'object' || Array.isArray(input)) {
    throw new ManualValidationError([{ path: '$', message: '手册应为 JSON 对象' }])
  }
  let root: Record<string, unknown> = { ...(input as Record<string, unknown>) }
  unwrapManualWrapper(root, warnings)
  liftNestedMeta(root, warnings)
  liftLooseMeta(root, warnings)
  liftMisnestedChapters(root, warnings)
  liftMisplacedIntroFields(root, warnings)
  // meta 完全缺失或 title 为空时，用文件名兜底合成，比让模型重写整份手册便宜。
  root = normalizeArrays(root, manualShape) as Record<string, unknown>
  fallbackTitle = cleanTitle(fallbackTitle ?? '')
  if (fallbackTitle) {
    const metaValue = root.meta
    if (metaValue === null || typeof metaValue !== 'object' || Array.isArray(metaValue)) {
      if (metaValue === undefined) {
        root.meta = { title: fallbackTitle }
        warnings.push(`meta 完全缺失，已用文件名合成最小 meta {"title":"${fallbackTitle}"}；正确结构：顶层必须有 meta 对象且 title 非空，例如 {"meta":{"title":"手册名"}}——不要再包一层 manual。`)
      }
    } else {
      const metaRecord = metaValue as Record<string, unknown>
      if (typeof metaRecord.title !== 'string' || !cleanTitle(metaRecord.title)) {
        root.meta = { ...metaRecord, title: fallbackTitle }
        warnings.push(`meta.title 为空，已用文件名兜底为 "${fallbackTitle}"；正确写法是在 meta 里写非空 title。`)
      }
    }
  }
  const knownTop = new Set<string>(['meta', ...CHAPTERS])
  const unknownTop = Object.keys(root).filter(key => !knownTop.has(key))
  for (const key of unknownTop) {
    const target = Object.hasOwn(chapterFieldLocations, key) ? chapterFieldLocations[key] : '相应章节的正文字段；补充说明可放在附录 appendix.notes'
    warnings.push(`忽略了未知顶层字段 ${key}。请将内容放入 ${target}。`)
  }
  const ctx = new Ctx(root)
  const metaSource = objectIn(root, 'meta')
  if (!metaSource) ctx.issue('meta', '缺少 meta 对象')
  const meta: ManualMeta = {
    title: cleanTitle((metaSource && textIn(metaSource, 'title', 120)) || ''),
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
    title: cleanTitle(textIn(coverSource, 'title', 120) ?? '') || undefined, subtitle: textIn(coverSource, 'subtitle', 200),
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
    let compactSelfCheck = 0
    for (const [index, item] of (Array.isArray(evaluationSource.selfCheck) ? evaluationSource.selfCheck as unknown[] : []).entries()) {
      // Models often write "评价项" or ["评价项", ["优秀", …]] instead of the
      // documented object. Both carry the same information; normalize them
      // rather than making the model regenerate the whole manual.
      let row: Record<string, unknown>
      if (typeof item === 'string') {
        row = { item }
        compactSelfCheck += 1
      } else if (Array.isArray(item)) {
        const [label, levels] = item as unknown[]
        row = { item: label, levels }
        compactSelfCheck += 1
      } else {
        row = recordAt(item)
      }
      const label = textIn(row, 'item', 200)
      if (!label) { ctx.issue(`evaluation.selfCheck[${index}].item`, '不能为空'); continue }
      selfCheck.push({ item: label, ...optional({ levels: listIn(row, 'levels', 8) }) })
    }
    if (compactSelfCheck) warnings.push(`evaluation.selfCheck 有 ${compactSelfCheck} 项写成了字符串或 [评价项, 等级] 简写，已归一化为 {"item","levels"}；标准写法是对象数组。`)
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

  // A meta-only payload is a truncated generation, not a valid manual. Without
  // this guard the tool would happily produce an empty 1-page document.
  const hasContent = Boolean(cover && Object.keys(cover).length)
    || Boolean(intro && Object.keys(intro).length)
    || destinations.length > 0 || schedule.length > 0 || daily.length > 0 || tasks.length > 0
    || Boolean(safety && Object.keys(safety).length)
    || Boolean(packing && Object.keys(packing).length)
    || Boolean(evaluation && Object.keys(evaluation).length)
    || Boolean(appendix && Object.keys(appendix).length)
  if (!hasContent) {
    ctx.issue('manual', '除 meta 外没有任何章节内容，至少要写 cover / intro / destinations / schedule / daily / tasks / safety / packing / evaluation / appendix 中的若干章节')
  }

  if (!tasks.length) ctx.issue('任务卡', '请补写学生要完成的任务')
  if (!(safety?.principles?.length || safety?.rules?.length || safety?.lost?.length || safety?.weather || safety?.note || safety?.emergency?.contacts?.length || safety?.emergency?.procedure?.length)) {
    ctx.issue('安全须知', '请补写安全要求或应急安排')
  }
  if (!(evaluation?.selfCheck?.length || evaluation?.reflection?.questions?.length || evaluation?.groupReport?.questions?.length || evaluation?.summary)) {
    ctx.issue('评价页', '请补写自评、反思或成果评价内容')
  }
  if (ctx.issues.length) throw new ManualValidationError(ctx.issues, warnings)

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
  const stats: ManualStats = { chapters, ...measure(manual) }
  if (stats.wordCount < 5000) {
    warnings.push(`正文约 ${stats.wordCount} 字，少于规范的 5000–12000 字；请检查是否漏写日程、任务卡、安全、行前、评价等章节。`)
  }
  return { manual, stats, warnings }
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
