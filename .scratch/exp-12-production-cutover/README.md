# EXP-12 · 生产切换与七岗评测任务索引

依据[父任务卡](../../docs/deploy/taskspecs/exp-12-production-cutover.md)拆分，规格版本为 4e21a1f，见 [PR #53](https://github.com/wu2176292786-collab/yanxue-workbench-harness/pull/53)。实施时记录实际基准，验证入口和授权边界沿用父任务卡。

共 14 张卡。ready-for-agent 表示卡片已经备好，须完成全部直接前置才能开工。首批可并行开展 T01、T02、T06。T06 只准备评测，T05 和 T06 均完成后才能执行七岗对照。

生产控制通道面向共享调度器，专家仅开放给 wuliang。无法保证隔离时停止切换。切换后出现异常时停写并保全两侧数据，按演练方案恢复和回读。

| 任务 | 直接前置 | 验收重点 |
| --- | --- | --- |
| [T01 新版调度器完整兼容](issues/01-scheduler-compatibility.md) | 无 | 完整调度器与原工作台回归 |
| [T02 历史数据卷授权与映射](issues/02-volume-ownership.md) | 无 | 逐卷归属证据与可撤销映射 |
| [T03 完整迁移与回滚演练](issues/03-migration-rehearsal.md) | T01、T02 | 隔离副本实测迁移、故障与恢复 |
| [T04 正式切换生产控制链路](issues/04-production-control.md) | T03 | 生产代理接管与非目标对照 |
| [T05 wuliang 专家灰度上线](issues/05-wuliang-canary.md) | T04 | 七岗生产界面与单账号数据验收 |
| [T06 真实评测环境准备](issues/06-evaluation-readiness.md) | 无 | 固定题库、28 个任务位、授权与预算 |
| [T07 方案策划师](issues/07-planning-designer.md) | T05、T06 | 返校硬时限、闭馆日冲突（2 对） |
| [T08 课程研发师](issues/08-course-designer.md) | T05、T06 | 纠正虚构出处、同点位分龄课（2 对） |
| [T09 手册设计师](issues/09-handbook-designer.md) | T05、T06 | 双版本页数区分、局部修订保留手改（2 对） |
| [T10 资源计调师](issues/10-resource-coordinator.md) | T05、T06 | 有限场次与车辆、同时使用的教室（2 对） |
| [T11 成本报价师](issues/11-cost-estimator.md) | T05、T06 | 预付款去重、阶梯票价边界（2 对） |
| [T12 安全审查员](issues/12-safety-reviewer.md) | T05、T06 | 带阻断项的行前复核、证明已齐但有系统锁（2 对） |
| [T13 物料设计师](issues/13-material-designer.md) | T05、T06 | 付费失败后重试、授权分项验收（2 对） |
| [T14 综合验收与交付](issues/14-acceptance-report.md) | T07、T08、T09、T10、T11、T12、T13 | 生产证据、14 对报告和岗位建议 |

## 完成条件

登记时生产切换尚未完成，真实评测为 0/14 对。任务卡与预检计划不计入实测。T14 需同时核实生产接管、单账号灰度、原数据完整性、其他用户不受影响、实际截图和回滚证据，以及 14 对共 28 份真实任务记录。

每题 C 为普通 Agent，D 为指定专家。各组单独评分，分开报告覆盖、合格与可比性。复核材料只交复核人，仓库只保留脱敏证据。
