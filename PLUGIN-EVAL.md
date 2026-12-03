# 插件评估报告：dsh-image-gen vs Knowledge Studio

> 评估日期：2026-12-02
> 评估对象：`dsh-image-gen@0.12.5`；`@eduwork/dsh-knowledge-studio@0.6.5` + `@eduwork/dsh-artifact-services@0.3.4`
> 宿主：`@deepseek-ai/dsh@0.2.3-alpha.3`（Node 24.22.3，darwin-arm64）
> 方法：`npm pack` 解包读源码 + `/tmp` 临时 DSH profile 实际安装/启动验证。**没有碰 study profile，没有改 harness-poc 现有文件**（本报告除外）。

---

## 0. 一页结论

| 需求 | 建议 | 一句话理由 |
| --- | --- | --- |
| 海报、横幅、活动物料、社媒图的“创意图” | **用 dsh-image-gen，但只当创意图层**，另加行业提示词/物料目录 | 插件轻（约 39MB）、provider 覆盖广、工具少；但它不做印刷排版，也不认识“研学/团建物料” |
| 研学手册（资料 → DOCX/PDF/PPTX） | **不要用 Knowledge Studio 整包**；用 artifact-services 的 Office 薄层自建 | Studio 整包 227MB、11 个工具、官方不支持 0.2.3-alpha；手册只需要其中很小一块 |
| 两个都想要 | 共用一个“行业内容插件”，分别调用生图和 Office | 避免两套生图工具打架，也避免重复注入提示词 |

**量化对比**

| | dsh-image-gen | Knowledge Studio + artifact-services |
| --- | --- | --- |
| 安装后体积（实测） | **约 39MB** | **约 227MB** |
| 常驻提示词（粗估） | **约 6.3k tokens** | **约 3.8–4.5k tokens**（11 个工具 + 7 个技能摘要） |
| 工具数 | 7 | 11（默认）+ 4 可选 |
| 原生二进制 / Python | 无 | LadybugDB 原生库、Python 3.12+、Chromium/FFmpeg |
| 0.2.3-alpha.3 实测 | 能装、能启动 | 能装、能启动；但官方声明不支持 |

---

# 一、dsh-image-gen（生图插件）

## 1.1 重量数据

| 指标 | 数值 | 说明 |
| --- | --- | --- |
| 版本 | 0.12.5 | 2026-12-02 发布 |
| npm tarball | 31.1MB / 29.6MiB | 一次下载 |
| 解包体积 | 37.7MB / 36.0MiB，153 个文件 | `files` 里带了 28.4MiB 的 README 图片 |
| 安装后增量（实测） | **约 39MB** | 临时 profile `node_modules` 实测；含唯一运行时依赖 `undici@8.13.1`（2.2MB） |
| 运行时依赖 | 1 个（undici） | 无原生模块、无 Python、无浏览器 |
| peerDependencies | `cordis >=4.0.0 <5`、`schemastery >=3.18.4 <4`、`react/react-dom >=18.2 <20` | 全部 optional |
| 代码体积 | `lib/index.js` 2.4MB（34k 行）；`lib/client.js` 4.8MB（129k 行，内含 tldraw） | 客户端实测可加载 4.99MB |
| 注册工具 | **7 个** | `generate_image`、`generate_images`、`edit_image`、`decompose_image_layers`、`find_inspiration`、`canvas_state`、`view_canvas` |
| 系统提示词注入 | 工具 JSON schema **24,123 字符 ≈ 6.0k tokens**；另有 2 段 context 共 **1,180 字符 ≈ 0.3k tokens**；合计 **约 6.3k tokens/轮** | 工具描述本身 12,147 字符；token 按英文/JSON 约 4 字符/token 粗估 |
| 可裁剪配置 | **没有** | 没有“关闭画布/关闭灵感库/只留生图”的开关；7 个工具全部无条件注册 |

