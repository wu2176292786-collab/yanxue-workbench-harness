# 企业业务上下文中心（Study Context Hub）V1 — 前后端契约

来源：`~/Downloads/Study-Context-Hub.md`（V1.0 P0 范围 + 最简企业档案）。本文件是三个并行开发者之间的**唯一约定**，改动须同步本文件。

## 0. 范围与铁律

- 后端：`study-mock/server/src/context/`（新模块），挂到 `app.ts`；存储双驱动（JSONL / PG 迁移 `015_context_hub.sql`），照搬 `planning/store.ts` 的模式。
- 前端：新插件 `plugins/study-context-hub`（Client：企业空间页面；Host：Agent 只读工具 + 技能）；`study-material-design` 改代理前缀/导航/项目空间入口卡片；`study-planning` 资源计调阶段接入企业库。
- **租户**：作用域 `scope` 只由服务端决定：`tenantIdOf(req)` → 否则 `AUTH_REQUIRED=true` 时 `user:<req.user.id>`（未登录 401）→ 否则 `'local'`（本机单用户开发池）。请求体/查询里的任何 tenantId 一律忽略。跨作用域访问一律 **404**（和不存在同一响应）。
- **Agent 只读**：请求头 `x-yx-actor: agent` 时，所有 `/api/context/*` 写操作返回 `403 user_only`。唯一例外是 `POST /api/context/imports/:batchId/proposal`（只给导入批次提「表头行 + 列对应」建议，不碰企业库；导入仍由用户确认）。Agent 读到的供应商**不含电话、地址**（`contact.phone`/`contact.address` 置 null，`contactRedacted: true`）；Agent 读到的导入批次**不含原表和原始单元格**（`sheet` 去掉、`raw` 为空），只给脱敏的结构预览 `GET /imports/:batchId/sheet`（连续 4 位以上的数字、10 位以上的编号隐去，长文本只留开头 8 个字）。界面（actor=user）可见完整联系方式。
- 金额：整数分（`amountMinor`），数量千分之一（与 planning 一致）；无价格 ≠ 0。
- 写操作：实体写入带 `expectedRevision`（新建时省略），对不上 `409 revision_conflict`；导入提交按 `batchId` 幂等（只能提交一次，重复提交返回首次结果 `replayed: true`）。
- 错误体统一 `{ error: code, message: 中文人话 }`（沿用 `HttpError`）。
- 不调用模型、不调用任何付费/外部服务。上传文件中的公式只取缓存值、不执行；超链接、宏忽略。

## 1. 数据模型（JSON 形状）

