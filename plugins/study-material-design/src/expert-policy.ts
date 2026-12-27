import { backgroundStates, type ProjectDetail, type StudioSheet } from './study-api.ts'
import type { SessionLinks } from './workspace-links.ts'

interface ToolRequest {
  sessionId: string
  name: string
  kind: 'read' | 'write' | 'generate'
  args: unknown
}

declare module '@deepseek-ai/cordis' {
  interface Events {
    'study-experts/validate'(request: {sessionId: string; rpcId: string}): true
    'study-experts/active-role'(request: { agent: object }): string | undefined
    'study-experts/authorize-tool'(request: ToolRequest): true | string
    'study-experts/attachment-access'(request: { sessionId: string; projectId: string; signal: AbortSignal }): Promise<boolean>
    'study-experts/bound-project'(request: { sessionId: string }): string | undefined
  }
}

// 后端项目还含账号、租户和自由填写的备注。结构化回执与模型正文来自同一份筛选结果。
export function materialProject(detail: ProjectDetail, sheet: StudioSheet) {
  if (!Array.isArray(sheet?.items)) throw new Error('缺少可核对的任务单。')
  return materialSummary(detail, sheet)
}

export function materialSummary({ project, materials }: ProjectDetail, sheet?: StudioSheet) {
  const items = new Map(sheet?.items.map(item => [item.rowId, item]))
  if (sheet && (sheet.projectId !== project.projectId || items.size !== materials.length || items.size !== sheet.items.length))
    throw new Error('项目与任务单不一致，请重新核对。')
  function pick<T extends object>(row: T, keys: (keyof T)[]) {
    return Object.fromEntries(keys.filter(key => ['string', 'number'].includes(typeof row[key])).map(key => [key, row[key]]))
  }
  const view = {
    project: pick(project, ['projectId', 'name', 'school', 'theme', 'activityDate', 'location', 'audience', 'headcount']),
    materials: materials.map(row => {
      const result: Record<string,unknown> = pick(row, ['id', 'materialId', 'quantity', 'status'])
      if (!sheet) return result
      const item = items.get(row.id)
      if (!item || item.projectMaterialId !== row.materialId || item.quantity !== row.quantity ||
          (item.assetId ?? null) !== (row.assetId ?? null)) throw new Error('物料与任务单不一致，请重新核对。')
      items.delete(row.id) // 每个任务单行只能与一条项目物料配对。
      if (item.run) {
        if (typeof item.run.claimed !== 'boolean' || typeof item.run.valid !== 'boolean')
          throw new Error('任务单缺少可核对的批准状态。')
        result.approval = {valid:item.run.valid, claimed:item.run.claimed}
      }
      const bg = item.run?.background
      if (!bg || !item.run) return result
      if (!backgroundStates.includes(bg.state) ||
          !Number.isSafeInteger(bg.count) || !bg.count || bg.count < 1 || typeof item.run.claimed !== 'boolean')
        throw new Error('任务单缺少可核对的进度。')
      return { ...result, progress: {
        batchSize: bg.count, claimed: item.run.claimed, state: bg.state, archived: row.status === 'done' && Boolean(item.assetId),
      } }
    }),
  }
  return { ...view, expertText: JSON.stringify(view) }
}

// 只信任工作台已记录的唯一关联。导航使用的历史回填和全局焦点不能授予项目权限。
export function boundProject(state: { links?: SessionLinks; deletedProjectIds?: string[] }, sessionId: string) {
  if (typeof sessionId !== 'string' || !sessionId.trim() || !state?.links) return
  const owners = Object.entries(state.links).filter(([, sessions]) => Array.isArray(sessions) && sessions.includes(sessionId))
    .map(([id]) => id)
  if (owners.length !== 1 || !/^p_[A-Za-z0-9]{1,40}$/.test(owners[0])) return
  const deleted = state.deletedProjectIds
  if (deleted !== undefined && (!Array.isArray(deleted) || deleted.includes(owners[0]))) return
  return owners[0]
}

// 包声明只表达依赖。此处按真实工具行为限制参数与目标，业务校验仍由原工具和后端执行。
interface Policy {
  kind: ToolRequest['kind']
  fields: string[]
  independent?: boolean
}

