import { photoInset } from './photo-view.ts'
/**
 * 版式系统：8 种结构化版式（Canvas 抽象版）。
 *
 * 纪律（用户明确要求）：
 * - 不做「单一底图+一行字」的偷懒页：每页都是 照片+渐变+原生文字+结构化元素 的复合层
 * - 文字全部原生可编辑文本框；照片是独立图片层；渐变是程序生成的透明 PNG 衬底
 * - 配色避开米色/奶油色系
 *
 * 照片两种存在方式：
 * - 叙事大图 bleed：封面/章节/尾页全幅沉浸，不加边框特效
 * - 内容照片 framed：嵌框卡片 + 花式边框特效（撕纸/邮票孔/拍立得/胶片/羽化），
 *   手作感强化「真实活动记录」气质——特效跨页随机过渡，页内统一
 */
import { closeSync, existsSync, openSync, readSync, statSync } from 'node:fs'
import { scrimDataUri } from './png-gradient.ts'
import type { Palette } from './palette.ts'
import type { Canvas } from './canvas.ts'
import { applyTreatment, type TreatmentKind } from './treatments.ts'

/** 交付字体默认微软雅黑（学校/机构多为 Windows+Office/WPS）。 */
let FONT = 'Microsoft YaHei'
export function setFontFace(face: string) { FONT = face }
export function fontFace() { return FONT }

/** 16:9 画布尺寸（英寸） */
export const PAGE = { w: 13.333, h: 7.5 }

let treatmentCacheDir = '.treatment-cache'
export function setTreatmentCacheDir(dir: string) { treatmentCacheDir = dir }
export function getTreatmentCacheDir() { return treatmentCacheDir }

const sizeCache = new Map<string, { w: number; h: number }>()

/** 零拷贝读 PNG/JPEG/WebP 像素尺寸（仅读头部字节并缓存，避免 readFileSync 吞整张 2.6MB 图） */
export function imageSize(path: string): { w: number; h: number } {
  try {
    const st = statSync(path)
    const ck = `${path}|${st.size}|${Math.round(st.mtimeMs)}`
    const hit = sizeCache.get(ck)
    if (hit) return hit
    const fd = openSync(path, 'r')
    try {
      const head = Buffer.allocUnsafe(Math.min(32768, Math.max(64, st.size)))
      const n = readSync(fd, head, 0, head.length, 0)
      let res: { w: number; h: number } | null = null
      if (n >= 24 && head[0] === 0x89 && head[1] === 0x50) {
        res = { w: head.readUInt32BE(16), h: head.readUInt32BE(20) }
      } else if (n >= 30 && head.toString('ascii', 0, 4) === 'RIFF' && head.toString('ascii', 8, 12) === 'WEBP') {
        const chunk = head.toString('ascii', 12, 16)
        if (chunk === 'VP8X' && n >= 30) {
          res = { w: 1 + head.readUIntLE(24, 3), h: 1 + head.readUIntLE(27, 3) }
        } else if (chunk === 'VP8 ' && n >= 30) {
          res = { w: head.readUInt16LE(26) & 0x3fff, h: head.readUInt16LE(28) & 0x3fff }
        } else if (chunk === 'VP8L' && n >= 25) {
          const bits = head.readUInt32LE(21)
          res = { w: (bits & 0x3fff) + 1, h: ((bits >> 14) & 0x3fff) + 1 }
        }
      } else if (n >= 12 && head[0] === 0xff && head[1] === 0xd8) {
        let off = 2
        while (off < n - 9) {
          if (head[off] !== 0xff) { off++; continue }
          const marker = head[off + 1]!
          if (marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc) {
            res = { h: head.readUInt16BE(off + 5), w: head.readUInt16BE(off + 7) }
            break
          }
          const len = head.readUInt16BE(off + 2)
          if (len < 2) break
          off += 2 + len
        }
      }
      const out = res && res.w > 0 && res.h > 0 ? res : { w: 1536, h: 1024 }
      if (sizeCache.size > 512) sizeCache.clear()
      sizeCache.set(ck, out)
      return out
    } finally {
      closeSync(fd)
    }
  } catch {
    return { w: 1536, h: 1024 }
  }
}

export interface PhotoOptions {
  slot?: number
  focusX?: number
  focusY?: number
  treatment?: TreatmentKind
  seed?: number
  treatmentIntensity?: number
  intensity?: number
}

