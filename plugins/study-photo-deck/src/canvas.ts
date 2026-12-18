/**
 * Canvas 抽象：版式函数不直接依赖 pptxgenjs，而是画在抽象画布上。
 * 两个实现：
 * - PptxCanvas：委托给真实 pptx 幻灯片（导出）
 * - SpecCanvas：记录为显示列表 JSON（工作区 HTML 实时预览）
 * 同一套版式代码，两个渲染目标，预览与导出永远一致。
 */

/** 显示列表图元（工作区预览用，全部英寸单位，页面 13.333x7.5） */
export type DisplayItem =
  | { type: 'rect' | 'roundRect' | 'ellipse'; x: number; y: number; w: number; h: number; fill?: string; line?: string; rectRadius?: number; role?: string }
  | { type: 'text'; x: number; y: number; w: number; h: number; text: string; fontSize: number; color: string; bold?: boolean; align?: string; valign?: string; charSpacing?: number; lineSpacingMultiple?: number; bullet?: boolean; role?: string; itemId?: string }
  | { type: 'image'; x: number; y: number; w: number; h: number; src: string; focusX: number; focusY: number; shadow?: boolean }
  | { type: 'scrim'; x: number; y: number; w: number; h: number; dataUri: string }

export interface DisplayList {
  background: string
  /** 背景色对应的配色角色（渲染期标注，工作区「点部件刷色」用） */
  backgroundRole?: string
  items: DisplayItem[]
}

/** 版式代码面对的画布接口（宽松类型，pptxgenjs 细节由 PptxCanvas 处理） */
export interface Canvas {
  setBackground(color: string): void
  addShape(shape: string, opts: Record<string, unknown>): void
  addText(text: string | Array<{ text: string; options?: object }>, opts: Record<string, unknown>): void
  /** 图片原始放置（photo/scrim 帮助函数内部用） */
  addImageRaw(opts: Record<string, unknown>): void
}

/** pptx 实现：直接委托 */
export class PptxCanvas implements Canvas {
  private slide: { background?: unknown; addShape: Function; addText: Function; addImage: Function }
  constructor(slide: { background?: unknown; addShape: Function; addText: Function; addImage: Function }) { this.slide = slide }
  setBackground(color: string) { this.slide.background = { color } }
  addShape(shape: string, opts: Record<string, unknown>) { this.slide.addShape(shape as never, opts) }
  addText(text: string, opts: Record<string, unknown>) {
    const { _itemId, ...rest } = opts
    void _itemId
    this.slide.addText(text, rest)
  }
  addImageRaw(opts: Record<string, unknown>) { this.slide.addImage(opts) }
}

/** 显示列表记录器：把绘制操作存成 JSON。
 *  构造时传入当前页 palette 后，绘制期自动标注每个图元的配色角色（item.role）——
 *  颜色→角色的反查只能在渲染期做：彼时 palette 是确定上下文，填充色确实来自角色。
 *  （工作区「点部件刷色」依赖这个标注；事后按 hex 反查会被同色多义/覆盖错位坑。） */
