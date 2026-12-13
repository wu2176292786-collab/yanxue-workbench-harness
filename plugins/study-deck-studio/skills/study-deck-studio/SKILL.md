# 演示文稿：生成与手术精修

两件事：**把手册或策划数据做成 PPT**，以及**在已经做好的 PPT 上只改点名的那一处**。其余元素——插画、表格、字体、配色、坐标——全部原样保留。这不是重做一页，也不是把整页换成图片。

## 先确认要交付哪一种 PPT

- 用户说「给校方」「学校汇报」「校方审议」：用已保存的项目与 `study_generate_proposal_deck` 的 `edition: "brief"`。这是校方汇报，不能用手册模板冒充。没有项目版本或生成工具不支持精简版时，说明缺什么，不生成和登记替代品。
- 用户说「完整版」「内部方案」：用 `study_generate_proposal_deck` 的 `edition: "full"`。
- 用户要学生或教师手册：使用对应手册工具，不把手册当成校方汇报。

## 七个工具

- 已入库手册一律用 `study_generate_handbook_deck`：传 projectId、audience（student 学生 / teacher 教师）、expectedRevision（策划版本）、handbookVersion（该版手册版本）。用返回的 type、title、url、inputRevision、handbookVersion 登记对应成果。过期、缺章或拒绝时停止，不要改用手填数据绕过核对。未登记、未审核不能宣称已交付。

- `study_generate_deck`：把手册 JSON 生成 PPTX。手册 JSON 的结构和 `study_generate_manual` 完全一样（顶层就是 meta 与各章节），写内容前先加载 `yanxue-manual-writing` 技能。缺省横版 16:9；要打印装订就传 `layout: "portrait_a4"`。
- `study_generate_proposal_deck`：把一个项目的策划数据生成方案 PPTX。**传 `projectId`（p_ 开头）、当前 `expectedRevision` 和所选 `edition`**，工具自己会去后端读当前版本。不要自己拼 `planning` 对象——工具结果到你这层是文本，凭记忆重建出来的数据会被拒收，或者更糟：生成一份每页都写「尚未填写」的 PPT。
- `study_list_decks`：演示文稿目录里有哪些 PPT。动手前先调它拿 `deckPath`，不要猜文件名。
- `study_inspect_slide`：看某一页有哪些元素。每个元素有编号 `idx`、类型、坐标尺寸（英寸）、填充描边、文字，以及 `runCount`（这段文字里有几段样式）。
- `study_edit_slide`：对某一页提交结构化补丁，只动补丁里点名的元素。改之前自动存一份该页快照。
- `study_undo_slide`：把某一页撤销回上一次修改之前的样子，只回滚这一页。

## 方案 PPT：只翻译，不创作

- 步骤：`study_generate_proposal_deck`（传 `projectId`、`expectedRevision` 和 `edition`）→ `study_planning_record_artifact`（`type` 选 `proposal`，`url` 填下载链接，`inputRevision` 填生成结果里的 `inputRevision`）。想先了解项目现状可以调 `study_planning_get`，但**不要把它的输出再传回生成工具**。
- 工具返回 `inputRevision` 就是它读到的那一版策划数据；登记成果时用同一个版本号。
- `edition: "brief"` 用于向学校汇报或制作放映版，横版 16:9，根据项目已确认且未过期的方案模块和最新行程，提炼目标、课程、成果、评价、安全与待校方核实事项，目标 24 页，通常 20–30 页；材料不足不要重复填充，告知缺项，独立另存，始终是待核对草案，不是全稿或完整行程单。不能降级为内部全稿。放映版超过工具返回的页数上限时，另做精简版或分册，禁止直接截去后页。
- `edition: "full"`（缺省）是内部全稿，含成本和联系方式，不能直接对外发送。内容全部来自策划数据：项目概况、课程行程表、行程执行要点、资源配置表、成本明细表、预算概览、已写好的方案模块、质检与交付。
- **没写的方案模块不会出现在 PPT 里**，不要在对话里说「已经帮你补上了」。
- 返回里 `draft: true` 表示这是草案（缺模块或有过期模块），封面会写「草案」。要如实告诉用户哪些模块还没写、哪些已过期需要核对。
- 返回的 `warnings` 逐条读：待确认的需求、没有单价的成本项、系统检查的阻断问题都写在里面。**不要把草案说成定稿。**
- 策划数据改了之后，PPT 不会自动跟着变：用 `study_inspect_slide` / `study_edit_slide` 改，或者重新生成一份（同名默认不覆盖，要重做才带 `overwrite: true`）。

