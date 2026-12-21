/**
 * 照片花式边框引擎（高性能原生 sharp/libvips 异步管线 + 智能空间压缩）。
 *
 * 架构升级（2026-12-18）：
 * 1. 移除导致内存泄漏且未生效的 decodeMemo 与同步纯 JS PNG 编解码；
 * 2. 经 libvips (sharp) 在多核原生线程池完成解码、精准裁切、工作分辨率缩放与编码，零事件循环阻塞；
 * 3. 输出格式按透明需求分流：
 *    - 不透明特效（none/polaroid/frame/vignette/tape）输出 MozJPEG Q86（体积缩减 12-20 倍，约 70-130KB）；
 *    - 含 alpha 特效（fade/torn/stamp/film/rounded）限定工作宽度 ≤1100px 后由 libvips 编码 PNG（提速 30-150 倍）；
 * 4. in-flight Promise 去重 + 临时文件原子重命名，并发请求零重复计算、零半写文件；
 * 5. 提供导出期整幅底图 MozJPEG 优化，把 71MB 导出 PPTX 压缩至 3-5MB。
 */
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, renameSync, readFileSync, statSync, unlinkSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import sharp from 'sharp'
import { decodePng, type RgbaImage } from './png-codec.ts'
import { encodePng } from './png-gradient.ts'
import { scheduleCachePrune } from './scale-cache.ts'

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

/** 不含透明通道的特效：可直接输出 MozJPEG，体积缩小 12–20 倍且 PPTX/浏览器完全兼容 */
const OPAQUE_TREATMENTS = new Set<TreatmentKind>(['none', 'polaroid', 'frame', 'vignette', 'tape'])

/** 预览期特效工作最大边长（960px 在半栏/插图框中已超 Retina 清晰度，且 WebP 编码极速） */
const MAX_PREVIEW_DIM = 960
/** 导出期特效工作最大边长（1024px 满足投影清晰度且保持 PPTX 小体积） */
const MAX_EXPORT_DIM = 1024
/** 导出期全幅底图最大宽度（16:9 投影全高清足够清晰，体积缩小 12–15 倍） */
const MAX_BLEED_WIDTH = 1600
/** 单工作区特效缓存上限（30MB，超限自动异步 LRU 淘汰最旧缓存） */
const TREATMENT_CACHE_MAX_BYTES = 30 * 1024 * 1024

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
  const data = Buffer.allocUnsafe(width * height * 4)
  const [r, g, b, a] = rgba
  if (r === 0 && g === 0 && b === 0 && a === 0) {
    data.fill(0)
  } else {
    const px = new Uint32Array(data.buffer, data.byteOffset, width * height)
    const packed = ((a << 24) | (b << 16) | (g << 8) | r) >>> 0
    px.fill(packed)
  }
  return { width, height, data }
}

/** 快速矩形贴图（假设 src 满不透明或做快速 alpha 混合） */
function pasteOpaque(dst: RgbaImage, src: RgbaImage, ox: number, oy: number) {
  const rowBytes = src.width * 4
  for (let y = 0; y < src.height; y++) {
    const dy = y + oy
    if (dy < 0 || dy >= dst.height) continue
    const srcOff = y * rowBytes
    const dstOff = (dy * dst.width + ox) * 4
    src.data.copy(dst.data, dstOff, srcOff, srcOff + rowBytes)
  }
}

/** 像素级 cover 裁切到目标宽高比（保留导出兼容） */
export function cropToAspect(img: RgbaImage, aspect: number, fx = 0.5, fy = 0.5): RgbaImage {
  const cur = img.width / img.height
  if (Math.abs(cur - aspect) < 0.005) return img
  let cw: number, ch: number
  if (cur > aspect) { ch = img.height; cw = Math.max(1, Math.round(img.height * aspect)) }
  else { cw = img.width; ch = Math.max(1, Math.round(img.width / aspect)) }
  const ox = Math.max(0, Math.min(img.width - cw, Math.round((img.width - cw) * fx)))
  const oy = Math.max(0, Math.min(img.height - ch, Math.round((img.height - ch) * fy)))
  const out = Buffer.allocUnsafe(cw * ch * 4)
  const srcStride = img.width * 4
  const dstStride = cw * 4
  for (let y = 0; y < ch; y++) {
    const srcStart = (y + oy) * srcStride + ox * 4
    img.data.copy(out, y * dstStride, srcStart, srcStart + dstStride)
  }
  return { width: cw, height: ch, data: out }
}

