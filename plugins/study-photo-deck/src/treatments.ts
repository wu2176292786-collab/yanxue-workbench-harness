/**
 * 照片花式边框引擎（纯像素处理，零依赖）。
 *
 * 每种特效产出一张带 alpha 的 PNG：透明区域在 PPTX 和 HTML 预览里
 * 都会正确透出底层背景，因此特效可以叠加在任何版式上。
 *
 * 关键设计：特效管线先把照片像素裁到目标版框的宽高比，再做效果。
 * 这样输出 PNG 与版框比例一致，PPT 层的 cover 裁切退化为零裁切，
 * 邮票孔、撕纸边、拍立得白框都不会被二次裁掉。
 */
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { decodePng, type RgbaImage } from './png-codec.ts'
import { encodePng } from './png-gradient.ts'

export type TreatmentKind = 'none' | 'fade' | 'torn' | 'stamp' | 'polaroid' | 'film' | 'rounded' | 'frame' | 'vignette' | 'tape'

export const TREATMENTS: Array<{ kind: TreatmentKind; label: string }> = [
  { kind: 'none', label: '原边' },
  { kind: 'fade', label: '渐变羽化' },
  { kind: 'torn', label: '撕纸边' },
  { kind: 'stamp', label: '邮票孔' },
  { kind: 'polaroid', label: '拍立得' },
  { kind: 'film', label: '胶片齿孔' },
  { kind: 'rounded', label: '圆角' },
  { kind: 'frame', label: '细相框' },
  { kind: 'vignette', label: '暗角聚焦' },
  { kind: 'tape', label: '胶带贴角' },
]

/** 随机过渡池：这些特效参与跨页随机分配（none/rounded 太素，作保底不参与） */
export const RANDOM_POOL: TreatmentKind[] = ['fade', 'torn', 'stamp', 'polaroid', 'film', 'frame', 'vignette', 'tape']

/**
 * 版框宽高比适配：框类特效在极端比例下会毁灭构图。
 * - 超宽条(≥2.5)：白框类(邮票/拍立得/相框)会把照片挤成细缝，胶带贴角在窄条上也突兀，
 *   只用边缘类特效+胶片+暗角
 * - 高瘦条(≤0.75)：胶片的上下黑条构图失衡，排除
 * 实测教训：stats 4.84:1 宽条分到邮票特效，照片被白边挤成一条细缝。
 */
export function suitableTreatments(aspect: number): TreatmentKind[] {
  if (aspect >= 2.5) return ['fade', 'torn', 'film', 'vignette']
  if (aspect <= 0.75) return ['fade', 'torn', 'stamp', 'polaroid', 'frame', 'vignette', 'tape']
  return RANDOM_POOL
}

