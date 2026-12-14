# P7 研学外壳 Apple 风格视觉改造 — 验收报告

日期：2026-12-02
范围：`harness-poc/plugins/study-material-design`（研学壳）、四个入口页样式、`IMAGEGEN_CSS` 适配层、右栏工作区外观覆盖。
未改 host / 后端 / 小程序；未使用 git。

---

## 1. 设计规约落地

| 规约 | 实现 |
| --- | --- |
| 雾面铝灰底 | `--st-bg` / `--bg` / `--xc-bg` = `#F5F5F7`，左栏、页面宿主、右侧工作区统一 |
| 纯白卡片 | `--st-card` / `--panel` / `--xc-surface` = `#FFFFFF`，明暗交替分区 |
| 正文深色 | `--st-text` / `--text` / `--xc-ink` = `#1D1D1F`；次级文字 `#6E6E73` |
| 唯一交互色 | 全站只保留品牌橙 `#ff9418`（hover `#e8800f` / active `#c96f0c` / 浅底 `#FFF4E8`）。蓝色 `#3a64f0`、黑色主按钮、红橙双色字标均已移除 |
| 17px 正文 | 页面宿主与外壳根节点 `font-size:17px`；页面标题说明、卡片标题、项目表格正文、计划/工具清单均为 17px，元信息保留 12–15px（Apple 的 secondary 层级） |
| 紧字距标题 | 一级标题 `letter-spacing:-0.37px`；`.st-title`、`.st-head h3`、页签标题、卡片标题同步负字距 |
| 99999px 胶囊 | `.st-btn` / `.mini-btn` / `.as-btn` / 上传按钮 / 页签 / chip / `.xc-btn` 全部全圆胶囊 |
| 主/次按钮配对 | 主按钮实心橙 + 白字；次按钮白底 + `#D2D2D7` 描边胶囊；hover 只做橙色明暗/浅底变化，无厚阴影 |
| 卡片圆角 | 卡片 16px、弹窗 22px、输入框 12px（均在 12–18px 规约内，弹窗按浮层放宽） |
| 零投影 | `--sh-soft/--sh-lift/--sh-pop` 全部置 `none`；卡片、弹窗、顶栏、页签、Toast、浮层均无 elevation 阴影。仅保留 3px 橙色 focus ring 作为可访问性焦点指示 |
| 超大留白 | 页面内边距 `28px 40px 64px`，卡片 padding 20–22px，网格 gap 20px，内容密度降一档 |
| 无彩色渐变背景 | 模板缩略图三套渐变、资产骨架屏、项目封面网点、工具卡奶油渐变、灵感库渐变全部改纯色；按钮渐变改实心橙 |
| 品牌区 | 左栏「研学实践宝」改为 22px / 700 / `-0.37px` 全深色字标，火山图标保留并简化为白+橙两色（去绿、去暖黄、去渐变） |
| 禁用项 | 无第二个强调色、无导航厚阴影、无彩色渐变铺底 |

交互色取值：`#ff9418`（`--orange` / `--st-orange` / `--xc-brand` / `--ig-blue` 全部对齐）。

---

## 2. 改动清单