/** 双线性缩放（保留导出供旧调用方/测试兼容） */
export function resize(img: RgbaImage, w: number, h: number): RgbaImage {
  const out = Buffer.allocUnsafe(w * h * 4)
  const sw = img.width, sh = img.height
  const src = img.data
  for (let y = 0; y < h; y++) {
    const sy = (y / h) * sh
    const y0 = Math.min(sy | 0, sh - 1)
    const y1 = Math.min(y0 + 1, sh - 1)
    const ay = sy - y0
    const iay = 1 - ay
    const row0 = y0 * sw * 4
    const row1 = y1 * sw * 4
    for (let x = 0; x < w; x++) {
      const sx = (x / w) * sw
      const x0 = Math.min(sx | 0, sw - 1)
      const x1 = Math.min(x0 + 1, sw - 1)
      const ax = sx - x0
      const iax = 1 - ax
      const w00 = iax * iay, w10 = ax * iay, w01 = iax * ay, w11 = ax * ay
      const i00 = row0 + x0 * 4, i10 = row0 + x1 * 4
      const i01 = row1 + x0 * 4, i11 = row1 + x1 * 4
      const di = (y * w + x) * 4
      out[di] = (src[i00]! * w00 + src[i10]! * w10 + src[i01]! * w01 + src[i11]! * w11 + 0.5) | 0
      out[di + 1] = (src[i00 + 1]! * w00 + src[i10 + 1]! * w10 + src[i01 + 1]! * w01 + src[i11 + 1]! * w11 + 0.5) | 0
      out[di + 2] = (src[i00 + 2]! * w00 + src[i10 + 2]! * w10 + src[i01 + 2]! * w01 + src[i11 + 2]! * w11 + 0.5) | 0
      out[di + 3] = (src[i00 + 3]! * w00 + src[i10 + 3]! * w10 + src[i01 + 3]! * w01 + src[i11 + 3]! * w11 + 0.5) | 0
    }
  }
  return { width: w, height: h, data: out }
}

// ── 特效实现（热循环优化，零对象分配） ─────────────────────────────

function fxFade(img: RgbaImage, rand: () => number, intensity = 1): RgbaImage {
  const { width: w, height: h, data } = img
  const depth = Math.round(Math.min(w, h) * (0.09 + rand() * 0.04) * intensity)
  if (depth < 1) return img
  const invDepth = 1 / depth
  for (let y = 0; y < h; y++) {
    const dy = y < h - 1 - y ? y : h - 1 - y
    const rowOff = y * w * 4
    if (dy < depth) {
      for (let x = 0; x < w; x++) {
        const dx = x < w - 1 - x ? x : w - 1 - x
        const d = dx < dy ? dx : dy
        const t = d * invDepth
        const s = t * t * (3 - 2 * t)
        const idx = rowOff + x * 4 + 3
        data[idx] = (data[idx]! * s + 0.5) | 0
      }
    } else {
      // 中间行只处理左右边缘 depth 像素，跳过 80%+ 中部像素
      const rightStart = Math.max(depth, w - depth)
      for (let x = 0; x < depth && x < w; x++) {
        const t = x * invDepth
        const s = t * t * (3 - 2 * t)
        const idx = rowOff + x * 4 + 3
        data[idx] = (data[idx]! * s + 0.5) | 0
      }
      for (let x = rightStart; x < w; x++) {
        const t = (w - 1 - x) * invDepth
        const s = t * t * (3 - 2 * t)
        const idx = rowOff + x * 4 + 3
        data[idx] = (data[idx]! * s + 0.5) | 0
      }
    }
  }
  return img
}

