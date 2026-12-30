/**
 * 策划工作台数据层。全部走 dsh-study-material-design 已有的同源代理
 * `/study/api/projects/:id/planning/*`（实例里由它带上租户凭据转给研学数据后端），
 * 账号身份由服务端确认，前端只在分享时选择接收成员。契约与 backend/study/src/planning 对齐。
 */

export type StageKey = 'requirements' | 'curriculum' | 'resources' | 'proposal' | 'handbook' | 'delivery'
export type StageStatus = 'not_started' | 'in_progress' | 'awaiting_confirm' | 'done' | 'stale'
export type Actor = 'user' | 'agent'

export interface FieldSpec {
  label: string
  type: 'text' | 'int' | 'date' | 'money' | 'enum'
  core?: boolean
  max?: number
  options?: { value: string; label: string }[]
  hint?: string
}

export interface RequirementField {
  value: string | number | null
  source: 'project' | 'user' | 'agent' | 'document'
  sourceRef: string | null
  status: 'confirmed' | 'pending'
  updatedAt: number
}

export interface TransferView {
  byVehicle?: boolean
  mode?: 'walk' | 'vehicle'
  localBuffered?: boolean
  fromId: string
  toId: string
  origin: string
  destination: string
  available: number
  reason: string | null
  evidence?: { minutes: number; basis: string; validUntil: string }
}

export interface ItineraryItem {
  prerequisite?: { courseId: string | null; status: 'verified' | 'pending'; basis: string }
  groupId?: string
  groupSize?: number
  groupEvidence?: string
  itemId: string
  day: number
  startAt: string
  endAt: string
  kind: 'course' | 'transfer' | 'meal' | 'rest' | 'other'
  title: string
  location: string | null
  objective: string | null
  activity: string | null
  assessment: string | null
  resourceNeeds: string | null
  risk: string | null
  source: Actor
  fieldSources?: Partial<Record<string, Actor | 'empty'>>
}

/** M3 下一步行动中心：动作目标。 */
export interface NextActionTarget {
  stage: StageKey
  field?: string
  ref?: string
  artifactId?: string
  file?: string
}

export type NextActionSeverity = 'blocker' | 'warning' | 'info' | 'ready'
export type NextActionCategory = 'requirements' | 'costs' | 'resources' | 'blockers' | 'stale' | 'export'

export interface NextAction {
  id: string
  severity: NextActionSeverity
  category: NextActionCategory
  title: string
  detail: string
  target: NextActionTarget
  impacts?: string[]
  strong?: boolean
}

/** M3 分层必填完成度。 */
export interface LayerItemState {
  ref: string
  label: string
  status: 'done' | 'pending' | 'missing' | 'pending_confirmation'
  detail: string
}

export interface LayerReport {
  key: 'quote' | 'resource' | 'execution'
  label: string
  note: string
  items: LayerItemState[]
  done: number
  pending: number
  missing: number
  total: number
  complete: boolean
}

/** M3 字段版本 Diff：修改前值、修改后值、来源与时间。 */
export interface FieldDiff {
  key: string
  label: string
  dep: string
  before: string | number | null
  after: string | number | null
  source: 'project' | 'user' | 'agent' | 'document' | null
  sourceRef: string | null
  status: 'confirmed' | 'pending' | null
  updatedAt: number | null
}

export interface DiffView {
  baseRevision: number
  currentRevision: number
  fields: FieldDiff[]
  impacts: string[]
}

export type Category = 'base' | 'transport' | 'lodging' | 'catering' | 'mentor' | 'insurance' | 'materials' | 'other'
export type Availability = 'unknown' | 'pending' | 'confirmed' | 'unavailable'
export type PriceSource = 'reference' | 'estimate' | 'quote' | 'confirmed' | 'contract' | 'actual'

export interface ResourceSelection {
  resourceId: string
  category: Category
  name: string
  provider: string | null
  capacity: string | null
  venueDate?: string
  venueStart?: string
  venueEnd?: string
  venueValidUntil?: string
  availability: Availability
  contact: string | null
  evidenceRef: string | null
  note: string | null
  source: Actor
  /** 从企业供应商库加入时记下来源（docs/context-hub/CONTRACT.md §2.6）。 */
  hubRef?: { supplierId: string; serviceId: string }
}