export function photo(canvas: Canvas, path: string | undefined, x: number, y: number, w: number, h: number, opts?: PhotoOptions) {
  if (!path || !existsSync(path)) {
    canvas.addShape('rect', { x, y, w, h, fill: { color: 'E9EEF4' }, line: { color: 'C3CEDD', width: 1 } })
    if (w >= 1.8 && h >= 1.1) {
      const cy = y + h / 2
      canvas.addShape('rect', { x: x + w / 2 - 0.19, y: cy - 0.62, w: 0.38, h: 0.3, fill: { color: 'E9EEF4' }, line: { color: '9FB0C3', width: 1.5 }, rectRadius: 0.04 })
      canvas.addShape('ellipse', { x: x + w / 2 - 0.05, y: cy - 0.54, w: 0.1, h: 0.1, fill: { color: '9FB0C3' }, line: { type: 'none' } })
      canvas.addText('配图待生成', {
        x: x + 0.2, y: cy - 0.2, w: w - 0.4, h: 0.3, fontFace: FONT, fontSize: 12, color: '8494A8', bold: true, align: 'center',
      })
      canvas.addText('生成内容或搜索网络图后自动填充', {
        x: x + 0.2, y: cy + 0.1, w: w - 0.4, h: 0.26, fontFace: FONT, fontSize: 9.5, color: 'A5B2C2', align: 'center',
      })
    }
    return
  }
  const slot = opts?.slot ?? 0
  const view = canvas.photoViews?.[slot]
  const defaultX = opts?.focusX ?? 0.5, defaultY = opts?.focusY ?? 0.5
  const fx = view?.x ?? defaultX, fy = view?.y ?? defaultY
  const zoom = view?.zoom ?? 1
  const intensity = opts?.intensity ?? opts?.treatmentIntensity

  // 干跑预扫描阶段：仅收集待计算特效与全幅底图路径，不做任何像素处理
  if (canvas.collectTreatment || canvas.collectBleedPhoto) {
    if (opts?.treatment && opts.treatment !== 'none') {
      canvas.collectTreatment?.({
        photoPath: path, kind: opts.treatment, aspect: w / h,
        focusX: fx, focusY: fy, zoom, seed: opts.seed ?? 1, cacheDir: treatmentCacheDir,
        intensity, outputMode: canvas.treatmentMode ?? 'preview',
      })
    } else {
      canvas.collectBleedPhoto?.(path)
    }
    return
  }

  let finalPath = path
  let treated = false
  if (opts?.treatment && opts.treatment !== 'none') {
    finalPath = applyTreatment({
      photoPath: path, kind: opts.treatment, aspect: w / h,
      focusX: fx, focusY: fy, zoom, seed: opts.seed ?? 1, cacheDir: treatmentCacheDir,
      intensity, outputMode: canvas.treatmentMode ?? 'preview',
    })
    treated = true
  } else if (canvas.resolveExportPath) {
    finalPath = canvas.resolveExportPath(path)
  }

  const anyCanvas = canvas as { imageExtras?: Record<string, unknown> }
  if (anyCanvas.imageExtras !== undefined) {
    const raw = imageSize(path)
    anyCanvas.imageExtras = {
      src: finalPath, focusX: fx, focusY: fy,
      frame: { slot, source: path, aspect: raw.w / raw.h, zoom, defaultX, defaultY,
        inset: photoInset(opts?.treatment ?? 'none', w / h, opts?.intensity ?? opts?.treatmentIntensity) },
    }
  }

  if (treated) {
    canvas.addImageRaw({
      path: finalPath, x, y, w, h,
      shadow: { type: 'outer', blur: 7, offset: 3, angle: 90, opacity: 0.42, color: '1A2433' },
    })
    return
  }
  const px = imageSize(finalPath)
  const imgAspect = px.w / px.h
  const boxAspect = w / h
  let W: number, H: number
  if (imgAspect > boxAspect) { H = h; W = h * imgAspect } else { W = w; H = w / imgAspect }
  W *= zoom
  H *= zoom
  const cropX = (W - w) * fx
  const cropY = (H - h) * fy
  canvas.addImageRaw({
    path: finalPath, x, y, w: W, h: H,
    sizing: { type: 'crop' as never, x: cropX, y: cropY, w, h },
  })
}

