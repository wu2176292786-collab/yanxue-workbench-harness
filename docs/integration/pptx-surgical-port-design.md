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

## 五、实施记录（2026-12-11，Slice 1 已落地）

落地位置：`plugins/study-deck-studio/`（独立新插件，未动任何并发改动文件）。

新增文件与原因：

| 文件 | 原因 |
|---|---|
| `src/kernel/pptxXmlSurgicalEditor.ts` | 移植确定性 XML 手术内核（剥离 LLM 层/快照/目标文件定位），是精修能力的全部核心 |
| `src/kernel/pptxSlideOrder.ts` | 移植真实放映序解析，避免删页后页码错位 |
| `src/deck-file.ts` | 按 harness 格式重写路径安全、原子写、每页快照与撤销 |
| `src/tools.ts` | 四个工具；补丁校验、快照、如实回报 |
| `src/index.ts` / `cordis.patch.yml` / `package.json` / `tsconfig.json` / `tsdown.config.ts` | 插件骨架 |
| `skills/study-deck-studio/SKILL.md` | 教 Agent 先看再改、按 run 改字、不动没点名的元素 |
| `tests/fixture.ts` / `tests/surgical.test.ts` | 回归测试（pptxgenjs 生成 fixture） |
| `scripts/verify-render.mjs` | LibreOffice 真实渲染校验（手动跑，不进 npm test） |

相对本设计第三节的偏差（都有实测依据）：

1. **快照与撤销自己重写**，没有照搬 `backupSlideSnapshot`：他那套挂在 workbuddy 的 syncDir 且靠「猜哪个文件是当前 PPTX」，harness 里改为显式 `deckPath` + 限定在 `deckRoot` 内；撤销成功后消费该快照，因此可以连续往回撤销。
2. **多 run 富文本**：原实现无条件压平为单 run（spike 实测硬伤）。现在支持 `newTextRuns` 按 run 替换；只给整段文本时如实返回 `flattenedRunCount`，段数对不上直接报错。
3. **元素大纲不再截断到 140 字**（spike 实测硬伤），工具层自己决定展示长度并在截断时明说。
4. **清洗补丁不再静默丢弃缺字段条目**：原实现会丢掉不完整的指令却让上层报成功，现在明确拒收（`incomplete_patch`）。
5. **`autoCompleteMissingAdditionPatch` 默认不启用**（靠中文正则猜新增词），需 Agent 显式置 `autoCompleteAdditions: true`，且结果写明系统补了什么。

实测结果：`npx tsc --noEmit` 通过；`node --test tests/*.test.ts` 14/14 通过；`node scripts/verify-render.mjs` 5/5 通过（改后标题与价格出现在 LibreOffice 渲染出的 PDF 文字里，第二页未变）。**未做 Microsoft PowerPoint 兼容性验证（本机无 PowerPoint）。**

未落地（仍排队）：PPTX 生成后端、展播厅、局部修图（生图密钥 401 阻塞）、质检自动修复、跨项目记忆、实时天气、样板视觉风格提取、多模态截图、图像主备容灾。

## 六、实施记录（2026-12-11，Slice 2 已落地：PPTX 生成后端）

落地位置同 Slice 1：`plugins/study-deck-studio/`。

新增文件与原因：

| 文件 | 原因 |
|---|---|
| `src/kernel/vectorPrint.ts` | 移植同事仓库 `lib/export/vectorPrint.ts` 整份矢量排版引擎（1205 行），版式逻辑未改 |
| `src/kernel/pageLayout.ts` | 移植三种版面规格（横版 16:9 / 竖版 A4 / A5） |
| `src/manual-sections.ts` | 手册 JSON → 章节 markdown + 封面事实（只填真实字段） |
| `src/deck-generate.ts` | 校验 → 生成 → 落盘 → 自检（重开文件数页数、查文字越界） |
| `src/tools.ts` 新增 `study_generate_deck` | 生成工具；返回下载链接与自检结果 |
| `src/index.ts` 新增 `/study-deck` 路由 | 让生成的 PPTX 有真实下载链接，供 `study_planning_record_artifact` 登记 |
| `tests/generate.test.ts` / `scripts/verify-generate-render.mjs` | 生成侧回归与真实渲染校验 |

关键决策：

1. **手册模型不另立一套**：直接 import `plugins/study-manual/src/manual-schema.ts` 的 `Manual` 与 `validateManual`（单一事实源），tsdown 打进 `lib/`，运行时无跨插件依赖。
2. **引擎吃 markdown，所以适配层产出 markdown**：他的排版引擎本来就是 `### 标题 / 要点 / |表格|` 三种块；适配层把十章手册映射成 10 个章节。有表格的节和要点的节必须分开——引擎遇到表格会把其余要点压到页面底部小框。
3. **不编造事实**：封面信息卡、天数、联络电话只来自手册真实字段；原实现的「待定学校 / 学生 0 人 / 1 日研学实践」兜底全部去掉。
4. **自检不是装饰**：生成后用手术内核重新打开文件数页数、查文字越界，越界与目录装不下都写进 warnings。

相对原实现的版式修正（实测）：目录页行高原为写死值（横版 0.66in），放满 10 章时最后一行底边 7.62in > 页高 7.5in；改为按可用高度反推行高后，自检 0 越界。

