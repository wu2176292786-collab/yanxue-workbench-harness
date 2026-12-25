# EXP-09 · wuliang 单账号专家灰度与同题对照

依据[父任务卡](../../docs/deploy/taskspecs/exp-09-wuliang-canary.md)、[生产预检](../../docs/ops/2026-12-24-exp-09-preflight.md)和 [PR #48](https://github.com/wu2176292786-collab/yanxue-workbench-harness/pull/48) 的双轴审查拆分。审查基准为 `a6deaee`，候选版本为 `9378012`。卡片登记时生产评测为 0/14 对。

共 16 张独立任务卡。每张卡的 **Blocked by** 只列直接前置，全部完成后才可开工。`ready-for-agent` 表示卡片可供领取，执行时仍需检查依赖与生产授权。先做无前置的 11 张卡，分别为 01–08、10、12、13。

## 任务与直接依赖

| 编号与任务 | 前置 | 审查对应 |
| --- | --- | --- |
| [01 跨项目附件隔离](issues/01-attachment-scope.md) | 无 | S1 |
| [02 场馆分时容量校验](issues/02-venue-capacity.md) | 无 | S2 |
| [03 草稿与回执迁移保真](issues/03-draft-import.md) | 无 | S3 |
| [04 统一课程修改保护](issues/04-course-protection.md) | 无 | F3、S7 |
| [05 草稿回执一致性](issues/05-receipt-consistency.md) | 无 | S6 |
| [06 隔离试点项目服务](issues/06-isolated-backend.md) | 无 | F1 |
| [07 浏览器签名与接口契约](issues/07-browser-proof.md) | 无 | S4、F1 |
| [08 专家专用镜像](issues/08-expert-image.md) | 无 | F7、F1 |
| [09 单账号切换与回滚演练](issues/09-rollback-rehearsal.md) | 06、07、08 | F1、F7 |
| [10 评测执行权限隔离](issues/10-pilot-guard.md) | 无 | F2 |
| [11 14 题业务项目构造](issues/11-paired-projects.md) | 04、06、10 | F1、F2、F3、F6 |
| [12 配对与工具轨迹核验](issues/12-pair-audit.md) | 无 | F4、F6 |
| [13 积分结算与失败处理](issues/13-settlement.md) | 无 | F5、F1 |
| [14 集成验收与交叉评审](issues/14-integration-review.md) | 01、02、03、04、05、09、11、12、13 | S5 提交追溯及全部 14 项复核 |
| [15 wuliang 生产灰度](issues/15-wuliang-canary.md) | 14 | F1、F7 |
| [16 七岗真实业务对照](issues/16-business-evaluation.md) | 15 | EXP-09 最终验收 |

## 验收边界

- **01–05** 验证附件权限、分时容量、草稿迁移、课程保护与回执一致性。S1–S5 为规范问题，S6、S7 为设计建议。
- **06–09** 验证隔离服务、浏览器签名、专家专用镜像和单账号回滚。涉及跨目录接口时先登记契约，沿用[贡献规范](../../CONTRIBUTING.md)和[任务流程](../../docs/agents/issue-tracker.md)。
- **10–13** 验证执行权限、同源项目副本、配对轨迹及实际结算归属。F1 为生产验收阻塞，F2–F6 为实现偏差，F7 为默认镜像扩大灰度的风险。
- **14** 汇合全部开发卡并完成隔离验收与交叉评审。01–14 只使用隔离环境、合成数据和模拟模型。不得通过真实业务操作制造测试状态。
- **15–16** 只有通过前置验收并满足当时的操作授权和编辑窗口，才可切换 wuliang 并开展 14 对真实业务评测。不得迁移共享库、全局替换插件、重启其他工作台或删除数据卷。发生异常先停止，按原配置恢复目标并复核其余实例。

每张卡单独记录验收版本、检查结果、脱敏证据和未验证项。不得提交真实会话、个人资料、密钥或原始账单。模拟演练、生产部署和真实业务成绩分开记录。

## 2026-12-24 执行情况

本地验收以 `9baf5bc` 为准。[逐卡记录](../../docs/ops/2026-12-24-exp-09-local.md)区分已验证、部分实现与阻塞。05、12、13 已通过本地验证。01–04、06–08、10 尚有未验证路径。09、11、14–16 仍阻塞。生产 0/14 对，未放行。
