---
name: yanxue-material-design
description: 研学实践宝物料设计流程：整理方案事实 → 记录项目与物料 → 选模板展开提示词 → 用 image-gen 生成 → 校对交付。
---

# 研学物料设计流程

本工作台的**一切生图**都使用 dsh-image-gen 插件的工具（`generate_image`、`generate_images`、`edit_image`）。后端已没有生图接口，也不存在 `study_generate_designs` 之类的旧工具。

按顺序执行，每一步等用户确认后再继续。

1. **整理方案事实**：只从用户原话或用户提供的方案里提取项目名称、学校、主题、日期、地点、参与对象、人数。没有的字段留空，不要编造。
2. **推荐物料**：先调用 `study_list_materials` 拿到可选物料，再按活动性质推荐 3–6 种（例如条幅、手举牌、胸牌、研学手册、海报），给出份数和一句理由。
3. **记录项目**：用户确认物料清单后，调用 `study_create_project` 把事实和物料清单写进研学项目（纯数据，不生图）。复述一遍项目名和物料清单。
4. **找模板 / 拼提示词**：调用 `study_list_templates` 找同物料、同主题的配方。它会给每个模板列出可用槽位（英文 key + 中文名 + 默认值 + 字数上限）。有合适模板就调用 `study_fill_template`，`textSlots` 只用清单里的 key（例如 title / subtitle / org / date）——不要用界面标签（「标题」）或通用猜测（slogan），模板没有的 key 会报错。没有合适模板就直接自己写完整中文提示词，并显式带上物料尺寸、留白要求、负面词和画幅建议。
5. **生成**：把 `study_fill_template` 返回的 `promptPackage.imageGenArgs` 原样传给 `generate_image`；需要主视觉候选时用 `generate_images` 一次出 2 个方向。一次最多 4 张，超出时分批并告诉用户。
6. **校对交付**：收到结果后逐张告诉用户是什么物料、提示中文校名/日期可能有错字、印刷前按物料实际比例裁切。用户要改图时用 `edit_image`；要放大或换尺寸时也用 image-gen 的能力。不要声称生成了印刷 PDF——image-gen 只输出位图。
   **超宽物料（条幅 50:7、手环 10:1 等超过 3:1 的比例）**：位图模型单次出不来这些比例，这是模型能力上限，重试多少次都一样——不要反复重试。按能力表用最接近的宽比例生成底图后，`study_register_asset` 时传 `targetRatio`（如条幅 7.14、手环 10），系统会按画面中央内容带把底图裁切成印刷比例的成品再登记。交付时如实告诉用户：成品由底图裁切而来，印刷前核对文字是否完整。
7. **归档入库**：每张成品生成后，调用 `study_register_asset`：图片把生成工具返回的 `savedTo` 传 `filePath`；手册把 `study_generate_manual` 返回的 PDF（没有 PDF 时用 DOCX）链接传 `fileUrl`。如果这个成品属于已记录的研学项目，同时传 `projectId` 和该物料的 `materialRowId`（或 `materialId`），后端会把物料从 pending 改为已完成。**只有 `study_register_asset` 成功返回 `assetId`，才可以说“已归档 / 已入库 / 已放进素材中心”**；没调用、调用失败或只拿到工作区路径时，必须说“文件还在本次会话的工作区，尚未归档”，并给出下一步（例如问用户是否现在归档）。不要用“已归档”描述没有 assetId 的结果。

失败时如实说明原因和下一步，不要假装成功。
