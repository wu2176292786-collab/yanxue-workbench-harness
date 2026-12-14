# P14B 报告：git 账目清理 + 右侧状态栏重新展开

> 日期：2026-12-03　工作目录：`harness-poc/`（git，分支 `main`）
> 服务：3180 全程运行、**未重启**（本次只改浏览器端插件，刷新页面即生效）
> 结论：`main` 成为唯一事实源，工作区干净；右侧「会话面板（环境 / 工作目录）」可在顶栏重新展开，偏好持久化。

---

## 一、摘要

1. **git 账目**：`task/workspace-v1`、`p11`、`p12`、`p14` 全部线性挂在 `main`（143603f）之后，`task/0.2-contracts` 是 `main` 的祖先。`main` 已快进合并到 `task/p14-materials`，包含全部已验证工作；线上运行但未落账的改动已按逻辑分组提交；未跟踪文件逐个甄别。
2. **右侧面板**：用户说的面板是宿主的「会话面板」（`ui-session-panel`，含「环境」分区与工作目录行 `default-workspace`）。宿主把它的开关放在 `conversation.session.header.utilities`、把右侧栏展开按钮放在 `conversation.session.header.corner`；研学插件整体替换了 `conversation.session.header`，这两个入口随之消失。已在插件层补回「会话面板」开关与「项目数据」重新展开按钮。

---

## 二、git 账目审计

### 2.1 分支 ancestry（实测）

```
52ac8ac task/0.2-contracts
  └─ 143603f main（M0 部署暂停存档）
       └─ 593e613 task/p11-tool-contract
            └─ 5d12d83 task/p12-ratio-align
                 └─ 9501804 → a6e5c11 → cc9ad8c → e4024b0 task/workspace-v1
                      └─ beb9b85 task/p14-materials
```

逐对验证结果（`git merge-base --is-ancestor`）：

| 关系 | 结果 |
|---|---|
| `task/0.2-contracts` → `task/p11-tool-contract` | 是祖先 |
| `task/p11-tool-contract` → `task/p12-ratio-align` | 是祖先 |
| `task/p12-ratio-align` → `task/workspace-v1` | 是祖先 |
| `task/workspace-v1` → `task/p14-materials` | 是祖先 |
| `main`（143603f）→ `task/p14-materials` | 是祖先，可快进 |

即：分支链完全线性，且包含部署存档 commit（143603f 在链中）。没有并行分叉，无冲突。

### 2.2 合并

```
git checkout main
git merge --ff-only task/p14-materials
```

`main` 从 `143603f` 快进到 `65760d0`（111 files, +4685/−129），包含 workspace-v1、P11、P12、P14 全部提交。

### 2.3 未提交但线上运行的改动：分组落账

来源均为「线上运行但未落账的 worker 改动」，逐个审查 diff 后分为 7 个提交（按依赖顺序）：

| commit | 内容 | 说明 |
|---|---|---|
| `c58c5c0` chore(web) | `dsh-home/profiles/study/cordis.patch.yml`、`plugins/study-material-design/cordis.patch.yml` | web 搜索/抓取 pin 重构 + tool-web 暴露；image-gen 默认模型 flare→sunburst |
| `526b8bb` feat(study) | `shell.tsx`、`shell.css.ts` | 侧栏插件列表可展开看简介 |
| `af76b14` fix(study-manual) | `manual-schema.ts`、`render-spec.ts`、`create_document.py` | meta/intro 字段自愈 + 中文印刷排版（宋体 12pt / 黑体标题 / 1.5 倍行距） |
| `ede5b60` feat(study-manual) | `index.ts`、`yanxue-manual-guide.md` | 研学决策知识技能（直读 `主体/server/agent-knowledge/`）+ 手册交付说明 |
| `f883eb5` chore | `.gitignore` | 忽略 `dsh-home/llm-deepseek/`、`__pycache__/`、`*.py[cod]` |
| `f216a80` docs | `AGENTS.md`、`deploy/profile/`、4 份 taskspec | 入场指南、profile 基准副本、任务卡 |
| `65760d0` docs | `V13-REGRESSION-REPORT.md`、`docs/design-refs/` | 回归报告 + workspace-v1 三张设计对照图 |