**解读（给非专家）**：这插件不重，39MB 在桌面应用里可以接受；真正贵的是**每轮对话固定多花约 6k tokens**，以及 4.8MB 的前端代码。包里的 28MB README 图片只是下载体积，不占运行时内存。

## 1.2 行业微调可行性（核心问题）

| 机制 | 有没有 | 源码事实 | 对研学/团建意味着什么 |
| --- | --- | --- | --- |
| 自定义风格预设 | **没有** | `Config` 里只有 provider、model、超时、代理、保存目录、画布 license 等；唯一的“预设”是 ComfyUI workflow 的 `presetPrompt` | 不能通过配置添加“研学海报风/团建活力风” |
| 灵感库模板注入 | **有，但写死** | 两套灵感库（手绘风格图鉴 + awesome-gpt-image-2，500+ 条）被编译进 `lib/index.js`，`find_inspiration` 只能检索；远端刷新只覆盖 awesome-gpt-image-2，手绘库固定 | 能搜到通用海报/排版/配色 prompt，但没有研学/团建行业库；要加自己的库只能改代码重新打包 |
| 系统提示词扩展 | **有（宿主级）** | 插件自己通过 `systemPrompt.context` 注入两段：`dsh-image-gen:image-defaults` 和 `dsh-image-gen:canvas`；任何宿主插件都能再注册自己的 context | **这是不改 dsh-image-gen 就能注入行业规范的正规入口** |
| 默认参数配置 | **部分** | 可配默认 provider/model/endpoint/超时/代理/保存目录；**没有**默认画幅、默认尺寸、默认负面词、物料类型 | 每次调用仍要 Agent 自己带 `aspect_ratio/size`；容易不稳定 |
| 物料类型自定义 | **没有** | 工具参数里没有 `material` 概念；只有 prompt + provider + size/aspect + 输出格式 | “胸牌/横幅/证书/队旗”这些类型必须由外层提示词或工具补齐 |

**结论：不改代码能做到“风格”，做不到“物料类型 + 印刷规格”。**

- 能做：用一段系统提示词 + 一个技能（Markdown）把“物料类型 → prompt 模板 + 画幅 + 文字后期规则”教给 Agent。
- 做不到：让 dsh-image-gen 的设置页出现“研学物料”下拉框；让它直接输出带出血/CMYK/DPI 的印刷 PDF。

**它本身也没有印刷能力**：输出只有 PNG/JPEG/WebP/GIF/SVG/AVIF；没有 PDF、CMYK、DPI、出血参数。画幅只有 `1:1, 3:2, 2:3, 4:3, 3:4, 4:5, 5:4, 16:9, 9:16, 21:9`，部分 provider 可用 `WIDTHxHEIGHT`，但没有 3:1 横幅、A2/A1 海报这类精确印刷比例。

## 1.3 研学/团建适配路线（3 个方案）

| 方案 | 怎么做 | 改动量 | 升级代价 | 适合 |
| --- | --- | --- | --- | --- |
| **A. 纯配置注入行业模板（推荐先做）** | 不 fork。在现有 `study-material-design` 插件里加：① 一段 `systemPrompt.context`（品牌色、物料清单、尺寸、文字必须后期排版、工具路由）；② 一个技能 `study-visual-recipes`（每种物料的 prompt 模板、负面词、画幅、示例）；③ 可选一个 `study_visual_brief` 工具，把“物料类型”翻译成完整 prompt + size/aspect | 1 个 Markdown + 约 100 行 context；可选工具约 200 行 | **几乎为零**；dsh-image-gen 升级不受影响 | POC、快速上线、物料种类还会变 |
| **B. fork 加物料预设** | 在 fork 里加 `materialPresets/stylePresets` 配置、给 `generate_image` 加 `material` 参数、把内置灵感库换成行业库、在设置页加物料选择器 | 约 10–20 个文件，3–5 天 | **高**：上游 3.5 个月发了 52 个版本，平均 2 天一个；每次升级都要 rebase | 物料类型要成为产品一级功能、长期自维护 |
| **C. 只借 provider 管线自写薄层** | 不装 dsh-image-gen。自己写一个 `study_visual_generate` 工具，直接调 OpenAI 兼容/Seedream 等 API，内置物料预设 | 1–2 周，800–1500 行 | 无上游升级，但要自己维护 provider 兼容 | 只用 1–2 个固定渠道、不要画布/订阅/GIF/多模型 |

