declare const __STUDY_DISPATCH_PROJECT__:string
function enableDispatch(project:string){
  return !__STUDY_DISPATCH_PROJECT__||teamHash(project)===__STUDY_DISPATCH_PROJECT__
}
declare const __TEAM_INK__:Record<string,string>
import {TeamStore} from './team-store.ts'
import {hash as teamHash,admit,access as teamAccess, stamp as teamStamp,task as teamTask,type Access} from './team-tools.ts'
import {deskImage,readArt} from './desk-image.ts'
import {DeskJournal,Guard,snapshot,type Snapshot} from './desk-journal.ts'
import {permissionPool} from './desk-consult.ts'
/**
 * 研学物料设计 Host 插件。
 *
 * P3 change (2026-12-02): the self-built generation pipeline is gone. This
 * plugin delegates all image generation to native, approved tool calls:
 * - Tools：物料目录、项目查询/记录、模板查询、模板 → 提示词包、素材查询。
 * - HTTP：/study/api/* 代理给研学数据后端（templates/assets/projects/plans）。
 * - System prompt context：明确所有生图必须走 dsh-image-gen 插件工具。
 *
 * The 模板 fill endpoint returns an expanded prompt package; it never creates a
 * backend task. The Agent passes that package to generate_image.
 */
import { Readable } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import { existsSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import type { IncomingMessage, ServerResponse } from 'node:http'
import { dirname, join, resolve, sep } from 'node:path'
import { executeApproved } from './approved-image.ts'
import { installBackground } from './background.ts'
import { createRequire } from 'node:module'
import { zstdDecompressSync } from 'node:zlib'
import { fileURLToPath } from 'node:url'
import type { Context } from '@deepseek-ai/cordis'
import { defineTool } from '@deepseek-ai/dsh-tools'
import { generationAdvice, StudyApi, StudyApiError, type MaterialRowInput, type PlanFacts } from './study-api.ts'
import { readGeneratedFile, resolveExistingFile, resolveManualFileUrl } from './asset-file.ts'
import { cropToRatio } from './crop-ratio.ts'
import { buildBackendHeaders, resolveTenantToken } from './tenant-headers.ts'
import { authorizeTool, boundProject, materialProject, materialSummary } from './expert-policy.ts'
import { linkExclusive } from './workspace-links.ts'
import { PASSTHROUGH_PREFIX } from './passthrough.ts'
import { studioTools } from './studio-tools.ts'
import { rewriteAssetUrls } from './passthrough-url.ts'

export const name = 'dsh-study-material-design'
export const inject = ['tools', 'webServer', 'skills', 'systemPrompt']

export interface Config {
  /** 研学数据后端地址 */
  studyApiBase: string
  /** 当前研学项目缓存文件（页面工作区用；Agent 工具也可写入） */
  stateFile?: string
}

interface WorkspaceState {
  projectId: string | null
  /** 项目 → 关联的对话 id（最近使用的在前）。由研学工具调用时记录。 */
  links?: Record<string, string[]>
  /** 已确认删除的项目可能仍出现在历史对话里。只排除关联，不修改对话。 */
  deletedProjectIds?: string[]
}

const PROJECT_ID = /p_[0-9a-f]{20}/g

const here = dirname(fileURLToPath(import.meta.url))

function json(res: ServerResponse, status: number, body: unknown): void {
  res.writeHead(status, { 'content-type': 'application/json; charset=utf-8' })
  res.end(JSON.stringify(body))
}

async function readJson(req: IncomingMessage): Promise<Record<string, any>> {
  const chunks: Buffer[] = []
  let size = 0
  for await (const chunk of req) {
    size += (chunk as Buffer).length
    if (size > 256 * 1024) throw new StudyApiError(413, 'body_too_large', '请求体过大')
    chunks.push(chunk as Buffer)
  }
  const text = Buffer.concat(chunks).toString('utf8')
  return text ? JSON.parse(text) as Record<string, any> : {}
}

/** Raw body reader for proxied uploads (assets accept multipart up to 32MB). */
async function readRaw(req: IncomingMessage, limit = 40 * 1024 * 1024): Promise<Buffer> {
  const chunks: Buffer[] = []
  let size = 0
  for await (const chunk of req) {
    size += (chunk as Buffer).length
    if (size > limit) throw new StudyApiError(413, 'body_too_large', '请求体过大')
    chunks.push(chunk as Buffer)
  }
  return Buffer.concat(chunks)
}

// PASSTHROUGH_PREFIX：透传给研学后端的数据域，定义见 passthrough.ts（无宿主依赖，便于单测）。

/**
 * 租户凭据读取与请求头构造在 tenant-headers.ts：
 * 该模块无 @deepseek-ai 依赖，端到端回归可以直接用真实 Node 载入。
 */
const authHeaders = (req: IncomingMessage, tenantToken: string | null): Record<string, string> =>
  buildBackendHeaders(req.headers, tenantToken)

const MATERIAL_ROW_SCHEMA = {
  type: 'array',
  description: '建议物料，materialId 必须来自 study_list_materials',
  items: {
    type: 'object',
    additionalProperties: false,
    properties: {
      materialId: { type: 'string', required: true },
      quantity: { type: 'integer', required: true, description: '印刷份数' },
      note: { type: 'string', description: '推荐理由或用途' },
    },
  },
} as const

const IMAGE_ROUTING_CONTEXT = [
  '【研学工作台 · 生图路由】',
  '项目物料的付费生图走用户批准的批次：用户在图像工作台勾选行并点「交给助手生成」后，须由用户针对每行单独发送「确认生成 项目编号 行编号」才可调用 study_generate_approved_image。和项目无关的创意生图（示意图、灵感图）可以直接调用 generate_image / edit_image；但项目物料不要直接调生图工具——直接生成拿不到服务端权威提示词、不关联清单行，事后无法验收归档，也无法防止重复扣费。',
  '后端生图接口 /api/generate、/api/upscale、/api/edits 以及旧工具 study_generate_designs / study_task_status / study_request_review 均已废弃，不要调用。',
  '物料只有一张表：study_list_materials 列出全部物料，并标明每种图像工作台做不做得了。做得了的，用 study_studio_prompt 拼提示词——它和用户在图像工作台里点生成是同一套规格，并会带上项目资料和项目视觉规范。做不了的，如实告诉用户现在做不了，不要拿别的物料顶替，也不要自己编提示词硬做。',
  '一个项目要做一批物料时，用物料清单：study_sheet_get 读清单，study_sheet_add 提议要做的物料（你加的是「待确认」，必须由用户在图像工作台的物料清单里确认，你不能替用户确认），study_sheet_update 补内容，study_sheet_prompt 只读预览提示词。批准后按用户本轮确认的单行调用 study_generate_approved_image，一行一次。清单和用户在图像工作台里看到的是同一份。用户亲手填的内容你改不了，要改先问用户。',
  '用户点名要用模板中心的某个模板，或要做上面没有的物料时，可以用模板中心展开提示词包供人工核对。模板展开的只是提示词草案：要生成项目物料时，先把物料放入清单并请用户批准批次，由 study_generate_approved_image 按服务端权威参数执行。',
  '项目事实用 study_list_projects / study_get_project 查询；确认方案后用 study_create_project 把事实和物料清单记入项目。',
  '中文校名、日期等硬信息由图像模型直接渲染时可能出错：生成后提醒用户逐字校对；印刷前按物料实际比例裁切，并保留出血。',
].join('\n')

/** 入库由工具完成，清单验收只能由用户在工作台完成。 */
const ARCHIVE_DISCIPLINE = [
  '【研学工作台 · 入库与验收】',
  '调用 study_register_asset 保存生成物。图片用 savedTo（filePath），手册用 study_generate_manual 返回的 PDF 或 DOCX 链接（fileUrl）。',
  '只有返回 assetId 后才可以说“已保存到素材中心”，并引用 assetId。失败时要告诉用户文件仍在会话工作区，尚未入库。',
  '项目成品要带 projectId 与准确的 materialRowId。入库后请用户到素材中心点「验收物料」，核对内容和自检提示。未收到清单验收记录前，不能说“已验收”或“物料已完成”。',
].join('\n')

/**
 * Slot list as the MODEL sees it. The render callback is the only tool content
 * the model reads, so keys must appear here — the JSON value alone is not
 * enough. `key` is what fill accepts; `label` is only the UI caption.
 */
function slotLines(template: any): string {
  const slots = Array.isArray(template?.textSlots) ? template.textSlots : []
  if (!slots.length) return '  槽位：无（只能用 prompt 补充画面要求，不要传 textSlots）'
  return `  槽位：${slots.map((slot: any) => {
    const fallback = slot.defaultText ? `默认「${slot.defaultText}」` : '可留空'
    return `${slot.key}「${slot.label}」${fallback}，≤${slot.maxChars} 字`
  }).join('；')}`
}

/** Self-healing message: name the real keys instead of only rejecting the wrong one. */
function unknownSlotError(template: any, unknown: string[]): Error {
  const slots = Array.isArray(template?.textSlots) ? template.textSlots : []
  const available = slots.length
    ? slots.map((slot: any) => `${slot.key}（${slot.label}）`).join('、')
    : '该模板没有文案槽位'
  return new Error(`模板「${template?.title ?? template?.id}」没有槽位「${unknown.join('、')}」。可用槽位：${available}。textSlots 只能用这些英文 key，不能用界面标签或臆造名称；请按可用槽位重新调用 study_fill_template。`)
}

export function apply(ctx: Context, config: Config): void {
  if (!config?.studyApiBase) throw new Error('dsh-study-material-design: config.studyApiBase is required')
  resolveTenantToken() // 启动时先校验，工作台长时间运行时凭据会轮换。
  const expertEnabled=!!process.env.YX_INSTANCE_ID &&
    process.env.YX_INSTANCE_ID===process.env.YX_DESK_EXPERT_INSTANCE
  const teamTickets=permissionPool<Access>()
  const consultTickets=permissionPool<Snapshot>()
  let journal:DeskJournal|undefined
  function logbook(){
    if(!expertEnabled||!process.env.DSH_HOME)throw new Guard('设计师未开通')
    return journal??=new DeskJournal(process.env.DSH_HOME)
  }
  const api = new StudyApi({ baseUrl: config.studyApiBase, tenantToken: resolveTenantToken })

  const background = installBackground(ctx, api)
  const stateFile = config.stateFile ?? join(here, '..', '.workspace-state.json')
  const readState = (): WorkspaceState => {
    if (!existsSync(stateFile)) return { projectId: null }
    try { return JSON.parse(readFileSync(stateFile, 'utf8')) as WorkspaceState } catch { return { projectId: null } }
  }
  ctx.on('study-experts/authorize-tool', request => authorizeTool(request, boundProject(readState(), request.sessionId)))
  ctx.on('study-experts/attachment-access', async ({ sessionId, projectId, signal }) => {
    if (boundProject(readState(), sessionId) !== projectId) return false
    const { project } = await api.project(projectId, signal)
    return project.projectId === projectId && project.status === 'active' &&
      boundProject(readState(), sessionId) === projectId
  })
  ctx.on('study-experts/bound-project', ({ sessionId }) => boundProject(readState(), sessionId))

  /** 合并写入：只改传入的字段，保留项目与对话的关联。 */
  const saveState = (patch: Partial<WorkspaceState>) => { writeFileSync(stateFile, JSON.stringify({ ...readState(), ...patch }, null, 2)) }
  let focusRequest = 0
  const forgetProject = (projectId: string) => {
    const state = readState()
    const links = { ...state.links }
    delete links[projectId]
    saveState({
      projectId: state.projectId === projectId ? null : state.projectId,
      links,
      deletedProjectIds: [...new Set([...(state.deletedProjectIds ?? []), projectId])],
    })
  }
  /** 记录「这个对话在处理这个项目」：排他归属，最近的排在最前（不变量见 workspace-links.ts）。 */
  const linkSession = (projectId: string, sessionId: string | undefined) => {
    if (!sessionId) return
    const state = readState()
    if (state.deletedProjectIds?.includes(projectId)) return
    saveState({ links: linkExclusive(state.links ?? {}, projectId, sessionId) })
  }

  /**
   * 历史对话回填：在记录关联之前创建的项目，从会话日志里找提到它的对话。
   * 只读 DSH_HOME/sessions 下的日志，按文件修改时间缓存，不改动任何会话数据。
   */
  const scanned = new Map<string, { mtime: number; ids: string[] }>()
  const scanSessionLogs = (): Record<string, string[]> => {
    const root = join(process.env.DSH_HOME ?? join(process.env.HOME ?? '', '.dsh'), 'sessions')
    const found: { sessionId: string; mtime: number; ids: string[] }[] = []
    let workspaces: string[] = []
    try { workspaces = readdirSync(root) } catch { return {} } // No sessions directory yet means no history to backfill.
    for (const ws of workspaces) {
      let sessions: string[] = []
      try { sessions = readdirSync(join(root, ws)).filter(name => name.startsWith('session-')) } catch { continue } // A stray file next to workspace folders is not a session.
      for (const sessionId of sessions) {
        const file = join(root, ws, sessionId, 'session.v4.jsonl.zstd')
        let mtime = 0
        try { mtime = statSync(file).mtimeMs } catch { continue } // Sessions in other log formats are skipped.
        let entry = scanned.get(file)
        if (!entry || entry.mtime !== mtime) {
          let text = ''
          try { text = zstdDecompressSync(readFileSync(file)).toString('utf8') } catch { continue } // A log being appended can be momentarily truncated; retry on the next scan.
          entry = { mtime, ids: [...new Set(text.match(PROJECT_ID) ?? [])] }
          scanned.set(file, entry)
        }
        found.push({ sessionId, mtime, ids: entry.ids })
      }
    }
    const links: Record<string, string[]> = {}
    for (const row of found.sort((a, b) => b.mtime - a.mtime)) for (const id of row.ids) (links[id] ??= []).push(row.sessionId)
    return links
  }
  const allLinks = (): Record<string, string[]> => {
    const { links: recorded = {}, deletedProjectIds = [] } = readState()
    const history = scanSessionLogs()
    const merged: Record<string, string[]> = {}
    for (const id of new Set([...Object.keys(recorded), ...Object.keys(history)])) merged[id] = [...new Set([...(recorded[id] ?? []), ...(history[id] ?? [])])]
    for (const id of deletedProjectIds) delete merged[id]
    return merged
  }

  // ---- dsh-image-gen 0.12.5 兼容垫片 -------------------------------------------------
  // dsh-image-gen 是针对 @deepseek-ai/dsh-attachment 0.1.7-rc.2 构建的：它的
  // /plugins/dsh-image-gen/thumb 和 /preview 路由把 ImageRequestTarget 传成
  // { width, height, maxBytes }。0.2.3-alpha.3 的契约要求 maxImageBytes +
  // imageTargetBytes，宿主因此抛 INVALID_ATTACHMENT_REF，插件把任何异常都映射成
  // 404（thumbnail-unavailable / preview-unavailable），画廊缩略图全部加载失败。
  // 不改插件包：在宿主服务边界把旧字段翻译成新契约，thumb/preview 即恢复。
  ctx.inject(['attachments'], (scope) => {
    const attachments = (scope as any).attachments
    if (attachments === undefined || typeof attachments.readImageRequest !== 'function') return
    if (attachments.readImageRequest.__studyLegacyTarget === true) return
    const original = attachments.readImageRequest.bind(attachments)
    const patched = (ref: any, target: any, signal?: AbortSignal) => {
      const legacy = target !== null && typeof target === 'object'
        && target.maxImageBytes === undefined && typeof target.maxBytes === 'number'
      const next = legacy
        ? {
            width: target.width,
            height: target.height,
            maxImageBytes: target.maxBytes,
            imageTargetBytes: typeof target.imageTargetBytes === 'number' ? target.imageTargetBytes : target.maxBytes,
          }
        : target
      return original(ref, next, signal)
    }
    ;(patched as any).__studyLegacyTarget = true
    attachments.readImageRequest = patched
    console.log('[study] attachments.readImageRequest: legacy maxBytes target shim installed (dsh-image-gen 0.12.5 × dsh 0.2.3-alpha.3)')
    return () => { attachments.readImageRequest = original }
  })

  // ---- System prompt routing --------------------------------------------------------

  ctx.effect(() => ctx.systemPrompt.context({
    name: 'study:image-routing',
    order: 58,
    text: IMAGE_ROUTING_CONTEXT,
  }), 'study: image routing context')

  ctx.effect(() => ctx.systemPrompt.context({
    name: 'study:archive-discipline',
    order: 59,
    text: ARCHIVE_DISCIPLINE,
  }), 'study: archive discipline context')

  // ---- Agent tools (data only) ------------------------------------------------------

  for (const tool of studioTools(api, agent => ctx.bail('study-experts/active-role', { agent }) === 'material-designer')) ctx.tools.register(tool)

  ctx.tools.register(defineTool({
    name: 'study_generate_approved_image',
    description: '执行用户已批准的一张物料生图。参数只有 projectId 和 rowId：后端一次性派单会给出服务端权威提示词、比例、模型和项目主视觉，本工具按这份派单原样提交一次生图并返回结果。项目物料走这里而不是直接调用生图工具：直接生成拿不到服务端权威提示词，也不会关联清单行，事后无法验收归档。每行只能成功领取一次；若返回失败，不要自动重试，先核对会话里是否已经出图，再请用户决定是否重新批准。',
    parameters: {
      projectId: { type: 'string', required: true, description: '研学项目编号（p_ 开头）' },
      rowId: { type: 'string', required: true, description: '物料行编号（pm_ 开头）。该行必须在用户批准的生成批次里且尚未派发' },
    },
    output: {
      schema: { type: 'object', additionalProperties: true },
      render: (_args, value: any) => [{ type: 'text', text: `${value.ok ? '已按用户批准的派单提交生成。' : '没有提交生成。'}${value.savedTo ? `\n文件：${value.savedTo}` : ''}\n请用户核对该行结果并在工作台处理入库和验收。不要重复生成这一行。` }],
    },
    async execute(args, exec) {
      const projectId = String(args.projectId)
      const rowId = String(args.rowId)
      return executeApproved(api,ctx.tools,projectId,rowId,exec)
    },
  }))

  ctx.tools.register(defineTool({
    name: 'study_list_templates',
    description: '列出模板中心的生成配方，并逐个给出可用文案槽位（key、名称、默认值、字数上限）。要生成某种物料时先找模板；填模板前必须先看这里的槽位清单，study_fill_template 的 textSlots 只能用返回的英文 key，禁止臆造（模板没有 slogan 就不要传 slogan）。',
    parameters: {
      material: { type: 'string', description: '按物料 id 过滤，例如 poster' },
      theme: { type: 'string', description: '按主题过滤，例如 自然探索' },
      limit: { type: 'integer', description: '最多返回多少个，默认 20' },
    },
    output: {
      schema: { type: 'object', additionalProperties: true },
      render: (_args, value: any) => [{
        type: 'text',
        text: `共 ${value.total} 个模板（textSlots 只能用下面列出的英文 key）：\n${value.templates.map((t: any) => `- ${t.id} · ${t.title}（${t.materialId} · ${t.theme || '无主题'} / ${t.style || '无风格'}）\n${slotLines(t)}`).join('\n')}`,
      }],
    },
    async execute(args, exec) {
      const result = await api.templates({ ...(args.material ? { material: args.material } : {}), ...(args.theme ? { theme: args.theme } : {}), limit: args.limit ?? 20 }, exec.signal)
      return result as any
    },
  }))

  ctx.tools.register(defineTool({
    name: 'study_fill_template',
    description: '把选中的模板和用户文案展开成完整的生图提示词包（prompt、negativePrompt、画幅建议、物料尺寸、校字提醒）。不创建任何后端任务，也不生图、不构成付费授权。textSlots 的 key 必须来自 study_list_templates 对该模板返回的槽位清单，禁止臆造；未传的槽位沿用模板默认文案。promptPackage.imageGenArgs 只是供核对的草案；项目物料要经用户批准批次后用 study_generate_approved_image 执行（服务端权威提示词、防重复扣费、可验收归档）。',
    parameters: {
      templateId: { type: 'string', required: true, description: '模板 id，来自 study_list_templates' },
      textSlots: { type: 'object', additionalProperties: true, description: '槽位 key → 文案。key 必须来自该模板的槽位清单（例如 title / subtitle / org / date），不是界面标签，也不是 slogan 之类的通用猜测；缺省或未列的槽位用模板默认文案' },
      prompt: { type: 'string', description: '补充画面要求，最多 500 字' },
    },
    output: {
      schema: { type: 'object', additionalProperties: true },
      render: (_args, value: any) => [{ type: 'text', text: `已展开「${value.promptPackage.title}」的生图提示词。${generationAdvice(value.promptPackage.printSizeMm) ?? '把以下参数传给 generate_image。'}\n${JSON.stringify(value.promptPackage.imageGenArgs, null, 2)}\n负面词：${value.promptPackage.negativePrompt}\n注意：${value.promptPackage.notes.join(' ')}` }],
    },
    async execute(args, exec) {
      // Check slot keys against the template ourselves so the error names the
      // real keys (with the template title) before any fill request. This also
      // keeps self-healing working against a backend that predates the same fix.
      const { template } = await api.template(args.templateId, exec.signal)
      if (args.textSlots) {
        const known = new Set((template.textSlots ?? []).map(slot => slot.key))
        const unknown = Object.keys(args.textSlots).filter(key => !known.has(key))
        if (unknown.length) throw unknownSlotError(template, unknown)
      }
      const result = await api.fillTemplate(args.templateId, {
        ...(args.textSlots ? { textSlots: args.textSlots as Record<string, string> } : {}),
        ...(args.prompt ? { prompt: args.prompt } : {}),
      }, exec.signal)
      return result as any
    },
  }))

  ctx.tools.register(defineTool({
    name: 'study_create_project',
    description: '把从用户方案中整理出的项目事实和建议物料清单记入研学项目（只写数据，不生图、不展示确认卡）。事实只能来自用户提供的内容，缺失字段不要编造。写入后告诉用户项目已保存，并在生成前复述一遍物料清单。',
    parameters: {
      name: { type: 'string', required: true, description: '项目名称' },
      school: { type: 'string', description: '学校或客户名称' },
      theme: { type: 'string', description: '研学主题' },
      activityDate: { type: 'string', description: '活动日期' },
      location: { type: 'string', description: '活动地点' },
      audience: { type: 'string', description: '参与对象，例如「初中二年级学生」' },
      headcount: { type: 'integer', description: '人数' },
      materials: MATERIAL_ROW_SCHEMA,
    },
    output: {
      schema: { type: 'object', additionalProperties: true },
      render: (_args, value: any) => [{ type: 'text', text: `已保存项目「${value.facts.name}」（${value.projectId}），物料 ${value.materials.length} 项：${value.materials.map((m: any) => `${m.name}×${m.quantity}`).join('，')}。` }],
    },
    async execute(args, exec) {
      const selection = focusRequest
      const known = new Set((await api.materials(exec.signal)).map(m => m.id))
      const rows = Array.isArray(args.materials) ? args.materials as MaterialRowInput[] : []
      const unknown = rows.filter(m => !known.has(m.materialId)).map(m => m.materialId)
      if (unknown.length) throw new Error(`未知物料：${unknown.join('、')}，请先调用 study_list_materials`)
      const facts: PlanFacts = {
        name: args.name,
        ...(args.school ? { school: args.school } : {}),
        ...(args.theme ? { theme: args.theme } : {}),
        ...(args.activityDate ? { activityDate: args.activityDate } : {}),
        ...(args.location ? { location: args.location } : {}),
        ...(args.audience ? { audience: args.audience } : {}),
        ...(typeof args.headcount === 'number' ? { headcount: args.headcount } : {}),
      }
      const { projectId } = await api.createProject(facts, exec.signal)
      if (rows.length) await api.addMaterials(projectId, rows, exec.signal)
      if (selection === focusRequest && !readState().deletedProjectIds?.includes(projectId)) saveState({ projectId })
      linkSession(projectId, exec.agent?.session.id)
      const names = Object.fromEntries((await api.materials(exec.signal)).map(m => [m.id, m.name]))
      return {
        projectId,
        facts,
        materials: rows.map(m => ({ ...m, name: names[m.materialId] ?? m.materialId })),
      } as any
    },
  }))

  ctx.tools.register(defineTool({
    name: 'study_list_projects',
    description: '列出最近的研学项目（名称、学校、主题、物料数量）。用户问「之前那个项目」或要确认上下文时调用。',
    parameters: { limit: { type: 'integer', description: '最多返回多少个，默认 10' } },
    output: {
      // The tool returns { projects, total }; declaring an array here made the
      // host reject every call with "value must be an array".
      schema: { type: 'object', additionalProperties: true },
      render: (_args, value: any) => {
        // 同名同校的重复项目：Agent 必须提示用户选哪一份，不能自己挑（feature-test 问题 4）。
        const groups = new Map<string, any[]>()
        for (const p of value.projects) {
          const key = `${String(p.name ?? '').trim()}::${String(p.school ?? '').trim()}`
          groups.set(key, [...(groups.get(key) ?? []), p])
        }
        const dupKeys = new Set([...groups.entries()].filter(([, g]) => g.length > 1).map(([k]) => k))
        const lines = value.projects.map((p: any) => {
          const dup = dupKeys.has(`${String(p.name ?? '').trim()}::${String(p.school ?? '').trim()}`)
          const created = typeof p.createdAt === 'number' ? new Date(p.createdAt).toISOString().slice(0, 10) : ''
          return `- ${p.projectId} · ${p.name}（${p.school ?? '未填学校'} · ${p.status}${p.theme ? ` · ${p.theme}` : ''}${created ? ` · 创建于 ${created}` : ''}）· 物料 ${p.materialCounts?.total ?? 0} 项${dup ? ' ⚠️ 同名同校重复项目' : ''}`
        })
        const dupNote = dupKeys.size
          ? `\n注意：有 ${dupKeys.size} 组同名同校的重复项目。它们的策划数据各自独立、互不同步；继续工作前必须问用户要在哪一个项目上继续，不要替用户猜，也不要把内容写进两份。`
          : ''
        return [{
          type: 'text',
          text: value.projects.length ? `共 ${value.total} 个项目：\n${lines.join('\n')}${dupNote}` : '还没有研学项目。',
        }]
      },
    },
    async execute(args, exec) {
      return await api.listProjects(args.limit ?? 10, exec.signal) as any
    },
  }))

  ctx.tools.register(defineTool({
    name: 'study_get_project',
    description: '读取一个研学项目的完整事实和物料清单。生成前先读一遍，确保按已确认的物料和份数执行。',
    parameters: { projectId: { type: 'string', required: true, description: '项目 id' } },
    output: {
      schema: { type: 'object', additionalProperties: true },
      render: (_args, value: any) => [{ type: 'text', text: value.expertText ?? `${value.project.name}：${value.materials.map((m: any) => `${m.materialId}×${m.quantity}`).join('，') || '物料清单为空'}` }],
    },
    async execute(args, exec) {
      // 读取不产生归属：Agent 常为「参考另一个项目的物料/做法」读旧项目，
      // 若读取即关联，当前对话会被判给被参考的项目（feature-test 问题 3）。
      // 归属只在创建项目、写物料、用户从项目进入对话时建立（那三处 linkSession）。
      const role = exec.agent ? ctx.bail('study-experts/active-role', { agent: exec.agent }) : undefined
      if (role !== undefined && role !== 'material-designer') throw new Error('当前专家无权查看物料清单。')
      const detail = await api.project(args.projectId, exec.signal)
      if (process.env.YX_EXPERT_PROFILE === 'study-experts' ||
          (process.env.YX_EXPERT_PROFILE === 'study-production' && role === 'material-designer')) {
        if (detail.project.projectId !== args.projectId) throw new Error('返回的项目不一致。')
        const result = materialProject(detail, await api.sheet(args.projectId, exec.signal))
        if (process.env.YX_EXPERT_PROFILE !== 'study-production' || role !== 'material-designer') return result
        const requirements = await api.confirmedCounts(args.projectId, exec.signal)
        const view = { project: result.project, materials: result.materials, requirements }
        return { ...view, expertText: JSON.stringify(view) }
      }
      return role === undefined ? detail as any : materialSummary(detail)
    },
  }))

  ctx.tools.register(defineTool({
    name: 'study_list_assets',
    description: '列出素材中心最近的素材：上传的参考图/Logo，以及已保存的生成物（海报图片、手册 PDF/DOCX；文档的 width/height 为 0，mediaKind=document）。需要参考图或确认某个文件是否已入库时调用。清单验收另查 study_sheet_get。',
    parameters: { limit: { type: 'integer', description: '最多返回多少个，默认 20' } },
    output: {
      schema: { type: 'object', additionalProperties: true },
      render: (_args, value: any) => [{ type: 'text', text: JSON.stringify(value) }],
    },
    async execute(args, exec) {
      return await api.listAssets(args.limit ?? 20, exec.signal) as any
    },
  }))

  ctx.tools.register(defineTool({
    name: 'study_register_asset',
    description: '把成品登记进素材中心。图片传生成工具返回的 savedTo（filePath），手册传 study_generate_manual 返回的 PDF/DOCX 链接（fileUrl）。有 projectId 时尽量带准确的 materialRowId，便于用户验收。成功返回 assetId 只代表入库，清单状态保持不变。',
    parameters: {
      filePath: { type: 'string', description: '生成物的绝对文件路径：generate_image/generate_images/edit_image 返回的 savedTo。与 fileUrl 二选一' },
      fileUrl: { type: 'string', description: 'study_generate_manual 返回的 PDF/DOCX 链接（/study-manual/files/…）。手册用这个，图片用 filePath' },
      projectId: { type: 'string', description: '可选：要关联的研学项目（p_ 开头）' },
      materialRowId: { type: 'string', description: '可选：项目里的物料行 id（pm_ 开头）。比 materialId 更精确，优先使用' },
      materialId: { type: 'string', description: '可选：物料类型 id（如 poster、handbook）。没有 materialRowId 时，仅在同类型待完成行唯一时自动关联' },
      name: { type: 'string', description: '素材显示名，例如「良渚-招生海报」。缺省用文件名' },
      tags: { type: 'array', items: { type: 'string' }, description: '可选标签，例如 ["海报","良渚"]' },
      targetRatio: { type: 'number', description: '可选：物料的目标宽高比（宽÷高，如条幅 50:7 填 7.14、手环 10:1 填 10）。只对超过 3:1 的超宽物料使用：先把位图按内容带裁切到目标比例再登记成品。位图模型单次出不来这些比例，裁切是产品的既定交付方式；普通比例不要传。' },
    },
    output: {
      schema: { type: 'object', additionalProperties: true },
      render: (_args, value: any) => {
        const media = value.asset.mediaKind === 'document' ? '文档' : '图片'
        const lines = [`已登记进素材中心（${media}，assetId：${value.asset.id}，文件名：${value.asset.filename}）。`]
        if (media === '图片') lines.push(`文件实测尺寸：${value.asset.width} × ${value.asset.height} px。`)
        if (value.cropNote) lines.push(value.cropNote)
        if (value.linkWarning) lines.push(value.linkWarning)
        if (value.materialRowId) lines.push(`请用户在素材中心点「验收物料」，查看并确认这份成品。清单行 ${value.materialRowId} 尚未验收。`)
        lines.push('保存素材不会把物料标记为完成。')
        return [{ type: 'text', text: lines.join('\n') }]
      },
    },
    async execute(args, exec) {
      if (!args.filePath && !args.fileUrl) throw new Error('请提供 filePath（图片的 savedTo）或 fileUrl（手册的 PDF/DOCX 链接）')
      let sourcePath = args.filePath ?? resolveManualFileUrl(args.fileUrl!)
      // 先按真实文件解析（savedTo 全哈希 vs 磁盘短哈希、无扩展名附件），裁切要在真实路径上做。
      sourcePath = resolveExistingFile(sourcePath) ?? sourcePath
      let cropNote: string | null = null
      if (args.targetRatio !== undefined && args.targetRatio !== null) {
        if (!args.filePath) throw new Error('targetRatio 裁切只用于位图（filePath）；手册 PDF/DOCX 不需要裁切。')
        const ratio = Number(args.targetRatio)
        if (!Number.isFinite(ratio) || ratio <= 3) throw new Error(`targetRatio 只用于超过 3:1 的超宽物料（条幅 7.14、手环 10 等），收到 ${args.targetRatio}。普通比例的图原样登记，不要传 targetRatio。`)
        const croppedPath = sourcePath.replace(/\.(png|jpe?g)$/i, '') + `-裁切${ratio.toFixed(2)}比1.png`
        try {
          const crop = await cropToRatio(sourcePath, croppedPath, ratio)
          sourcePath = crop.outputPath
          cropNote = `已按目标比例 ${ratio}:1 裁切（成品 ${crop.width}×${crop.height} px）。位图模型单次出不来超宽比例：底图按中央内容带裁切成品，这是既定交付方式，印刷前请核对文字是否完整。`
        } catch (error) {
          if ((error as Error & { code?: string }).code === 'already_wide') {
            cropNote = '原图比例已达到目标，无需裁切，按原图登记。'
          } else {
            throw new Error(`${(error as Error).message}。裁切没有执行，文件也未登记；可以直接不传 targetRatio 重新登记底图，并在文件名里注明需要按目标比例重排。`)
          }
        }
      }
      const file = readGeneratedFile(sourcePath)
      let target: { id: string; materialId: string } | undefined
      let linkWarning: string | undefined
      if (args.projectId && (args.materialRowId || args.materialId)) {
        const { materials } = await api.project(args.projectId, exec.signal)
        const matches = materials.filter(m => m.status !== 'done' &&
          (!args.materialRowId || m.id === args.materialRowId) && (!args.materialId || m.materialId === args.materialId))
        if (matches.length === 1) target = matches[0]
        else if (matches.length > 1) throw new Error('项目中有多个同类物料，请核对清单后指定唯一的 materialRowId。')
        else linkWarning = '清单中没有匹配的待完成物料，本次只保存素材。'
      }
      const { asset } = await api.uploadAsset({
        data: file.data,
        filename: args.name?.trim() || file.filename,
        contentType: file.contentType,
        ...(Array.isArray(args.tags) ? { tags: args.tags.map(String) } : {}),
        ...(args.projectId ? { projectId: args.projectId } : {}),
        ...(target ? { materialRowId: target.id, materialId: target.materialId } : args.materialId ? { materialId: args.materialId } : {}),
        source: 'agent',
      }, exec.signal)

      if (args.projectId) linkSession(args.projectId, exec.agent?.session.id)
      return {
        asset, projectId: args.projectId ?? null, materialRowId: target?.id ?? null,
        ...(cropNote ? { cropNote } : {}),
        ...(linkWarning ? { linkWarning } : {}),
      } as any
    },
  }))

  // ---- Skill -----------------------------------------------------------------------

  const skillPath = join(here, '..', 'skills', 'yanxue-material-design', 'SKILL.md')
  ctx.effect(() => (ctx as any).skills.register({
    name: 'yanxue-material-design',
    description: '研学实践宝物料设计流程：整理方案事实 → 记录项目与物料 → 选模板展开提示词 → 用 image-gen 生成 → 校对交付。',
    content: readFileSync(skillPath, 'utf8'),
    source: 'runtime',
  }))

  // ---- HTTP routes for pages --------------------------------------------------------

  const routes: Record<string, (req: IncomingMessage, url: URL) => Promise<unknown>> = {
    'GET studio/background/status': background.status,
    'GET materials': async () => ({ materials: await api.materials() }),
    'GET plugins': async () => {
      const profile = (ctx as any).get?.('profileContext')?.name ?? 'study'
      const home = process.env.DSH_HOME ?? join(process.env.HOME ?? '', '.dsh')
      const dir = join(home, 'profiles', String(profile))
      const manifest = JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8')) as { dsh?: { profile?: { bundles?: string[] } } }
      const req = createRequire(join(dir, 'package.json'))
      const versionOf = (name: string) => { try { return String(JSON.parse(readFileSync(req.resolve(`${name}/package.json`), 'utf8')).version) } catch { return '?' } }
      const bundles = manifest.dsh?.profile?.bundles ?? []
      return { plugins: bundles.map(name => ({ name, version: versionOf(name) })).reverse(), harness: versionOf('@deepseek-ai/dsh-base') }
    },
    /**
     * 右侧工作区数据：当前项目（state 文件优先，否则最近一个 active 项目）+ 物料清单。
     * 没有生成任务了，所以这里只有数据域字段。
     */
    'GET workspace': async () => {
      // 列表和详情不是一次快照。候选项目恰好被删除时，重新读一次列表。
      for (let attempt = 0; attempt < 3; attempt++) {
        const { projectId, deletedProjectIds } = readState()
        let detail
        if (projectId) {
          try { detail = await api.project(projectId) } catch (error) {
            if (!(error instanceof StudyApiError && error.status === 404)) throw error
          }
        }
        if (!detail) {
          const list = await api.listProjects(20) as { projects: { projectId: string; status: string }[] }
          const choices = list.projects.filter(p => p.projectId !== projectId && !deletedProjectIds?.includes(p.projectId))
          const latest = choices.find(p => p.status === 'active') ?? choices[0]
          if (latest) {
            try { detail = await api.project(latest.projectId) } catch (error) {
              if (error instanceof StudyApiError && error.status === 404) continue
              throw error
            }
          }
        }
        const names = detail ? Object.fromEntries((await api.materials()).map(m => [m.id, m.name])) : {}
        // 读项目/物料期间可能已切换或删除。旧请求不能把旧指针写回，也不能返回旧项目。
        const current = readState()
        const next = detail?.project.projectId ?? null
        if (current.projectId !== projectId || (next && current.deletedProjectIds?.includes(next))) continue
        if (next !== projectId) saveState({ projectId: next })
        if (!detail) return { projectId: null, facts: null, materials: [], materialNames: {}, total: 0 }
        return {
          projectId: detail.project.projectId,
          teamEnabled:expertEnabled, facts: detail.project,
          materials: detail.materials.map(m => ({ materialId: m.materialId, quantity: m.quantity, name: names[m.materialId] ?? m.materialId, note: m.specs?.note })),
          materialNames: names,
          total: detail.materials.length,
        }
      }
      throw new StudyApiError(409, 'workspace_changed', '项目列表正在变化，请稍后重试')
    },
    /** 页面切换当前项目（只改本地 state 文件）；带 sessionId 时同时记下这个对话属于该项目。 */
    'POST workspace-focus': async req => {
      const body = await readJson(req)
      const projectId = String(body.projectId ?? '')
      if (!/^p_[A-Za-z0-9]+$/.test(projectId)) throw Object.assign(new Error('项目 id 不正确'), { status: 400, code: 'bad_project' })
      const automatic=body.auto===true
      if(automatic&& (typeof body.sessionId!=='string'||!body.sessionId.trim()))throw new StudyApiError(400,'bad_session','缺少当前对话')
      const request = automatic?focusRequest:++focusRequest
      const detail = await api.project(projectId)
      if (detail.project.projectId !== projectId || readState().deletedProjectIds?.includes(projectId)) {
        throw new StudyApiError(404, 'project_not_found', '找不到项目')
      }
      if (request !== focusRequest) throw new StudyApiError(409, 'focus_superseded', '已选择其他项目')
      if(automatic){
        const state=readState()
        const owners=(map:Record<string,string[]>)=>Object.keys(map).filter(k=>map[k]?.includes(body.sessionId))
        const explicit=owners(state.links??{})
        if(state.projectId!==projectId||detail.project.status!=='active'||
            (explicit.length?explicit:owners(allLinks())).some(k=>k!==projectId))
          throw new StudyApiError(409,'session_changed','项目或对话已切换，请重新核对')
        if(!explicit.length)linkSession(projectId,body.sessionId)
        return {ok:true}
      }
      saveState({ projectId })
      if (typeof body.sessionId === 'string') linkSession(projectId, body.sessionId)
      return { ok: true }
    },
    /** 每个项目关联的对话（工具调用时记录 + 历史会话日志回填）。 */
    // links 是「显式记录 + 会话日志回填」的合并，recorded 只有显式记录。
    // 反查「这个对话属于哪个项目」必须 recorded 优先：回填是按文本提到就算，
    // 一个对话提到几个项目就会被几个项目同时认领（feature-test 问题 3）。
    'GET project-sessions': async () => ({ links: allLinks(), recorded: readState().links ?? {} }),
  }

  ctx.effect(() => (ctx as any).webServer.register({
    kind: 'prefix',
    path: '/study',
    handler: async (req: IncomingMessage, res: ServerResponse) => {
      const url = new URL(req.url ?? '/', 'http://localhost')
      try {
        const ink=/^\/study\/team-ink\/(bridge\.jpg|p[0-6]\.png|s[0-5]\.png)$/.exec(url.pathname)
        if(expertEnabled && ink && req.method==='GET'){
          res.writeHead(200,{'content-type':ink[1].endsWith('jpg')?'image/jpeg':'image/png','cache-control':'private, max-age=86400'})
          res.end(Buffer.from(__TEAM_INK__[ink[1]],'base64'))
          return
        }
        // 模板中心灵感参考图（P14 + 平台共享层）：
        // 本地开发优先读仓库根 template-refs/；用户实例镜像不携带这些图，
        // 回落到共享研学后端的 /api/template-refs/*（内网可达、只读、全租户一致）。
        if (url.pathname.startsWith('/study/template-refs/')) {
          const encodedRel = url.pathname.slice('/study/template-refs/'.length)
          let rel = ''
          try { rel = decodeURIComponent(encodedRel) } catch { rel = '' }
          const roots = [join(here, '..', '..', '..', 'template-refs'), join(process.cwd(), 'template-refs')]
          const root = roots.find((dir) => existsSync(dir))
          const mediaTypes: Record<string, string> = {
            '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.png': 'image/png', '.webp': 'image/webp',
          }
          const ext = rel.includes('.') ? rel.slice(rel.lastIndexOf('.')).toLowerCase() : ''
          const file = root ? resolve(root, rel) : ''
          if (root && file.startsWith(resolve(root) + sep) && mediaTypes[ext] && existsSync(file) && statSync(file).isFile()) {
            res.writeHead(200, { 'content-type': mediaTypes[ext], 'cache-control': 'public, max-age=86400' })
            res.end(readFileSync(file))
            return
          }
          const upstream = await fetch(new URL(`/api/template-refs/${encodedRel}`, config.studyApiBase), {
            headers: authHeaders(req, resolveTenantToken()),
          }).catch(() => null)
          if (!upstream || !upstream.ok) {
            const status = upstream?.status === 404 ? 404 : 502
            json(res, status, {
              error: status === 404 ? 'not_found' : 'template_ref_upstream_unavailable',
              message: status === 404 ? '参考图不存在' : '平台参考图通道暂时不可用',
            })
            return
          }
          res.writeHead(200, {
            'content-type': upstream.headers.get('content-type') ?? 'application/octet-stream',
            'cache-control': 'public, max-age=86400',
          })
          res.end(Buffer.from(await upstream.arrayBuffer()))
          return
        }
        if (url.pathname.startsWith('/study/files/api/files/')) {
          const upstream = await api.file(url.pathname.slice('/study/files'.length), undefined, authHeaders(req, resolveTenantToken()))
          res.writeHead(upstream.status, { 'content-type': upstream.headers.get('content-type') ?? 'application/octet-stream', 'cache-control': 'private, max-age=300' })
          res.end(Buffer.from(await upstream.arrayBuffer()))
          return
        }
        const relay=/^\/study\/api\/projects\/(p_[A-Za-z0-9_-]{1,90})\/studio\/desk\/team$/.exec(url.pathname)
        if(relay){
          res.setHeader('cache-control','private, no-store')
          const pid=relay[1]
          const s=teamTickets.take(pid,String(req.headers['x-team-ticket']??''))
          if(!s||!expertEnabled||req.method!=='POST'||req.headers['sec-fetch-site']!=='same-origin'||
             !req.headers['x-yx-browser-proof']||boundProject(readState(),s.session)!==pid){
            json(res,403,{message:'关联失效，请从项目列表重新进入'});return
          }
          try{
            const input=JSON.parse((await readRaw(req,12288)).toString('utf8'))
            const batch=input.action==='dispatch'
            if((batch||input.action==='revise')&&!enableDispatch(pid))throw new Guard('当前项目未启用协作调度')
            const items=batch?input.items:[input]
            if(input.action==='revise'){
              const plan=await api.teamPlan(pid)
              if(boundProject(readState(),s.session)!==pid||plan.projectId!==pid)throw new Guard('项目已切换，请重新进入')
              json(res,200,new TeamStore(logbook().db).revise(s.key,teamStamp(s,plan),input))
              return
            }
            if(!Array.isArray(items)||items.length<1||items.length>2)throw new Guard('请核对岗位数量')
            const packs=items.map(item=>input.action==='remember'?undefined:admit(join(here,'../../study-experts/packs'),item.role,s.session,
              rpcId=>ctx.bail('study-experts/validate',{sessionId:s.session,rpcId})))
            const plan=await api.teamPlan(pid)
            const detail=items.some(item=>item.role==='material-designer')?await api.project(pid,AbortSignal.timeout(10000)):undefined
            if(boundProject(readState(),s.session)!==pid||plan.projectId!==pid)throw new Guard('项目已切换，请重新进入')
            const jobs=input.action==='remember'?[]:items.map((item,i)=>teamTask(s,item.role,pid,plan,detail,packs[i]))
            const store=new TeamStore(logbook().db),stamp=teamStamp(s,plan)
            const room=batch?await store.dispatch(s.key,stamp,input,jobs):await store.submit(s.key,stamp,input,jobs[0])
            json(res,200,room)
          }catch(e){json(res,409,{message:e instanceof Guard?e.message:'请同步记录并核对状态，未自动重试'})}
          return
        }
        const ask=/^\/study\/api\/projects\/(p_[A-Za-z0-9_-]{1,90})\/studio\/desk\/consult$/.exec(url.pathname)
        if(ask){
          res.setHeader('cache-control','private, no-store')
          const scope=consultTickets.take(ask[1],String(req.headers['x-desk-consult']??''))
          if(!scope||!expertEnabled||req.method!=='POST'||req.headers['sec-fetch-site']!=='same-origin'||
             !req.headers['x-yx-browser-proof']){
            json(res,403,{message:'请从有编辑权的当前项目重新发起'});return
          }
          try{
            const input=JSON.parse((await readRaw(req,6144)).toString('utf8'))
            if(scope.revision!==input.revision||scope.version!==input.version)throw new Guard('项目或版本已变，请刷新')
            const store=logbook()
            if(input.action==='remember')json(res,200,store.remember(scope,input.note,input.previous))
            else json(res,200,await store.ask(scope,input))
          }catch(e){
            json(res,409,{message:e instanceof Guard?e.message:'连接异常，请同步记录并核对账单，未自动重试'})
          }
          return
        }
        const routeKey = `${req.method} ${url.pathname.replace(/^\/study\/api\//, '')}`
        const route = routes[routeKey]
        if (!route && PASSTHROUGH_PREFIX.test(url.pathname)) {
          // Copy the request as-is to the backend: the study pages need the
          // whole template/asset/project surface, not a hand-written subset.
          // Path prefix /study/api -> /api.
          const method = (req.method ?? 'GET').toUpperCase()
          const upstreamPath = `${url.pathname.slice('/study'.length)}${url.search}`
          const body = method === 'GET' || method === 'HEAD' ? undefined : await readRaw(req)
          const headers: Record<string, string> = authHeaders(req, resolveTenantToken())
          if (req.headers['content-type']) headers['content-type'] = String(req.headers['content-type'])
          if (req.headers.accept) headers.accept = String(req.headers.accept)
          if (url.pathname.startsWith('/study/api/learning/') && req.headers['x-yx-learning-client'] === 'pilot-v1') {
            headers['x-yx-learning-client'] = 'pilot-v1'
          }
          const browser = req.headers['x-yx-browser-proof']
          if (typeof browser === 'string' && /^\d{10}\.[a-f0-9]{32}\.[a-f0-9]{64}$/.test(browser))
            headers['x-yx-browser-proof'] = browser
          if (method === 'POST' && /^\/study\/api\/projects\/p_[A-Za-z0-9_-]{1,90}\/planning\/student-a5\/art\/generate$/.test(url.pathname)) {
            const proof = req.headers['x-yx-a5-browser-proof']
            if (typeof proof === 'string' && /^\d{10}\.[A-Za-z0-9_-]{2,128}\.[a-f0-9]{64}$/.test(proof))
              headers['x-yx-a5-browser-proof'] = proof
          }
          const drawing=/^\/study\/api\/projects\/(p_[A-Za-z0-9_-]{1,90})\/studio\/sheet\/items\/([a-zA-Z0-9_-]{1,110})\/prompt$/.exec(url.pathname)
          const batch=/^\/study\/api\/projects\/(p_[A-Za-z0-9_-]{1,90})\/studio\/sheet\/items$/.exec(url.pathname)
          let batchId:string|undefined
          const op=req.headers['x-material-designer']
          if(method==='POST'&&body&&((batch&&op==='pair')||(drawing&&op==='draw'))){
            if(!expertEnabled||!headers['x-yx-browser-proof']||req.headers['sec-fetch-site']!=='same-origin'){
              json(res,403,{message:'请从工作台确认'});return
            }
            try{
              const data=JSON.parse(body.toString('utf8'))
              if(batch)batchId=logbook().reserve(batch[1],data)
              if(drawing){
                if(data.consent!=='single-paid-flare'||data.model!=='gpt-image-2.6-flare'||
                   !Number.isFinite(data.price)||data.price<=0||data.price>10)throw new Guard('请重新核价')
                logbook().claim(drawing[1],drawing[2],data)
              }
            }catch(e){json(res,409,{message:e instanceof Guard?e.message:'批次检查失败，未发起生图'});return}
          }
          const upstream = await fetch(new URL(upstreamPath, config.studyApiBase), { method, headers, body: body as unknown as BodyInit })
          const pressPath = /^\/study\/api\/projects\/[^/]+\/studio\/sheet\/items\/[^/]+\/press\//.test(url.pathname)
          if(pressPath && method==='GET' && upstream.ok && upstream.body){
            res.writeHead(upstream.status,{
              'content-type':upstream.headers.get('content-type')??'application/octet-stream',
              'content-disposition':upstream.headers.get('content-disposition')??'attachment',
              'cache-control':'private, no-store','x-content-type-options':'nosniff',
            })
            try {await pipeline(Readable.fromWeb(upstream.body as import('node:stream/web').ReadableStream<Uint8Array>),res)} catch {res.destroy()}
            return
          }
          let payload = Buffer.from(await upstream.arrayBuffer())
          if(batchId&&upstream.ok)logbook().bind(batchId,JSON.parse(payload.toString('utf8')).added)
          const retrieval=/^\/study\/api\/projects\/(p_[A-Za-z0-9_-]{1,90})\/studio\/sheet$/.exec(url.pathname)
          if(retrieval&&upstream.ok&&method==='GET'&&req.headers['x-designer-result']){
            res.setHeader('cache-control','private, no-store')
            if(!expertEnabled||!headers['x-yx-browser-proof']||req.headers['sec-fetch-site']!=='same-origin'){
              json(res,403,{message:'请从工作台打开'});return
            }
            if(req.headers['x-designer-result']==='pending'){
              const rows=JSON.parse(payload.toString('utf8')).items
              const open=logbook().resumable(retrieval[1])
              json(res,200,rows.filter((r:any)=>r.state==='ready'&&open.some(o=>o.rowId===r.rowId&&o.revision===r.revision)))
              return
            }
            const item=JSON.parse(payload.toString('utf8')).items.find((i:any)=>i.rowId===req.headers['x-designer-result'])
            try{json(res,200,await readArt(retrieval[1],item.rowId,item.revision))}
            catch{json(res,404,{message:'没有对应版本的底稿'})}
            return
          }
          if(drawing&&upstream.ok&&body&&method==='POST'&&req.headers['x-material-designer']==='draw'){
            res.setHeader('cache-control','private, no-store')
            if(!expertEnabled||!headers['x-yx-browser-proof']||req.headers['sec-fetch-site']!=='same-origin'){
              json(res,403,{message:'需本人在工作台中确认'});return
            }
            try{
              const proof=JSON.parse(payload.toString('utf8'))
              const result=await deskImage(drawing[1],drawing[2],JSON.parse(body.toString('utf8')),proof)
              json(res,200,{...result,revision:proof.item.revision})
            }catch{json(res,502,{message:'本行未能确认出图，请查积分和物料状态。未自动重试。'})}
            return
          }
          const deleted = method === 'DELETE' && upstream.ok && /^\/study\/api\/projects\/(p_[A-Za-z0-9]+)$/.exec(url.pathname)
          if (deleted) {
            // 删除已提交。即使本地缓存暂时不可写，也不能让界面把它当作删除失败再试一次。
            try { forgetProject(deleted[1]!) } catch { console.warn('study: 删除项目后清理本地关联失败') }
          }
          const upstreamType = upstream.headers.get('content-type') ?? 'application/octet-stream'
          // T5：素材对象的 url 字段是后端内部路径 /api/files/…，浏览器与第三方
          // 按 url 原样请求只能 404；JSON 响应里统一重写为可直接请求的
          // /study/files 代理形式（rewriteAssetUrls 幂等，已带前缀的不重复加）。
          if (upstreamType.includes('application/json') && payload.length) {
            try { payload = Buffer.from(JSON.stringify(rewriteAssetUrls(JSON.parse(payload.toString('utf8'))))) } catch { /* 非 JSON 主体原样透传 */ }
          }
          const responseHeaders: Record<string, string> = {
            'content-type': upstreamType,
          }
          const reading=/^\/study\/api\/projects\/(p_[A-Za-z0-9_-]{1,90})\/studio\/desk$/.exec(url.pathname)
          if(reading && method==='GET' && req.headers['x-team-session']){
            res.setHeader('cache-control','private, no-store')
            if(!expertEnabled||!upstream.ok||!headers['x-yx-browser-proof']||req.headers['sec-fetch-site']!=='same-origin'){
              json(res,403,{message:'当前项目未开通协同或无权查看'});return
            }
            try{
              const session=String(req.headers['x-team-session'])
              const a=teamAccess(JSON.parse(payload.toString('utf8')),reading[1],session,boundProject(readState(),session))
              const plan=await api.teamPlan(a.project)
              if(plan.projectId!==a.project||boundProject(readState(),session)!==a.project)throw new Guard('项目已切换')
              const room=new TeamStore(logbook().db).read(a.key,teamStamp(a,plan))
              const done=Array.isArray(plan.stages)?plan.stages.filter((stage:any)=>stage.status==='done').map((stage:any)=>stage.key):[]
              json(res,200,{room,ticket:teamTickets.issue(a.project,a),...(enableDispatch(a.project)?{dispatch:1,revisionEdits:true,done}:{})})
            }catch(e){json(res,409,{message:e instanceof Guard?e.message:'读取协同资料失败，请稍后同步'})}
            return
          }
          if(expertEnabled && reading && upstream.ok && headers['x-yx-browser-proof']){
            const doc=JSON.parse(payload.toString('utf8'))
            if(doc.projectId===reading[1] && doc.access?.canWrite===true)
              payload=Buffer.from(JSON.stringify({...doc,cloudExperts:true}))
          }
          if(expertEnabled && reading && method==='GET' && upstream.ok && headers['x-yx-browser-proof'] &&
             req.headers['x-consult-ticket']==='request' && req.headers['sec-fetch-site']==='same-origin'){
            const doc=JSON.parse(payload.toString('utf8'))
            if(doc.projectId===reading[1] && doc.access?.canWrite===true){
              try{
                const scope=snapshot(doc,String(req.headers['x-desk-item']),String(req.headers['x-desk-layer']))
                responseHeaders['x-desk-consult']=consultTickets.issue(doc.projectId,scope)
                payload=Buffer.from(JSON.stringify({projectId:doc.projectId,revision:doc.revision,
                  version:scope.version,journal:logbook().read(scope)}))
              }catch{json(res,409,{message:'请检查物料权限、版本或存储状态'});return}
            }
          }
          const disposition = upstream.headers.get('content-disposition')
          if (disposition) responseHeaders['content-disposition'] = disposition
          // Keep tenant artwork and project handbooks private, including failed responses.
          if (pressPath || /^\/study\/api\/(?:projects\/[^/]+\/)?studio\/desk(?:\/|$)/.test(url.pathname) ||
              url.pathname === '/study/api/workspace/draft-reminders' || /^\/study\/api\/projects\/[^/]+\/planning\/course-drafts(?:\/|$)/.test(url.pathname) ||
              url.pathname.startsWith('/study/api/learning/') || /^\/study\/api\/assets\/[^/]+\/print-source$/.test(url.pathname) ||
              /^\/study\/api\/projects\/[^/]+\/studio\/sheet\/items\/[^/]+\/artwork$/.test(url.pathname) ||
              /^\/study\/api\/projects\/[^/]+\/planning\/handbooks\/(?:student|teacher)\/files\/[^/]+(?:\/[^/]+)?$/.test(url.pathname) ||
              /^\/study\/api\/projects\/[^/]+\/planning\/student-a5(?:\/|$)/.test(url.pathname)) {
            responseHeaders['cache-control'] = 'private, no-store'
            responseHeaders['x-content-type-options'] = 'nosniff'
          }
          res.writeHead(upstream.status, responseHeaders)
          res.end(payload)
          return
        }
        if (!route) { json(res, 404, { error: 'not_found', message: '没有这个操作' }); return }
        json(res, 200, await route(req, url))
      } catch (error) {
        const e = error as StudyApiError
        json(res, typeof e.status === 'number' ? e.status : 500, { error: e.code ?? 'internal', message: e.message })
      }
    },
  }))
}
