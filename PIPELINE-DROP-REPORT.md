# P3 生图管线下线报告（2026-12-02）

任务：放弃自建生图管线，全部改走 `dsh-image-gen` 插件。所有改动仅发生在 `harness-poc/`，未触碰主体仓库，未使用 git。

结论：后端生图/任务/套图/超分/提示词/审核/agent/workflow 代码已整体删除；模板 fill 改为**同步返回提示词包**；前端设计工作台与批量生成页已下线；数据页面（项目/模板/素材/工作台）保留并适配。后端 70 项测试通过，dsh 与数据后端冷启动干净，3180 页面无 console error。

---

## 1. 删除清单

### 1.1 后端 `study-mock/server`

整目录删除：

- `src/agent/`（旧 Agent 控制面）
- `src/workflows/`（workflow 控制面）
- `src/prompt/`（提示词引擎）
- `src/providers/`（mock / OpenAI 兼容 / ARK / MiniMax 等生图 provider）
- `src/tasks/`（任务存储、队列、执行器、轮询）
- `src/suites/`（KV 套图）
- `src/upscale/`（超分与 multipart 旧实现）
- `src/compose/`（文字合成）
- `src/print-render/`（headless Chrome 印刷渲染）
- `src/moderation/`（生成前文本审核门）
- `src/net/`（safe fetch 等）
- `src/materials/`（旧提示词素材库）
- `skill-knowledge/`、`prompt-templates/`
- `dist/`（旧编译产物）
- `scripts/`（e2e-agent-native、e2e-mpe、e2e-phase1、smoke-agent 等生成管线脚本）

单文件删除：

- `src/enhance.ts`、`src/chrome.ts`、`src/retry.ts`、`src/router.ts`

数据库迁移删除：

- `002_suites.sql`、`005_agent_tasks.sql`、`006_workflows.sql`、`007_workflow_control_plane.sql`
- `001_initial.sql` 中的 `tasks`、`works` 表一并移除；保留 `users`、`sessions`、`verification_codes`

保留并继续使用的数据域：

- `src/auth/`、`src/projects/`、`src/templates/`、`src/assets/`、`src/storage/`、`src/extract/`、`src/plans/`、`src/db/`
- 新增 `src/multipart.ts`、`src/media.ts`（原被删目录里的通用 multipart / 图片尺寸工具，解耦后复用）

### 1.2 已删除的 HTTP 端点

`POST /api/generate`、`POST /api/edits`、`POST /api/tasks/:id/composite`、`POST /api/compose`、`POST /api/upscale`、`/api/suites*`、`/api/tasks*`、`/api/library`、`/api/prompt-preview`、`/api/router/preview`、`/api/enhance`、`/api/extract-textspec`、项目 `produce` / `reproduce`、旧 agent/workflow 路由。

实测均返回 `404 {"error":"not_found"}`（见 §4.3）。

### 1.3 测试删除/改写

删除（依赖已删模块）：

`agent-workflow`、`agent`、`compose`、`minimax-prompt`、`moderation`、`mpe*`（3 个）、`pg-store`、`prompt`、`queue`、`queue-bullmq`、`retry`、`review-uploads`、`router`、`safe-fetch`、`store`、`suite`、`upscale`、`workflows`、`material-registry-contract`（指向不存在的 `study-mock/miniprogram/utils/materials.ts`）。

改写为数据域：

- `projects.test.mjs`：去掉 produce/reproduce/task store，保留 CRUD、物料行、suggest、方案解析、duplicate、archive、adopt。
- `templates.test.mjs`：fill 断言改为提示词包（prompt/negativePrompt/copy/aspect/notes），不再断言 taskId/审核门。
- `auth-enforcement.test.mjs`：受保护端点改为 `/api/projects`、`/api/plans`，并断言旧生成端点 404。
- `auth` / `assets` / `projects-auth` / `wechat`：移除 task/suite store 依赖。
- `migrations.test.mjs`：按 001/003/004/008/009 更新表与迁移清单。

### 1.4 插件 `plugins/study-material-design`

删除前端：

- `src/client/pages/ImageTools.tsx` 与 `styles/page-imagetools.css`（图片工具页下线，导航中已无入口）
- `src/client/pages/delivery.ts`（交付模式偏好，已无调用方）
- `src/client/api.ts` 中 generate/tasks/suites/edits/upscale/composite/agent/workflow 全部客户端方法（只保留 request/ApiError/planApi/fileUrl）

旧业务卡片与页面下线：