```ts
type PriceState = 'priced' | 'free' | 'zero_unverified' | 'pending_inquiry' | 'missing'
// priced: amountMinor>0；free: 明确免费，amountMinor=0；zero_unverified: 表里写了 0 但没说免费（预算按未核算）；
// pending_inquiry: 待询价；missing: 空白。只有 priced / free 进入预算单价，其余单价=null（未核算）。
type QuotePriceSource = 'reference' | 'estimate' | 'quote' | 'confirmed' | 'contract'   // 与 planning PRICE_SOURCES 子集同名
type BillingUnit = 'per_person' | 'per_person_day' | 'per_vehicle' | 'per_room_night' | 'per_session' | 'per_set' | 'per_day' | 'per_item'
// 中文：按人 / 按人天 / 按车 / 按间夜 / 按场次 / 按套 / 按天 / 按项
type Audience = 'student' | 'teacher' | 'group' | 'any'     // 学生价 / 教师价 / 团队价 / 通用
type Season = 'any' | 'peak' | 'off'                        // 不分 / 旺季 / 淡季

interface Supplier {
  supplierId: string            // 'sp_' + 随机
  name: string                  // ≤80，同作用域内 (name, category) 视为重复键
  category: string              // 内置键或自定义名（见 §1.1）
  region: string | null         // 所在地
  status: 'active' | 'paused' | 'blocked'   // 合作中 / 暂停 / 停用
  contact: { person: string | null; phone: string | null; address: string | null }
  contactRedacted?: boolean     // 仅 Agent 视图
  serviceRegions: string | null
  qualifications: { name: string; validUntil: string | null; verified: 'unverified' | 'verified' | 'expired' }[]
  commercial: { payment: string | null; prepay: string | null; cancellation: string | null }
  registry: { taxId: string | null; bankName: string | null; bankAccount: string | null; legalPerson: string | null; otherCode: string | null }  // 收款信息台账：仅企业成员可见，Agent 视图全 null
  purpose: string | null        // 用途/别称（如「北京地接」「教官团队」），Agent 可读，用于理解供应商角色
  discounts: string | null      // 教师免票、免餐、团体优惠、最低消费（文字）
  history: string | null        // 合作记录/服务评价（文字，V1）
  note: string | null
  revision: number
  createdAt: number; updatedAt: number
  source: { kind: 'manual' | 'import'; batchId: string | null }
}

interface SupplierService {
  serviceId: string             // 'sv_'
  supplierId: string
  name: string                  // 同供应商内重复键
  billingUnit: BillingUnit
  capacity: number | null       // 接待上限（人）
  capacityNote: string | null   // 如「100 人/场」
  durationMinutes: number | null
  ageGroups: ('primary' | 'junior' | 'senior' | 'other')[]
  note: string | null
  revision: number; createdAt: number; updatedAt: number
}

interface QuoteRevision {
  revision: number              // 从 1 递增；旧版本永不改写
  priceState: PriceState
  amountMinor: number | null    // priced/free 时有值
  priceSource: QuotePriceSource
  inquiredAt: string | null     // YYYY-MM-DD 询价时间
  validFrom: string | null
  validUntil: string | null
  status: 'pending' | 'confirmed' // 企业内部是否确认过这条报价（只有用户能设 confirmed）
  note: string | null
  createdAt: number
  createdBy: 'user' | 'import'
  batchId: string | null
}
interface SupplierQuote {
  quoteId: string               // 'qt_'，一条报价线（同 service+audience+season 唯一）
  serviceId: string; supplierId: string
  audience: Audience; season: Season
  current: QuoteRevision        // = revisions 最后一条
  revisions: QuoteRevision[]
  // 派生：
  expired: boolean              // current.validUntil < 今天（北京时间）
}
```

### 1.1 分类

内置：`base 研学基地, transport 交通用车, lodging 酒店住宿, catering 餐饮服务, course 课程资源, mentor 研学导师, insurance 保险服务, materials 物料印刷, venue 景区场馆, ground 地接旅行社, media 摄影摄像, other 其他供应商`。企业可加自定义分类：`category` 为 `custom:<名称>`（≤20 字）。
映射到策划 `ResourceCategory`：base/course→base, transport→transport, lodging→lodging, catering→catering, mentor→mentor, insurance→insurance, materials→materials, 其余→other。

## 2. HTTP 接口（后端 `/api/context/*`；浏览器经 `/study/api/context/*` 代理）

### 2.1 供应商
- `GET /api/context/categories` → `{ builtin: {key,label}[], custom: string[] }`
- `GET /api/context/suppliers?q=&category=&region=&status=&limit=50&offset=0` → `{ items: SupplierSummary[], total }`
  `SupplierSummary = Supplier & { serviceCount: number; quoteCount: number; expiredQuoteCount: number; missingPriceCount: number; regionDisplay: string | null }`
  `regionDisplay`：所在地填了就是原值，没填时从联系地址推出省市（直辖市取「×市」，省+市拼成「×省×市」），推不出为 `null`；供应商原始字段不被改写。
  `q` 覆盖：名称、所在地（含 regionDisplay）、服务区域、备注、联系人、电话、地址、类别名、各项服务名；`region` 过滤同样命中 regionDisplay 与服务区域。Agent 视图里 regionDisplay 同样可见（省市级粗粒度，region 字段本身对 Agent 可见）。
