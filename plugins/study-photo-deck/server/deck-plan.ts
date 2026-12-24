import type { SlideSpec } from '../src/deck-builder.ts'
import type { Design } from '../src/magazine.ts'
import { suitableTreatments, type TreatmentKind } from '../src/treatments.ts'

/** A direct edit must not enable every other page's automatically assigned frame. */
export function markFrameChoice(page: SlideSpec, design?: Design) {
  if (design && design.style !== 'classic' && !design.frames && page.treatment !== 'none') {
    page.frameStyle = design.style
  } else delete page.frameStyle
}

/** Change a visible frame on every click. Preserve the photo, crop, intensity and all text. */
export function rollFrame(page: SlideSpec, random: () => number, prev?: TreatmentKind) {
  const aspects: Partial<Record<SlideSpec['kind'], number>> = {split:.69, timeline:.55, stats:4.84, rules:6.5}
  const pool: TreatmentKind[] = page.kind === 'collage'
    ? ['torn','stamp','polaroid'] : suitableTreatments(aspects[page.kind] ?? 1.2)
  const choices = pool.filter(t => t !== page.treatment && t !== prev)
  page.treatment = choices[Math.floor(random() * choices.length)]!
  page.seed = Math.floor(random() * 90000) + 1000
}

type Slide = Omit<SlideSpec, 'treatment' | 'seed'>
/** Preserve chapter order, the opening and conclusion, the itinerary, an activity and safety.
 * A missing chapter is a model validation error, never an excuse to clone slides. */
export function fitPages<T extends Slide>(specs: T[], count?: number): T[] {
  if (count === undefined) return specs
  if (!Number.isSafeInteger(count) || count < 5 || count > 40) throw new Error('总页数须为 5 至 40 的整数')
  if (specs.length < count) throw new Error(`需要 ${count} 页，只收到 ${specs.length} 页。请补齐所有章节和任务`)
  const rank = ['cover','closing','timeline','rules','实践任务 01','stats','课程目标','目的地','实践任务 02','行前准备',
    '组织安排','家校沟通','实践任务 03','应急预案','评价与成果','费用说明','课程背景','实践任务 04','师资与照护','常见问题']
  const order = specs.map((p, i) => {
    const key = p.kind === 'split' || p.kind === 'collage' ? String((p as { kicker?: string }).kicker) : p.kind
    const position = rank.indexOf(key)
    return { i, score: position === -1 ? rank.length : position }
  }).sort((a,b) => a.score - b.score)
  const keep = new Set(order.slice(0,count).map(x => x.i))
  return specs.filter((_,i) => keep.has(i))
}

export function checkCount(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 5 && value <= 40
}

export function bindPhoto(page: SlideSpec, key: string) {
  if (page.kind === 'collage') page.photos = [key, page.photos?.[1] || '', page.photos?.[2] || '']
  else page.photo = key
}

/** Some responses reuse the project theme as every activity title. Prefer an action
 * actually mentioned in the activity. Never introduce a new activity to fill a gap. */
export function taskHeadings(tasks: {heading: string; body?: string; bullets?: string[]; cards?: {title: string; body: string}[]}[]): string[] {
  const titles = tasks.map(t => t.heading?.trim() || '')
  const used = new Set(titles)
  return tasks.map((task, i) => {
    const title = titles[i]!
    if (title && titles.indexOf(title) === titles.lastIndexOf(title)) return title
    const source = [task.body, ...(task.cards ?? []).map(c => c.title + c.body), ...(task.bullets ?? [])].join(' ')
    const candidates = [
      ...(source.match(/小组讨论|观察记录|实地观察|现场观察|分组实验|分享成果|成果展示|样本采集|测量记录|课堂交流|安全演练|现场访谈|交流分享|动手制作|数据整理|实地测量|绘制地图/g) ?? []),
      ...(task.cards ?? []).map(c => c.title), ...(task.bullets ?? []),
    ]
    const candidate = candidates.find(t => t && t.length >= 3 && t.length <= 16 && !used.has(t) && !/[。！？]/.test(t))
    let label = candidate || (title || '实践任务') + '（' + (i + 1) + '）'
    if (used.has(label)) label = '实践任务 ' + (i + 1) + ' · ' + label
    used.add(label)
    return label
  })
}