- 设计工作台 `study-design`、批量生成 `study-batch` 页面与导航
- 右侧栏生成任务列表、任务状态轮询、进度条、生成/重试/审批按钮
- 对话内 `study_confirm_plan` / `study_generate_designs` / `study_request_review` 卡片注册
- `LogPage`（任务运行日志）与顶栏「运行日志」页签

---

## 2. 重新定义

### 2.1 模板 = 生成配方 + 提示词模板

- 模板仍由后端 CRUD 管理（物料、主题、风格、构图说明、文案槽位）；种子 12 个只读。
- `POST /api/templates/:id/fill` 不再创建任务、不扣费、不返回 taskId，改为 **200** 返回：

```json
{
  "promptPackage": {
    "templateId, title, materialId, material{...}, prompt, negativePrompt,
    "aspectRatio, printSizeMm, copy[], notes[], imageGenArgs{prompt, aspect_ratio}"
  },
  "guidance": "把 promptPackage.imageGenArgs 传给 dsh-image-gen 的 generate_image …"
}
```

- 提示词包含：物料实际尺寸与画幅、主题/风格/构图约束、留白要求、逐字文案、负面词（错别字/乱码/水印等）、image-gen 画幅建议；物料比例不在 image-gen 支持集时吸附到最近比例并在 notes 说明。
- `previewTaskId` 保留在旧记录形状中，但新 create 忽略并写 `null`。

### 2.2 插件工具（data-only）

保留/新增：`study_list_materials`、`study_list_templates`、`study_fill_template`、`study_create_project`、`study_list_projects`、`study_get_project`、`study_list_assets`。

删除：`study_generate_designs`、`study_confirm_plan`、`study_task_status`、`study_request_review`。

`systemPrompt.context` 新增 `study:image-routing`（order 58）：明确一切图像生成只用 `generate_image` / `generate_images` / `edit_image`，模板 fill 只组装提示词。

SKILL.md 流程改为：整理事实 → 推荐物料 → `study_create_project` → 找模板 / `study_fill_template` → `generate_image(promptPackage.imageGenArgs)` → 校对交付。明确不再声称产出印刷 PDF。

### 2.3 前端

- 模板中心：fill 后展示提示词包（prompt、负面词、notes、画幅/印刷尺寸），提供「复制提示词」「回到对话，交给 Agent」「关闭」；不跳任务页。
- 项目页：去掉生成/重试/审批与任务轮询；物料只展示已确认清单（`N 项`），文案改为「由 Agent 用 image-gen 生成」。
- 右侧「项目数据」面板：项目事实 + 物料清单 + 「回到对话，让 Agent 生成」，无任务状态。
- 图片工具页下线并从导航移除；批量生成页删除。素材/项目/模板/工作台保留。
- 顶栏页签只保留「对话协同 / 任务计划 / 工具与资源」。

### 2.4 mock provider 机制

`study-mock` 不再有 provider 抽象、mock 渲染器、DEFAULT_PROVIDER 配置；`/api/health` 的 `pipeline` 改为 `external:dsh-image-gen`。`start-mock.sh` 改名注释为「研学数据后端（无生图）」。

---

## 3. 断链检查清单

| 位置 | 检查项 | 结果 |
|---|---|---|
| 左栏导航 | 无「设计工作台 / 批量生成 / 图片工具」入口 | ✅ |
| 工作台卡片 | 无生成/进度/交付按钮，只有「查看物料」 | ✅ |
| 项目列表/详情 | 无 produce/重试/轮询；复制、归档、删除、认领保留 | ✅ |
| 模板卡片 | 「使用模板 →」打开文案表单 | ✅ |
| 模板 fill | 返回提示词包，展示复制/回到对话，无任务跳转 | ✅（截图 08） |
| 右侧面板 | 只读项目/物料数据，无任务卡片 | ✅ |
| 前端 api.ts | 无 /api/generate、/api/tasks、/api/suites 客户端调用 | ✅ |
| 插件工具注册 | 无旧工具名；仅 7 个数据工具 | ✅ |
| SKILL / system prompt | 明确 image-gen 唯一生图路径 | ✅ |
| AGUI bridge | 仍保留旧工具名→UI kind 映射 | ⚠️ 遗留，无害（见 §5） |
| 小程序/其他插件 | 未改动 | — |

---

## 4. 验证

### 4.1 启动

```
[db] DATABASE_URL not set — JSONL stores + in-memory auth (dev mode; auth data lost on restart)
yanxue-data-server listening on http://127.0.0.1:8896
storage=local (COS not configured) · auth=memory · authRequired=false · authDevMode=false · imageGen=external:dsh-image-gen

dsh web: http://127.0.0.1:3180/
```