/** 成本项加入时的企业库快照：之后企业库改价，这里不变，由 hub-status 比对、用户决定是否采用新报价。 */
export interface BudgetHubRef {
  supplierId: string
  serviceId: string
  quoteId: string | null
  quoteRevision: number | null
  snapshot: {
    supplierName: string
    serviceName: string
    billingUnit: string
    priceState: 'priced' | 'free' | 'zero_unverified' | 'pending_inquiry' | 'missing' | null
    amountMinor: number | null
    priceSource: string | null
    validUntil: string | null
    status: 'pending' | 'confirmed' | null
    takenAt: number
  }
}

export interface BudgetItem {
  itemId: string
  category: Category
  name: string
  resourceId: string | null
  quantityMilli: number
  unit: string
  unitPriceMinor: number | null
  priceSource: PriceSource
  validUntil: string | null
  note: string | null
  source: Actor
  hubRef?: BudgetHubRef
}

/** M1 交付文件包：模板视角与生成记录。 */
export type DeliveryRole = 'parent' | 'teacher' | 'school'
export interface DeliveryTemplateView {
  code: string
  name: string
  scenario: string
  version: number
  role: DeliveryRole
  kind: string
  renderer: string
  needsRoster: boolean
  requiredFields: string[]
  filledFields: string[]
  missingFields: string[]
}
export interface DeliveryFileRecord {
  id: string
  templateCode: string
  templateVersion: number | null
  dataRevision: number
  format: 'docx' | 'zip'
  actor: Actor
  fileRef: string
  digest: string | null
  placeholders: string[]
  checkStatus: 'valid' | 'placeholder'
  exported: boolean
  note: string | null
  at: number
}

export type ArtifactType = 'proposal' | 'student_handbook' | 'teacher_handbook' | 'budget_sheet' | 'other'
export interface Artifact {
  artifactId: string
  type: ArtifactType
  title: string
  url: string | null
  note: string | null
  version: number
  inputRevision: number
  stale: boolean
  staleReason: string | null
  reviewStatus: 'draft' | 'approved'
  createdAt: number
  createdBy: Actor
}

export interface BudgetSummary {
  costMinor: number
  unpricedCount: number
  complete: boolean
  chargedHeadcount: number | null
  budgetMinor: number | null
  remainingMinor: number | null
  costPerStudentMinor: number | null
  missing: string[]
  subtotals: Record<string, number | null>
  unconfirmedCount: number
}

export interface QualityIssue {
  id: string
  gate: 'G1' | 'G3'
  severity: 'blocker' | 'warning'
  stage: StageKey
  message: string
  ref: string | null
}

export interface ProposalSection { content: string; source: Actor; updatedAt: number; revision: number; stale: boolean; staleReason: string | null }
/** facts：程序从策划数据生成的事实块（Markdown）；这个模块没有、或正文是改造前写的（自带表格）时为 null。旧后端没有这个字段。 */
export interface ProposalModule { key: string; title: string; section: ProposalSection | null; facts?: string | null }
export interface ReviewIssue { dimension: string; level: 'error' | 'warning' | 'suggestion'; location: string | null; problem: string; fix: string | null }
export interface QualityReview { inputRevision: number; at: number; by: Actor; summary: string; issues: ReviewIssue[]; stale: boolean }

export interface GateResult { status: 'pass' | 'fail'; blockers: number; warnings: number }
export interface QualityReport {
  courseChecks?: { kind: 'pending' | 'block' | 'advice'; message: string }[]
  checkedRevision?: number
  issues: QualityIssue[]
  hardPass: boolean
  gates: { G1: GateResult; G2: { status: 'not_run' | 'reviewed' | 'stale'; note: string; errors: number; warnings: number; suggestions: number }; G3: GateResult }
}

export interface StageView { key: StageKey; label: string; status: StageStatus; draftOnly?: boolean; confirmedRevision: number | null; note: string | null }
export interface PlanningEvent { seq: number; revision: number; type: string; actor: Actor; at: number; summary: string }

export interface Impact {
  changed: { key: string; label: string }[]
  staleStages: { stage: StageKey; label: string }[]
  staleArtifacts: { artifactId: string; title: string }[]
  staleSections: { key: string; title: string }[]
  /** 数据改了、事实块已自动更新、叙述没提到改掉的内容所以没有过期的模块。 */
  refreshedSections?: { key: string; title: string }[]
  reviewStale: boolean
}

