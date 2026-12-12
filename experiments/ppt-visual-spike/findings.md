# Technical Spike 报告：HTML 设计稿 → 生图背景 → 原生 PPTX → 手术式编辑

> 日期：2026-12-11｜目录：`harness-poc/experiments/ppt-visual-spike/`｜未改动任何生产代码
> 结论先说：**管线本身成立，但有两个必须先解决的前置问题（编辑接口的富文本缺陷、字体一致性），生图背景这一环本次未能验证。**

---

## 1. 实验环境

| 项 | 值 |
|---|---|
| 机器 | macOS（darwin-arm64），Node v24.15.0，npm 11.12.1 |
| 浏览器渲染 | Playwright-core 1.56.1 + 本机 Google Chrome（`channel: chrome`，未下载额外浏览器） |
| PPTX 生成 | `pptxgenjs@4.0.1`（与同事仓库同版本） |
| 图像处理 | `sharp@0.34.4` |
| 真实文件渲染 | Docker 容器 `ppt-spike-render`（debian:bookworm-slim + **LibreOffice 7.4.7.2** + poppler-utils） |
| 容器字体 | `fonts-noto-cjk` + `fonts-liberation`，并挂载生产 `deploy/images/harness/fonts.conf`（微软雅黑/黑体 → Noto Sans CJK SC） |
| Microsoft PowerPoint | **本机没有，未做任何 PowerPoint 兼容性验证** |
| 手术内核 | 同事仓库 `YanxueAgent` 的 `pptxXmlSurgicalEditor.ts` 等 3 个文件原样副本 + 桩（LLM 层不移植） |
| 实验页面 | 真实业务内容：研学手册「第一天｜响水河：水的溶蚀现场」（取自 `plugins/study-manual/examples/karst-geology-3d.json` 的真实手册数据），1920×1080 逻辑画布 |

实验页面包含：中文主标题、中文多行正文（含加粗/斜体）、中英混排、4 组数字+单位、4 列日程表、右侧艺术插画区、明确的左侧文字安全区。

---

## 2. 现有项目审查结果（详见 `audit.md`）

- **主体（5178）没有任何 PPT 能力**；生图 provider 代码齐全（含 mask 语义）但**密钥已失效**。
- **harness-poc（3180）只有 DOCX→PDF**，PPTX 能力仅存在于 2026-12-11 提交的移植设计文档里。
- **真正的「现有 PPT 系统」是同事仓库 YanxueAgent**：原生坐标驱动的 pptxgenjs 渲染器 + 确定性 XML 手术内核 + 图生图配图链。**它没有 HTML→PPTX 这条路**，HTML 只用来出 PDF。
- 可直接复用：手术内核（本次已实测可用）、16:9 版面规格、生产字体映射、edits+mask 接口契约。

---

## 3. 三个核心技术假设

| 编号 | 假设 | 结论 |
|---|---|---|
| **H1** | 生图模型能在「去文字草稿」上保持构图，并留出干净的文字安全区 | **未验证（阻塞）** |
| **H2** | Playwright 测量 → pptxgenjs 能把 HTML 设计稿还原成可编辑 PPTX，位置偏差 ≤5px | **部分成立**：元素框几何 0.01px；可见墨迹 3–8px |
| **H3** | 现有手术式编辑引擎能直接操作 pptxgenjs 生成的 PPTX | **部分成立**：位移/填充/删除/撤销/换背景全通；**多 run 文本编辑会破坏格式** |

---

## 4. 实验 A：Playwright 渲染与布局测量 —— ✅ 通过

**方法**：`slide.html`（手写 HTML/CSS/SVG）→ Playwright 截 `preview.png`；注入 `[data-el]{visibility:hidden}` 截 `visual-guide.png`；在隐藏前后各测一次几何；用 sharp 按元素框生成 `safe-zone-mask.png`。

**实测数据**