无启动错误；`GET /api/health` 返回 `pipeline: external:dsh-image-gen`。

### 4.2 测试与构建

- `study-mock/server`: `npm test` → **76 tests, 70 pass, 0 fail, 6 skipped**（6 个为未设置 `YX_TEST_DATABASE_URL` 时的 Postgres 迁移测试）。
- `study-mock/server`: `tsc -p tsconfig.json --noEmit` 通过。
- `plugins/study-material-design`: `npm run typecheck` 通过；`npm run build` 通过（host 19.7 kB / client 883.8 kB）。
- `node scripts/build-page-css.mjs` 已重新生成 `page-css.ts`（包含 4 个页面样式，移除 page-imagetools）。

### 4.3 旧端点 404

```
POST /api/generate       -> 404
POST /api/edits          -> 404
POST /api/upscale        -> 404
POST /api/composite      -> 404
POST /api/suites         -> 404
GET  /api/tasks          -> 404
GET  /api/library        -> 404
POST /api/prompt-preview -> 404
```

### 4.4 模板 fill 端到端（curl 实测）

`POST /api/templates/tpl_seed_naturalist/fill`（`{title:"森林课堂", org:"阳光实验小学"}`，supplement「画面加入晨雾和远山」）返回 200，`promptPackage` 含：

- 实际印刷尺寸 600×900mm、画幅 2:3
- 主题「自然探索」、风格「自然编辑插画」、构图与留白要求
- 逐字文案：标题「森林课堂」、副标题「把课堂搬进森林」、主办单位「阳光实验小学」
- 13 个负面词、`aspectRatio: "2:3"`、`imageGenArgs: { prompt, aspect_ratio: "2:3" }`
- notes：中文硬信息需校对；按实际比例裁切并保留 3mm 出血

无 taskId、无扣费字段。

### 4.5 3180 页面（Playwright，1440×960）

| 页面 | 截图 | console error |
|---|---|---|
| 工作台 | `/tmp/p3-shots/10-dashboard.png` | 0 |
| 研学项目 | `/tmp/p3-shots/11-projects.png` | 0 |
| 模板中心 | `/tmp/p3-shots/12-templates.png` | 0 |
| 素材中心 | `/tmp/p3-shots/13-assets.png` | 0 |
| 团队协作（ComingSoon） | `/tmp/p3-shots/14-team.png` | 0 |
| 模板 fill 提示词包 | `/tmp/p3-shots/08-template-prompt-visible.png` | 0 |

页面可正常读取项目（2 个）、模板（12 个）、素材（3 个）；模板中心 fill 表单输入文案后成功展开提示词包。

---

## 5. 遗留与后续

1. **生成结果不回写项目/物料**：image-gen 在对话里出图，后端没有资产关联字段，项目物料行始终显示「待生成」。若要在项目页看到成品，需要后续设计「对话产物 → 项目物料」的登记工具（或让 Agent 出图后调用素材上传并记录 row 级引用）。
2. **`study-agui-bridge` / `study-execution-canvas` / `study-manual` 仍有旧管线痕迹**：bridge 的 `translate.ts` 保留 `study_confirm_plan` / `study_request_review` → UI kind 映射；execution-canvas 测试 fixture 含旧 SKILL 文本。当前没有工具再发出这些事件，因此无断链，但属于待清理代码。它们不在本任务「研学设计插件 + 数据后端」范围内，未改动。
3. **`material-registry-contract.test.mjs` 已删除**：它比较 `study-mock/miniprogram/utils/materials.ts`，该路径在 harness-poc 中不存在（小程序源码在主体仓库）。保留会永久失败。
4. **旧数据兼容字段**：项目物料行的 `status`/`taskId` 仍存在，新行为 `pending`/`null`；`materialCounts.generating/done/failed` 恒为 0。
5. **模板画幅**：image-gen 支持集不含 4:1（条幅）、2:5（易拉宝）等；prompt 会说明真实印刷比例并建议最近比例，成品需按实物裁切。
6. **分享 / 成员 / 通知** 仍是 disabled 占位，不属于本次范围。
7. **重启要求**：插件是构建产物（`lib/`），改完插件需 `npm run build` 后重启 dsh；后端 `tsx` 同样需重启。
8. 报告截图放在 `/tmp/p3-shots/`，未写入仓库；如需长期保留可复制到 `harness-poc/shots/p3/`。
