/**
 * 生成 PPTX：数据源 → 章节（DeckSource）→ 矢量排版引擎 → 落盘 → 自检。
 *
 * 手册和策划数据是两条取数路径，但落到排版引擎之后完全一样，所以共用 `buildDeckFromSource`。
 * 自检不是装饰：生成完立刻用手术内核把文件重新读一遍，
 * 确认它是能打开的 PPTX、页数对得上、文字没有跑到画布外面。
 * 任何一项不达标都如实写进 warnings，不让「生成成功」掩盖版面问题。
 */
import { promises as fs } from 'node:fs'
import path from 'node:path'
import { validateManual } from '../../study-manual/src/manual-schema.ts'
import { buildVectorPrintHandbookPptx, type VectorPrintCopy } from './kernel/vectorPrint.ts'
import type { PageLayoutMode } from './kernel/pageLayout.ts'
import { parseSpTreeDirectElements } from './kernel/pptxXmlSurgicalEditor.ts'
import { DeckFileError, openDeck, readPartText } from './deck-file.ts'
import { TOC_LIMIT, type DeckSource } from './deck-source.ts'
import { LIVE_SHOWCASE_PAGE_LIMIT, SCHOOL_PAGES, pageLimitMessage } from './showcase-policy.ts'
import { schoolBrief } from './school-brief.ts'
import { manualToDeckSource } from './manual-sections.ts'
import { parsePlanningSnapshot, proposalToDeckSource } from './proposal-sections.ts'

/** 页面文案：产品口径集中在这里，排版引擎本身不带任何文案。 */
export const DEFAULT_DECK_COPY: VectorPrintCopy = {
  coverKicker: '研学实践宝 · 研学手册',
  coverLabel: '研 学 手 册',
  editionTag: '研学实践宝',
  coverFootnote: '全文字与图形均为可编辑对象 · 没有整页位图背景',
  endMotto: '研有所思 · 行有所成',
  endThanks: '感谢参与本次研学实践旅程',
  endNote: '本文件由研学实践宝生成 · 所有版式元素均可编辑',
}

/** 方案 PPT 的页面文案：封面写清楚它是依据哪一版策划数据做的。 */
export function proposalDeckCopy(revision: number): VectorPrintCopy {
  return {
    coverKicker: '研学实践宝 · 研学方案',
    coverLabel: '研 学 方 案',
    editionTag: '研学实践宝',
    coverFootnote: `依据策划数据第 ${revision} 版 · 全文字与图形均为可编辑对象`,
    endMotto: '研有所思 · 行有所成',
    endThanks: '以上为本次研学方案',
    endNote: `本文件由研学实践宝依据策划数据第 ${revision} 版生成 · 所有版式元素均可编辑`,
  }
}

export interface GenerateDeckResult {
  deckPath: string
  absPath: string
  fileName: string
  title: string
  slideCount: number
  sectionTitles: string[]
  warnings: string[]
  /** 文字跑到画布外的元素个数；0 表示自检通过。 */
  outOfBoundsTextCount: number
}

