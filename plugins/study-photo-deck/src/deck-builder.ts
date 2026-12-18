/**
 * 组装器：把「内容大纲 + 版式分配 + 照片资产」拼成 PPTX。
 * 生成后自检：页数、文案纪律（AI 腔/感叹号）、文字量越界估算。
 */
import PptxGenJS from 'pptxgenjs'
import { layouts, PAGE } from './layouts.ts'
import { PptxCanvas, SpecCanvas, OverrideCanvas, type DisplayList, type ItemOverrides } from './canvas.ts'
import type { TreatmentKind } from './treatments.ts'
import { lintCopy, type CopyIssue } from './copy-lint.ts'
import type { Palette } from './palette.ts'

export type SlideSpec =
  | { kind: 'cover'; kicker: string; title: string; subtitle?: string; facts: string[]; photo: string; photoScene?: string }
  | { kind: 'section'; number: string; title: string; items: string[]; photo: string }
  | { kind: 'split'; kicker?: string; heading: string; intro?: string; cards: Array<{ title: string; body: string }>; photo: string; photoSide?: 'left' | 'right'; treatment?: TreatmentKind; seed?: number; treatmentIntensity?: number; photoScene?: string }
  | { kind: 'stats'; heading: string; stats: Array<{ value: string; label: string; caption?: string }>; photo: string; note?: string; kicker?: string; treatment?: TreatmentKind; seed?: number; treatmentIntensity?: number; photoScene?: string }
  | { kind: 'timeline'; heading: string; entries: Array<{ time: string; title: string; detail?: string }>; photo: string; kicker?: string; treatment?: TreatmentKind; seed?: number; treatmentIntensity?: number; photoScene?: string }
  | { kind: 'collage'; kicker?: string; heading: string; body: string; bullets?: string[]; photos: [string, string, string]; treatment?: TreatmentKind; seed?: number; treatmentIntensity?: number; photoScene?: string }
  | { kind: 'rules'; kicker?: string; heading: string; rules: Array<{ title: string; body: string }>; photo: string; treatment?: TreatmentKind; seed?: number; treatmentIntensity?: number; photoScene?: string }
  | { kind: 'closing'; title: string; lines: Array<{ label: string; value: string }>; footnote?: string; photo: string; photoScene?: string }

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

/** 中文按字符宽度估算文字是否可能越界（粗略但专拦明显超量）。 */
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

/** palette 可以是统一配色，也可以是逐页解析函数（工作区「仅本页」刷色用） */
export type PaletteSource = Palette | ((pageIdx: number) => Palette)
const palAt = (src: PaletteSource, idx: number): Palette => (typeof src === 'function' ? src(idx) : src)

/** 文本框位置覆盖：整本一份表或逐页解析函数（与 palette 同模式） */
export type OverridesSource = Record<number, ItemOverrides> | ((pageIdx: number) => ItemOverrides | undefined)
const ovAt = (src: OverridesSource | undefined, idx: number): ItemOverrides => {
  if (!src) return {}
  if (typeof src === 'function') return src(idx) ?? {}
  return src[idx] ?? {}
}

export async function buildDeck(specs: SlideSpec[], palette: PaletteSource, outPath: string, overrides?: OverridesSource): Promise<DeckResult> {
  const pptx = new PptxGenJS()
  pptx.defineLayout({ name: 'WIDE', width: PAGE.w, height: PAGE.h })
  pptx.layout = 'WIDE'

  const warnings: string[] = []
  const allTexts: string[] = []

  for (const [idx, spec] of specs.entries()) {
    const slide = pptx.addSlide()
    allTexts.push(...collectTexts(spec))
    warnings.push(...overflowWarnings(spec))
    renderSpec(new PptxCanvas(slide as never), spec, palAt(palette, idx), ovAt(overrides, idx))
  }

  const copyIssues = lintCopy(allTexts)
  await pptx.writeFile({ fileName: outPath })
  return { path: outPath, pages: specs.length, copyIssues, warnings }
}


/** 单页渲染分发（两个渲染后端共用）。
 *  文本框一律经 OverrideCanvas 编号（即使无覆盖）——HTML 预览的拖拽寻址依赖
 *  显示列表里的 itemId 标注，编号规则必须与导出路径完全一致。 */
function renderSpec(canvas: PptxCanvas | SpecCanvas, spec: SlideSpec, palette: Palette, itemOverrides: ItemOverrides = {}) {
  const wrapped = new OverrideCanvas(canvas, itemOverrides)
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

/** 生成整本 deck 的显示列表（工作区 HTML 实时预览用） */
export function buildDisplayLists(specs: SlideSpec[], palette: PaletteSource, overrides?: OverridesSource): DisplayList[] {
  return specs.map((spec, idx) => {
    const pal = palAt(palette, idx)
    const canvas = new SpecCanvas(pal as unknown as Record<string, string>)
    renderSpec(canvas, spec, pal, ovAt(overrides, idx))
    return canvas.list
  })
}
