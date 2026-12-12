/**
 * 企业空间数据层：同源请求 `/study/api/context/*`（dsh-study-material-design 代理给研学数据后端）。
 * 身份和企业归属由服务端决定，前端不传任何企业或用户编号。
 */

export const BASE = '/study/api/context'

export class CtxError extends Error {
  readonly status: number
  readonly code: string
  constructor(status: number, code: string, message: string) {
    super(message)
    this.status = status
    this.code = code
  }
}

export const CONFLICT_TEXT = '数据已被更新，请刷新后再改'

export function isConflict(error: unknown): boolean {
  return error instanceof CtxError && error.status === 409 && (error.code === 'revision_conflict' || error.code === 'conflict')
}

/** 把错误换成给运营人员看的话：优先用后端的中文说明。 */
export function errText(error: unknown): string {
  if (isConflict(error)) return CONFLICT_TEXT
  if (error instanceof CtxError) return error.message
  return error instanceof Error ? error.message : '出了点问题，请稍后再试'
}

function fallbackMessage(status: number): string {
  if (status === 401) return '登录已失效，请重新登录后再试'
  if (status === 403) return '你没有权限进行这项操作，请联系管理员'
  if (status === 404) return '没有找到这条内容，可能已被删除'
  if (status === 409) return CONFLICT_TEXT
  if (status === 413) return '文件太大，无法上传'
  if (status >= 500) return '企业空间服务暂时不可用，请稍后再试'
  return `操作没有成功（${status}）`
}

export async function request<T>(method: string, path: string, body?: unknown): Promise<T> {
  let response: Response
  const isForm = typeof FormData !== 'undefined' && body instanceof FormData
  try {
    response = await fetch(`${BASE}/${path}`, {
      method,
      headers: body === undefined || isForm ? {} : { 'content-type': 'application/json' },
      body: body === undefined ? undefined : isForm ? (body as FormData) : JSON.stringify(body),
      credentials: 'same-origin',
    })
  } catch {
    throw new CtxError(0, 'network', '网络连接中断，请检查网络后重试')
  }
  const json = (await response.json().catch(() => null)) as Record<string, unknown> | null
  if (!response.ok || json === null) {
    throw new CtxError(response.status, String(json?.error ?? 'error'), String(json?.message ?? fallbackMessage(response.ok ? 502 : response.status)))
  }
  return json as T
}

function qs(params: Record<string, unknown>): string {
  const sp = new URLSearchParams()
  for (const [k, v] of Object.entries(params)) if (v !== undefined && v !== null && v !== '') sp.set(k, String(v))
  const s = sp.toString()
  return s ? `?${s}` : ''
}
const id = encodeURIComponent

// ── 契约类型（docs/context-hub/CONTRACT.md §1） ──────────────────────

export type PriceState = 'priced' | 'free' | 'zero_unverified' | 'pending_inquiry' | 'missing'
export type QuotePriceSource = 'reference' | 'estimate' | 'quote' | 'confirmed' | 'contract'
export type BillingUnit = 'per_person' | 'per_person_day' | 'per_vehicle' | 'per_vehicle_day' | 'per_trip' | 'per_table' | 'per_room_night' | 'per_session' | 'per_set' | 'per_day' | 'per_item'
export type Audience = 'student' | 'teacher' | 'group' | 'any'
export type Season = 'any' | 'peak' | 'off'