| 项 | 结果 |
|---|---|
| 测量元素 | 13 个（12 文本 + 1 表格） |
| 字段覆盖 | `elementId / elementType / x / y / width / height / text / fontFamily / fontSize / fontWeight / lineHeight / letterSpacing / color / textAlign / zIndex` 全部具备，另附行盒（`lines`）、段落与行内片段（`blocks[].fragments`）、表格列宽/行高/单元格样式 |
| 隐藏文字后的布局漂移 | **0 px（13/13 元素）**——`visibility:hidden` 不触发重排 |
| 坐标基准 | 相对 `#slide` 画布（不是浏览器窗口），画布 1920×1080 |
| 耗时 | 1.1–3.1 s（含字体就绪等待） |

**成功案例**：正文 5 行行盒逐字符重建成功（含跨 `<b>`/`<i>` 的行内片段），表格 4 行 × 4 列的列宽/行高/单元格样式全部拿到。
**踩到的坑**：第一版按「行顶 y 差 <4px」合并行盒，导致「120」和「人」被拆成两行（不同字号的行内片段顶边不同）；改成「垂直重叠比例 ≥0.4」后正确。

---

## 5. 实验 B：生图模型构图服从度 —— ⛔ 阻塞（0 次成功生成，0 费用）

**阻塞原因（全部实测，不是推测）**

| 路径 | 实测结果 |
|---|---|
| 项目现有 provider（`主体/server/config.local.json` → `https://www.mlai.online/v1`，`gpt-image-2.6-flare`） | `GET /models` 与 `POST /images/edits` 均返回 **HTTP 401 `INVALID_API_KEY`**（记录在 `output/image-runs.json`） |
| harness 生图网关（持有真实上游密钥） | 本地未运行；`deploy/gateway/` 只有 `.env.example`，真实密钥不在仓库 |
| 项目另一个生图 provider（MiniMax） | `src/providers/minimax.ts:46` 明确 **不支持参考图/图生图**，无法验证构图服从度 |
| 本机可用的替代生图工具 | 返回 **403「需要验证账号」**，不可用 |

因此：**方案 A（无文字草稿 + 统一风格提示词）与方案 B（+ 安全区蒙版）都没有跑，构图服从度、伪文字、5 次通过率全部无数据。** 按任务要求，不伪造实验结果。

**阻塞期间完成的、实验 B 一恢复就能直接用的部分**

1. **方案 B 的接口契约已确认**：主体 `src/providers/openai-compat.ts` 已按 OpenAI 语义发送 `mask`（透明=可编辑、不透明=冻结）。本 spike 的 `generate-image.mjs` 用同一语义构造蒙版（只放开右侧艺术区，文字安全区全部冻结）。
2. **回退路径已跑通**：`compose-background.mjs` 把任意尺寸的局部艺术素材按 `cover` 贴回底稿的艺术区，文字安全区一个像素都不碰。产物 `output/ai-background-candidate.png` + 手术式换背景实测通过（见 §7）。
3. **客观评分器已落地并自检**（`score-background.mjs`）：对比度（WCAG）、文字区亮度标准差、强边缘密度、与底稿的边缘图归一化互相关（构图服从度）。

| 样本 | 文字区对比度/杂乱度/边缘 | 构图相似度（艺术区） | 判定 |
|---|---|---|---|
| 底稿本身 `visual-guide.png` | 全通过 | 1.000 | ✅ pass |
| 合成候选 `ai-background-candidate.png` | 全通过 | 0.249 | ❌（构图被换掉了——**符合预期**，回退路径不要求构图一致） |
| 故意污染的 `bg-dirty.png` | 7 个区域对比度失败 + 多个杂乱度失败 | — | ❌ pass=false |

> 评分器证明「能判好也能判坏」，但**它不能替代真实生图实验**；等密钥恢复，`generate-image.mjs run --scheme A/B --n 5` + 逐张 `score-background.mjs` 即可拿到客观的 4/5 通过率。

---

## 6. 实验 C：HTML → PPTX 原生元素转换 —— ⚠️ 几何精确，可见墨迹 3–8px