/** mulberry32 种子随机数——同一种子同一序列，保证导出可复现 */
export function rng(seed: number): () => number {
  let a = seed >>> 0
  return () => {
    a = (a + 0x6d2b79f5) >>> 0
    let t = a
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

function makeCanvas(width: number, height: number, rgba: [number, number, number, number]): RgbaImage {
  const data = Buffer.alloc(width * height * 4)
  for (let i = 0; i < width * height; i++) {
    data[i * 4] = rgba[0]; data[i * 4 + 1] = rgba[1]; data[i * 4 + 2] = rgba[2]; data[i * 4 + 3] = rgba[3]
  }
  return { width, height, data }
}

function paste(dst: RgbaImage, src: RgbaImage, ox: number, oy: number) {
  for (let y = 0; y < src.height; y++) {
    const dy = y + oy
    if (dy < 0 || dy >= dst.height) continue
    for (let x = 0; x < src.width; x++) {
      const dx = x + ox
      if (dx < 0 || dx >= dst.width) continue
      const si = (y * src.width + x) * 4
      const di = (dy * dst.width + dx) * 4
      const sa = src.data[si + 3]! / 255
      const da = dst.data[di + 3]! / 255
      const oa = sa + da * (1 - sa)
      if (oa === 0) continue
      for (let c = 0; c < 3; c++) {
        dst.data[di + c] = Math.round((src.data[si + c]! * sa + dst.data[di + c]! * da * (1 - sa)) / oa)
      }
      dst.data[di + 3] = Math.round(oa * 255)
    }
  }
}

/** 像素级 cover 裁切到目标宽高比。fx/fy 焦点 0..1 */
export function cropToAspect(img: RgbaImage, aspect: number, fx = 0.5, fy = 0.5): RgbaImage {
  const cur = img.width / img.height
  if (Math.abs(cur - aspect) < 0.005) return img
  let cw: number, ch: number
  if (cur > aspect) { ch = img.height; cw = Math.round(img.height * aspect) }
  else { cw = img.width; ch = Math.round(img.width / aspect) }
  const ox = Math.round((img.width - cw) * fx)
  const oy = Math.round((img.height - ch) * fy)
  const out = makeCanvas(cw, ch, [0, 0, 0, 0])
  for (let y = 0; y < ch; y++) {
    for (let x = 0; x < cw; x++) {
      const si = ((y + oy) * img.width + (x + ox)) * 4
      const di = (y * cw + x) * 4
      out.data[di] = img.data[si]!
      out.data[di + 1] = img.data[si + 1]!
      out.data[di + 2] = img.data[si + 2]!
      out.data[di + 3] = img.data[si + 3]!
    }
  }
  return out
}

/** 双线性缩放（拍立得/邮票需要把照片缩进框内） */
export function resize(img: RgbaImage, w: number, h: number): RgbaImage {
  const out = makeCanvas(w, h, [0, 0, 0, 0])
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const sx = (x / w) * img.width
      const sy = (y / h) * img.height
      const x0 = Math.min(Math.floor(sx), img.width - 1)
      const y0 = Math.min(Math.floor(sy), img.height - 1)
      const x1 = Math.min(x0 + 1, img.width - 1)
      const y1 = Math.min(y0 + 1, img.height - 1)
      const ax = sx - x0, ay = sy - y0
      const di = (y * w + x) * 4
      for (let c = 0; c < 4; c++) {
        const v00 = img.data[(y0 * img.width + x0) * 4 + c]!
        const v10 = img.data[(y0 * img.width + x1) * 4 + c]!
        const v01 = img.data[(y1 * img.width + x0) * 4 + c]!
        const v11 = img.data[(y1 * img.width + x1) * 4 + c]!
        out.data[di + c] = Math.round(v00 * (1 - ax) * (1 - ay) + v10 * ax * (1 - ay) + v01 * (1 - ax) * ay + v11 * ax * ay)
      }
    }
  }
  return out
}

// ── 特效实现（intensity 0.3-1.5：1=标准效果，<1 收敛，>1 夸张） ─────────────

/** 渐变羽化：四边 alpha 渐隐入背景（smoothstep 曲线） */
function fxFade(img: RgbaImage, rand: () => number, intensity = 1): RgbaImage {
  const depth = Math.round(Math.min(img.width, img.height) * (0.09 + rand() * 0.04) * intensity)
  if (depth < 1) return img
  for (let y = 0; y < img.height; y++) {
    for (let x = 0; x < img.width; x++) {
      const d = Math.min(x, y, img.width - 1 - x, img.height - 1 - y)
      if (d >= depth) continue
      const t = d / depth
      const s = t * t * (3 - 2 * t) // smoothstep
      const i = (y * img.width + x) * 4
      img.data[i + 3] = Math.round(img.data[i + 3]! * s)
    }
  }
  return img
}

/** 撕纸边：双层噪声不规则撕裂 + 2px 半透明白色纤维茬 */
function fxTorn(img: RgbaImage, rand: () => number, intensity = 1): RgbaImage {
  const { width: w, height: h } = img
  const maxDepth = Math.round(Math.min(w, h) * 0.045 * intensity)
  // 每条边一条撕裂曲线：粗随机游走 + 细抖动
  function tearLine(len: number): Float64Array {
    const line = new Float64Array(len)
    let v = maxDepth * 0.5
    for (let i = 0; i < len; i++) {
      v += (rand() - 0.5) * maxDepth * 0.24
      v = Math.max(maxDepth * 0.25, Math.min(maxDepth, v))
      line[i] = v + (rand() - 0.5) * maxDepth * 0.3
    }
    return line
  }
  const top = tearLine(w), bottom = tearLine(w), left = tearLine(h), right = tearLine(h)
  const fiber = 2
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const i = (y * w + x) * 4
      const dt = top[x]! - y              // >0 在撕裂线外侧
      const db = bottom[x]! - (h - 1 - y)
      const dl = left[y]! - x
      const dr = right[y]! - (w - 1 - x)
      const outside = Math.max(dt, db, dl, dr)
      if (outside > 0) {
        img.data[i + 3] = 0
      } else if (outside > -fiber - 1) {
        // 纤维茬：往白色混、alpha 略降，模拟相纸撕裂的白芯
        const t = Math.min(1, (outside + fiber + 1) / (fiber + 1))
        for (let c = 0; c < 3; c++) img.data[i + c] = Math.round(img.data[i + c]! + (255 - img.data[i + c]!) * (1 - t) * 0.75)
        img.data[i + 3] = Math.round(img.data[i + 3]! * (0.45 + 0.55 * t))
      }
    }
  }
  return img
}