- `GET /api/context/suppliers/:id` → `{ supplier, services: (SupplierService & { quotes: SupplierQuote[] })[] }`
- `POST /api/context/suppliers` body `Partial<Supplier>`（name、category 必填）→ `{ supplier }`
- `PATCH /api/context/suppliers/:id` body `{ expectedRevision, ...fields }` → `{ supplier }`
- `DELETE /api/context/suppliers/:id?expectedRevision=n` → `{ ok: true }`（连带删除其服务和报价；已被项目快照引用的不影响项目快照）
- `POST /api/context/suppliers/batch-delete` body `{ items: [{ supplierId, expectedRevision }] }`（≤100 家）→ `{ results: [{ supplierId, outcome: 'deleted'|'skipped', reason? }], deleted, skipped }`；每家独立结算：版本对不上或已不存在的跳过并说明，其余按单个删除的同样规则连带删除服务和报价。
- `POST /api/context/suppliers/:id/services` body `Partial<SupplierService>` → `{ service }`
- `PATCH /api/context/services/:serviceId` `{ expectedRevision, ... }` → `{ service }`
- `DELETE /api/context/services/:serviceId?expectedRevision=n`
- `POST /api/context/services/:serviceId/quotes` body `{ audience, season, priceState?, amount?(元字符串/数字), priceSource, inquiredAt?, validFrom?, validUntil?, note? }` → 新建报价线 `{ quote }`（若同 audience+season 已存在则 409 `quote_exists`）
- `POST /api/context/quotes/:quoteId/revisions` body `{ expectedRevision(=current.revision), ...同上字段 }` → `{ quote }`（追加新版本，旧版本保留；新版本 status 默认 pending）
- `POST /api/context/quotes/:quoteId/confirm` `{ expectedRevision }` → 把 current 标 confirmed（user only）
- `GET /api/context/quotes/:quoteId/impact` → `{ quote, projects: { projectId, projectName, itemId, itemName, snapshotRevision, snapshotAmountMinor, currentAmountMinor, deltaMinor|null, quantityMilli, deltaTotalMinor|null, locked: boolean }[] }`
  locked = 该项目的资源计调阶段已确认，或成本项 priceSource ∈ confirmed/contract/actual（不会被自动改）。

### 2.2 Excel/CSV 导入
- `GET /api/context/imports/template` → 标准模板 `.xlsx`（content-disposition 附件，文件名「供应商导入模板.xlsx」），一行 = 供应商 + 服务 + 价格。列（顺序即模板顺序）：
  `供应商名称* | 类别* | 所在地 | 合作状态 | 联系人 | 电话 | 地址 | 服务区域 | 服务名称 | 计价单位 | 学生价 | 教师价 | 团队价 | 淡旺季 | 接待上限 | 时长(分钟) | 适用学段 | 价格来源 | 询价日期 | 有效期至 | 优惠政策 | 付款方式 | 取消政策 | 资质 | 资质有效期 | 备注`
  模板第 2 行为说明/示例行（标注「示例，导入时会跳过」）。