export interface Qualification { name: string; validUntil: string | null; verified: 'unverified' | 'verified' | 'expired' }
export interface Supplier {
  supplierId: string; name: string; category: string; region: string | null; status: 'active' | 'paused' | 'blocked'
  contact: { person: string | null; phone: string | null; address: string | null }
  serviceRegions: string | null; qualifications: Qualification[]
  /** 收款信息台账：只有企业成员能看，Agent 视图里全是 null。老数据可能还没有这个字段。 */
  registry?: { taxId: string | null; bankName: string | null; bankAccount: string | null; legalPerson: string | null; otherCode: string | null } | null
  /** 这家供应商是干什么用的（导入表格里的「用途/别称」）。 */
  purpose?: string | null
  commercial: { payment: string | null; prepay: string | null; cancellation: string | null }
  discounts: string | null; history: string | null; note: string | null
  revision: number; createdAt: number; updatedAt: number
  source: { kind: 'manual' | 'import'; batchId: string | null }
}
export interface SupplierSummary extends Supplier {
  serviceCount: number; quoteCount: number; expiredQuoteCount: number; missingPriceCount: number
  /** 后端算好的展示用所在地：填了所在地就是原值，没填就从地址里推出省市。后端没返回时前端用 deriveRegion 兜底。 */
  regionDisplay?: string | null
}
export interface SupplierService {
  serviceId: string; supplierId: string; name: string; billingUnit: BillingUnit
  capacity: number | null; capacityNote: string | null; durationMinutes: number | null
  ageGroups: ('primary' | 'junior' | 'senior' | 'other')[]; note: string | null
  revision: number; createdAt: number; updatedAt: number
}
export interface QuoteRevision {
  revision: number; priceState: PriceState; amountMinor: number | null; priceSource: QuotePriceSource
  inquiredAt: string | null; validFrom: string | null; validUntil: string | null
  status: 'pending' | 'confirmed'; note: string | null; createdAt: number; createdBy: 'user' | 'import'; batchId: string | null
}
export interface SupplierQuote {
  quoteId: string; serviceId: string; supplierId: string; audience: Audience; season: Season
  current: QuoteRevision; revisions: QuoteRevision[]; expired: boolean
}
export type ServiceWithQuotes = SupplierService & { quotes: SupplierQuote[] }
export interface SupplierDetail { supplier: Supplier; services: ServiceWithQuotes[] }
export interface QuoteImpact {
  quote: SupplierQuote
  projects: { projectId: string; projectName: string; itemId: string; itemName: string; snapshotRevision: number; snapshotAmountMinor: number | null; currentAmountMinor: number | null; deltaMinor: number | null; quantityMilli: number; deltaTotalMinor: number | null; locked: boolean }[]
}

export interface ImportRow {
  rowNo: number
  raw: Record<string, string>
  /** 这一行会新增什么：供应商 / 服务 / 报价；库里都已有（或有错误）时是 null。 */
  adds?: 'supplier' | 'service' | 'quote' | null
  /** 按数字录入的列：银行账号、税号、座机只有按文本存才保得住，这些列会被重点检查。 */
  numericColumns?: string[]
  /** 值是错误值（#N/A 等）的列。 */
  errorColumns?: string[]
  /** 公式列（只读取表里保存的结果）。 */
  formulaColumns?: string[]
  parsed: { supplierName?: string; category?: string; serviceName?: string; billingUnit?: string; prices?: { audience: string; priceState: PriceState; amountMinor: number | null }[]; [k: string]: unknown } | null
  issues: { level: 'error' | 'warning'; field: string; message: string }[]
  duplicate: null | { kind: 'supplier' | 'service' | 'quote'; supplierId: string; serviceId?: string; quoteId?: string; confirmed: boolean; categoryDiffers?: boolean }
  decision: 'create' | 'update' | 'skip'
  result?: { outcome: 'created' | 'updated' | 'skipped' | 'failed'; message?: string; supplierId?: string; serviceId?: string; quoteIds?: string[] }
}
export interface ImportBatch {
  batchId: string; fileName: string; fileSize: number; sheetName: string | null
  status: 'previewed' | 'committed' | 'failed'; operator: 'user'
  createdAt: number; committedAt: number | null
  columns: string[]; mapping: Record<string, string | null>; rows?: ImportRow[]
  summary: { total: number; valid: number; warnings: number; errors: number; duplicates: number; created: number; updated: number; skipped: number; failed: number }
  /** 原表还在：表头还没定，或必填列没对应全。可以让 Agent 分析，也可以自己指定表头行。 */
  sheet?: { rows: { rowNo: number; cells: string[]; formulas?: number[] }[] }
  /** 最近一次生效的表头建议（Agent 或用户给的）。 */
  proposal?: { headerRow: number; notes: string[]; proposedAt: number; by: 'agent' | 'user' }
  replayed?: boolean
  /** 表里没有类别列（或类别列为空）时，整批统一归入的类别（内置键或 custom:名称）。 */
  defaultCategory?: string | null
  /** 疑似两级表头：分组行和子表头行的行号。 */
  twoLevel?: { headerRow: number; subRow: number } | null
  /** 文件里的工作表清单和各表行数（CSV 只有一张）。 */
  sheets?: { name: string | null; rows: number }[]
  /** 和具体某一行无关的提醒：重名列、两级表头、分隔符、编码、整批类别等。 */
  notices?: string[]
  /** CSV 实际用的分隔符和编码。 */
  csv?: { delimiter: ',' | ';' | '\t'; encoding: 'utf-8' | 'utf-16' | 'gbk' }
  /** 列表里：原表还在，表头或必填列还没确认。 */
  sheetPending?: boolean
}

