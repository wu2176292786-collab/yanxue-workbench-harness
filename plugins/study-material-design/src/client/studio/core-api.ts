/**
 * 图像工作台向研学后端要最终的生图提示词（POST /study/api/studio/prompt）。
 *
 * 界面里的表单和「查看提示词」用浏览器里那份镜像即时渲染；真正发给生图模型的那一段
 * 由后端拼——和 Agent 工具走的是同一个接口，后端因此是唯一说了算的地方。
 */
import type { MaterialSize } from './materials.ts'
import { MATERIAL_PROMPTS, type ScenePlan } from './prompts.ts'

export interface StudioPromptBody {
  materialId: string
  sizeIndex?: number
  customSize?: { w: number; h: number; unit: MaterialSize['unit'] }
  values: Record<string, string>
  style?: string
  extra?: string
  projectId?: string
  model?: string
  ratios?: string[]
  scenePlan?: ScenePlan
  /** 界面自己带入过项目资料，用户清空的字段就是要空着：不让后端再带入一次。 */
  fillFromProject: false
}
export interface StudioPromptReply {
  prompt: string
  aspectRatio: string
  exactRatio: boolean
  visualSpecRevision: number | null
  notes: string[]
}

export interface StudioPromptInput {
  materialId: string
  /** 选的是第几个预设尺寸；'custom' 时用 size。 */
  picked: number | 'custom'
  size: MaterialSize
  values: Record<string, string>
  style: string
  extra: string
  projectId: string | null
  model: string
  ratios: readonly string[]
  scenePlan: ScenePlan | null
}

/** 只发这种物料自己的字段：旧版本留在草稿里的 key 不带过去。 */
export function studioPromptBody(input: StudioPromptInput): StudioPromptBody {
  const known = new Set((MATERIAL_PROMPTS[input.materialId]?.fields ?? []).map(field => field.key))
  const values = Object.fromEntries(Object.entries(input.values).filter(([key, value]) => known.has(key) && value.trim() !== ''))
  return {
    materialId: input.materialId,
    ...(input.picked === 'custom' ? { customSize: { w: input.size.w, h: input.size.h, unit: input.size.unit } } : { sizeIndex: input.picked }),
    values,
    ...(input.style.trim() ? { style: input.style } : {}),
    ...(input.extra.trim() ? { extra: input.extra } : {}),
    ...(input.projectId ? { projectId: input.projectId } : {}),
    ...(input.model ? { model: input.model } : {}),
    ...(input.ratios.length ? { ratios: [...input.ratios] } : {}),
    ...(input.scenePlan ? { scenePlan: input.scenePlan } : {}),
    fillFromProject: false,
  }
}

export class StudioPromptError extends Error {
  readonly status: number
  constructor(message: string, status: number) {
    super(message)
    this.name = 'StudioPromptError'
    this.status = status
  }
}

export async function requestStudioPrompt(body: StudioPromptBody, signal?: AbortSignal, fetchImpl: typeof fetch = fetch): Promise<StudioPromptReply> {
  let response: Response
  try {
    response = await fetchImpl('/study/api/studio/prompt', {
      method: 'POST', credentials: 'same-origin', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body), ...(signal ? { signal } : {}),
    })
  } catch (error) {
    if (error instanceof Error && error.name === 'AbortError') throw error
    throw new StudioPromptError('连不上研学后端，请检查网络后再试', 0)
  }
  const text = await response.text()
  let json: Record<string, unknown> = {}
  try { json = text ? JSON.parse(text) as Record<string, unknown> : {} } catch { /* 不是 JSON：按状态码报错 */ }
  if (!response.ok) {
    const fallback = response.status >= 500 ? '研学后端暂时不可用，请稍后再试' : `请求失败（${response.status}）`
    throw new StudioPromptError(typeof json.message === 'string' ? json.message : fallback, response.status)
  }
  if (typeof json.prompt !== 'string' || !json.prompt || typeof json.aspectRatio !== 'string') {
    throw new StudioPromptError('研学后端没有返回提示词，请稍后再试', response.status)
  }
  return json as unknown as StudioPromptReply
}