**推荐：A，先做 1 周 POC。** 理由：dsh-image-gen 的强项是 provider 适配、批量、改图、参考图一致性和 500+ 通用灵感；弱项正好是“行业物料语义”。用外层提示词补语义，比 fork 便宜得多，也不破坏升级。

**A 方案的关键不是“写几句 prompt”，而是三件事：**

1. **工具路由**：明确告诉 Agent——物料成品/印刷走现有 `study_generate_designs`；只要背景、插画、创意图、参考图改图才走 `generate_image`。否则两个生图入口会打架。
2. **硬信息后期排版**：校名、日期、地点、安全提示、价格、二维码一律不让模型生成文字，只生成画面，后期由现有物料管线排版。
3. **物料尺寸表**：在技能里固定“海报 3:4 / 横幅 21:9 或自定义 / 胸牌 1:1 / 证书 4:3 / 社媒 4:5”这类映射；需要精确印刷比例时用 `size: "WIDTHxHEIGHT"`（仅部分 provider 支持）。

## 1.4 版本兼容（peerDependencies vs 0.2.3-alpha.3）

| 项 | 声明 | 本机实际 | 严格 semver |
| --- | --- | --- | --- |
| cordis | `>=4.0.0 <5` | 4.2.0-alpha.2 | **不满足**（预发布版本不在范围） |
| schemastery | `>=3.18.4 <4` | 3.20.0-alpha.2 | **不满足**（同上） |
| react / react-dom | `>=18.2 <20` | 宿主提供 | 满足 |
| Node | `^22.19.0 || >=24.0.0` | 24.22.3 | 满足 |

**但它是 optional peer**，而且 DSH 的 `dsh.client.inject` 只是“信息性依赖边”，不参与启动顺序。实测结果：

- 临时 profile `pnpm add` 成功，无 peer 报错；
- `--dump-config` 出现 `image-gen` 行；
- 启动 Web 成功，客户端 bundle `plugins/??dsh-image-gen/client.js` 返回 200（4.99MB），首页正常挂载；
- 未发现可见启动错误。

**风险点**：它的 `devDependencies` 还停在 DSH `0.1.7-rc.2`；客户端 inject 列表里还有 `@deepseek-ai/dsh-client-ui-settings-plugins`，这个包在 DSH 0.2.2-rc.3 已被删除。好消息是 inject 只是提示信息，而且插件同时注册了新版 `plugins.bundle.config` 和旧版 `settings.plugin.item`，所以 0.2.3 下大概率能用。**结论：能装能启动，但官方没承诺；上线前必须做一次真实设置页 + 真实生图的冒烟测试。**

## 1.5 风险清单

1. **印刷规格缺失**：没有 PDF/CMYK/DPI/出血；不能替代现有物料生产管线。
2. **文字不可靠**：AI 生成中文校名/日期/安全提示容易错字、错位；必须后期排版。
3. **两个生图入口冲突**：现有 `study_generate_designs` 与 `generate_image` 都叫“生图”，不写路由规则，模型会选错。
4. **固定 token 成本**：约 6.3k tokens/轮，用户不画图也要付。
5. **前端偏重**：4.8MB client、内置 tldraw；HTTPS 域名下无限画布还需要 tldraw 商业 license（localhost 不需要）。
6. **上游节奏快**：52 个版本/3.5 个月，fork 方案维护成本高。
7. **灵感库非行业**：500+ prompt 偏通用插画/海报，直接用于研学可能“洋气但不接地气”，需要中文行业模板。

