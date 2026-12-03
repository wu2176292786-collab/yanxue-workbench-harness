# P8 Liquid Glass 视觉改造报告

工作区：`harness-poc/`（未使用 git，未修改主体仓库）
运行：`http://127.0.0.1:3180`（PID 69980），mock 8896（PID 82411）
状态：`npm run typecheck` / `npm run build` 通过；服务重启日志 `error|fail` 计数 0。

## 1. 结果概述

P8 在 P7 Apple 风格成果上完成两轮改造：

1. **去品牌橙**：全站品牌橙 `#ff9418` 及 hover/active/rgba/装饰圆点统一替换为柔和玻璃蓝；实心蓝控件文字改为深色 `#1D1D1F`；Logo 橙针改为蓝灰。
2. **Liquid Glass 控件体系**：主按钮、次按钮、搜索框、分段控件、开关、卡片、左右栏统一为半透明玻璃 + 顶部高光 + 细白描边 + 蓝灰分层柔影。
3. **侧边栏加严到 iOS liquid glass 目标图**：浅蓝灰渐变底上的悬浮磨砂玻璃板；每个导航项（含未选中）都是独立玻璃胶囊；选中态淡蓝竖向渐变；卡片厚玻璃；所有阴影蓝调；插件图标为玻璃小方块内嵌图标；分区用留白不用线。
4. **增量 2**：删除左栏底部 Harness 卡片；放大「设置与模型」；「最近对话」独立滚动，头与插件区固定。

## 2. 设计系统

### 色板

| Token | 值 | 用途 |
| --- | --- | --- |
| `--st-accent` / `--accent` | `#A8C5EE` | 玻璃蓝主色 |
| `--st-accent-strong` | `#8FB4E8` | 悬停/强调 |
| `--st-accent-deep` | `#6A9BE0` | 选中/实心 |
| `--st-accent-soft` | `#EAF1FB` | 浅蓝底 |
| `--st-accent-text` | `#4A6FA5` | 蓝字/图标 |
| `--st-accent-ink` / `--accent-ink` | `#1D1D1F` | 实心蓝上的文字 |
| `--st-bg` / `--bg` | `#F2F3F6` / `#F2F4F8` | 中性浅灰底 |

### 玻璃层

- 玻璃填充：`linear-gradient(180deg, rgba(255,255,255,.84), rgba(255,255,255,.58))`
- 柔和填充：`linear-gradient(180deg, rgba(255,255,255,.74), rgba(255,255,255,.46))`
- 淡蓝滑块：`linear-gradient(180deg, #C6DAF5 0%, #A8C5EE 52%, #9ABCEA 100%)`
- 玻璃轨道：`linear-gradient(180deg, rgba(231,235,242,.92), rgba(224,229,238,.92))`
- 高光/内阴影：`inset 0 1px 0 rgba(255,255,255,.92)`、`inset 0 -1px 0 rgba(84,116,166,.12)`
- 细描边：`rgba(255,255,255,.85)`，深色边界仅 `rgba(31,45,70,.08)`
- 蓝调阴影：`rgba(56,84,130,.08~.12)` + `rgba(70,110,170,.26~.38)` + `rgba(90,130,190,.36)`；选中蓝影使用 `rgba(70,105,160,.20)` / `rgba(100,140,200,.38)` / `rgba(110,150,210,.46)`

### 字体层级

- 品牌标题 22px / 700 / -0.5px；副标题 12.5px / 400。
- 主导航 15px / 500；选中 15px / 600；最近对话 13.5px / 400。
- 「设置与模型」56px 高 / 17px / 700 / 图标 24px，明显大于主导航（44px / 15px / 500 / 19px）。
- 页面 H1 保持 32px / 600 / -0.37px。

## 3. 侧边栏目标图逐项对应

| 目标要求 | 实现 |
| --- | --- |
| 背景不是平灰，浅蓝灰渐变/径向晕光 | `.st-side` 三层背景：20% 顶部蓝晕 + 右下蓝晕 + `#f8fafd → #eef2f9 → #e9eef6` 竖向渐变 |
| 悬浮磨砂玻璃板 | 24px 圆角、10px 外边距、白色 1px 高光边、蓝灰大柔影、`backdrop-filter: blur(22px) saturate(1.35)` |
| 每个导航项独立玻璃 pill（未选中也是） | `.st-nav` 全部为白玻璃渐变 + 顶部 1px 高光 + 底部内阴影 + 白描边 + 蓝影 |
| 选中态淡蓝竖向渐变 + 更强蓝影 | `.st-nav[aria-current="page"]` 使用 `#C6DAF5→#A8C5EE→#9ABCEA`，深色字，蓝影三层 |
| 卡片厚玻璃 24–28px | 页面卡片 24px；右栏卡片 22–26px；均半透明白 + `blur(20px)` + 顶部高光带 + 蓝调外影 |
| 所有阴影蓝调 | 设计 token 与页面级阴影均改为 `rgba(56,84,130/70,110,170/90,130,190/…)`，无中性黑阴影作为主投影 |
| 插件图标玻璃小方块 | `.st-plugstack i` / `.st-plug i` 28–30px、9px 圆角、白描边、内高光；内嵌山形/图片/手册/链接等 SVG 图标 |
| 分区用留白不用线 | 左栏去掉右边线；顶栏 tabbar 去掉 border-bottom；右栏无左边线，仅靠间距与阴影分层 |
| 字体强对比 | 品牌 700、设置 700、主导航 500、选中 600、最近对话 400；标题 22 vs 副标题 12.5 |

