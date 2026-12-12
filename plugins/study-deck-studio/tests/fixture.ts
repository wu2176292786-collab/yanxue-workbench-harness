/**
 * 测试用 PPTX：用 pptxgenjs 现场生成一份「像真实业务页」的演示文稿，
 * 覆盖手术内核必须处理的几类元素：
 *   · 单 run 标题、单 run 数字；
 *   · 多 run 富文本（两段不同粗细/颜色）——用来守住「压平样式」这个硬伤；
 *   · 超过 140 字的正文——用来守住「元素大纲被截断」这个硬伤；
 *   · 带填充和描边的矩形、原生表格、图片（p:pic）；
 *   · 第二页——用来证明改一页不碰另一页。
 */
import { promises as fs } from 'node:fs'
import PptxGenJSModule from 'pptxgenjs'

/**
 * pptxgenjs 的类型声明在 NodeNext 下把默认导出解析成模块命名空间，运行时拿到的却是构造函数。
 * 这里显式声明用到的构造签名，避免为了一个测试夹具去改整个插件的 interop 配置。
 */
interface PptxSlide {
  addText(text: unknown, options?: Record<string, unknown>): void
  addShape(type: string, options?: Record<string, unknown>): void
  addTable(rows: unknown[][], options?: Record<string, unknown>): void
  addImage(options: Record<string, unknown>): void
}

interface PptxCtor {
  new (): {
    defineLayout(layout: { name: string; width: number; height: number }): void
    layout: string
    addSlide(): PptxSlide
    readonly ShapeType: Record<string, string>
    write(props: { outputType: string }): Promise<Buffer | string | ArrayBuffer>
  }
}

const PptxGenJS = PptxGenJSModule as unknown as PptxCtor

/** 1×1 透明 PNG。 */
const TINY_PNG_BASE64 =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg=='

export const LONG_PARAGRAPH =
  '本课程以喀斯特地貌与地下河科考为主线，三天两夜覆盖地质观察、水质采样、溶洞安全演练与成果汇报。' +
  '每日行程均设置行前安全提示与行后复盘，学生按小组完成观察记录表，带队老师负责逐项核对。' +
  '遇极端天气启动备选方案，改到室内实验室完成岩石标本鉴定与水样分析，确保课时与教学目标不受影响。' +
  '全程配备随队医护与应急车辆，出发前完成家长知情同意书与保险登记。'

export const FIXTURE_TEXT = {
  title: '研学实践宝 · 喀斯特科考三日方案',
  richHead: '安全第一：',
  richTail: '每 10 名学生配 1 名带队老师，全程购买意外险。',
  number: '¥ 1,280 / 人',
  long: LONG_PARAGRAPH,
  secondPage: '第二页：行程安排',
}

export async function buildFixtureDeck(filePath: string): Promise<void> {
  const pptx = new PptxGenJS()
  pptx.defineLayout({ name: 'WIDE', width: 13.333, height: 7.5 })
  pptx.layout = 'WIDE'

  const slide = pptx.addSlide()
  slide.addText(FIXTURE_TEXT.title, {
    x: 0.6,
    y: 0.4,
    w: 8.4,
    h: 0.8,
    fontSize: 32,
    bold: true,
    color: '1F2937',
    fontFace: 'PingFang SC',
  })
  // 多 run 富文本：一段加粗红色 + 一段常规灰色。
  slide.addText(
    [
      { text: FIXTURE_TEXT.richHead, options: { bold: true, color: 'B91C1C' } },
      { text: FIXTURE_TEXT.richTail, options: { color: '374151' } },
    ],
    { x: 0.6, y: 1.4, w: 8.4, h: 0.6, fontSize: 16, fontFace: 'PingFang SC' }
  )
  slide.addText(FIXTURE_TEXT.number, {
    x: 0.6,
    y: 2.2,
    w: 3,
    h: 0.7,
    fontSize: 28,
    bold: true,
    color: '0F766E',
    fontFace: 'PingFang SC',
  })
  slide.addText(FIXTURE_TEXT.long, {
    x: 0.6,
    y: 3.1,
    w: 8.4,
    h: 1.6,
    fontSize: 14,
    color: '374151',
    fontFace: 'PingFang SC',
    valign: 'top',
  })
  slide.addShape(pptx.ShapeType.rect, {
    x: 9.4,
    y: 2.2,
    w: 3.3,
    h: 1.2,
    fill: { color: 'EEF2FF' },
    line: { color: '6366F1', width: 1 },
  })
  slide.addTable(
    [
      [{ text: '日期' }, { text: '安排' }],
      [{ text: 'D1' }, { text: '抵达与开营' }],
    ],
    { x: 0.6, y: 5.0, w: 6, h: 0.9, colW: [2, 4], rowH: 0.45, fontSize: 12 }
  )
  slide.addImage({
    data: `image/png;base64,${TINY_PNG_BASE64}`,
    x: 9.4,
    y: 0.4,
    w: 2.4,
    h: 1.4,
  })

  const slide2 = pptx.addSlide()
  slide2.addText(FIXTURE_TEXT.secondPage, {
    x: 0.6,
    y: 0.4,
    w: 8,
    h: 0.8,
    fontSize: 28,
    bold: true,
    color: '1F2937',
    fontFace: 'PingFang SC',
  })

  const buffer = (await pptx.write({ outputType: 'nodebuffer' })) as Buffer
  await fs.writeFile(filePath, buffer)
}
