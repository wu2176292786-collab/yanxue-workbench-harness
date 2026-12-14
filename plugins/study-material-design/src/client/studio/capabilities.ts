/**
 * 当前生图模型到底接受哪些比例（图像工作台 · 物料模式）。
 *
 * 插件 0.12.5 一个渠道只有一张比例表，下拉里却能在多个模型间切换：比例表里有
 * 7:1，用户选 minimax-H3 时生成必然被上游 400 拒绝（H3 要求宽高比在 1:3–3:1）。
 * 物料模式按成品尺寸吸附比例，所以条幅、分队手环这类超宽物料会正好吸到 7:1。
 *
 * 这里从研学后端读全仓库唯一的那份能力表（GET /api/image-capabilities，与实例
 * 入口、模板中心同源），按当前模型过滤后再吸附。读不到（后端没起来、旧版本）就
 * 不过滤，退回插件给的列表——宁可和原来一样，也不要把用户的选择全清空。
 *
 * 纯函数 + 一个不抛错的 fetch，测试直接跑。
 */

export interface ImageModelCapability {
  status: string
  accepts: string[]
  rejects: Record<string, string>
  distorts: Record<string, string>
  edit: string
  evidence: string
}

export interface ImageCapabilities {
  version: number
  updatedAt: string
  aspects: { label: string; size: string; ratio: number }[]
  models: Record<string, ImageModelCapability>
  unknownModel: { accepts: string[]; why: string }
}

function isCapabilities(value: unknown): value is ImageCapabilities {
  if (!value || typeof value !== 'object') return false
  const caps = value as Partial<ImageCapabilities>
  if (!caps.models || typeof caps.models !== 'object') return false
  for (const model of Object.values(caps.models)) {
    if (!model || !Array.isArray(model.accepts)) return false
  }
  return true
}

/**
 * 当前模型可用的比例。能力表里没有这个模型、或者过滤后一个不剩时，不过滤：
 * 插件那张表本身已经按「所有模型都接受」收窄过，这里只做更严的那一层。
 */
export function ratiosForModel(
  ratios: readonly string[],
  model: string | undefined | null,
  caps: ImageCapabilities | null | undefined,
): string[] {
  if (!caps || !model) return [...ratios]
  const capability = caps.models[model]
  if (!capability) return [...ratios]
  const usable = ratios.filter((ratio) => capability.accepts.includes(ratio))
  return usable.length > 0 ? usable : [...ratios]
}

/** 这个比例在当前模型下会怎样：被拒绝（rejects）还是被悄悄改比例（distorts）。 */
export function caveatFor(
  ratio: string,
  model: string | undefined | null,
  caps: ImageCapabilities | null | undefined,
): { kind: 'rejects' | 'distorts'; reason: string } | null {
  if (!caps || !model) return null
  const capability = caps.models[model]
  if (!capability) return null
  if (capability.rejects[ratio]) return { kind: 'rejects', reason: capability.rejects[ratio]! }
  if (capability.distorts[ratio]) return { kind: 'distorts', reason: capability.distorts[ratio]! }
  return null
}

/** 读能力表；任何失败都返回 null（调用方按「不过滤」处理）。 */
export async function fetchImageCapabilities(signal?: AbortSignal): Promise<ImageCapabilities | null> {
  try {
    const response = await fetch('/study/api/image-capabilities', signal ? { signal } : undefined)
    if (!response.ok) return null
    const body: unknown = await response.json()
    return isCapabilities(body) ? body : null
  } catch {
    return null
  }
}
