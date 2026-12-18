/**
 * 实景照片生成客户端：OpenAI 兼容图像 API（fast.nyro.lol 或任何同协议端点）。
 *
 * - 凭据只从环境变量读：YX_PHOTO_DECK_API_KEY / YX_PHOTO_DECK_API_BASE，不进代码、不进日志
 * - 磁盘缓存：同一提示词+尺寸不重复生成（省费用），缓存键是 sha256 摘要
 * - 返回本地文件路径，pptxgenjs 直接引用
 */
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

const API_BASE = () => (process.env.YX_PHOTO_DECK_API_BASE ?? 'https://fast.nyro.lol').replace(/\/+$/, '')
const API_KEY = () => {
  const key = process.env.YX_PHOTO_DECK_API_KEY?.trim()
  if (!key) throw new Error('缺少 YX_PHOTO_DECK_API_KEY 环境变量，无法生成实景照片。')
  return key
}

export interface PhotoRequest {
  /** 场景描述（中文或英文均可，会拼入纪实摄影风格模板） */
  scene: string
  /** 横版 landscape / 竖版 portrait / 方图 square，默认横版 */
  orientation?: 'landscape' | 'portrait' | 'square'
  /** 缓存目录 */
  cacheDir: string
  /** 模型，默认 gpt-image-2.5 */
  model?: string
}

const SIZES = { landscape: '1536x1024', portrait: '1024x1536', square: '1024x1024' } as const

/** 纪实抓拍风格模板：目标是「像摄影师现场拍的」，不是「像 AI 画的」。
 *  实测教训（2026-12-17）：fast.nyro.lol 上游对长篇指令式提示词会误判成
 *  图片编辑对话而拒绝生成；简短场景描述 4/4 成功。因此模板保持极简，
 *  不写否定句、不堆相机参数。 */
export function documentaryPrompt(scene: string): string {
  return `Candid documentary photograph, photojournalism, natural light. ${scene}`
}

// 实测（2026-12-17，fast.nyro.lol）：横版 1536x1024 在 gpt-image-2.5 下恒 400、
// 在 gpt-image-2 下遇到复杂提示词会被上游误判为图片编辑请求（3/3 复现）；
// gpt-image-2.6 横版+复杂提示词稳定。竖版/方图 2.5 正常。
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
  const cached = join(req.cacheDir, `${digest}.png`)
  if (existsSync(cached)) return cached

  const chain = [model, model, ...(FALLBACK_MODELS[orientation] ?? []), model]
  let lastError = ''
  for (const tryModel of chain) {
    try {
      return await requestOnce(tryModel, size, prompt, cached)
    } catch (error) {
      lastError = error instanceof Error ? error.message : String(error)
      await new Promise((r) => setTimeout(r, 1500))
    }
  }
  throw new Error(`图像生成失败（已试 ${chain.join(' / ')}）：${lastError}`)
}

async function requestOnce(model: string, size: string, prompt: string, cached: string): Promise<string> {
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), 120_000)
  try {
    const response = await fetch(`${API_BASE()}/v1/images/generations`, {
      method: 'POST',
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
      const img = await fetch(item.url, { signal: AbortSignal.timeout(60_000) })
      if (!img.ok) throw new Error(`图片下载失败 ${img.status}`)
      bytes = Buffer.from(await img.arrayBuffer())
    } else {
      throw new Error('图像 API 响应里既没有 b64_json 也没有 url')
    }
    writeFileSync(cached, bytes)
    writeFileSync(cached.replace(/\.png$/, '.prompt.txt'), prompt)
    return cached
  } finally {
    clearTimeout(timer)
  }
}

/** 批量并发生成（有限并发），返回与输入同序的路径数组。 */
export async function generatePhotos<T extends PhotoRequest>(requests: T[], concurrency = 3): Promise<string[]> {
  const results: string[] = new Array(requests.length)
  let cursor = 0
  async function worker() {
    while (cursor < requests.length) {
      const i = cursor++
      results[i] = await generatePhoto(requests[i]!)
    }
  }
  await Promise.all(Array.from({ length: Math.min(concurrency, requests.length) }, worker))
  return results
}
