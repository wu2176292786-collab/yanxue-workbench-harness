/**
 * 物料任务单的界面入口：读写 /study/api/projects/:id/studio/sheet（后端 study-mock/server/src/studio/sheet.ts）。
 * Agent 工具读写的是同一份；规则（待确认、谁填的谁说了算、版本冲突）都在后端，这里只转发和整理错误。
 */
import type { MaterialSize } from './materials.ts'
import { MATERIAL_PROMPTS, type ScenePlan } from './prompts.ts'

export type SheetState = 'unconfirmed' | 'incomplete' | 'ready' | 'requested' | 'changed' | 'done'
export interface SheetItem {
  rowId: string
  artworkEnabled?: boolean
  press?: {bannerLayout?:boolean;engine?:'dual-v1';compensate?:boolean;hasType?:boolean;asset?:{id:string;url:string};id:string;state:'queued'|'running'|'failed'|'ready'|'stale'|'cancelled';active:boolean;progress:number
    crop?:[number,number];online:boolean;error:string|null;expiresAt:number|null;width:number;height:number;dpi:number;bleed:number;pageScale:number;baseScan:string}
  supported: boolean
  materialId?: string
  projectMaterialId: string
  name: string
  quantity: number
  size?: MaterialSize & { text: string; ratio: string; index?: number; custom?: boolean }
  values?: Record<string, string>
  sources?: Record<string, 'project' | 'user' | 'agent'>
  style?: string
  extra?: string
  missing?: { key: string; label: string }[]
  addedBy?: 'user' | 'agent'
  confirmed?: boolean
  state?: SheetState
  stateLabel?: string
  next?: string | null
  changedAfterArchive?: boolean
  assetId: string | null
  revision?: number
  note?: string
  /** 助手加的行：用户点名要的（原话里的叫法），还是助手自己提议的（null）。 */
  requestedAs?: string | null
  /** 在不在用户批准的生成批次里；claimed = 助手已经按这份批准发起过；valid = 批准后内容没改过。 */
  run?: { id: string; claimed: boolean; valid: boolean; background?: {
    state:'queued'|'running'|'candidate'|'failed'|'unknown'|'stopped'
    reason?:string; rawUrl?:string; candidateAssetId?:string
  } } | null
  acceptance?: { by: 'user'; at: number; acceptedWarnings: boolean; vector?:boolean } | null
  /** 归档的那张图的自检结果（像素、比例、印刷精度；文字要人核对）。 */
  check?: { level: 'ok' | 'warn' | 'unknown'; pixels: { width: number; height: number } | null; items: { key: string; level: 'ok' | 'warn' | 'unknown'; text: string }[] } | null
}
export interface Sheet {
  projectId: string
  items: SheetItem[]
  counts: Record<'total' | SheetState | 'unsupported', number>
  visual: { specRevision: number | null; hasHero: boolean }
  /** 交给助手生成的批次进度；没有批次时为 null。 */
  run?: { id: string; total: number; claimed: number; archived: number; remaining: number; outdated: number } | null
}
export interface SheetPromptReply { bannerLayout?: boolean; prompt: string; aspectRatio: string; exactRatio: boolean; visualSpecRevision: number | null; notes: string[]; item: SheetItem }

export class SheetError extends Error {
  readonly status: number
  readonly code: string
  constructor(message: string, status: number, code = '') {
    super(message)
    this.name = 'SheetError'
    this.status = status
    this.code = code
  }
}

export type Fetch = typeof fetch
async function call<T>(method: string, projectId: string, rest: string, body: unknown, signal: AbortSignal | undefined, fetchImpl: Fetch): Promise<T> {
  let response: Response
  try {
    response = await fetchImpl(`/study/api/projects/${encodeURIComponent(projectId)}/studio/sheet${rest}`, {
      method, credentials: 'same-origin', cache: 'no-store',
      ...(body === undefined ? {} : { headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }),
      ...(signal ? { signal } : {}),
    })
  } catch (error) {
    if (error instanceof Error && error.name === 'AbortError') throw error
    throw new SheetError('连不上研学后端，请检查网络后再试', 0)
  }
  const text = await response.text()
  let json: Record<string, unknown> = {}
  try { json = text ? JSON.parse(text) as Record<string, unknown> : {} } catch { /* 不是 JSON：按状态码报错 */ }
  if (!response.ok) {
    const fallback = response.status >= 500 ? '研学后端暂时不可用，请稍后再试' : `请求失败（${response.status}）`
    throw new SheetError(typeof json.message === 'string' ? json.message : fallback, response.status, typeof json.error === 'string' ? json.error : '')
  }
  return json as T
}