顺带修复（否则本插件测试跑不起来）：`study-manual/src/manual-schema.ts` 与 `src/office-runtime.ts` 各有一处构造函数参数属性，Node 的类型剥离模式不支持（`ERR_UNSUPPORTED_TYPESCRIPT_SYNTAX`）。改成显式字段后，study-manual 自己的测试从 32 过 3 挂变为 43/43 通过。

实测结果：`npx tsc --noEmit` 通过；`node --test tests/*.test.ts` 20/20 通过；真实手册样例横版生成 31 页、0 处文字越界、0 条警告；`node scripts/verify-generate-render.mjs` 6/6 通过（LibreOffice 渲染出的文字里十章、表头、封面标题都在，没有占位假数据）；构建产物 `lib/index.js` 实测可生成 31 页。**未做 Microsoft PowerPoint 兼容性验证（本机无 PowerPoint）。**

未落地（仍排队）：展播厅、局部修图（生图密钥 401 阻塞）、策划数据 → 方案 PPT 的映射、质检自动修复、跨项目记忆、实时天气、样板视觉风格提取、多模态截图、图像主备容灾。

## 七、实施记录（2026-12-11，Slice 3 已落地：策划数据 → 方案 PPT）

落地位置同前两个切片：`plugins/study-deck-studio/`。

新增/改动文件与原因：

| 文件 | 原因 |
|---|---|
| `src/deck-source.ts` | 抽出 `DeckSource`/`DeckSection` 与 markdown 拼装零件、金额/数量格式化，手册与策划两条取数路径共用 |
| `src/proposal-sections.ts` | 策划快照校验 + 「只翻译不创作」的章节映射 + 诚实 warnings |
| `src/deck-generate.ts` | 抽出 `buildDeckFromSource`（两种数据源共用生成与自检）、`proposalDeckCopy`、`generateProposalDeck` |
| `src/tools.ts` 新增 `study_generate_proposal_deck` | 策划数据 → 方案 PPTX；返回 `inputRevision` 供登记成果 |
| `src/kernel/vectorPrint.ts` | 移植改动⑥：章节多于目录上限时，目录页补一行「另有 N 章未列在目录」 |
| `tests/proposal-fixture.ts` / `tests/proposal.test.ts` / `scripts/verify-proposal-render.mjs` | 回归与真实渲染校验 |

关键决策：

1. **取数不重复实现**：工具吃 `study_planning_get`（`includeProposal: true`）的返回结果，由 Agent 传进来；不在本插件里再调一次后端（凭据、租户、版本校验都在 study-planning 里，且那边文件正被并发修改）。
2. **形状不对就拒收，不凑合**：缺 `revision`、缺 `budget`/`quality`/`proposal`、或者传成了手册 JSON，都直接报错且不写文件——金额、版本号、方案正文是要写进 PPT 的事实，猜错一个字就是错的事实。
3. **不 import backend/study 源码**：按快照结构重新声明类型；后端口径（类别名、价格来源名、成果类型名、`yuan`/`quantityText`）在插件里本地镜像，`tests/proposal.test.ts` 拿后端真实导出逐个比对，防止两边走样。
4. **诚实口径照搬后端导出件的做法**：没写的模块不排章节、过期模块在章节开头标【已过期】、待确认的需求加「（待确认）」、没有单价的成本项写「未核算」（绝不写 0）、缺模块或有过期模块时封面写「草案」，并在 warnings 里逐条说明。
5. **表格节与要点节分开**：模块正文里既有正文又有 markdown 表格时，拆成「模块」和「模块 · 表格」两节——引擎遇到表格会把其余要点压到页面底部小框。模块正文里的一级/二级标题会被引擎丢掉，统一降成小标题；开头重复的模块大标题不排第二遍。
6. **目录诚实化**：方案 PPT 通常有 20 章左右，超过目录上限（横版 10 / 竖版 8）。原来只是少列几章，读的人不知道后面还有内容；现在目录末尾补一行「另有 N 章未列在目录：…」，并为它预留高度。

实测结果（真实策划快照：3 天行程、4 项资源、6 个成本项含 1 项未核算、11/12 个模块、5 个模块过期）：

- `npx tsc --noEmit` 通过；`node --test tests/*.test.ts` 27/27 通过（新增 7 项：口径一致性、章节映射、诚实口径、生成真实 PPTX、生成→精修→撤销往返、拒收不写文件、同名不覆盖）。
- 横版生成 30 页、竖版 A4 生成 26 页，自检均为 0 处文字越界；行程、资源、成本三张表都是原生表格页。
- `node scripts/verify-proposal-render.mjs` 20/20 通过（LibreOffice 转 PDF 后抽文字核对：每章都在、三张表表头在、未核算/待确认/草案/目录提示都渲染出来了、没有占位坏值）。
- 目检封面、目录、行程表、成本表、模块表格页、质检页：无溢出、无遮挡，中文字体正常。

**未做 Microsoft PowerPoint 兼容性验证（本机无 PowerPoint）。插件仍未接入线上 3180。**

未落地（仍排队）：展播厅、局部修图（生图密钥 401 阻塞）、质检自动修复、跨项目记忆、实时天气、样板视觉风格提取、多模态截图、图像主备容灾。
