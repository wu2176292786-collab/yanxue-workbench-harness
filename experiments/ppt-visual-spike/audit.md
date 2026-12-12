# 第一阶段：现有项目审查报告

> 审查方式：实际阅读代码 + 实际执行命令（不是按文件名猜）。审查期间未修改任何生产代码。
> 审查时间：2026-12-11。审查范围：`主体/`（5178）、`harness-poc/`（3180）、同事仓库 `YanxueAgent`（`/tmp/yx-agent-colleague`，浅克隆）。

## 0. 一句话结论

**「现有 PPT 生成系统」不在本仓库里，在同事仓库 YanxueAgent；harness-poc 侧目前完全没有 PPTX 能力，只有一份已提交的移植设计。**
所以本次升级的真实命题是：**验证「HTML 设计稿 → 生图背景 → 原生 PPTX」这条新管线，能否落到 YanxueAgent 已有的手术式编辑引擎上**，而不是改造一个现成的 PPT 系统。

## 1. 已有能力（逐条有代码依据）

### 1.1 主体（5178）

| 能力 | 依据 | 状态 |
|---|---|---|
| PPTX 生成 | 全仓检索 `pptx|pptxgen` 仅命中 `docs/specs/r1-plugin-eval.md` 与 `server/skill-knowledge/print-format-output.json` | **无** |
| 生图 provider | `server/src/providers/openai-compat.ts`：`/images/generations` + `/images/edits`（multipart），**已实现 mask 语义**（`transparent = 可编辑，opaque = 冻结`） | 有代码，**密钥已失效**（实测 401） |
| 手术式编辑 | — | 无 |

### 1.2 harness-poc（3180，战略重心）

| 能力 | 依据 | 状态 |
|---|---|---|
| 结构化手册 → DOCX → PDF | `plugins/study-manual/src/render-spec.ts`（十章骨架）+ `vendor/python/dsh_office/`（python-docx）+ 宿主 LibreOffice Kit | 有，**不产 PPTX** |
| 手术式 PPTX 编辑 | `docs/integration/pptx-surgical-port-design.md`（2026-12-11 提交，`e3e39e2`） | **只有设计，未实施** |
| 生图链 | `dsh-home/profiles/study/cordis.patch.yml`：`dsh-image-gen` 指向 `http://gateway:4000/v1`，模型 `gpt-image-2.6-flare/sunburst` | **本地未起网关**，`deploy/gateway/` 只有 `.env.example` |
| PPTX 渲染验证 | 无 | 无 |

### 1.3 同事仓库 YanxueAgent（真正的「现有 PPT 系统」）

| 模块 | 行数 | 实际能力（读码确认） |
|---|---|---|
| `lib/export/vectorPrint.ts` | 1205 | pptxgenjs 渲染器：**原生坐标驱动**（英寸绝对定位）、原生形状/文字、`fontFace: "Microsoft YaHei"`、按主题取配色 |
| `lib/export/pageLayout.ts` | 75 | 版面规格：`landscape_16_9 = 13.33×7.5in`、`portrait_a4`、`portrait_a5` |
| `lib/export/exporter.ts` | 1589 | DOCX / XLSX / PPTX / Markdown 导出 |
| `lib/workbuddy/pptxXmlSurgicalEditor.ts` | 2216 | **确定性 XML 手术**：`parseSpTreeDirectElements`（元素大纲）、`applySurgicalPatchToSlideXml`（删/改字/改样式/位移/改填充/加渐变/复制/加基础元素/换位）、`backupSlideSnapshot`+`restoreSlideFromBackup`（每页 5 份快照）；文件头还带一层内部 LLM 调用（移植设计明确不移植） |
| `lib/workbuddy/pptxSlideOrder.ts` | 86 | 按 `sldIdLst` 解析真实放映序 |
| `lib/workbuddy/pptxImageEditor.ts` | 519 | 图生图局部改图（`in_place_edit` / `fresh_generate`），**二期** |
| `lib/image/nyroImageClient.ts` | 1037 | `/images/generations` 与 `/images/edits`（图生图，**不带 mask**），含失败重试与提示词压缩 |
| `scripts/render-pdf-autofit.mjs` + `pdf-slide-renderer.swift` | — | HTML→PDF（Chrome headless + 自动适配守卫）、PDF→PNG（Apple PDFKit）——**已有 HTML 渲染基础设施，但只到 PDF** |
| `scripts/test-pptx-surgical-*.mjs` | — | 手术内核的既有单测（tsc 编译 + XML fixture） |

