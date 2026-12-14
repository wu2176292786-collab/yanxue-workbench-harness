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

## 1 · 身份边界

[契约与静态工具清单](../deploy/contracts/study-browser.md)。无身份头且无证明的确认请求在基线返回 200，修复后返回 403。新增签名成功、篡改、过期、重放及审批回归。后端 272 通过、9 跳过，Spawner 160 通过，策划 73、物料 89、文稿 88 通过。修改包构建通过，Spawner 和插件类型检查通过。线上动态工具和完整实例操作未验证，未部署。

## 2 · 评测与 CI

五类共 30 个任务，运行 node evals/planning/run.mjs 全通过。负面六题仅验证参考轨迹与后端保护，模型通过率未测。默认 CI 不接模型，代码风格检查限定 PR 改动文件，评测脚本另用 Prettier。真实评测按 [评测说明](../../evals/planning/README.md) 单独批准，写作需人工复核。远端必过规则需仓库管理配置。

## 3 · 统计与观察

新增 mutate 汇总、客户端事件和逐条改写计数。后端和策划包构建、测试、类型检查及 30 条回放通过。首轮 Linux CI 缺 Pillow，已在评测分支补装。用户已安排观察，参见[现场观察单](operator-observation.md)。尚无实际基线。用户允许真实文本评测，等待可用测试网关，仍禁止真实生图。

## 4a · 规则收敛

技能 11409 → 1798 字节，调用顺序留在技能中，工具摘要缩短，后端拒绝覆盖时给出工作台核对或建议路径。后端和插件测试、构建、插件类型检查通过，30 条回放无退步。合并前仍须同条件模型评测和抽查。

## 4b · A5 交付

付费、插画、渲染、任务持久化和运行时装配提至 src/student-a5/delivery。策划保留草稿、来源和进度。服务端构建、完整测试、30 条回放通过。单实例任务日志限制保留。合并前需真实模型对照。

## 4c · 插件接口

通过各包 exports 提供 execution-state、showcase-policy、document-api，使用本地构建依赖。七处跨插件 src 引用全部消除。策划和文稿插件测试、类型检查、构建及 30 项回放通过。待真实模型对照。
