# harness-poc — Agent 工作指南

用户的 **dsh（DeepSeek Harness）Agent 工作台**（3180 端口），是后续所有开发的主战场。兄弟项目 `../主体/`（5178 研学实践宝）已停止开发，进入维护态。

## 关键事实

- 研学领域知识的单一事实源**暂时**在 `../主体/server/agent-knowledge/`（`plugins/study-manual` 运行时直读，见 src/index.ts 的 KNOWLEDGE_DIR）——**待办：迁入本仓库**
- 研学相关插件在 `plugins/`：study-material-design（物料）、study-manual（手册 DOCX/PDF）、study-agui-bridge、study-execution-canvas；改完插件要 `npm run build` + 重启 3180
- profile 配置：`dsh-home/profiles/study/cordis.patch.yml`（⚠️ 内含 web 搜索/抓取的 pin 配置注释，不要改错）
- 完整项目状态与待办队列：`../主体/AGENT-V2.md`（战略转向记录在最顶部）

## 待办（按优先级）

1. **知识对齐+手册质量门**——详见 `../主体/AGENT-V2.md` 待办段（五维度质量门 + 12模块vs十章分工 + 排版欠账）
2. **知识文件迁入本仓库**——迁移后改 study-manual 的 KNOWLEDGE_DIR

## 铁律

- 诚实优先：失败如实报告，不伪造状态
- 用户是研学机构运营人员：最终交付物面向学校/家长，排版和内容标准按中文印刷惯例
- 费用红线：image-gen 连真实付费 provider，测试不生图