/** 渐变衬底（透明 PNG 拉伸） */
export function scrim(canvas: Canvas, x: number, y: number, w: number, h: number, direction: 'bottom' | 'top' | 'left' | 'right', inkHex: string, maxAlpha = 0.85) {
  const rgb: [number, number, number] = [
    parseInt(inkHex.slice(0, 2), 16),
    parseInt(inkHex.slice(2, 4), 16),
    parseInt(inkHex.slice(4, 6), 16),
  ]
  const dataUri = scrimDataUri({ direction, rgb, maxAlpha })
  const anyCanvas = canvas as { imageExtras?: Record<string, unknown> }
  if (anyCanvas.imageExtras !== undefined) anyCanvas.imageExtras = { dataUri }
  canvas.addImageRaw({ data: dataUri, x, y, w, h })
}

function accentBar(canvas: Canvas, x: number, y: number, color: string, w = 0.5, h = 0.055) {
  canvas.addShape('rect', { x, y, w, h, fill: { color }, line: { type: 'none' } })
}

// ────────────────────────────────────────────────────────────
// 全幅照片同样走照片处理管线。蒙层、文案和取景仍由原版式控制。
function frameOptions(s: PhotoOptions): PhotoOptions {
  return { treatment: s.treatment, seed: s.seed, intensity: s.treatmentIntensity }
}

// 1. 封面：全幅照片 + 底部渐变 + 多层文字结构（默认无边框）
// ────────────────────────────────────────────────────────────
export function cover(canvas: Canvas, p: Palette, content: Pick<PhotoOptions, 'treatment' | 'seed' | 'treatmentIntensity'> & {
  kicker: string
  title: string
  subtitle?: string
  facts: string[]
  photo?: string
}) {
  if (content.photo) {
    photo(canvas, content.photo, 0, 0, PAGE.w, PAGE.h, frameOptions(content))
    scrim(canvas, 0, PAGE.h * 0.38, PAGE.w, PAGE.h * 0.62, 'bottom', p.ink, 0.88)
  } else {
    // 无照片封面(初始占位):品牌墨水底 + 左上 logo 锁标 + 装饰圆,
    // 让"还没生成"的状态也是一件有设计感的迎宾页,而非破图。
    canvas.setBackground(p.ink)
    canvas.addShape('ellipse', { x: 8.6, y: -2.4, w: 7.6, h: 7.6, fill: { color: p.accent }, line: { type: 'none' } })
    canvas.addShape('ellipse', { x: 9.7, y: -1.3, w: 5.4, h: 5.4, fill: { color: p.ink }, line: { type: 'none' } })
    canvas.addShape('rect', { x: 0.9, y: 0.72, w: 0.34, h: 0.34, fill: { color: p.accent }, line: { type: 'none' }, rectRadius: 0.06 })
    canvas.addText('研学实践宝', {
      x: 1.36, y: 0.72, w: 4, h: 0.36, fontFace: FONT, fontSize: 15, color: p.onInk, _textRole: 'onInk', bold: true, align: 'left', charSpacing: 2,
    })
  }
  accentBar(canvas, 0.9, 4.35, p.accent, 0.62, 0.07)
  canvas.addText(content.kicker, {
    x: 0.9, y: 4.52, w: 11, h: 0.4, fontFace: FONT, fontSize: 15, color: p.accent,
    bold: true, charSpacing: 6, align: 'left',
  })
  canvas.addText(content.title, {
    x: 0.86, y: 4.86, w: 11.6, h: 1.2, fontFace: FONT, fontSize: 42, color: p.onInk, _textRole: 'onInk',
    bold: true, align: 'left',
  })
  if (content.subtitle) {
    canvas.addText(content.subtitle, {
      x: 0.9, y: 6.02, w: 11, h: 0.42, fontFace: FONT, fontSize: 16, color: 'E5EAF2', align: 'left',
    })
  }
  const factsText = content.facts.join('   ·   ')
  canvas.addText(factsText, {
    x: 0.9, y: 6.62, w: 11.5, h: 0.4, fontFace: FONT, fontSize: 12.5, color: 'C9D4E3', align: 'left',
  })
  canvas.addShape('rect', { x: 0, y: 0, w: PAGE.w, h: 0.06, fill: { color: p.accent }, line: { type: 'none' } })
}

