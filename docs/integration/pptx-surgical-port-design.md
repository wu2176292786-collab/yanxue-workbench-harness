# PPTX 手术式精修引擎移植设计（YanxueAgent → harness-poc）

> 来源：同事仓库 https://github.com/ZJiaYi106/YanxueAgent（已获授权，此前 export.ts 已有改编先例）
> 决策记录：2026-12-11 用户拍板——路线「移植精修引擎进插件」，优先目标「手册/方案对话式精修」。
> 本地参考副本：`/tmp/yx-agent-colleague`（depth-50 浅克隆，非长久存放，正式移植后删除）。

## 一、核心架构洞察（决定了移植什么、不移植什么）

同事引擎分两层：

```
上游：自然语言指令 → [内部 LLM 调用] → zod 校验的手术补丁 JSON
下游：补丁 JSON → applySurgicalPatchToSlideXml（纯确定性 XML 操作）→ 新 XML
```

**下游完全是确定性的**——jszip 开包、XML 字符串手术、封闭公式位移、zod 校验，
里面没有任何 LLM 调用。LLM 只在上游把「把标题改成红色」翻译成结构化补丁。

harness 的架构里 **agent 本身就是 LLM，且拥有完整对话上下文**。因此移植方案：

| 同事的部件 | 移植决策 |
|---|---|
| 手术补丁 zod schemas + applySurgicalPatchToSlideXml 及全部操作执行器 | **原样移植**（约 1400 行确定性代码，改 import） |
| parseSpTreeDirectElements（元素大纲解析） | **原样移植**——它是 agent 的「眼睛」，工具输出给 agent 看 |
| pptxSlideOrder.ts（sldIdLst 真实放映序解析，86 行） | **原样移植** |
| 快照备份/撤销（backupSlideSnapshot/restoreSlideFromBackup，每页 5 份） | **原样移植**，存储路径适配 harness workspace |
| 内部 LLM 调用层 + 自检纠偏重试循环 + 0 字节守卫提示词 | **不移植**——agent 直接生成补丁；工具如实返回 xmlChanged/计数，agent 在对话中自我纠偏（比原设计更省一次 LLM 调用、更快、上下文更全） |
| pptxImageEditor（in_place_edit/fresh_generate 图像替换，519 行） | 二期，接 harness 已有的生图链 |
| pptxSlideDeleter / pptxStyleEditor | 二期 |
| Project/WorkBuddy 文件定位 | **不移植**——改为 harness 工件路径直传 |

这个切分是本次移植最重要的决策：**工具只做确定性的事并诚实汇报计数，
理解与纠偏全部留给 agent**——与 harness「诚实优先」哲学一致。

## 二、格式鸿沟与前置条件

手术编辑只能作用于 PPTX（画布式绝对定位，原子操作可定义）。
现状：study-manual 产出 DOCX+PDF（python-docx 流式排版），**没有 PPTX 生成能力**。

因此必须先有 PPTX 生成。同事的 `lib/export/vectorPrint.ts`（1205 行）+
`pageLayout.ts`（75 行）是 A5 竖版手册 PPTX 渲染器（pptxgenjs），
但它绑定他们的 Project 数据模型。**决策：不整体移植，而是给 study-manual
的 render-spec 新增一个 PPTX 渲染后端**（pptxgenjs），版式参考 vectorPrint 的
A5 竖版规范。同一结构化手册内容 → DOCX/PDF/PPTX 三态输出。

## 三、分期实施计划

### Phase 1 — PPTX 渲染后端（study-manual）
- render-spec（十章手册结构）→ pptxgenjs → A5 竖版 PPTX
- 版式参照 vectorPrint：封面/目录/日程/任务卡/评价页的分区坐标体系
- 验收：真实手册内容生成 PPTX，肉眼比对排版质量达标
- 依赖：新增 pptxgenjs（同事用 pptxgenjs@3.x，注意选 ≥7 天前发布的版本）

### Phase 2 — 手术内核移植（新插件 study-deck-studio 或并入 study-manual）
- 移植文件清单（从 /tmp/yx-agent-colleague/lib/workbuddy/）：
  - pptxXmlSurgicalEditor.ts 的确定性部分（约第 42–1700 行剥离 LLM 段）
  - pptxSlideOrder.ts 全量
  - slideEditUtils.ts 按需
- 适配层：
  - LLMRuntimeConfig/ChatMessage/Project import 全部剥离
  - 快照目录：harness workspace 下 `.deck-snapshots/<artifact>/<page>/`（每页 5 份滚动）
  - 路径入参：工件绝对/相对路径直传
- 测试：pptxgenjs 生成 fixture PPTX（多元素多页），覆盖
  文字替换/样式/位移/互换/删除/渐变/撤销还原/越界检测

### Phase 3 — Agent 工具接线
三个工具（schema 设计原则：补丁结构即同事的 zod schema，文档写透）：
1. `study_inspect_slide`：输入 PPTX 路径+页码 → 输出元素大纲
   （索引/类型/坐标/文字摘要/超界与重叠标注）——agent 的「眼睛」
2. `study_edit_slide`：输入 PPTX 路径+页码+补丁 JSON → 确定性执行，
   如实返回各操作计数+xmlChanged；写入前自动快照
3. `study_undo_slide`：撤销某页到最近快照
- 技能文件：教 agent「先 inspect 再 edit、补丁索引必须来自最新 inspect、
  xmlChanged=false 时检查索引是否过期」
- 验收：对话中「把第 2 页标题改成红色」「撤销」端到端走通

### Phase 4（二期，不在本次范围）
- pptxImageEditor 移植（接 harness 生图链）
- 方案（proposal）PPTX 横版展播厅形态
- 截图定位（多模态）——需 harness 多模态输入链支持

## 四、风险与注意

1. **许可证/授权**：同事已授权改编（有 export.ts 先例）；移植文件头部保留出处注释。
2. **pptxgenjs 生成的 XML 结构**：手术编辑器按 PowerPoint 真实 XML 编写，
   pptxgenjs 产出可能简化——Phase 2 测试必须用 pptxgenjs 生成物做 fixture，
   而不是用 PowerPoint 文件，确保闭环节奏一致。
3. **并发工作线**：另一路并发工作在动 image workbench/study-trip 等，
   移植限定在 study-manual/新插件目录，避免文件冲突。
4. **部署链**：study-manual 在实例镜像内（非 study-backend），走标准
   rsync+镜像构建+publish 链；rsync 必须 `--exclude 'deploy/cloud/.env' --exclude 'data/'`。
5. **版本钉子**：pptxgenjs/jszip 选发布时间 ≥7 天的版本。
