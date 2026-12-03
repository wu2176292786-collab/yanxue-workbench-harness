# M1 容器内端到端回归（TASK-1.4）

一条命令跑完 DEPLOY-PLAN 5.2 的验收链路：

```
新建会话 → 物料推荐 / 方案确认 → 物料确认 → mock 生图
        → 成果展台「审核通过」→ 交付 → 重启容器 → 会话与交付仍在
```

全部调用本地 mock（compose 内的 `mock-llm` / `mock-study`），**不碰 3180 / 8896，
不调用任何真实模型或生图，不产生费用**。

## 运行

```sh
bash loadtest/e2e/run-e2e.sh
```

脚本会：

1. 用 `deploy/compose/docker-compose.dev.yml` 起一套隔离编排
   （项目名 `yx-m1-e2e`、宿主端口 `3182`），并 `down -v` 清掉上一次的数据卷；
2. 校验实例以 uid 10001 运行、`/opt` 只读；
3. 从 `/data/dsh-home/run/launch-token` 读入口 token，跑主流程；
4. `docker compose restart instance`，重新读 token，验证「最近对话」里的会话、
   已交付文案与「已审核」状态仍在；
5. 断言浏览器侧没有 4xx/5xx、mock 侧收到完整工具链、实例日志没有 EROFS / 500；
6. 默认结束时清理容器与卷。

可调环境变量：

| 变量 | 默认 | 说明 |
|---|---|---|
| `KEEP=1` | 关闭 | 保留容器与数据卷，便于排查 |
| `YX_INSTANCE_PORT` | `3182` | 实例端口（避开 3181 dev、3180 真实环境） |
| `OUT` | `loadtest/e2e/screenshots` | 截图与 JSON 结果目录 |

脚本可重复运行；每次主流程都从干净数据卷开始。

## 文件

| 文件 | 说明 |
|---|---|
| `run-e2e.sh` | 编排：起 compose、跑两个阶段、断言日志、清理 |
| `flow.mjs` | Playwright 流程（`--phase main` / `--phase recover`） |
| `screenshots/` | 最近一次通过的截图与 `main.json` / `recover.json` |
| `../../deploy/compose/docker-compose.dev.yml` | 被验证的本地编排 |

## 结果（2026-12-03，macOS arm64 / Docker Desktop）

- `bash loadtest/e2e/run-e2e.sh` 退出码 0，`ALL E2E CHECKS PASSED`；
- 主流程：`recommended / imageGenerated / reviewClick.clicked / delivered` 全为 true；
- 恢复流程：`recentEntryFound / sessionRestored / deliveredStillVisible /
  projectStillVisible / reviewStillRecorded` 全为 true；
- 浏览器侧 `consoleErrors`、`failedRequests`、`badResponses` 均为空；
- mock 日志可见 `study_list_materials → study_create_project → study_list_templates
  → study_fill_template → generate_image → /v1/images/generations → delivered`。

## 已知限制

- 只验证了 `linux/arm64`（macOS arm64 原生）；`linux/amd64` 未在本机复测。
- mock 生图返回本地合成的渐变 PNG，只验证链路与画面比例，不验证真实出图质量。
- 重启验证的是「同一数据卷、同一实例」；跨机器/跨卷恢复不在 M1 范围。
