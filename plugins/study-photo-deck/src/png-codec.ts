/**
 * PNG 解码器（零依赖，node:zlib inflate）。
 * 支持：8 位 RGB/RGBA/灰度/灰度+A，非隔行——覆盖主流生图 API 的输出。
 * 照片特效需要像素级读写 alpha，解码是绕不开的一步。
 */
import { inflateSync } from 'node:zlib'

export interface RgbaImage {
  width: number
  height: number
  /** RGBA 像素流，长度 = width*height*4 */
  data: Buffer
}

function paeth(a: number, b: number, c: number): number {
  const p = a + b - c
  const pa = Math.abs(p - a)
  const pb = Math.abs(p - b)
  const pc = Math.abs(p - c)
  if (pa <= pb && pa <= pc) return a
  if (pb <= pc) return b
  return c
}

export function decodePng(buf: Buffer): RgbaImage {
  if (buf[0] !== 0x89 || buf[1] !== 0x50) throw new Error('非 PNG 文件')
  let off = 8
  let width = 0, height = 0, bitDepth = 0, colorType = 0, interlace = 0
  const idat: Buffer[] = []
  while (off < buf.length) {
    const len = buf.readUInt32BE(off)
    const type = buf.toString('ascii', off + 4, off + 8)
    const data = buf.subarray(off + 8, off + 8 + len)
    if (type === 'IHDR') {
      width = data.readUInt32BE(0)
      height = data.readUInt32BE(4)
      bitDepth = data[8]!
      colorType = data[9]!
      interlace = data[12]!
    } else if (type === 'IDAT') {
      idat.push(data)
    } else if (type === 'IEND') break
    off += 12 + len
  }
  if (bitDepth !== 8) throw new Error(`不支持的位深 ${bitDepth}`)
  if (interlace !== 0) throw new Error('不支持隔行扫描 PNG')
  const channels = { 0: 1, 2: 3, 4: 2, 6: 4 }[colorType]
  if (!channels) throw new Error(`不支持的颜色类型 ${colorType}`)

  const raw = inflateSync(Buffer.concat(idat))
  const stride = width * channels
  const px = Buffer.alloc(width * height * 4)
  let prevLine = Buffer.alloc(stride)

  for (let y = 0; y < height; y++) {
    const rowStart = y * (1 + stride)
    const filter = raw[rowStart]!
    const line = Buffer.from(raw.subarray(rowStart + 1, rowStart + 1 + stride))
    // 反滤波（就地）
    for (let x = 0; x < stride; x++) {
      const a = x >= channels ? line[x - channels]! : 0
      const b = prevLine[x]!
      const c = x >= channels ? prevLine[x - channels]! : 0
      let v = line[x]!
      if (filter === 1) v = (v + a) & 0xff
      else if (filter === 2) v = (v + b) & 0xff
      else if (filter === 3) v = (v + ((a + b) >> 1)) & 0xff
      else if (filter === 4) v = (v + paeth(a, b, c)) & 0xff
      line[x] = v
    }
    // 展开为 RGBA
    for (let x = 0; x < width; x++) {
      const si = x * channels
      const di = (y * width + x) * 4
      if (colorType === 2) {
        px[di] = line[si]!; px[di + 1] = line[si + 1]!; px[di + 2] = line[si + 2]!; px[di + 3] = 255
      } else if (colorType === 6) {
        px[di] = line[si]!; px[di + 1] = line[si + 1]!; px[di + 2] = line[si + 2]!; px[di + 3] = line[si + 3]!
      } else if (colorType === 0) {
        px[di] = px[di + 1] = px[di + 2] = line[si]!; px[di + 3] = 255
      } else {
        px[di] = px[di + 1] = px[di + 2] = line[si]!; px[di + 3] = line[si + 1]!
      }
    }
    prevLine = line
  }
  return { width, height, data: px }
}
