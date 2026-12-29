/**
 * 网络实景图抓取：Bing 图片搜索 → 过滤水印/广告源 → 安全下载并压缩入库。
 *
 * 安全与性能升级（2026-12-18）：
 * - downloadWebPhoto 强制经 safeFetchBuffer 逐跳校验 SSRF（拦截内网/租户网/元数据/IPv4-mapped IPv6/非 80&443 端口）；
 * - 原生 sharp 解码并支持 JPEG/PNG/WebP/GIF（彻底解决 Linux 容器无法转 WebP/GIF 的历史缺陷），统一压缩为 MozJPEG Q88 (≤1600px)。
 */
import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
import sharp from 'sharp'
import { BlockedUrlError, safeFetchBuffer } from '../../plugins/study-photo-deck/src/ssrf-guard.ts'

export interface WebPhotoCandidate {
  id: string
  url: string
  thumb: string
  title: string
  host: string
}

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
  [[0x52, 0x49, 0x46, 0x46], 'webp'],
  [[0x47, 0x49, 0x46], 'gif'],
]

function detectFormat(buf: Buffer): string | null {
  for (const [sig, ext] of MAGIC) {
    if (sig.every((b, i) => buf[i] === b)) return ext
  }
  return null
}

export function upgradeUrl(url: string): string {
  if (/qunarzz\.com/.test(url)) return url.replace(/(\.(?:jpg|jpeg|png))_r_\d+x\d+.*$/i, '$1')
  const m = url.match(/^(https?:\/\/[^?]+?\.(?:jpg|jpeg|png))(_\d+x\d+.*?)?$/i)
  if (m && m[2]) return m[1]!
  return url
}

/** 安全下载网络图片并统一经 sharp 压缩为 MozJPEG Q88 (≤1600px) 入库 */
export async function downloadWebPhoto(rawUrl: string, destDir: string, stem: string): Promise<string> {
  const url = upgradeUrl(rawUrl)
  let res: { status: number; buffer: Buffer }
  try {
    res = await safeFetchBuffer(url, {
      headers: {
        'user-agent': 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0 Safari/537.36',
        referer: 'https://cn.bing.com/',
      },
      timeoutMs: 25_000,
      maxBytes: 25 * 1024 * 1024,
      maxRedirects: 3,
    })
  } catch (e) {
    if (e instanceof BlockedUrlError) throw new Error(`地址不被允许：${e.message}`)
    throw new Error('图片下载失败或超时，请换一张')
  }
  if (res.status < 200 || res.status >= 300) throw new Error('图片源站拒绝访问，请换一张')
  const buf = res.buffer
  if (buf.length < 20 * 1024) throw new Error('文件太小，疑似占位图或防盗链拦截')
  const fmt = detectFormat(buf)
  if (!fmt) throw new Error('不是有效的图片文件（可能被防盗链换成 HTML 了）')

  let meta: sharp.Metadata
  try {
    meta = await sharp(buf).metadata()
  } catch {
    throw new Error('图片已损坏或格式不受支持，换一张')
  }
  const w = meta.width ?? 0
  if (w > 0 && w < 640) throw new Error(`图片仅 ${w}px 宽，放大到 PPT 会糊，换一张`)

  const outPath = join(destDir, `${stem}.jpg`)
  const optimized = await sharp(buf)
    .rotate()
    .resize({ width: 1600, height: 1600, fit: 'inside', withoutEnlargement: true })
    .flatten({ background: { r: 255, g: 255, b: 255 } })
    .jpeg({ quality: 88, mozjpeg: true, progressive: true })
    .toBuffer()
  writeFileSync(outPath, optimized)
  return outPath
}
