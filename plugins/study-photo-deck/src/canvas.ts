import type { PhotoFrame, PhotoViews } from './photo-view.ts'
/**
 * Canvas 抽象：版式函数不直接依赖 pptxgenjs，而是画在抽象画布上。
 * 三个实现：
 * - PptxCanvas：委托给真实 pptx 幻灯片（导出）
 * - SpecCanvas：记录为显示列表 JSON（工作区 HTML 实时预览）
 * - TreatmentCollectorCanvas：零像素开销的预扫描画布，收集精确裁切比例供多核 sharp 并发预热
 */
import type { TreatmentRequest } from './treatments.ts'

/** 显示列表图元（工作区预览用，全部英寸单位，页面 13.333x7.5） */
export type DisplayItem =
  | { type: 'rect' | 'roundRect' | 'ellipse'; x: number; y: number; w: number; h: number; fill?: string; line?: string; rectRadius?: number; role?: string; cardIndex?: number }
  | { type: 'text'; x: number; y: number; w: number; h: number; text: string; fontSize: number; fontFace?: string; color: string; bold?: boolean; align?: string; valign?: string; charSpacing?: number; lineSpacingMultiple?: number; bullet?: boolean; role?: string; lowContrast?: boolean; itemId?: string }
  | { type: 'image'; x: number; y: number; w: number; h: number; src: string; focusX: number; focusY: number; frame?: PhotoFrame; shadow?: boolean }
  | { type: 'scrim'; x: number; y: number; w: number; h: number; dataUri: string }

export interface DisplayList {
  background: string
  /** 背景色对应的配色角色（渲染期标注，工作区「点部件刷色」用） */
  backgroundRole?: string
  items: DisplayItem[]
}

/** 版式代码面对的画布接口（宽松类型，pptxgenjs 细节由 PptxCanvas 处理） */
type ImageExtras = { src?: string; focusX?: number; focusY?: number; dataUri?: string; frame?: PhotoFrame }

export interface Canvas {
  textPrefix?: string
  photoViews?: PhotoViews
  cardColors?: Record<number, string>
  setBackground(color: string): void
  addShape(shape: string, opts: Record<string, unknown>, cardIndex?: number): void
  addText(text: string | Array<{ text: string; options?: object }>, opts: Record<string, unknown>): void
  /** 图片原始放置（photo/scrim 帮助函数内部用） */
  addImageRaw(opts: Record<string, unknown>): void
  /** 可选钩子：供 TreatmentCollectorCanvas 预收集需要异步计算的特效与导出底图 */
  collectTreatment?(req: TreatmentRequest): void
  collectBleedPhoto?(path: string): void
  /** 可选钩子：导出期替换大体积全幅 PNG 为 MozJPEG 路径 */
  resolveExportPath?(path: string): string
  /** 特效输出模式：preview 输出极速超小 WebP，export 输出 PPTX 兼容 JPG/PNG */
  readonly treatmentMode?: 'preview' | 'export'
}

/** pptx 实现：直接委托，支持导出期底图优化路径替换 */
export class PptxCanvas implements Canvas {
  readonly treatmentMode = 'export' as const
  private slide: { background?: unknown; addShape: Function; addText: Function; addImage: Function }
  private exportMap?: Map<string, string>
  constructor(
    slide: { background?: unknown; addShape: Function; addText: Function; addImage: Function },
    exportMap?: Map<string, string>,
  ) {
    this.slide = slide
    this.exportMap = exportMap
  }
  setBackground(color: string) { this.slide.background = { color } }
  addShape(shape: string, opts: Record<string, unknown>) { this.slide.addShape(shape as never, opts) }
  addText(text: string, opts: Record<string, unknown>) {
    const { _itemId, _textRole, _lowContrast, ...rest } = opts
    void _itemId; void _textRole; void _lowContrast
    this.slide.addText(text, rest)
  }
  addImageRaw(opts: Record<string, unknown>) { this.slide.addImage(opts) }
  resolveExportPath(path: string): string {
    return this.exportMap?.get(path) ?? path
  }
}

/** 干跑收集器：以 <0.1ms/页 的开销扫描整本版式，提取所有待计算特效与全幅底图 */
export class TreatmentCollectorCanvas implements Canvas {
  readonly treatments: TreatmentRequest[] = []
  readonly bleedPhotos = new Set<string>()
  readonly treatmentMode: 'preview' | 'export'
  constructor(mode: 'preview' | 'export' = 'preview') {
    this.treatmentMode = mode
  }
  setBackground(_color: string) { /* no-op */ }
  addShape(_shape: string, _opts: Record<string, unknown>) { /* no-op */ }
  addText(_text: string | Array<{ text: string; options?: object }>, _opts: Record<string, unknown>) { /* no-op */ }
  addImageRaw(_opts: Record<string, unknown>) { /* no-op */ }
  collectTreatment(req: TreatmentRequest) { this.treatments.push(req) }
  collectBleedPhoto(path: string) { if (path) this.bleedPhotos.add(path) }
}