- `POST /api/context/imports`（multipart，字段 `file`，≤5MB，.xlsx/.csv；可选 `sheet`（表名）或 `sheetIndex`（第几张，从 1 开始）指定读哪张工作表）→ `ImportBatch`（status `previewed`）。第一行认不出「供应商名称」时**不拒绝**：`columns`/`mapping`/`rows` 为空，`sheet` 保留原表，等 Agent 或用户指定表头行；必填列（供应商名称、类别）没对应全、或疑似两级表头（`twoLevel`）时也保留 `sheet`。
  - CSV：UTF-8 / UTF-16 / GBK 自动识别，逗号 / 分号 / 制表符自动识别（批次 `csv` 字段记下实际用的）；两种编码都解不出才 400。
  - 不读进表：默认取第一张有内容的表；`sheets` 返回全部工作表和行数，多张表都有数据时 `notices` 说明当前读的是哪张。指定的表不存在 → 400 `sheet_not_found`。
  - 被拒绝时按原因给不同的中文说明（400）：0 字节 `empty_file`、锁文件（`~$`/`.~` 开头）`lock_file`、加密、.xls 改名、CSV 改名、压缩包里没有工作簿、文件不完整、.xlsx 改名 .csv。
  - 批次新增：`defaultCategory`（整批类别）、`twoLevel`、`sheets`、`tableNotes`、`notices`（= tableNotes + 整批类别/淡旺季提醒）；行新增：`adds`（`supplier`|`service`|`quote`|null，这一行会新增什么）、`numericColumns`/`errorColumns`/`formulaColumns`、`duplicate.categoryDiffers`。
  - 校验：映射到电话/银行账号/税号/其他编号的列如果是**按数字录入**的格子，15 位以上或科学计数法 → 错误（锁行）；7–10 位、疑似丢了首位 0 的座机 → 提醒。价格接受 `元／人`、`万`、`约/左右`、`面议/电询`（按待询价）、超过两位小数四舍五入（都带提醒），区间仍报错。日期接受 `YYYYMMDD`、带时间的日期、`月/日/年`（只在不歧义时），有歧义仍报错。所在地为空时从地址推出并提醒。供应商名称判重前规范化（去首尾空格、全角连字符转半角、合并中间空白）。
  - 默认决定：会新增服务或报价的重复行默认 `create`（不覆盖已有内容）；库里都已有的重复行默认 `skip`；同名但类别不同（`categoryDiffers`）默认 `skip`，`update` 落回 `skip`。
- `GET /api/context/imports/:batchId/sheet?from=1&rows=12` → `{ batchId, fileName, sheetName, columnCount, totalRows, rows: { rowNo, cells }[], stats: { letter, nonEmpty, maxLength, numeric }[], fields: { key, label, required }[], notice }`（已脱敏；`sheet` 不存在时 409 `import_analysis_closed`）
- `POST /api/context/imports/:batchId/proposal` body `{ headerRow: number, mapping?: Record<列字母, 字段键|null>, notes?: string[], defaultCategory?: string }` → 重算后的 `ImportBatch`。Agent 可调用。`mapping` 省略时按表头自动对应；给了就以它为准，没提到的列不导入；同一字段不能对应两列；表头行是空行 / 列字母或字段键不对 → 400 `invalid_context`；`sheet` 不存在 → 409；提交过 → 409。`defaultCategory` 接受内置类别键或 `custom:名称`。Agent 提的建议里，列名本身就是某个字段的列不能对应到别的字段（如「用途/别称」→ `serviceName`）→ 400。`headerRow` 正好是两级表头的子表头行时，子表头行里空着的列沿用分组行的列名。必填列都对应上后删除 `sheet`。
- `PATCH /api/context/imports/:batchId` body `{ mapping?: Record<列名, 字段键|null>, rowDecisions?: Record<rowNo, 'create'|'update'|'skip'>, defaultCategory?: string|null, rowEdits?: Record<rowNo, Record<列名, string>> }` → 重新校验后的 `ImportBatch`。`rowEdits` 是行内修改（用户手填的值不再受原表「数字/公式/错误值」标记影响）；行号或列名不存在、非字符串 → 400。
- `POST /api/context/imports/:batchId/commit` → `ImportBatch`（status `committed`，含 rowResults 最终结果）；重复提交 `replayed: true`。结果如实计数：真的建了供应商/服务/报价才记 `created`；只补了已有供应商的字段或追加了报价版本记 `updated`；什么都没变记 `skipped`（「和库里一样，没有变化」）。`result.quoteIds` 只含这批新建或追加了版本的报价。
- `POST /api/context/imports/:batchId/confirm-quotes` → `{ confirmed, already, moved }`：把这批导入的报价标为「已确认」（只能用户本人；Agent 403；批次未提交 409）。只动当前版本仍是这批导入写的、且待确认的报价；已确认的计入 `already`，导入后又改过价的计入 `moved`。
- `DELETE /api/context/imports/:batchId` → `{ ok: true }`：删除导入记录，不动已导入的供应商和报价（Agent 403；别的企业 404）。
- `GET /api/context/imports?limit=20` → 批次列表（不含 rows，带 `sheetPending`）；`GET /api/context/imports/:batchId` → 含 rows
- `GET /api/context/imports/:batchId/failures.csv` → 失败行 CSV（原列 + 「失败原因」列），用户修正后可重新导入

