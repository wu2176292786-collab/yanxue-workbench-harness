# 任务登记与交付

## 查找任务

当前使用仓库内的 Markdown 任务卡。按 ID 在 `docs/deploy/taskspecs/` 查找，按卡片引用读取需求、验收条件和设计决策。用户提供外部 Issue 时保留链接和原编号。查不到编号时以用户指定的文档或已确认的范围为准，明确记录所用基准。

## 开始与交接

1. 先用 `git worktree list` 和 `git status -sb` 核对所在任务。新任务从确认过的基准创建同名工作树与分支。例如 `git worktree add -b task/env-02-checks ../env-02-checks <基准>`。本地没有远端主干时使用明确的提交号。
2. 在新工作树登记任务卡，例如 `docs/deploy/taskspecs/env-02-checks.md`。写明任务 ID、来源、基准、变更范围、验收行为、验证命令和剩余事项。依赖其他未合并分支时注明先后顺序。
3. 实现时用 `node scripts/check.mjs --changed <基准>`，初次安装可加 `--install`。审查前运行 `node scripts/review-scope.mjs <基准>`。它只列路径，发现未跟踪文件返回 1，基准无效返回 2。逐个核对后用 `git add -- <路径>` 纳入本任务，保留无关文件。审查同时看 `git diff <基准>...HEAD` 和 `git diff HEAD`。
4. 本地验证后更新卡片并在提交说明中带上任务 ID。按 [贡献指南](../../CONTRIBUTING.md) 交付 PR。区分本地通过、已合并和已部署，只有对应操作实际完成才更新状态。
