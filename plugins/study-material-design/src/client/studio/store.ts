/**
 * 物料工作台的状态：两个组件共享，并存进浏览器本地存储。
 *
 * - 每种物料各自记住填过的内容和选过的尺寸，切走再切回来、刷新页面都还在；
 * - 每次点生成，把「这段提示词是用哪些填写内容拼出来的」记一笔，
 *   之后在历史里点开那张图，可以把当时的填写内容载回表单。
 * 只存在本机浏览器里，不上传。
 */
import type { SizeUnit } from './materials.ts'

export interface FormState {
  /** null = 自定义创建：用工作台原来的生成面板。 */
  materialId: string | null
  sizeIndex: Record<string, number | 'custom'>
  custom: Record<string, { w: string; h: string; unit: SizeUnit }>
  values: Record<string, Record<string, string>>
  style: string
  activityType: string
  extras: Record<string, string>
}
export interface StudioState extends FormState {
  libraryOpen: boolean
  query: string
  /** 窄宽度下当前显示哪一块。 */
  view: 'settings' | 'canvas' | 'history'
  /** 用户自己切到过无限画布：下次打开不再自动切回预览。 */
  preferInfinite: boolean
  /** 智能构思：生成前先让文字模型写这一张图的画面方案。默认开。 */
  smart: boolean
  /** 有项目主视觉时，生成其他物料把它作为参考图一起发给生图模型。默认开。 */
  useHero: boolean
}
/** specRevision = 这张图是按第几版视觉规范做的；null = 当时没有规范（固定模板）。 */
export interface GenerationRecord extends FormState { prompt: string; at: number; specRevision?: number | null }

export interface StorageLike { getItem(key: string): string | null; setItem(key: string, value: string): void }
const STATE_KEY = 'yx-ms:state:v1'
const HISTORY_KEY = 'yx-ms:history:v1'
const HISTORY_LIMIT = 60

export const DEFAULT_STATE: StudioState = {
  materialId: 'banner', sizeIndex: {}, custom: {}, values: {}, style: '', activityType: '', extras: {},
  libraryOpen: true, query: '', view: 'settings', preferInfinite: false, smart: true, useHero: true,
}

/** 2026-12-14 物料编号统一成项目物料清单的那一套；浏览器里按旧编号存的草稿和历史照样认。 */
const RENAMED: Record<string, string> = { handheld: 'sign', tentcard: 'tent-card', taskcard: 'checkin', socialposter: 'social' }
const renamed = (id: string) => RENAMED[id] ?? id
const renameKeys = (value: unknown): unknown => (typeof value === 'object' && value !== null && !Array.isArray(value)
  ? Object.fromEntries(Object.entries(value).map(([key, v]) => [renamed(key), v])) : value)

const isObj = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value)
const str = (value: unknown, fallback = '') => (typeof value === 'string' ? value : fallback)

/** 从存储里读回的内容不可信（旧版本、被手动改过），逐项校验，坏的丢掉。 */
export function reviveForm(input: unknown, knownMaterials: ReadonlySet<string>): Partial<FormState> {
  if (!isObj(input)) return {}
  const raw: Record<string, unknown> = {
    ...input, materialId: typeof input.materialId === 'string' ? renamed(input.materialId) : input.materialId,
    sizeIndex: renameKeys(input.sizeIndex), custom: renameKeys(input.custom), values: renameKeys(input.values), extras: renameKeys(input.extras),
  }
  const out: Partial<FormState> = {}
  if (raw.materialId === null || (typeof raw.materialId === 'string' && knownMaterials.has(raw.materialId))) out.materialId = raw.materialId
  if (isObj(raw.sizeIndex)) out.sizeIndex = Object.fromEntries(Object.entries(raw.sizeIndex).filter(([k, v]) => knownMaterials.has(k) && (v === 'custom' || (Number.isInteger(v) && (v as number) >= 0))) as [string, number | 'custom'][])
  if (isObj(raw.custom)) out.custom = Object.fromEntries(Object.entries(raw.custom).filter(([k, v]) => knownMaterials.has(k) && isObj(v) && ['cm', 'mm', 'px'].includes(str(v.unit)))
    .map(([k, v]) => [k, { w: str((v as any).w).slice(0, 8), h: str((v as any).h).slice(0, 8), unit: (v as any).unit as SizeUnit }]))
  if (isObj(raw.values)) out.values = Object.fromEntries(Object.entries(raw.values).filter(([k, v]) => knownMaterials.has(k) && isObj(v))
    .map(([k, v]) => [k, Object.fromEntries(Object.entries(v as Record<string, unknown>).filter(([, x]) => typeof x === 'string').map(([f, x]) => [f, (x as string).slice(0, 400)]))]))
  if (typeof raw.style === 'string') out.style = raw.style.slice(0, 80)
  if (typeof raw.activityType === 'string') out.activityType = raw.activityType.slice(0, 20)
  if (isObj(raw.extras)) out.extras = Object.fromEntries(Object.entries(raw.extras)
    .filter(([k, v]) => knownMaterials.has(k) && typeof v === 'string').map(([k, v]) => [k, (v as string).slice(0, 200)]))
  return out
}