const row = (rowId: string, rest = '') => `/items/${encodeURIComponent(rowId)}${rest}`

export const getSheet = (projectId: string, signal?: AbortSignal, f: Fetch = fetch) => call<Sheet>('GET', projectId, '', undefined, signal, f)
export const addSheetItems = (projectId: string, items: SheetAddItem[], signal?: AbortSignal, f: Fetch = fetch) =>
  call<{ added: SheetItem[]; sheet: Sheet }>('POST', projectId, '/items', { items }, signal, f)
export const patchSheetItem = (projectId: string, rowId: string, body: SheetPatch, signal?: AbortSignal, f: Fetch = fetch) =>
  call<{ changed: boolean; item: SheetItem }>('PATCH', projectId, row(rowId), body, signal, f)
export const confirmSheetItem = (projectId: string, rowId: string, signal?: AbortSignal, f: Fetch = fetch, expectedRevision?: number) =>
  call<{ changed: boolean; item: SheetItem }>('POST', projectId, row(rowId, '/confirm'), { expectedRevision }, signal, f)
export const confirmSheet = (projectId: string, signal?: AbortSignal, f: Fetch = fetch) =>
  call<{ confirmed: number; sheet: Sheet }>('POST', projectId, '/confirm', {}, signal, f)
export const reopenSheetItem = (projectId: string, rowId: string, expectedRevision: number, signal?: AbortSignal, f: Fetch = fetch) =>
  call<{ changed: boolean; item: SheetItem }>('POST', projectId, row(rowId, '/reopen'), { expectedRevision }, signal, f)
export const sheetItemPrompt = (projectId: string, rowId: string, body: { expectedRevision?: number; model?: string; ratios?: string[]; scenePlan?: ScenePlan; bannerLayout?: boolean }, signal?: AbortSignal, f: Fetch = fetch) =>
  call<SheetPromptReply>('POST', projectId, row(rowId, '/prompt'), body, signal, f)
/** 批准一个批次的完整上下文：界面必须按它当前看到的模型、比例、视觉规范和主视觉提交，服务端据此构造权威提示词和派单指纹。 */
export interface SheetRunApproval {
  background?:boolean
  unitPrice?:number
  heroSetAt?:number
  rows: { rowId: string; expectedRevision: number }[]
  /** 批准时选择的生图模型；助手派单按这个模型出图。 */
  model: string
  /** 这个模型当前可用的比例列表；服务端按它吸附每张物料的画幅。 */
  ratios: string[]
  /** 参考项目主视觉（hero）出图；为 true 时必须带 heroAssetId。 */
  useHero: boolean
  heroAssetId?: string | null
  /** 批准时看到的视觉规范版本；服务端发现版本变了会拒绝并要求重新核对。 */
  visualSpecRevision?: number | null
}
/** 用户批准一个批次：这几行交给助手生成，一行一张。 */
export const approveSheetRun = (projectId: string, approval: SheetRunApproval, signal?: AbortSignal, f: Fetch = fetch) =>
  call<{ runId: string; sheet: Sheet }>('POST', projectId, '/runs', approval, signal, f)
/** 用户停掉批次里还没发起的行。 */
export const cancelSheetRun = (projectId: string, runId: string, signal?: AbortSignal, f: Fetch = fetch) =>
  call<{ cancelled: number; sheet: Sheet }>('POST', projectId, `/runs/${encodeURIComponent(runId)}/cancel`, {}, signal, f)
/**
 * 文字层合成：把生成回来的无字底图交给后端叠上这一行的精确文字。
 * 文字只认行里的 values——客户端传不了文字，服务端按行事实排版。
 * 返回 null 表示服务端判定「没有东西可叠」（204，值全空），调用方直接用原图。
 * 失败（字体缺失、行不存在、图损坏）如实抛错——宁可归档失败，也不把无字底图当成品归档。
 */
