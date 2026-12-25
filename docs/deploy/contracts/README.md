# 部署接口契约（M0）

本目录是 M1–M3 所有任务的共同依据。**先改契约，再改实现**：任何跨目录的接口变更，必须先在对应契约中提出并评审，再由目录负责人实现（`DEPLOY-PLAN.md` §4、CONTRIBUTING §3）。

| 契约 | 连接 | 主要实现任务 | 主要消费任务 | 状态 |
|---|---|---|---|---|
| [spawner-instance.md](spawner-instance.md) | Spawner ↔ 用户实例 | TASK-1.1、1.2、3.3、3.4、4.1、4.2 | M1、M3、M4、M6 | v0.2 已回填 SPIKE-01/02，待评审 |
| [instance-gateway.md](instance-gateway.md) | 实例 ↔ 模型网关 | TASK-2.1、2.2、2.3、2.5 | M1、M2、M5、M6 | v0.2 已回填 SPIKE-04 容器实测，待评审 |
| [instance-backend.md](instance-backend.md) | 实例 ↔ 研学后端 | TASK-5.1、5.2 | M5、M6 | v0.2 已核对 SPIKE，待评审 |
| [exp-09-pilot.md](exp-09-pilot.md) | 调度器、实例与隔离项目服务 | EXP-09 | EXP-09 | 待交叉评审 |
| [exp-12-control.md](exp-12-control.md) | 调度器、设计台试点与项目服务 | EXP-12 T04 | 生产切换与恢复 | 待交叉评审 |

> 评审入口：[REVIEW-NOTES.md](REVIEW-NOTES.md) —— 逐条列出契约现状、实测依据与需要主控拍板的决策项。

## 契约之间的交叉点

| 交叉点 | 约定 | 落点 |
|---|---|---|
| 虚拟密钥 | 实例内唯一模型凭据；文本与生图共用同一 key | [spawner-instance.md](spawner-instance.md) §4.3、[instance-gateway.md](instance-gateway.md) §2 |
| 租户凭据 | 只在实例环境变量中；插件附加到研学后端请求 | [spawner-instance.md](spawner-instance.md) §4.2、[instance-backend.md](instance-backend.md) §3/§5 |
| 实例出站 | 默认业务地址为 `gateway:4000` 与 `study-backend:8896`。EXP-09 待验证例外仅替换目标的项目地址，见[单实例契约](exp-09-pilot.md) | [spawner-instance.md](spawner-instance.md) §6 |
| 实例 token | 只由 Spawner 持有；浏览器与研学后端都看不到 | [spawner-instance.md](spawner-instance.md) §8 |
| 错误可识别性 | 网关错误码必须能被前端从字符串中还原（`[YX:<code>]`） | [instance-gateway.md](instance-gateway.md) §6 |
| 真实密钥 | 只允许存在网关；实例与研学后端都不得持有上游真实密钥 | 三份契约 |

## 评审状态

- 评审方：Devin（TASK-0.2 指定）；三份契约一并评审。实现方可请对应模块的实现方做交叉复核，但评审结论以 Devin 为准。
- 评审通过前，实现方可以按契约开工，但必须在 PR 中列出依赖的 `[待验证]` 条目。
- SPIKE-01/02/04 的回填已于 2026-12-03 完成：spawner-instance 的 token/authority/健康检查按 SPIKE-02，资源假设按 SPIKE-01；instance-gateway 的错误码/生图编辑按 SPIKE-04 容器实测；instance-backend 经核对无需改方案。
- 尚未解决的风险与决策集中在 [REVIEW-NOTES.md](REVIEW-NOTES.md)：其中「待主控拍板」项确认前，对应实现不得自行选型。

## 变更流程

1. 在对应契约中修改字段表/错误码/边界情况，更新「变更记录」。
2. 在 PR 中说明：影响哪些任务、是否需要同步改另一份契约。
3. 由该契约的评审方交叉评审（评审方底层模型必须与实现方不同，见 `DEPLOY-PLAN.md` §7 第 6 条）。