export interface TransportStop { input: string; name: string; address: string; location: string }
export interface TransportLeg { from: string; to: string; distanceMeters: number; durationSeconds: number; tollsYuan: number | null }
export interface TransportRoute {
  routeId: string
  label: string | null
  mode: 'driving' | 'walking'
  stops: TransportStop[]
  legs: TransportLeg[]
  totalDistanceMeters: number
  totalDurationSeconds: number
  /** 大巴估算分钟（小客车 ×1.2）；步行为 null。 */
  totalBusMinutes: number | null
  tollsYuan: number | null
  busTimeFactor: number
  queriedAt: number
  queriedBy: Actor
  note: string | null
  /** 查询之后「出发地与目的地」又改过：可能已不对应本次行程（提示，不作废）。 */
  unverified?: boolean
  outdated: boolean
}

export interface CourseLock {
  status: 'locked' | 'pending' | 'rejected' | 'unlocked'
  canLock?: boolean
  canUnlock?: boolean
  history?: { action: 'lock' | 'request' | 'reject' | 'unlock'; actor: Actor; by: string; at: number }[]
}

export interface Snapshot {
  courseLocks?: Record<string, CourseLock>
  projectId: string
  projectName: string
  suggestions?: import('./suggestions.ts').Suggestion[]
  persisted: boolean
  revision: number
  updatedAt: number
  updatedBy: Actor
  fields: Record<string, FieldSpec>
  requirements: Record<string, RequirementField>
  itinerary: ItineraryItem[]
  venues?: {
    startAt: string; endAt: string
    itemId: string; name: string; date: string | null; capacity: number | null; availability: Availability
    attending: number | null; incomplete: boolean; conflictingLimits?: boolean; reason: string | null; basis?: string | null
  }[]
  transfers?: TransferView[]
  resources: ResourceSelection[]
  budgetItems: BudgetItem[]
  /** 路线车程查询记录（真实地图查询结果）；旧后端没有这个字段。 */
  transport?: TransportRoute[]
  /** 后端是否已配置地图服务；false 时查询按钮要如实说不可用。 */
  mapConfigured?: boolean
  artifacts: Artifact[]
  proposal: ProposalModule[]
  review: QualityReview | null
  tripDays: number | null
  budget: BudgetSummary
  quality: QualityReport
  stages: StageView[]
  /** 用户允许助手不等逐步确认、连续做到的阶段；null = 没有允许（到下一次确认或重开阶段为止）。旧后端没有这个字段。 */
  ahead?: 'curriculum' | 'resources' | 'proposal' | 'handbook' | null
  events: PlanningEvent[]
  /** M3 下一步行动中心。 */
  nextActions?: NextAction[]
  /** M3 三层必填完成度。 */
  layers?: LayerReport[]
  changed?: boolean
  impact?: Impact
  /** 这次保存把哪些已确认的需求同步到了项目资料。 */
  projectSync?: { updated: string[]; failed: boolean }
  /** M1 交付文件包开关（后端按租户灰度；旧后端/关闭时缺省为 false，前端不出现入口）。 */
  deliveryPack?: boolean
}

export class PlanningApiError extends Error {
  readonly status: number
  readonly code: string
  constructor(status: number, code: string, message: string) {
    super(message)
    this.status = status
    this.code = code
  }
}

const BASE = '/study/api'

async function request<T>(method: string, path: string, body?: unknown): Promise<T> {
  let response: Response
  // 读请求 15 秒超时：被干扰的网络（TCP 握手能完成、数据不出）会让 fetch 永远悬挂——
  // 不算成功也不算失败，界面只剩骨架屏（2026-12-18 策划工作台白板事故的一环）。
  // 写请求不设：写的结果只能由服务端确认，超时重试反而可能重复提交。
  const controller = method === 'GET' ? new AbortController() : undefined
  const timer = controller ? setTimeout(() => controller.abort(), 15000) : undefined
  try {
    response = await fetch(`${BASE}/${path}`, {
      method,
      headers: body === undefined ? {} : { 'content-type': 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body),
      credentials: 'same-origin',
      signal: controller?.signal,
    })
  } catch {
    throw new PlanningApiError(0, 'network', '网络连接中断或超时')
  } finally {
    if (timer) clearTimeout(timer)
  }
  const json = await response.json().catch(() => null) as Record<string, unknown> | null
  if (!response.ok || json === null) {
    const fallback = response.status === 403 ? '没有权限操作这个项目' : response.status >= 500 || json === null ? '策划数据服务暂时不可用' : `请求失败（${response.status}）`
    throw new PlanningApiError(response.status, String(json?.error ?? 'error'), String(json?.message ?? fallback))
  }
  return json as T
}