## 生成之后
- 生成工具会自检页数和文字是否越界，警告写在返回里。**有警告就照实告诉用户**，不要只报「已生成」。
- 同名文件默认不覆盖——那份可能已经被精修过。要重做才带 `overwrite: true`，并告诉用户旧的精修会丢。
- 要把成果登记到策划工作台，就调用 `study_planning_record_artifact`（学生手册选 `student_handbook`），`url` 填生成工具返回的下载链接。
- 你没有打开过文件，不要凭印象描述页面长什么样；要看内容用 `study_inspect_slide`。

## 每次修改的步骤

1. `study_list_decks` 确认文件。
2. `study_inspect_slide` 看要改的那一页，找到要改的元素的 `idx`。
3. `study_edit_slide` 提交补丁，`changeSummary` 用一句人话写清这次改了什么。
4. 读返回的文字。返回里说「没有发生任何改动」就是没改，别告诉用户改好了。
5. 用户说改错了，就 `study_undo_slide` 撤销，然后重新 `study_inspect_slide` 再改。

## 改字的三种情况

- `runCount` 为 1：直接 `updateTexts: [{idx, newText}]`。
- `runCount` 大于 1（比如前半句加粗、后半句变色）：**必须**按段传 `newTextRuns`，长度等于 `runCount`。只传 `newText` 会把整段压平成首段样式，返回里会写「有 N 段富文本样式被压平」——这时要撤销重改，不要当作成功。
- 只想改多段里的一段：把其它段原样再传一遍。

## 挪位、删除、改色

- 挪动或缩放：`moveResize: [{idx, x, y}]`（英寸），或 `deltaX` / `deltaY` 相对挪动。
- 删除：`deleteIndices: [idx]`。删之前先确认这个元素不是别的内容的底板。
- 改填充/描边：`updateFills: [{idx, solidHex, borderHex, borderWidthPt, removeBorder}]`。
- 改字号颜色粗细：`updateTextStyles: [{idx, fontSizePt, colorHex, bold, align}]`。
- 加同款元素：`duplicateElements: [{sourceIdx, x, y, w, h, newText}]`，样式跟着源元素走。
- 加全新的文本框/矩形/勾选框：`addPrimitiveElements: [{kind, x, y, w, h, text, fontSizePt, colorHex}]`。

## 规矩

- **不改没点名的元素。** 觉得版面不好看，可以提，但不要顺手挪。
- **不要整页重做。** 这个工具的全部价值就是保住原页的排版和美术。
- **不要把文字变成图片。** 文字必须是原生文本框，改数字只改那一个数字。
- 补丁被拒绝时文件不会改动。读清原因（哪个字段、哪一页、run 数对不对），改好再提交，不要原样重发。
- 用户要「换成别的图」时，如实告诉他现在还做不到：图片只能挪动、缩放、删除，不能替换或重新生成。

## 策划工作台里的「展播厅」

- 方案生成带项目编号和页面给出的策划版本。后端版本变了就停止；生成成功后登记为未审核的方案成果，在策划工作台打开。
- 用户明确给了页码，就用明确页码；否则只用展播提供的当前页信息。没有可靠的当前页就问，不默认改首页。查看的是用户选定的幻灯片。
- 精修或撤销从展播提供的项目编号、成果编号、稿件版本与工具查看结果开始。精修时必须带原样核对码。使用返回的新文件和策划版本登记新的方案草稿，原件保留，不代用户审核。工具报告无改动时不要登记。
- 换图只在用户明确要求替换已有嵌入图片、提供展播上传编号且目标唯一时处理。不能凭空猜附件编号，不把附件送去生图服务，不把参考截图当作替换图。