品牌 Logo：侧栏与对话首页的品牌 PNG 统一加
`filter: grayscale(1) sepia(1) hue-rotate(176deg) saturate(.62) brightness(1.02)`，橙色罗盘改为蓝灰；字标用 `grayscale(1) contrast(1.06)` + `multiply`，去掉白底灰块。

## 4. 增量 2 实现

### 4.1 删除 Harness 卡片

- 删除左栏底部整段 `.st-foot`（DeepSeek Harness / 插件化扩展运行 / 版本号 / 无限图标）。
- 实测 `document.querySelectorAll('.st-foot').length === 0`，页面文本不再包含「插件化扩展运行」。
- `release` 状态保留读取但不再渲染，避免影响插件信息请求。

### 4.2 放大「设置与模型」

- 从 38px / 14px 小号导航项改为 **56px / 17px / 700**，图标 24px 蓝色，位于主导航之后、最近对话之前。
- 实测 computed：`height:56px; font-size:17px; font-weight:700`；主导航：`44px / 15px / 500`；选中主导航：`600`。

### 4.3 最近对话独立滚动

- 结构：`.st-recent`（flex:1 1 0; min-height:0）→ `.st-recent-head`（固定，不滚动）+ `.st-recent-list`（`overflow-y:auto`、`flex:1 1 0`、细蓝滚动条）。
- 固定区：品牌、主导航、设置与模型、插件区均 `flex:none`；只允许最近对话收缩。
- 超过 5 条时头部出现「全部 / 收起」，展开后同样只在列表内部滚动。
- 实测（注入 14 条临时行后）：
  - `listClientHeight = 214`，`listScrollHeight = 834`，`scrollTop = 120` 生效；
  - 区块头 `top = 541`、插件区 `top = 810` 保持不变；
  - 左栏 `scrollHeight = 938 = clientHeight`，整体不滚动、不撑高、不把插件区顶出视口。

## 5. 覆盖范围

- 左栏：悬浮玻璃板、品牌区、7 个主导航、设置项、最近对话、插件区、折叠态。
- 顶栏：项目标题/状态/操作、玻璃 tabbar（对话协同 / 任务计划 / 工具与资源）。
- 右栏：项目数据工作区、执行画布（`.xc-root`）、工具卡、流程节点、状态胶囊。
- 四个移植页：模板中心、素材中心、研学项目 + 项目详情、任务计划、工具与资源。
- IMAGEGEN：`.dsh-ig-*` 强调色、胶囊按钮、工作台 tab、画廊；tldraw 选中工具；输入区图像工作台快捷按钮。
- 会话：输入框发送按钮、主/次按钮、开关、搜索框、分段控件、卡片、弹层。

## 6. 关键文件

| 文件 | 内容 |
| --- | --- |
| `plugins/study-material-design/src/client/shell.css.ts` | `SHELL_CSS` / `IMAGEGEN_CSS` / `EXECUTION_CANVAS_CSS`：侧栏、顶栏、tab、卡片、开关、发送按钮、tldraw、`xc-fig-back` |
| `plugins/study-material-design/src/client/shell.tsx` | 侧栏结构重排、删除 footer、放大设置项、最近对话滚动、插件 SVG 图标 |
| `plugins/study-material-design/src/client/ui.tsx` | 品牌图去橙 filter、通用卡片/次按钮玻璃化、页面底色 |
| `plugins/study-material-design/src/client/pages/styles/kit.css` | 蓝色 token + 旧橙色 token 兼容别名、页面壳、按钮、弹层 |
| `plugins/study-material-design/src/client/pages/styles/glass.css` | 四页的搜索/卡片/分段/主次按钮/状态胶囊玻璃覆盖层 |
| `plugins/study-material-design/scripts/build-page-css.mjs` | 将 `glass.css` 作为最后一份页面 CSS 编译进 `page-css.ts` |
| `plugins/study-material-design/src/client/page-css.ts` | 页面 CSS 构建产物（约 112KB）；最终 `lib/client.js` 约 1.08MB（含内联品牌 base64） |

