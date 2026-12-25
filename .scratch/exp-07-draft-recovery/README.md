# EXP-07 · 专家草稿保存与异常恢复

共 16 张开发卡，覆盖 20 项业务规则。依据 [技术规格](../../docs/plans/exp-07-draft-recovery.md) 和 [验收任务卡](../../docs/deploy/taskspecs/exp-07-draft-recovery.md)，规格基准为 `466d53c`。每张卡独立跟踪，父任务保持原样。

## 本地交付

16 张子卡均已本地关闭。实现已合入 `task/exp-07-integration`。开发基准为 `3c68bcf`，集成源码为 `4eb5dd2`。本地已按工具、项目服务与工作台核对 20 条业务规则，全仓离线检查 62 项通过，未部署。工作台验证包括组件渲染与模拟交互，真实浏览器、实体设备及 PostgreSQL 仍需联验。详见[集成报告](../../docs/plans/exp-07-integration-report.md)。

课程从第 7 版保存到第 8 版后丢失响应，同事再保存到第 9 版。重查原批次仍能区分两个版本，且保留同事的修改。满七天时，课程工具只能核对原回执，不能补写。

## 任务与依赖

下表保留开发时的直接依赖与验收规则。子卡中的分支验证记录反映当时的测试范围，后续修复和补验见每张卡的「集成核验」。

| 编号与任务 | 前置任务 | 验收规则 |
| --- | --- | --- |
| [01 保存回执与重复提交识别](issues/01-course-receipt.md) | 无 | Q1、Q2、Q4、Q20 |
| [02 自动重试与异常恢复](issues/02-retry-course-save.md) | 01 | Q1、Q2、Q5 |
| [03 保存结果待核实](issues/03-verify-uncertain-save.md) | 01 | Q2、Q4、Q20 |
| [04 字段保护与自动保存](issues/04-field-protection.md) | 无 | Q3、Q6、Q7、Q10、Q12、Q14 |
| [05 整课锁定与解锁权限](issues/05-course-lock.md) | 无 | Q6、Q13、Q17 |
| [06 修改对比与建议采纳](issues/06-accept-changes.md) | 04、05 | Q3、Q7、Q10、Q12、Q13、Q14 |
| [07 多人编辑冲突处理](issues/07-concurrent-edits.md) | 06 | Q7、Q10、Q15 |
| [08 行程时间与转场校验](issues/08-schedule-transfer.md) | 无 | Q8、Q11 |
| [09 场馆容量与档期校验](issues/09-venue-capacity.md) | 无 | Q8、Q11 |
| [10 课程先修与教学质量校验](issues/10-prerequisites.md) | 无 | Q8、Q11 |
| [11 批量修改与整体验证](issues/11-batch-validation.md) | 06、08、09、10 | Q3、Q8、Q10、Q11、Q12 |
| [12 私有草稿与跨设备恢复](issues/12-private-draft.md) | 无 | Q9、Q16、Q18 |
| [13 草稿分享与权限隔离](issues/13-share-draft.md) | 12 | Q18 |
| [14 七天到期与自动清理](issues/14-expire-draft.md) | 01、12 | Q9、Q16、Q20 |
| [15 到期提醒](issues/15-expiry-reminder.md) | 14 | Q16、Q19 |
| [16 其他六位专家逐项适配](issues/16-other-experts.md) | 02、03 | Q5 |

## 联合验证

- 01–03 核对断线恢复、原保存版本和最新版本。16 分岗位核对可恢复操作及付费、审批、发送等排除项。
- 04–11 从人工保护、整课锁定和并发对比进入批量改选，再按完整行程检查转场、容量、档期与先修。
- 12–15 联合核对私有暂存、指定成员只读分享、到期清理和双渠道提醒。03 与 14 核对过期后仍可读取独立回执。
- 05 起点为 `205780d`，12 起点为 `3c68bcf`。05 原提交缺少任务编号，见[该卡的提交追溯](issues/05-course-lock.md)。

## 交付规则

