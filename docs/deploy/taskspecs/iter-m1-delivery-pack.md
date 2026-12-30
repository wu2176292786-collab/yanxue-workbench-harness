# ITER-M1 可导出的研学交付文件包

- 任务 ID：`iter-m1-delivery-pack`
- 分支：`task/iter-m1-delivery-pack`
- 来源：《研学实践宝迭代开发清单》M1；评估 §P0-5（对外材料文件缺失）
- 基准：`main` ddb22bfe（2026-12-30，ITER-M0 与 ITER-M3 已合入；原基准 89519d3a）
- 依赖：M0（模板合规与隐私边界、异步导出与审计基线）——已合入 `main`；M3 的「可导出文件」提示可只读复用，不改其逻辑
- 状态：实施计划已定（2026-12-30），开发中

## 目标

复用现有 DOCX/PDF/ZIP 渲染能力，把机构高频手工文件模板化，支持单份导出与整包 ZIP，让机构能直接把材料发给学校、家长和带队老师。

## 变更范围

- 后端：`backend/study/src/planning/export.ts`、`planning/routes.ts`、`planning/handbook-files.ts`、`planning/handbook-store.ts`；模板注册与生成记录。
- 渲染：复用 `services/handbook-render` 与 `plugins/study-manual` 管线。
- 前端：`plugins/study-planning/src/client/stages/Delivery.tsx` 或新增“交付文件”区域。
- 不改：对外报价单（属 M2）、名单合规规则（属 M0）。

## 第一批模板（数据依赖简单、频次高）

- [ ] 家长告知书
- [ ] 家长同意书 / 活动回执
- [ ] 行前准备清单
- [ ] 学生携带物品清单
- [ ] 集合与接送安排通知
- [ ] 紧急联系卡
- [ ] 带队老师流程表
- [ ] 出发 / 到达 / 返程点名表
- [ ] 乘车分组与座位表
- [ ] 餐桌分组表
- [ ] 住宿分配表
- [ ] 学生分组表
- [ ] 应急处理流程卡
- [ ] 保险信息汇总表

无真实名单时，乘车、餐桌、住宿、分组、点名表必须能生成**空白可打印模板**。

## 数据与功能任务

- [ ] 模板注册表：模板编码、名称、适用场景、版本、所需字段、渲染器、是否需要名单。
- [ ] 生成文件记录表：项目、模板、数据版本、格式、生成人、文件地址、校验状态。
- [ ] 从项目需求、行程、预算、教师信息自动填充基础字段。
- [ ] 缺失字段使用占位符（如 `【待补充：集合地点】`），禁止编造联系人、电话、车牌、保险单号。
- [ ] 支持单份导出与“交付文件包 ZIP”。
- [ ] 页面提供明确入口，不依赖对话口令。
- [ ] 模板支持机构自定义页眉、Logo、联系方式与常用条款。
- [ ] 家长版材料默认禁止包含内部成本、供应商名称、毛利与教师内部备注。

## 可选名单导入（客户明确要求时再做）

- [ ] CSV/Excel 导入姓名、性别、班级、家长联系方式等必要字段。
- [ ] 导入预览、错误行提示、重复姓名确认、模板下载。
- [ ] 不导入详细病史、身份证号等非必要信息。
- [ ] 特殊照护仅保存带队必需最小说明，限制带队老师角色可见。
- [ ] 名单保留期限与项目结束后的归档/删除策略。

## 验收行为

1. 一个已填基础信息的项目，一次操作可生成至少 8 类常用文件。
2. 缺失字段有明确占位，不出现编造信息。
3. ZIP 内文件命名清晰（项目名、版本、日期、文件类型）。
4. 家长版文件不泄露内部成本与供应商信息。

## 验证命令

```sh
node scripts/review-scope.mjs ddb22bfe
node scripts/check.mjs --changed ddb22bfe
```

导出样例需在 Word、WPS 与打印场景人工验收。

## 剩余事项与风险

- 未成年人名单涉及隐私合规，未完成 M0 前只做空白模板。
- 模板数量多、格式细节碎，建议先做 8 类再扩展。
- 渲染依赖与字体在不同环境可能差异，需在预发验证。

## 实施计划（2026-12-30）

### 范围与不做

- 做：模板注册表、生成记录、字段装配与占位符、DOCX 渲染、家长/带队/校方三视角字段过滤、单份导出与整包 ZIP、前端显式入口、接入 M0 的审计与异步导出骨架、Feature Flag 灰度。
- 不做：名单导入（未成年人隐私口径未确认，只做空白可打印模板）、对外报价（属 M2）、PDF 与批量印刷（属 M5）、机构 Logo 上传（需文件存储链路，延后）。
- 渲染依赖：`docx` 8.5.0 与 `jszip` 3.10.1 已在 `backend/study` 依赖内，不新增依赖；PDF 转换走 `services/handbook-render`（LibreOffice），本迭代不接。