---

# 二、Knowledge Studio + artifact-services（教育/手册插件）

## 2.1 重量数据

| 指标 | Knowledge Studio | artifact-services |
| --- | --- | --- |
| 版本 | 0.6.5 | 0.3.4 |
| npm tarball | 0.83MB | 6.04MB |
| 解包体积 | 3.4MB，59 个文件 | 7.3MB，126 个文件 |
| 主要体积 | `lib/client.js` 884KB、`lib/pdfjs.js` 2.0MB、`lib/artifacts.js` 40KB | `media/` 6.3MB（6 首 BGM MP3）、`python/` 360KB、`lib/` 280KB |
| 安装后增量（实测） | **两包合计约 227MB**（darwin-arm64，248 个包） | 同上 |
| 原生/外部运行时 | LadybugDB 原生库 20MB；Python 3.12+；Chromium/FFmpeg | Office Python 依赖 6 个包；LibreOffice Kit（宿主已带 156MB） |
| 默认工具 | 1 个（`knowledge_studio_create_artifact`）；可选索引再 +4 | 10 个（4 Office + 4 语音/媒体 + 2 转写）；开图再 +3 |
| 技能 | 1 个 | 6 个（documents/spreadsheets/presentations/pdfs/speech/video）；开图再 +1 |
| 常驻提示词（粗估） | 2,373 字符 ≈ 0.6k tokens | 12,947 字符 ≈ 3.2k tokens |

**227MB 花在哪（实测 `du`）**：

| 组件 | 体积 | 是否手册必需 |
| --- | --- | --- |
| `@rspack/binding-darwin-arm64` | 39MB | 否（Remotion 打包用） |
| `@remotion/studio` | 20MB | 否（视频） |
| `@ladybugdb/core-darwin-arm64` | 20MB | 否（本地索引） |
| `@remotion/compositor-darwin-arm64` | 17MB | 否（视频渲染） |
| `playwright-core` | 14MB | 否（PNG/PDF 浏览器兜底） |
| `mediabunny` | 11MB | 否（音视频） |
| `@esbuild/darwin-arm64` | 10MB | 否（Remotion 打包） |
| `webpack` | 7.1MB | 否（Remotion 打包） |
| 两个 npm 包本体 | 10.7MB | 是（其中 BGM 6.3MB 可删） |
| React/remark/其他 | 约 8MB | 部分 |

> 结论：**约 150MB+ 是音视频/打包链，20MB 是索引原生库，14MB 是浏览器兜底**；真正和“手册生成”有关的只有 Office Python + 少量 JS。

## 2.2 模块地图

| 能力 | 主要模块 | 依赖关系 |
| --- | --- | --- |
| 报告 DOCX/PDF/MD | KS `artifacts.js` + `studio-content.js` + `office-spec.js` + `studio-export.js` | → AS `office.js` + Python `python-docx`；PDF 走宿主 LibreOffice Kit 或 Chromium |
| 演示文稿 PPTX/PDF/HTML | KS `studio-slides.js` + `office-spec.js` + `studio-export.js` | → AS `office.js` + Python `python-pptx`；预览走 AS `office-preview.js` |
| 数据表 XLSX/CSV | KS `studio-content.js` + `office-spec.js` | → AS `office.js` + Python `openpyxl` |
| 思维导图 | KS `mindmap.js` + client | PNG 导出 → `playwright-core` + Chromium；SVG/MD 直接生成 |
| 测验 / 闪卡 | KS `studio-content.js` + `client.js` | 纯前端交互；导出 MD/PDF（PDF 走 Office/Chromium） |
| 音频概览 | KS `studio-media.js` | → AS `media.js` + `speech.js` + Remotion；TTS 用系统音色或外部 Provider |
| 视频概览 | KS `studio-media.js` + `video-poster.js` | → AS `media.js` / `video-runner.js` + Remotion + mediabunny + FFmpeg + BGM |
| 本地索引/检索 | KS `manager.js` + `store.js` + `indexer.js` + `ladybug.js` | → LadybugDB 原生库；默认不注册检索工具，但**启动时仍会 import** |
| Studio 界面 | KS `client.js`（884KB）+ `pdfjs.js`（2MB） | 官方右侧栏 tab、会话内 tab、全屏 |
| Office 生成/预览 | AS `office.js` / `official-office.js` / `structured-spec.js` / `office-preview*.js` | Python + 宿主 LibreOffice Kit |
| 语音 TTS/ASR | AS `speech*.js` / `transcription*.js` | 系统 say/System.Speech、whisper.cpp、OpenAI 兼容 ASR |
| 图像生成 | AS `images.js` / `image-tools.js` | 默认关闭，配置 `images.enabled` 才注册 |