// ────────────────────────────────────────────────────────────
// 2. 章节页：左照片右深色的版式（大编号，叙事大图无特效）
// ────────────────────────────────────────────────────────────
export function sectionDivider(canvas: Canvas, p: Palette, content: Pick<PhotoOptions, 'treatment' | 'seed' | 'treatmentIntensity'> & {
  number: string
  title: string
  items: string[]
  photo?: string
}) {
  canvas.setBackground(p.ink)
  photo(canvas, content.photo, 0, 0, 7.5, PAGE.h, frameOptions(content))
  scrim(canvas, 5.1, 0, 2.4, PAGE.h, 'right', p.ink, 0.95)
  canvas.addText(content.number, {
    x: 8.0, y: 1.5, w: 4.6, h: 1.9, fontFace: FONT, fontSize: 110, color: p.accent,
    bold: true, align: 'left', transparency: 55,
  })
  accentBar(canvas, 8.08, 3.62, p.accent, 0.55, 0.06)
  canvas.addText(content.title, {
    x: 8.0, y: 3.78, w: 4.8, h: 0.85, fontFace: FONT, fontSize: 32, color: p.onInk, _textRole: 'onInk', bold: true, align: 'left',
  })
  const runs: Array<{ text: string; options: object }> = []
  for (const item of content.items) {
    runs.push({ text: '—  ' + item, options: { breakLine: true, paraSpaceAfter: 10 } })
  }
  canvas.addText(runs as never, {
    x: 8.02, y: 4.85, w: 4.7, h: 2.2, fontFace: FONT, fontSize: 13.5, color: 'C9D4E3', align: 'left', valign: 'top',
  })
}

// ────────────────────────────────────────────────────────────
// 3. 左右分栏：嵌框照片卡 + 内容卡片组（特效版）
// ────────────────────────────────────────────────────────────
export function splitContent(canvas: Canvas, p: Palette, content: {
  kicker?: string
  heading: string
  intro?: string
  cards: Array<{ title: string; body: string }>
  photo?: string
  photoSide?: 'left' | 'right'
  treatment?: TreatmentKind
  seed?: number
  /** 特效强弱 0.3-1.5（默认 1） */
  treatmentIntensity?: number
}) {
  canvas.setBackground(p.paper)
  const side = content.photoSide ?? 'left'
  // 无图降级（2026-12-18）：配图是显式后续步骤，文案阶段的页面不该顶着一个
  // 大灰框见人——没图就收掉照片位，文本通栏，像一页干净的文字版 PPT
  const hasPhoto = Boolean(content.photo)
  if (hasPhoto) {
    // 嵌框照片卡：四边留白，特效边框完整可见
    const pm = 0.5 // 外边距
    const pw = 4.5
    const ph = PAGE.h - pm * 2
    const px = side === 'left' ? pm : PAGE.w - pm - pw
    photo(canvas, content.photo, px, pm, pw, ph, {
      treatment: content.treatment, seed: content.seed, focusY: 0.4, intensity: content.treatmentIntensity })
  }
  const textX = !hasPhoto ? 0.75 : side === 'left' ? 5.55 : 0.75
  const textW = !hasPhoto ? PAGE.w - 1.5 : PAGE.w - textX - (side === 'left' ? 0.75 : 5.55)
  let y = 0.72
  if (content.kicker) {
    canvas.addText(content.kicker, {
      x: textX, y, w: textW, h: 0.35, fontFace: FONT, fontSize: 12, color: p.accent, bold: true, charSpacing: 4,
    })
    y += 0.42
  }
  canvas.addText(content.heading, {
    x: textX, y, w: textW, h: 0.68, fontFace: FONT, fontSize: 27, color: p.text, bold: true,
  })
  accentBar(canvas, textX + 0.02, y + 0.66, p.accent, 0.5, 0.05)
  y += 0.98
  if (content.intro) {
    canvas.addText(content.intro, {
      x: textX, y, w: textW, h: 0.6, fontFace: FONT, fontSize: 12.5, color: p.muted, lineSpacingMultiple: 1.25,
    })
    y += 0.72
  }
  const areaH = PAGE.h - y - 0.5
  const cardH = Math.min(1.62, (areaH - (content.cards.length - 1) * 0.24) / content.cards.length)
  for (let i = 0; i < content.cards.length; i++) {
    const card = content.cards[i]!
    const cy = y + i * (cardH + 0.24)
    canvas.addShape('roundRect', {
      x: textX, y: cy, w: textW, h: cardH, fill: { color: canvas.cardColors?.[i] ?? p.card }, line: { type: 'none' }, rectRadius: 0.09,
    }, i)
    canvas.addShape('rect', {
      x: textX, y: cy, w: 0.07, h: cardH, fill: { color: i % 2 === 0 ? p.accent : p.accent2 }, line: { type: 'none' },
    })
    canvas.addText(card.title, {
      x: textX + 0.3, y: cy + 0.13, w: textW - 0.6, h: 0.38, fontFace: FONT, fontSize: 14.5, color: p.text, bold: true,
    })
    canvas.addText(card.body, {
      x: textX + 0.3, y: cy + 0.52, w: textW - 0.58, h: cardH - 0.62, fontFace: FONT, fontSize: 11.5,
      color: p.muted, lineSpacingMultiple: 1.22, valign: 'top',
    })
  }
}