export interface ProjectOption { projectId: string; name: string; status: string; extra?: Record<string, unknown> }

export type Audience = 'student' | 'teacher'
export interface Handbook {
  audience: Audience
  revision: number
  version: number
  ready: boolean
  keys: string[]
  chapters: Record<string, { content: string; source: Actor; stale: boolean; staleReason: string | null }>
  /** 各章由程序从策划数据生成的事实（一行一条）；出文件时排在正文前面。旧后端没有这个字段。 */
  chapterFacts?: Record<string, string>
}
export type Version = Pick<Snapshot, 'revision' | 'updatedAt' | 'updatedBy'>
export interface DraftMember { userId: string; name: string; shared: boolean }
export type SharedSummary = Pick<CourseDraft, 'taskId' | 'expiresAt'> & ({ day: number } | { kind: 'suggestion' })
export type SharedSuggestion = Pick<CourseSuggestion, 'taskId' | 'expiresAt' | 'reason'> & {
  changes: Pick<CourseSuggestion['changes'][number], 'title' | 'label' | 'original' | 'proposed'>[]
}
export type SharedCourse = Omit<CourseDraft, 'shares' | 'version'>
export interface CourseDraft {
  shares?: { userId: string }[]
  taskId: string
  version: string
  baseRevision: number
  day: number
  itemId: string | null
  original: Record<string, string>
  values: Record<string, string>
  editedAt: number
  expiresAt: number
}
type CourseValue = string | number | null
export interface CourseSuggestion {
  requiresSelection?: boolean
  shares?: { userId: string }[]
  reviewRevision: number
  taskId: string
  version: string
  baseRevision: number
  expiresAt: number
  reason: string
  changes: {
    id: string
    title: string
    label: string
    itemId?: string
    field?: string
    section?: string
    restriction?: 'locked' | 'manual' | 'unknown' | 'schedule' | 'confirm'
    current?: CourseValue
    unavailable?: boolean
    conflict?: boolean
    original: CourseValue
    proposed: CourseValue | Record<string, CourseValue>
  }[]
}
const draftPath = (id: string) => `projects/${encodeURIComponent(id)}/planning/course-drafts`
export interface CourseCheck {
  projectId: string
  revision: number
  savedRevision?: number
  replayed?: boolean
  expiresAt?: number
  changes?: { label: string; proposed: string | number | null; current?: string | number | null }[]
  latest?: Pick<ItineraryItem, 'day' | 'startAt' | 'endAt' | 'title'>[]
}
export const planningApi = {
  courseCheck: (id: string, batch: string) => request<CourseCheck>('GET',
    `projects/${encodeURIComponent(id)}/planning/course-check/${encodeURIComponent(batch)}`),
  previewCourses: (id: string, { taskId, version, reviewRevision }: CourseSuggestion, selected: string[]) =>
    request<{ pending: string[] }>('POST', draftPath(id) + '/suggestions',
      { taskId, version, expectedRevision: reviewRevision, selected, action: 'accept', dryRun: true }),
  courseSuggestions: (id: string) => request<{ suggestions: CourseSuggestion[] }>('GET', draftPath(id) + '/suggestions'),
  drafts: (id: string) => request<{ drafts: CourseDraft[]; shared: SharedSummary[]; canShare: boolean }>('GET', draftPath(id)),
  members: (id: string, taskId: string) => request<{ members: DraftMember[] }>('GET', draftPath(id) + '/share?taskId=' + encodeURIComponent(taskId)),
  share: <T extends CourseDraft | CourseSuggestion>(id: string, { taskId, version }: T, userId: string, grant: boolean) =>
    request<{ draft: T }>('POST', draftPath(id) + '/share', { taskId, version, userId, grant }),
  shared: (id: string, taskId: string) => request<{ draft: SharedCourse | SharedSuggestion }>('GET', draftPath(id) + '/shared/' + encodeURIComponent(taskId)),
  keepDraft: (id: string, body: Record<string, unknown>) => request<{ draft: CourseDraft }>('POST', draftPath(id), body),
  rebaseDraft: (id: string, { taskId, version }: CourseDraft, expectedRevision: number) =>
    request<{ draft: CourseDraft }>('POST', draftPath(id) + '/rebase', { taskId, version, expectedRevision }),
  discardDraft: (id: string, { taskId, version }: CourseDraft) => request('POST', draftPath(id) + '/discard', { taskId, version }),
  history: (id: string) => request<{ versions: Version[] }>('GET', `projects/${encodeURIComponent(id)}/planning/history`),
  /** M3 对比某个历史版本与当前版本的需求字段。 */
  diff: (id: string, revision: number) => request<DiffView>('GET', `projects/${encodeURIComponent(id)}/planning/diff?revision=${revision}`),
  handbook: (id: string, audience: Audience) => request<Handbook>('GET', `projects/${encodeURIComponent(id)}/planning/handbooks/${audience}`),
  saveHandbook: (id: string, audience: Audience, body: { expectedRevision: number; chapters: Record<string, string>; keep?: string[] }) =>
    request<Handbook>('PATCH', `projects/${encodeURIComponent(id)}/planning/handbooks/${audience}`, body),
  /** 研学外壳当前选中的项目（和「项目数据」标签页同一个）。 */
  currentProject: () => request<{ projectId: string | null }>('GET', 'workspace'),
  projects: () => request<{ projects: ProjectOption[] }>('GET', 'projects?limit=50&status=active'),
  focusProject: (projectId: string, sessionId?: string) => request<{ ok: boolean }>('POST', 'workspace-focus', sessionId ? { projectId, sessionId } : { projectId }),
  snapshot: (projectId: string) => request<Snapshot>('GET', `projects/${encodeURIComponent(projectId)}/planning`),
  revision: (projectId: string) => request<{ revision: number; updatedAt: number; updatedBy: Actor }>('GET', `projects/${encodeURIComponent(projectId)}/planning/revision`),
  patch: (projectId: string, body: Record<string, unknown>) => request<Snapshot>('PATCH', `projects/${encodeURIComponent(projectId)}/planning`, body),
  post: (projectId: string, path: string, body: Record<string, unknown>) => request<Snapshot>('POST', `projects/${encodeURIComponent(projectId)}/planning/${path}`, body),
  patchArtifact: (projectId: string, artifactId: string, body: Record<string, unknown>) => request<Snapshot>('PATCH', `projects/${encodeURIComponent(projectId)}/planning/artifacts/${encodeURIComponent(artifactId)}`, body),
  budgetCsvUrl: (projectId: string) => `${BASE}/projects/${encodeURIComponent(projectId)}/planning/budget.csv`,
  /** 导出文件：proposal.docx / proposal.md / budget.xlsx / all.zip，由后端按当前数据生成。 */
  exportUrl: (projectId: string, file: 'proposal.docx' | 'proposal.md' | 'budget.xlsx' | 'all.zip') => `${BASE}/projects/${encodeURIComponent(projectId)}/planning/export/${file}`,
  /** M1 交付文件包：模板清单、生成记录、单份模板与整包 ZIP 地址。 */
  deliveryTemplates: (projectId: string) => request<{ templates: DeliveryTemplateView[] }>('GET',
    `projects/${encodeURIComponent(projectId)}/planning/delivery/templates`),
  deliveryFiles: (projectId: string) => request<{ records: DeliveryFileRecord[] }>('GET',
    `projects/${encodeURIComponent(projectId)}/planning/delivery/files`),
  deliveryTemplateUrl: (projectId: string, code: string) => `${BASE}/projects/${encodeURIComponent(projectId)}/planning/delivery/${encodeURIComponent(code)}`,
  deliveryPackUrl: (projectId: string) => `${BASE}/projects/${encodeURIComponent(projectId)}/planning/delivery/pack.zip`,
}

export const errText = (error: unknown) => (error instanceof Error ? error.message : '未知错误')
