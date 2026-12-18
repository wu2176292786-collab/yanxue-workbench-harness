/**
 * 图片缩放派生缓存（零依赖）。
 *
 * 病灶实录（2026-12-18）：工作区缩略图直接加载 1536x1024 原图，单张 2.3MB、
 * 28 张 65MB——iframe 打开工作区等于下载一部小电影，卡是必然。
 * 本模块把原图缩到目标宽度（双线性）缓存到磁盘：320w 缩略图约 100-250KB，
 * 传输量降一个数量级；immutable 缓存头让浏览器第二次零网络。
 */
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { decodePng } from './png-codec.ts'
import { encodePng } from './png-gradient.ts'
import { resize } from './treatments.ts'
import jpeg from 'jpeg-js'

/**
 * 缩放 PNG 到目标宽度（高度按比例，不放大）。返回派生文件路径。
 * 缓存键含源文件路径+大小+mtime——源内容变则自动重算，内容寻址外的一切变化都被捕获。
 *
 * 输出格式自适应：无透明像素的照片走 JPEG（体积比 PNG 小 7-10 倍——
 * 照片本来就不该是 PNG）；带 alpha 的特效产物（撕纸/邮票孔等）必须 PNG。
 */
export function scaledPng(srcPath: string, targetW: number, cacheDir: string): string {
  const stat = statSync(srcPath)
  const key = createHash('sha1')
    .update(`${srcPath}|${targetW}|${stat.size}|${Math.round(stat.mtimeMs)}`)
    .digest('hex')
    .slice(0, 16)
  mkdirSync(cacheDir, { recursive: true })
  const outJpg = join(cacheDir, `s${key}.jpg`)
  const outPng = join(cacheDir, `s${key}.png`)
  if (existsSync(outJpg)) return outJpg
  if (existsSync(outPng)) return outPng

  const img = decodePng(readFileSync(srcPath))
  // 不放大：原图比目标窄时原样拷贝（复制文件成本高——直接返回原路径让调用方读原图）
  if (img.width <= targetW) return srcPath
  const targetH = Math.max(1, Math.round((img.height * targetW) / img.width))
  const small = resize(img, targetW, targetH)

  // 扫 alpha 通道：小图量级(几十万像素)扫一遍 <5ms，决定输出格式的唯一依据
  let opaque = true
  for (let i = 3; i < small.data.length; i += 4) {
    if (small.data[i]! < 255) { opaque = false; break }
  }
  if (opaque) {
    const jpg = jpeg.encode({ data: small.data, width: small.width, height: small.height }, 82)
    writeFileSync(outJpg, jpg.data)
    return outJpg
  }
  writeFileSync(outPng, encodePng(small.width, small.height, small.data))
  return outPng
}

/** 限制目标宽度在合理区间，防恶意参数撑爆内存 */
export function clampWidth(w: number): number {
  return Math.max(16, Math.min(1600, Math.round(w)))
}
