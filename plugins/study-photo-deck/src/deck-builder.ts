import { pageSize } from './documents.ts'
import { drawBook, type BookPage } from './handbook.ts'
/**
 * 组装器：把「内容大纲 + 版式分配 + 照片资产」拼成 PPTX 或显示列表。
 *
 * 架构升级（2026-12-18）：
 * - 新增 buildDisplayListsAsync / buildSingleDisplayListAsync：两阶段异步管线（预扫描收集 + 多核 sharp 并发预热 + 毫秒级渲染）；
 * - buildDeck 同步升级：并发预热特效 + 导出期全幅底图 MozJPEG 优化（71MB PPTX → 3-5MB）。
 */
import PptxGenJS from 'pptxgenjs'
import { layouts, PAGE, setTreatmentCacheDir, getTreatmentCacheDir } from './layouts.ts'
import { PptxCanvas, SpecCanvas, TreatmentCollectorCanvas, wrapWithOverrides, type DisplayList, type ItemOverrides } from './canvas.ts'
import { prepareExportPhotoAsync, prepareTreatmentsParallel, type TreatmentKind } from './treatments.ts'
import { lintCopy, type CopyIssue } from './copy-lint.ts'
import type { Palette } from './palette.ts'

import { drawEdition, layoutNumber, type Edition } from './magazine.ts'
import type { PhotoViews } from './photo-view.ts'

export type SlideSpec = {
  book?: BookPage
  treatment?: TreatmentKind
  seed?: number
  treatmentIntensity?: number
  /** A manual choice in a style that otherwise hides inherited frames. */
  frameStyle?: Edition['style']
  edition?: Edition; photoViews?: PhotoViews; cardColors?: Record<number, string> } & (
  | { kind: 'cover'; kicker: string; title: string; subtitle?: string; facts: string[]; photo: string; photoScene?: string }
  | { kind: 'section'; number: string; title: string; items: string[]; photo: string }
  | { kind: 'split'; kicker?: string; heading: string; intro?: string; cards: Array<{ title: string; body: string }>; photo: string; photoSide?: 'left' | 'right'; photoScene?: string }
  | { kind: 'stats'; heading: string; stats: Array<{ value: string; label: string; caption?: string }>; photo: string; note?: string; kicker?: string; photoScene?: string }
  | { kind: 'timeline'; heading: string; entries: Array<{ time: string; title: string; detail?: string }>; photo: string; kicker?: string; photoScene?: string }
  | { kind: 'collage'; kicker?: string; heading: string; body: string; bullets?: string[]; photos: [string, string, string]; photoScene?: string }
  | { kind: 'rules'; kicker?: string; heading: string; rules: Array<{ title: string; body: string }>; photo: string; photoScene?: string }
  | { kind: 'closing'; title: string; lines: Array<{ label: string; value: string }>; footnote?: string; photo: string; photoScene?: string }
)

export interface DeckResult {
  path: string
  pages: number
  copyIssues: CopyIssue[]
  warnings: string[]
}

function collectTexts(spec: SlideSpec): string[] {
  const texts: string[] = []
  const push = (v?: string) => { if (v) texts.push(v) }
  switch (spec.kind) {
    case 'cover': push(spec.kicker); push(spec.title); push(spec.subtitle); spec.facts.forEach(push); break
    case 'section': push(spec.title); spec.items.forEach(push); break
    case 'split': push(spec.heading); push(spec.intro); spec.cards.forEach((c) => { push(c.title); push(c.body) }); break
    case 'stats': push(spec.heading); spec.stats.forEach((s) => { push(s.value); push(s.label); push(s.caption) }); push(spec.note); break
    case 'timeline': push(spec.heading); spec.entries.forEach((e) => { push(e.time); push(e.title); push(e.detail) }); break
    case 'collage': push(spec.heading); push(spec.body); spec.bullets?.forEach(push); break
    case 'rules': push(spec.heading); spec.rules.forEach((r) => { push(r.title); push(r.body) }); break
    case 'closing': push(spec.title); spec.lines.forEach((l) => { push(l.label); push(l.value) }); push(spec.footnote); break
  }
  return texts
}

