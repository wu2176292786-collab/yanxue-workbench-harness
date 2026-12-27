/**
 * Thin client of the 研学 data backend. Page routes and Agent tools share this
 * one service. Image generation is NOT here — it belongs to dsh-image-gen.
 */

export interface StudyApiConfig {
  /** Base URL of the 研学 backend, e.g. http://127.0.0.1:8896 */
  baseUrl: string
  /**
   * Spawner 签发的租户 JWT（契约 3 §3）。存在时每个请求都带
   * `Authorization: Bearer <token>`；不得写日志、不得转给模型/生图网关。
   */
  tenantToken?: string | (() => string | null)
}

/** 图像工作台物料目录里的一种物料（后端 GET /api/studio/materials）。 */
export interface StudioMaterial {
  id: string
  name: string
  projectMaterialId: string | null
  group: string
  groupLabel: string
  sizes: { index: number; w: number; h: number; unit: 'cm' | 'mm' | 'px'; label?: string; text: string; ratio: string }[]
  defaultSizeIndex: number
  ppi: string | null
  delivery: string
  needsStructure: boolean
  digitalOnly: boolean
  mode: string
  modeLabel: string
  modeNote: string
  fields: { key: string; label: string; required: boolean; role: 'drawn' | 'design' | 'context'; max: number | null; options: string[] | null; multiline: boolean; placeholder: string | null; fromProject: string | null }[]
  reserved: string[]
}
export interface StudioCatalog { materials: StudioMaterial[]; styles: string[] }
export interface StudioPromptRequest {
  materialId: string
  values?: Record<string, string>
  sizeIndex?: number
  customSize?: { w: number; h: number; unit: 'cm' | 'mm' | 'px' }
  style?: string
  extra?: string
  projectId?: string
  model?: string
}
export interface StudioPromptResult {
  material: { id: string; name: string; projectMaterialId: string | null; mode: string; modeLabel: string }
  size: { w: number; h: number; unit: string; text: string; ratio: string }
  values: Record<string, string>
  filledFromProject: { key: string; label: string; value: string }[]
  aspectRatio: string
  exactRatio: boolean
  drawn: { key: string; label: string; value: string }[]
  reserved: string[]
  visualSpecRevision: number | null
  notes: string[]
  prompt: string
  imageGenArgs: { prompt: string; aspect_ratio: string }
}

export const backgroundStates = ['queued', 'running', 'candidate', 'failed', 'unknown', 'stopped'] as const
export type StudioSheetState = 'unconfirmed' | 'incomplete' | 'ready' | 'requested' | 'changed' | 'done'
/** 物料任务单里的一行（后端 GET /api/projects/:id/studio/sheet）。supported=false 是工作台没有规格的旧物料。 */
export interface StudioSheetItem {
  rowId: string
  supported: boolean
  materialId?: string
  projectMaterialId: string
  name: string
  quantity: number
  size?: { w: number; h: number; unit: string; text: string; ratio: string; index?: number; custom?: boolean }
  values?: Record<string, string>
  sources?: Record<string, 'project' | 'user' | 'agent'>
  style?: string
  extra?: string
  missing?: { key: string; label: string }[]
  addedBy?: 'user' | 'agent'
  confirmed?: boolean
  state?: StudioSheetState
  stateLabel?: string
  next?: string | null
  changedAfterArchive?: boolean
  request?: { at: number; by: 'user' | 'agent'; aspectRatio: string; exactRatio: boolean; model: string | null; visualSpecRevision: number | null } | null
  assetId: string | null
  revision?: number
  note?: string
  requestedAs?: string | null
  /** 在不在用户批准的生成批次里；claimed = 已经按这份批准发起过；valid = 批准后内容没改过。 */
  run?: { id: string; claimed: boolean; valid: boolean; background?: {state:typeof backgroundStates[number]; count?:number; price:number; reason?:string}; inputs?: { model: string; useHero: boolean; heroAssetId: string | null } } | null
  acceptance?: { by: 'user'; at: number; acceptedWarnings: boolean } | null
  /** 归档的那张图的自检结果。 */
  check?: { level: 'ok' | 'warn' | 'unknown'; pixels: { width: number; height: number } | null; items: { key: string; level: 'ok' | 'warn' | 'unknown'; text: string }[] } | null
}
export interface StudioSheet {
  projectId: string
  items: StudioSheetItem[]
  counts: Record<'total' | StudioSheetState | 'unsupported', number>
  visual: { specRevision: number | null; hasHero: boolean }
  /** 用户批准的生成批次的进度；没有批次时为 null。 */
  run?: { id: string; total: number; claimed: number; archived: number; remaining: number; outdated: number } | null
}
export interface StudioSheetAddItem {
  materialId: string
  /** 用户原话里对这种物料的叫法；助手自己提议的不填。 */
  requestedAs?: string
  /** 字段 key → 用户原话：助手填的文字要逐字出现在原话里（项目资料里有的不用给）。 */
  evidence?: Record<string, string>
  quantity?: number
  sizeIndex?: number
  customSize?: { w: number; h: number; unit: 'cm' | 'mm' | 'px' }
  values?: Record<string, string>
  style?: string
  extra?: string
}
export interface StudioSheetUpdate extends Omit<StudioSheetAddItem, 'materialId'> { expectedRevision: number }

