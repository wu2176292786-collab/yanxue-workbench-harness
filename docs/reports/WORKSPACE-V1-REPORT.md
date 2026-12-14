# Workspace V1.0 首页工作台报告（Mission Control）

- 任务：`task_a4e0c43256c4` / dispatch `ctx_6cb0fcf98861`
- 仓库：`/Users/wuliang/orca/workspaces/yanxue-workbench/harness-poc`
- 分支：`task/workspace-v1`
- 日期：2026-12-03
- 约束：未修改 `upstream/`；未触发 8790 生图/审批；未读取或修改桌面旧副本。

---

## §1 审计（动手前的事实）

### 1.1 架构现状

| 层 | 位置 | 结论 |
| --- | --- | --- |
| Harness 宿主 | `runtime/`、`dsh-home/profiles/study/` | 3180 是用户 dsh 系统；左栏、会话、项目空间、插件系统都在宿主里 |
| 研学插件（Host） | `plugins/study-material-design/src/index.ts` | 负责注册左栏、顶栏、主区页面、右侧项目数据面板；客户端 bundle 由 tsdown 产出 `lib/client.js` |
| 研学插件（Client） | `plugins/study-material-design/src/client/` | 现有 Liquid Glass 外壳在 `shell.tsx` / `shell.css.ts`；静态页面 CSS 由 `scripts/build-page-css.mjs` 拼进 `page-css.ts` |
| 业务后端 | `study-mock/server/` | Fastify + JSONL store；已有 projects / templates / assets / plans；插件通过 `/study/api/*` 代理到 `127.0.0.1:8896` |
| 数据目录 | `study-mock/server/data/`（桌面副本，运行时路径） | 真实业务数据；本次只读并派生，不写入 |

### 1.2 原有首页

`study-dashboard` 原本挂的是 `ProjectsPage`（项目列表页），不是跨项目工作台。它没有：

- 全局统计（除项目列表本身）
- 待办/审批入口
- Agent 执行动态
- 项目日程
- 插件能力驱动的快速入口
- 六种数据状态与四档响应式

左栏宽实测 259px（1440 视口），符合 240–260 要求；外壳已有玻璃卡片、冰蓝/强调色变量，本次新增 `workspace.css` 作用域变量，不改品牌 logo、不改左栏结构。

### 1.3 数据缺口（审计结论）

| 首页想要 | 现有数据 | 处理 |
| --- | --- | --- |
| 进行中项目 | 项目 `status=active` | 真实派生 |
| 待我确认 | 项目/物料状态 | 派生 4 类待办；无独立审批表 |
| Agent 执行中 | Harness `c.sessions.list` | 真实会话 `running` 状态 |
| 今日已完成 | 物料 `status=done` 且 `updatedAt` 在今天 | 真实派生 |
| 团队成员/人数 | **无成员模型** | 只显示「本机」，不编造人数；团队 Tab 明确空态 |
| 团队项目 | **无团队归属字段** | 诚实空态「还没有数据来源」 |
| 审核/交付期限 | **无审核日期/交付日期字段** | 日历明确注明只含活动日期 |
| 通知/全局搜索/空间切换 | **无接口** | 标记「即将上线」，点击给出去处，不做假结果 |
| 星标 | 无后端字段 | 浏览器 localStorage 的真实用户状态，跨设备不同步 |

---

## §2 范围与数据契约

### 2.1 首页边界

首页只做 Mission Control：状态、发现任务、启动插件、恢复项目、看 Agent 动态、看日程。

**没有**在首页重建：完整 Agent 对话、执行画布、工具详情、设计编辑器、项目管理。深链一律回现有工作区：

- 项目行 → 恢复该项目最近的 `projectId + sessionId`（不新建会话）
- 待办 → 对应项目工作区（审批在项目工作区完成，首页没有勾选绕过）
- 快速入口 → 模板中心 / 工具页，或新建对话并预填可编辑指令（用户确认后才发送）
- 日历事件 → 对应项目
- Agent 动态 → 已有会话

### 2.2 新增聚合接口

`GET /api/workspace/overview`（`study-mock/server/src/app.ts` → `workspace/overview.ts`）

响应：

