# DEPLOY-PLAN 暂停存档与续作指南

> 存档时间：2026-12-03 ｜ 状态：**M0 进行中暂停**，所有已完成工作已入库
> 续作方法：把本文档 + DEPLOY-PLAN.md 一起交给 orchestrator，按"下一步"节继续派 worker

## 1. 里程碑状态总览

| 任务 | 状态 | 产出位置 | 关键结论 |
|---|---|---|---|
| TASK-0.1 git 仓库 | ✅ 完成 | 仓库本身 + `docs/deploy/task-0.1-report.md` | main 分支 4 个提交；gitleaks 零泄密；upstream/ 不入库用 `scripts/fetch-upstream.sh` 获取 |
| TASK-0.2 接口契约 | ✅ 成型未评审 | `docs/deploy/contracts/`（3 份+README） | v0.1 可评审状态；字段表/错误码/边界情况齐全；**未经 Devin 评审、未联调** |
| SPIKE-02 harness 认证 | ✅ 完成 | `docs/deploy/spike-02-report.md` + `spike-02-demo/` | 见下面第 2 节——**这是最关键的技术解锁** |
| SPIKE-03 gVisor | ⚠️ 未完成 | `docs/deploy/spike-03/`（probe 脚本+Dockerfile） | worker 还在搭建 Linux VM（已下载 952MB ubuntu cloud img，未入库）即被暂停。**无结论**。续作选项：a) 本机 lima/UTM 继续 b) 直接等云服务器开通后在云上实测（推荐，省时） |
| SPIKE-04 LiteLLM | ✅ 完成（含容器实测） | `docs/deploy/spike-04-report.md` + `mock-openai-upstream.py` + `deploy/gateway/` | 见下面第 3 节；官方镜像因网络 EOF 拉不动，已用同版本 PyPI 构建完成 7/7 端到端验证 |
| SPIKE-01 精简 profile | ⬜ 未启动 | — | 任务卡在 DEPLOY-PLAN 5.2 节，未写 spec |
| M1-M7 | ⬜ 未启动 | — | 等 M0 收尾 |

## 2. SPIKE-02 关键结论（影响整体架构，已验证）

1. **harness token 无法固定**——每次启动 `randomBytes(32)` 随机生成，无 env/CLI/配置入口。Spawner 必须在启动实例后从日志/进程获取 token
2. **认证是 HMAC 签名 Cookie 制**：`?token=` 只在登录交换端点有效，交换后 HTTP+WebSocket 都认 Cookie；Bearer/header 均无效
3. **反向代理代认证可行且已 demo 验证**（`spike-02-demo/`）：代理在上游请求注入 `?token=` 换 Cookie，或 Spawner 服务端先换 Cookie 再统一注入
4. **多实例必须每实例一个子域名**（或至少不同 authority）——Cookie 名按 authority 派生、Path=/，同域路径隔离会互相覆盖。⚠️ 这直接影响 Caddy/Spawner 设计
5. 遗留：路径前缀剥离方案被明确否决；生产代理建议用方式 B（服务端换 Cookie）；30 分钟长连接稳定性未测

## 3. SPIKE-04 关键结论（配置/源码级 + 容器实测，7/7 通过）

1. **MiniMax 文本**：容器实测通过——`minimax-text` 映射为 `openai/MiniMax-Text-01`，请求经 LiteLLM 转发到 mock 上游并返回标准 completion
2. **生图**：`/images/generations` 原样通过；`/images/edits`（multipart）**pass-through 不可用**（路径被原生路由占用），改用 `mode: image_edit` 的模型条目走原生路由，multipart 会透传（单图字段 `image` 被改写为 `image[]`）
3. **限额**：虚拟密钥 RPM 超限返回 429 `throttling_error`；预算超限返回 **422** `budget_exceeded`；**按"生图张数"限额不原生支持**，需 hook 计数（报告里有方案）
4. 官方 LiteLLM 镜像本机拉取多次 EOF 失败；已用 PyPI 同版本 1.112.1 本地构建完成验证，`deploy/gateway/` 含可重复执行的 `verify-spike04.sh`
5. 未调用任何真实付费 API；真实 provider 联调留给 M2

## 4. TASK-0.2 契约要点

- 租户凭据定为 **JWT HS256**（Spawner 签发，study-mock 校验）
- study-mock 现有 **38 个 API** 的租户化改造清单已在 `instance-backend.md` 列好
- 收尾自检修正三处关键问题：并发 WebSocket Cookie 槽位、/connect 的 interactions=answer、study-mock 的 PORT=8896/HOST=0.0.0.0

## 5. 暂停时清理说明

- worker 实验性改动的两个 `cordis.patch.yml`（profile 级移除 web-search/plugin 级新增 tool-web）**已回滚**到基线——未测试的联网搜索重构没有带入存档，如需要可在续作时重新评估（改注意图见 git 工作区历史之外的 diff 已丢失，需重新设计）
- `dsh-home-spike02/`、spike-03 的 952MB VM 镜像未入库（已 gitignore，可按报告重建）
- 3180 生产实例未受影响仍在运行

## 6. 下次续作第一步（按序）

1. ~~补完 SPIKE-04 容器实测~~ — 已完成（7/7 通过；官方镜像拉不动，改用 PyPI 同版本构建，见第 3 节）
2. **SPIKE-03 决策**：建议直接在云服务器实测（反正 M7 要上云），本机 VM 路线放弃
3. **SPIKE-01 精简 profile** 启动（M1 输入）
4. TASK-0.2 契约送 Devin 评审 → 定稿
5. 按 DEPLOY-PLAN 5.2 细化 M1-M3 任务卡，三通道并行（A 实例/B 网关/C 调度）

## 7. 资源索引

- 任务卡 specs：`docs/deploy/taskspecs/`（task-0.1/0.2、spike-02/03/04 的完整 spec 可复用）
- TBD 决策：`docs/deploy/tbd-decisions.md`（¥5/天+10图、10-20人、mock 后端、服务器待定）
- TBD 待补：**TBD-2 全局月度预算**、**TBD-3 服务器选址**、**TBD-5 域名/登录方式**——M2/M7 前必须定