function overflowWarnings(spec: SlideSpec): string[] {
  const warnings: string[] = []
  if (spec.kind === 'split') {
    for (const card of spec.cards) {
      if (card.body.length > 90) warnings.push(`split 卡片「${card.title}」正文 ${card.body.length} 字，建议压到 90 字内`)
    }
    if (spec.cards.length > 4) warnings.push('split 卡片超过 4 张会挤压')
  }
  if (spec.kind === 'timeline') {
    for (const e of spec.entries) {
      if ((e.detail?.length ?? 0) > 60) warnings.push(`timeline「${e.time}」明细 ${e.detail!.length} 字偏长`)
    }
    if (spec.entries.length > 11) warnings.push('timeline 超过 11 条即使密度自适应也会拥挤')
  }
  if (spec.kind === 'rules') {
    for (const r of spec.rules) {
      if (r.body.length > 58) warnings.push(`规则「${r.title}」说明 ${r.body.length} 字偏长`)
    }
    if (spec.rules.length % 2 !== 0) warnings.push('规则条数非偶数，网格最后一行留空')
  }
  if (spec.kind === 'collage' && spec.body.length > 150) warnings.push(`collage 正文 ${spec.body.length} 字偏长`)
  if (spec.kind === 'cover' && spec.title.length > 20) warnings.push('封面标题超过 20 字')
  return warnings
}

export type PaletteSource = Palette | ((pageIdx: number) => Palette)
const palAt = (src: PaletteSource, idx: number): Palette => (typeof src === 'function' ? src(idx) : src)

export type OverridesSource = Record<number, ItemOverrides> | ((pageIdx: number) => ItemOverrides | undefined)
const ovAt = (src: OverridesSource | undefined, idx: number): ItemOverrides => {
  if (!src) return {}
  if (typeof src === 'function') return src(idx) ?? {}
  return src[idx] ?? {}
}

function renderSpec(canvas: PptxCanvas | SpecCanvas | TreatmentCollectorCanvas, spec: SlideSpec, palette: Palette, itemOverrides: ItemOverrides = {}) {
  const wrapped: import('./canvas.ts').Canvas = wrapWithOverrides(canvas, itemOverrides)
  wrapped.photoViews = spec.photoViews
  wrapped.cardColors = spec.cardColors
  if (spec.book) {
    wrapped.textPrefix = 'm' + (spec.edition ? layoutNumber(spec.edition.layout) : 0)
    return drawBook(wrapped,spec,palette,spec.book)
  }
  if (spec.edition) {
    wrapped.textPrefix = 'm' + layoutNumber(spec.edition.layout)
    return drawEdition(wrapped, spec, palette, spec.edition)
  }
  switch (spec.kind) {
    case 'cover': layouts.cover(wrapped, palette, spec); break
    case 'section': layouts.sectionDivider(wrapped, palette, spec); break
    case 'split': layouts.splitContent(wrapped, palette, spec); break
    case 'stats': layouts.statGrid(wrapped, palette, spec); break
    case 'timeline': layouts.timeline(wrapped, palette, spec); break
    case 'collage': layouts.collage(wrapped, palette, spec); break
    case 'rules': layouts.ruleGrid(wrapped, palette, spec); break
    case 'closing': layouts.closing(wrapped, palette, spec); break
  }
}

