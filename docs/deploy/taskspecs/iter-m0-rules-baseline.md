# ITER-M0 业务口径、合规边界与工程基线

- 任务 ID：`iter-m0-rules-baseline`
- 分支：`task/iter-m0-rules-baseline`
- 来源：《研学实践宝迭代开发清单》M0；《研学实践宝工作台用户价值分析-可行性评估》§4
- 基准：`main` 89519d3a（2026-12-29）
- 依赖：无；M1/M2/M3/M4 均依赖本任务的口径结论
- 状态：草案 + 工程骨架已入库（2026-12-30）。业务口径全部为「待确认」草案，需业务/法务回填；审计与异步导出为进程内骨架，Feature Flag 默认关闭。

## 目标

在写代码前把报价、隐私、模板、审批和发布规则定死，并补齐支撑后续迭代的工程基线（迁移、金额、权限、审计、异步导出、灰度）。同时修掉已影响口碑的模型与协作问题。

## 变更范围

- 文档：`docs/` 下新增业务口径与合规结论（报价规则、名单与未成年人信息规则、供应商状态定义、AI 写入边界）。
- 后端：`backend/study/src/planning/`（金额与权限测试、审计日志）、`backend/study/src/db`（迁移规范）、导出相关异步任务与下载中心。
- 插件：`plugins/study-experts`、`plugins/study-planning`（工具白名单、导出入口、草稿/已写入/已生成三态区分）。
- 不改：对外报价数据模型（属 M2）、家长文件模板（属 M1）。

## 待确认业务规则（必须形成书面结论）

> 草案已入库 `docs/rules/`，全部标注「待确认」与责任人占位；税率、教师减免、名单保留期等均未写成代码默认值。

- [ ] 报价是否含税、税率、服务费、发票类型（`docs/rules/01-quote-pricing.md`）。
- [ ] 毛利算法：按总额、按人均还是成本加成；目标毛利阈值与审批权限（同上）。
- [ ] 抹零、舍入、折扣、优惠与教师减免规则（同上）。
- [ ] 教师是否免费、是否占座、是否占餐、是否计入保险与物料份数（同上）。
- [ ] 报价有效期、编号规则、版本覆盖规则（同上）。
- [ ] 定金、预付、取消、超时、司机食宿、场馆延期条款模板（同上）。
- [ ] 家长告知书、同意书、安全预案的法务/保险审核责任人（同上）。
- [ ] 学生名单、家长联系方式、健康信息的收集范围、存储期限、可见角色与删除规则（`docs/rules/02-privacy-minors.md`）。
- [ ] 供应商状态定义：待询价 / 已询价 / 已占位 / 已确认 / 已取消（`docs/rules/03-supplier-states.md`）。
- [ ] AI 输出边界：哪些只能作草稿，哪些必须人工确认后才能写入或外发（`docs/rules/04-ai-output-boundaries.md`）。

## 工程基线任务

- [x] 新增表统一使用递增迁移与向后兼容字段，补充迁移回滚说明（规范文档 `backend/study/migrations/README.md`；本迭代未新增表）。
- [x] 金额计算补充整数分/BigInt 单测：折扣、税费、教师人数、人均分摊、半数进位（`src/planning/pricing-math.ts` + `test/pricing-math.test.mjs`）。
- [~] 报价、客户、名单、结算等敏感表补充租户隔离与角色权限测试（沿用现有策划/项目租户隔离与权限用例；M0 未新增敏感表，新表隔离/权限测试随 M1/M2 迁移补齐）。
- [x] 外发文件生成记录审计日志：生成人、数据版本、模板版本、时间、是否导出（`src/planning/audit.ts` + `test/export-audit-jobs.test.mjs`，Flag `exportAudit` 默认关闭）。
- [~] 长耗时导出改为异步任务 + 失败重试 + 下载中心（`src/planning/export-jobs.ts` 状态机 + 重试计数骨架，Flag `asyncExport` 默认关闭；worker 与持久化未接线）。
- [x] 新模块统一 Feature Flag，支持按租户灰度与回滚（`src/features.ts` + `test/features.test.mjs`）。
- [x] 核对生产文档渲染依赖（LibreOffice、中文字体、PDF 转换、容器资源限制）（`docs/rules/05-render-deps-and-export-checklist.md`）。
- [x] 建立导出文件验收清单：中文不乱码、表格不溢出、页眉页脚页码正确、金额不出现 `undefined/NaN`（同上）。

## 模型与协作体验修复

- [x] 收紧各 Agent 工具白名单，禁止无权限岗位写表或生成文件（清单不变量测试 `plugins/study-experts/tests/catalog.test.ts`）。
- [x] 排查 `study-learning` 误触发把专家对话带偏的问题（专家岗位对话不启动学习回合、不注入引导、不暴露学习方法技能，`plugins/study-learning/src/index.ts` + 测试）。
- [x] 模型 429、Token Plan 配额、超时、工具失败给出明确提示与重试路径（`plugins/study-agent-guard/src/index.ts` 分类提示）。
- [x] 区分“对话草稿 / 已写入策划 / 已生成文件”三态（现有「待核对建议 / 字段来源与确认状态 / 成果审核状态」分层；口径见 `docs/rules/04-ai-output-boundaries.md`）。
- [x] 策划页提供显式导出按钮，不再依赖对话口令触发（交付阶段已有 Word/Excel/CSV/ZIP 显式入口，`plugins/study-planning/src/client/stages/Delivery.tsx`）。

## 验收行为

1. 业务规则文档合入仓库，报价、隐私、供应商状态、AI 边界均有明确结论与责任人。
2. 金额、权限、审计、导出失败重试有自动化测试覆盖。
3. 常见模型失败不会造成数据半写入；导出入口在页面上可见。

## 验证命令

```sh
node scripts/review-scope.mjs 89519d3a
node scripts/check.mjs --changed 89519d3a
```

## 剩余事项与风险（M0 未完成项）

- 业务口径：报价/隐私/供应商/AI 边界均为草案，待业务、法务/保险回填结论与责任人；回填前代码不写入税率、减免、保留期等默认值。
- 审计日志与异步导出：进程内骨架，未持久化到数据库；异步导出 worker、下载文件存储、重试调度与并发控制未接线，留待 M5 批量导出迭代。
- 敏感表权限测试：M0 未新增敏感表；名单/结算等新表的租户隔离与角色权限测试随 M1/M2 迁移补齐。
- 业务口径若未定死，M2 会反复返工；建议先出结论再开工。
- 法务/保险审核可能耗时，需提前排期。
- 现网为多容器 + 补丁叠加，导出链路改动需在预发环境验证。