/** 邮票孔：白色齿孔边。照片先进白框，再沿外缘打半圆孔 */
function fxStamp(img: RgbaImage, rand: () => number, intensity = 1): RgbaImage {
  void rand
  const m = Math.max(2, Math.round(img.width * 0.035 * intensity)) // 白边宽
  const W = img.width + m * 2
  const H = img.height + m * 2
  const out = makeCanvas(W, H, [252, 251, 248, 255]) // 纸白（微暖避免死白）
  paste(out, img, m, m)
  const r = Math.max(3, Math.round(m * 0.52))
  const spacing = r * 2.3
  const holes: Array<[number, number]> = []
  for (let x = spacing / 2; x < W; x += spacing) { holes.push([x, 0], [x, H - 1]) }
  for (let y = spacing / 2; y < H; y += spacing) { holes.push([0, y], [W - 1, y]) }
  for (const [cx, cy] of holes) {
    const x0 = Math.max(0, Math.floor(cx - r)), x1 = Math.min(W - 1, Math.ceil(cx + r))
    const y0 = Math.max(0, Math.floor(cy - r)), y1 = Math.min(H - 1, Math.ceil(cy + r))
    for (let y = y0; y <= y1; y++) {
      for (let x = x0; x <= x1; x++) {
        const d = Math.hypot(x - cx, y - cy)
        const i = (y * W + x) * 4
        if (d <= r - 1) out.data[i + 3] = 0
        else if (d <= r) out.data[i + 3] = Math.round(out.data[i + 3]! * (d - (r - 1))) // 1px 抗锯齿
      }
    }
  }
  return out
}

/** 拍立得：白框，下边加宽（留出写字空间的传统比例） */
function fxPolaroid(img: RgbaImage, rand: () => number, intensity = 1): RgbaImage {
  void rand
  const side = Math.max(2, Math.round(img.width * 0.045 * intensity))
  const bottom = Math.max(2, Math.round(img.width * 0.14 * intensity))
  const W = img.width + side * 2
  const H = img.height + side + bottom
  const out = makeCanvas(W, H, [253, 252, 249, 255])
  paste(out, img, side, side)
  return out
}

/** 胶片齿孔：上下黑条 + 矩形齿孔穿透 */
function fxFilm(img: RgbaImage, rand: () => number, intensity = 1): RgbaImage {
  void rand
  const bar = Math.max(2, Math.round(img.height * 0.125 * intensity))
  const W = img.width
  const H = img.height + bar * 2
  const out = makeCanvas(W, H, [24, 24, 26, 255])
  paste(out, img, 0, bar)
  const hw = Math.round(bar * 0.52)
  const hh = Math.round(bar * 0.58)
  const spacing = hw * 2.6
  for (let x = Math.round(spacing / 2); x < W - hw; x += spacing) {
    for (const cy of [Math.round(bar / 2), Math.round(H - bar / 2)]) {
      for (let y = cy - Math.round(hh / 2); y < cy + Math.round(hh / 2); y++) {
        for (let xx = x; xx < x + hw; xx++) {
          if (y >= 0 && y < H && xx >= 0 && xx < W) out.data[(y * W + xx) * 4 + 3] = 0
        }
      }
    }
  }
  return out
}

/** 圆角：外缘 alpha 裁掉，2px 过渡 */
function fxRounded(img: RgbaImage, rand: () => number, intensity = 1): RgbaImage {
  void rand
  const r = Math.round(Math.min(img.width, img.height) * 0.07 * intensity)
  const { width: w, height: h } = img
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const cx = x < r ? r : x >= w - r ? w - r - 1 : x
      const cy = y < r ? r : y >= h - r ? h - r - 1 : y
      if (cx === x && cy === y) continue
      const d = Math.hypot(x - cx, y - cy)
      if (d <= r) continue
      const i = (y * w + x) * 4
      const over = d - r
      if (over >= 2) img.data[i + 3] = 0
      else img.data[i + 3] = Math.round(img.data[i + 3]! * (1 - over / 2))
    }
  }
  return img
}