/** 一次性派单返回：服务端已经消费这一行的批准，结果里的参数必须原样执行一次，不能改、不能重试。 */
export interface BackgroundJob {
  projectId: string
  rowId: string
  runId: string
  approvedAt: number
  price: number
  model: string
}
export interface StudioDispatchResult extends StudioPromptResult {
  rowId: string
  runId: string
  generationKey: string
  model: string
  hero: { assetId: string; url: string } | null
  item: StudioSheetItem
}

const AGENT_ACTOR = { 'x-yx-actor': 'agent' } as const

export interface MaterialInfo {
  id: string
  name: string
  aspectLabel?: string
  physicalMm?: { width: number; height: number }
  safeZone?: { x: number; y: number; width: number; height: number }
  generationAdvice?: string
  negativeSpaceHint?: string
  /** 图像工作台有没有这种物料的规格；没有的不能加进物料清单生成。 */
  workbench?: boolean
}

export function generationAdvice(size?: MaterialInfo['physicalMm']): string | undefined {
  if (size && size.width > 0 && size.height > 0 && Math.max(size.width, size.height) > 3 * Math.min(size.width, size.height)) {
    return '位图生图将补边，建议直接按实物尺寸排版或生成 SVG。'
  }
}

export interface PlanFacts {
  name: string
  school?: string
  theme?: string
  activityDate?: string
  location?: string
  audience?: string
  headcount?: number
}

export interface MaterialRowInput {
  materialId: string
  quantity: number
  note?: string
}

export interface TemplateTextSlot {
  key: string
  label: string
  defaultText: string
  maxChars: number
}

export interface TemplateRecord {
  id: string
  title: string
  materialId: string
  theme: string
  style: string
  compositionNotes: string
  textSlots: TemplateTextSlot[]
  origin: 'seed' | 'user'
}

export interface TemplatePromptPackage {
  templateId: string
  title: string
  materialId: string
  material: {
    id: string
    name: string
    aspectLabel: string
    physicalMm: { width: number; height: number }
    bleedMm: number
    safeZone: { x: number; y: number; width: number; height: number }
    negativeSpaceHint: string
  }
  prompt: string
  negativePrompt: string
  aspectRatio: string
  printSizeMm: { width: number; height: number }
  copy: { key: string; label: string; value: string }[]
  notes: string[]
  imageGenArgs: { prompt: string; aspect_ratio: string }
}

export interface ProjectMaterial {
  id: string
  materialId: string
  quantity: number
  specs: Record<string, unknown>
  status: string
  /** 素材中心登记后的 asset id；null = 尚未归档。 */
  assetId?: string | null
}

/** One asset-center row returned by the backend. */
export interface AssetRecord {
  id: string
  filename: string
  contentType: string
  mediaKind?: 'image' | 'document'
  size: number
  width: number
  height: number
  tags: string[]
  projectId?: string | null
  materialId?: string | null
  materialRowId?: string | null
  attachmentId?: string | null
  source?: string | null
  url: string
  createdAt: string
}

