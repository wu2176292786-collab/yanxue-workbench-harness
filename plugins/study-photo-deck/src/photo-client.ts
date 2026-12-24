/**
 * 实景照片生成客户端：OpenAI 兼容图像 API。
 *
 * 安全与空间升级（2026-12-18）：
 * - 上游返回 URL 时经 safeFetchBuffer 校验防 SSRF 与超大体攻击；
 * - 生成图经 sharp 压缩为 MozJPEG Q88 (≤1600px) 落盘，单张从 2.6MB 降至 ~180KB（省空间 14 倍）；
 * - 兼容已存在的旧 .png 缓存键。
 */
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import sharp from 'sharp'
import { safeFetchBuffer } from './ssrf-guard.ts'

const API_BASE = () => (process.env.YX_PHOTO_DECK_API_BASE ?? 'https://fast.nyro.lol').replace(/\/+$/, '')
const API_KEY = () => {
  const key = process.env.YX_PHOTO_DECK_API_KEY?.trim()
  if (!key) throw new Error('缺少 YX_PHOTO_DECK_API_KEY 环境变量，无法生成实景照片。')
  return key
}

export interface PhotoRequest {
  scene: string
  orientation?: 'landscape' | 'portrait' | 'square'
  cacheDir: string
  model?: string
  /** Only one upstream request for a user-confirmed slide, even on a timeout. */
  singleAttempt?: boolean
  /** Reserve the workspace quota only on an actual cache miss. */
  beforeRequest?: () => void
}

const SIZES = { landscape: '1536x1024', portrait: '1024x1536', square: '1024x1024' } as const

export function documentaryPrompt(scene: string): string {
  return `Candid documentary photograph, photojournalism, natural light. ${scene}`
}

const MODEL_BY_ORIENTATION = { landscape: 'gpt-image-2.6', portrait: 'gpt-image-2.5', square: 'gpt-image-2.5' } as const
const FALLBACK_MODELS: Record<string, string[]> = {
  landscape: ['gpt-image-2.6-flare', 'gpt-image-2.5-flare', 'gpt-image-2'],
  portrait: ['gpt-image-2.6', 'gpt-image-2.6-flare'],
  square: ['gpt-image-2.6', 'gpt-image-2.6-flare'],
}

export async function generatePhoto(req: PhotoRequest): Promise<string> {
  const orientation = req.orientation ?? 'landscape'
  const size = SIZES[orientation]
  const model = req.model ?? MODEL_BY_ORIENTATION[orientation]
  const prompt = documentaryPrompt(req.scene)
  const digest = createHash('sha256').update(`${model}|${size}|${prompt}`).digest('hex').slice(0, 16)
  mkdirSync(req.cacheDir, { recursive: true })
  const cachedJpg = join(req.cacheDir, `${digest}.jpg`)
  const cachedPng = join(req.cacheDir, `${digest}.png`)
  if (existsSync(cachedJpg)) return cachedJpg
  if (existsSync(cachedPng)) return cachedPng

  req.beforeRequest?.()
  if (req.singleAttempt) return requestOnce(model, size, prompt, cachedJpg)
  const chain = [model, model, ...(FALLBACK_MODELS[orientation] ?? []), model]
  let lastError = ''
  for (const tryModel of chain) {
    try {
      return await requestOnce(tryModel, size, prompt, cachedJpg)
    } catch (error) {
      lastError = error instanceof Error ? error.message : String(error)
      await new Promise((r) => setTimeout(r, 1500))
    }
  }
  throw new Error(`图像生成失败（已试 ${chain.join(' / ')}）：${lastError}`)
}

async function requestOnce(model: string, size: string, prompt: string, cachedJpg: string): Promise<string> {
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), 600_000)
  try {
    const response = await fetch(`${API_BASE()}/v1/images/generations`, {
      method: 'POST', redirect: 'error',
      headers: { authorization: `Bearer ${API_KEY()}`, 'content-type': 'application/json' },
      body: JSON.stringify({ model, prompt, size, n: 1 }),
      signal: controller.signal,
    })
    if (!response.ok) {
      const text = await response.text().catch(() => '')
      throw new Error(`图像 API 返回 ${response.status}: ${text.slice(0, 200)}`)
    }
    const data = (await response.json()) as { data?: Array<{ b64_json?: string; url?: string }> }
    const item = data.data?.[0]
    let bytes: Buffer
    if (item?.b64_json) {
      bytes = Buffer.from(item.b64_json, 'base64')
    } else if (item?.url) {
      const img = await safeFetchBuffer(item.url, { timeoutMs: 60_000, maxBytes: 25 * 1024 * 1024 })
      if (img.status < 200 || img.status >= 300) throw new Error(`图片下载失败 ${img.status}`)
      bytes = img.buffer
    } else {
      throw new Error('图像 API 响应里既没有 b64_json 也没有 url')
    }
    // 转码为高质量 MozJPEG Q88 (≤1600px)，体积较原始 PNG 缩小 ~14 倍
    const optimized = await sharp(bytes)
      .rotate()
      .resize({ width: 1600, height: 1600, fit: 'inside', withoutEnlargement: true })
      .jpeg({ quality: 88, mozjpeg: true, progressive: true })
      .toBuffer()
    writeFileSync(cachedJpg, optimized)
    writeFileSync(cachedJpg.replace(/\.jpg$/, '.prompt.txt'), prompt)
    return cachedJpg
  } finally {
    clearTimeout(timer)
  }
}

export async function generatePhotos(requests: PhotoRequest[], concurrency = 3): Promise<string[]> {
  const results = new Array<string>(requests.length)
  let next = 0
  async function worker() {
    while (next < requests.length) {
      const idx = next++
      results[idx] = await generatePhoto(requests[idx]!)
    }
  }
  await Promise.all(Array.from({ length: Math.min(concurrency, requests.length) }, worker))
  return results
}