export interface ReferenceDocument {
  documentId: string; title: string; fileName: string; fileType: string; fileSize: number
  docType: 'proposal' | 'course' | 'handbook' | 'budget' | 'bid' | 'review' | 'other' | null
  tags: string[]
  meta: { stage?: string; region?: string; days?: number; scale?: number; courseType?: string; version?: string }
  indexStatus: 'indexed' | 'unsupported' | 'failed'; indexError: string | null; chunkCount: number
  confirmed: boolean; revision: number; createdAt: number; updatedAt: number
}
export interface SearchHit { documentId: string; title: string; version: string | null; chunkId: string; locator: string; snippet: string; score: number }

export interface Policy { policyId: string; title: string; content: string; kind: 'preference' | 'hard_rule'; source: string | null; version: string | null; verifiedAt: string | null }
export interface EnterpriseProfile {
  revision: number; updatedAt: number | null
  companyName: string | null; businessScope: string | null; serviceRegions: string | null; strengths: string | null
  qualifications: string | null; brand: { colors: string | null; fonts: string | null; logoNote: string | null }
  serviceStandards: string | null; marginTargetPercent: number | null; quoteRules: string | null; docFormatRules: string | null
  policies: Policy[]
}
export interface Overview {
  suppliers: { count: number; updatedAt: number | null; expiredQuotes: number; missingPrices: number }
  references: { count: number; indexed: number; updatedAt: number | null }
  profile: { revision: number; filledFields: number; totalFields: number; updatedAt: number | null }
}

export interface QuoteInput {
  audience?: Audience; season?: Season; priceState?: PriceState; amount?: string
  priceSource: QuotePriceSource; inquiredAt?: string | null; validFrom?: string | null; validUntil?: string | null; note?: string | null
}

/** 导入批次列表的返回形状契约里没写死，这里兼容 `{ items }`、`{ batches }` 和直接数组。 */
function batchList(res: unknown): ImportBatch[] {
  if (Array.isArray(res)) return res as ImportBatch[]
  const r = res as { items?: ImportBatch[]; batches?: ImportBatch[] }
  return r.items ?? r.batches ?? []
}

