# TASK-0.2 接口契约编写（DEPLOY-PLAN.md M0）

工作目录：/Users/wuliang/orca/workspaces/yanxue-workbench/harness-poc（已是 git 仓库，main 分支）。按协同规则：你只改 docs/deploy/contracts/。分支 task/0.2-contracts，完成后提交。

## 任务
编写三份接口契约（M1-M3 所有任务的共同依据，质量要求：字段表完整、错误码枚举、边界情况明确）：

1. **spawner-instance.md**（Spawner ↔ 用户实例）：启动参数与环境变量全表（虚拟密钥、租户凭据、数据卷挂载点、端口）、健康检查端点约定、token 注入方式（引用 SPIKE-02 进行中的结论——先读 harness-poc/docs/deploy/spike-02-report.md 若已存在，不存在则读 dsh 源码自行确认 token 机制后写契约并标注待验证项）、实例状态机（创建/预热/运行/闲置/停止/销毁）
2. **instance-gateway.md**（实例 ↔ 模型网关）：虚拟密钥携带方式、openai 兼容端点形态、生图端点形态（读 dsh-image-gen 源码确认实际调用）、错误码（预算耗尽/超限流/排队/非白名单模型）——错误码必须结构化且可被前端识别
3. **instance-backend.md**（实例 ↔ 研学后端）：租户凭据签发与校验（HMAC/JWT 二选一给结论与理由）、凭据携带方式、study-mock 现有 API 清单（读 study-mock/server 源码）及每个端点的租户化改造要求

## 参考材料
- DEPLOY-PLAN.md 第 2 节（目标架构）
- study-mock/server 源码、plugins/study-material-design 里调用后端的代码、runtime/node_modules/@deepseek-ai/dsh-image-gen 或 profile 里的 image-gen 配置
- TBD 决策：docs/deploy/tbd-decisions.md

## 验收
- 三份契约含字段表+错误码+边界情况；task-update completed 汇报；不改 contracts/ 以外任何文件