```ts
{
  generatedAt: number,
  dataNote: string,
  stats: { activeProjects, pendingConfirmation, doneToday },
  todos: WorkspaceTodo[],       // 最多 20 条
  schedule: { items, note },
  projects: WorkspaceProject[]
}
```

派生规则（全部有来源，无随机数、无趋势、无百分比）：

- `activeProjects`：`status === 'active'` 的项目数
- `pendingConfirmation`：所有待办中排除「交付」后的数量
- `doneToday`：物料 `status === 'done'` 且 `updatedAt` 落在今天
- `stage`：无物料 → `plan`；全完成 → `done`；有生成中 → `executing`；否则 `material`；归档单独标 `archived`
- `todos`：
  - 无物料 → 方案确认
  - 有失败物料 → 审核
  - 有未开始物料 → 清单确认
  - 全部完成 → 交付（不计入「待我确认」）
- `schedule.items`：仅 `active` 项目，且 `activityDate` 能被解析；支持 `2026-01-20`、`2026年1月20日`、`2026/1/20`、`1月20日 – 1月24日`、`至/到/~` 范围；缺年份按当年并在 UI 标注「年份未注明」；跨年范围会进位
- `dataNote` 原文向 UI 声明「统计、待办与日程均由项目记录、物料状态和活动日期实时派生」

### 2.3 客户端数据层

`workspace/data.ts`：

- `useOverview()`：首屏 loading；成功后 30s 刷新；失败 5s 重试
- 有数据后的刷新失败：网络错误 → `offline`；HTTP 错误 → `stale`；保留上次数据并显示横幅，不闪回骨架
- 401 → `expired`（登录过期）；403 → `forbidden`；5xx 的代理技术错误统一转成人话，不直接展示 `fetch failed`
- `usePluginCaps()`：读 `/study/api/plugins`，快速入口只指向真实已装插件；`活动排期` 无插件能力，明确置灰「即将上线」
- `useStarredProjects()`：`localStorage['study.workspace.starred.v1']`，真实本地状态

---

## §3 组件清单

| 组件 | 文件 | 职责 |
| --- | --- | --- |
| `WorkspacePage` | `workspace/WorkspacePage.tsx` | 布局、数据装配、路由/会话恢复、Toast |
| `WorkspaceTopBar` | `workspace/WorkspaceTopBar.tsx` | 搜索（只读 + 即将上线）、通知（禁用 + 说明）、头像/空间菜单 |
| `WelcomeBanner` | `workspace/WelcomeBanner.tsx` | 问候语 + 副标题 + 山峦/日出 SVG |
| `OverviewCards` | `workspace/OverviewCards.tsx` | 四张统计卡；失败时显示 `—` 而非无限骨架 |
| `QuickActions` | `workspace/QuickActions.tsx` | 六个插件能力入口，禁用态与徽标 |
| `RecentProjects` | `workspace/RecentProjects.tsx` | 我负责/团队/星标；项目行、星标、恢复会话 |
| `TodoPanel` | `workspace/TodoPanel.tsx` | 最多 5 条真实待办；无 checkbox；完整标题 tooltip |
| `AgentActivity` | `workspace/AgentActivity.tsx` | Harness 会话动态；运行中/最近更新；无百分比/ETA |
| `ProjectCalendar` | `workspace/ProjectCalendar.tsx` | 周/月视图、事件点、议程、点击进项目 |
| `Skeleton / EmptyState / DataFailure / StaleBanner` | `workspace/States.tsx` | 加载/空/错误/权限/过期/断线六态 |
| 数据类型 | `workspace/types.ts` | 与接口一一对应 |
| 数据 hooks | `workspace/data.ts` | 拉取、刷新、能力、星标、格式化 |
| 装饰 SVG | `workspace/art.tsx` | 山景、六个 3D 小图标、确定性项目封面 |
| 样式 | `pages/styles/workspace.css` | 全部作用域样式、四档响应式、减弱动效 |

样式构建：`scripts/build-page-css.mjs` 的 `FILES` 增加 `workspace.css`，重新生成 `page-css.ts`。

---

## §4 API / 交互接入记录

### 4.1 页面注册

`plugins/study-material-design/src/client/index.tsx`：