export class SpecCanvas implements Canvas {
  list: DisplayList = { background: 'FFFFFF', items: [] }
  private palette?: Record<string, string>
  constructor(palette?: Record<string, string>) { this.palette = palette }
  /** 面状元素与文字的反查优先级不同：白色填充应是 card/paper, 白色文字应是 onInk */
  private roleFor(hex: string | undefined, kind: 'fill' | 'text'): string | undefined {
    if (!hex || !this.palette) return undefined
    const up = hex.toUpperCase()
    const order = kind === 'fill'
      ? ['card', 'ink', 'accent', 'accent2', 'paper', 'muted', 'text', 'onInk']
      : ['text', 'muted', 'onInk', 'accent', 'accent2', 'ink', 'card', 'paper']
    return order.find((r) => (this.palette![r] ?? '').toUpperCase() === up)
  }
  setBackground(color: string) {
    this.list.background = color
    this.list.backgroundRole = this.roleFor(color, 'fill')
  }
  addShape(shape: string, opts: Record<string, unknown>) {
    const fill = (opts.fill as { color?: string } | undefined)?.color
    const line = (opts.line as { color?: string } | undefined)?.color
    this.list.items.push({
      type: shape as 'rect', x: num(opts.x), y: num(opts.y), w: num(opts.w), h: num(opts.h),
      fill, line, rectRadius: opts.rectRadius as number | undefined,
      role: this.roleFor(fill, 'fill'),
    })
  }
  addText(text: string | Array<{ text: string; options?: { breakLine?: boolean } }>, opts: Record<string, unknown>) {
    // pptxgenjs 的 runs 数组 → 预览用纯文本（按 breakLine 拼换行）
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
      text: plain, fontSize: num(opts.fontSize), color: String(opts.color ?? '000000'),
      bold: Boolean(opts.bold), align: opts.align as string | undefined, valign: opts.valign as string | undefined,
      charSpacing: opts.charSpacing as number | undefined,
      lineSpacingMultiple: opts.lineSpacingMultiple as number | undefined,
      bullet: Boolean(opts.bullet),
      role: this.roleFor(String(opts.color ?? ''), 'text'),
      itemId: opts._itemId as string | undefined,
    })
  }
  /** 图片 recording：photo() 帮助函数会额外写入 src/focus 字段（见 imageExtras） */
  imageExtras: { src?: string; focusX?: number; focusY?: number; dataUri?: string } = {}
  addImageRaw(opts: Record<string, unknown>) {
    if (this.imageExtras.dataUri) {
      this.list.items.push({
        type: 'scrim', x: num(opts.x), y: num(opts.y), w: num(opts.w), h: num(opts.h), dataUri: this.imageExtras.dataUri,
      })
    } else {
      this.list.items.push({
        type: 'image', x: num(opts.x), y: num(opts.y), w: num(opts.w), h: num(opts.h),
        src: this.imageExtras.src ?? String(opts.path ?? ''),
        focusX: this.imageExtras.focusX ?? 0.5, focusY: this.imageExtras.focusY ?? 0.5,
        shadow: Boolean(opts.shadow),
      })
    }
    this.imageExtras = {}
  }
}

function num(v: unknown): number { return typeof v === 'number' ? v : Number(v ?? 0) }

/** 文本框位置覆盖：itemId → 偏移量（英寸，相对版式原位置） */
export type ItemOverrides = Record<string, { dx: number; dy: number }>

/**
 * 位置覆盖装饰器：包住任意渲染后端（PptxCanvas 导出 / SpecCanvas 预览），
 * 文本框按渲染序编号（t0/t1/…同一版式同一内容序恒定），命中覆盖表时叠加偏移。
 *
 * 为什么在这一层而不是 HTML 层：用户在预览里拖动文本框，导出的 PPTX 必须一致——
 * 装饰两个后端共用的绘制入口，一处数据两处生效，永不漂移。
 * itemId 通过 _itemId 透传给 SpecCanvas 标注进显示列表（HTML 拖拽寻址用），
 * PptxCanvas 会忽略多余字段。
 */
export class OverrideCanvas implements Canvas {
  private ordinal = 0
  private inner: Canvas
  private overrides: ItemOverrides
  /** 页内文本框编号上界保护：override 表只认 t0..t99，防脏数据爆炸 */
  private maxItems: number
  constructor(inner: Canvas, overrides: ItemOverrides, maxItems = 100) {
    this.inner = inner
    this.overrides = overrides
    this.maxItems = maxItems
  }
  setBackground(color: string) { this.inner.setBackground(color) }
  addShape(shape: string, opts: Record<string, unknown>) { this.inner.addShape(shape, opts) }
  addText(text: string | Array<{ text: string; options?: object }>, opts: Record<string, unknown>) {
    const id = 't' + this.ordinal++
    const ov = this.ordinal <= this.maxItems ? this.overrides[id] : undefined
    const x = num(opts.x) + (ov?.dx ?? 0)
    const y = num(opts.y) + (ov?.dy ?? 0)
    this.inner.addText(text as never, { ...opts, x, y, _itemId: id })
  }
  addImageRaw(opts: Record<string, unknown>) { this.inner.addImageRaw(opts) }
}
