# dsh-image-gen 安装与研学主题适配报告（P2）

> 日期：2026-12-02
> 宿主：`@deepseek-ai/dsh@0.2.3-alpha.3`（Node 24.22.3，darwin-arm64）
> Profile：`study`（`harness-poc/dsh-home`，端口 3180，研学 mock 后端 8896）
> 插件：`dsh-image-gen@0.12.5`（npm latest）
> 约束：不 fork、不改它的包；主题适配只写 `study-material-design` 的 client CSS；**未编辑其 host（index.ts / systemPrompt.context / 工具注册）**；未做任何真实付费生图。
> 范围更新：协调方在 P3 完成后把本任务收缩为「安装冒烟 + 主题 UI 适配」，routing context 归 P3，本报告只记录现状，不改它。

---

## 0. 一页结论

| 项 | 结论 |
| --- | --- |
| 兼容性 | **能装、能启动、界面能用**。0.12.5 在 0.2.3-alpha.3 上：boot 无 slot error，安装后设置页、Image Studio、Gallery、Inspiration 均正常渲染。 |
| 安装体积 | 约 **36MB**（插件本体，含 4.99MB client bundle）；运行时依赖只有 `undici`。 |
| 主题适配 | **大部分自动适配**：它吃 `--dsw-alias-*` 宿主 token，研学壳已把 brand-primary 设成 `#ff8a1f`。**需要适配层的地方**是它自己的一层 `--ig-blue` / `--inspiration-blue`（默认 `#2f64f5`）和若干写死的蓝色渐变按钮；已用 CSS 覆盖为品牌橙，不 fork。 |
| 未适配 | tldraw 无限画布内部 UI（工具栏、页面菜单、网格底色）保持原样，按「画布功能优先」取舍；图片上的深色操作浮层保留（对比度需要）。 |
| 业务路由 | `study-material-design` 已有 `systemPrompt.context`（`study:image-routing`）把图像生成统一路由到 image-gen；当前代码库已按 P3 重构，旧 `study_generate_designs` 工具已删除，见 §5。 |

前后对比截图（1440×900）在 `shots/imagegen/`：

| 页面 | 适配前 | 适配后 |
| --- | --- | --- |
| 生图入口（会话输入栏） | `before-session-entry.png` | `after-session-entry.png` |
| Studio / Generate 主界面 | `before-studio-generate.png` | `after-studio-generate.png` |
| Generate 面板底部（主按钮） | `before-generate-bottom.png` | `after-generate-bottom.png` |
| 画廊 | `before-gallery.png` | `after-gallery.png` |
| 设置页（生图配置） | `before-settings-img.png` | `after-settings-img-top.png` |
| 设置页（Interface / 开关） | `before-settings-toggled.png` | `after-settings-interface.png` |

---

## 1. 安装

```sh
cd harness-poc
export DSH_HOME="$PWD/dsh-home"
export PATH="$PWD/.tools/node-v24.22.3-darwin-arm64/bin:$PATH"
./runtime/node_modules/.bin/dsh plugin --profile study add dsh-image-gen@latest
```

- 第一次 `@latest` 解析到 **0.12.4**（pnpm 元数据缓存/发布时序），随后显式升级到 **0.12.5**（npm `dist-tags.latest` 当前为 0.12.5）。
- `dsh plugin add` 自动把 `dsh-image-gen` 追加到 `dsh-home/profiles/study/package.json` 的 `dsh.profile.bundles`，无需手工改 bundle 列表。
- 安装副作用：pnpm 在 `profiles/study/pnpm-workspace.yaml` 写入
  `minimumReleaseAgeExclude: [dsh-image-gen@0.12.5]`（0.12.5 太新，绕过最小发布年龄策略）。这是 pnpm 的供应链策略记录，不是业务代码。
- 实测安装体积：`du -sh node_modules/dsh-image-gen` ≈ **36MB**；`lib/client.js` 4.99MB（含 tldraw），`lib/index.js` 2.53MB；运行时依赖仅 `undici@8.13.1`。

## 2. 启动与冒烟

- 重启：`start-harness.sh`（nohup，3180）。
- `dsh study --dump-config` 出现 `dsh-image-gen` 的 `image-gen` 条目；`GET /study/api/plugins` 返回
  `dsh-image-gen 0.12.5`，`harness 0.2.3-alpha.3`。
