# SPIKE-03 gVisor 兼容性验证（DEPLOY-PLAN.md M0，推荐 Devin）

工作目录：/Users/wuliang/orca/workspaces/yanxue-workbench/harness-poc（绝对路径）。技术验证任务。

## 背景与硬约束
目标架构用 gVisor（runsc）跑用户实例防容器逃逸。**但本机是 macOS**——runsc 只跑在 Linux 上。你需要先解决 Linux 环境：优先尝试 lima（`brew install lima`，template 带 containerd/docker）或 UTM/multipass 虚机；在 VM 内装 runsc + docker runtime 配置。评估各环节耗时，若 lima 路线 2 小时内走不通，改为"静态分析 + 文档结论"降级交付并明确标注未实测项。

## 验证内容（VM 内）
1. 用最简 node:24 镜像 + runsc 跑 harness 的依赖形态：node-pty（harness 终端功能）、bwrap 沙箱、子进程 spawn、fs 文件监听（chokidar/fsevents 在 linux 是 inotify）哪些可用哪些坏
2. 把 harness 跑起来（可用 harness-poc/runtime 的 node_modules 复制进容器或镜像内 npm install 最小集），验证 `dsh` 启动 + web UI 可访问
3. 不可用时给出 harness 侧沙箱配置的降级方案（harness 内置 bwrap 沙箱在 runsc 里嵌套的问题如何处理）

## 交付
- harness-poc/docs/deploy/spike-03-report.md：runsc 下可用/不可用清单、降级配置建议、对 TASK-1.2 镜像设计的输入
- 若 Lima/VM 路线失败：报告里说明卡点 + 建议"云服务器上再做实测"的替代计划
- 不花任何模型 API 费用；不动 3180；task-update completed 汇报
