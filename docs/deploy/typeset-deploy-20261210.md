# 公文式排版改版部署记录（2026-12-10 夜，typeset）

## 部署内容

harness-poc 提交见仓库（typeset 一波）：

1. **公文式排版改版**（python office 引擎 + render-spec）：
   - 标题墨色化：python-docx 模板的主题色下边框/下划线/斜体显式清除，标题字号层级化（title 22 / h1 15 / h2 13 / h3 12）
   - 中文公文行距固定磅值（正文 26pt / 单件 28pt），首行缩进走 OOXML `firstLineChars`（= chars×100）
   - 表格 0.5pt #808080 全线框、表头浅灰 #F2F2F2（去蓝灰）、单元格边距、行禁跨页（cantSplit）
   - A4 装订线边距（左 2.8cm，正文宽 15.8cm）、页眉灰字 9pt 带下框线、「— N —」公文页码
   - 手册表格列宽全部重排到 15.8cm（日程负责人 2.0cm 不再竖排）
2. **结构修复**：新增 `study_generate_document` 工具——单件文件（通知/预案/告家长书）扁平章节结构，章节自动编「一二三」，支持落款与另页回执（自动裁剪线）。手册永远走 `study_generate_manual`，SKILL 与写作规范双向划定边界（此前通知被迫套十章手册骨架）。
3. **E4b 行话过滤补强**（patch-chat-text.mjs）：动词式版本控制解说（`expectedRevision 填/设为/更新为 N`）+「正在准备调用」独立成句时过滤（带宾语如「调用车辆」不误伤——首轮实现曾误伤，测试抓住后锚定行首/句号边界）。

## 部署链

- 11 文件 sha256 全过（python×2、render-spec、index、simple-doc×2+test、guide、SKILL、patch×2）
- 镜像 `yx-harness:typeset-20261210`（amd64，nohup detached 构建）；镜像内实证 5 项：simple-doc 工具注册 ×1、firstLineChars ×1、公文页码 ×2、E4b 补丁 ×1、墨色化 ×1
- `.env` 切换 + spawner recreate + republish（303）→ `inst_0cee9339c411d003` 滚到 typeset 且 healthy
- 平台插件 trip-workflow 删旧传新（pp_3b005f25f2ceda98 → 新版，303 plugin_added；**注意插件 ID 每次上传会变**，删前先列 `/admin/plugins` 确认）
- **预热池主动重建**：destroy 旧 nobudget 预热实例（`inst_fa12ad1d026bfe42`）+ 重启 spawner 触发 replenishPrewarm → 新预热实例 `inst_df6fcb18ed87e98c` 用 typeset 镜像就绪。教训：republish 的 refreshLiveInstances 只滚有 user_id 的实例，预热实例必须手动处理；且 replenishPrewarm 只在启动/dispose/认领时触发，手工 docker rm + DELETE 行不会自动补
- 生产冒烟：实例内跑 runner.py create_document + libreoffice-kit convert——DOCX 38KB / PDF 32KB 生成成功，`missingFonts` 报 宋体/黑体/Times 但嵌入字体实证为 NotoSerifCJKsc + LiberationSerif（fontconfig 替换生效，`missingFonts` 是字体名直查、不代表渲染结果）
- ⚠️ 小瑕疵（存量，未修）：黑体落到了 NotoSansCJK**jp**-Regular 而非 sc（ttc 顺序），常用汉字同形，骨/直/关等字形有日式差异

## ⚠️ 部署中事故：磁盘 100% 打爆 postgres

- 构建完成后 pg checkpointer 因磁盘写满 SIGABRT 崩溃 → WAL 恢复循环 PANIC「No space left on device」→ spawner 无限重启报「数据库表结构尚未初始化」（误导性文案：实际是连接被拒被 catch 吞掉后统一报迁移未跑）
- 处置：`docker builder prune -af` 释放 31.41GB 构建缓存（178G 盘 100%→85%），pg 自愈、spawner 恢复
- **数据零损失**（WAL 恢复完整）；事故时段约 4 分钟（15:38-15:42 UTC），期间入口站与实例 API 502
- 教训：本云盘 178G 常年高位运行，**每次镜像构建前必须先 prune 构建缓存**；spawner 的「表结构尚未初始化」文案应改为区分连接失败与真未迁移（已知问题，未修）
- 磁盘大头仍是别的项目停止容器（chatwiki 全套等），本次未动

## 镜像保留策略执行

删除 nobudget/mfix/efix 三标签，当前仅存 `typeset-20261210` 一个。**注意：误删了 efix（上一个回滚点）**——保留策略应为「当前+上一个」，本次操作把上一个也删了；回滚路径为 git 历史重建（约 7 分钟构建），记录在案。

## 验证状态

- 本地：插件测试 23/23、patch 测试 8/8、tsc 干净、tsdown 构建通过
- 生产实例冒烟：python 引擎 + libreoffice 转换链在 typeset 镜像内真实跑通
- **排版改版的真实端到端验证并入压力测试**（多账户完整工作流含行前通知排版步骤）
- 运维会话 `deploy-typeset-20261210` 使用后已吊销（见压测文档收尾）