- 以[项目任务流程](../../docs/agents/issue-tracker.md)为准。每项工作使用独立分支与工作树，从已包含前置结果的版本开始。提交时注明 EXP-07 及子任务编号。
- 每次选一个公开行为，先看到测试因预期原因失败，再最小实现并验证。按工具、项目服务和工作台三个入口核对结果。只使用本地测试数据和模拟外部服务，不触发真实计费或对外发送。
- 未完成草稿、项目内保存和保存回执须区分处理。权限不足时不得通过重试、采纳、恢复或分享绕过限制。记录验证结果、跳过项与剩余风险后再关闭对应任务。
- 分歧以[术语表](../../GLOSSARY.md)、[原批次保存](../../docs/adr/0011-expert-draft-recovery.md)、[课程保护](../../docs/adr/0012-course-edit-protection.md)和[草稿归属](../../docs/adr/0013-unfinished-draft-ownership.md)为准。

## 按业务规则查任务

| 规则 | 负责的任务 |
| --- | --- |
| Q1 | [01 保存回执与重复提交识别](issues/01-course-receipt.md)、[02 自动重试与异常恢复](issues/02-retry-course-save.md) |
| Q2 | [01 保存回执与重复提交识别](issues/01-course-receipt.md)、[02 自动重试与异常恢复](issues/02-retry-course-save.md)、[03 保存结果待核实](issues/03-verify-uncertain-save.md) |
| Q3 | [04 字段保护与自动保存](issues/04-field-protection.md)、[06 修改对比与建议采纳](issues/06-accept-changes.md)、[11 批量修改与整体验证](issues/11-batch-validation.md) |
| Q4 | [01 保存回执与重复提交识别](issues/01-course-receipt.md)、[03 保存结果待核实](issues/03-verify-uncertain-save.md) |
| Q5 | [02 自动重试与异常恢复](issues/02-retry-course-save.md)、[16 其他六位专家逐项适配](issues/16-other-experts.md) |
| Q6 | [04 字段保护与自动保存](issues/04-field-protection.md)、[05 整课锁定与解锁权限](issues/05-course-lock.md) |
| Q7 | [04 字段保护与自动保存](issues/04-field-protection.md)、[06 修改对比与建议采纳](issues/06-accept-changes.md)、[07 多人编辑冲突处理](issues/07-concurrent-edits.md) |
| Q8 | [08 行程时间与转场校验](issues/08-schedule-transfer.md)、[09 场馆容量与档期校验](issues/09-venue-capacity.md)、[10 课程先修与教学质量校验](issues/10-prerequisites.md)、[11 批量修改与整体验证](issues/11-batch-validation.md) |
| Q9 | [12 私有草稿与跨设备恢复](issues/12-private-draft.md)、[14 七天到期与自动清理](issues/14-expire-draft.md) |
| Q10 | [04 字段保护与自动保存](issues/04-field-protection.md)、[06 修改对比与建议采纳](issues/06-accept-changes.md)、[07 多人编辑冲突处理](issues/07-concurrent-edits.md)、[11 批量修改与整体验证](issues/11-batch-validation.md) |
| Q11 | [08 行程时间与转场校验](issues/08-schedule-transfer.md)、[09 场馆容量与档期校验](issues/09-venue-capacity.md)、[10 课程先修与教学质量校验](issues/10-prerequisites.md)、[11 批量修改与整体验证](issues/11-batch-validation.md) |
| Q12 | [04 字段保护与自动保存](issues/04-field-protection.md)、[06 修改对比与建议采纳](issues/06-accept-changes.md)、[11 批量修改与整体验证](issues/11-batch-validation.md) |
| Q13 | [05 整课锁定与解锁权限](issues/05-course-lock.md)、[06 修改对比与建议采纳](issues/06-accept-changes.md) |
| Q14 | [04 字段保护与自动保存](issues/04-field-protection.md)、[06 修改对比与建议采纳](issues/06-accept-changes.md) |
| Q15 | [07 多人编辑冲突处理](issues/07-concurrent-edits.md) |
| Q16 | [12 私有草稿与跨设备恢复](issues/12-private-draft.md)、[14 七天到期与自动清理](issues/14-expire-draft.md)、[15 到期提醒](issues/15-expiry-reminder.md) |
| Q17 | [05 整课锁定与解锁权限](issues/05-course-lock.md) |
| Q18 | [12 私有草稿与跨设备恢复](issues/12-private-draft.md)、[13 草稿分享与权限隔离](issues/13-share-draft.md) |
| Q19 | [15 到期提醒](issues/15-expiry-reminder.md) |
| Q20 | [01 保存回执与重复提交识别](issues/01-course-receipt.md)、[03 保存结果待核实](issues/03-verify-uncertain-save.md)、[14 七天到期与自动清理](issues/14-expire-draft.md) |