**依赖方向**：Knowledge Studio **硬依赖** artifact-services；artifact-services 不依赖 Studio，可单独用。Office 和音视频在 AS 内部基本独立，但都被同一个 `/dsh` 适配器一次性注册。

## 2.3 可裁剪性（核心问题）

### 只要“研学手册”（资料 → 结构化 DOCX/PPTX/PDF），保留什么？

| 保留 | 原因 |
| --- | --- |
| KS `index.js`、`artifacts.js`、`tools.js`、`capabilities.js`（只留 report/slides） | 服务、成果生命周期、工具入口 |
| KS `studio-content.js`、`office-spec.js`、`studio-export.js`、`generation.js`、`basic-evidence.js` | 结构化正文、Office 规格、导出、模型调用、资料证据 |
| KS `client.js`（如果要在 Studio 面板里看/下载） | UI；不要 UI 可整块删掉 |
| AS `office.js`、`official-office.js`、`structured-spec.js`、`python/`、`office-preview*.js` | DOCX/PPTX/PDF 生成、校验、预览 |
| AS `creation-guidance.js` + `skills/shared/references/documents.md` | 写作规范 |
| 宿主 `@deepseek-ai/dsh-skill-office` + `libreoffice-kit` | 已在 DSH 0.2.3 里，PDF 转换复用，不额外装 156MB |

### 可以剔除什么？怎么剔？

| 要剔除 | 有配置开关吗 | 最小改法 | 依赖会消失吗 |
| --- | --- | --- | --- |
| 音频/视频 | **没有** | 不加载 AS 的 `/dsh` 适配器（只 import office 模块）；或 fork `dsh.js` 去掉 `installMediaTools` / `installTranscriptionTools` | **不会**；`package.json` 仍会装 Remotion/mediabunny/BGM，必须再改 deps 或删文件 |
| TTS/ASR | **没有** | 同上 | 同上（模块本身很小，主要拖累是媒体链） |
| 测验/闪卡 | **没有** | 改 `capabilities.js` 的 `BUILTIN_CAPABILITIES` + `tools.js` 的 `kind` enum + 客户端能力列表 | 会（代码量很小） |
| 思维导图/数据表 | **没有** | 同上 | 会（但 `mindmap.js` 很小，省不了多少） |
| 本地索引 | 默认不注册检索工具（`indexedRetrievalTools:false`） | 删 `manager/store/indexer/ladybug` 的 import；成果存储是 `artifacts.js` 自己的 `ArtifactStore`，不受影响 | 会，省 **20MB** 原生库 |
| 生图 | **有**：`images.enabled` 默认 false | 不用改 | 会（默认就不装 Provider 调用） |
| 技能 | **有**：`{skills:false}` | 可关 | 技能摘要不再注入 |

**结论：除了“生图”有一个真正的配置开关，其余能力（音视频、TTS、ASR、测验、闪卡、索引）都要改装配或改代码，不是配置能关掉的。**

另外两个隐蔽点：