// ────────────────────────────────────────────────────────────
// 4. 数据速览：嵌框宽幅照片卡 + 标题 + 数据卡片阵（特效版）
// ────────────────────────────────────────────────────────────
export function statGrid(canvas: Canvas, p: Palette, content: {
  kicker?: string
  heading: string
  stats: Array<{ value: string; label: string; caption?: string }>
  photo?: string
  note?: string
  treatment?: TreatmentKind
  seed?: number
  /** 特效强弱 0.3-1.5（默认 1） */
  treatmentIntensity?: number
}) {
  canvas.setBackground(p.paper)
  // 嵌框宽幅照片卡（像一张宽明信片）；无图降级：摘掉 strip，数据阵用整页
  const pm = 0.5
  const stripH = content.photo ? 2.55 : 0
  if (content.photo) {
    photo(canvas, content.photo, pm, pm, PAGE.w - pm * 2, stripH, {
      treatment: content.treatment, seed: content.seed, focusY: 0.35, intensity: content.treatmentIntensity })
  }

  let y = pm + stripH + 0.34
  if (content.kicker) {
    canvas.addText(content.kicker, {
      x: 0.75, y, w: 9, h: 0.32, fontFace: FONT, fontSize: 11.5, color: p.accent, bold: true, charSpacing: 4,
    })
    y += 0.38
  }
  canvas.addText(content.heading, {
    x: 0.75, y, w: 10, h: 0.6, fontFace: FONT, fontSize: 25, color: p.text, bold: true,
  })
  accentBar(canvas, 0.78, y + 0.6, p.accent, 0.5, 0.05)
  y += 0.92

  const n = content.stats.length
  const cols = n <= 4 ? n : Math.ceil(n / 2)
  const rows = Math.ceil(n / cols)
  const gapX = 0.28
  const totalW = PAGE.w - 1.5
  const cardW = (totalW - (cols - 1) * gapX) / cols
  const noteH = content.note ? 0.5 : 0.2
  const availH = PAGE.h - y - noteH - 0.25
  const cardH = Math.min(1.85, (availH - (rows - 1) * 0.24) / rows)
  const startY = y + (availH - (rows * cardH + (rows - 1) * 0.24)) / 2
  for (let i = 0; i < n; i++) {
    const row = Math.floor(i / cols)
    const col = i % cols
    const cx = 0.75 + col * (cardW + gapX)
    const cy = startY + row * (cardH + 0.24)
    const stat = content.stats[i]!
    canvas.addShape('roundRect', {
      x: cx, y: cy, w: cardW, h: cardH, fill: { color: canvas.cardColors?.[i] ?? p.card }, line: { type: 'none' }, rectRadius: 0.08,
    }, i)
    canvas.addShape('rect', {
      x: cx, y: cy, w: cardW, h: 0.07, fill: { color: i % 2 === 0 ? p.accent : p.accent2 }, line: { type: 'none' },
    })
    canvas.addText(stat.value, {
      x: cx + 0.22, y: cy + 0.14, w: cardW - 0.44, h: 0.7, fontFace: FONT, fontSize: 28, color: p.ink, bold: true,
    })
    canvas.addText(stat.label, {
      x: cx + 0.22, y: cy + 0.78, w: cardW - 0.44, h: 0.32, fontFace: FONT, fontSize: 12.5, color: p.text, bold: true,
    })
    if (stat.caption) {
      canvas.addText(stat.caption, {
        x: cx + 0.22, y: cy + 1.1, w: cardW - 0.44, h: cardH - 1.2, fontFace: FONT, fontSize: 9.5, color: p.muted, valign: 'top',
      })
    }
  }
  if (content.note) {
    canvas.addText(content.note, {
      x: 0.75, y: PAGE.h - 0.52, w: totalW, h: 0.36, fontFace: FONT, fontSize: 10.5, color: p.muted,
    })
  }
}