## 2. 缺失能力

1. **HTML 设计稿 → PPTX 的测量与转换**：全仓没有。现有 PPTX 全部是原生坐标硬编码，HTML 只用于出 PDF。
2. **内容/视觉分离的生产管线**：现有生图是「按 slot 生成配图再贴进版面」，没有「去文字草稿 → 图生图 → 背景层 → 原生叠加」这条链。
3. **背景质量的客观判据**：没有任何量化指标，全靠肉眼看。
4. **PPTX 渲染验证**：harness 侧只验证 DOCX→PDF；PPTX 渲染（LibreOffice/PowerPoint）无。
5. **多 run 富文本的安全编辑**（本次 spike 新发现，见 findings §6）。

## 3. 可直接复用的模块

| 模块 | 复用方式 | 本次 spike 是否实测 |
|---|---|---|
| `parseSpTreeDirectElements` / `applySurgicalPatchToSlideXml` / 快照 / `getOrderedSlideParts` | 原样移植（改 import、剥离 LLM） | **是**：直接操作 pptxgenjs 产物，7 项操作全部成功 |
| `pageLayout.ts` 的 16:9 规格（13.33×7.5in） | 作为画布换算基准 | 是：1920px ↔ 144px/in |
| 主体 `openai-compat.ts` 的 edits + mask 契约 | 生图实验方案 B 的接口依据 | 读码确认；**未对活接口验证** |
| 同事仓库的 HTML→PDF 自动适配守卫 | 未来 HTML 设计稿管线可复用 | 未测（本次不需要） |
| harness 的 `fonts.conf`（宋体/黑体/微软雅黑 → Noto CJK） | 渲染验证容器的字体映射 | 是：渲染容器直接复用 |

## 4. 必须修改的模块

| 问题 | 位置 | 证据 |
|---|---|---|
| 文本更新会把多 run 富文本压平成单 run | `pptxXmlSurgicalEditor.ts` 的 `replaceNodeTextPreservingStyle`（首个 `<a:t>` 写全文，其余清空） | spike 实测：正文 12 run → 1 run，加粗/斜体/颜色全丢 |
| 元素大纲的文字被截断到 140 字符 | `parseSpTreeDirectElements` 的 `text: texts.join(" ").slice(0, 140)` | spike 实测：正文 149 字 → 140 字，agent 拿它拼补丁会丢内容 |
| pptxgenjs 表格单元格 margin 单位陷阱 | `pptxgenjs@4.0.1` `dist/pptxgen.cjs.js:5323-5335`（数组首项 ≥1 按点，否则按英寸） | spike 实测：传 7pt 被当成 7 英寸，表格炸掉；改传英寸后正常 |
| 表格必须显式传 `h` | 同上（`<a:ext cy>` 默认 1 英寸） | spike 实测：frame 高度 144px vs 行高合计 198px，LibreOffice 渲染错乱 |
| CSS `border-left` 这类结构装饰不会自动进 PPTX | 导出器（本 spike 新增） | spike 实测：漏掉后墨迹框左偏 22px；补一条原生矩形后归零 |

## 5. 不应该修改的模块

- 主体 `server/src/agent-v2/` 与 `LEGACY-AGENT-V1.md`（AGENTS.md：维护态，不删不改）。
- `主体/server/agent-knowledge/`（harness 的 study-manual 跨项目直读，改动会同时影响两边）。
- 同事仓库本体（只读参考；移植时保留出处注释）。
- harness 当前的并发工作线（`study-context-hub` / `study-planning` / `study-mock` 有未提交改动，本次一律不碰）。

## 6. 尚未验证的技术假设

| 假设 | 状态 | 阻塞原因 |
|---|---|---|
| gpt-image-2.6 能从无文字草稿保持构图并留出干净文字区 | **未验证** | provider 密钥 401 |
| provider 支持 `mask` 参数（方案 B） | **未验证** | 同上；主体代码已按 OpenAI 语义发送 mask，但没对活接口验证过 |
| provider 能否输出 16:9 | **未验证** | 接口只接受 1024×1024 / 1536×1024 / 1024×1536 / auto（同事与主体代码一致），16:9 需裁切或外扩 |
| Microsoft PowerPoint 兼容性 | **未验证** | 本机无 PowerPoint；**不得声称已验证** |
| LibreOffice 渲染 = PowerPoint 渲染 | **未验证** | 同上 |
| 手术式编辑在 PowerPoint 里打开后不触发「需要修复」 | **未验证** | 同上 |