export interface AssetUploadInput {
  filename: string
  contentType: string
  data: Uint8Array
  tags?: string[]
  projectId?: string
  materialId?: string
  materialRowId?: string
  attachmentId?: string
  source?: string
}

export interface ProjectDetail {
  project: {
    projectId: string
    name: string
    school?: string | null
    theme?: string | null
    activityDate?: string | null
    location?: string | null
    audience?: string | null
    headcount?: number | null
    status: string
  }
  materials: ProjectMaterial[]
}

export class StudyApiError extends Error {
  readonly status: number
  readonly code: string

  constructor(status: number, code: string, message: string) {
    super(message)
    this.name = 'StudyApiError'
    this.status = status
    this.code = code
  }
}

export class StudyApi {
  private materialCache: MaterialInfo[] | undefined
  private readonly config: StudyApiConfig

  constructor(config: StudyApiConfig) {
    this.config = config
  }

  private headers(json: boolean): Record<string, string> {
    const headers: Record<string, string> = {}
    if (json) headers['content-type'] = 'application/json'
    const source = this.config.tenantToken
    const token = typeof source === 'function' ? source() : source
    if (token) headers.authorization = `Bearer ${token}`
    return headers
  }

  private async call<T>(method: string, path: string, body?: unknown, signal?: AbortSignal, extraHeaders?: Record<string, string>): Promise<T> {
    const response = await fetch(new URL(path, this.config.baseUrl), {
      method,
      headers: { ...this.headers(body !== undefined), ...extraHeaders },
      body: body === undefined ? undefined : JSON.stringify(body),
      signal,
    })
    const text = await response.text()
    const json = text ? JSON.parse(text) as Record<string, unknown> : {}
    if (!response.ok) {
      throw new StudyApiError(response.status, String(json.error ?? 'study_backend_error'), String(json.message ?? `研学后端返回 ${response.status}`))
    }
    return json as T
  }

  async materials(signal?: AbortSignal): Promise<MaterialInfo[]> {
    if (!this.materialCache) {
      const { materials } = await this.call<{ materials: MaterialInfo[] }>('GET', '/api/materials', undefined, signal)
      this.materialCache = materials.map(m => ({
        id: m.id,
        name: m.name,
        aspectLabel: m.aspectLabel,
        physicalMm: m.physicalMm,
        safeZone: m.safeZone,
        negativeSpaceHint: m.negativeSpaceHint,
        workbench: m.workbench === true,
        // dsh-tools 的快照校验把 undefined 属性值视为非 JSON，整个输出作废；
        // 只有确有提示时才写这个键。
        ...(generationAdvice(m.physicalMm) ? { generationAdvice: generationAdvice(m.physicalMm) } : {}),
      }))
    }
    return this.materialCache
  }

  async createProject(facts: PlanFacts, signal?: AbortSignal): Promise<{ projectId: string }> {
    const { project } = await this.call<{ project: { projectId: string } }>('POST', '/api/projects', facts, signal)
    return { projectId: project.projectId }
  }

  async addMaterials(projectId: string, rows: MaterialRowInput[], signal?: AbortSignal): Promise<void> {
    await this.call('POST', `/api/projects/${encodeURIComponent(projectId)}/materials`, {
      materials: rows.map(row => ({ materialId: row.materialId, quantity: row.quantity, ...(row.note ? { specs: { note: row.note } } : {}) })),
    }, signal)
  }

  async listProjects(limit = 20, signal?: AbortSignal): Promise<{ projects: unknown[]; total: number }> {
    return await this.call('GET', `/api/projects?limit=${limit}`, undefined, signal)
  }