/** 显示列表记录器：把绘制操作存成 JSON。 */
export class SpecCanvas implements Canvas {
  readonly treatmentMode = 'preview' as const
  list: DisplayList = { background: 'FFFFFF', items: [] }
  private palette?: Record<string, string>
  constructor(palette?: Record<string, string>) { this.palette = palette }
  private roleFor(hex: string | undefined, kind: 'fill' | 'text'): string | undefined {
    if (!hex || !this.palette) return undefined
    const up = hex.toUpperCase()
    const order = kind === 'fill'
      ? ['ink', 'accent', 'accent2', 'paper', 'muted', 'text', 'onInk']
      : ['text', 'muted', 'onInk', 'accent', 'accent2', 'ink', 'card', 'paper']
    return order.find((r) => (this.palette![r] ?? '').toUpperCase() === up)
  }
  setBackground(color: string) {
    this.list.background = color
    this.list.backgroundRole = this.roleFor(color, 'fill')
  }
  addShape(shape: string, opts: Record<string, unknown>, cardIndex?: number) {
    const fill = (opts.fill as { color?: string } | undefined)?.color
    const line = (opts.line as { color?: string } | undefined)?.color
    this.list.items.push({
      type: shape as 'rect', x: num(opts.x), y: num(opts.y), w: num(opts.w), h: num(opts.h),
      fill, line, rectRadius: opts.rectRadius as number | undefined,
      cardIndex, role: cardIndex === undefined ? this.roleFor(fill, 'fill') : 'card',
    })
  }
  addText(text: string | Array<{ text: string; options?: { breakLine?: boolean } }>, opts: Record<string, unknown>) {
    let plain = ''
    if (typeof text === 'string') plain = text
    else {
      for (const run of text) {
        plain += run.text
        if (run.options?.breakLine) plain += '\n'
      }
    }
    this.list.items.push({
      type: 'text', x: num(opts.x), y: num(opts.y), w: num(opts.w), h: num(opts.h),
      text: plain, fontSize: num(opts.fontSize), fontFace: opts.fontFace as string | undefined, color: String(opts.color ?? '000000'),
      bold: Boolean(opts.bold), align: opts.align as string | undefined, valign: opts.valign as string | undefined,
      charSpacing: opts.charSpacing as number | undefined,
      lineSpacingMultiple: opts.lineSpacingMultiple as number | undefined,
      bullet: Boolean(opts.bullet),
      // 明确的文字用途优先，混合色和同色的不同对象不能按色值反推。
      role: typeof opts._textRole === 'string' ? opts._textRole : this.roleFor(String(opts.color ?? ''), 'text'),
      lowContrast: opts._lowContrast === true || undefined,
      itemId: opts._itemId as string | undefined,
    })
  }
  imageExtras: ImageExtras = {}
  addImageRaw(opts: Record<string, unknown>) {
    const dataUri = this.imageExtras.dataUri ?? (typeof opts.data === 'string' ? opts.data : undefined)
    if (dataUri) {
      this.list.items.push({
        type: 'scrim', x: num(opts.x), y: num(opts.y), w: num(opts.w), h: num(opts.h), dataUri,
      })
    } else {
      const src = this.imageExtras.src ?? (typeof opts.path === 'string' ? opts.path : '')
      if (src) {
        this.list.items.push({
          type: 'image', x: num(opts.x), y: num(opts.y),
          w: num((opts.sizing as { w?: number })?.w ?? opts.w),
          h: num((opts.sizing as { h?: number })?.h ?? opts.h),
          frame: this.imageExtras.frame,
          src,
          focusX: this.imageExtras.focusX ?? 0.5, focusY: this.imageExtras.focusY ?? 0.5,
          shadow: Boolean(opts.shadow),
        })
      }
    }
    this.imageExtras = {}
  }
}

function num(v: unknown): number { return typeof v === 'number' ? v : Number(v ?? 0) }

export type ItemOverrides = Record<string, { dx: number; dy: number }>

/**
 * 位置覆盖装饰器：包住任意渲染后端（PptxCanvas / SpecCanvas / TreatmentCollectorCanvas），
 * 完整透传 imageExtras 与 collector/export 钩子。
 */
export class OverrideCanvas implements Canvas {
  textPrefix = ''
  private ordinal = 0
  private inner: Canvas
  private overrides: ItemOverrides
  private maxItems: number
  constructor(inner: Canvas, overrides: ItemOverrides, maxItems = 100) {
    this.inner = inner
    this.overrides = overrides
    this.maxItems = maxItems
  }
  get imageExtras(): ImageExtras | undefined {
    return (this.inner as SpecCanvas).imageExtras
  }
  set imageExtras(val: ImageExtras | undefined) {
    if ('imageExtras' in this.inner && val !== undefined) {
      ;(this.inner as SpecCanvas).imageExtras = val
    }
  }
  setBackground(color: string) { this.inner.setBackground(color) }
  addShape(shape: string, opts: Record<string, unknown>, cardIndex?: number) { this.inner.addShape(shape, opts, cardIndex) }
  addText(text: string | Array<{ text: string; options?: object }>, opts: Record<string, unknown>) {
    const id = this.textPrefix + 't' + this.ordinal++
    const ov = this.ordinal <= this.maxItems ? this.overrides[id] : undefined
    const x = num(opts.x) + (ov?.dx ?? 0)
    const y = num(opts.y) + (ov?.dy ?? 0)
    this.inner.addText(text as never, { ...opts, x, y, _itemId: id })
  }
  addImageRaw(opts: Record<string, unknown>) { this.inner.addImageRaw(opts) }
  collectTreatment = undefined as Canvas['collectTreatment']
  collectBleedPhoto = undefined as Canvas['collectBleedPhoto']
  get treatmentMode(): 'preview' | 'export' | undefined {
    return this.inner.treatmentMode
  }
  resolveExportPath(path: string): string {
    return this.inner.resolveExportPath ? this.inner.resolveExportPath(path) : path
  }
}

// 若内层是收集器，则在 OverrideCanvas 上动态挂接收集方法，保持 layouts.ts 零耦合判断
export function wrapWithOverrides(inner: Canvas, overrides: ItemOverrides): Canvas {
  const wrapped = new OverrideCanvas(inner, overrides)
  if (inner.collectTreatment) wrapped.collectTreatment = (req) => inner.collectTreatment!(req)
  if (inner.collectBleedPhoto) wrapped.collectBleedPhoto = (p) => inner.collectBleedPhoto!(p)
  return wrapped
}
