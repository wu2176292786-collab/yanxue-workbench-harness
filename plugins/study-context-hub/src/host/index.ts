/**
 * 企业空间 Host 插件：给研学 Agent 查阅企业自有资料的工具 + 技能。
 *
 * 资料都在研学数据后端 `/api/context/*`（供应商资源库、方案参考库、企业经营档案），界面和这里读的是同一份。
 * - 所有请求带 `x-yx-actor: agent`：后端据此拒绝 Agent 的写操作（403），并去掉供应商的电话和地址；
 *   这个头只是标记，不是凭据，凭据是 Spawner 注入的租户令牌。
 * - 写入只有两处，都不碰企业库本身：study_planning_add_supplier_resource（后端从企业库取权威值写进策划数据，模型不报价），
 *   以及 study_import_propose_mapping（给导入批次提「表头行 + 列对应」建议，导入仍由用户确认）。
 * - 不调用模型、不调用任何付费或外部服务。
 */
import { createHash } from 'node:crypto'
import { existsSync, readFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import type { Context } from '@deepseek-ai/cordis'
import { defineTool } from '@deepseek-ai/dsh-tools'
import {
  DISCLAIMER, addResourceText, dependenciesText, importSheetText, matchText, profileText, proposalText, quotesText, redactDeep, referenceText, searchText,
  servicesText, supplierDetailText, supplierListText,
} from './format.ts'

export const name = 'dsh-study-context-hub'
export const inject = ['tools', 'skills']

export interface Config {
  /** 研学数据后端地址；不填用环境变量 YX_STUDY_API_BASE，再不行用本机 8896。 */
  studyApiBase?: string
  fetchImpl?: typeof fetch
  /** 测试用：覆盖环境变量来源。 */
  env?: NodeJS.ProcessEnv
}

const pluginRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..')

/** Spawner 注入的租户凭据（和 dsh-study-planning / dsh-study-material-design 同一套约定）。 */
export function resolveTenantToken(env: NodeJS.ProcessEnv = process.env): string | null {
  // 预热实例（__prewarm__）创建时凭据文件还是空的，用户原地认领后才写入；
  // 空文件/文件缺失按 null 处理而不是抛错，否则预热实例的插件激活一次失败就再也起不来。
  const prewarm = env.YX_TENANT_ID?.trim() === '__prewarm__'
  const file = env.YX_TENANT_TOKEN_FILE?.trim()
  if (file) {
    if (!existsSync(file)) {
      if (prewarm) return null
      throw new Error('dsh-study-context-hub: YX_TENANT_TOKEN_FILE 指向的文件不存在')
    }
    const value = readFileSync(file, 'utf8').trim()
    if (/^[\w-]+\.[\w-]+\.[\w-]+$/.test(value)) return value
    if (prewarm && !value) return null
    if (value) throw new Error('租户凭据文件格式不正确')
    throw new Error('dsh-study-context-hub: YX_TENANT_TOKEN_FILE 为空')
  }
  const inline = env.YX_TENANT_TOKEN?.trim()
  if (inline) return inline
  // 预热实例的租户是占位符 __prewarm__：它不属于任何租户、不服务真实流量，
  // 用户认领时凭据写入文件后按次读取生效。把它当租户要求凭据只会让预热池里的插件全部起不来。
  const tenantId = env.YX_TENANT_ID?.trim()
  if ((tenantId && tenantId !== '__prewarm__') || env.YX_TENANT_REQUIRED === 'true') throw new Error('dsh-study-context-hub: 租户实例缺少租户凭据（YX_TENANT_TOKEN / YX_TENANT_TOKEN_FILE）')
  return null
}

/** 后端返回的错误。status 用来区分「查不到」和「出错了」。 */
export class ContextCallError extends Error {
  readonly status: number
  readonly code: string
  constructor(status: number, code: string, message: string) {
    super(message)
    this.status = status
    this.code = code
  }
}

const OUTPUT = { type: 'object', additionalProperties: true } as const
const ID = (prefix: string, what: string) => ({ type: 'string', required: true, description: `${what}编号（${prefix} 开头），从前一步工具的返回里取，不要自己编。` }) as const
const ID_RE: Record<string, RegExp> = { sp_: /^sp_[A-Za-z0-9_-]{1,60}$/, sv_: /^sv_[A-Za-z0-9_-]{1,60}$/, qt_: /^qt_[A-Za-z0-9_-]{1,60}$/, rd_: /^rd_[A-Za-z0-9_-]{1,60}$/, p_: /^p_[A-Za-z0-9]{1,40}$/, ib_: /^ib_[A-Za-z0-9_-]{1,60}$/ }

function checkId(value: unknown, prefix: keyof typeof ID_RE, what: string): string {
  if (typeof value !== 'string' || !ID_RE[prefix].test(value)) throw new Error(`${what}编号不正确，应该是 ${prefix} 开头的编号（从前一步工具的返回里取）`)
  return value
}

function query(params: Record<string, unknown>): string {
  const sp = new URLSearchParams()
  for (const [key, value] of Object.entries(params)) if (value !== undefined && value !== null && value !== '') sp.set(key, String(value))
  const text = sp.toString()
  return text ? `?${text}` : ''
}

export function apply(ctx: Context, config: Config = {}): void {
  const env = config.env ?? process.env
  const base = config.studyApiBase ?? env.YX_STUDY_API_BASE ?? 'http://127.0.0.1:8896'
  resolveTenantToken(env) // 启动时先校验，不能缓存首签。
  const doFetch = config.fetchImpl ?? fetch

  const call = async (method: string, path: string, body: unknown, signal?: AbortSignal): Promise<any> => {
    const headers: Record<string, string> = { 'x-yx-actor': 'agent', accept: 'application/json' }
    const tenantToken = resolveTenantToken(env)
    if (tenantToken) headers.authorization = `Bearer ${tenantToken}`
    if (body !== undefined) headers['content-type'] = 'application/json'
    let response: Response
    try {
      response = await doFetch(new URL(path, base), { method, headers, body: body === undefined ? undefined : JSON.stringify(body), signal })
    } catch (error) {
      if ((error as Error)?.name === 'AbortError') throw error
      throw new Error('连不上研学数据后端，企业库暂时查不了。这不是参数问题，不要换参数重试；如实告诉用户稍后再试。')
    }
    const text = await response.text()
    let json: any = {}
    try { json = text ? JSON.parse(text) : {} } catch { json = {} }
    if (!response.ok) throw new ContextCallError(response.status, String(json.error ?? 'error'), String(json.message ?? `研学数据后端返回 ${response.status}`))
    return json
  }

  /** 查不到（404）时如实返回「查不到」文字，而不是报错让模型去猜。 */
  const orNotFound = async <T>(run: () => Promise<T>, notFound: string): Promise<T | { text: string; found: false }> => {
    try {
      return await run()
    } catch (error) {
      if (error instanceof ContextCallError && error.status === 404) return { text: notFound, found: false }
      throw error
    }
  }

  const tool = (options: any) => (ctx as any).tools.register(defineTool({
    ...options,
    output: { schema: OUTPUT, render: (_args: unknown, value: any) => [{ type: 'text', text: value.text }] },
  }))
  const idempotencyKey = (kind: string, args: unknown) => `${kind}:${createHash('sha256').update(JSON.stringify(args)).digest('hex').slice(0, 40)}`
  const limitOf = (value: unknown, max: number, fallback: number) => (typeof value === 'number' && Number.isInteger(value) && value > 0 ? Math.min(value, max) : fallback)

  tool({
    name: 'study_list_suppliers',
    description: '列出本企业供应商资源库里登记的供应商（研学基地、交通、住宿、餐饮、导师、保险等），可按关键词、类别、地区筛选。只返回企业自己登记的信息，查不到就是没有，不要编造。',
    parameters: {
      q: { type: 'string', description: '关键词（供应商名称等）' },
      category: { type: 'string', description: '类别：base 研学基地 / transport 交通用车 / lodging 酒店住宿 / catering 餐饮服务 / course 课程资源 / mentor 研学导师 / insurance 保险服务 / materials 物料印刷 / venue 景区场馆 / ground 地接旅行社 / media 摄影摄像 / other 其他；自定义分类写 custom:名称' },
      region: { type: 'string', description: '所在地，例如「北京」' },
      limit: { type: 'integer', description: '最多返回几家，默认 20，最多 50' },
    },
    async execute(args: any, exec: any) {
      const filters = { q: args.q, category: args.category, region: args.region }
      const res = await call('GET', `/api/context/suppliers${query({ ...filters, limit: limitOf(args.limit, 50, 20) })}`, undefined, exec.signal)
      return { items: redactDeep(res.items ?? []), total: res.total ?? 0, text: supplierListText(res, filters) }
    },
  })

  tool({
    name: 'study_get_supplier_details',
    description: '读取一家供应商的完整登记信息：用途/别称、资质与核验状态、商务条款、优惠、合作记录，以及所有服务和每条报价（价格状态、来源、有效期、是否过期、是否经企业确认）。电话和地址不对助手开放。',
    parameters: { supplierId: ID('sp_', '供应商') },
    async execute(args: any, exec: any) {
      const id = checkId(args.supplierId, 'sp_', '供应商')
      return orNotFound(async () => {
        const res = await call('GET', `/api/context/suppliers/${id}`, undefined, exec.signal)
        return { ...redactDeep(res), text: supplierDetailText(res) }
      }, `企业供应商库里查不到编号为 ${id} 的供应商（可能已删除）。不要编造；可以用 study_list_suppliers 重新查。\n${DISCLAIMER}`)
    },
  })

  tool({
    name: 'study_list_supplier_services',
    description: '列出一家供应商登记的服务商品（名称、计价单位、接待上限、时长、适用学段）和每项服务的报价条数。',
    parameters: { supplierId: ID('sp_', '供应商') },
    async execute(args: any, exec: any) {
      const id = checkId(args.supplierId, 'sp_', '供应商')
      return orNotFound(async () => {
        const res = await call('GET', `/api/context/suppliers/${id}`, undefined, exec.signal)
        return { supplierId: id, services: redactDeep(res.services ?? []), text: servicesText(res) }
      }, `企业供应商库里查不到编号为 ${id} 的供应商。\n${DISCLAIMER}`)
    },
  })

  tool({
    name: 'study_get_supplier_quotes',
    description: '读取某项服务的全部报价：学生价/教师价/团队价 × 淡旺季，每条的价格状态（已定价/免费/表里写 0 未说明/待询价/缺失）、价格来源、有效期、是否过期、是否经企业确认，以及历史版本。只有「已定价」「免费」能当预算单价。',
    parameters: { supplierId: ID('sp_', '供应商'), serviceId: ID('sv_', '服务') },
    async execute(args: any, exec: any) {
      const supplierId = checkId(args.supplierId, 'sp_', '供应商')
      const serviceId = checkId(args.serviceId, 'sv_', '服务')
      return orNotFound(async () => {
        const res = await call('GET', `/api/context/suppliers/${supplierId}`, undefined, exec.signal)
        const service = (res.services ?? []).find((s: any) => s?.serviceId === serviceId) ?? null
        return { supplierId, serviceId, found: service !== null, quotes: service?.quotes ?? [], text: quotesText(res.supplier, service) }
      }, `企业供应商库里查不到编号为 ${supplierId} 的供应商。\n${DISCLAIMER}`)
    },
  })

  tool({
    name: 'study_match_suppliers',
    description: '按类别、地区、人数、学段在企业供应商库里确定性筛选服务，并说明每项是否满足（容量满足/不足/未登记、地区符合/不符/未登记、学段符合/不符/未登记）。没给的条件显示「未筛选」，不代表满足；没有登记服务的供应商不参与匹配，返回里会说明有几家。这是按登记信息过滤，不是推荐打分；满足也不代表有档期。',
    parameters: {
      category: { type: 'string', description: '类别键，同 study_list_suppliers' },
      region: { type: 'string', description: '活动地区' },
      headcount: { type: 'integer', description: '需要接待的人数（师生合计）' },
      ageGroup: { type: 'string', enum: ['primary', 'junior', 'senior', 'other'], description: '学段：primary 小学 / junior 初中 / senior 高中 / other 其他' },
      limit: { type: 'integer', description: '最多返回几项，默认 20，最多 50' },
    },
    async execute(args: any, exec: any) {
      const params = { category: args.category, region: args.region, headcount: args.headcount, ageGroup: args.ageGroup }
      const res = await call('GET', `/api/context/match${query({ ...params, limit: limitOf(args.limit, 50, 20) })}`, undefined, exec.signal)
      return { items: redactDeep(res.items ?? []), text: matchText(res, params) }
    },
  })

  tool({
    name: 'study_search_reference_plans',
    description: '在本企业的研学方案参考库里全文搜索（历史方案、课程设计、手册、预算、投标文件、复盘），返回命中片段和出处（文档名、第几页/段）。引用时必须写出处。',
    parameters: {
      query: { type: 'string', required: true, description: '搜索词，例如「航天 研学 初中」' },
      limit: { type: 'integer', description: '最多几条，默认 8，最多 20' },
    },
    async execute(args: any, exec: any) {
      const q = typeof args.query === 'string' ? args.query.trim() : ''
      if (!q) throw new Error('搜索词不能为空')
      const res = await call('GET', `/api/context/references/search${query({ q, limit: limitOf(args.limit, 20, 8) })}`, undefined, exec.signal)
      return { query: q, hits: res.hits ?? [], text: searchText({ ...res, query: res.query ?? q }) }
    },
  })

  tool({
    name: 'study_get_reference_plan',
    description: '读取方案参考库里一份文档的分段正文（每段带位置，如「第 3 页」「第 12 段」）。可用 chunkIds 只读搜索命中的段落；一次最多返回 12 段。',
    parameters: {
      documentId: ID('rd_', '参考文档'),
      chunkIds: { type: 'array', items: { type: 'string' }, description: '只读这些段落编号（来自 study_search_reference_plans 的结果）；不填从头读' },
    },
    async execute(args: any, exec: any) {
      const id = checkId(args.documentId, 'rd_', '参考文档')
      return orNotFound(async () => {
        const res = await call('GET', `/api/context/references/${id}`, undefined, exec.signal)
        const chunkIds = Array.isArray(args.chunkIds) ? args.chunkIds.filter((c: unknown) => typeof c === 'string') : undefined
        const { text, chunks } = referenceText(res, chunkIds)
        return { document: res.document, chunks, text }
      }, `方案参考库里查不到编号为 ${id} 的文档（可能已删除）。`)
    },
  })

  tool({
    name: 'study_get_enterprise_profile',
    description: '读取本企业的经营档案：企业名称、业务范围、服务区域、优势、资质、品牌规范、服务标准、利润目标、报价规则、文档格式要求，以及企业规范（区分「硬性规范」和「经营偏好」）。写方案、报价、手册前先读。',
    parameters: {},
    async execute(_args: any, exec: any) {
      const res = await call('GET', '/api/context/profile', undefined, exec.signal)
      return { profile: res.profile ?? null, text: profileText(res) }
    },
  })

  tool({
    name: 'study_planning_add_supplier_resource',
    description: [
      '把企业供应商库里的一项服务（和它的一条报价）加入项目策划的资源和成本预算。',
      '单价由后端从企业库读取：只有「已定价」「免费」会成为单价，其余标成未核算；档期一律为未知。你只提供数量，不要自己填价格。',
      '这是报价进入项目预算的唯一途径，不要用 study_planning_update 手抄企业库的价格。先用 study_planning_get 拿到当前版本号。',
    ].join(''),
    parameters: {
      projectId: { type: 'string', required: true, description: '研学项目编号（p_ 开头）' },
      expectedRevision: { type: 'integer', required: true, description: '最近一次读到的策划版本号（study_planning_get 返回的）。对不上会被拒绝，需要重新读取。' },
      serviceId: ID('sv_', '服务'),
      quoteId: { type: 'string', description: '要用的报价编号（qt_ 开头），例如学生价那一条；没有合适报价可以不填，成本项会是未核算' },
      quantity: { type: 'string', required: true, description: '数量，例如 "180"（人）或 "2.5"；按服务的计价单位算' },
    },
    async execute(args: any, exec: any) {
      const projectId = checkId(args.projectId, 'p_', '项目')
      const serviceId = checkId(args.serviceId, 'sv_', '服务')
      const quoteId = args.quoteId === undefined || args.quoteId === null || args.quoteId === '' ? null : checkId(args.quoteId, 'qt_', '报价')
      if (!Number.isInteger(args.expectedRevision)) throw new Error('expectedRevision 需要是整数版本号，先用 study_planning_get 读取')
      const quantity = typeof args.quantity === 'number' ? String(args.quantity) : typeof args.quantity === 'string' ? args.quantity.trim() : ''
      if (!/^\d{1,9}(\.\d{1,3})?$/.test(quantity) || Number(quantity) <= 0) throw new Error('数量需要是正数，最多三位小数，例如 180 或 2.5')
      const body = { expectedRevision: args.expectedRevision, serviceId, quoteId, quantity, idempotencyKey: idempotencyKey('hub-select', { projectId, serviceId, quoteId, quantity, rev: args.expectedRevision }) }
      const snap = await call('POST', `/api/projects/${projectId}/planning/hub-select`, body, exec.signal)
      return { projectId, revision: snap.revision, replayed: snap.replayed === true, text: addResourceText(snap, serviceId) }
    },
  })

  tool({
    name: 'study_check_dependencies',
    description: '检查项目成本预算里引用企业供应商库的各项：企业库报价是否有新版本、是否过期、是否已被删除、是否已确认（已确认的不会自动改价）。发现变化要告诉用户，更新只能由用户在策划工作台里操作。',
    parameters: { projectId: { type: 'string', required: true, description: '研学项目编号（p_ 开头）' } },
    async execute(args: any, exec: any) {
      const projectId = checkId(args.projectId, 'p_', '项目')
      const res = await call('GET', `/api/projects/${projectId}/planning/hub-status`, undefined, exec.signal)
      return { projectId, items: res.items ?? [], text: dependenciesText(res) }
    },
  })

  tool({
    name: 'study_import_sheet',
    description: [
      '读取用户刚上传、但系统没认出表头的供应商表格的结构预览：前几行（带 Excel 行号和列字母 A、B、C…）、每一列的填充情况，以及可以导入的字段清单。',
      '只在用户明确要你帮忙分析导入表格时调用。预览里的数字、编号和长文本已隐去，只用来判断表头在第几行、每列是什么。',
    ].join(''),
    parameters: {
      batchId: ID('ib_', '导入批次'),
      fromRow: { type: 'integer', description: '从第几行开始看，默认从第 1 行' },
      rows: { type: 'integer', description: '看几行，默认 12，最多 40' },
    },
    async execute(args: any, exec: any) {
      const id = checkId(args.batchId, 'ib_', '导入批次')
      return orNotFound(async () => {
        const res = await call('GET', `/api/context/imports/${id}/sheet${query({ from: args.fromRow, rows: args.rows })}`, undefined, exec.signal)
        return { ...res, text: importSheetText(res) }
      }, `找不到编号为 ${id} 的导入批次（可能已被删除）。请让用户在导入窗口里重新上传表格。`)
    },
  })

  tool({
    name: 'study_import_propose_mapping',
    description: [
      '把你对供应商表格的分析填回导入窗口：表头在第几行、每一列导入哪个字段（或不导入）。',
      '先调用 study_import_sheet 看预览。每一列都要给出结论，拿不准的列写 null（不导入），不要猜；不要把「用途/别称」当成服务名称（它是 servicePurpose），也不要把一列硬塞给「类别」。',
      '税号/信用代码、开户银行、银行账号、法定代表人、其他编号是供应商库的正式字段，列名对得上就照常对应。',
      '表里没有「类别」列（或类别列有空）时，用 defaultCategory 建议整批归入哪个类别。',
      '这只是建议：填回后由用户在导入窗口里核对并点「确认导入」，你不能替用户导入。',
    ].join(''),
    parameters: {
      batchId: ID('ib_', '导入批次'),
      headerRow: { type: 'integer', required: true, description: '表头所在的行号（Excel 左侧的行号，从 1 开始）' },
      mapping: { type: 'object', required: true, additionalProperties: true, description: '列字母 → 字段键，例如 { "A": "supplierName", "C": "category", "B": null }。字段键只能取自 study_import_sheet 返回的字段清单；不导入写 null。' },
      notes: { type: 'array', items: { type: 'string' }, description: '给用户的话：哪些列没有导入、为什么（最多 8 条，每条 200 字以内）' },
      defaultCategory: { type: 'string', description: '表里没有类别列（或类别列有空）时，整批归入的类别键：base 研学基地 / transport 交通用车 / lodging 酒店住宿 / catering 餐饮服务 / course 课程资源 / mentor 研学导师 / insurance 保险服务 / materials 物料印刷 / venue 景区场馆 / ground 地接旅行社 / media 摄影摄像 / other 其他；自定义写 custom:名称' },
    },
    async execute(args: any, exec: any) {
      const id = checkId(args.batchId, 'ib_', '导入批次')
      if (!Number.isInteger(args.headerRow) || args.headerRow < 1) throw new Error('headerRow 需要是表头所在的行号（从 1 开始的整数）')
      const raw = args.mapping
      if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new Error('mapping 需要是「列字母 → 字段键」的对象，例如 { "A": "supplierName", "B": null }')
      const mapping: Record<string, string | null> = {}
      for (const [column, field] of Object.entries(raw)) {
        if (field === null || field === undefined || field === '' || field === 'null') mapping[column] = null
        else if (typeof field === 'string') mapping[column] = field.trim()
        else throw new Error(`「${column}」列的字段需要是字段键（字符串）或不导入（null）`)
      }
      const notes = Array.isArray(args.notes) ? args.notes.filter((n: unknown) => typeof n === 'string') : []
      const defaultCategory = args.defaultCategory === undefined || args.defaultCategory === null || args.defaultCategory === '' ? undefined : String(args.defaultCategory).trim()
      const body = { headerRow: args.headerRow, mapping, notes, ...(defaultCategory === undefined ? {} : { defaultCategory }) }
      try {
        const res = await call('POST', `/api/context/imports/${id}/proposal`, body, exec.signal)
        return { batchId: id, mapping: res.mapping, defaultCategory: res.defaultCategory ?? null, summary: res.summary, proposal: res.proposal, text: proposalText(res) }
      } catch (error) {
        if (error instanceof ContextCallError && error.status === 400) throw new Error(`${error.message}。请按这句话修正后重新提交；不要原样重试。`)
        if (error instanceof ContextCallError && error.status === 404) return { batchId: id, found: false, text: `找不到编号为 ${id} 的导入批次（可能已被删除）。请让用户在导入窗口里重新上传表格。` }
        if (error instanceof ContextCallError && error.status === 409) return { batchId: id, alreadyApplied: true, text: `${error.message}。不需要再提交；请让用户回到导入窗口查看。` }
        throw error
      }
    },
  })

  // 构建后入口在 lib/，源码直接运行（测试）时在 src/host/：两种位置都找一下。
  const skillFile = [join(pluginRoot, 'skills'), join(pluginRoot, '..', 'skills')].map(dir => join(dir, 'yanxue-context-hub', 'SKILL.md')).find(file => existsSync(file))
  if (!skillFile) throw new Error('dsh-study-context-hub: 找不到技能文件 skills/yanxue-context-hub/SKILL.md')
  ctx.effect(() => (ctx as any).skills.register({
    name: 'yanxue-context-hub',
    description: '企业空间（企业自有资料）的用法：什么时候查企业经营档案、供应商资源库、方案参考库；先查后用，不编造价格和资质；引用参考方案写出处；报价只能经 study_planning_add_supplier_resource 进入预算；帮用户分析要导入的供应商表格时只提建议、导入由用户确认；利润目标不能压过安全。用户提到供应商、基地、报价、询价、往期方案、企业资质、企业规范、利润、导入表格时加载。',
    content: readFileSync(skillFile, 'utf8'),
    source: 'runtime',
  }))
}
