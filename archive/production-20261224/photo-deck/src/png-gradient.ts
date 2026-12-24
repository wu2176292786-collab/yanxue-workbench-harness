/**
 * 透明渐变 PNG 生成器（零依赖）。
 *
 * pptxgenjs 的矩形填充只支持纯色+整体透明度，没有真渐变。
 * 压暗照片上的文字区需要「透明→深色」的渐变衬底（scrim），
 * 标准做法是程序生成一张带 alpha 渐变的 PNG，拉伸铺在照片与文字之间。
 * 文字仍然是原生可编辑文本框，渐变只是一层图。
 */
import { deflateSync } from 'node:zlib'

const CRC_TABLE = (() => {
  const table = new Int32Array(256)
  for (let n = 0; n < 256; n++) {
    let c = n
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1
    table[n] = c
  }
  return table
})()

function crc32(buf: Buffer): number {
  let crc = -1
  for (let i = 0; i < buf.length; i++) crc = (crc >>> 8) ^ CRC_TABLE[(crc ^ buf[i]) & 0xff]!
  return (crc ^ -1) >>> 0
}

function chunk(type: string, data: Buffer): Buffer {
  const len = Buffer.alloc(4)
  len.writeUInt32BE(data.length)
  const body = Buffer.concat([Buffer.from(type, 'ascii'), data])
  const crc = Buffer.alloc(4)
  crc.writeUInt32BE(crc32(body))
  return Buffer.concat([len, body, crc])
}

/** 编码 RGBA 像素流为标准 PNG。width/height 像素，data 长度 = width*height*4。
 *  自适应 filter（SAD 启发式逐行选最优）：照片类内容比 filter:none 省 20-40% 体积。
 *  2026-12-18 卡顿治理前是逐行 filter:none——缩放缓存的派生图因此白白大了一截。 */
export function encodePng(width: number, height: number, data: Buffer): Buffer {
  const ihdr = Buffer.alloc(13)
  ihdr.writeUInt32BE(width, 0)
  ihdr.writeUInt32BE(height, 4)
  ihdr[8] = 8 // bit depth
  ihdr[9] = 6 // color type RGBA
  const bpp = 4
  const stride = width * bpp
  const raw = Buffer.alloc(height * (1 + stride))
  let prevLine: Buffer | null = null
  for (let y = 0; y < height; y++) {
    const line = data.subarray(y * stride, (y + 1) * stride)
    const { filter, encoded } = bestFilter(line, prevLine, bpp)
    raw[y * (1 + stride)] = filter
    encoded.copy(raw, y * (1 + stride) + 1)
    prevLine = line
  }
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', ihdr),
    chunk('IDAT', deflateSync(raw, { level: 9 })),
    chunk('IEND', Buffer.alloc(0)),
  ])
}

/** 逐行试 4 种 filter（none/sub/up/paeth），按绝对差和(SAD)选最优——PNG 标准启发式 */
function bestFilter(line: Buffer, prev: Buffer | null, bpp: number): { filter: number; encoded: Buffer } {
  const n = line.length
  const candidates: Array<{ filter: number; encoded: Buffer; sad: number }> = []
  for (const filter of [0, 1, 2, 4]) {
    if (filter === 2 && !prev) continue // up 需要上一行
    const encoded = Buffer.alloc(n)
    let sad = 0
    for (let i = 0; i < n; i++) {
      const x = line[i]!
      let pred = 0
      if (filter === 1) pred = i >= bpp ? line[i - bpp]! : 0 // sub
      else if (filter === 2) pred = prev![i]! // up
      else if (filter === 4) { // paeth
        const a = i >= bpp ? line[i - bpp]! : 0
        const b = prev ? prev[i]! : 0
        const c = i >= bpp && prev ? prev[i - bpp]! : 0
        const p = a + b - c
        const pa = Math.abs(p - a), pb = Math.abs(p - b), pc = Math.abs(p - c)
        pred = pa <= pb && pa <= pc ? a : pb <= pc ? b : c
      }
      const diff = (x - pred + 256) & 0xff
      encoded[i] = diff
      // SAD 按字节偏离 0 的程度计（编码后字节是有符号差值的环绕表示）
      sad += diff < 128 ? diff : 256 - diff
    }
    candidates.push({ filter, encoded, sad })
  }
  return candidates.reduce((best, c) => (c.sad < best.sad ? c : best))
}

export interface ScrimOptions {
  /** 渐变方向：bottom=底部最深向上渐隐；top；left；right */
  direction?: 'bottom' | 'top' | 'left' | 'right'
  /** 纯色部分（最深端）的 RGB，默认深墨蓝 */
  rgb?: [number, number, number]
  /** 最深端不透明度 0-1，默认 0.82 */
  maxAlpha?: number
  /** 渐变在像素方向上的覆盖比例 0-1，默认 1（整条带都是渐变） */
  coverage?: number
  /** 纯色平台区比例（最深端保持纯色的部分），默认 0.25 */
  plateau?: number
}

const cache = new Map<string, string>()

/**
 * 生成渐变衬底 PNG，返回 data URI（pptxgenjs 的 addImage 可直接用）。
 * 像素布很窄（4×512 或 512×4），靠拉伸铺满目标区域，线性插值保证平滑。
 */
export function scrimDataUri(options: ScrimOptions = {}): string {
  const { direction = 'bottom', rgb = [13, 27, 42], maxAlpha = 0.82, coverage = 1, plateau = 0.25 } = options
  const key = JSON.stringify([direction, rgb, maxAlpha, coverage, plateau])
  const hit = cache.get(key)
  if (hit) return hit

  const vertical = direction === 'bottom' || direction === 'top'
  const long = 512
  const w = vertical ? 4 : long
  const h = vertical ? long : 4
  const data = Buffer.alloc(w * h * 4)

  for (let pos = 0; pos < long; pos++) {
    // t: 0 = 渐隐端, 1 = 最深端
    let t = pos / (long - 1)
    if (direction === 'top' || direction === 'left') t = 1 - t
    // coverage 控制渐变带占整条的比例；plateau 是最深端保持满透明度的平台区
    // scaled: 0 → 渐变起点, 1 → 到达满透明度
    const usable = 1 - plateau
    const scaled = usable <= 0 ? 1 : t / usable
    const alpha = Math.min(1, Math.max(0, scaled))
    const a = Math.round(alpha * maxAlpha * 255)
    for (let cross = 0; cross < 4; cross++) {
      const x = vertical ? cross : pos
      const y = vertical ? pos : cross
      const i = (y * w + x) * 4
      data[i] = rgb[0]
      data[i + 1] = rgb[1]
      data[i + 2] = rgb[2]
      data[i + 3] = a
    }
  }
  const uri = 'data:image/png;base64,' + encodePng(w, h, data).toString('base64')
  cache.set(key, uri)
  return uri
}
