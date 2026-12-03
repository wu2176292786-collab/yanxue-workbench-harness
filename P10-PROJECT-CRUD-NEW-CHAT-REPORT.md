# P10 增量报告：项目 CRUD + 新建对话

工作区：`harness-poc/`（未使用 git，未修改主体仓库）
服务：`http://127.0.0.1:3180`（**我重启过 3180**）
状态：`npm run typecheck` / `npm run build` 通过；重启日志 `error|fail` 计数 0；浏览器 console 0 错误；1440/1280 均无横向溢出。

## 1. 后端现状核实

`study-mock/server` 的项目接口已经完整，不需要补：

| 能力 | 路由 | 现状 |
| --- | --- | --- |
| 创建 | `POST /api/projects` | 已有；201 `{ project }`，校验 `missing_name` / `invalid_field` / `logo_not_found` |
| 删除 | `DELETE /api/projects/:id` | 已有；永久删除项目及物料行，200 `{ ok, deleted }` |
| 列表 | `GET /api/projects` | 已有；带 `materialCounts` |

双驱动一致性：`JsonlProjectStore` 与 `PostgresProjectStore` 都实现了 `createProject` / `deleteProject`（`study-mock/server/src/projects/store.ts` 第 171/232 与 311/484 行），本次直接复用，未改后端数据域。

实测直接调用 mock：

- 新建项目后 `GET /api/projects` 能读到 `school`、`theme`、`activityDate`、`headcount` 等字段（`headcount: 88` 为整数）；
- `DELETE` 返回 `{ ok: true }`，项目与物料行消失。

## 2. 工作台项目列表：新建 + 删除

### 2.1 新建项目

- 页面右上角与列表首卡都有「新建项目」入口；右上角是实心淡蓝玻璃 pill（`mini-btn pj-primary`），列表首卡是虚线玻璃卡。
- 玻璃弹层表单字段对照后端 schema：
  - 必填：项目名称（≤60）；
  - 可选：学校/机构、活动主题、活动日期、活动地点、参与对象、人数、课程（顿号分隔，最多 20 项）；
  - 另保留「从策划方案导入」（粘贴/上传）自动填充，不生成图片、不计费。
- 空名称校验：点击「创建项目」时显示行内红字「请填写项目名称」并聚焦输入框；后端错误通过 toast 显示。
- 提交调用 `projectApi.create()`；成功后关闭弹层、刷新列表，并弹出「已创建「…」」toast，附「打开」动作。不再自动跳详情，确保新建后能立刻在列表看到卡片。
- 人数按 1–100000 整数校验；课程最多 20 项。

### 2.2 删除项目

- 每张项目卡右上角增加小号垃圾桶图标，默认透明，卡片 hover / 键盘聚焦时显现；原有「⋯ → 删除项目」菜单保留。
- 点击任一入口都打开玻璃确认弹层，文案明确「项目及其 N 行物料清单会被永久删除。此操作不可撤销——若只想收进归档，请使用「归档项目」。」
- 确认后调用 `projectApi.delete()`，从列表移除并 toast「已删除「…」」；取消/关闭不会发请求。

## 3. 对话页：新建对话

- 顶栏 tab 组右侧、最近对话入口左侧新增「新建对话」玻璃 pill：优先实心淡蓝渐变（`#C6DAF5 → #A8C5EE → #9ABCEA`）、深色字、聊天加号图标。
- 对话页、任务计划页、工具与资源页三处顶栏都有该入口（`PageTabs` 与 `StudyTopBar` 共用）。
- 点击调用宿主原生 `c.uiWorkspace.startSession()`，不自造会话；先 `select(null)` 回到对话，再由宿主打开空白会话（含未发送草稿的原生复用行为）。
- 新建后的空白会话会出现在「最近对话」列表顶部，标题「未命名对话」、时间位置显示「未发送草稿」，并保持当前会话高亮；发送第一条消息后交给宿主正常命名/排序。
- 最近对话数据仍来自 `c.sessions.list`，只把过滤条件改成「非子会话，且非空白或就是当前会话」，没有新增数据通道。

### 3.1 窄栏适配

顶栏按钮增多后在 1280 宽度会挤压，因此用容器查询（`container-type:inline-size`）做两级收缩：

- 容器 ≤620px：页签显示短标签「对话 / 计划 / 工具」，完整名称放在 `title`；
- 容器 ≤430px：「新建对话」变 36px 图标按钮（保留 `aria-label` / `title`），「最近对话」只留图标、数量与箭头；
- 1440 对话栏（464px）显示短页签 + 完整「新建对话」+ 完整「最近对话」；任务计划/工具页全宽显示完整页签与按钮。
- 实测 1440 / 1280 顶栏按钮组右边缘均在 tabbar 内（-5px / -14px），页面横向溢出 0。

