import type { ProofResult } from './ProofChecks.tsx'
import type { Direction } from './visual.ts'
import type { Brief } from './brief.ts'
import type { Project } from '../pages/api-projects.ts'
import { ApiError, request } from '../pages/api.ts'

const read = (signal?: AbortSignal): RequestInit => ({ cache: 'no-store', credentials: 'same-origin', signal })
// 本地关闭编辑功能时保留原工作台入口。未部署接口或未入选试点时隐藏。
export async function deskVisible(signal: AbortSignal) {
  try {
    const flags = await request<{enabled:boolean;hidden?:boolean}>('/api/studio/desk', read(signal))
    return typeof flags.enabled === 'boolean' && flags.hidden !== true
  } catch {
    return false
  }
}
export async function deskEnabled(signal?: AbortSignal) {
  try {
    return (await request<{ enabled: boolean }>('/api/studio/desk', read(signal))).enabled === true
  } catch {
    return false
  }
}

type DeskProject = Pick<Project, 'projectId' | 'name' | 'school' | 'theme' | 'activityDate' | 'location' | 'audience' | 'headcount' | 'courses' | 'brandColor' | 'updatedAt'>
export type DeskChoice = DeskProject & { deskUpdatedAt: number | null }
export interface DeskDoc {
  cloudExperts?: boolean
  glyphs?:import('./artwork.ts').Glyphs
  pressCapability?: {state:'closed'|'offline'|'available';bannerSizeIndex:number}
  effectiveFinalIds?: string[]
  factChanges?: Record<string,import('./FactReview.tsx').FactChange[]>
  generation?: import("./quotes.ts").Generation
  proofs?: Record<string,ProofResult>
  brief?: Brief
  directions?: Direction[]
  /** 方向卡的来源与新鲜度。stale 表示简报在此之后改过，卡片仍是可用的旧简报方向。fingerprint 绑定确认与预览的这批内容。 */
  directionsMeta?: {stale:boolean; source:string; briefVersion:string; generatedAt:number; sparse?:boolean; sceneType?:string|null; fingerprint?:string}
  projectId: string
  project: DeskProject
  access: { actorId: string; role: string; canWrite: boolean }
  sheetRows?: Array<{ id: string; materialId: string; quantity: number; proposed?: boolean
    sizeIndex?:number; rev?:number; customSize?:{w:number;h:number;unit:string} }>
  assets: Array<{ id: string; filename: string; width: number; height: number; version: string; ownerId: string; url: string }>
  revision: number
  previewSet?: { items:import('./items.ts').DeskItem[]; previewId:string }
  updatedAt: number | null
  state: Record<string, unknown>
}

const preparationPrefix='desk.preparation.v1.'
export const preparationKey=(doc:DeskDoc,single:boolean)=>preparationPrefix+JSON.stringify([doc.access.actorId,doc.projectId,single])

// 加载前尚不知道操作者，只判断项目是否需要只读恢复。读取清单内容时再按服务端返回的账号核验。
function recovering(projectId:string) {
  if (typeof window==='undefined') return false
  try {
    return Object.keys(sessionStorage).some(key=>key.startsWith(preparationPrefix) &&
      JSON.parse(key.slice(preparationPrefix.length))[1]===projectId &&
      JSON.parse(sessionStorage.getItem(key) ?? 'null')?.pending)
  } catch { return true }
}

async function readDoc(id: string, init: RequestInit) {
  const query = !init.method && recovering(id) ? '?recovery=1' : ''
  const doc = await request<DeskDoc>(`/api/projects/${encodeURIComponent(id)}/studio/desk${query}`, init)
  if (doc.projectId !== id || doc.project.projectId !== id) throw Error('项目资料不一致')
  return doc
}

// preferred 只是本标签页上次停留的项目，已移除时照常打开当前项目。
export async function loadDesk(target?: string, signal?: AbortSignal, preferred?: string) {
  const { projects } = await request<{ projects: DeskChoice[] }>('/api/studio/desk/projects', read(signal))
  if (target !== undefined && !projects.some(p => p.projectId === target)) throw new ApiError(404, 'project_not_found', '项目已移除或无权访问')
  if (!projects.length) return { projects, doc: null }
  const current = target ?? projects.find(p => p.projectId === preferred)?.projectId ?? (await request<{ projectId: string | null }>('/api/workspace', read(signal))).projectId
  const id = projects.find(p => p.projectId === current)?.projectId ?? projects[0]!.projectId
  return { projects, doc: await readDoc(id, read(signal)) }
}

const post = (body: unknown, signal?: AbortSignal): RequestInit => ({
  ...read(signal), method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body),
})

// 另一个标签页同时切换项目时，本次登记会被取代。重报一次，仍被取代也不影响在设计台继续编辑。
export async function focusDesk(projectId: string, signal?: AbortSignal) {
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      await request<{ ok: boolean }>('/api/workspace-focus', post({ projectId }, signal))
      return
    } catch (err) {
      if (!(err instanceof ApiError && err.code === 'focus_superseded')) throw err
    }
  }
}
export function saveDesk(id: string, revision: number, command: string, payload: Record<string, unknown>, signal?: AbortSignal) {
  return readDoc(id, post({ revision, command, payload }, signal))
}
