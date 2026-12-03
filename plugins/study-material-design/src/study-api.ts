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
  tenantToken?: string
}

export interface MaterialInfo {
  id: string
  name: string
  aspectLabel?: string
  physicalMm?: { width: number; height: number }
  safeZone?: { x: number; y: number; width: number; height: number }
  negativeSpaceHint?: string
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
    if (this.config.tenantToken) headers.authorization = `Bearer ${this.config.tenantToken}`
    return headers
  }

  private async call<T>(method: string, path: string, body?: unknown, signal?: AbortSignal): Promise<T> {
    const response = await fetch(new URL(path, this.config.baseUrl), {
      method,
      headers: this.headers(body !== undefined),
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

  async project(projectId: string, signal?: AbortSignal): Promise<ProjectDetail> {
    return await this.call('GET', `/api/projects/${encodeURIComponent(projectId)}`, undefined, signal)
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

  async listAssets(limit = 30, signal?: AbortSignal): Promise<unknown> {
    return await this.call('GET', `/api/assets?limit=${limit}`, undefined, signal)
  }

  /** Stream a backend file (`/api/files/...`) so the browser never talks to the backend directly. */
  async file(path: string, signal?: AbortSignal, headers?: Record<string, string>): Promise<Response> {
    if (!path.startsWith('/api/files/')) throw new StudyApiError(400, 'bad_file_path', 'only /api/files/ is proxied')
    // 租户凭据优先；legacy 模式沿用调用方带来的 cookie/authorization。
    const merged = { ...(headers ?? {}), ...(this.config.tenantToken ? { authorization: `Bearer ${this.config.tenantToken}` } : {}) }
    return await fetch(new URL(path, this.config.baseUrl), { signal, headers: merged })
  }
}