// ────────────────────────────────────────────────────────────
// 5. 行程时间线：嵌框照片卡 + 右侧时间线（特效版）
// ────────────────────────────────────────────────────────────
export function timeline(canvas: Canvas, p: Palette, content: {
  kicker?: string
  heading: string
  entries: Array<{ time: string; title: string; detail?: string }>
  photo?: string
  treatment?: TreatmentKind
  seed?: number
  /** 特效强弱 0.3-1.5（默认 1） */
  treatmentIntensity?: number
}) {
  canvas.setBackground(p.paper)
  const pm = 0.5
  const pw = 3.6
  const hasPhoto = Boolean(content.photo)
  if (hasPhoto) {
    photo(canvas, content.photo, pm, pm, pw, PAGE.h - pm * 2, {
      treatment: content.treatment, seed: content.seed, focusY: 0.35, intensity: content.treatmentIntensity })
  }

  const tx = hasPhoto ? 4.55 : 1.1
  const tw = PAGE.w - tx - (hasPhoto ? 0.75 : 1.1)
  let hy = 0.55
  if (content.kicker) {
    canvas.addText(content.kicker, {
      x: tx, y: hy, w: tw, h: 0.32, fontFace: FONT, fontSize: 11.5, color: p.accent, bold: true, charSpacing: 4,
    })
    hy += 0.38
  }
  canvas.addText(content.heading, {
    x: tx, y: hy, w: tw, h: 0.62, fontFace: FONT, fontSize: 25, color: p.text, bold: true,
  })
  accentBar(canvas, tx + 0.02, hy + 0.6, p.accent, 0.5, 0.05)

  const n = content.entries.length
  const topY = hy + 0.82
  const bottomY = PAGE.h - 0.3
  const step = (bottomY - topY) / n
  // 密度自适应：条目多时按比例压缩字号与间距（实测 11 条不重叠的下限）
  const dense = step < 0.55
  const titleSize = dense ? 12 : 14
  const detailSize = dense ? 9.5 : 10.5
  const timeSize = dense ? 11 : 12.5
  const detailOff = dense ? 0.24 : 0.34
  const dot = dense ? 0.12 : 0.15
  canvas.addShape('rect', {
    x: tx + 1.32, y: topY + 0.1, w: 0.025, h: bottomY - topY - 0.2, fill: { color: 'D8DFE8' }, line: { type: 'none' },
  })
  for (let i = 0; i < n; i++) {
    const e = content.entries[i]!
    const cy = topY + i * step
    canvas.addText(e.time, {
      x: tx, y: cy + 0.02, w: 1.15, h: 0.4, fontFace: FONT, fontSize: timeSize, color: p.accent, bold: true, align: 'right',
    })
    canvas.addShape('ellipse', {
      x: tx + 1.32 - dot / 2 + 0.0125, y: cy + 0.06, w: dot, h: dot, fill: { color: i === 0 || i === n - 1 ? p.accent : p.ink }, line: { type: 'none' },
    })
    canvas.addText(e.title, {
      x: tx + 1.62, y: cy - 0.02, w: tw - 1.7, h: detailOff + 0.06, fontFace: FONT, fontSize: titleSize, color: p.text, bold: true,
    })
    if (e.detail) {
      canvas.addText(e.detail, {
        x: tx + 1.62, y: cy + detailOff, w: tw - 1.7, h: step - detailOff - 0.02, fontFace: FONT, fontSize: detailSize, color: p.muted,
        lineSpacingMultiple: dense ? 1.08 : 1.18, valign: 'top',
      })
    }
  }
}