**方法**：`export-pptx.mjs` 读 `layout.json`，按 `144px = 1in`、`1px = 0.5pt` 换算（**没有把 CSS px 当 pt 用**），背景作为**一张独立图片对象**，文字/数字/表格/装饰条全部原生。元素 ID 写进 `objectName`（落成 `<p:cNvPr name>`）。

**验收对照**

| 验收项 | 结果 | 证据 |
|---|---|---|
| 独立艺术背景图片对象 | ✅ | `art-background`（`p:pic`） |
| 独立原生标题/正文/数字文本框 | ✅ | 12 个 `p:sp`，`objectName` = 设计稿 elementId |
| 至少一个原生结构元素 | ✅ | 日程表为原生 `p:graphicFrame`（4 行 4 列）+ 4 条原生装饰矩形 |
| 文字内容准确率 100% | ✅ | 13/13 元素 PDF 提取文本与设计稿逐字一致 |
| 原生文字独立可编辑 | ✅ | 全部为 `<a:t>` 文本，无一处转图片 |
| 不出现文本溢出 | ✅ | 渲染后无「行盒越出元素框」的严重溢出（仅字形盒比行盒高 3–10px，属度量口径差异，见下） |
| 不出现明显遮挡 | ✅ | 渲染后元素框无重叠 |
| 尽可能保持原始换行 | ⚠️ | 行数 13/13 一致；正文第 4 行**断点差 1 个字** |
| 位置偏差 ≤5px | ❌ | 元素框 **0.01px**；可见墨迹 **最大 8px**（中位 3px） |

**关键实测数据（`verify-final.json` / `ink-compare-final.json`）**

| 指标 | 设计稿 Hiragino → PPTX「微软雅黑」→ 容器 Noto Sans CJK SC | 设计稿与渲染**同一份** Noto Sans CJK SC |
|---|---|---|
| 元素框几何偏差（EMU 回算） | **0.01 px** | **0.01 px** |
| 墨迹最大垂直偏差 | 8 px | **6 px** |
| 墨迹垂直偏差中位数 | 3 px | 3 px |
| 墨迹最大水平偏差 | 7 px | 18 px（右对齐文本） |
| 正文换行 | 5 行，断点差 1 字 | 5 行，断点差 1 字 |

**偏差产生原因（已定位，非玄学）**

1. **字体替换**：设计稿用 Hiragino Sans GB 测量，PPTX 声明「微软雅黑」，渲染环境映射到 Noto Sans CJK SC。同一份字体对照把最大垂直偏差从 8px 降到 6px（中位数两者都是 3px）——**根因确认是字体不一致**，但它不是唯一来源（见 2、3）。
2. **首行落位规则不同**：CSS 用 half-leading 把字形盒居中在行盒里，LibreOffice 的固定行距把首行放得更低，偏差与 `行高 − 字号` 正相关。
3. **字间距（letter-spacing）不被精确复现**：关掉 `charSpacing` 后宽度偏差反而按预期放大（眉题 −49px），说明 LibreOffice 确实在应用字距，但每字仍有约 1px 的差异；右对齐文本因此整体左右漂移（最大 18px）。
4. **度量口径不同**：浏览器 `Range` 矩形是内容区、PDF 词盒是字形盒，跨字体直接比坐标会失真——所以本报告同时给出「元素框几何」和「像素墨迹」两套口径。

**踩到的两个 pptxgenjs 坑（已修，已写进 audit.md 的必须修改清单）**

- 表格单元格 `margin`：**数组首项 ≥1 按点、否则按英寸**（`dist/pptxgen.cjs.js:5323-5335`）。传 7pt 被当成 7 英寸 → 表格炸成整页黑块；改传英寸后正常。
- 表格必须显式传 `h`，否则 `<a:ext cy>` 固定 1 英寸（144px）而实际行高合计 198px → LibreOffice 渲染错乱。
- 另：CSS 的 `border-left` 装饰条不会自动进 PPTX，漏掉会让墨迹框左偏 22px；补一条原生矩形后偏差归零。