页面里的历史橙色字面量（`rgba(255,148,24)`、`#FFF4E8`、`#FFE0BF`、`#FF9418` 等）已批量替换为蓝系；同时保留 `--orange*` 作为蓝色别名，旧规则无需逐条改名。

## 7. 验收与实测

### 构建

- `node scripts/build-page-css.mjs`：成功。
- `npm run typecheck`：通过。
- `npm run build`：成功，`lib/client.js` 1.08MB。

### 服务

- 3180 重启成功，日志 token 输出正常；`grep -ciE 'error|fail'` = 0。
- Playwright `console error`：0 条错误。
- 1440×960 下 `document.documentElement.scrollWidth - innerWidth = 0`（无横向溢出）。

### 无橙色扫描

对 `color / backgroundColor / borderColor / boxShadow / backgroundImage` 做计算样式扫描（筛选 `r>190, 100<=g<=180, b<90`）：

| 页面 | 橙色命中 | 饱和蓝命中 |
| --- | --- | --- |
| 对话工作台 | 0 | 0 |
| 模板中心 | 0 | 0 |
| 素材中心 | 0 | 0 |
| 研学项目 | 0 | 0 |
| 任务计划 | 0 | 0 |
| 图像工作台 | 0 | 0 |

说明：素材中心缩略图是用户/示例位图内容，保留原图颜色，不属于品牌色替换范围；语义红（缺失）与状态绿（进行中/完成）保留。

### 关键 computed 值

- 侧栏：`border-radius:24px`；背景三层渐变；`box-shadow` 蓝调三层；`backdrop-filter: blur(22px) saturate(1.35)`。
- 未选中导航：`linear-gradient(rgba(255,255,255,.84), rgba(255,255,255,.58))`，白描边 `.85`，蓝影 + 内高光。
- 选中导航：`linear-gradient(#C6DAF5, #A8C5EE 52%, #9ABCEA)`，`color:#1D1D1F`，蓝影三层。
- 设置项：`height:56px; font-size:17px; font-weight:700`。
- 搜索框：胶囊 `99999px`，柔和玻璃渐变 + 内凹阴影。
- 分段选中：与选中导航同款淡蓝渐变 + 深色字。
- 卡片：`24px`、`rgba(255,255,255,.74→.46)`、`blur(20px) saturate(1.35)`、蓝影。
- 开关 ON：轨道 `#DDE8F9→#CFE0F6`，旋钮 `#BCD3F2→#8FB4E8`；OFF：轨道 `#E7E9EE→#DDE0E7`，白色旋钮。
- 发送按钮：淡蓝玻璃渐变 + `#1D1D1F` 图形；禁用态透明度 `.5`。
- tldraw 选中工具：`::after` 淡蓝渐变 + 深色图标（覆盖原生 `rgb(47,100,245)`）。
- 图像工作台快捷按钮：内联饱和蓝被覆盖为淡蓝玻璃 + 深色图标。
- `xc-fig-back`：原生橙黄径向渐变被覆盖为蓝灰玻璃渐变。

## 8. 截图索引

`harness-poc/shots/liquid-glass/`：

| 文件 | 内容 |
| --- | --- |
| `00-workbench.png` | 对话工作台：悬浮玻璃侧栏、顶栏 tab、右栏项目数据、输入区 |
| `01-templates.png` | 模板中心：搜索、分段、筛选胶囊、24px 玻璃卡片 |
| `02-assets.png` | 素材中心：文件夹玻璃栏、搜索、分段、上传按钮、素材卡 |
| `03-projects.png` | 项目空间：统计、状态胶囊、项目卡、新建虚线卡 |
| `04-project-detail.png` | 项目详情：标题区、统计卡、物料表格 |
| `05-plan.png` | 任务计划：步骤条、计划玻璃卡 |
| `06-tools.png` | 工具与资源：工具清单玻璃卡 |
| `07-imagegen.png` | 图像工作台：玻璃工具栏、淡蓝选中工具、画布 |
| `08-glass-kit.png` | 控件特写：搜索、分段、开关 ON/OFF、次按钮、主按钮 Continue |
| `09-sidebar-closeup.png` | 侧栏 2× 特写：玻璃胶囊、选中渐变、图标玻璃方块、设置项、插件区 |

## 9. 已知边界

1. **示例位图颜色**：素材中心的缩略图是示例内容图，保留原橙红色；P8 只替换 UI 品牌橙与装饰橙。
2. **语义色**：进行中/完成的绿色、缺失/错误的红色属于状态语义，未改为蓝色。
3. **tldraw 内部**：只通过 CSS 覆盖选中工具与快捷按钮颜色，不改其结构与行为。
4. **右栏工具卡长 ID**：执行画布工具卡在 1440 宽下会把 `study_list_materials` 等长标识换行，这是插件内容排版；P8 已统一其玻璃/颜色，未改其网格结构。
5. 所有改动位于 `harness-poc/` 内；未执行任何 git 操作，未修改主体仓库。