/** 细相框：纸白窄边，无孔无齿——比邮票素净，适合正式版面 */
function fxFrame(img: RgbaImage, rand: () => number, intensity = 1): RgbaImage {
  void rand
  const m = Math.max(2, Math.round(img.width * 0.03 * intensity))
  const W = img.width + m * 2
  const H = img.height + m * 2
  const out = makeCanvas(W, H, [252, 251, 248, 255])
  paste(out, img, m, m)
  return out
}

/** 暗角聚焦：四角径向压暗，视线收向画面中心。不改画布、不动 alpha——
 *  唯一直接修饰照片像素的特效，宽幅条上尤其能救松散的构图。 */
function fxVignette(img: RgbaImage, rand: () => number, intensity = 1): RgbaImage {
  void rand
  const { width: w, height: h } = img
  const cx = w / 2, cy = h / 2
  const maxDist = Math.hypot(cx, cy)
  // 强度控制暗化起点（越强越靠中心开始）与深度
  const start = Math.max(0.3, 0.62 - 0.12 * intensity)
  const depth = Math.min(0.72, 0.42 * intensity)
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const d = Math.hypot(x - cx, y - cy) / maxDist
      if (d <= start) continue
      const t = (d - start) / (1 - start)
      const s = t * t * (3 - 2 * t)
      const dim = 1 - depth * s
      const i = (y * w + x) * 4
      for (let c = 0; c < 3; c++) img.data[i + c] = Math.round(img.data[i + c]! * dim)
    }
  }
  return img
}

/** 胶带贴角：手账风——两个上角各贴一条半透米黄胶带（旋转矩形+轻噪点）。
 *  研学「真实活动记录」气质最强的一味，贴在照片上部边缘内侧，不改画布。 */
function fxTape(img: RgbaImage, rand: () => number, intensity = 1): RgbaImage {
  const { width: w, height: h } = img
  const tapeW = Math.max(6, Math.round(w * 0.024 * intensity))   // 胶带宽度
  const tapeL = Math.round(w * 0.13)                              // 胶带长度（固定比例, 强度不改长度防出界）
  const alpha = Math.min(0.78, 0.42 + 0.22 * intensity)           // 不透明度随强度
  // 胶带底色：半透米黄（仿真美纹纸）
  const tr = 236, tg = 224, tb = 188
  // 两条胶带: [中心x比例, 中心y比例, 旋转角rad]
  const strips: Array<[number, number, number]> = [
    [0.085, 0.012, -Math.PI / 5.2],  // 左上, 右下倾
    [0.915, 0.012, Math.PI / 5.2],   // 右上, 左下倾
  ]
  for (const [pxr, pyr, angle] of strips) {
    const cx = pxr * w, cy = pyr * h
    const cos = Math.cos(angle), sin = Math.sin(angle)
    // 包围盒（旋转后）: 半长 hl, 半宽 hw
    const hl = tapeL / 2, hw = tapeW / 2
    const extX = Math.abs(hl * cos) + Math.abs(hw * sin) + 1
    const extY = Math.abs(hl * sin) + Math.abs(hw * cos) + 1
    const x0 = Math.max(0, Math.floor(cx - extX)), x1 = Math.min(w - 1, Math.ceil(cx + extX))
    const y0 = Math.max(0, Math.floor(cy - extY)), y1 = Math.min(h - 1, Math.ceil(cy + extY))
    for (let y = y0; y <= y1; y++) {
      for (let x = x0; x <= x1; x++) {
        // 逆变换到胶带局部坐标
        const dx = x - cx, dy = y - cy
        const lx = dx * cos + dy * sin
        const ly = -dx * sin + dy * cos
        if (Math.abs(lx) > hl || Math.abs(ly) > hw) continue
        // 边缘 1px 羽化 + 纵向轻噪点纹理（美纹纸纤维感）
        const edgeFade = Math.min(1, Math.min(hl - Math.abs(lx), hw - Math.abs(ly)))
        if (edgeFade <= 0) continue
        const noise = 0.9 + rand() * 0.1
        const a = alpha * Math.min(1, edgeFade) * noise
        const i = (y * w + x) * 4
        const sa = img.data[i + 3]! / 255
        if (sa === 0) continue
        for (const [c, tv] of [[0, tr], [1, tg], [2, tb]] as Array<[number, number]>) {
          img.data[i + c] = Math.round(img.data[i + c]! * (1 - a) + tv * a)
        }
      }
    }
  }
  return img
}

