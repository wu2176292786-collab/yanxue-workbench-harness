# P14B git 账目清理 + 右侧状态栏收起后无法重新打开修复

工作目录 /Users/wuliang/orca/workspaces/yanxue-workbench/harness-poc（git）。不动 upstream/ 目录本身。3180 运行中，重启后必须确认能起且把新 token 写进汇报。

## 任务一：git 账目清理（先做，是后续一切的基础）
现状混乱，需要理顺：
1. `main` 停在 143603f（部署暂停存档），而 task/p14-materials（当前 checkout）包含后续全部工作。查明 task 分支链的 ancestry（workspace-v1/p11/p12/p14 是否线性相连、是否包含部署存档 commit），把全部已验证工作合并进 main，使 main 成为唯一事实源。有冲突如实汇报不硬解。
2. 工作区有一批**未提交但正在线上运行的改动**（运行时验证过是好的）：dsh-home/profiles/study/cordis.patch.yml（web 搜索 pin 配置重构+文档化）、plugins/study-material-design/cordis.patch.yml、shell.tsx/shell.css.ts（侧栏插件列表可展开看简介）、plugins/study-manual/ 若干。逐个审查 diff，合理的按逻辑分组提交（commit message 说明来源是"线上运行但未落账的 worker 改动"），发现可疑/实验性的不提交并报告。未跟踪文件（AGENTS.md 等）甄别后纳入或忽略。
3. 最终状态：main 干净、working tree 干净、所有分支可留档。写一节"git 账目审计"进报告。

## 任务二：右侧状态栏收起后无法重新打开
用户报告：研学 Agent 对话页右侧状态栏（显示"环境 / default-workspace"的面板）收起之后，界面上没有任何地方可以重新打开它。
1. 先定位这块面板是 harness 核心 web client 还是插件 shell 控制的——查 plugins/study-material-design/src/client/shell.tsx 及相关 shell 体系、dsh-home 配置、以及 harness web client 的扩展点（UI slots/client modules）
2. 原则不改 upstream/；优先用 shell/插件层的手段补上"重新展开"入口（收起后留一个边缘把手/按钮，或记住偏好在顶栏加开关）
3. 如果证实只能改核心才能实现，评估最小 patch 方式并如实报告取舍，不硬改
4. playwright 实测：收起→重新打开→状态保持，截图留证

## 验证
git log/状态干净截图；typecheck/build 不回归；后端测试过；报告 harness-poc/P14B-REPORT.md；task-update completed 汇报（含新 token 若重启）