- `study-dashboard` 由 `ProjectsPage` 改为 `WorkspacePage`
- 注入 `hooks.sessionList`、`openProject`、`openSession`、`newSession`、`startPrompt`
- `openConversation`：先退出面板再 `openSession`，恢复已有会话
- `startPrompt`：新建对话 + 预填可编辑指令，不自动发送
- 项目行恢复会话时用 `pinnedSession` 保证「从哪个项目点进来就停在哪个项目」，避免历史 links 把当前项目改回另一个

### 4.2 代理

`PASSTHROUGH_PREFIX` 增加 `workspace`：

```ts
/^\/study\/api\/(templates|assets|projects|library|plans|workspace|health)(\/|$)/
```

### 4.3 真实数据验证快照（2026-12-03，随数据变化）

- 进行中项目 11
- 待我确认 11
- Agent 执行中 0（当时无运行中会话）
- 今日已完成 0
- 日程 8 条（2025-01-20、2026-01-20、2026-04-15、2026-12-24 ×2、2026-12-25 ×3）
- Harness 会话 14 个

页面没有出现任何 mock 统计、趋势箭头或虚构百分比。

---

## §5 视觉与设计系统

新增作用域变量（不覆盖宿主主题）：

- 底 `#EDF2F9`、冰蓝 `#8FB5E8`、强调 `#327FE5`
- 主文 `#182333`、次文 `#64748B`
- 成功 `#259A6D`、等待 `#E5A34A`、失败 `#D85C5C`
- 卡片：半透明冷白 + 1px 冷边 + 内外高光 + `backdrop-filter`
- 标题 32px（≤1024 为 28px）；模块标题 18px；正文 14px；辅助 11–13px
- 玻璃胶囊按钮：默认/悬停/按下/焦点/禁用均有状态
- 动效 150–250ms；卡片 hover 抬升 2–3px；`prefers-reduced-motion` 关闭位移、旋转与脉冲
- 山景/日出为内联 SVG，浅蓝山体 + 暖色日光，无外部图片依赖

与现有 Liquid Glass 的融合：复用 `--ws-*` 局部 token，没有改 `shell.css.ts` / `glass.css` 的既有权重与宿主品牌 token。

---

## §6 状态与响应式

### 6.1 六种数据状态

| 状态 | 表现 |
| --- | --- |
| loading | 统计卡/列表/日历骨架屏 |
| empty | 团队无来源、星标为空、无项目、无待办、无日程，各自给出出口 |
| error | 顶部失败条 + 统计卡 `—` + 各面板「暂时读不到」+ 重试 |
| permission-denied（403） | 「没有权限查看工作台数据」，按钮禁用，避免无效重试 |
| expired（401） | 「登录状态已过期」+「重新登录」（刷新页面走宿主登录） |
| offline / stale | 保留上次数据，横幅说明「连接断开/刷新失败」+ 立即重试；恢复后自动消失 |

### 6.2 四档实测

| 视口 | 文档横向溢出 | 工作台横向溢出 | 主/侧栏 |
| --- | --- | --- | --- |
| 1920×1080 | 无 | 无（1640/1640） | 1190 + 380，gap 22 |
| 1440×900 | 无 | 无（1160/1160） | 752 + 340，gap 20 |
| 1280×800 | 无 | 无（1000/1000） | 592 + 340，gap 20 |
| 1024×768 | 无 | 无（744/744） | 单列 708；侧栏两列 346+346，日历通栏 |

断点：1500 收窄侧栏；1360 压缩统计卡/项目行次要信息；1240 侧栏移到主栏下方；1024 两列统计 + 三列快捷入口；860 单列侧栏。所有尺寸无文字重叠、按钮遮挡；1280/1440 的长标题按省略号截断并提供 tooltip。

---

## §7 验证记录

### 7.1 命令

```bash
cd study-mock/server && node --test test/workspace.test.mjs   # 8/8 pass
cd plugins/study-material-design && npx tsc --noEmit          # clean
cd plugins/study-material-design && node scripts/build-page-css.mjs && npm run build  # ok
```

后端测试覆盖：日期解析（ISO/中文/范围/缺年份）、空库、方案待办、物料计数/今日完成/阶段/待办、失败行、归档排除。