export const ctxApi = {
  overview: () => request<Overview>('GET', 'overview'),
  categories: () => request<{ builtin: { key: string; label: string }[]; custom: string[] }>('GET', 'categories'),

  suppliers: (p: { q?: string; category?: string; region?: string; status?: string; limit?: number; offset?: number }) =>
    request<{ items: SupplierSummary[]; total: number }>('GET', `suppliers${qs(p)}`),
  supplier: (supplierId: string) => request<SupplierDetail>('GET', `suppliers/${id(supplierId)}`),
  createSupplier: (body: Partial<Supplier>) => request<{ supplier: Supplier }>('POST', 'suppliers', body),
  patchSupplier: (supplierId: string, body: Record<string, unknown>) => request<{ supplier: Supplier }>('PATCH', `suppliers/${id(supplierId)}`, body),
  deleteSupplier: (supplierId: string, expectedRevision: number) => request<{ ok: true }>('DELETE', `suppliers/${id(supplierId)}${qs({ expectedRevision })}`),
  /** 批量删除：每家独立结算，版本不对或已不存在的会跳过并在结果里说明。 */
  batchDeleteSuppliers: (items: { supplierId: string; expectedRevision: number }[]) =>
    request<{ results: { supplierId: string; outcome: 'deleted' | 'skipped'; reason?: string }[]; deleted: number; skipped: number }>('POST', 'suppliers/batch-delete', { items }),

  createService: (supplierId: string, body: Partial<SupplierService>) => request<{ service: SupplierService }>('POST', `suppliers/${id(supplierId)}/services`, body),
  patchService: (serviceId: string, body: Record<string, unknown>) => request<{ service: SupplierService }>('PATCH', `services/${id(serviceId)}`, body),
  deleteService: (serviceId: string, expectedRevision: number) => request<{ ok: true }>('DELETE', `services/${id(serviceId)}${qs({ expectedRevision })}`),

  createQuote: (serviceId: string, body: QuoteInput) => request<{ quote: SupplierQuote }>('POST', `services/${id(serviceId)}/quotes`, body),
  reviseQuote: (quoteId: string, body: QuoteInput & { expectedRevision: number }) => request<{ quote: SupplierQuote }>('POST', `quotes/${id(quoteId)}/revisions`, body),
  confirmQuote: (quoteId: string, expectedRevision: number) => request<{ quote: SupplierQuote }>('POST', `quotes/${id(quoteId)}/confirm`, { expectedRevision }),
  quoteImpact: (quoteId: string) => request<QuoteImpact>('GET', `quotes/${id(quoteId)}/impact`),

  templateUrl: `${BASE}/imports/template`,
  /** 上传表格；多工作表时可以指定读哪一张（按表名或第几张，从 1 开始）。 */
  uploadImport: (file: File, sheet?: { name?: string | null; index?: number }) => {
    const form = new FormData()
    form.append('file', file)
    if (sheet?.name) form.append('sheet', sheet.name)
    else if (sheet?.index) form.append('sheetIndex', String(sheet.index))
    return request<ImportBatch>('POST', 'imports', form)
  },
  patchImport: (batchId: string, body: {
    mapping?: Record<string, string | null>
    rowDecisions?: Record<string, 'create' | 'update' | 'skip'>
    /** 整批统一归入的类别；空串或 null 表示取消。 */
    defaultCategory?: string | null
    /** 行内修改：行号 → { 表格列名: 新值 }。 */
    rowEdits?: Record<string, Record<string, string>>
  }) => request<ImportBatch>('PATCH', `imports/${id(batchId)}`, body),
  /** 指定表头行（可不带对应关系，由系统按表头自动对应）。 */
  proposeImport: (batchId: string, body: { headerRow: number; mapping?: Record<string, string | null>; notes?: string[]; defaultCategory?: string | null }) => request<ImportBatch>('POST', `imports/${id(batchId)}/proposal`, body),
  commitImport: (batchId: string) => request<ImportBatch>('POST', `imports/${id(batchId)}/commit`, {}),
  /** 删除一条导入记录（只是记录，不动已经导入的供应商和报价）。 */
  deleteImport: (batchId: string) => request<{ ok: true }>('DELETE', `imports/${id(batchId)}`),
  /** 把这批导入的报价标为「已确认」；导入之后又改过价的不会动。 */
  confirmImportedQuotes: (batchId: string) => request<{ confirmed: number; already: number; moved: number }>('POST', `imports/${id(batchId)}/confirm-quotes`, {}),
  imports: async () => batchList(await request<unknown>('GET', 'imports?limit=20')),
  importBatch: (batchId: string) => request<ImportBatch>('GET', `imports/${id(batchId)}`),
  failuresUrl: (batchId: string) => `${BASE}/imports/${id(batchId)}/failures.csv`,

  uploadReference: (file: File, fields: { title?: string; tags?: string; docType?: string }) => {
    const form = new FormData()
    form.append('file', file)
    for (const [k, v] of Object.entries(fields)) if (v) form.append(k, v)
    return request<{ document: ReferenceDocument }>('POST', 'references', form)
  },
  references: (p: { q?: string; tag?: string; limit?: number; offset?: number }) => request<{ items: ReferenceDocument[]; total: number }>('GET', `references${qs(p)}`),
  reference: (documentId: string) => request<{ document: ReferenceDocument; chunks: { chunkId: string; locator: string; text: string }[] }>('GET', `references/${id(documentId)}`),
  patchReference: (documentId: string, body: Record<string, unknown>) => request<{ document: ReferenceDocument }>('PATCH', `references/${id(documentId)}`, body),
  deleteReference: (documentId: string, expectedRevision: number) => request<{ ok: true }>('DELETE', `references/${id(documentId)}${qs({ expectedRevision })}`),
  referenceFileUrl: (documentId: string) => `${BASE}/references/${id(documentId)}/file`,
  search: (q: string, limit = 8) => request<{ query: string; hits: SearchHit[] }>('GET', `references/search${qs({ q, limit })}`),

  profile: () => request<{ profile: EnterpriseProfile }>('GET', 'profile'),
  putProfile: (body: Record<string, unknown>) => request<{ profile: EnterpriseProfile }>('PUT', 'profile', body),
}
