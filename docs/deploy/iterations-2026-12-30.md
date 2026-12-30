# 研学实践宝迭代登记（2026-12-30）

来源：《研学实践宝迭代开发清单》与《研学实践宝工作台用户价值分析-可行性评估》。
基准：`main` 89519d3a（2026-12-29）；当前 `main` 为 ddb22bfe（2026-12-30，M0 与 M3 已合入）。
任务卡分支：`task/iter-cards-20261230`（本文件所在分支；任务卡已随 PR #93 合入 `main`，本文件随 M1 分支合入）。

## 迭代与 Issue 对照

| 迭代 | Issue | 分支 | 任务卡 | 依赖 | 状态 |
|---|---|---|---|---|---|
| M0 业务口径、合规边界与工程基线 | #82 | `task/iter-m0-rules-baseline` | `docs/deploy/taskspecs/iter-m0-rules-baseline.md` | 无 | 已合入 `main`（PR #93，38c340b4）；业务口径仍待业务/法务回填 |
| M1 可导出的研学交付文件包 | #83 | `task/iter-m1-delivery-pack` | `docs/deploy/taskspecs/iter-m1-delivery-pack.md` | M0 | 实施计划已写入任务卡（2026-12-30），开发中 |
| M2 对外报价单与报价版本闭环 | #84 | `task/iter-m2-quote` | `docs/deploy/taskspecs/iter-m2-quote.md` | M0 | 已建分支，待开始 |
| M3 首页下一步行动中心与变更影响提示 | #85 | `task/iter-m3-next-action` | `docs/deploy/taskspecs/iter-m3-next-action.md` | M0 | 已合入 `main`（PR #94，ddb22bfe） |
| M4 资源询价、占位日历与冲突检测 | #86 | `task/iter-m4-resource-calendar` | `docs/deploy/taskspecs/iter-m4-resource-calendar.md` | M0 | 已建分支，待开始 |
| M5 手册、A5 与批量导出优化 | #87 | `task/iter-m5-batch-export` | `docs/deploy/taskspecs/iter-m5-batch-export.md` | M1 | 已建分支，待开始 |
| M6 轻量学校客户 CRM 与报价成交联动 | #88 | 待创建 `task/iter-m6-school-crm` | `docs/deploy/taskspecs/iter-m6-school-crm.md` | M2 | 待排期 |
| M7 实际成本、结算复盘与供应商评价 | #89 | 待创建 `task/iter-m7-settlement` | `docs/deploy/taskspecs/iter-m7-settlement.md` | M2、M4 | 待排期 |
| M8 经营数据看板 | #90 | 待创建 `task/iter-m8-dashboard` | `docs/deploy/taskspecs/iter-m8-dashboard.md` | M2、M6、M7 | 待排期 |
| M9 只读“带队包”与现场打印材料 | #91 | 待创建 `task/iter-m9-lead-pack` | `docs/deploy/taskspecs/iter-m9-lead-pack.md` | M1、M0 | 待排期 |
| M10 移动执行与实时协同 | #92 | 待创建 `task/iter-m10-mobile-exec` | `docs/deploy/taskspecs/iter-m10-mobile-exec.md` | M9、M0 | 待排期 |

## 使用约定

- 一个任务 = 一个分支 = 一个工作树，遵循 [任务登记与交付](../../agents/issue-tracker.md) 与 [贡献指南](../../../CONTRIBUTING.md)。
- `main` 等于生产代码，禁止直接推送；任务卡与本文件需经 PR 合入。
- M0–M5 分支基于任务卡提交 `a2188580` 创建，卡片合入 `main` 后执行 `git rebase origin/main` 即可去掉重复提交。
- 开工时创建工作树，例如：

```sh
git worktree add ../yanxue-workbench-iter-m1 task/iter-m1-delivery-pack
```

- M6–M10 待排期时再从 `main` 创建分支，命令形如 `git branch task/iter-m6-school-crm origin/main`。
