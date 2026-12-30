# ITER-M4 资源询价、占位日历与冲突检测

- 任务 ID：`iter-m4-resource-calendar`
- 分支：`task/iter-m4-resource-calendar`
- 来源：《研学实践宝迭代开发清单》M4；评估 §P0-4（无预订/档期事实）
- 基准：`main` 89519d3a（2026-12-29）
- 依赖：M0（供应商状态定义）；建议在 M1/M2 之后或并行
- 状态：待开始

## 目标

不承诺自动预订，先把“人工询价—占位—确认—取消—冲突”记录清楚，并在自家数据内做档期与容量冲突检测。

## 变更范围

- 后端：`backend/study/src/context/{model.ts,routes.ts,import.ts}`（供应商与服务）、`backend/study/src/planning/model.ts`（`ResourceSelection`）、`planning/transport.ts`、`planning/map-client.ts`。
- Agent 工具：`study_match_suppliers` 等匹配工具。
- 前端：`plugins/study-planning/src/client/stages/Resources.tsx`、`plugins/study-context-hub` 供应商页。
- 不改：自动下单、自动支付（明确不做）。

## 建议数据模型

- [ ] `resource_inquiries`：询价对象、类别、需求数量、询价时间、报价截止、跟进人。
- [ ] `resource_bookings`：项目、供应商、服务、日期时段、数量、状态、定金、预付款、取消规则、供应商确认凭证。
- [ ] `resource_calendar_events`：车辆、场馆、餐厅、住宿、导师等占用时段。
- [ ] `supplier_followups`：电话/微信/邮件沟通记录与下次跟进时间。

状态流转：

```text
待询价 → 已询价 → 待确认 → 已占位/已确认 → 已取消/已释放
```

## 功能任务

- [ ] 按项目行程自动汇总用车、餐次、门票、导师、住宿、物料需求数量。
- [ ] 从供应商库选择服务并发起询价清单。
- [ ] 记录供应商确认结果、报价有效期、定金与取消条款。
- [ ] 资源占用日历：按供应商、类别、日期、项目查看。
- [ ] 同一车辆、场馆、餐厅、导师或住宿在时间重叠时提示冲突。
- [ ] 容量冲突校验：人数超车型座位、餐厅接待上限、场馆最大容量。
- [ ] 临近出发仍未确认的资源进入待办与通知。
- [ ] 取消或释放资源时记录原因、费用与定金损失。

## 验收行为

1. 系统能识别同一供应商资源在同一时段被多个项目占用。
2. 所有“已确认”都有人工确认记录与凭证字段。
3. 页面明确提示系统不代表已自动预订或付款。

## 验证命令

```sh
node scripts/review-scope.mjs 89519d3a
node scripts/check.mjs --changed 89519d3a
```

## 剩余事项与风险

- 供应商真实档期无系统来源，只能人工登记；不得对外宣称“智能落实资源”。
- 定金与取消条款属商务信息，需权限控制。
- 车程数据来自高德估算，须继续标注“不是预订”。