- 浏览器（Playwright 1440×900）加载：控制台 **0 error / 0 pageerror**，网络 **0 个 4xx/5xx**（首轮出现两次瞬时 500，复测消失，与当时并发的 P3 热改写有关；最终状态干净）。
- 设置页链路：设置 → Plugins → `dsh-image-gen` → 「Image Generation」卡片完整渲染（默认 provider、超时、11 个 provider 状态、Workspace、Interface、Infinite canvas、Components/Running）。
- **无密钥状态下的预期行为明确**：所有云端 provider 显示 `Key missing / Not configured`，Studio 生成面板底部提示 “Configure an API key for at least one cloud image provider in Settings.”，Generate 按钮可点但会走该提示，不会发起请求。**没有做真实付费生成。**
- 生图入口：插件默认**不显示**输入栏入口（Interface 开关默认关闭）。在设置里勾选
  「Show the image model pill and Image Studio button in the chat input bar」后，会话输入栏出现
  `Gemini` provider pill 和 `Open Image Studio` 按钮；右侧栏新增 `Image Studio` 标签页（Gallery / Studio / Inspiration / Favorites）。
  该开关是一次性的界面偏好，已写入插件设置。

## 3. 拆包结论：它用什么做样式

- client 是单文件 CJS（`window.__ModuleLoader__.load`），样式通过 4 个 `createElement('style')` 注入，类名前缀统一为 **`.dsh-ig-*`**（459 个类）。
- **宿主 token**：23 个 `--dsw-alias-*`（`brand-primary`、`label-*`、`border-*`、`bg-layer-*` 等）。宿主把 `--dsw-alias-brand-primary` 覆盖成 `#ff9418/#ff8a1f` 后，焦点环、选中 checkbox、Studio 激活 tab 等自动变橙。
- **它自己的主题层**：`.dsh-ig-workbench` 里定义了
  `--ig-blue: var(--dsw-alias-brand-primary-new-colorprimary-new-color, #2f64f5)`。
  这个 token 名在 0.2.3-alpha.3 里不存在，所以 `--ig-blue` 实际落在蓝色 fallback；灵感库另有一套 `--inspiration-blue:#2f64f5`。
- **写死的颜色**：`#386cf6→#2758e7` 的 Generate 主按钮、`#3b82f6→#2563eb` 的弹窗主按钮、灵感库主按钮、GIF 编辑器，以及大量 `rgba(47,100,245,…)` 的软蓝底/光晕。

## 4. 适配手段（已落地，全部在 study-material-design 内）

文件：
- `plugins/study-material-design/src/client/shell.css.ts` 新增 `IMAGEGEN_CSS`
- `plugins/study-material-design/src/client/index.tsx` 注入 `SHELL_CSS + PAGE_CSS + IMAGEGEN_CSS`

选用的是**优先级 ③：宿主 CSS 作用域补丁**，没有用 fork，也没有依赖它的配置项（除了「显示输入栏入口」这个必要的功能开关）。规则只匹配 `.dsh-ig-*`，不会污染其他界面；卸载 study-material-design 即整体移除。

覆盖清单：

| 类别 | 处理 |
| --- | --- |
| 插件内部强调色变量 | `.dsh-ig-workbench { --ig-blue:#ff8a1f; --ig-blue-line: … }`；`.dsh-ig-inspiration { --inspiration-blue:#ff8a1f }` |
| 主按钮 | `.dsh-ig-generate-button`、`.dsh-ig-modal-btn-primary`、`.dsh-ig-save`、灵感库 `.dsh-ig-inspiration-use` / `.is-active` chip / `.dsh-ig-baoyu-btn.is-primary` → 橙色渐变（`#ff9a3c→#ff7a1a`），危险态 `.is-cancel` 保持红色 |
| 选中/悬停软蓝底 | count-pill、model-checks、canvas-toolbar、mode-switch、compare-box、upload、reference、status-badge、recent-item、workspace-filter、canvas-hint、generation-orbit、save-gallery、pill-option-active、tag-model 等 → 橙色浅底 |
| 焦点/描边 | 输入框、下拉、搜索框、textarea、provider 行 → 橙色 outline / 光晕 |
| GIF 编辑态 | `#3b6cf0/#5b8cff` → 橙 |
| 链接 | `.dsh-ig-link`、`.dsh-ig-savedto-open` → `#e8700a` |
| 圆角/字体 | 输入、按钮、下拉、数量 pill 统一 9px；字体跟随研学壳 PingFang/系统栈 |
| 中性色 | 中性状态点由蓝色改灰 `#9ca3af`；错误/成功/警告色（红/绿/琥珀）保留语义 |

## 5. 与研学业务的衔接（只记录，未改动）

按协调方范围更新，本节只说明现状；**本任务没有编辑 host 代码、systemPrompt.context 或工具注册**。当前代码库已经完成了比原任务要求更强的收口（P3 重构）：