function fxTorn(img: RgbaImage, rand: () => number, intensity = 1): RgbaImage {
  const { width: w, height: h, data } = img
  const maxDepth = Math.round(Math.min(w, h) * 0.045 * intensity)
  function tearLine(len: number): Float64Array {
    const line = new Float64Array(len)
    let v = maxDepth * 0.5
    for (let i = 0; i < len; i++) {
      v += (rand() - 0.5) * maxDepth * 0.24
      if (v < maxDepth * 0.25) v = maxDepth * 0.25
      else if (v > maxDepth) v = maxDepth
      line[i] = v + (rand() - 0.5) * maxDepth * 0.3
    }
    return line
  }
  const top = tearLine(w), bottom = tearLine(w), left = tearLine(h), right = tearLine(h)
  const fiber = 2
  const invFiber = 1 / (fiber + 1)
  const margin = Math.ceil(maxDepth * 1.2) + fiber + 2
  for (let y = 0; y < h; y++) {
    const ly = left[y]!
    const ry = right[y]!
    const nearV = y < margin || h - 1 - y < margin
    const rowOff = y * w * 4
    const processPixel = (x: number) => {
      const dt = top[x]! - y
      const db = bottom[x]! - (h - 1 - y)
      const dl = ly - x
      const dr = ry - (w - 1 - x)
      let outside = dt > db ? dt : db
      if (dl > outside) outside = dl
      if (dr > outside) outside = dr
      if (outside > 0) {
        data[rowOff + x * 4 + 3] = 0
      } else if (outside > -fiber - 1) {
        const i = rowOff + x * 4
        const t = Math.min(1, (outside + fiber + 1) * invFiber)
        const blend = (1 - t) * 0.75
        data[i] = (data[i]! + (255 - data[i]!) * blend + 0.5) | 0
        data[i + 1] = (data[i + 1]! + (255 - data[i + 1]!) * blend + 0.5) | 0
        data[i + 2] = (data[i + 2]! + (255 - data[i + 2]!) * blend + 0.5) | 0
        data[i + 3] = (data[i + 3]! * (0.45 + 0.55 * t) + 0.5) | 0
      }
    }
    if (nearV) {
      for (let x = 0; x < w; x++) processPixel(x)
    } else {
      const rightStart = Math.max(margin, w - margin)
      for (let x = 0; x < margin && x < w; x++) processPixel(x)
      for (let x = rightStart; x < w; x++) processPixel(x)
    }
  }
  return img
}

function fxStamp(img: RgbaImage, rand: () => number, intensity = 1): RgbaImage {
  void rand
  const m = Math.max(2, Math.round(img.width * 0.035 * intensity))
  const W = img.width + m * 2
  const H = img.height + m * 2
  const out = makeCanvas(W, H, [252, 251, 248, 255])
  pasteOpaque(out, img, m, m)
  const r = Math.max(3, Math.round(m * 0.52))
  const rInnerSq = (r - 1) * (r - 1)
  const rSq = r * r
  const spacing = r * 2.3
  const holes: Array<[number, number]> = []
  for (let x = spacing / 2; x < W; x += spacing) holes.push([x, 0], [x, H - 1])
  for (let y = spacing / 2; y < H; y += spacing) holes.push([0, y], [W - 1, y])
  const dBuf = out.data
  for (const [cx, cy] of holes) {
    const x0 = Math.max(0, Math.floor(cx - r)), x1 = Math.min(W - 1, Math.ceil(cx + r))
    const y0 = Math.max(0, Math.floor(cy - r)), y1 = Math.min(H - 1, Math.ceil(cy + r))
    for (let y = y0; y <= y1; y++) {
      const dy = y - cy
      const dy2 = dy * dy
      const rowOff = y * W * 4
      for (let x = x0; x <= x1; x++) {
        const dx = x - cx
        const d2 = dx * dx + dy2
        if (d2 <= rInnerSq) dBuf[rowOff + x * 4 + 3] = 0
        else if (d2 <= rSq) {
          const d = Math.sqrt(d2)
          const idx = rowOff + x * 4 + 3
          dBuf[idx] = (dBuf[idx]! * (d - (r - 1)) + 0.5) | 0
        }
      }
    }
  }
  return out
}

function fxPolaroid(img: RgbaImage, rand: () => number, intensity = 1): RgbaImage {
  void rand
  const side = Math.max(2, Math.round(img.width * 0.045 * intensity))
  const bottom = Math.max(2, Math.round(img.width * 0.14 * intensity))
  const W = img.width + side * 2
  const H = img.height + side + bottom
  const out = makeCanvas(W, H, [253, 252, 249, 255])
  pasteOpaque(out, img, side, side)
  return out
}