const EFFECTS: Record<Exclude<TreatmentKind, 'none'>, (img: RgbaImage, rand: () => number, intensity?: number) => RgbaImage> = {
  fade: fxFade,
  torn: fxTorn,
  stamp: fxStamp,
  polaroid: fxPolaroid,
  film: fxFilm,
  rounded: fxRounded,
  frame: fxFrame,
  vignette: fxVignette,
  tape: fxTape,
}

// ── 特效装配与缓存 ────────────────────────────────────────

export interface TreatmentRequest {
  photoPath: string
  kind: TreatmentKind
  /** 目标版框宽高比（输出 PNG 严格匹配，PPT 层零二次裁切） */
  aspect: number
  focusX?: number
  focusY?: number
  seed: number
  cacheDir: string
  /** 效果强弱 0.3-1.5（默认 1）：乘到各特效的尺寸/深度参数上 */
  intensity?: number
}

const decodeMemo = new Map<string, RgbaImage>()

/** 应用特效，返回派生 PNG 路径（磁盘缓存，同参数零重复计算） */
export function applyTreatment(req: TreatmentRequest): string {
  if (req.kind === 'none') {
    // 无特效也要把比例裁对，否则 PPT 层 cover 会拉伸
  }
  const intensity = Math.max(0.3, Math.min(1.5, req.intensity ?? 1))
  const key = createHash('sha1')
    .update(`${req.photoPath}|${req.kind}|${req.aspect.toFixed(4)}|${req.focusX ?? 0.5}|${req.focusY ?? 0.5}|${req.seed}|${intensity.toFixed(2)}`)
    .digest('hex')
    .slice(0, 16)
  mkdirSync(req.cacheDir, { recursive: true })
  const out = join(req.cacheDir, `${key}.png`)
  if (existsSync(out)) return out

  if (!decodeMemo.has(req.photoPath)) decodeMemo.set(req.photoPath, decodePng(readFileSync(req.photoPath)))
  let img = decodePng(readFileSync(req.photoPath)) // 拷贝解码（特效就地改像素）
  void decodeMemo

  // 框类特效会改变画布比例。按各特效的边距参数精确反推照片预裁比例，
  // 使最终输出 == 目标 aspect，全程零失真缩放（缩放会压扁照片，禁用）。
  // 公式随 intensity 参数化（i 乘在边距系数上, 推导见各分支注释）。
  const A = req.aspect
  const i = intensity
  let preAspect = A
  if (req.kind === 'film') {
    // bar = 0.125·photoH·i → H = photoH(1+0.25i) → pa = A(1+0.25i)
    preAspect = A * (1 + 0.25 * i)
  } else if (req.kind === 'polaroid') {
    // side = 0.045·w·i，bottom = 0.14·w·i → A = pa(1+0.09i)/(1+0.185i·pa)
    preAspect = A / (1 + 0.09 * i - 0.185 * i * A)
  } else if (req.kind === 'stamp') {
    // m = 0.035·w·i → A = pa(1+0.07i)/(1+0.07i·pa)
    preAspect = A / (1 + 0.07 * i * (1 - A))
  } else if (req.kind === 'frame') {
    // m = 0.03·w·i → 同邮票结构, 系数 0.06
    preAspect = A / (1 + 0.06 * i * (1 - A))
  }
  img = cropToAspect(img, preAspect, req.focusX ?? 0.5, req.focusY ?? 0.5)

  if (req.kind !== 'none') img = EFFECTS[req.kind](img, rng(req.seed), intensity)

  // 取整误差可能导致千分之几的比例偏差——用裁切（非缩放）修正最后一点
  const outAspect = img.width / img.height
  if (Math.abs(outAspect - A) > 0.003) img = cropToAspect(img, A, 0.5, 0.5)

  writeFileSync(out, encodePng(img.width, img.height, img.data))
  return out
}
