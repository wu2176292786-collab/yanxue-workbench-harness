# TASK-0.1 初始化 git 仓库（DEPLOY-PLAN.md M0）

工作目录：/Users/wuliang/orca/workspaces/yanxue-workbench/harness-poc（注意：不是当前 cwd 的"主体"仓库，是其**兄弟目录**，绝对路径操作）

## 任务
1. 在 harness-poc 初始化 git 仓库（它目前不是 git 仓库）
2. `.gitignore`：node_modules、dsh-home/sessions、dsh-home/cache、*.env、截图目录 shots/、runtime/node_modules、.tools、日志与临时文件、系统垃圾（.DS_Store）
3. 首个提交 + 分支约定（main 主干 + task/<ID>-<简述> 任务分支）写入 `CONTRIBUTING.md`（含 DEPLOY-PLAN 第 7 节协同规则摘要：目录所有权、禁改 upstream/、密钥禁令）
4. 用 gitleaks（或 trufflehog/手工 grep 兜底）扫描确认无密钥被纳入版本；发现密钥则移出历史并报告
5. upstream/ 如果体积大或为副本，评估是否纳入版本控制还是 gitignore + 文档说明获取方式——给出决策并说明理由

## 验收
- `git status` 干净；gitleaks 扫描零泄密；CONTRIBUTING.md 存在
- 报告写入 harness-poc/docs/deploy/task-0.1-report.md，task-update completed 汇报
- 注意：dsh-home/ 下可能有运行态 profile 配置（含用户已配置的密钥！）——必须仔细甄别哪些该入库（profile 结构）哪些绝不能入库（密钥、sessions）