  async confirmedCounts(projectId: string, signal?: AbortSignal) {
    const data = await this.call<{projectId: string; requirements?: Record<string, {value:unknown;status:string;source:string}>}>(
      'GET', `/api/projects/${encodeURIComponent(projectId)}/planning`, undefined, signal)
    if (data.projectId !== projectId) return {}
    const facts: Record<string, unknown> = {}
    for (const key of ['students', 'teachers', 'budgetBasis']) {
      const f = data.requirements?.[key]
      if (!f || f.status !== 'confirmed' || !['user','agent','project','document','manual'].includes(f.source)) continue
      if (key === 'budgetBasis' ? f.value !== 'students' && f.value !== 'all'
        : typeof f.value !== 'number' || !Number.isSafeInteger(f.value) || f.value < 0) continue
      facts[key] = { value:f.value, status:f.status, source:f.source }
    }
    return facts
  }

  async teamPlan(projectId:string):Promise<any>{
    return this.call('GET','/api/projects/'+encodeURIComponent(projectId)+'/planning',undefined,AbortSignal.timeout(10000))
  }

  async project(projectId: string, signal?: AbortSignal): Promise<ProjectDetail> {
    return await this.call('GET', `/api/projects/${encodeURIComponent(projectId)}`, undefined, signal)
  }

  /** 图像工作台的物料目录：和界面左侧物料库是同一份。 */
  async studioMaterials(signal?: AbortSignal): Promise<StudioCatalog> {
    return await this.call('GET', '/api/studio/materials', undefined, signal)
  }

  /** 按图像工作台的规则拼生图提示词；不生图。 */
  async studioPrompt(body: StudioPromptRequest, signal?: AbortSignal): Promise<StudioPromptResult> {
    return await this.call('POST', '/api/studio/prompt', body, signal)
  }

  // ---- 物料任务单（Agent 入口）----
  // x-yx-actor: agent 让后端收紧权限（加的行待确认、不能改用户亲手填的内容）；它不是凭据。

  private sheetPath(projectId: string, rest = ''): string {
    return `/api/projects/${encodeURIComponent(projectId)}/studio/sheet${rest}`
  }

  async sheet(projectId: string, signal?: AbortSignal): Promise<StudioSheet> {
    return await this.call('GET', this.sheetPath(projectId), undefined, signal, AGENT_ACTOR)
  }

  async sheetAdd(projectId: string, items: StudioSheetAddItem[], signal?: AbortSignal): Promise<{ added: StudioSheetItem[]; sheet: StudioSheet }> {
    return await this.call('POST', this.sheetPath(projectId, '/items'), { items }, signal, AGENT_ACTOR)
  }

  async sheetUpdate(projectId: string, rowId: string, body: StudioSheetUpdate, signal?: AbortSignal): Promise<{ changed: boolean; item: StudioSheetItem }> {
    return await this.call('PATCH', this.sheetPath(projectId, `/items/${encodeURIComponent(rowId)}`), body, signal, AGENT_ACTOR)
  }

  async sheetPrompt(projectId: string, rowId: string, body: { model?: string }, signal?: AbortSignal): Promise<StudioPromptResult & { rowId: string; hasHero: boolean; item: StudioSheetItem }> {
    return await this.call('POST', this.sheetPath(projectId, `/items/${encodeURIComponent(rowId)}/prompt`), body, signal, AGENT_ACTOR)
  }

  async pendingBackground(signal:AbortSignal): Promise<{jobs: BackgroundJob[]}> {
    return this.call('GET','/api/studio/background/pending',undefined,signal,AGENT_ACTOR)
  }

  async reportBackground(job:BackgroundJob,result:Record<string,unknown>,signal:AbortSignal) {
    return this.call('POST',this.sheetPath(job.projectId,`/items/${encodeURIComponent(job.rowId)}/background`),
      {...result,runId:job.runId},signal,AGENT_ACTOR)
  }

  async composeCandidate(job:BackgroundJob,revision:number,file:AssetUploadInput,signal:AbortSignal) {
    const form=new FormData()
    form.set('materialRowId',job.rowId)
    form.set('expectedRevision',String(revision))
    form.set('file',new Blob([Uint8Array.from(file.data)],{type:file.contentType}),file.filename)
    const url=new URL(`/api/projects/${encodeURIComponent(job.projectId)}/studio/compose`,this.config.baseUrl)
    const response=await fetch(url,{method:'POST',headers:{...this.headers(false),...AGENT_ACTOR},body:form,signal})
    if(response.status===204)return file
    if(!response.ok || !response.headers.get('content-type')?.startsWith('image/png')) throw new Error('候选合成未成功')
    return {data:Buffer.from(await response.arrayBuffer()),filename:'candidate.png',contentType:'image/png'}
  }