**可疑/实验性内容**：未发现。所有 diff 都能对应到线上已验证行为；`dsh-home/llm-deepseek/files-v3.json` 是 DeepSeek 附件缓存（临时 fileId/过期时间），属运行态，未提交并加入 `.gitignore`；`vendor/.../__pycache__` 同理。

### 2.4 最终状态

```
$ git log --oneline -8
65760d0 docs: 归档 V13 全流程回归报告与 workspace-v1 设计参考图
f216a80 docs: 补入场指南、任务卡与 profile 基准副本
f883eb5 chore: 忽略运行时缓存与 Python 字节码
ede5b60 feat(study-manual): 接入研学决策知识技能 + 手册交付说明
af76b14 fix(study-manual): 手册 schema 自愈 + 中文印刷排版
526b8bb feat(study): 侧栏插件列表可展开查看简介
c58c5c0 chore(web): 落账线上运行的联网搜索/抓取配置
beb9b85 feat(materials): P14 物料体系升级 — 尺寸调研、参考图策展、邀请函换分队手环

$ git status --porcelain   # （空）
```

- `main` 干净，工作区干净。
- 原有分支全部保留留档：`task/0.2-contracts`、`task/p11-tool-contract`、`task/p12-ratio-align`、`task/workspace-v1`、`task/p14-materials`（后四者已包含在 `main` 中）。
- `upstream/` 未改动。

---

## 三、右侧状态栏：定位与根因

### 3.1 这块面板是谁的

- 面板是宿主核心的 **Session panel**（`@deepseek-ai/dsh-client-ui-session-panel`）：分区「环境」+ 子行「工作目录」，显示 `default-workspace` 与 `~/Documents/deepseek-harness`。
- 它渲染在 `conversation.chat.aside`；显示与否由 `SessionPanelState` 决定：`pinned`（localStorage `dsh.sessionPanel.pinned`）且能 dock，或作为 overlay 打开。

### 3.2 为什么收起后再也打不开

宿主把两个「往回走」的入口都放在会话头部：

| 入口 | 宿主插槽 | 注册者 |
|---|---|---|
| 会话面板开关（「会话面板」按钮） | `conversation.session.header.utilities` | `ui-session-panel` |
| 右侧栏展开按钮（面板收起时） | `conversation.session.header.corner` | `ui-sidebar-right` |

研学插件在 `plugins/study-material-design/src/client/index.tsx` 用 `priority: SHADOW` **整体替换**了 `conversation.session.header`（single 槽），渲染自己的 `StudyTopBar`。而插槽引擎规定：

- 子插槽只能由一个注册者 `children` 声明；宿主已声明，替换者再声明会直接抛错（`slot "..." is already declared`）；
- 未声明 children 的注册者拿不到 `renderSlot`（实测：替换组件里 `typeof renderSlot === 'undefined'`）。

所以这两个宿主入口随顶栏一起消失。用户此前收起过面板时把 `dsh.sessionPanel.pinned` 写成了 `false`，此后面板根本不挂载，界面没有任何入口能恢复 —— 即用户报告的现象。

补充：本布局下还会遇到第二层原因 —— `--dsh-chat-end-reserve-max` 不足面板要求的 348px，宿主的 dock probe 宽度为 0，即使 `pinned=true` 也不会 dock；而 overlay 又只能由那个消失的开关触发。

### 3.3 修复方案（插件层，未改 upstream）

`plugins/study-material-design/src/client/shell.tsx` / `shell.css.ts`：