### 7.2 浏览器交互（Playwright，已登录 3180 真实环境）

- 搜索：只读输入 + 「即将上线」徽标；点击弹出 Toast，指路「研学项目/模板中心/素材中心」
- 通知：禁用 + title 说明
- 空间菜单：当前空间真实；切换项禁用「即将上线」；菜单不透明、无内容穿透
- 星标：Star 切换写入 localStorage；星标 Tab 即时反映；空态给出操作说明
- 团队 Tab：诚实空态，不展示虚构项目
- 快速入口：物料设计 → 模板中心；更多工具 → 工具页；策划/批量/手册 → 新对话 + 可编辑提示词；活动排期禁用
- 项目行：恢复已有 sessionId，最近会话数不增加；项目 header 与点击行一致
- 待办：点击进入对应项目；无 checkbox，审批不在首页绕过
- 日历：月/周切换；默认选中有安排的最近日期；点事件进入对应项目；周视图以选中日期所在周为准
- 断线：停掉 8896 后显示 stale 横幅并保留数据；重启后「立即重试」恢复
- 错误：停服后刷新进入 error 态，统计卡显示 `—`，文案为运营人员可读的中文

### 7.3 截图

`shots/workspace-v1/`：

- `workspace-1920x1080.png`
- `workspace-1440x900.png`
- `workspace-1280x800.png`
- `workspace-1024x768.png`
- `workspace-1024x768-scrolled.png`、`workspace-1024x768-panels.png`
- `state-search-toast-1920x1080.png`
- `state-space-menu-1920x1080.png`、`state-space-menu-detail.png`
- `state-calendar-week-1920x1080.png`
- `state-tab-team-1920x1080.png`、`state-tab-starred-empty-1920x1080.png`
- `state-offline-stale-1920x1080.png`、`state-error-1920x1080.png`
- `state-reconnected-1920x1080.png`

---

## §8 自评（100 分制，阈值 90）

| 维度 | 得分 | 说明 |
| --- | --- | --- |
| 信息架构与模块完整 | 25 / 25 | 品牌区、欢迎区、四统计卡、六入口、继续工作、待办、Agent 动态、日程全部落地 |
| 真实数据与契约 | 24 / 25 | 全部数字可追溯；无成员/团队/期限数据时不编造。扣 1：星标仅本地 |
| 视觉还原与设计系统 | 18 / 20 | 布局、玻璃、配色、字号对齐高保真；山景插画比参考图更克制，1280/1440 少量标题截断 |
| 交互与路由/会话恢复 | 14 / 15 | 深链全部回工作区，恢复 projectId+sessionId；搜索/通知/空间切换按约束标记待上线 |
| 响应式与六态 | 9 / 10 | 四档无溢出；六态齐全；1024 下侧栏自然落到主栏下方（需滚动） |
| 工程质量/测试/报告 | 4 / 5 | 8/8 测试、tsc、构建、截图齐全；首页级 e2e 未落成自动化脚本 |
| **合计** | **94 / 100** | |

### 硬性失败项自查

- 编造数据：无。统计、待办、日程、Agent 状态均可追溯；成员显示「本机」而非虚构人数；无趋势/百分比/ETA。
- 死按钮：无。六个快捷入口全部有真实去向或禁用说明；搜索/通知/空间有明确「即将上线」与出口。
- 权限绕过：无。首页没有审批通过、没有 checkbox 直接完成待办；审批回项目工作区。
- 回归：左栏、Study Agent、项目空间、模板中心、素材中心、已装插件均保留；`upstream/` 未改。

---

## §9 未完成 / 后续建议

1. **团队项目与成员模型**：需要后端项目归属、成员表与当前用户身份；目前团队 Tab 与成员信息保持诚实空态。
2. **通知中心**：需要通知事件表与已读状态。
3. **全局搜索**：需要跨项目/物料/模板的索引接口；当前只给去处，不做假结果。
4. **空间切换**：需要空间模型与切换 API；当前菜单只展示当前空间。
5. **审核/交付期限**：项目层没有这两个日期字段；日历不显示，避免编造。补齐字段后可直接接入。
6. **星标同步**：目前 localStorage；接入用户偏好接口后可跨设备。
7. **首页自动化 e2e**：本次用 Playwright CLI 手工验证并截图，建议后续补一条稳定脚本覆盖四档尺寸与关键点击。