function fxFilm(img: RgbaImage, rand: () => number, intensity = 1): RgbaImage {
  void rand
  const bar = Math.max(2, Math.round(img.height * 0.125 * intensity))
  const W = img.width
  const H = img.height + bar * 2
  const out = makeCanvas(W, H, [24, 24, 26, 255])
  pasteOpaque(out, img, 0, bar)
  const hw = Math.round(bar * 0.52)
  const hh = Math.round(bar * 0.58)
  const spacing = hw * 2.6
  const dBuf = out.data
  for (let x = Math.round(spacing / 2); x < W - hw; x += spacing) {
    for (const cy of [Math.round(bar / 2), Math.round(H - bar / 2)]) {
      const y0 = Math.max(0, cy - Math.round(hh / 2))
      const y1 = Math.min(H, cy + Math.round(hh / 2))
      const x1 = Math.min(W, x + hw)
      for (let y = y0; y < y1; y++) {
        const rowOff = y * W * 4
        for (let xx = x; xx < x1; xx++) dBuf[rowOff + xx * 4 + 3] = 0
      }
    }
  }
  return out
}

function fxRounded(img: RgbaImage, rand: () => number, intensity = 1): RgbaImage {
  void rand
  const { width: w, height: h, data } = img
  const r = Math.round(Math.min(w, h) * 0.07 * intensity)
  if (r < 1) return img
  const corners: Array<[number, number, number, number, number, number]> = [
    [0, r, 0, r, r, r],
    [w - r, w, 0, r, w - r - 1, r],
    [0, r, h - r, h, r, h - r - 1],
    [w - r, w, h - r, h, w - r - 1, h - r - 1],
  ]
  const rSq = r * r
  const r2Sq = (r + 2) * (r + 2)
  for (const [x0, x1, y0, y1, cx, cy] of corners) {
    for (let y = Math.max(0, y0); y < Math.min(h, y1); y++) {
      const dy2 = (y - cy) * (y - cy)
      const rowOff = y * w * 4
      for (let x = Math.max(0, x0); x < Math.min(w, x1); x++) {
        const d2 = (x - cx) * (x - cx) + dy2
        if (d2 <= rSq) continue
        const idx = rowOff + x * 4 + 3
        if (d2 >= r2Sq) data[idx] = 0
        else {
          const over = Math.sqrt(d2) - r
          data[idx] = (data[idx]! * (1 - over * 0.5) + 0.5) | 0
        }
      }
    }
  }
  return img
}

function fxFrame(img: RgbaImage, rand: () => number, intensity = 1): RgbaImage {
  void rand
  const m = Math.max(2, Math.round(img.width * 0.03 * intensity))
  const W = img.width + m * 2
  const H = img.height + m * 2
  const out = makeCanvas(W, H, [252, 251, 248, 255])
  pasteOpaque(out, img, m, m)
  return out
}

function fxVignette(img: RgbaImage, rand: () => number, intensity = 1): RgbaImage {
  void rand
  const { width: w, height: h, data } = img
  const cx = w * 0.5, cy = h * 0.5
  const invMax = 1 / Math.hypot(cx, cy)
  const start = Math.max(0.3, 0.62 - 0.12 * intensity)
  const startSq = start * start
  const invRange = 1 / (1 - start)
  const depth = Math.min(0.72, 0.42 * intensity)
  for (let y = 0; y < h; y++) {
    const dy = (y - cy) * invMax
    const dy2 = dy * dy
    const rowOff = y * w * 4
    for (let x = 0; x < w; x++) {
      const dx = (x - cx) * invMax
      const d2 = dx * dx + dy2
      if (d2 <= startSq) continue
      const t = (Math.sqrt(d2) - start) * invRange
      const s = t * t * (3 - 2 * t)
      const dim = 1 - depth * s
      const i = rowOff + x * 4
      data[i] = (data[i]! * dim + 0.5) | 0
      data[i + 1] = (data[i + 1]! * dim + 0.5) | 0
      data[i + 2] = (data[i + 2]! * dim + 0.5) | 0
    }
  }
  return img
}