1. **LadybugDB 是 optionalDependency，但代码在启动时 eager import**：`index.js → manager.js → store.js → ladybug.js`，`ladybug.js` 顶部直接 `require('@ladybugdb/core-*')`。所以“可选依赖”实际上是**启动必需**；`npm install --omit=optional` 会让插件启动报错。macOS arm64 有包，但官方 CI 只覆盖 Windows x64 / Linux x64。
2. **KS 的 report 能力不支持图片**：`officeSpec` 只产出 title/heading/paragraph/table；`markdownBlocks` 遇到 image 节点直接丢弃。研学手册需要的封面图、地图、活动照片、工作表，它生成不了。底层 AS 的 DOCX 其实支持 `image/list/table/page_break`，但 KS 没把它们暴露出来。

### fork 裁剪 vs artifact-services 薄层自建

| | fork KS+AS 裁剪 | AS Office 薄层自建 |
| --- | --- | --- |
| 保留的东西 | Studio UI、成果版本、引用、测验/闪卡等 | 只要 Office 生成/校验/PDF |
| 改动量 | 10–20 个文件，跨两个包；要重建 | 1 个新插件，约 600–1000 行 |
| 体积 | 227MB → 约 50–80MB（仍含 client/pdfjs/React/Playwright） | 约 1–2MB 代码 + Python 360KB；Office 子集可 vendor |
| 升级代价 | 高：KS 约每周一版，且两包版本精确配套 | 低：只依赖稳定 Office API，pin 版本即可 |
| 适合 | 手册只是 Studio 的一个入口，还要 UI/引用/测验 | 只要“手册生成”这一件事 |

**推荐：薄层自建。** 对“研学手册”这个单一目标，fork 两个包不划算；你需要的是 AS 的 `runOffice` + DOCX 规格 + 校验 + LibreOffice PDF，而不是 Studio 的 884KB 前端和 20MB 索引库。

**薄层最小形态**：

```
study_manual_generate(project, audience, days, objectives, sources)
  → LLM 产出结构化手册 JSON（封面/目录/课程目标/行程表/知识单元/工作表/安全须知/物资清单/评估表）
  → 转成 AS office spec（title/heading/paragraph/list/table/image/page_break）
  → runOffice('document', create + validate)
  → convertOfficeFile(docx → pdf)  // 宿主 LibreOffice Kit
  → 需要 PPTX 时再走 office presentation
```

这样一份内容模型可以同时出 DOCX、PDF、PPTX；KS 的 report 和 slides 是两个独立成果，反而要生成两遍。

## 2.4 版本兼容与安装复杂度

### 兼容性

| 项 | 声明 | 本机 0.2.3-alpha.3 | 严格 semver |
| --- | --- | --- | --- |
| KS/AS 的 `@deepseek-ai/*` peers | `>=0.2.1-rc.2 <0.3.0-0 \|\| >=0.2.2-rc.1 <0.2.3-0` | 0.2.3-alpha.3 | **不满足**（预发布元组规则） |
| cordis peer | `>=4.0.5 <4.1.0 \|\| 4.1.0` | 4.2.0-alpha.2 | **不满足** |
| Node | `>=24.18.0` | 24.22.3 | 满足 |
| LadybugDB | `@ladybugdb/core-darwin-arm64@0.20.1` | 已安装 | 满足（但非 CI 覆盖平台） |

官方文档写得很明确：**Studio 0.6.0 / Shared 0.3.0 只针对 DSH 0.2.1-rc.2；0.6.5 / 0.3.4 兼容 0.2.2-rc.2 系列；不要从保留的兼容代码推断其他版本**。0.2.3-alpha.3 **不在声明支持范围**。

**实测**：临时 profile 安装成功（248 个包、227MB），`--dump-config` 出现 Studio 和 AS 两行，Web 启动成功，客户端模块进入 boot 清单，首页正常挂载，无可见启动错误。**但这只证明“能装能启动”，没有验证报告生成、Studio 面板、Office/PDF 全链路。**