1. **顶栏新增「会话面板」开关**（`Icon.layers`，文案「会话面板」）：面板在 DOM 中时用 CSS 显示/隐藏；偏好存 `localStorage['study.sessionPanel.hidden']`，刷新后保持。若面板因宿主的 `pinned=false` 根本没挂载，点击会先恢复偏好再重载。
2. **加载自愈**：插件模块加载时把 `dsh.sessionPanel.pinned === 'false'` 改回 `true`，旧用户的下一次刷新即可看到面板，不需要手动操作。
3. **让面板能 dock**：桌面端（≥900px）把宿主的 dock probe 固定为 1px（`[data-session-panel-probe]`，宿主用 ResizeObserver 读它），面板因此按 docked 呈现，贴在会话列右侧（宽 300px，含「环境 / 工作目录」）。
4. **顶栏新增「项目数据」按钮**：调用 `ctx.sidebarRight.toggleExpanded()`（已有 service）重新展开右侧栏并打开「项目数据」页 —— 补回被 `corner` 插槽带走的另一个入口。
5. 隐藏面板时同步收回宿主预留的右侧留白（`--dsh-chat-end-reserve: 0px`），避免留下空白。

### 3.4 取舍与边界（如实说明）

- **没有硬改核心**。正确/最小的核心修法应是二者之一：① 让会话面板开关不依赖被替换的头部插槽（例如由 `ui-session-panel` 在 aside 层提供边缘把手）；② 允许替换者声明/委托渲染已声明的子插槽。二者都需要改 `upstream/`，按任务约束未做，建议反馈上游。
- 当前方案依赖宿主内部约定：`data-session-panel-probe`、`data-session-panel`、`--dsh-chat-end-reserve`、localStorage key。宿主升级若改名，需要同步调整（代码内已注释）。
- 显示/隐藏是插件层的 CSS 开关，宿主的 `pinned` 状态保持 `true`；两者不会互相打架（本插件不再提供宿主级收起动作）。
- < 900px 视口不强制 dock，面板行为保持宿主原样（此 POC 的使用场景是桌面）。

---

## 四、验证

### 4.1 Playwright（3180 真实环境，会话「知识对齐与质量门」）

| 步骤 | 结果 | 证据 |
|---|---|---|
| 面板可见 | 「环境 / default-workspace / ~/Documents/deepseek-harness」 | `shots/p14b-panel-visible.png` |
| 顶栏点「会话面板」收起 | `[data-session-panel]` 计算样式 `display:none`，偏好 `study.sessionPanel.hidden=1` | `shots/p14b-panel-collapsed.png` |
| 再点一次重新打开 | `display:block`，文本恢复 | `shots/p14b-panel-reopened.png` |
| 刷新后状态保持 | 隐藏偏好为 1 时刷新仍隐藏；顶栏按钮标题变为「显示右侧会话面板（环境 / 工作目录）」 | eval 断言 |
| 旧状态自愈 | 手动写 `dsh.sessionPanel.pinned=false` 后刷新 → 自动改回 `true`，面板正常挂载 | eval 断言 |
| 右侧栏重新展开 | 点「收起右侧边栏」→ 再点顶栏「项目数据」→ `[data-sidebar-right-open]` 恢复、项目数据页回来 | eval 断言 |

### 4.2 静态与测试

- `plugins/study-material-design`：`npm run typecheck` 通过；`npm run build` 通过（lib/client.js 1.26 MB）。
- `plugins/study-manual`：`npm run typecheck` 通过。
- `study-mock/server`：`npm test` → **85 tests / 79 pass / 0 fail / 6 skipped**。

### 4.3 3180 运行状态

- **未重启**。PID 18879 持续监听 `127.0.0.1:3180`；本次仅改客户端插件，重新构建后刷新页面即生效。token 未变更（沿用启动时写入 `/private/tmp/p14-harness2.log` 的 token，不在报告中复述）。

---

## 五、后续建议

1. 上游反馈：`conversation.session.header` 被替换后，其子插槽（utilities/corner）无法由替换者渲染，建议提供「子插槽委托渲染」或在 aside 层提供会话面板的边缘把手。
2. 若允许打核心补丁，最小改动是在 `ui-session-panel` 的 `conversation.chat.aside` 里，面板隐藏时渲染一个 8px 边缘把手（调用同一个 `state.toggle`），彻底摆脱对 localStorage 自愈的依赖。
3. `main` 已可在线部署；`task/*` 分支保留至确认无需回溯后再清理。