---

## 7. 实验 D：最终文件渲染与质量验证 —— ✅ 验证链可用（无 PowerPoint）

**方法**：容器内 LibreOffice Headless → PDF → `pdftotext -bbox-layout`（真实渲染后的词盒）+ `pdftoppm -r 144`（1920px 宽 PNG）。

**四路对照**

| 对照 | 是否做了 | 说明 |
|---|---|---|
| ① HTML 原始设计稿 | ✅ | `output/preview.png` |
| ② 背景 + 原生内容合成预览 | ✅ | `output/render-final/final-1.png`、`output/render-surgical-5-background/…png` |
| ③ LibreOffice 渲染的真实 PPTX | ✅ | 同上，容器版本 7.4.7.2，字体映射对齐生产 |
| ④ Microsoft PowerPoint 渲染 | ❌ | **本机无 PowerPoint，未验证，不作任何兼容性声明** |

**异常样本自检（`verify-abnormal.mjs`）**——故意造「文字溢出 + 元素重叠」，看验证链会不会报警：

| 样本 | 期望 | 实测 |
|---|---|---|
| `overflow-box`（小框装长文） | 报溢出 | ✅ 检出：溢出 **202px**、7 行 |
| `overlap-a` / `overlap-b` | 报重叠 | ✅ 检出：重叠 300×40px |
| `ok-box`（正常对照） | 不报警 | ✅ 无误报 |

> 这一步同时暴露了检测器自身的一个缺陷：第一版按「行中心点落在框内」归属，溢出的行因为在框外而被漏检；改成「按行起点归属」后检出。**验证链必须先自检再上路。**

**结论**：LibreOffice + PDF 词盒这条链**足以支撑自动化视觉审查**（溢出、重叠、换行、字体缺失都能照出来）。但它只代表 Linux/Noto 渲染，**不等于 PowerPoint 兼容性**。

---

## 8. 第三阶段：手术式编辑能力验证 —— ⚠️ 6/7 干净通过，文本编辑有硬伤

**方法**：`build-surgical.mjs` 把同事仓库的确定性内核（`parseSpTreeDirectElements` / `applySurgicalPatchToSlideXml` / `backupSlideSnapshot` / `restoreSlideFromBackup` / `getOrderedSlideParts`）原样打包，LLM 层与 Project 依赖用桩替换；`surgical-verify.mjs` 对本 spike 生成的 PPTX 连续执行 7 项操作，每步都做「元素级 diff + zip 部件级 diff + 重新渲染」。

| # | 操作 | 是否需重新生图 | 是否需重生成整份文件 | 破坏其他元素 | 元素 ID 保持 | 实际改动 |
|---|---|---|---|---|---|---|
| 1 | 标题改一个词（第一天→第二天） | 否 | 否 | 否 | ✅ | 仅 `slide1.xml`，仅 title 文本 |
| 2 | 正文改一个标点（。→！） | 否 | 否 | 否 | ✅ | 仅 `slide1.xml`，仅 body |
| 3 | 改一个数字（120→132） | 否 | 否 | 否 | ✅ | 仅 `slide1.xml`，仅 stat1 |
| 4 | 移动一个文本框（页码上移 0.2in） | 否 | 否 | 否 | ✅ | 仅 `slide1.xml`，y 6.89→6.69in 精确 |
| 5 | 替换背景图片 | 否 | 否 | 否 | ✅ | **仅 `ppt/media/image-1-1.png`，slide XML 一字未动** |
| 6 | 改一个独立结构元素（装饰条改色） | 否 | 否 | 否 | ✅ | 仅 `slide1.xml`，填充 `8BC34A→FF8A1F` |
| 7 | 撤销 | 否 | 否 | — | ✅ | 精确回退第 6 步 |

**两个必须先修的硬伤（证据在 `output/surgical-report.json` 与渲染图）**