### 安装复杂度

1. 两个包必须**精确版本配套**安装（KS 0.6.5 精确依赖 AS 0.3.4）。
2. pnpm 会因 `esbuild` 的 postinstall 被拦截而报 `ERR_PNPM_IGNORED_BUILDS`；实测前两次安装失败，执行 `pnpm approve-builds --all`（写入 `allowBuilds: esbuild: true`）后才成功。**这不是可选项，是必踩的坑。**
3. 需要 Python 3.12+ + `python/requirements.txt`（python-docx、openpyxl、python-pptx、pypdf、reportlab、Pillow），并用 `DSH_OFFICE_PYTHON` 指向解释器。
4. 需要 Chromium/FFmpeg（Remotion）用于视频和 PDF 兜底；宿主已有 LibreOffice Kit 时，Office PDF 不需要 Chromium。
5. 需要在 profile 的 `dsh.profile.bundles` 里确认有 `@eduwork/dsh-knowledge-studio`；只装依赖不会自动等于启用。
6. 不要重复注册第二份 `@eduwork/dsh-artifact-services/dsh`。

## 2.5 风险清单

1. **体积与依赖**：227MB、248 个包、20MB 原生库、Python 环境、Chromium/FFmpeg；对一个“生成手册”的功能过重。
2. **官方不支持 0.2.3-alpha**：能启动，但 API 行为、Studio 面板、Office 子调用都可能出现未覆盖的差异。
3. **裁剪必须动代码**：音视频/TTS/ASR/测验/索引都没有配置开关；fork 后要跟每周版本。
4. **工具与 token 膨胀**：11 个工具 + 7 个技能常驻，其中语音、转写、视频、表格、测验对“手册”没用，却会干扰模型选工具。
5. **手册结构不匹配**：report 只有标题/段落/表格，没有封面图、目录、页眉页脚、工作表；PPTX 是另一个 slides 成果，不是同一份手册的另一种导出。
6. **Ladybug 原生库是隐形硬依赖**：optional 只是 npm 语义，启动即 import；`--omit=optional` 会直接崩。
7. **体积/版本连锁**：KS 与 AS 精确配套，升级要同时换两个包；Studio 客户端 884KB + pdfjs 2MB，手册场景用不到。

---

# 三、总统筹建议

## 3.1 两个插件 vs 自研薄层

| 维度 | dsh-image-gen | KS + AS 整包 | 自研薄层 |
| --- | --- | --- | --- |
| 解决的问题 | 通用创意图 | 教育内容创作全家桶 | 只解决研学物料/手册 |
| 体积 | 39MB | 227MB | 1–2MB 代码 + Python（Office 子集） |
| 提示词开销 | 6.3k tokens | 3.8–4.5k tokens（+ 可选工具） | 0.5–1k tokens |
| 行业适配 | 靠外层提示词/技能 | 靠 fork 改 capability | 天生按行业设计 |
| 升级维护 | 跟上游即可 | 跟两个包 + 每周版本 | 自己维护，但代码少 |
| 0.2.3-alpha 兼容 | 实测能装能启动，未承诺 | 实测能装能启动，官方不支持 | 只依赖稳定 Office API/Python |

## 3.2 推荐架构

```
研学工作台
├─ study-material-design（现有）
│   ├─ 物料成品/印刷/项目：study_generate_designs（保留）
│   ├─ 新增 systemPrompt.context：工具路由 + 品牌/尺寸/文字规则
│   └─ 新增 skill：study-visual-recipes（物料 → prompt 模板）
├─ dsh-image-gen（原样安装，只当创意图层）
│   └─ generate_image / edit_image / find_inspiration
└─ study-manual（新薄层）
    ├─ 读资料（宿主 fs/PDF 工具）
    ├─ LLM → 手册结构化 JSON
    └─ AS Office 子集 → DOCX/PDF/PPTX
```