| 文件 | 内容 |
| --- | --- |
| `src/client/shell.css.ts` | `SHELL_CSS` 整体重写（tokens / 左栏 / 顶栏 / 页签 / 右栏 / 对话卡片 / 进度条）；`IMAGEGEN_CSS` 对齐 `#ff9418`、主按钮改实心胶囊、去渐变投影；新增 `EXECUTION_CANVAS_CSS`（右栏实际由 study-execution-canvas 渲染，用作用域覆盖保持全站一致，不改对方源码） |
| `src/client/shell.tsx` | 品牌字标改单色深色；插件图标 tint 全部中性化；运行中状态点改品牌橙；内联字号/圆角随体系放大 |
| `src/client/ui.tsx` | 工作台卡片圆角/间距、ghost 按钮胶囊化、品牌名紧字距单色、页面底色与 17px 正文 |
| `src/client/index.tsx` | `BRAND_ORANGE` 改 `#ff9418`，主按钮 hover 改 `#e8800f`，字体栈补 SF Pro；注入 `EXECUTION_CANVAS_CSS` |
| `src/client/pages/styles/kit.css` | 页面基座 tokens 全部替换为 Apple 色板；按钮、弹窗、浮层、Toast 重设；修复 `.study-page-host` 自身未命中 `border-box` 导致的 80px 横向溢出 |
| `src/client/pages/styles/page-templates.css` | 追加 Apple 视觉层：标题 32px/-0.37、搜索胶囊、工具条、chip、卡片、骨架屏、填写弹窗 |
| `src/client/pages/styles/page-assets.css` | 追加 Apple 视觉层：上传胶囊按钮、侧栏、搜索/类型切换、资产卡、选择栏、上传弹窗 |
| `src/client/pages/styles/page-projects.css` | 追加 Apple 视觉层：主按钮改橙、项目卡零阴影、详情表格/统计卡、创建弹窗；`pj-primary` 深色主按钮覆盖为橙色 |
| `src/client/page-css.ts` | 由 `scripts/build-page-css.mjs` 重新生成（构建产物） |
| `lib/index.js`、`lib/client.js` | `npm run build` 产物 |

> 说明：P3 之后 PlanCard / GenerateCard 已随生图管线删除，对话内只剩宿主消息与工具卡片；本次按现存 UI 调整，`ui.tsx` 的通用 `data-study-card` 卡片同步改为白底 16px 零阴影。

### 右栏工作区
右栏 `sidebar.right.pane.tab` 的同一 key 被 `study-execution-canvas` 以更高优先级覆盖，实际可见的是它的执行画布。为满足「全站唯一交互色 / 零阴影 / 无渐变」，本插件注入 `EXECUTION_CANVAS_CSS`：

- `.xc-root` 用双类名提高特异性（对方样式表在本表之后注入），把 `--xc-bg/--xc-surface/--xc-line/--xc-ink/--xc-brand` 全部对齐 Apple 色板；
- 工具卡、节点、阶段条、菜单、抽屉、灵感库去渐变、去投影，统一 16px 圆角与 `#ff9418` 强调；
- 胶囊化 `.xc-btn`，主按钮实心橙；
- 未修改 `study-execution-canvas` 任何源码，卸载本插件即回退。

---

## 3. 对照检查表（实测值来自 Playwright computed style）

| # | 检查项 | 规约 | 实测 | 结果 |
| --- | --- | --- | --- | --- |
| 1 | 底色值 | `#F5F5F7` | `.study-page-host` = `rgb(245,245,247)`；`.st-side` = 同值；`.xc-root` = 同值 | ✅ |
| 2 | 卡片底色 | `#FFFFFF` | `.tp-card` / `.as-card` / `.pj-card` / `.xc-tool` = `rgb(255,255,255)` | ✅ |
| 3 | 正文色 | `#1D1D1F` | `--text` / `--st-text` / `--xc-ink` = `#1D1D1F` | ✅ |
| 4 | 交互色唯一性 | 仅 `#ff9418` | 页签选中 `rgb(255,148,24)`；主按钮 `rgb(255,148,24)`；`--xc-brand` 实测 `#ff9418`；源码无蓝色/第二个强调色 | ✅ |
| 5 | 胶囊按钮 | 99999px | `.mini-btn` / `.st-btn` / `.as-btn` / `.tp-tab` / `.xc-btn` computed `99999px` | ✅ |
| 6 | 17px 正文 | 17px | 页面宿主 `17px`；模板页说明 `17px`；卡片标题 `17px`；计划/工具清单 `17px` | ✅ |
| 7 | 负字距标题 | -0.37px 级 | `.tp-head-copy h1` = `-0.37px`；`.pj-head h1` = `-0.37px`；`.st-title` = `-0.37px` | ✅ |
| 8 | 零阴影 | 无 elevation | `.tp-card` / `.as-card` / `.pj-card` / `.as-modal` / `.xc-tool` `box-shadow:none`；`.st-top`/`.pj-tab` 选中态 `none` | ✅ |
| 9 | 无渐变 | 不铺彩色渐变背景 | 装饰性渐变全部改纯色；唯一保留：项目卡进度环 `conic-gradient(品牌橙, 发丝灰)`，属数据编码而非背景装饰 | ✅（附注） |
| 10 | 卡片圆角 | 12–18px | 卡片 16px、弹窗 22px、输入框 12px | ✅ |
| 11 | 横向溢出 | 1440 无溢出 | `document.scrollWidth = 1440`；模板/素材/项目页均可纵向滚动 | ✅ |
| 12 | 控制台 | 无 error | Playwright `console error`：0 条 | ✅ |