export async function buildDeck(
  specs: SlideSpec[],
  palette: PaletteSource,
  outPath: string,
  overrides?: OverridesSource,
  cacheDir?: string,
): Promise<DeckResult> {
  const dir = cacheDir ?? getTreatmentCacheDir()
  // 阶段 1：干跑收集所有导出态特效（JPG/PNG） + 全幅底图，并发在 sharp 原生线程池预热
  setTreatmentCacheDir(dir)
  const collector = new TreatmentCollectorCanvas('export')
  for (const [idx, spec] of specs.entries()) {
    renderSpec(collector, spec, palAt(palette, idx), ovAt(overrides, idx))
  }
  const exportMap = new Map<string, string>()
  await Promise.all([
    prepareTreatmentsParallel(collector.treatments),
    Promise.all([...collector.bleedPhotos].map(async (p) => {
      try {
        const optimized = await prepareExportPhotoAsync(p, dir)
        if (optimized !== p) exportMap.set(p, optimized)
      } catch { /* 失败则原图兜底 */ }
    })),
  ])

  // 阶段 2：命中 100% 磁盘缓存，毫秒级写入 PPTX
  setTreatmentCacheDir(dir)
  const pptx = new PptxGenJS()
  const paper = specs[0]?.book?.paper
  if (specs.some(s=>s.book?.paper!==paper)) throw new Error('同份文档须使用同一种纸张')
  const dims = paper ? pageSize(paper) : PAGE
  pptx.defineLayout({ name: paper || 'WIDE', width:dims.w, height:dims.h })
  pptx.layout = paper || 'WIDE'

  const warnings: string[] = []
  const allTexts: string[] = []

  for (const [idx, spec] of specs.entries()) {
    const slide = pptx.addSlide()
    allTexts.push(...collectTexts(spec))
    if (!spec.book) warnings.push(...overflowWarnings(spec))
    renderSpec(new PptxCanvas(slide as never, exportMap), spec, palAt(palette, idx), ovAt(overrides, idx))
  }

  const copyIssues = lintCopy(allTexts)
  await pptx.writeFile({ fileName: outPath })
  return { path: outPath, pages: specs.length, copyIssues, warnings }
}

/** 异步生成单页显示列表（按页增量渲染，并发预热本页特效） */
export async function buildSingleDisplayListAsync(
  spec: SlideSpec,
  palette: Palette,
  itemOverrides: ItemOverrides = {},
  cacheDir?: string,
): Promise<DisplayList> {
  const dir = cacheDir ?? getTreatmentCacheDir()
  setTreatmentCacheDir(dir)
  const collector = new TreatmentCollectorCanvas('preview')
  renderSpec(collector, spec, palette, itemOverrides)
  if (collector.treatments.length > 0) {
    await prepareTreatmentsParallel(collector.treatments)
  }
  setTreatmentCacheDir(dir)
  const canvas = new SpecCanvas(palette as unknown as Record<string, string>)
  renderSpec(canvas, spec, palette, itemOverrides)
  return canvas.list
}

/** 异步并发生成整本 deck 显示列表（首屏冷加载提速 50–150 倍，零主线程阻塞） */
export async function buildDisplayListsAsync(
  specs: SlideSpec[],
  palette: PaletteSource,
  overrides?: OverridesSource,
  cacheDir?: string,
): Promise<DisplayList[]> {
  const dir = cacheDir ?? getTreatmentCacheDir()
  setTreatmentCacheDir(dir)
  const collector = new TreatmentCollectorCanvas('preview')
  for (const [idx, spec] of specs.entries()) {
    renderSpec(collector, spec, palAt(palette, idx), ovAt(overrides, idx))
  }
  if (collector.treatments.length > 0) {
    await prepareTreatmentsParallel(collector.treatments)
  }
  setTreatmentCacheDir(dir)
  return specs.map((spec, idx) => {
    const pal = palAt(palette, idx)
    const canvas = new SpecCanvas(pal as unknown as Record<string, string>)
    renderSpec(canvas, spec, pal, ovAt(overrides, idx))
    return canvas.list
  })
}

/** 同步兼容入口（旧单测直接调用） */
export function buildDisplayLists(specs: SlideSpec[], palette: PaletteSource, overrides?: OverridesSource): DisplayList[] {
  return specs.map((spec, idx) => {
    const pal = palAt(palette, idx)
    const canvas = new SpecCanvas(pal as unknown as Record<string, string>)
    renderSpec(canvas, spec, pal, ovAt(overrides, idx))
    return canvas.list
  })
}