export function loadState(storage: StorageLike | undefined, knownMaterials: ReadonlySet<string>): StudioState {
  try {
    const raw = JSON.parse(storage?.getItem(STATE_KEY) ?? 'null')
    if (!isObj(raw)) return { ...DEFAULT_STATE }
    return {
      ...DEFAULT_STATE, ...reviveForm(raw, knownMaterials),
      libraryOpen: raw.libraryOpen !== false, preferInfinite: raw.preferInfinite === true,
      smart: raw.smart !== false, useHero: raw.useHero !== false,
    }
  } catch { return { ...DEFAULT_STATE } }
}

export function saveState(storage: StorageLike | undefined, state: StudioState): void {
  const { query: _query, view: _view, ...persisted } = state
  try { storage?.setItem(STATE_KEY, JSON.stringify(persisted)) } catch { /* 存储满了或被禁用：不影响使用 */ }
}

export const formOf = (state: FormState): FormState => ({
  materialId: state.materialId, sizeIndex: state.sizeIndex, custom: state.custom, values: state.values,
  style: state.style, activityType: state.activityType, extras: state.extras,
})

function readHistory(storage: StorageLike | undefined): GenerationRecord[] {
  try {
    const raw = JSON.parse(storage?.getItem(HISTORY_KEY) ?? '[]')
    return Array.isArray(raw) ? raw.filter((r): r is GenerationRecord => isObj(r) && typeof r.prompt === 'string') : []
  } catch { return [] }
}

/** 记下这次生成用的填写内容。同一段提示词只留最新一条。只保留当前物料的内容，不把别的物料的草稿带进去。 */
export function rememberGeneration(storage: StorageLike | undefined, prompt: string, form: FormState, now: number, specRevision: number | null = null): void {
  const id = form.materialId
  if (!id) return
  const only = <T,>(map: Record<string, T>) => (id in map ? { [id]: map[id]! } : {})
  const record: GenerationRecord = { ...formOf(form), sizeIndex: only(form.sizeIndex), custom: only(form.custom), values: only(form.values), extras: only(form.extras), prompt, at: now, specRevision }
  const next = [record, ...readHistory(storage).filter(r => r.prompt !== prompt)].slice(0, HISTORY_LIMIT)
  try { storage?.setItem(HISTORY_KEY, JSON.stringify(next)) } catch { /* 同上 */ }
}

/** 这张图当时的填写内容；不是从物料面板生成的图找不到。 */
export function findGeneration(storage: StorageLike | undefined, prompt: string, knownMaterials: ReadonlySet<string>): (Partial<FormState> & { materialId: string; specRevision: number | null }) | null {
  const hit = readHistory(storage).find(r => r.prompt === prompt)
  if (!hit) return null
  const form = reviveForm(hit, knownMaterials)
  return typeof form.materialId === 'string' ? { ...form, materialId: form.materialId, specRevision: typeof hit.specRevision === 'number' ? hit.specRevision : null } : null
}

/** 把历史里的填写内容并回当前状态：只覆盖那一种物料，其他物料的草稿不动。 */
export function applyGeneration(state: StudioState, record: Partial<FormState> & { materialId: string }): StudioState {
  return {
    ...state, materialId: record.materialId,
    sizeIndex: { ...state.sizeIndex, ...record.sizeIndex }, custom: { ...state.custom, ...record.custom }, values: { ...state.values, ...record.values },
    style: record.style ?? state.style, activityType: record.activityType ?? state.activityType, extras: { ...state.extras, [record.materialId]: record.extras?.[record.materialId] ?? '' },
  }
}

/** 这种物料有没有填过内容（物料库里用小圆点标出来）。 */
export const hasDraft = (state: FormState, materialId: string) => !!state.extras[materialId]?.trim() || Object.values(state.values[materialId] ?? {}).some(v => v.trim() !== '')


/** 旧版全局草稿没有归属，绝不自动归给当前项目。未选项目的内容只在本次会话保留。 */
export function projectStorage(storage: StorageLike | undefined, projectId: string | null): StorageLike | undefined {
  if (!storage || !projectId) return
  const suffix = ':project:' + encodeURIComponent(projectId)
  return {
    getItem: key => storage.getItem(key + suffix),
    setItem: (key, value) => storage.setItem(key + suffix, value),
  }
}