```ts
interface ImportBatch {
  batchId: string               // 'ib_'
  fileName: string; fileSize: number; sheetName: string | null
  status: 'previewed' | 'committed' | 'failed'
  operator: 'user'
  createdAt: number; committedAt: number | null
  columns: string[]             // 表头原文
  mapping: Record<string, string | null>   // 表头 → 字段键（见下），自动猜测，可改
  rows: ImportRow[]             // 最多 2000 行，超出 400
  summary: { total: number; valid: number; warnings: number; errors: number; duplicates: number; created: number; updated: number; skipped: number; failed: number }
  sheet?: { rows: { rowNo: number; cells: string[]; formulas: number[] }[] }   // 原表；仅在表头没定 / 必填列没对应全时保留，Agent 视图里没有
  proposal?: { headerRow: number; notes: string[]; proposedAt: number; by: 'agent' | 'user' }   // 最近一次生效的表头建议
  replayed?: boolean
}
interface ImportRow {
  rowNo: number                 // Excel 行号（从 1，含表头）
  raw: Record<string, string>
  parsed: { supplierName, category, serviceName, billingUnit, prices: { audience, priceState, amountMinor }[], ... } | null
  issues: { level: 'error' | 'warning'; field: string; message: string }[]
  duplicate: null | { kind: 'supplier' | 'service' | 'quote'; supplierId: string; serviceId?: string; quoteId?: string; confirmed: boolean }
  decision: 'create' | 'update' | 'skip'   // 默认：无重复 create；有重复 skip（禁止默认覆盖）
  result?: { outcome: 'created' | 'updated' | 'skipped' | 'failed'; message?: string; supplierId?: string; serviceId?: string; quoteIds?: string[] }
}
```
字段键：`supplierName category region status contactPerson phone address serviceRegions serviceName billingUnit priceStudent priceTeacher priceGroup season capacity duration ageGroups priceSource inquiredAt validUntil discounts payment cancellation qualification qualificationValidUntil note`。
校验规则：价格单元格「免费」→ free；数字 >0 → priced；`0` → zero_unverified + warning「写的是 0，没有说明免费，预算里按未核算处理」；「待询价/询价中」→ pending_inquiry；空 → missing；其它文本 → error「价格看不懂」。公式单元格取缓存值并加 warning「这一格是公式，只读取了表里保存的结果」。update 只会给报价**追加新版本**；对应报价当前版本 confirmed 时，update 还会在结果里注明「原确认价保留为历史版本，新价格待确认」。

### 2.3 方案参考库
- `POST /api/context/references`（multipart：`file` ≤20MB；可选 `title`、`tags`（逗号分隔）、`docType`）→ `{ document }`
  支持全文索引：.docx / .pdf / .md / .txt；其它（ppt/pptx/xlsx/图片）仅存档，`indexStatus: 'unsupported'`（界面说「已保存，暂不支持搜索这种格式」）。
- `GET /api/context/references?q=&tag=&limit=&offset=` → `{ items: ReferenceDocument[], total }`
- `GET /api/context/references/:id` → `{ document, chunks: { chunkId, locator, text }[] }`
- `PATCH /api/context/references/:id` `{ expectedRevision, title?, tags?, docType?, meta? , confirmed? }`
- `DELETE /api/context/references/:id?expectedRevision=n` → 同时删除原文文件与索引
- `GET /api/context/references/:id/file` → 原文下载
- `GET /api/context/references/search?q=&limit=8` → `{ query, hits: { documentId, title, version, chunkId, locator, snippet, score }[] }`（全文检索：中文按二元组 + 英文/数字按词；snippet ≤240 字，命中词前后截取）