export async function composeMaterialImage(projectId: string, rowId: string, image: Blob, signal?: AbortSignal, f: Fetch = fetch, expectedRevision?:number): Promise<Blob | null> {
  const form = new FormData()
  form.set('file', image, 'base.png')
  form.set('materialRowId', rowId)
  if(expectedRevision!==undefined)form.set('expectedRevision',String(expectedRevision))
  const response = await f(`/study/api/projects/${encodeURIComponent(projectId)}/studio/compose`, {
    method: 'POST', credentials: 'same-origin', body: form, ...(signal ? { signal } : {}),
  })
  if (response.status === 204) return null
  if (!response.ok) {
    let message = `文字合成失败（${response.status}）`
    try { const body = await response.json(); if (body?.message) message = body.message } catch { /* 保留默认文案 */ }
    throw new SheetError(message, response.status)
  }
  return await response.blob()
}

export async function removeSheetItem(projectId: string, rowId: string, signal?: AbortSignal, f: Fetch = fetch): Promise<void> {
  const response = await f(`/study/api/projects/${encodeURIComponent(projectId)}/materials/${encodeURIComponent(rowId)}`, { method: 'DELETE', credentials: 'same-origin', ...(signal ? { signal } : {}) })
  if (!response.ok) throw new SheetError(`删除失败（${response.status}）`, response.status)
}

/** 表单里这一种物料当前填的内容。 */
export interface SheetForm {
  materialId: string
  picked: number | 'custom'
  size: MaterialSize
  values: Record<string, string>
  style: string
  extra: string
}
export interface SheetAddItem {
  quantity?: number
  materialId: string
  sizeIndex?: number
  customSize?: { w: number; h: number; unit: MaterialSize['unit'] }
  values: Record<string, string>
  style?: string
  extra?: string
}
export interface SheetPatch extends Partial<Omit<SheetAddItem, 'materialId'>> { expectedRevision: number }

const sizeOfForm = (form: SheetForm) => form.picked === 'custom'
  ? { customSize: { w: form.size.w, h: form.size.h, unit: form.size.unit } }
  : { sizeIndex: form.picked }
const knownValues = (form: SheetForm) => {
  const known = new Set((MATERIAL_PROMPTS[form.materialId]?.fields ?? []).map(field => field.key))
  return Object.fromEntries(Object.entries(form.values).filter(([key, value]) => known.has(key) && value.trim() !== ''))
}

/** 把表单当前内容加进清单。 */
export function sheetAddFromForm(form: SheetForm): SheetAddItem {
  return {
    materialId: form.materialId, ...sizeOfForm(form), values: knownValues(form),
    ...(form.style.trim() ? { style: form.style } : {}), ...(form.extra.trim() ? { extra: form.extra } : {}),
  }
}

/**
 * 生成前把表单内容写回清单上的这一行。表单里清空了的字段发空字符串（= 清空）；
 * 没变的字段后端不会改它的来源，所以「项目带入」「助手填」的标记不会因为这次保存变成「用户填」。
 */
export function sheetPatchFromForm(item: SheetItem, form: SheetForm): SheetPatch {
  const values = knownValues(form)
  for (const key of Object.keys(item.values ?? {})) if (!(key in values)) values[key] = ''
  return { expectedRevision: item.revision ?? 0, ...sizeOfForm(form), values, style: form.style, extra: form.extra }
}

/** 打开清单上的一行：它的内容就是表单内容。 */
export function formFromItem(item: SheetItem): { materialId: string; sizeIndex: number | 'custom'; custom?: { w: string; h: string; unit: MaterialSize['unit'] }; values: Record<string, string>; style: string; extra: string } | null {
  if (!item.supported || !item.materialId || !item.size) return null
  return {
    materialId: item.materialId,
    sizeIndex: item.size.custom ? 'custom' : item.size.index ?? 0,
    ...(item.size.custom ? { custom: { w: String(item.size.w), h: String(item.size.h), unit: item.size.unit } } : {}),
    values: { ...(item.values ?? {}) }, style: item.style ?? '', extra: item.extra ?? '',
  }
}
