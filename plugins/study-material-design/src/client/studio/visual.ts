/**
 * 图像工作台和研学后端之间关于「项目视觉规范 / 画面方案 / 项目主视觉」的接口。
 *
 * 视觉规范存在项目上（后端 /api/projects/:id/visual），不在浏览器里：
 * 换电脑、换同事都是同一套，Agent 也读得到。这里只做转发和错误信息的整理。
 *
 * 后端对「模型没配置、超时、输出不合格」的回答是 200 + fallback + reason——
 * 那是设计好的退回路径，不是错误：调用方要据此退回固定模板，并把原因告诉用户。
 */
import type { MaterialBrief, ScenePlan, VisualSpec } from './prompts.ts'

export interface VisualHero {
  assetId: string
  /** 素材文件地址（/api/files/...）。 */
  url: string
  /** 设为项目主视觉时视觉规范是第几版。 */
  specRevision: number
  setAt: number
}
export interface VisualDoc { spec: VisualSpec | null; hero: VisualHero | null }
export interface ScenePlanResponse {
  plan: ScenePlan | null
  spec: VisualSpec | null
  specCreated: boolean
  fallback: boolean
  reason?: string
  model: string | null
  durationMs: number
  billed: boolean
}
export interface SpecResponse {
  spec: VisualSpec | null
  created?: boolean
  fallback?: boolean
  reason?: string
}
export type VisualSpecFields = Omit<VisualSpec, 'revision' | 'source'>

export class VisualApiError extends Error {
  readonly status: number
  constructor(message: string, status: number) {
    super(message)
    this.name = 'VisualApiError'
    this.status = status
  }
}

async function read<T>(response: Response): Promise<T> {
  const text = await response.text()
  let json: Record<string, unknown> = {}
  try { json = text ? JSON.parse(text) as Record<string, unknown> : {} } catch { /* 不是 JSON：按状态码报错 */ }
  if (!response.ok) {
    const fallback = response.status >= 500 ? '研学后端暂时不可用，请稍后再试' : `请求失败（${response.status}）`
    throw new VisualApiError(typeof json.message === 'string' ? json.message : fallback, response.status)
  }
  return json as T
}

/**
 * 断网、后端没起来时浏览器抛的是英文的 TypeError（Failed to fetch），不能直接给用户看；
 * 这里统一换成一句说得清原因的话。主动取消（AbortError）原样抛回去。
 */
async function call(input: string, init?: RequestInit): Promise<Response> {
  try {
    return await fetch(input, init)
  } catch (error) {
    if (error instanceof Error && error.name === 'AbortError') throw error
    throw new VisualApiError('连不上研学后端，请检查网络后再试', 0)
  }
}

const jsonInit = (method: string, body?: unknown, signal?: AbortSignal): RequestInit => ({
  method,
  credentials: 'same-origin',
  headers: { 'content-type': 'application/json' },
  ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  ...(signal ? { signal } : {}),
})

const base = (projectId: string) => `/study/api/projects/${encodeURIComponent(projectId)}/visual`

export const getVisual = (projectId: string, signal?: AbortSignal) =>
  call(base(projectId), { credentials: 'same-origin', ...(signal ? { signal } : {}) }).then(r => read<VisualDoc>(r))

/** 由文字模型根据项目资料生成一份视觉规范；已经有了就直接返回。 */
export const generateSpec = (projectId: string, signal?: AbortSignal) =>
  call(`${base(projectId)}/spec/generate`, jsonInit('POST', {}, signal)).then(r => read<SpecResponse>(r))

/** 用户改视觉规范：整份提交，带 expectedRevision；版本对不上后端返回 409。 */
export const saveSpec = (projectId: string, expectedRevision: number, fields: VisualSpecFields, signal?: AbortSignal) =>
  call(`${base(projectId)}/spec`, jsonInit('PUT', { expectedRevision, ...fields }, signal)).then(r => read<{ spec: VisualSpec }>(r))

export interface ScenePlanRequest {
  brief: MaterialBrief
  values: Record<string, string>
  style?: string
  activityType?: string
  extra?: string
}

export const requestScenePlan = (projectId: string, payload: ScenePlanRequest, signal?: AbortSignal) =>
  call(`${base(projectId)}/scene-plan`, jsonInit('POST', payload, signal)).then(r => read<ScenePlanResponse>(r))

export const setHero = (projectId: string, assetId: string, signal?: AbortSignal) =>
  call(`${base(projectId)}/hero`, jsonInit('PUT', { assetId }, signal)).then(r => read<{ hero: VisualHero }>(r))

export const clearHero = (projectId: string, signal?: AbortSignal) =>
  call(`${base(projectId)}/hero`, jsonInit('DELETE', undefined, signal)).then(r => read<{ ok: boolean }>(r))

/** 把一张图登记进素材中心，返回素材 id——「设为项目主视觉」需要这个 id。 */
export async function uploadImage(blob: Blob, filename: string, projectId: string, signal?: AbortSignal, tags: string[] = ['项目主视觉'], material?: { materialId: string; materialRowId: string }): Promise<{ id: string; url: string }> {
  const form = new FormData()
  form.set('file', blob, filename)
  form.set('filename', filename)
  form.set('projectId', projectId)
  form.set('tags', JSON.stringify(tags))
  if (material) {
    form.set('materialId', material.materialId)
    form.set('materialRowId', material.materialRowId)
  }
  const response = await call('/study/api/assets/upload', { method: 'POST', credentials: 'same-origin', body: form, signal })
  const { asset } = await read<{ asset: { id: string; url: string } }>(response)
  return asset
}

/** 取项目主视觉的图片内容，作为参考图交给生图模型。 */
export async function fetchHeroBlob(hero: VisualHero, signal?: AbortSignal): Promise<Blob> {
  const response = await call(hero.url.startsWith('/study/files/') ? hero.url : `/study/files${hero.url}`, { credentials: 'same-origin', ...(signal ? { signal } : {}) })
  if (!response.ok) throw new VisualApiError('项目主视觉的素材读不到（可能已被删除或移到回收站）', response.status)
  return await response.blob()
}
