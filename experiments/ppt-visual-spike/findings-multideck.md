# 多页 / 多套 deck 复测（2026-12-11）

单页 spike 只能证明「一张页面能过」，不能证明「一份手册能过」。本轮用同一份真实数据
`plugins/study-manual/examples/karst-geology-3d.json` 生成两套 deck、共 11 页、10 种版式，
全部走同一条管线（HTML → Playwright 测量 → pptxgenjs 原生 PPTX → LibreOffice 渲染核对）。

## 1. 覆盖的版式

| deck | 页 | 版式 | 元素数（文本/形状/表格） |
| --- | --- | --- | --- |
| deck-a | P1 | 封面（主标题 + 信息表 + 插画区） | 8（6/1/1） |
| deck-a | P2 | 目录（10 张卡片，双栏） | 46（36/10/0） |
| deck-a | P3 | 图文混排 + 三维目标卡 | 24（16/8/0） |
| deck-a | P4 | 日程总表（3 张表） | 15（12/0/3） |
| deck-a | P5 | 任务卡（步骤 + 量表 + 安全卡） | 32（22/9/1） |
| deck-a | P6 | 自评量表 + 反思问题 | 21（16/4/1） |
| deck-b | P1 | 编号原则列表 + 警示清单 | 26（23/3/0） |
| deck-b | P2 | 步骤列表 + 待填联络表 + 流程 | 25（21/3/1） |
| deck-b | P3 | 10 项勾选清单 + 双栏短清单 | 34（31/3/0） |
| deck-b | P4 | 环节块（时间片/标题/正文/元信息） | 30（24/6/0） |
| deck-b | P5 | 长条目 + 空白表单（空单元格） | 23（18/4/1） |

产物：`output/deck/`（800KB PPTX）、`output/deck-b/`（323KB PPTX），每页均有
`preview-N.png` / `visual-guide-N.png` / `safe-zone-mask-N.png` / `layout-N.json`，
以及 `verify-deck.json`、`ink-compare.json`、`export-manifest.json`、`render-deck/deck-N.png`。

## 2. 实测结果

| 指标 | deck-a（6 页） | deck-b（5 页） |
| --- | --- | --- |
| 文字内容准确率 | 100%（2896 字，0 不匹配） | 100%（2496 字，0 不匹配） |
| 元素按 ID 缺失 | 0 | 0 |
| 原生形状几何最大偏差 | 0.01px | 0.01px |
| 独立背景图片对象 | 6/6 | 5/5 |
| 换行变化 | P3 `bgBody` 10 行 → 9 行 | 无 |
| 溢出 | P6 `summaryText` 右溢出 11px | 无 |
| 孤儿词（落在所有元素框外） | 0 | 0 |
| 设计层元素重叠 | 0 | 0 |

同口径「墨迹框」位置偏差（设计稿 PNG vs LibreOffice 渲染 PNG，框内取墨迹包围盒）：

| 分组 | deck-a | deck-b |
| --- | --- | --- |
| 纯 CJK 文本 | 35 个，中位 2px，最大 10px，超 5px 容差 3 个 | 30 个，中位 3px，最大 6px，超容差 5 个 |
| 中英/中数混排 | 73 个，中位 8px，最大 79px，超容差 42 个 | 87 个，中位 4px，最大 55px，超容差 41 个 |

## 3. 新发现的三个问题（均已定位到根因）

### ① 封面标题在真实 PPTX 里折行并压住副标题（已修）

设计稿 88px 字号实测行宽 1087.88px、框宽 1150px，浏览器里余量充足，但 LibreOffice 渲染更宽，
「日」被挤到第二行并压住副标题。改为 84px / 1240px 后单行通过。
教训：浏览器里的「刚好放得下」不等于 PPTX 里放得下。

### ② LibreOffice 在中英/中数边界自动插入约 0.24–0.26em 间距

逐字探针（`deck/char-width-probe.mjs`）证据：

- 封面标题前 5 个 CJK 字：设计 86px/字，LO 85.6px/字 —— 一致；
- 但「·」「3」前后各多出约 22px（0.26em），整行 1039.7px → 1117.8px（+78px，+7.5%）；
- 目录描述「背景意义 · 三维课程目标 · 政策依据」每个边界多约 4.5px（19px 字号），整行 +17.3px。

这是排版引擎的「亚洲文字与西文之间自动调整间距」行为，纯 CJK 文本不受影响。
PowerPoint 是否同样处理**未验证**（本机无 PowerPoint），因此暂不做补偿，只做两件事：
导出时报告换行风险（设计最宽行 / 框宽 ≥ 0.9），设计侧避免在中英边界使用半角空格。

### ③ 精确行距（`spcPts`）会让首行整体下移

对照实验（`node deck/export-deck.mjs --linespacing off`）：

- 关掉精确行距后，单行元素纵向偏差从 17.33px 降到 0.01px（词盒口径）；
- 但多行段落行距塌陷：`objList1` 第 5 行偏差 −33.71px，目录页 `tocName` 折成两行、
  `tocDesc` 直接移出框外（内容不匹配 20 项）。

结论：精确行距必须保留；首行下移在墨迹口径下实测只有 3–6px（词盒/字体框口径会放大到 17px），
是否需要在导出时做纵向补偿，必须等 PowerPoint 实测后再定。

## 4. 校验器自身修掉的两个 bug（避免误判，不是 PPTX 问题）

- 词盒归属：原来按「y 最大」选归属框，会把相邻元素（如「01」和「活动简介」）合并成一行，
  误报内容不匹配与 37px 溢出。改为中心点归属到面积最小的包含框，再在元素内聚类成行。
- `pdftotext -bbox-layout` 输出的是 XML，词文本里的 `&` 是转义态，未解码会把
  「Lost & Emergency」判成内容不匹配。已在解析处解码实体。

## 5. 本轮新增/修改的文件（仍在 spike 目录内，未动生产代码）

| 文件 | 原因 |
| --- | --- |
| `deck/deck-kit.mjs` | 两套 deck 共用的样式/页眉页脚/输出目录解析，避免两套版式漂移 |
| `deck/build-deck.mjs`（改） | 改用 kit；封面标题 88px/1150px → 84px/1240px |
| `deck/build-deck-b.mjs` | 第二套 5 页新版式 |
| `deck/render-deck.mjs`（改） | 输出目录可切换（`SPIKE_DECK_DIR`） |
| `deck/export-deck.mjs`（改） | 输出目录可切换；换行风险预检；`--linespacing off` 对照开关 |
| `deck/verify-deck.mjs`（改） | 词盒归属重写、XML 实体解码、行级漂移与溢出方向明细 |
| `deck/ink-compare.mjs` | 同口径墨迹框位置偏差，纯 CJK / 混排分开统计 |
| `deck/char-width-probe.mjs` | 逐字宽度探针 |
| `README.md`（改） | 补 deck 复测的运行方式与脚本职责 |