---

## §10 环境与运行状态

- 已重启 3180（`./start-harness.sh`，`DSH_HOME=dsh-home`，profile `study`），页面正常登录。
- study-mock 在 8896 运行，`/api/workspace/overview` 返回 200；验证过程中曾短暂停服测试 stale/error，已恢复。
- 8790 真实付费生图后端未启动、未调用、未审批；本次没有任何生图请求。
- 提交：
  - `9501804` feat(workspace): 新增工作台聚合接口 /api/workspace/overview
  - `a6e5c11` feat(workspace): Mission Control 首页工作台 UI
  - 本次收尾提交：报告 + 状态/响应式/文案修正（见 `git log`）
- 未纳入提交的既有改动：`deploy/profile/*`、`dsh-home/profiles/study/cordis.patch.yml`、`plugins/study-manual/*`、`plugins/study-material-design/cordis.patch.yml`、`shell.css.ts`、`shell.tsx` 等（任务开始前已存在）。

---

# 附录：增量 1（欢迎区插画替换）与增量 2（项目删除）

- 任务：`task_fd3aaf0aafaf` / dispatch `ctx_91c80f510e22`
- 分支：`task/workspace-v1`
- 日期：2026-12-03

## A1 欢迎区 3D 品牌插画

### A1.1 素材与零成本裁切

参考图 `docs/design-refs/workspace-v1/banner-target.png`（1860×845）。左 2/3 的 baked 标题「你好，开启新的研学工作…」不能入镜。

- 裁切区域：`x 1080–1860, y 165–705`（780×540），只含右侧纸飞机、橙/深色环绕弧线、浅蓝波浪底与倒影。
- 先用 `x=1040` 试裁，右缘残留标题句号的一个笔画，因此起点右移到 `1080`；终稿逐像素检查无文字残留。
- 缩放为 566×392，四周加 20px 透明留白后输出 606×432 RGBA WebP（27.5 KB）。留白是为了让右缘的环绕弧线在羽化时不被削掉。
- 未使用生图：本次没有任何 image-gen 调用，成本为 0。

### A1.2 与欢迎区底色的融合

直接裁切会留下可见的浅色矩形。处理步骤：

1. **频率分离**：高斯模糊半径 28 提取低频背景，按饱和度/暗度生成蒙版，把低饱和背景统一到欢迎卡片的冷白色阶（约 `rgb(235,243,254) → rgb(238,243,251)`）；纸飞机、弧线、波浪保持原色。
2. **边缘羽化**：20px 透明留白内侧再做 14px alpha 渐隐，矩形边界消失；右缘弧线因留白而完整。
3. 页面侧只保留一层很淡的 `drop-shadow(0 14px 26px rgba(46,78,130,.10))`，让图形落在卡片上而不是“贴”在卡片上。
4. 嵌入方式：`banner-asset.ts` 导出内联 `data:image/webp;base64`，dsh 插件 bundle 不需要额外的静态资源路由；`banner-plane.webp` 作为可复现的源文件一并保留。

### A1.3 布局与响应式

HTML 文字层未改：`h1` 仍是「你好，开启新的研学工作。」，副标题、`aria-labelledby` 原样保留；新插画是 `img alt="" aria-hidden="true"`，不参与读屏。

| 视口 | 插画高度 | 定位 | 实测结果 |
| --- | --- | --- | --- |
| ≥1360（含 1920/1440） | 212px | `right:-8px; bottom:-34px` | 完整显示，底部倒影落在卡片下沿 |
| ≤1360（1280） | 164px | `right:0; bottom:-6px` | h1 右缘 634px，插画左缘 666px，无重叠 |
| ≤1024 | 152px | `right:-6px; bottom:-6px` | h1 右缘 628px，插画左缘 799px，无重叠 |
| ≤860 | 136px，`opacity:.55` | `bottom:-4px` | 弱化退到文案之后，正文可读 |

四档下 `document.documentElement.scrollWidth === innerWidth`，无横向溢出。1280 起 `h1` 为 28px，保证单行不与插画相撞。