  /** preview 只读，通过预检后才消费一次性批准。 */
  async sheetDispatch(projectId: string, rowId: string, signal?: AbortSignal, body: Record<string,unknown> = {}): Promise<StudioDispatchResult> {
    return await this.call('POST', this.sheetPath(projectId, `/items/${encodeURIComponent(rowId)}/dispatch`), body, signal, AGENT_ACTOR)
  }

  async templates(params: { material?: string; theme?: string; limit?: number } = {}, signal?: AbortSignal): Promise<{ templates: TemplateRecord[]; total: number }> {
    const q = new URLSearchParams()
    if (params.material) q.set('material', params.material)
    if (params.theme) q.set('theme', params.theme)
    q.set('limit', String(params.limit ?? 50))
    return await this.call('GET', `/api/templates?${q.toString()}`, undefined, signal)
  }

  async fillTemplate(id: string, body: { textSlots?: Record<string, string>; prompt?: string }, signal?: AbortSignal): Promise<{ promptPackage: TemplatePromptPackage; guidance: string }> {
    return await this.call('POST', `/api/templates/${encodeURIComponent(id)}/fill`, body, signal)
  }

  /** One template with its slot list — used to reject invented slot keys before fill. */
  async template(id: string, signal?: AbortSignal): Promise<{ template: TemplateRecord }> {
    return await this.call('GET', `/api/templates/${encodeURIComponent(id)}`, undefined, signal)
  }

  async listAssets(limit = 30, signal?: AbortSignal): Promise<{ assets: AssetRecord[]; total: number }> {
    return await this.call('GET', `/api/assets?limit=${limit}`, undefined, signal)
  }

  /**
   * 把生成物（图片 / PDF / DOCX）登记进素材中心。后端按字节校验类型，
   * 返回的 asset.id 只表示入库，不表示用户已验收。
   */
  async uploadAsset(input: AssetUploadInput, signal?: AbortSignal): Promise<{ asset: AssetRecord }> {
    const form = new FormData()
    const bytes = Uint8Array.from(input.data)
    form.set('file', new Blob([bytes], { type: input.contentType }), input.filename)
    form.set('filename', input.filename)
    if (input.tags?.length) form.set('tags', JSON.stringify(input.tags))
    const fields: [string, string | undefined][] = [
      ['projectId', input.projectId],
      ['materialId', input.materialId],
      ['materialRowId', input.materialRowId],
      ['attachmentId', input.attachmentId],
      ['source', input.source],
    ]
    for (const [name, value] of fields) if (value) form.set(name, value)
    const headers = this.headers(false)
    const response = await fetch(new URL('/api/assets/upload', this.config.baseUrl), {
      method: 'POST',
      headers,
      body: form,
      signal,
    })
    const text = await response.text()
    let json: Record<string, unknown> = {}
    try { json = text ? JSON.parse(text) as Record<string, unknown> : {} } catch { json = {} }
    if (!response.ok) {
      throw new StudyApiError(response.status, String(json.error ?? 'asset_upload_failed'), String(json.message ?? `素材登记失败（${response.status}）`))
    }
    return json as unknown as { asset: AssetRecord }
  }

  /** Stream a backend file (`/api/files/...`) so the browser never talks to the backend directly. */
  async file(path: string, signal?: AbortSignal, headers?: Record<string, string>): Promise<Response> {
    if (!path.startsWith('/api/files/')) throw new StudyApiError(400, 'bad_file_path', 'only /api/files/ is proxied')
    // 租户凭据优先；legacy 模式沿用调用方带来的 cookie/authorization。
    const merged = { ...headers, ...this.headers(false) }
    return await fetch(new URL(path, this.config.baseUrl), { signal, headers: merged })
  }
}