1. **`updateTexts` 会把多 run 富文本压平**：`replaceNodeTextPreservingStyle` 把新全文写进第一个 `<a:t>`、清空其余。正文 12 个 run → 1 个，加粗/斜体/颜色全丢；数字块 3 个 run → 1 个，「人」和标签被撑成 50px 大字并压到表格上（见 `render-surgical-3-number`）。
   **这不是本 spike 的写法问题**：HTML→PPTX 天然产出多 run 文本框（混排字号/字重/颜色是设计基本功），所以**只要走这条管线，就必然撞上这个缺陷**。
2. **元素大纲的文字被截断到 140 字符**（`parseSpTreeDirectElements` 的 `.slice(0, 140)`）：正文 149 字 → 140 字。agent 拿它拼补丁会静默丢内容。

**接口差异与最小适配方案（不在 Spike 阶段实施）**

- `updateTexts` 增加 run 感知：按 run 边界替换文本（保留每段的字号/字重/颜色），或新增 `updateRuns` 补丁类型。
- `parseSpTreeDirectElements` 的 `text` 保留全文，截断只发生在展示层（工具输出给 agent 时再截断并标注 `truncated: true`）。
- 补丁索引仍用 `idx`（现有协议不变），但工具输出应同时给出 `objectName`，让 agent 能用稳定的元素 ID 而不是易漂移的序号。

---

## 9. 实际费用与延迟

| 项 | 数据 |
|---|---|
| 付费生图调用 | **0 次成功**；1 次探测调用因 401 失败（未计费）。无任何可核实的计费数据 |
| 文本模型调用 | 0（本次 spike 不需要 LLM） |
| Playwright 渲染 + 测量 | 1.1–3.1 s / 次 |
| LibreOffice 渲染（容器） | ≈1–2 s / 次（含 PDF→PNG） |
| 手术式编辑 7 连操作 + 7 次重渲染 | ≈10 s |
| 本地资源 | 渲染容器镜像 841MB；Noto Sans SC 可变字体 17MB（Google Fonts）；容器内 Noto Sans CJK SC 抽出 2 个 OTF（共 33MB） |

---

## 10. 技术限制（如实记录）

1. **生图环节零数据**：H1 未验证，方案 A/B 均未执行。
2. **16:9 不是 provider 的原生输出尺寸**：接口只接受 1024×1024 / 1536×1024 / 1024×1536 / auto，全幅背景必须裁切或外扩，会引入构图偏移——这是全幅背景方案的一个已知代价（未实测）。
3. **无 PowerPoint**：所有渲染结论只对 LibreOffice 7.4.7.2（Linux + Noto CJK）成立。
4. **换行仍有 1 字偏差**：即使设计稿与渲染用同一份字体文件，正文第 4 行断点仍差 1 字（字距实现差异）。
5. **字间距不被精确复现**：每字约 1px 差异，右对齐文本会整体漂移（最大 18px）。
6. **本 spike 只验证了单页**：多页、跨页元素 ID 稳定性、放映序解析未覆盖（`getOrderedSlideParts` 已复用但未做多页用例）。
   → **已部分解除**：2026-12-11 补做了两套 deck、11 页、10 种版式的多页复测（见 [`findings-multideck.md`](./findings-multideck.md)）；
   跨页元素 ID 稳定性已由「11 页 0 缺失」验证，**放映序解析仍未覆盖**。

---

## 11. Go / No-Go 决策

| 决策项 | 结论 | 依据 |
|---|---|---|
| 全幅艺术背景进 MVP | **No-Go（暂缓）** | 生图构图服从度零数据。按决策规则，全幅背景不稳定时默认走局部素材方案——而局部素材 + 受控合成**已实测可行** |
| 局部素材生成 + 受控背景合成 | **Go** | 合成链路、换背景手术、评分器全部实测通过；文字安全区零污染 |
| 保留 Playwright 测量方案 | **Go（带条件）** | 元素框几何 0.01px、内容 100%、行数一致；条件是「设计稿必须用 PPTX 声明的同一份字体测量」+「一次性首行落位标定」 |
| 原生坐标驱动布局（放弃 HTML 测量） | **暂不切换** | HTML 测量已经比硬编码坐标更准（0.01px），且换来设计稿可迭代；换坐标驱动等于放弃设计能力 |
| 引入自动化视觉审查 | **Go** | 溢出/重叠/误报三项自检全部通过；仅代表 LibreOffice 渲染 |
| 扩展视觉功能 | **No-Go（先修编辑接口）** | 决策规则：手术式编辑兼容性不足时，优先解决编辑接口。多 run 文本压平 + 140 字截断是**阻塞级**缺陷 |