### 子任务拆分（按依赖顺序）

- **S1 模板注册表** `planning/delivery-templates.ts`：模板编码、名称、适用场景、版本、所需字段、渲染器标识、是否需要名单、面向角色（parent / teacher / school）。纯数据 + 类型，新增模板只改这张表。
- **S2 字段装配与占位符** `planning/delivery-fields.ts`：从 `doc.requirements`、`doc.itinerary`、`doc.resources` 提取可用字段；缺失一律写 `【待补充：字段名】`。硬约束：不得编造联系人、电话、车牌、保险单号、集合地点；无来源即占位；特殊照护只取带队必需的最小说明。
- **S3 渲染器** `planning/delivery-render.ts`：复用 `export.ts` 的 `markdownToDocx`、中文字体常量（正文宋体、标题黑体）与页眉页脚页码；每个模板一个纯函数 `render(fields, meta) → Buffer`。表格类模板在无名单时输出**空白可打印表格**（固定表头 + 空行 + 填写栏）。
- **S4 角色过滤与隐私** `planning/delivery-audience.ts`：家长版字段白名单；默认禁止内部成本、供应商名称、毛利与教师内部备注（`budgetItems`、供应商名、内部审核结论一律不进家长版）。必须有"家长版不含内部成本与供应商"的单测。
- **S5 生成记录与导出路由** `planning/delivery-files.ts`：生成记录（项目、模板编码、模板版本、数据版本、格式、生成人、文件地址/摘要、校验状态），先沿用 M0 的进程内存储 + 接口留缝，持久化随 M5。路由：模板清单 `GET /api/projects/:id/planning/delivery/templates`、单份 `GET .../delivery/:template`（docx）、整包 `GET .../delivery/pack.zip`；ZIP 内文件命名含项目名、版本、日期、文件类型。同步导出参考现有 `/planning/export/:file` 与 `recordExport`。
- **S6 接入 M0 骨架**：`src/features.ts` 登记 `deliveryPack`（stage M1，默认关闭，按租户灰度）；每次生成/导出调用 `planning/audit.ts` 的 `AuditStore.record({ projectId, tenantId, actor, artifactType, dataRevision, templateVersion, exported })`（受 `exportAudit` 控制）；整包导出在 `asyncExport` 开启时走 `planning/export-jobs.ts`（需扩展 `ExportJobKind` 增加 delivery 类型），关闭时回落同步，沿用"未 done 不暴露下载地址"的半写入防护。
- **S7 前端入口** `plugins/study-planning/src/client/stages/Delivery.tsx`：新增"交付文件"区块——模板清单（按角色分组）、单份下载、一键打包、缺失字段占位提示；不依赖对话口令；开关关闭时不渲染。优先在现有阶段页内实现，不新增导航。
- **S8 测试与验收**：单测覆盖占位符不编造、家长版隐私、空白表格、ZIP 命名与清单、审计登记、flag 关闭行为、模板注册表完整性；导出样例在 Word / WPS / 打印场景人工验收（本机缺字体或 LibreOffice 时如实标注未验证）。

### 第一批模板与优先级

- **第一批（9 类，满足"一次操作至少 8 类"）**：家长告知书、家长同意书/活动回执、行前准备清单、学生携带物品清单、集合与接送安排通知、紧急联系卡、应急处理流程卡、带队老师流程表，外加**点名表**作为空白可打印表格的样板。
- **第二批（同一框架追加）**：乘车分组与座位表、餐桌分组表、住宿分配表、学生分组表、保险信息汇总表。

### 机构自定义

- 第一批支持页眉文字、机构名称与联系方式（取企业档案，缺失即占位）以及常用条款占位（标注"待法务确认"，不写死法律条款）。
- Logo 上传延后。

### 验收行为（补充）

5. 无名单时表格类模板可打印，且不含任何学生个人信息。
6. `deliveryPack` 关闭时接口 503 或回落同步导出，前端不出现入口。
7. 每次导出在审计记录里能查到模板版本与数据版本。

### 验证命令（基准 `main` ddb22bfe）

```sh
export PATH=/usr/local/bin:$PATH
cd backend/study && node --test --test-concurrency=1 test/delivery-*.test.mjs
cd ../../plugins/study-planning && npm test
cd ../..
node scripts/review-scope.mjs ddb22bfe
node scripts/check.mjs --changed ddb22bfe
```

### 计划风险与待决策

- 告知书/同意书条款需法务确认，本迭代只放占位条款，不写死法律文本。
- 生成记录与文件存储为进程内骨架，持久化随 M5；文件体积与并发留待 M5。
- 家长版隐私过滤最易漏项，必须由单测兜底，不能只靠人工检查。
- 前端入口位置（Delivery 阶段内 vs 独立"交付文件"页）按现有阶段页结构决定，默认不新增导航。