export const handbookPrefix = /^p_[a-z0-9]{1,40}-(?:student|teacher)-v[0-9]+-r[0-9]+-/i
function sanitizeFileName(value: string): string {
  const slug = value.replace(/[\\/:*?"<>|\0]+/g, '-').replace(/\s+/g, '-').replace(/^-+|-+$/g, '').slice(0, 80)
  return slug || 'deck'
}

/** DeckSource → 真实 PPTX 文件。两种数据源都走这里，保证版式和自检口径一致。 */
export async function buildDeckFromSource(params: {
  deckRoot: string
  source: DeckSource
  filename?: string
  layout?: PageLayoutMode
  fontFace: string
  overwrite?: boolean
  proposalPresentation?: boolean
  copy: VectorPrintCopy
  storedHandbook?: boolean
  schoolBrief?: boolean
  /** 取数阶段已经产生的提醒（例如校验器给的），一并回给调用方。 */
  extraWarnings?: string[]
}): Promise<GenerateDeckResult> {
  const { source, copy } = params
  const layout = params.layout ?? 'landscape_16_9'
  if (source.sections.length === 0) {
    throw new DeckFileError(
      'empty_source',
      '这份内容里没有任何可以排进 PPT 的章节，没有生成文件。'
    )
  }

  // 没给文件名就用标题；sanitizeFileName 对空串会返回占位名，所以必须先选好再清洗。
  const fileName = `${params.storedHandbook && params.filename && /^p_[A-Za-z0-9]{1,40}-(?:student|teacher)-v[0-9]{1,16}-r[0-9]{1,16}-[a-f0-9-]{36}$/.test(params.filename) ? params.filename : sanitizeFileName(params.filename?.trim() || source.title)}.pptx`
  if (handbookPrefix.test(fileName) && !params.storedHandbook) throw new DeckFileError('handbook_reserved', '请另选文件名，项目手册需从已保存正文制作。')
  const root = path.resolve(params.deckRoot)
  const absPath = path.join(root, fileName)
  const exists = await fs
    .stat(absPath)
    .then((stat) => stat.isFile())
    .catch(() => false)
  if (exists && !params.overwrite) {
    throw new DeckFileError(
      'deck_exists',
      `已经有一份同名的 ${fileName}。它可能已经被精修过，直接覆盖会丢掉那些改动。` +
        '确认要重做就带 overwrite: true，或者换一个文件名。'
    )
  }

  const buffer = await buildVectorPrintHandbookPptx({
    doc: { title: source.title, sections: source.sections },
    name: source.name,
    theme: source.theme,
    destination: source.destination,
    coverTagline: source.coverTagline,
    coverFacts: source.coverFacts,
    orgName: source.orgName,
    contactPhone: source.contactPhone,
    pageLayout: layout,
    proposalPresentation: params.proposalPresentation,
    schoolBrief: params.schoolBrief,
    fontFace: params.fontFace,
    copy,
  })

  await fs.mkdir(root, { recursive: true })
  const tmpPath = `${absPath}.tmp-${process.pid}-${Date.now()}`
  await fs.writeFile(tmpPath, buffer)
  try {
    if (params.schoolBrief) {
      const count = (await openDeck(tmpPath)).slides.length
      if (count > SCHOOL_PAGES.max) {
        throw new DeckFileError('brief_too_long', `精简稿排版后仍有 ${count} 页，校方汇报稿最多 ${SCHOOL_PAGES.max} 页。请先精简课程信息；原稿未改动。`)
      }
    }
    await fs.rename(tmpPath, absPath)
  } catch (error) {
    await fs.rm(tmpPath, { force: true }).catch(() => {})
    throw error
  }

  // ---- 自检：重新打开刚写出的文件 ----
  const open = await openDeck(absPath)
  const widthIn = open.slideSize?.widthIn ?? 0
  const heightIn = open.slideSize?.heightIn ?? 0
  let outOfBoundsTextCount = 0
  if (widthIn > 0 && heightIn > 0) {
    for (const part of open.slides) {
      const xml = await readPartText(open.zip, part.slidePath)
      for (const element of parseSpTreeDirectElements(xml).elements) {
        if (!element.hasCoords || !element.text.trim()) continue
        const inside =
          element.xIn >= -0.02 &&
          element.yIn >= -0.02 &&
          element.xIn + element.wIn <= widthIn + 0.02 &&
          element.yIn + element.hIn <= heightIn + 0.02
        if (!inside) outOfBoundsTextCount += 1
      }
    }
  }

  const warnings = [...(params.extraWarnings ?? []), ...source.warnings]
  if (!params.schoolBrief && source.sections.length > TOC_LIMIT[layout]) {
    warnings.push(
      `目录页最多列 ${TOC_LIMIT[layout]} 章，这份内容有 ${source.sections.length} 章，目录只列前 ${TOC_LIMIT[layout]} 章。`
    )
  }
  if (outOfBoundsTextCount > 0) {
    warnings.push(`自检发现 ${outOfBoundsTextCount} 处文字超出画布，请用 study_inspect_slide 定位后精修。`)
  }

  return {
    deckPath: fileName,
    absPath,
    fileName,
    title: source.title,
    slideCount: open.slides.length,
    sectionTitles: source.sections.map((item) => item.title),
    warnings,
    outOfBoundsTextCount,
  }
}

export async function generateDeckFromManual(params: {
  deckRoot: string
  manual: unknown
  filename?: string
  layout?: PageLayoutMode
  fontFace: string
  overwrite?: boolean
}): Promise<GenerateDeckResult> {
  // 校验不过直接抛 ManualValidationError，调用方据此拒收，文件不会被写出来。
  const { manual, warnings: validationWarnings } = validateManual(
    params.manual,
    params.filename?.trim() || undefined
  )
  return buildDeckFromSource({
    deckRoot: params.deckRoot,
    source: manualToDeckSource(manual),
    filename: params.filename,
    layout: params.layout,
    fontFace: params.fontFace,
    overwrite: params.overwrite,
    copy: DEFAULT_DECK_COPY,
    extraWarnings: validationWarnings,
  })
}

export type ProposalEdition = 'full' | 'brief'
export interface GenerateProposalDeckResult extends GenerateDeckResult {
  edition: ProposalEdition
  showcasePageLimit: number
  withinShowcasePageLimit: boolean
  /** 这份 PPT 依据的策划版本；登记成果时用 study_planning_record_artifact 的 inputRevision。 */
  inputRevision: number
  draft: boolean
  writtenModules: number
  totalModules: number
}

/** 策划数据快照 → 方案 PPTX。快照形状不对或缺版本号时直接拒收，不写文件。 */
export async function generateProposalDeck(params: {
  deckRoot: string
  planning: unknown
  filename?: string
  layout?: PageLayoutMode
  fontFace: string
  overwrite?: boolean
  generatedAt?: number
  edition?: ProposalEdition
}): Promise<GenerateProposalDeckResult> {
  const snapshot = parsePlanningSnapshot(params.planning)
  const edition = params.edition === undefined ? 'full' : params.edition
  if (edition !== 'full' && edition !== 'brief') throw new DeckFileError('invalid_edition', '请选择方案全稿或校方汇报精简版。')
  const brief = edition === 'brief'
  if (brief && params.layout !== undefined && params.layout !== 'landscape_16_9') {
    throw new DeckFileError('brief_layout', '校方汇报精简版使用横版 16:9。')
  }
  const source = brief ? schoolBrief(snapshot) : proposalToDeckSource(snapshot, params.generatedAt ?? Date.now())
  const copy = proposalDeckCopy(snapshot.revision)
  const result = await buildDeckFromSource({
    deckRoot: params.deckRoot,
    source,
    filename: params.filename,
    layout: params.layout,
    fontFace: params.fontFace,
    overwrite: !brief && params.overwrite,
    schoolBrief: brief,
    copy: brief ? {
      ...copy, coverLabel: '校 方 汇 报', coverKicker: '研学课程 · 精简版', editionTag: '校方汇报 · 草案',
      endMotto: '感谢聆听', endThanks: '完整安排请以核对后的研学方案为准',
    } : copy,
    proposalPresentation: true,
  })
  const withinShowcasePageLimit = result.slideCount <= LIVE_SHOWCASE_PAGE_LIMIT
  if (brief && result.slideCount < SCHOOL_PAGES.min) {
    result.warnings.push('可核实的材料不足 ' + SCHOOL_PAGES.min + ' 页，未补写或重复内容凑页。请核对课程、成果、评价和安全预案后再分享。')
  }
  if (!withinShowcasePageLimit) result.warnings.push(pageLimitMessage(result.slideCount))
  if (params.layout && params.layout !== 'landscape_16_9') result.warnings.push('放映版只支持横版 16:9，请另做横版汇报稿。')
  return {
    ...result, edition, showcasePageLimit: LIVE_SHOWCASE_PAGE_LIMIT, withinShowcasePageLimit,
    inputRevision: source.inputRevision,
    draft: source.draft,
    writtenModules: source.writtenModules,
    totalModules: source.totalModules,
  }
}