const versioned = ['projectId', 'expectedRevision']
const policies = new Map<string, Policy>([
  ['study_search_reference_plans', { kind: 'read', independent: true, fields: ['query', 'limit'] }],
  ['study_get_reference_plan', { kind: 'read', independent: true, fields: ['documentId', 'chunkIds'] }],
  ['study_list_suppliers', { kind: 'read', independent: true, fields: ['q', 'category', 'region', 'limit'] }],
  ['study_list_supplier_services', { kind: 'read', independent: true, fields: ['supplierId'] }],
  ['study_match_suppliers', { kind: 'read', independent: true, fields: ['category', 'region', 'headcount', 'ageGroup', 'limit'] }],
  ['study_get_supplier_quotes', { kind: 'read', independent: true, fields: ['supplierId', 'serviceId'] }],
  ['study_rag_query', { kind: 'read', independent: true, fields: ['query'] }],
  ['study_get_project', { kind: 'read', fields: ['projectId'] }],
  // 物料设计师核对印刷文案、尺寸和批准范围所需的只读视图。清单正文与预览提示词
  // 不授予写入清单、批准、派单、登记素材或直接生图的权限。
  ['study_sheet_get', { kind: 'read', fields: ['projectId'] }],
  ['study_list_materials', { kind: 'read', independent: true, fields: ['materialId'] }],
  ['study_sheet_prompt', { kind: 'read', fields: ['projectId', 'rowId', 'model'] }],
  ['study_planning_get', { kind: 'read', fields: ['projectId', 'includeProposal'] }],
  ['study_planning_get_handbook', { kind: 'read', fields: ['projectId', 'audience'] }],
  ['study_planning_update', { kind: 'write', fields: [...versioned, 'itinerary', 'proposalSections', 'requestUnlock', 'courseReason'] }],
  ['study_planning_suggest', { kind: 'write', fields: [...versioned, 'suggestions'] }],
  ['study_planning_query_route', { kind: 'write', fields: [...versioned, 'stops', 'label', 'mode', 'city', 'note'] }],
  ['study_planning_record_review', { kind: 'write', fields: [...versioned, 'inputRevision', 'summary', 'issues'] }],
  ['study_planning_write_handbook', { kind: 'write', fields: [...versioned, 'audience', 'chapter', 'content'] }],
  ['study_make_handbook_document', { kind: 'generate', fields: [...versioned, 'audience', 'handbookVersion', 'format'] }],
  ['study_planning_record_artifact', { kind: 'write', fields: [...versioned, 'type', 'title', 'url', 'handbookVersion', 'inputRevision', 'note'] }],
  ['study_generate_document', { kind: 'generate', fields: ['document', 'maxPages', 'filename'] }],
  ['study_generate_approved_image', { kind: 'generate', fields: ['projectId', 'rowId'] }],
])

export function authorizeTool({ name, kind, args }: ToolRequest, projectId: string | undefined): true | string {
  const policy = policies.get(name)
  if (!policy || policy.kind !== kind) return '专家没有执行这项操作的权限。'
  if (!record(args)) return '工具参数无效。'
  const extra = Object.keys(args).filter(key => !policy.fields.includes(key))
  if (extra.length) {
    const misplaced = extra.filter(k => lessonFields.includes(k))
    if (name === 'study_planning_update' && misplaced.length)
      return '参数无效，顶层多出 ' + misplaced.join('、') + '。请检查 itinerary.upsert 是否截断，分小批重新组织完整条目。'
    return '工具参数超出专家权限。'
  }
  if (name === 'study_list_materials' && args.materialId !== undefined &&
      (typeof args.materialId !== 'string' || !/^[a-z][a-z0-9-]{0,39}$/.test(args.materialId))) return '请使用物料目录中的物料编号。'
  if (name === 'study_get_reference_plan' && (!Array.isArray(args.chunkIds) || !args.chunkIds.length ||
      args.chunkIds.length > 12 || !args.chunkIds.every(id => typeof id === 'string' && id.trim())))
    return '请提供已检索到的参考方案段落编号，每次最多 12 段。'
  if (policy.independent) return true
  if (!projectId) return '请先在工作台将当前对话关联到一个项目，未关联时仍可咨询。'
  // 通用公文没有 projectId。只能在已关联会话排版内联正文，绝不能按 fromTrip 读取其他团单。
  if (name === 'study_generate_document') return args.document != null || '请提供要排版的公文正文。'
  if (args.projectId == null || args.projectId === '') return 'missing_required_argument: projectId。请在顶层填写当前项目编号。'
  if (args.projectId !== projectId) return '只能操作当前对话已关联的项目。'
  if (policy.fields.includes('expectedRevision') &&
      !validVersion(args.expectedRevision)) return '请先读取当前策划版本。顶层必须填写有效的 expectedRevision。'
  if (name === 'study_sheet_prompt' && (typeof args.rowId !== 'string' || !/^pm_[A-Za-z0-9]+$/.test(args.rowId) ||
      (args.model !== undefined && (typeof args.model !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9._:/-]{0,99}$/.test(args.model))))) {
    return '请使用物料清单中的行编号和有效的模型编号。'
  }
  // 这里只允许进入原派单流程，由 executeApproved 校验真实批准、行状态和执行工具。
  if (name === 'study_generate_approved_image' &&
      (typeof args.rowId !== 'string' || !/^pm_[A-Za-z0-9]+$/.test(args.rowId))) return '请使用物料清单中的行编号。'
  if (name === 'study_make_handbook_document' &&
      (!validVersion(args.handbookVersion, 1) || !validVersion(args.expectedRevision, 1))) {
    return '请先核对策划版本和手册版本。'
  }
  if (name === 'study_planning_record_artifact') {
    const audience = args.type === 'student_handbook' ? 'student' : args.type === 'teacher_handbook' ? 'teacher' : undefined
    if (!audience || !validVersion(args.handbookVersion, 1) || !validVersion(args.inputRevision, 1)) {
      return '只能登记带有策划版本和手册版本的学生或教师手册。'
    }
    // 后端还会检验完整文件名、实际文件和版本。禁止换成通用成果类型绕过手册校验。
    const prefix = `/study/api/projects/${projectId}/planning/handbooks/${audience}/files/v${args.handbookVersion}-r${args.inputRevision}-`
    if (typeof args.url !== 'string' || !args.url.startsWith(prefix)) return '请登记本项目对应版本和受众的手册文件。'
  }
  if (name === 'study_planning_update') return courseDraft(args)
  return true
}