```ts
interface ReferenceDocument {
  documentId: string            // 'rd_'
  title: string; fileName: string; fileType: string; fileSize: number
  docType: 'proposal' | 'course' | 'handbook' | 'budget' | 'bid' | 'review' | 'other' | null
  tags: string[]                // ≤20 个，每个 ≤20 字
  meta: { stage?: string; region?: string; days?: number; scale?: number; courseType?: string; version?: string }
  indexStatus: 'indexed' | 'unsupported' | 'failed'
  indexError: string | null
  chunkCount: number
  confirmed: boolean            // 用户已核对分类与标签
  revision: number; createdAt: number; updatedAt: number
}
```
locator：pdf 为「第 N 页」（若提取器给不出页码则「第 N 段」），docx/md/txt 为「第 N 段」。

### 2.4 企业经营档案
- `GET /api/context/profile` → `{ profile }`（不存在时返回 revision 0 的空档案）
- `PUT /api/context/profile` `{ expectedRevision, ...fields }` → `{ profile }`

```ts
interface EnterpriseProfile {
  revision: number; updatedAt: number | null
  companyName: string | null
  businessScope: string | null; serviceRegions: string | null; strengths: string | null
  qualifications: string | null; brand: { colors: string | null; fonts: string | null; logoNote: string | null }
  serviceStandards: string | null
  marginTargetPercent: number | null     // 经营偏好，0–90
  quoteRules: string | null; docFormatRules: string | null
  policies: { policyId: string; title: string; content: string; kind: 'preference' | 'hard_rule'; source: string | null; version: string | null; verifiedAt: string | null }[]
}
```
说明文案（界面与工具都要带）：利润目标是经营偏好，不能覆盖安全、合同、法规与平台规则。

### 2.5 概览（项目空间入口卡片）
- `GET /api/context/overview` → `{ suppliers: { count, updatedAt|null, expiredQuotes, missingPrices }, references: { count, indexed, updatedAt|null }, profile: { revision, filledFields, totalFields, updatedAt|null } }`
- **时间戳**：本契约里所有 `createdAt` / `updatedAt` / `committedAt` 等数字时间字段一律是**毫秒**级 Unix 时间（`Date.now()` 口径）；`YYYY-MM-DD` 字符串字段（validFrom/validUntil/inquiredAt 等）是北京时间日期。
- **入口卡片 → 企业空间页面**（前端约定，集成方补充）：项目空间入口卡片在打开主区页面 `study-context` 之前，可写 sessionStorage：
  - `yx:context-tab` = `suppliers | references | profile`：默认标签；
  - `yx:context-action` = `import-suppliers`（直接打开供应商导入流程）| `upload-reference`（直接打开参考资料上传对话框）。动作隐含对应标签，与 `yx:context-tab` 同时存在时以动作为准。
  页面读取后立即删除这两个键；值不合法时忽略。页面已打开时，窗口重新获得焦点会再读一次。

### 2.6 策划工作台联动（挂在 planning 路由下）
- `POST /api/projects/:id/planning/hub-select` body `{ expectedRevision, serviceId, quoteId?: string|null, quantity: number|string, idempotencyKey? }`
  服务端从企业库读 service/supplier/quote（同作用域，否则 404），在策划文档中新增一条 `ResourceSelection`（category 按 §1.1 映射，name=服务名，provider=供应商名，capacity=接待上限文字，availability='unknown'，evidenceRef=`企业供应商库`）和一条 `BudgetItem`（unit=计价单位中文，quantity 按传入，unitPriceMinor：quote.current priced/free → amountMinor，否则 null；priceSource 取 quote.current.priceSource，无报价时 'estimate'；validUntil 取报价有效期）。两者都带：
  ```ts
  hubRef?: { supplierId, serviceId, quoteId: string | null, quoteRevision: number | null,
             snapshot: { supplierName, serviceName, billingUnit, priceState, amountMinor, priceSource, validUntil, status, takenAt } }
  ```
  （只加在 BudgetItem 上；ResourceSelection 加 `hubRef?: { supplierId, serviceId }`）。Agent 也可以调用（它是服务端从权威库取值，不是模型报价），但 availability 永远 unknown。走 planning 现有 `mutate` 外壳（版本、幂等、事件）。