### A1.4 截图

`shots/workspace-v1/`（`shots/` 在 `.gitignore` 中，不入库）：

- `banner-before-1920x1080.png`（替换前 CSS 山景）
- `workspace-1920x1080.png`、`banner-welcome-1920x1080.png`
- `workspace-1440x900.png`、`banner-welcome-1440x900.png`
- `workspace-1280x800-banner.png`、`banner-welcome-1280x800.png`
- `workspace-1024x768-banner.png`、`banner-welcome-1024x768.png`

## A2 项目空间删除项目

### A2.1 审计结论

删除入口原本已存在且可用，不是残缺占位：

- 卡片右上角 `.pj-del` 垃圾桶，默认 `opacity:0`，`hover` / `focus-visible` 显现；卡片菜单里也有「删除项目」。
- 点击后进入玻璃二次确认层（`Modal` + `.pj-confirm`），确认调用 `DELETE /api/projects/:id`，成功后本地过滤列表并 Toast。
- 本次补的三处：确认文案的影响范围、确认按钮的危险态、删除后向服务端重新同步列表（`void load()`），避免本地状态与服务端短暂不一致。

### A2.2 后端真实行为（文案依据）

- `study-mock/server/src/app.ts`：`app.delete('/api/projects/:id')` → `projectStore.deleteProject(id)`，返回 `{ ok: true, deleted: id }`。
- `projects/store.ts`：JSONL 追加 `{kind:'delete', projectId}`，`apply` 时移除项目记录与该项目全部物料行；PG 分支 `DELETE FROM projects` 由 `project_materials` 级联删除。
- 不删除：已生成的图片素材、关联对话、任务记录。

因此确认文案写为：

> 确定要删除「{项目名}」吗？项目档案及其 {N} 行物料清单会被永久删除，且不可撤销。已生成的图片素材、关联对话和任务记录会保留；若只想收起项目，请使用「归档项目」。

确认按钮改为 `.mini-btn.pj-danger`（红底白字），与滚动的普通次要按钮区分。

### A2.3 实测（Playwright，3180 真实环境）

1. 通过 API 建了一个一次性项目 `p_e4f2c38cf7db4301b9bd`（含 1 行物料），未触碰任何真实项目。
2. 项目列表 hover → 垃圾桶显现；点击 → 玻璃确认层，文案含项目名、物料行数、保留范围。
3. 确认删除 → 卡片消失，列表从 12 条变 11 条；`GET /api/projects/p_e4f2c38cf7db4301b9bd` 返回 404。
4. 刷新页面 → 项目仍不存在，统计回到 11 / 11 / 0；服务端 `GET /api/projects` 返回 11 条且不含测试项目。

截图：`projects-delete-hover-1920x1080.png`、`projects-delete-confirm-1920x1080.png`、`projects-delete-after-reload-1920x1080.png`。

### A2.4 验证命令

```bash
cd plugins/study-material-design && npx tsc --noEmit      # clean
cd plugins/study-material-design && npm run build         # ok（lib/client.js 1.25 MB）
cd study-mock/server && node --test test/workspace.test.mjs  # 8/8 pass
```

### A2.5 3180 运行状态

**本次未重启 3180**。进程 49965 启动于 07:30:46；插画与删除改动构建后，仅刷新浏览器即生效（`/plugins/...client.js?rev=...` 每次请求按当前文件返回）。刷新后欢迎区图片 `naturalWidth=606` 正常加载，控制台无报错。8896 业务后端全程未停。

### A2.6 本次改动文件

- `plugins/study-material-design/src/client/workspace/banner-asset.ts`（新增，内联 WebP）
- `plugins/study-material-design/src/client/workspace/banner-plane.webp`（新增，源素材）
- `plugins/study-material-design/src/client/workspace/WelcomeBanner.tsx`
- `plugins/study-material-design/src/client/pages/styles/workspace.css`
- `plugins/study-material-design/src/client/page-css.ts`（由 `scripts/build-page-css.mjs` 重新生成）
- `plugins/study-material-design/src/client/pages/Projects.tsx`
- `plugins/study-material-design/src/client/pages/styles/page-projects.css`
- `WORKSPACE-V1-REPORT.md`（本附录）