- `plugins/study-material-design/src/index.ts` 已注册
  `ctx.systemPrompt.context({ name:'study:image-routing', order:58, text: IMAGE_ROUTING_CONTEXT })`。
- 该 context 明确：一切图像生成（创意图、物料成品图、改图、放大）只能使用
  `generate_image / generate_images / edit_image`；`/api/generate`、`study_generate_designs`、
  `study_task_status`、`study_request_review` **均已废弃**；`study_fill_template` 只展开提示词包，不生图；
  中文校名/日期等硬信息生成后必须逐字校对，印刷前按实际比例裁切并保留出血。
- 因此本任务原要求的「印刷成品物料仍走 study_generate_designs」**没有再加**：该工具已从代码中删除，
  再加会引导 Agent 调用不存在的工具。现在的路由是「image-gen 出图 + 模板包提供印刷规格」，
  与原意（防止两个生图入口打架）一致，且只有一个入口。

如果后续要恢复「印刷管线独立」的策略，需要先恢复后端 `study_generate_designs` 工具，再改这段 context；
不建议在 Agent 层同时保留两个都能“生图”的工具。

## 6. 未适配死角 / 取舍

1. **tldraw 无限画布内部**：左侧工具栏、页面菜单、网格底色仍是 tldraw 原生（白底+浅蓝网格）。按任务要求「画布功能优先」，只适配外围 chrome。tldraw 主题有自己的 `licenseKey`/主题 API，强行换皮收益低、升级易碎。
2. **图片上的深色操作浮层**（卡片工具栏、lightbox 计数器/导航、GIF 控件）保留深色/彩色，这是压在照片上的对比度需要，不改。
3. **设置页顶部的 README 文档块**：由宿主 Markdown 渲染，外观跟随设置页，不受 `.dsh-ig-*` 控制。
4. **状态色**红/绿/琥珀未改成品牌橙，避免丢失语义。
5. **对话内生图卡片（tool call card）** 没有实拍：需要真实生成才会出现，本次按约束不付费生成。静态审计显示它主要使用 `--dsw-alias-*` token 与 `.dsh-ig-card-*`，选中态 checkbox 用 brand token，适配层已覆盖其可见强调色；但缺少端到端截图证据。

## 7. 风险与后续建议

1. **版本兼容仍是“实测可用”，不是官方承诺**：插件 devDeps 停在 DSH 0.1.7，`dsh.client.inject` 里仍引用 0.2.2 已删除的 `@deepseek-ai/dsh-client-ui-settings-plugins`。当前加载器只 `require` react，所以 0.12.5 实测正常；但上游改 slot 契约时仍可能断。建议锁版本（profile 里用精确版本而不是 `^`），升级前跑本报告的冒烟清单。
2. **固定 token 成本**：7 个工具 + 2 段 context，约 6.3k tokens/轮，用户不画图也要付。研学场景可接受，但要知道。
3. **client bundle 4.99MB**（含 tldraw），首屏有额外下载成本；只在小程序/低带宽场景才需要关注。
4. **tldraw 商业 license**：localhost 不需要；一旦部署到 HTTPS 非 localhost 域名，无限画布 5 秒后停止渲染，需要在设置页填 license key。
5. **升级后重跑**：`shots/imagegen/` 的 `after-*.png` 可作为视觉回归基线；重点看 Generate 主按钮、数量 pill、Text-to-image 切换、设置页 radio/checkbox 是否仍为橙色。
6. **主题覆盖是“追加式”的**：如果插件未来新增硬编码蓝色类名，不会自动变橙，需要按类名补一条规则；`IMAGEGEN_CSS` 里的注释已说明这一点。

---

## 8. 复现步骤（最短路径）

```sh
cd harness-poc
export DSH_HOME="$PWD/dsh-home"
export PATH="$PWD/.tools/node-v24.22.3-darwin-arm64/bin:$PATH"

# 1) 安装（已装则跳过）
./runtime/node_modules/.bin/dsh plugin --profile study add dsh-image-gen@0.12.5

# 2) 构建研学插件（含 IMAGEGEN_CSS）
( cd plugins/study-material-design && npm run build )

# 3) 启动
nohup sh ./start-harness.sh > /tmp/dsh-study.log 2>&1 &

# 4) 浏览器 1440x900 打开 3180，进入任一会话
#    设置 → Plugins → dsh-image-gen → 勾选 Interface 开关
#    输入栏出现 Gemini pill + Open Image Studio；右侧栏 Image Studio 可看生成面板/画廊
```

无密钥时预期：provider 全部 `Not configured`，Generate 前提示配置 API key；不会发出付费请求。