- `GET /api/projects/:id/planning/hub-status` → `{ items: { itemId, quoteId, snapshotRevision, currentRevision|null, snapshotAmountMinor, currentAmountMinor|null, changed: boolean, expired: boolean, removed: boolean, locked: boolean }[] }`
- `POST /api/projects/:id/planning/hub-refresh` `{ expectedRevision, itemId, idempotencyKey? }` → 用最新报价更新该成本项与快照；**user only**；locked（阶段已确认或价格来源 confirmed/contract/actual）时 409 `snapshot_locked`「这一项已确认，不会自动改价；如需改价请先重新打开资源计调阶段」。
- planning 质量门（quality.ts）新增确定性检查：成本项快照已过期 → warning；企业库报价已有新版本 → warning。

## 3. Agent 工具（`plugins/study-context-hub` Host，只读 + 两个经后端规则的写）

| 工具 | 调用 |
|---|---|
| `study_list_suppliers` {q?, category?, region?, limit?} | GET suppliers（带 `x-yx-actor: agent`） |
| `study_get_supplier_details` {supplierId} | GET suppliers/:id |
| `study_list_supplier_services` {supplierId} | GET suppliers/:id → services |
| `study_get_supplier_quotes` {supplierId, serviceId} | GET suppliers/:supplierId，取其中 serviceId 的报价，含有效期/过期/价格状态/来源/历史版本（**前端偏离**：契约没有按服务查询的接口，所以 Host 工具多要一个 supplierId；后端不用改）|
| `study_match_suppliers` {category?, region?, headcount?, ageGroup?, limit?} | GET `/api/context/match?...` → 后端确定性过滤：分类、地区包含、capacity ≥ headcount（null 记「容量未登记」）、学段；返回每项不满足/未知原因，没给条件的维度是 `not_checked` |
| `study_search_reference_plans` {query} | GET references/search |
| `study_get_reference_plan` {documentId, chunkIds?} | GET references/:id（最多返回 12 段） |
| `study_get_enterprise_profile` {} | GET profile |
| `study_planning_add_supplier_resource` {projectId, expectedRevision, serviceId, quoteId?, quantity} | POST planning/hub-select |
| `study_check_dependencies` {projectId} | GET planning/hub-status |
| `study_import_sheet` {batchId, fromRow?, rows?} | GET imports/:batchId/sheet（脱敏结构预览） |
| `study_import_propose_mapping` {batchId, headerRow, mapping, notes?, defaultCategory?} | POST imports/:batchId/proposal（只提建议，导入由用户确认）；表里没有类别列时用 `defaultCategory` 建议整批类别 |

后端补一条：`GET /api/context/match?category=&region=&headcount=&ageGroup=&limit=` → `{ items: { supplier, service, quotes, fit: { capacity: 'ok'|'insufficient'|'unknown'|'not_checked', region: 'ok'|'unknown'|'mismatch'|'not_checked', ageGroup: 'ok'|'unknown'|'mismatch'|'not_checked' } }[], total, suppliersWithoutServices, notice }`。`not_checked` = 没给这个筛选条件（不是满足）；`suppliersWithoutServices` = 没有登记服务、没参与匹配的供应商家数。

策划端（`PATCH /api/projects/:id/planning`）的资源和成本类别除了自己的 8 个键，也接受供应商库的类别键：`course`→`base`，`venue`/`ground`/`media`/`custom:*`→`other`；不认识的键仍然 400。
所有工具输出都附一句：「企业库登记的容量和报价不代表活动日期有档期，也不代表已询价/已预订。」工具不得编造供应商、价格、资质；查不到就如实说查不到。
预算计算继续用 planning 已有能力（`study_planning_update` 写成本项后后端算），不新增预算工具。