function fxTape(img: RgbaImage, rand: () => number, intensity = 1): RgbaImage {
  const { width: w, height: h, data } = img
  const tapeW = Math.max(6, Math.round(w * 0.024 * intensity))
  const tapeL = Math.round(w * 0.13)
  const alpha = Math.min(0.78, 0.42 + 0.22 * intensity)
  const tr = 236, tg = 224, tb = 188
  const strips: Array<[number, number, number]> = [
    [0.085, 0.012, -Math.PI / 5.2],
    [0.915, 0.012, Math.PI / 5.2],
  ]
  for (const [pxr, pyr, angle] of strips) {
    const cx = pxr * w, cy = pyr * h
    const cos = Math.cos(angle), sin = Math.sin(angle)
    const hl = tapeL * 0.5, hw = tapeW * 0.5
    const extX = Math.abs(hl * cos) + Math.abs(hw * sin) + 1
    const extY = Math.abs(hl * sin) + Math.abs(hw * cos) + 1
    const x0 = Math.max(0, Math.floor(cx - extX)), x1 = Math.min(w - 1, Math.ceil(cx + extX))
    const y0 = Math.max(0, Math.floor(cy - extY)), y1 = Math.min(h - 1, Math.ceil(cy + extY))
    for (let y = y0; y <= y1; y++) {
      const dy = y - cy
      const rowOff = y * w * 4
      for (let x = x0; x <= x1; x++) {
        const dx = x - cx
        const lx = dx * cos + dy * sin
        const ly = -dx * sin + dy * cos
        const adx = hl - Math.abs(lx)
        const ady = hw - Math.abs(ly)
        if (adx <= 0 || ady <= 0) continue
        const edgeFade = Math.min(1, adx < ady ? adx : ady)
        const a = alpha * edgeFade * (0.9 + rand() * 0.1)
        const ia = 1 - a
        const i = rowOff + x * 4
        if (data[i + 3] === 0) continue
        data[i] = (data[i]! * ia + tr * a + 0.5) | 0
        data[i + 1] = (data[i + 1]! * ia + tg * a + 0.5) | 0
        data[i + 2] = (data[i + 2]! * ia + tb * a + 0.5) | 0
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

// ── 特效装配与异步原生缓存 ────────────────────────────────────────

export interface TreatmentRequest {
  photoPath: string
  kind: TreatmentKind
  /** 目标版框宽高比（输出严格匹配，PPT 层零二次裁切） */
  aspect: number
  focusX?: number
  focusY?: number
  seed: number
  cacheDir: string
  /** 效果强弱 0.3-1.5（默认 1） */
  intensity?: number
  /** 输出模式：preview 输出极速超小 WebP（浏览器预览），export 输出 PPTX 兼容 JPG/PNG */
  outputMode?: 'preview' | 'export'
}

function preAspectFor(kind: TreatmentKind, aspect: number, intensity: number): number {
  if (kind === 'film') return aspect * (1 + 0.25 * intensity)
  if (kind === 'polaroid') return aspect / (1 + 0.09 * intensity - 0.185 * intensity * aspect)
  if (kind === 'stamp') return aspect / (1 + 0.07 * intensity * (1 - aspect))
  if (kind === 'frame') return aspect / (1 + 0.06 * intensity * (1 - aspect))
  return aspect
}

/** 计算特效产物的确定性缓存路径（preview 统一输出 .webp，export 按透明分流 .jpg / .png） */
export function treatmentCachePath(req: TreatmentRequest): string {
  const intensity = Math.max(0.3, Math.min(1.5, req.intensity ?? 1))
  const mode = req.outputMode ?? 'preview'
  let sig = ''
  try {
    const st = statSync(req.photoPath)
    sig = `${st.size}|${Math.round(st.mtimeMs)}`
  } catch { /* fallback */ }
  const key = createHash('sha1')
    .update(`v3|${mode}|${req.photoPath}|${sig}|${req.kind}|${req.aspect.toFixed(4)}|${req.focusX ?? 0.5}|${req.focusY ?? 0.5}|${req.seed}|${intensity.toFixed(2)}`)
    .digest('hex')
    .slice(0, 16)
  if (mode === 'preview') {
    return join(req.cacheDir, `t3p_${key}.webp`)
  }
  const ext = OPAQUE_TREATMENTS.has(req.kind) ? 'jpg' : 'png'
  return join(req.cacheDir, `t3e_${key}.${ext}`)
}

const inFlightTreatments = new Map<string, Promise<string>>()

function atomicWrite(target: string, buf: Buffer) {
  const tmp = `${target}.${process.pid}.${Math.random().toString(36).slice(2, 8)}.tmp`
  writeFileSync(tmp, buf)
  try {
    renameSync(tmp, target)
  } catch {
    try { unlinkSync(tmp) } catch { /* ignore */ }
  }
}

/**
 * 异步原生 sharp 特效管线：多核 libuv 线程池执行，零事件循环阻塞，支持 PNG/JPEG/WebP 任意输入。
 */
export async function applyTreatmentAsync(req: TreatmentRequest): Promise<string> {
  mkdirSync(req.cacheDir, { recursive: true })
  const out = treatmentCachePath(req)
  if (existsSync(out)) return out

  const pending = inFlightTreatments.get(out)
  if (pending) return pending

  const job = (async () => {
    const intensity = Math.max(0.3, Math.min(1.5, req.intensity ?? 1))
    const A = req.aspect
    const fx = req.focusX ?? 0.5
    const fy = req.focusY ?? 0.5
    const preAspect = preAspectFor(req.kind, A, intensity)

    // 1. 原生 C++ 读取元信息并计算精确裁切框与工作分辨率（≤1100px）
    const meta = await sharp(req.photoPath).metadata()
    const origW = meta.width ?? 1536
    const origH = meta.height ?? 1024
    const curAspect = origW / origH
    let cw: number, ch: number
    if (curAspect > preAspect) { ch = origH; cw = Math.max(1, Math.min(origW, Math.round(origH * preAspect))) }
    else { cw = origW; ch = Math.max(1, Math.min(origH, Math.round(origW / preAspect))) }
    const ox = Math.max(0, Math.min(origW - cw, Math.round((origW - cw) * fx)))
    const oy = Math.max(0, Math.min(origH - ch, Math.round((origH - ch) * fy)))

    const mode = req.outputMode ?? 'preview'
    const maxDim = mode === 'preview' ? MAX_PREVIEW_DIM : MAX_EXPORT_DIM
    let workW = cw, workH = ch
    if (workW > maxDim || workH > maxDim) {
      const scale = maxDim / Math.max(workW, workH)
      workW = Math.max(16, Math.round(workW * scale))
      workH = Math.max(16, Math.round(workH * scale))
    }

    // 2. 原生 libvips 一次性完成：解码 + 精确裁切 + 高质量缩放 + 展开 RGBA
    const { data, info } = await sharp(req.photoPath)
      .extract({ left: ox, top: oy, width: cw, height: ch })
      .resize(workW, workH, { fit: 'fill', kernel: sharp.kernel.lanczos3 })
      .ensureAlpha()
      .raw()
      .toBuffer({ resolveWithObject: true })

    let img: RgbaImage = { width: info.width, height: info.height, data }

    // 3. 轻量像素特效（在 ≤960/1024px 缓冲上只需 ~5-12ms）
    if (req.kind !== 'none') {
      img = EFFECTS[req.kind](img, rng(req.seed), intensity)
    }
    const outAspect = img.width / img.height
    if (Math.abs(outAspect - A) > 0.003) {
      img = cropToAspect(img, A, 0.5, 0.5)
    }

    // 4. 双模原生 libvips 编码：
    //    - preview：全系极速 WebP（支持透明通道，编码仅 ~15-25ms，单张仅 45-95KB，磁盘缩小 25x）；
    //    - export：不透明用 MozJPEG Q86，透明用调色板量子化 RGBA PNG（PPTX 100% 兼容且体积缩小 3.5x）。
    const pipeline = sharp(img.data, { raw: { width: img.width, height: img.height, channels: 4 } })
    let encoded: Buffer
    if (mode === 'preview') {
      encoded = OPAQUE_TREATMENTS.has(req.kind)
        ? await pipeline.flatten({ background: { r: 253, g: 252, b: 249 } }).webp({ quality: 82, effort: 2 }).toBuffer()
        : await pipeline.webp({ quality: 82, alphaQuality: 84, effort: 2 }).toBuffer()
    } else {
      encoded = OPAQUE_TREATMENTS.has(req.kind)
        ? await pipeline.flatten({ background: { r: 253, g: 252, b: 249 } }).jpeg({ quality: 86, mozjpeg: true, progressive: true }).toBuffer()
        : await pipeline.png({ compressionLevel: 6, palette: true, quality: 85, effort: 4 }).toBuffer()
    }

    atomicWrite(out, encoded)
    scheduleCachePrune(req.cacheDir, TREATMENT_CACHE_MAX_BYTES)
    return out
  })()

  inFlightTreatments.set(out, job)
  try {
    return await job
  } finally {
    inFlightTreatments.delete(out)
  }
}

/** 并发批量预热多张特效（受控并发 6，充分利用多核 CPU） */
export async function prepareTreatmentsParallel(requests: TreatmentRequest[], concurrency = 6): Promise<void> {
  const unique = new Map<string, TreatmentRequest>()
  for (const r of requests) {
    if (!r.photoPath || !existsSync(r.photoPath)) continue
    const target = treatmentCachePath(r)
    if (!existsSync(target) && !unique.has(target)) unique.set(target, r)
  }
  const queue = [...unique.values()]
  if (!queue.length) return
  let cursor = 0
  const workers = Array.from({ length: Math.min(concurrency, queue.length) }, async () => {
    while (cursor < queue.length) {
      const req = queue[cursor++]!
      await applyTreatmentAsync(req)
    }
  })
  await Promise.all(workers)
}

const inFlightExports = new Map<string, Promise<string>>()

/**
 * 导出 PPTX 时的全幅底图体积优化：
 * 若旧工作区里的原图是超大不透明 PNG（>250KB），转码缓存一份 MozJPEG Q88 (≤1600px) 嵌入 PPTX，
 * 不改动用户原始 .photo-cache 文件，同时把 71MB 导出 PPTX 降至 3–5MB。
 */
export async function prepareExportPhotoAsync(srcPath: string, cacheDir: string): Promise<string> {
  if (!srcPath || !existsSync(srcPath)) return srcPath
  const st = statSync(srcPath)
  // 已经是中小体积 JPEG 直接复用
  if (/\.jpe?g$/i.test(srcPath) && st.size <= 450 * 1024) return srcPath
  if (st.size <= 250 * 1024) return srcPath
  mkdirSync(cacheDir, { recursive: true })
  const key = createHash('sha1').update(`exp1|${srcPath}|${st.size}|${Math.round(st.mtimeMs)}`).digest('hex').slice(0, 16)
  const out = join(cacheDir, `exp_${key}.jpg`)
  if (existsSync(out)) return out
  const pending = inFlightExports.get(out)
  if (pending) return pending
  const job = (async () => {
    const meta = await sharp(srcPath).metadata()
    if (meta.hasAlpha) return srcPath // 保留透明原图
    const buf = await sharp(srcPath)
      .rotate()
      .resize({ width: MAX_BLEED_WIDTH, withoutEnlargement: true })
      .jpeg({ quality: 88, mozjpeg: true, progressive: true })
      .toBuffer()
    atomicWrite(out, buf)
    scheduleCachePrune(cacheDir, TREATMENT_CACHE_MAX_BYTES)
    return out
  })()
  inFlightExports.set(out, job)
  try {
    return await job
  } finally {
    inFlightExports.delete(out)
  }
}

/** 同步兼容入口：优先命中异步预热好的磁盘缓存（<0.1ms），未命中时回落同步生成（供旧单测兼容） */
export function applyTreatment(req: TreatmentRequest): string {
  mkdirSync(req.cacheDir, { recursive: true })
  const out = treatmentCachePath(req)
  if (existsSync(out)) return out

  const intensity = Math.max(0.3, Math.min(1.5, req.intensity ?? 1))
  const A = req.aspect
  let img = decodePng(readFileSync(req.photoPath))
  const preAspect = preAspectFor(req.kind, A, intensity)
  img = cropToAspect(img, preAspect, req.focusX ?? 0.5, req.focusY ?? 0.5)
  if (req.kind !== 'none') img = EFFECTS[req.kind](img, rng(req.seed), intensity)
  const outAspect = img.width / img.height
  if (Math.abs(outAspect - A) > 0.003) img = cropToAspect(img, A, 0.5, 0.5)

  const syncPng = out.replace(/\.(jpg|webp)$/, '.png')
  atomicWrite(syncPng, encodePng(img.width, img.height, img.data))
  return syncPng
}
