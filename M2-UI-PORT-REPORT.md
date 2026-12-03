# M2 四入口 UI 移植进 harness 插件模块 — 完成报告

日期：2026-12-02
插件：`harness-poc/plugins/study-material-design`
运行：dsh study @ http://127.0.0.1:3180（token 见 `/tmp/dsh-study.log`），mock 研学后端 @ 8896

## 1. 模块映射

| 源页面（主体/app/src/pages） | harness 导航 | main slot key | 数据来源 |
| --- | --- | --- | --- |
| `Templates.tsx` 模板中心 | 模板中心 | `study-templates` | `GET /study/api/templates`、`POST /api/templates/:id/fill` |
| `Assets.tsx` 素材中心 | 素材中心 | `study-assets` | `/study/api/assets*`、`/api/assets/folders*`、multipart `/api/assets/upload` |
| `Projects.tsx` 项目空间 | 研学项目 | `study-projects` | `/study/api/projects*`（CRUD / archive / duplicate / materials / produce） |
| `ImageTools.tsx` 图片工具 | 设计工作台 | `study-design` | `/api/tasks*`、`/api/upscale`（multipart）、`/api/tasks/:id/versions|composite` |

`工作台`（study-dashboard）保留原有简版项目页；批量生成、任务计划、工具与资源、运行日志不变。

## 2. 实现要点

### API 适配
- `src/client/pages/api.ts`：复制主体 `api/client.ts` 的类型与 `request`，`fetch` 统一加 `/study` 前缀；`fileUrl()` 把后端 `/api/files/...` 映射到插件 host 的 `/study/files/api/files/...` 文件代理。
- `api-templates.ts` / `api-assets.ts` / `api-projects.ts` 类型照搬，只改 import 与上传 URL（`/study/api/assets/upload`）。
- host `src/index.ts`：`/study` 代理新增原样转发兜底 `PASSTHROUGH_PREFIX = templates|assets|projects|upscale|tasks|plans|library|suites|edits|health`，转发 method/query/body/content-type（multipart 直接透传，body 上限 40MB）。`GET tasks` 仅在有 `?ids=` 时走旧批量逻辑，任务列表/单任务/versions/composite 走转发。

### 样式
- `scripts/build-page-css.mjs` 在构建前把 5 个 CSS（kit + 4 个 page-*.css）编译为 `src/client/page-css.ts`：每条规则统一加 `[data-study-pages]` 作用域前缀，递归处理 `@media`，保留 `@keyframes`，丢弃 `body/html/:root` 规则。
- `pages/styles/kit.css`：把 `tokens.css` 中页面实际用到的变量子集（`--bg --panel --text --sub --line --orange --red --success --r-card --sh-* --glass* --focus --font --ease` 等）注入 `[data-study-pages]`，并补上主体 `base.css`/`overlays.css` 里被页面依赖的重置、`.mini-btn`、`.wb-primary`、Modal、Popover/Menu、Toast。
- 页面 CSS 类名（`tp-* as-* pj-* pit-*`）与 st-* 无冲突；页面根节点统一包在 `.study-page-host`（滚动 + 内边距 + 白底），弹窗/浮层通过 portal 也带 `data-study-pages`。

### 交互
- hash 路由移除：项目列表 ↔ 详情改为组件 state（模块内 `openProject/closeProject`），详情页「项目空间」返回按钮有效。
- 模板 fill 后不再跳工作台：页内 `FillResult` 条轮询真实任务，显示成品缩略图、状态、印刷 PDF / 大图链接。
- `useStore().toast` 换成插件内轻量 toast（支持撤销 action，如素材移入回收站）。`Dropdown/Menu/Modal/IconDots` 换成 `pages/kit.tsx` 实现。
- 图标继续使用 `lucide-react`（devDependency，打包进 client bundle）；`react-dom` 由 harness 平台模块提供。

## 3. 验证（1440×900，headless Chromium）

截图目录：`harness-poc/shots/`

| 截图 | 内容 | 结果 |
| --- | --- | --- |
| `templates.png` | 模板中心 12 个种子模板、来源/物料筛选、搜索 | 真实 API，0 console error |
| `templates-modal.png` | 模板详情：文案槽位、效果/交付模式、生成 | 渲染正常 |
| `templates-fill.png` | 模板 fill 端到端（mock 生成完成） | 任务 `t_eb991…`，成品缩略图 + 印刷 PDF 链接 |
| `assets.png` | 素材中心 3 张真实上传素材、文件夹计数、标签过滤 | 缩略图走 `/study/files` 代理 |
| `assets-upload.png` | 上传弹窗（多选、目标文件夹、标签） | 渲染正常 |
| `assets-select.png` | 多选操作栏 | 已选 2 项 |
| `assets-trash.png` | 回收站 + 撤销 toast | 移入/恢复数量正确 |
| `projects.png` | 项目列表（状态 tab、排序、新建卡片） | 真实项目数据 |
| `projects-detail.png` | 项目详情（8 行物料、facts、统计、投产/重新生成） | 表格 8 行 |
| `projects-created.png` | 新建项目 → 详情 | 创建/删除均实测通过 |
| `design.png` | 图片工具三段式 | 渲染正常 |
| `design-upscale.png` | 超分 before/after（左右对照） | 7680×1920，1.4s，零费用 |
| `design-text.png` | 免费改字：载入印刷任务、改标题、应用文案 | v2 重排完成 |

自动化断言（Playwright）：
- 四模块均出现 `[data-study-page=...]`，内容为真实 API 数据；每轮 console error = 0。
- 素材：多选 2 → 删除（库 1 / 回收站 2）→ 恢复（库 3）。
- 项目：新建 → 详情 → 返回列表 → 菜单删除，均成功。
- 图片工具：upscale + composite 真实成功。
- 模板 fill：真实任务完成并出印刷 PDF。

## 4. 遗留 / 注意

1. **素材种子为空**：mock 数据里原有 assets 均已被删除。为验证列表渲染，通过真实 API 新建文件夹「研学物料底图」并上传 3 张真实 PNG（活动条幅/滑雪营胸牌/冬季滑雪海报，含标签），留在 mock 数据中；不需要可清理。
2. **`/api/plans/parse` 在 mock 下 503**（需要文本 LLM）：新建项目的「解析方案」会提示失败，手动填写字段仍可用，与主体行为一致。
3. **模板 fill 的反馈改为页内结果条**（原工作台跳转不适用于 harness 多面板）；如需与右侧「生成工作区」联动，后续可把 taskId 写入 workspace state。
4. **并发会话影响**：验证期间另一个 Agent 端到端会话在同一个 harness 里新建了「2026 冬季滑雪研学实践营」项目（列表里因此有 2 个项目）；mock 后端曾被该会话重启过一次，已恢复运行。
5. **typecheck** 仍因插件缺 `@types/node` 无法直接 `tsc --noEmit`（构建不依赖它，tsdown 构建通过）。
6. 未修改 `主体/` 任何文件；未执行 git 操作。3180 / 8896 最终均保持运行。
