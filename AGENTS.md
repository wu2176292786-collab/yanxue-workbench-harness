# 研学实践宝 · DeepSeek Harness 工作台

## 开始任务

- 查看 `git status -sb` 和 `git worktree list`，按 [任务流程](docs/agents/issue-tracker.md) 定位任务卡与验收条件。一个任务使用一个独立分支和工作树，保留其他任务的现场。
- [README.md](README.md) 说明各服务与目录。[CONTRIBUTING.md](CONTRIBUTING.md) 约定目录权限、提交、检查和 PR。上游副本只读，保护真实会话、租户资料、密钥及未提交内容。
- 运营人员使用工作台。校方、学生和家长交付物遵循中文印刷习惯，区分内部成本和对外信息。验证失败或未覆盖的路径要如实说明。

## 按任务查阅

- 插件界面与工具在 `plugins/`，服务端业务在 `study-mock/server/src/`，平台服务在 `services/`。改插件后构建对应包。同步核对实例的 `deploy/profiles/study-lite/` 与 `deploy/images/harness/`。
- 专家召唤涉及插件、消息接收和模型请求。专家分支先读 `plugins/study-experts/README.md`、`docs/adr/0006-expert-task-runtime.md`，对照 `deploy/images/harness/experts.test.mjs` 验证失败重试与下一条消息。
- 研学知识维护在 `plugins/study-manual/references/domain/`。发布时同步重建实例镜像与团单包。策划事实由 `study-mock/server/src/planning/facts.ts` 计算，模型负责叙述。
- 物料规格和提示词以 `study-mock/server/src/studio/` 为准，修改后执行 `node scripts/sync-studio-core.mjs`。生图失败须重新获批。学习引擎的企业与个人授权、候选确认均须保留。
- 部署、凭据和故障排查先读 [OPS-HANDOVER.md](OPS-HANDOVER.md) 和 [运维记录](docs/ops/README.md)，核实当前环境。历史部署与各模块旧决策见 [原始记录](docs/ops/2026-12-24-workbench-history.md)，其中相对路径以仓库根目录为准。

## 本地验证

- 使用 Node 24。另起临时 `DSH_HOME` 和端口，保留 3180、8896 的既有服务。测试使用本地模拟模型，付费调用、真实生图或线上变更另行确认。
- 审查前运行 `node scripts/review-scope.mjs <基准>`，核对新增文件。按范围运行 `node scripts/check.mjs --changed <基准>` 或 `--only <包路径>`。提 PR 前运行 `node scripts/check.mjs --install`，按任务卡记录结果、跳过项及未验证风险。

## Maintaining this file

Keep this file for knowledge useful to almost every future agent session in this project.
Do not repeat what the codebase already shows; point to the authoritative file or command instead.
Prefer rewriting or pruning existing entries over appending new ones.
When updating this file, preserve this bar for all agents and keep entries concise.