function validVersion(value: unknown, min = 0) {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= min
}

function record(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value)
}

const lessonFields = ['itemId', 'day', 'startAt', 'endAt', 'kind', 'title', 'location', 'objective', 'activity', 'assessment', 'resourceNeeds', 'risk']
const teachingSections = new Set(['m05', 'm07', 'm08', 'm11', 'm12'])

function courseDraft({ itinerary, proposalSections, requestUnlock, courseReason }: Record<string, unknown>) {
  if (courseReason !== undefined && (typeof courseReason !== 'string' || courseReason.length > 500 || requestUnlock !== undefined))
    return 'courseReason 只接受 500 字以内的说明，不能与解锁请求一起提交。'
  if (requestUnlock !== undefined) return (typeof requestUnlock === 'string' && /^[A-Za-z0-9_-]{1,40}$/.test(requestUnlock) &&
    itinerary === undefined && proposalSections === undefined) || '解锁请求须单独提交有效编号，由用户确认。'
  if (itinerary === undefined && proposalSections === undefined) return '没有修改内容，请填写 itinerary.upsert 或已开放的 proposalSections。'
  if (itinerary !== undefined) {
    if (!record(itinerary)) return 'itinerary 必须是对象，例如 {"upsert":[{"kind":"course","day":1,"title":"观察"}]}。'
    if (Object.keys(itinerary).some(key => key !== 'upsert')) return '课程行程只允许 upsert，不能删除或修改其他字段。'
    if (!Array.isArray(itinerary.upsert) || !itinerary.upsert.length) return 'itinerary.upsert 必须是非空数组。'
    if (itinerary.upsert.length > 6)
      return '参数无效，每批最多处理 6 节课程。请分批提交并逐批核对最新版本。'
    for (const [index,item] of itinerary.upsert.entries()) {
      const path = 'itinerary.upsert[' + index + ']'
      if (!record(item) || !Object.keys(item).some(k=>k!=='itemId')) return path + ' 缺少课程字段。'
      if (typeof item.title === 'string' && /^(?:(?:大巴|乘车|校车)(?:前往|返|出发)|(?:午餐|用餐)休息|(?:学生|师生)交接|(?:前往|返程|返回|抵达|到达).{0,20}(?:乘车|车上|交接)|(?:午休|午餐|早餐|晚餐|用餐|返程|家长交接|集合上车)(?:$|[ ·、（(与及和]))/.test(item.title.trim()))
        return path + ' 参数无效，交通、用餐、休息与交接是非教学环节。请单列交给用户在行程表录入，勿作为课程提交。'
      if (item.kind !== undefined && item.kind !== 'course') return path + ' 只允许 course，不得混入交通或用餐。'
      for (const [key,value] of Object.entries(item)) {
        if (!lessonFields.includes(key)) return path + ' 包含无权修改的课程字段。'
        if (key === 'day') {
          if (!validVersion(value,1)) return path + '.day 必须为正整数。'
        } else if (typeof value !== 'string') return path + '.' + key + ' 必须为文本。'
      }
    }
  }
  if (proposalSections !== undefined && (!Array.isArray(proposalSections) || !proposalSections.length ||
      !proposalSections.every(section => record(section) && typeof section.key === 'string' && teachingSections.has(section.key) &&
        typeof section.content === 'string' && !!section.content.trim())))
    return '课程规划确认后仅允许 m05、m07、m08、m11、m12，各章节须含非空 content。'
  return true
}
