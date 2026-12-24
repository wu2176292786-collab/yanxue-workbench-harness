# EXP-07 · 专家草稿保存与异常恢复

共 16 张开发卡，覆盖 20 项业务规则。依据 [技术规格](../../docs/plans/exp-07-draft-recovery.md) 和 [验收任务卡](../../docs/deploy/taskspecs/exp-07-draft-recovery.md)，规格基准为 `466d53c`。每张卡独立跟踪，父任务保持原样。

**建议先验证 01。** 课程研发师从第 7 版保存到第 8 版，响应丢失后，同事又保存了第 9 版。再次核对原批次，应能说明上次已保存、当前为第 9 版，同时保留同事修改。

## 开工顺序

下表仅列直接依赖。每张卡的 `ready-for-agent` 表示内容已准备好，仍须等待该卡全部前置任务完成。不必等同一组其他任务全部完成。任务可并行不表示必须同时运行。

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

## 依赖与联调

- 首批可启动 **01、04、05、08、09、10、12**。01 完成后，02、03 可以分别验证。16 等待这两张卡。
- 04 和 05 都完成后启动 06。07 与 11 可分别推进，11 还需要 08、09、10 的行程判断。
- 12 完成后可做 13。14 需要 01 和 12，15 需要 14。
- 合并后联合核对 07 与 11 的并发改选、13 与 14 的分享失效、03 与 14 的到期回执。联调场景不增加开发前置条件。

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