---

## 4. 截图证据（1440×900，`shots/apple-style/`）

| 文件 | 内容 |
| --- | --- |
| `00-workbench.png` | 工作台对话 + 顶栏页签 + 右栏执行工作区（真实会话数据） |
| `01-templates.png` | 模板中心（页签、chip、卡片网格、胶囊搜索） |
| `02-assets.png` | 素材中心（上传胶囊、目录栏、类型切换、资产卡） |
| `03-projects.png` | 研学项目（新建项目主按钮、项目卡、状态胶囊） |
| `04-project-detail.png` | 项目详情（事实 chip、统计卡、物料表格） |
| `05-plan.png` | 任务计划（步骤胶囊、物料清单） |
| `06-tools.png` | 工具与资源（17px 清单） |
| `07-settings.png` | 设置入口（左栏「设置与模型」→ 原生设置面板） |
| `08-session-workspace.png` | 有内容的会话 + 右栏画布/工具卡（品牌橙、零阴影） |
| `09-template-modal.png` | 模板填写弹窗（22px 圆角、橙色主胶囊、描边次胶囊、12px 输入框） |

---

## 5. 验证记录

- `npm run typecheck`：通过（tsc 无输出）。
- `npm run build`：通过，`lib/index.js 20.70 kB`、`lib/client.js 914 kB (gzip 169.6 kB)`。
- `node scripts/build-page-css.mjs`：4 files / 95,275 chars，`.study-page-host` 复合选择器护栏通过。
- 3180 重启：kill 旧进程后以 `start-harness.sh` 重新拉起，日志仅两行正常输出：
  - `[study] attachments.readImageRequest: legacy maxBytes target shim installed …`
  - `dsh web: http://127.0.0.1:3180/?token=…`
  - 日志中 `error|fail` 计数 = 0；端口 3180 正常 LISTEN。
- 浏览器控制台 error = 0；页面无横向滚动。
- 8896 mock 数据后端未改动、未重启。

---

## 6. 遗留与说明

1. **项目卡进度环**是唯一保留的 `conic-gradient`，用于表达物料完成比例（品牌橙 + 发丝灰），不是装饰性背景；若要求绝对零渐变，可改为纯色圆环 + 数字。
2. **设置面板**是 Harness 宿主 UI（`ui-settings`），不属研学插件自有界面，本次只保证入口可用与宿主品牌 token 对齐，未改其内部样式。
3. **dsh-image-gen 内部画布（tldraw）**保持原样；其外框按钮/选中态/输入焦点已通过 `IMAGEGEN_CSS` 对齐品牌橙与胶囊体系，功能优先。
4. 右栏执行画布由独立插件渲染，本插件只注入作用域覆盖；若对方后续改类名或新增渐变组件，需要同步覆盖层。
5. 未运行 git、未修改主体仓库；所有改动位于 `harness-poc/` 内。