// ────────────────────────────────────────────────────────────
// 6. 照片拼贴 + 悬浮内容卡（三张照片各自嵌框+特效）
// ────────────────────────────────────────────────────────────
export function collage(canvas: Canvas, p: Palette, content: {
  kicker?: string
  heading: string
  body: string
  bullets?: string[]
  photos?: [string, string, string]
  treatment?: TreatmentKind
  seed?: number
  /** 特效强弱 0.3-1.5（默认 1） */
  treatmentIntensity?: number
}) {
  canvas.setBackground(p.ink)
  const [main, sub1, sub2] = content.photos ?? []
  const anyPhoto = Boolean(main || sub1 || sub2)
  const g = 0.22 // 照片间隔
  if (main && !sub1 && !sub2) {
    // One generated photo fills the canvas. Never show two empty frames or bill for extra images.
    photo(canvas, main, 0, 0, PAGE.w, PAGE.h, frameOptions(content))
    scrim(canvas, 4.6, 0, PAGE.w - 4.6, PAGE.h, 'right', p.ink, 0.55)
  } else if (anyPhoto) {
    // 主图左侧大图 + 右侧上下两张，均嵌框（墨水底衬出边框剪影）
    photo(canvas, main, g, g, 7.3, PAGE.h - g * 2, { treatment: content.treatment, seed: (content.seed ?? 1), intensity: content.treatmentIntensity })
    photo(canvas, sub1, 7.3 + g * 2, g, PAGE.w - 7.3 - g * 3, (PAGE.h - g * 3) / 2, { slot: 1, treatment: content.treatment, seed: (content.seed ?? 1) + 1, intensity: content.treatmentIntensity })
    photo(canvas, sub2, 7.3 + g * 2, (PAGE.h - g * 3) / 2 + g * 2, PAGE.w - 7.3 - g * 3, (PAGE.h - g * 3) / 2, { slot: 2, treatment: content.treatment, seed: (content.seed ?? 1) + 2, intensity: content.treatmentIntensity })
    scrim(canvas, 4.6, 0, 3.3, PAGE.h, 'right', p.ink, 0.6)
  }
  // 悬浮内容卡——无图时居中（整页就是墨底+卡片，干净利落）
  const cardW = 5.35, cardH = 5.4
  const cardX = main && !sub1 && !sub2 ? PAGE.w - cardW - 0.65 : anyPhoto ? 4.75 : (PAGE.w - cardW) / 2, cardY = 1.05
  canvas.addShape('roundRect', {
    x: cardX, y: cardY, w: cardW, h: cardH, fill: { color: canvas.cardColors?.[0] ?? p.card, transparency: 4 }, line: { type: 'none' }, rectRadius: 0.1,
  }, 0)
  canvas.addShape('rect', {
    x: cardX, y: cardY, w: cardW, h: 0.08, fill: { color: p.accent }, line: { type: 'none' },
  })
  let y = cardY + 0.34
  if (content.kicker) {
    canvas.addText(content.kicker, {
      x: cardX + 0.4, y, w: cardW - 0.8, h: 0.32, fontFace: FONT, fontSize: 11.5, color: p.accent, bold: true, charSpacing: 3,
    })
    y += 0.4
  }
  canvas.addText(content.heading, {
    x: cardX + 0.4, y, w: cardW - 0.8, h: 0.62, fontFace: FONT, fontSize: 23, color: p.text, bold: true,
  })
  y += 0.78
  canvas.addText(content.body, {
    x: cardX + 0.4, y, w: cardW - 0.8, h: 1.85, fontFace: FONT, fontSize: 12.5, color: '4B5563',
    lineSpacingMultiple: 1.35, valign: 'top',
  })
  y += 1.95
  if (content.bullets?.length) {
    const runs = content.bullets.map((b) => ({
      text: '▪  ' + b,
      options: { breakLine: true, paraSpaceAfter: 5 } as object,
    }))
    canvas.addText(runs as never, {
      x: cardX + 0.4, y, w: cardW - 0.8, h: cardH - (y - cardY) - 0.3, fontFace: FONT, fontSize: 11.5,
      color: p.text, valign: 'top',
    })
  }
}