## 4. 验收实测

### 构建与服务

- `npm run typecheck`：通过。
- `npm run build`：通过，`lib/client.js` 约 1.10 MB。
- 3180 重启成功；日志 `error|fail` = 0。
- 浏览器 console / pageerror：0 条。
- `document.documentElement.scrollWidth - innerWidth`：1440 与 1280 均为 0。

### 项目 CRUD（Playwright）

1. 打开项目空间 → 点「新建项目」→ 不填名称点「创建项目」：出现「请填写项目名称」，弹层不关闭。
2. 填写名称 + 学校「阳光实验小学」+ 日期「2026年4月12日」+ 人数 120 → 创建：弹层关闭、仍停留列表、新卡片出现在首位、toast 出现。
3. 直接查 mock：`school = 阳光实验小学`、`activityDate = 2026年4月12日`、`headcount = 88`（第二组字段校验数据）均正确落库。
4. hover 新卡片 → 垃圾桶图标 opacity 1 → 点击 → 确认弹层文案包含「永久删除 / 不可撤销」→ 确认删除：卡片消失、toast「已删除」。
5. 测试数据已清理，列表恢复 5 个项目。

### 新建对话（Playwright）

1. 从「西溪湿地研学宣传设计」会话点「新建对话」：页面回到空白首页，最近对话列表出现「未命名对话 / 未发送草稿」并高亮。
2. 从「喀斯特研学海报生成」再点「新建对话」：当前高亮由「喀斯特研学海报生成」切换为「未命名对话」，空白首页出现。
3. 在任务计划页点「新建对话」：回到对话空白页，入口在计划页同样可见。
4. 最近对话列表首位即新空白会话，计数同步。

## 5. 截图索引

`harness-poc/shots/liquid-glass/`：

| 文件 | 内容 |
| --- | --- |
| `00-workbench.png` | 对话页顶栏：短页签 +「新建对话」+「最近对话」 |
| `05-plan.png` | 任务计划页（已更新） |
| `06-tools.png` | 工具与资源页（已更新），右上角两个入口 |
| `16-projects.png` | 项目空间最终列表 |
| `17-project-create-modal.png` | 新建项目弹层：空名称行内错误 |
| `18-project-create-filled.png` | 新建项目弹层：名称 + 学校/日期/人数已填 |
| `19-project-card-created.png` | 创建成功：新卡在首位，hover 显示垃圾桶与更多 |
| `20-project-delete-confirm.png` | 删除二次确认：不可撤销说明 |
| `21-new-chat-entry.png` | 对话顶栏：「新建对话」玻璃 pill |
| `22-new-chat-open.png` | 新建对话后：空白会话在最近对话首位、未发送草稿、高亮 |
| `23-plan-new-chat.png` | 任务计划页的「新建对话」入口 |

## 6. 关键文件

| 文件 | 改动 |
| --- | --- |
| `plugins/study-material-design/src/client/pages/Projects.tsx` | 创建成功后留在列表并刷新；空名称行内错误与聚焦；卡片 hover 删除按钮 |
| `plugins/study-material-design/src/client/pages/styles/page-projects.css` | `.pj-del` hover 显现、红色悬停；`.pj-field-error` |
| `plugins/study-material-design/src/client/pages/styles/glass.css` | 删除按钮并入玻璃控件基线 |
| `plugins/study-material-design/src/client/shell.tsx` | `NewChatButton`、短/长页签、当前空白会话入列并置顶、「未发送草稿」；`StudyTopBar`/`PageTabs`/`PlanPage`/`ToolsPage` 接入 `newSession` |
| `plugins/study-material-design/src/client/shell.css.ts` | 新建对话主按钮、`.st-tab-actions`、容器查询窄栏收缩 |
| `plugins/study-material-design/src/client/pages/page-css.ts` | `build-page-css.mjs` 重新编译（5 个样式文件） |
| `plugins/study-material-design/src/client/index.tsx` | `newSession = select(null) + uiWorkspace.startSession()`，注入会话顶栏与计划/工具页 |

## 7. 边界

- 新建对话完全复用宿主空白会话：若已有未发送草稿，新对话会回到该草稿（宿主原生 `startSession` 语义），不额外创建重复空白会话。
- 空白会话只在它是当前会话时出现在最近列表，避免历史空白记录堆积。
- 删除是不可恢复操作，确认文案已提示用归档代替。
- 后端未改动；JSONL 与 Postgres 两条写入/删除路径均为既有实现。
- 所有改动位于 `harness-poc/` 内；未执行 git 操作，未修改主体仓库。