**分工一句话**：

- 物料成品（海报、横幅、胸牌、证书、展架）→ 现有 `study_generate_designs`，保证印刷/尺寸/文字。
- 创意素材（背景、插画、主视觉、参考图改图）→ `dsh-image-gen`。
- 研学手册（DOCX/PDF/PPTX）→ 自建 `study-manual` 薄层，用 artifact-services 的 Office 能力，不用 Knowledge Studio 整包。

## 3.3 落地顺序（建议 1–2 周 POC）

1. **第 1–2 天**：在 `study-material-design` 里加路由 prompt + `study-visual-recipes` 技能；用 dsh-image-gen 生成 3 类物料（海报背景、横幅、胸牌），验证中文文字/品牌色/尺寸是否可控。
2. **第 3–5 天**：写 `study-manual` 最小工具：一份 JSON 手册结构 → DOCX → PDF（宿主 LibreOffice），拿真实研学资料跑 2 份手册，和 KS 的 report 输出对比。
3. **第 6–7 天**：决定是否需要 PPTX、封面图、目录；需要就扩 Office spec，不需要就收口。
4. **只有以下情况才考虑 fork/整包**：必须在 Studio 面板里版本管理/引用/测验；或物料类型必须成为设置页一级选项；或手册只是 Studio 多能力之一。

## 3.4 最终取舍

- **dsh-image-gen：采用，但“降级使用”**——只做创意图，不做排版；用外层提示词/技能补行业语义；不 fork，先跑 POC。
- **Knowledge Studio：不采用整包**——227MB、11 个工具、官方不支持当前宿主，且它的 report 结构撑不起研学手册；只借 artifact-services 的 Office 薄层。
- **自研薄层：值得做**——手册是高频、结构固定、可模板化的业务，自己掌握模板和导出比背一个教育全家桶更划算。

**一句话总结**：生图用 dsh-image-gen 的“能力”，手册用 artifact-services 的“零件”，都不要把整包当产品底座。

---

## 附：关键证据位置

- `dsh-image-gen@0.12.5`：`package.json`（依赖/peer）、`lib/index.js`（Config、7 个工具、`systemPrompt.context`、灵感库 `BUNDLED_INSPIRATION_CATALOG`）、`lib/client.js`（4.8MB UI，tldraw）。
- `@eduwork/dsh-knowledge-studio@0.6.5`：`lib/capabilities.js`（8 个内置能力写死）、`lib/tools.js`（1 个默认工具）、`lib/ladybug.js` + `lib/manager.js` + `lib/store.js`（启动即加载原生库）、`lib/studio-export.js`（PDF 走 LibreOffice/Chromium）、`lib/office-spec.js`（report 不支持图片）、`docs/MIGRATION.md` / `docs/RC1_COMPATIBILITY.md`（只支持 0.2.1-rc.2 / 0.2.2-rc.2）。
- `@eduwork/dsh-artifact-services@0.3.4`：`lib/dsh.js`（无条件注册 10 个工具）、`python/requirements.txt`（6 个 Python 包）、`docs/PLATFORMS.md`（平台要求）。
- 宿主：`runtime/node_modules/@deepseek-ai/dsh@0.2.3-alpha.3`、cordis 4.2.0-alpha.2、schemastery 3.20.0-alpha.2；`dsh-skill-office` + `libreoffice-kit` 已内置。
- 上游说明：`packages/client/AGENTS.md`（`dsh.client.inject` 仅为信息性依赖边）；`docs/upgrade-guide/v0.2.2-rc.3`（`dsh-client-ui-settings-plugins` 已删除）。
- 实测：`/tmp/dsh-eval-home` 两个临时 profile；image-gen `node_modules` 39MB；KS+AS `node_modules` 227MB/248 包；两者均启动成功（未配置模型密钥，未做真实生成）。