---

## 12. 推荐的最小 MVP 范围

**先做（按顺序）**

1. **修手术式编辑的文本接口**（run 感知 `updateTexts` + 全文 inspect + 输出 `objectName`）。这是所有后续功能的地基，且改动集中在已决定移植的那个文件里。
2. **给 study-manual 增加 PPTX 渲染后端**（沿用 `render-spec` 的结构化输入），版式用本 spike 验证过的「layout.json 驱动 + 原生元素叠加」模式；背景先接**局部素材 + 受控合成**，全幅生图留开关。
3. **落地移植设计里的三个 agent 工具**（`study_inspect_slide` / `study_edit_slide` / `study_undo_slide`），工具输出带上 `objectName` 与 `truncated` 标记。
4. **字体策略**：PPTX 声明的字体必须在渲染环境里真实存在（生产镜像的 `fonts.conf` 已给出映射）；设计稿测量用同一份字体。

**明确不做（未经实测，不提前建设）**

完整 React 组件库、通用 HTML→PPTX 翻译引擎、大规模 Schema 重构、多 Agent 编排、全新可视化编辑器、新数据库/任务队列、Three.js、完整自动化视觉审查闭环。

---

## 13. 后续生产代码改动建议

| 改动 | 位置 | 理由 |
|---|---|---|
| run 感知文本更新 + 全文 inspect | 移植后的手术内核 | Spike 实测的阻塞级缺陷 |
| 导出器统一单位与显式 `h` | 新增 PPTX 渲染后端 | pptxgenjs 两个坑已实测 |
| 结构装饰（border/背景条）显式导出为原生形状 | 同上 | 漏掉会直接产生 22px 偏差 |
| 背景评分器接入生成流程 | 生图链 | 已有实现与自检，等密钥恢复即可用 |
| 渲染验证容器复用 | 部署/CI | 字体映射与生产一致，可直接进 CI 做回归 |

---

## 14. 本次新增/修改的文件

**全部新增，均在 `harness-poc/experiments/ppt-visual-spike/` 内；未修改任何生产代码。**

| 文件 | 原因 |
|---|---|
| `slide.html` | 实验页面（真实研学手册内容） |
| `render.mjs` | 实验 A |
| `generate-image.mjs` | 实验 B（本次因 401 未产出） |
| `compose-background.mjs` | 方案 B 回退路径 |
| `score-background.mjs` | 背景客观评分器 |
| `export-pptx.mjs` | 实验 C |
| `verify.mjs` / `compare-render.mjs` / `verify-abnormal.mjs` | 实验 D |
| `build-surgical.mjs` / `surgical-verify.mjs` / `surgical-src/**` | 第三阶段（内核副本 + 桩） |
| `make-alt-art.mjs` | 替代素材与脏背景对照样本 |
| `tools/render.Dockerfile` / `tools/fonts.conf` | 渲染验证容器（fonts.conf 复制自生产） |
| `fonts/**` | 字体对照实验用（Google Fonts 可变字体 + 容器内静态字体抽出的 OTF） |
| `audit.md` / `findings.md` / `README.md` | 审查报告、实验报告、运行说明 |

**环境侧副作用**：本机新增一个 Docker 镜像 `ppt-spike-render`（841MB，可 `docker rmi` 删除）。

**后续补充**：多页 / 多套 deck 复测见 [`findings-multideck.md`](./findings-multideck.md)（新增 `deck/` 目录下的 6 个脚本与两套产物）。
