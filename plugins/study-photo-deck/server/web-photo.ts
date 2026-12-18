/**
 * 网络实景图抓取：Bing 图片搜索 → 过滤水印/广告源 → 用户挑图入库。
 *
 * 设计纪律：
 * - 水印/广告的第一道闸是源头域名黑名单（视觉中国/图虫/shutterstock 那类
 *   预览图必带水印的站点直接不进候选），第二道闸是用户在候选网格里亲眼挑
 * - 缩略图走 bing CDN 直链；入库才下载原图（用户点了才算数）
 * - webp/gif 用 macOS sips 转 PNG（pptxgenjs 只认 jpeg/png）
 */
import { writeFileSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { execFileSync } from 'node:child_process'

export interface WebPhotoCandidate {
  id: string
  url: string       // 原图
  thumb: string     // 缩略图(bing CDN)
  title: string
  host: string      // 来源域名
}

/** 水印/广告重灾区域名黑名单：这些站的预览图必带水印或本身是广告物料 */
const DOMAIN_BLACKLIST = [
  'vcg.com', 'quanjing.com', 'shutterstock.com', 'dreamstime.com', '123rf.com',
  'alamy.com', 'istockphoto.com', 'gettyimages', 'fotolia', 'tuchong.com',
  'zcool.com.cn', 'nipic.com', '16pic.com', 'ooopic.com', '588ku.com',
  'photophoto.cn', '699pic.com', '58pic.com', 'pic.sogou.com', 'sohu.com.cn', 'watermark',
  'vectorstock', 'depositphotos', 'bigstockphoto', 'canstockphoto',
  'pngtree', 'pikbest', 'ibaotu', '51yuansu', 'tukuppt', 'huitu',
]

function decodeEntities(s: string): string {
  return s.replace(/&quot;/g, '"').replace(/&amp;/g, '&').replace(/&#39;/g, "'").replace(/&lt;/g, '<').replace(/&gt;/g, '>')
}

/** Bing 图片搜索抓取（无 key， HTML 内嵌 JSON 提取） */
export async function searchWebPhotos(query: string, count = 24): Promise<WebPhotoCandidate[]> {
  const url = `https://cn.bing.com/images/search?q=${encodeURIComponent(query)}&form=HDRSC2&first=1`
  const r = await fetch(url, {
    headers: {
      'user-agent': 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0 Safari/537.36',
      'accept-language': 'zh-CN,zh;q=0.9',
    },
    signal: AbortSignal.timeout(15000),
  })
  if (!r.ok) throw new Error(`图片搜索失败 HTTP ${r.status}`)
  const html = await r.text()
  const out: WebPhotoCandidate[] = []
  const seen = new Set<string>()
  const hits = html.match(/m="(\{[^"]*?murl[^"]*?\})"/g) ?? []
  for (const h of hits) {
    try {
      const json = JSON.parse(decodeEntities(h.slice(3, -1))) as { murl?: string; turl?: string; t?: string }
      const murl = json.murl
      if (!murl || !/^https?:\/\//.test(murl) || seen.has(murl)) continue
      const host = new URL(murl).hostname.replace(/^www\./, '')
      if (DOMAIN_BLACKLIST.some((b) => host.includes(b))) continue
      // 明显不是照片的后缀不要（svg/logo/图标类）
      if (/\.(svg|ico)(\?|$)/i.test(murl)) continue
      seen.add(murl)
      out.push({
        id: 'w' + seen.size.toString(36) + Date.now().toString(36),
        url: murl,
        thumb: json.turl ?? murl,
        title: json.t ?? host,
        host,
      })
      if (out.length >= count) break
    } catch { /* 单条解析失败跳过 */ }
  }
  return out
}

const MAGIC: Array<[number[], string]> = [
  [[0xff, 0xd8, 0xff], 'jpg'],
  [[0x89, 0x50, 0x4e, 0x47], 'png'],
  [[0x52, 0x49, 0x46, 0x46], 'webp'],  // RIFF....WEBP
  [[0x47, 0x49, 0x46], 'gif'],
]

function detectFormat(buf: Buffer): string | null {
  for (const [sig, ext] of MAGIC) {
    if (sig.every((b, i) => buf[i] === b)) return ext
  }
  return null
}

/** CDN 缩略图地址 → 原图地址 的升级规则（bing 结果常指向缩放版） */
export function upgradeUrl(url: string): string {
  // 去哪儿: xxx.jpg_r_480x360x95_hash → xxx.jpg
  if (/qunarzz\.com/.test(url)) return url.replace(/(\.(?:jpg|jpeg|png))_r_\d+x\d+.*$/i, '$1')
  // 通用: 扩展名后的 _宽x高 尾巴
  const m = url.match(/^(https?:\/\/[^?]+?\.(?:jpg|jpeg|png))(_\d+x\d+.*?)?$/i)
  if (m && m[2]) return m[1]!
  return url
}

/** 纯 JS 读尺寸（jpeg SOF / png IHDR 头部解析，无平台依赖——容器里没有 macOS sips） */
function imageSizeFromBuffer(buf: Buffer, fmt: string): { w: number; h: number } {
  try {
    if (fmt === 'png' && buf.length > 24) return { w: buf.readUInt32BE(16), h: buf.readUInt32BE(20) }
    if (fmt === 'jpg') {
      // SOF0-SOF15 标记(除 C4/C8/CC)含尺寸；跳过 APPn 段扫描
      let off = 2
      while (off + 9 < buf.length) {
        if (buf[off] !== 0xff) break
        const marker = buf[off + 1]!
        if (marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc) {
          return { h: buf.readUInt16BE(off + 5), w: buf.readUInt16BE(off + 7) }
        }
        off += 2 + buf.readUInt16BE(off + 2)
      }
    }
  } catch { /* fallthrough */ }
  return { w: 0, h: 0 }
}

/** 下载原图入库。返回磁盘路径；webp/gif 用 sips 转 png */
export async function downloadWebPhoto(rawUrl: string, destDir: string, stem: string): Promise<string> {
  const url = upgradeUrl(rawUrl)
  const r = await fetch(url, {
    headers: {
      'user-agent': 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0 Safari/537.36',
      referer: 'https://cn.bing.com/',
    },
    signal: AbortSignal.timeout(25000),
  })
  if (!r.ok) throw new Error(`下载失败 HTTP ${r.status}`)
  const buf = Buffer.from(await r.arrayBuffer())
  if (buf.length < 20 * 1024) throw new Error('文件太小，疑似占位图或防盗链拦截')
  if (buf.length > 25 * 1024 * 1024) throw new Error('文件超过 25MB，放弃')
  const fmt = detectFormat(buf)
  if (!fmt) throw new Error('不是有效的图片文件（可能被防盗链换成 HTML 了）')
  if (fmt === 'jpg' || fmt === 'png') {
    const path = join(destDir, `${stem}.${fmt}`)
    writeFileSync(path, buf)
    const { w } = imageSizeFromBuffer(buf, fmt)
    if (w > 0 && w < 640) throw new Error(`图片仅 ${w}px 宽，放大到 PPT 会糊，换一张`)
    return path
  }
  // webp/gif → sips 转 png（macOS 原生）
  const raw = join(destDir, `${stem}.raw.${fmt}`)
  writeFileSync(raw, buf)
  const out = join(destDir, `${stem}.png`)
  if (process.platform !== 'darwin') {
    throw new Error(`该图是 ${fmt} 格式，服务器暂不支持转换，换一张 jpg 的`)
  }
  try {
    execFileSync('sips', ['-s', 'format', 'png', raw, '--out', out], { stdio: 'pipe' })
    const { w } = imageSizeFromBuffer(readFileSync(out), 'png')
    if (w > 0 && w < 640) throw new Error(`图片仅 ${w}px 宽，放大到 PPT 会糊，换一张`)
    return out
  } catch (e) {
    if (e instanceof Error && e.message.includes('宽')) throw e
    throw new Error(`格式 ${fmt} 需要转换但 sips 失败`)
  }
}
