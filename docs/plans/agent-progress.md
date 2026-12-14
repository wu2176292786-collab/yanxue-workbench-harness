# 策划工作台执行记录

对应 [打磨计划](研学策划工作台_Agent打磨计划.md)。各项用独立分支、工作树和草稿 PR 依次叠加，评审后按依赖顺序处理。未部署，未触发付费操作。

## 0 · 2026-12-14 基线

完整克隆发布分支 fix/planning-handbook-tool-json-20261214，HEAD 6dbd4d2。远端默认分支 task/cloud-wave2，198b799。Node 24.15.0，分别在以下包运行 npm ci 和 npm test。

|包|通过|跳过|失败|
|---|---:|---:|---:|
|study-mock/server|270|9|0|
|services/spawner|160|0|0|
|plugins/study-planning|72|0|0|
|plugins/study-context-hub|33|0|0|
|plugins/study-deck-studio|88|0|0|
|plugins/study-material-design|89|0|0|
|plugins/study-execution-canvas|56|0|0|

跳过数据库相关测试，未提供测试库。gitleaks 8.28.0 对暂存改动执行扫描。