// ────────────────────────────────────────────────────────────
// 7. 规则/须知网格：编号芯片 + 嵌框底部宽幅照片卡（特效版）
// ────────────────────────────────────────────────────────────
export function ruleGrid(canvas: Canvas, p: Palette, content: {
  kicker?: string
  heading: string
  rules: Array<{ title: string; body: string }>
  photo?: string
  treatment?: TreatmentKind
  seed?: number
  /** 特效强弱 0.3-1.5（默认 1） */
  treatmentIntensity?: number
}) {
  canvas.setBackground(p.paper)
  const bandH = content.photo ? 1.9 : 0
  const pm = 0.5
  if (content.photo) {
    photo(canvas, content.photo, pm, PAGE.h - bandH - 0.32, PAGE.w - pm * 2, bandH, {
      treatment: content.treatment, seed: content.seed, focusY: 0.38, intensity: content.treatmentIntensity })
  }

  const x0 = 0.75
  let y = 0.52
  if (content.kicker) {
    canvas.addText(content.kicker, {
      x: x0, y, w: 9, h: 0.34, fontFace: FONT, fontSize: 12, color: p.accent, bold: true, charSpacing: 4,
    })
    y += 0.4
  }
  canvas.addText(content.heading, {
    x: x0, y, w: 10.5, h: 0.62, fontFace: FONT, fontSize: 26, color: p.text, bold: true,
  })
  accentBar(canvas, x0 + 0.02, y + 0.6, p.accent, 0.5, 0.05)
  y += 0.96

  const cols = content.rules.length > 4 ? 3 : 2
  const rows = Math.ceil(content.rules.length / cols)
  const availW = PAGE.w - x0 * 2
  const gapX = 0.26
  const cardW = (availW - (cols - 1) * gapX) / cols
  const bottomLimit = PAGE.h - bandH - 0.52
  const cardH = (bottomLimit - y - (rows - 1) * 0.22) / rows
  for (let i = 0; i < content.rules.length; i++) {
    const row = Math.floor(i / cols)
    const col = i % cols
    const cx = x0 + col * (cardW + gapX)
    const cy = y + row * (cardH + 0.22)
    const rule = content.rules[i]!
    canvas.addShape('roundRect', {
      x: cx, y: cy, w: cardW, h: cardH, fill: { color: canvas.cardColors?.[i] ?? p.card }, line: { type: 'none' }, rectRadius: 0.08,
    }, i)
    canvas.addShape('roundRect', {
      x: cx + 0.18, y: cy + 0.18, w: 0.48, h: 0.48, fill: { color: i % 2 === 0 ? p.ink : p.accent }, line: { type: 'none' }, rectRadius: 0.06,
    })
    canvas.addText(String(i + 1).padStart(2, '0'), {
      x: cx + 0.18, y: cy + 0.24, w: 0.48, h: 0.36, fontFace: FONT, fontSize: 13.5, color: p.onInk, _textRole: 'onInk', bold: true, align: 'center',
    })
    canvas.addText(rule.title, {
      x: cx + 0.8, y: cy + 0.18, w: cardW - 1.0, h: 0.46, fontFace: FONT, fontSize: 13, color: p.text, bold: true, valign: 'middle',
    })
    canvas.addText(rule.body, {
      x: cx + 0.8, y: cy + 0.64, w: cardW - 1.02, h: cardH - 0.78, fontFace: FONT, fontSize: 10.5, color: p.muted,
      lineSpacingMultiple: 1.18, valign: 'top',
    })
  }
}

// ────────────────────────────────────────────────────────────
// 8. 尾页：全幅照片 + 深色玻璃信息卡（默认无边框）
// ────────────────────────────────────────────────────────────
export function closing(canvas: Canvas, p: Palette, content: Pick<PhotoOptions, 'treatment' | 'seed' | 'treatmentIntensity'> & {
  title: string
  lines: Array<{ label: string; value: string }>
  footnote?: string
  photo?: string
}) {
  if (content.photo) {
    photo(canvas, content.photo, 0, 0, PAGE.w, PAGE.h, frameOptions(content))
    scrim(canvas, 0, PAGE.h * 0.3, PAGE.w, PAGE.h * 0.7, 'bottom', p.ink, 0.75)
  } else {
    canvas.setBackground(p.ink)
  }
  const cardW = 6.8
  const cardH = 1.9 + content.lines.length * 0.5
  const cardX = (PAGE.w - cardW) / 2
  const cardY = PAGE.h - cardH - 0.72
  canvas.addShape('roundRect', {
    x: cardX, y: cardY, w: cardW, h: cardH, fill: { color: p.ink, transparency: 12 }, line: { type: 'none' }, rectRadius: 0.1,
  })
  canvas.addShape('rect', {
    x: cardX, y: cardY, w: 0.08, h: cardH, fill: { color: p.accent }, line: { type: 'none' },
  })
  canvas.addText(content.title, {
    x: cardX + 0.5, y: cardY + 0.28, w: cardW - 1, h: 0.6, fontFace: FONT, fontSize: 22, color: p.onInk, _textRole: 'onInk', bold: true,
  })
  for (let i = 0; i < content.lines.length; i++) {
    const line = content.lines[i]!
    const ly = cardY + 1.02 + i * 0.5
    canvas.addText(line.label, {
      x: cardX + 0.55, y: ly, w: 1.6, h: 0.4, fontFace: FONT, fontSize: 11.5, color: '9FB3CC', align: 'left',
    })
    canvas.addText(line.value, {
      x: cardX + 2.2, y: ly, w: cardW - 2.7, h: 0.4, fontFace: FONT, fontSize: 12, color: p.onInk, _textRole: 'onInk', bold: true, align: 'left',
    })
  }
  if (content.footnote) {
    canvas.addText(content.footnote, {
      x: cardX + 0.5, y: cardY + cardH - 0.42, w: cardW - 1, h: 0.32, fontFace: FONT, fontSize: 9.5, color: '8296B0', align: 'left',
    })
  }
}

export const layouts = { cover, sectionDivider, splitContent, statGrid, timeline, collage, ruleGrid, closing }
