# 修复波 1 · W3：生成物入素材中心（P0-3）— 开发报告

- 日期：2026-12-05
- 范围：`harness-poc` 本地仓库；**纯开发，不部署**
- 红线遵守：未改 `deploy/`、未改任何 Dockerfile、未部署云服务器、未调用真实付费生图；验证只用占位 PNG / 最小 PDF / 最小 DOCX
- 关联报告：`docs/deploy/stress-test-20261205.md` P0-3（以及附带勘察的 P1-1）

---

## 1. 结论

P0-3 的根因不是“素材中心坏了”，而是**没有写工具**：`study-material-design` 只注册了读工具 `study_list_assets`，生成完成后没有任何路径把文件写进 `/api/assets`，也没有任何路径把 `project_materials.status` 从 `pending` 改成 `done`。Agent 说的“已归档”只是自由文本。

本次补齐了整条写链路：

```
生成（generate_image / study_generate_manual）
  → study_register_asset（新增，读取生成物并上传素材中心）
  → 素材中心 /api/assets 真实可见（返回 assetId）
  → study_complete_material（或 register 时带 projectId/materialRowId 自动完成）
  → 项目物料 pending → done，并写入 assetId
```

同时把“已归档”从 Agent 措辞变成**系统事实**：只有 `study_register_asset` 成功返回 `assetId`，提示词/技能才允许说“已归档”；否则必须说“文件在会话工作区，尚未归档”。

---

## 2. 改动清单

### 2.1 后端 `study-mock/server`（真后端）

| 文件 | 改动 |
|---|---|
| `src/assets/routes.ts` | `POST /api/assets/upload` 从“只收 PNG/JPEG”扩展为 **PNG / JPEG / PDF / DOCX**；按字节校验（PNG IHDR、JPEG SOI、`%PDF-`、ZIP `PK`）；文档 `width/height=0`、`mediaKind="document"`；新增登记来源字段 `projectId / materialId / materialRowId / attachmentId / source`；素材文件路径与 `/api/files/*` 白名单扩展 `.pdf/.docx`。 |
| `src/assets/store.ts` | `Asset` 类型扩展内容类型与来源字段；`patch()` 允许回填项目/物料归属。 |
| `src/projects/store.ts` | `MaterialRow` 新增 `assetId`；JSONL/PG 双驱动读写；JSONL 旧日志缺字段时归一为 `null`；PG `patchMaterial` 支持 `asset_id`。 |
| `src/projects/index.ts` | 物料视图返回 `assetId`；新建/复制物料行显式 `assetId:null`（复制项目不继承归档）。 |
| `src/app.ts` | 新增 `POST /api/projects/:id/materials/:materialRowId/complete`：校验 assetId 可见、未在回收站、项目/物料行/物料类型一致 → 写 `status:"done"` + `assetId` + `taskId:null`，并回填素材的项目归属。 |
| `migrations/013_material_assets.sql` | `project_materials.asset_id TEXT NULL` + 索引（PG 部署需执行；JSONL 无需迁移）。 |
| `API.md` | 同步契约：上传类型、`mediaKind`、`assetId`、complete 端点。 |
| `test/material-assets.test.mjs` | 新增回归：图片/PDF/DOCX 登记、素材中心可见、物料 done、未登记仍 pending、跨项目/跨物料 409、未知素材 404、伪 PDF 415。PG 分支在配置 `YX_TEST_DATABASE_URL` 时自动跑。 |

### 2.2 插件 `plugins/study-material-design`

| 文件 | 改动 |
|---|---|
| `src/asset-file.ts`（新） | 生成物文件读取与字节校验；`resolveManualFileUrl()` 把 study-manual 的 `/study-manual/files/<id>/<文件名>` 链接还原成本机文件（依次尝试 `YX_MANUAL_OUTPUT_DIR`、`/data/manual`、仓库同级 `manual-demo`）。 |
| `src/study-api.ts` | 新增 `uploadAsset()`（multipart，带租户凭据）与 `completeMaterial()`；新增 `AssetRecord`/`AssetUploadInput` 类型。 |
| `src/index.ts` | 新增工具 **`study_register_asset`**、**`study_complete_material`**；新增系统提示 `study:archive-discipline`（归档纪律）；`study_list_assets` 描述明确包含文档。 |
| `skills/yanxue-material-design/SKILL.md` | 新增第 7 步“归档入库”：图片传 `savedTo`（filePath），手册传 PDF/DOCX 链接（fileUrl）；没有 assetId 不得说“已归档”。 |
| `src/client/pages/Assets.tsx` + `api-assets.ts` + `page-assets.css` + `api-projects.ts` | 素材中心识别文档：PDF/DOCX 显示文档图标与类型，不再当图片渲染；类型筛选新增「PDF / DOCX」；物料类型补 `assetId`。 |
| `tests/asset-register.test.ts`（新） | 4 个单测：字节校验、手册链接还原、multipart 字段与完成端点契约、后端失败抛错。 |

**没有改 `plugins/study-manual`**：手册链接在工具结果里已经可见（`PDF：/study-manual/files/...`），新工具用 `fileUrl` 自行解析，避免与同时进行的 P0-2 字体修复改动同一文件。

### 2.3 工具契约

`study_register_asset`：
- 入参：`filePath`（图片 savedTo）**或** `fileUrl`（手册 PDF/DOCX 链接）；可选 `projectId`、`materialRowId`、`materialId`、`name`、`tags`
- 行为：读文件 → 字节校验 → 上传 `/api/assets/upload` → 若给了项目且能定位物料行，调用 complete
- 返回：`{ asset:{id,url,...}, projectId, material|null, linkWarning? }`
- 失败：抛错，**不返回 assetId**，Agent 必须如实说“未归档”

`study_complete_material`：
- 入参：`projectId`、`assetId`（必须是真实 `a_…`），可选 `materialRowId` / `materialId`
- 用途：素材已登记但物料未完成的补救

---

## 3. 验证记录

### 3.1 自动化

```text
# 后端（JSONL 全套；PG 用例在未配库时 SKIP）
cd study-mock/server && npm test
ℹ tests 116 · pass 107 · fail 0 · skipped 9

# 本次新增后端用例
node --test test/material-assets.test.mjs
✔ jsonl: 生成物登记 → 素材中心可见 → 物料 done 全链路

# 插件
cd plugins/study-material-design && npm test
ℹ tests 4 · pass 4 · fail 0

# 类型
cd study-mock/server && npx tsc --noEmit              # 0 error
cd plugins/study-material-design && npx tsc --noEmit  # 0 error
```

### 3.2 本地全链路（真实 HTTP，占位文件）

隔离后端 `YX_DATA_DIR=/tmp/... PORT=8896`，用插件真实 `apply()` 注册工具后直接调用工具（不经过 LLM）：

```text
tools study_list_materials, ..., study_register_asset, study_complete_material
created p_… [poster×1, handbook×30]
register poster   -> a_cc0678a3-… image   materialStatus=done assetId=a_cc0678a3-…
register handbook -> a_97c64e78-… document materialStatus=done   # fileUrl 形态
rows [ ['poster','done',true], ['handbook','done',true] ]
asset center 2 [ ['手册B.pdf','document'], ['海报B.png','image'] ]
```

素材文件回读：

```text
GET /api/files/uploads-assets/a_….png → 200 image/png 97619 bytes
GET /api/files/uploads-assets/a_….pdf → 200 application/pdf 69 bytes
```

生成物未登记时物料仍是 `pending`（回归用例显式断言）；跨项目/跨物料归档返回 409，杜绝“把 A 项目素材挂到 B 项目”。

### 3.3 未做的验证

- 没有在云实例上部署或验证（按派单要求，交给集成波）。
- 没有触发真实付费生图；测试图片为仓库已有 mock PNG，手册为手写最小 PDF/DOCX。
- 没有跑 PG 分支（本机未设 `YX_TEST_DATABASE_URL`）；迁移 013 与 PG 代码由集成/部署环境执行时覆盖。

---

## 4. 设计成果页签 vs 素材中心：数据源差距（勘察结论）

| | 设计成果（执行画布） | 素材中心 |
|---|---|---|
| 数据源 | 会话投影 `studyExecution[i]` 折叠会话事件（`study-execution-canvas/src/shared/fold.ts`），`artifactsOf()` 从工具调用 refs 生成（`client/model.ts:103`） | 后端持久化 `/api/assets`（`assets/store.ts`，JSONL/PG） |
| 生命周期 | 会话级；刷新靠会话日志重放 | 实例级持久 |
| 内容 | 本次会话所有生成尝试（含未归档、失败、多版本） | 只有显式上传/登记过的成品 |
| 归属 | tool call / attachmentId | assetId + projectId/materialId/materialRowId |
| 共享 | 无 | 可共享团队空间 |

**现在的互相可见性**：
- 生成物经 `study_register_asset` 登记后，**同一次生成会同时出现在设计成果（会话产物）和素材中心（持久素材）**，这是本次修复后的正常状态。
- 素材中心里的历史上传（Logo/参考图）不会出现在设计成果，这是预期（它们不是本次生成）。
- 设计成果里未登记的生成（Agent 没调工具/工具失败）不会出现在素材中心——这正是“未归档”的诚实表现。
- 两者**没有共享行 id**：设计成果用 `attachmentId`/callId，素材中心用 `assetId`。目前只能靠 `projectId + filename` 人工对照。

**能统一吗**：可以，但需要一次数据模型变更——素材记录增加 `sessionId`（登记时由工具传入），设计成果改为按 `sessionId` 读 `/api/assets` 或反向在会话投影里标注 assetId。本次未做，原因：改动横跨画布插件与后端，且不影响 P0-3 的阻断修复。建议列入后续波次（工作量 M）。

---

## 5. 附带勘察：P1-1 长任务插话/排队（未改代码）

### 5.1 结论先说

**当前锁定的 dsh 运行时（`0.2.3-alpha.3`）已经实现了 queue/steer，不需要我们新做一套。** 源码与部署版本一致（`deploy/images/harness/Dockerfile:25,70` 固定 `DSH_VERSION=0.2.3-alpha.3`，本地 `runtime/node_modules/@deepseek-ai/dsh-client-ui-conversation/package.json` 也是 `0.2.3-alpha.3`）。压测看到的“发送键变成停止键、不能追加”，更可能是**界面状态/可发现性**或**云镜像实际 bundle 与本仓库不同步**，而不是缺功能。

关键位置：

- 发送键在运行中变 Stop 的条件：`dsh-client-ui-conversation/src/client/skeleton/InputBar.tsx:379`
  `primaryStops = running && steeringAvailable && !sending && (empty || blocked !== undefined)`
  —— **草稿为空时才是 Stop**；一旦输入文字，按钮应变为 `input.send.queue`（“排队发送”）。
- 提交模式：同文件 `:387` + `src/client/input/submission-policy.ts:24-38`
  `queue`（默认）与 `steer`（Ctrl/Cmd+Enter 或设置项）。`steeringAvailable` 定义在 `InputBar.tsx:176`，普通会话恒为 true（只有不可续的子代理为 false）。
- 队列 UI：`src/client/queue/QueueDock.tsx`，支持编辑/删除/转为 steer；队列投影 `inbox.next-turn` / `next-step`（`dsh-agent-loop/src/inbox.ts`）。
- 队列/插话 API：`dsh-api-session-controller` 的 `SessionPromptRequest.mode: 'queue' | 'steer'`、`updateQueue`、`QueueAction = edit | remove | steer`（`src/types.ts:135-146, 322-330`）。
- 默认行为：`dsh-client-ui-conversation/src/submission-settings.ts:18`
  `DEFAULT_BUSY_ENTER_BEHAVIOR = 'queue'`（运行中按 Enter 入队，不打断）。
- 设置入口：同包 `settings/EnterBehaviorRow.tsx`，用户可在“设置 → 通用”切换 queue/steer。

### 5.2 改动量评估

| 场景 | 结论 | 量级 |
|---|---|---|
| 云实例确实缺该能力 | 先把镜像/ bundle 对齐到 `0.2.3-alpha.3`（当前 Dockerfile 已固定），重建镜像验证；无需改业务代码 | S（部署） |
| 能力在但用户发现不了 | 只改默认值/提示：`DEFAULT_BUSY_ENTER_BEHAVIOR` 改 `steer`，或增加一条输入框提示文案（上游包配置，非本次仓库代码） | S（1 行/1 文案） |
| 需要“运行中直接追加进当前 turn” | 上游已提供 `mode:'steer'`，只需前端把默认交互暴露出来；后端/AgentLoop 无需改 | S/M（前端交互） |
| 需要完全自定义的队列表/排序/批量执行 | 在 `QueueDock` 基础上扩展，属于上游 UI 改造 | M |

建议下一步（不在本单范围）：在云实例用同一 `0.2.3-alpha.3` 复现一次，确认输入非空草稿时按钮文案是否为“排队发送”；若仍为 Stop，检查实例实际加载的 `dsh-client-ui-conversation` 版本/构建时间，而不是新写队列功能。

---

## 6. 集成波上线清单（交给统一部署）

1. 重建 4 个插件中的 **`study-material-design`**（`cd plugins/study-material-design && npm run build`；`lib/index.js` 与 `lib/client.js` 都要更新，素材中心文档卡片在 client 侧）。
2. 后端如使用 PostgreSQL：执行 `study-mock/server/migrations/013_material_assets.sql`（JSONL 模式无需操作）。
3. 无需改 `deploy/`、Dockerfile、gateway。
4. 上线后冒烟：
   - 生成一张海报 → Agent 调 `study_register_asset` → `GET /study/api/assets` 出现该文件，返回 `assetId`；
   - `GET /study/api/projects/<id>` 对应物料 `status:"done"`、`assetId` 非空；
   - 生成一份手册 → 用结果卡片里的 PDF 链接（fileUrl）登记 → 素材中心出现 `mediaKind:"document"` 的 PDF；
   - 若 Agent 没登记，物料必须仍为 `pending`，且回复不得出现“已归档”。

---

## 7. 已知边界 / 后续

- 素材中心上传入口仍只接受 PNG/JPEG（浏览器上传）；PDF/DOCX 目前只由 Agent 登记进入。若要让用户手动传 PDF，需要改上传 UI（本次未做）。
- 设计成果与素材中心仍无共享 id（见 §4），已文档化。
- `study_register_asset` 允许任意绝对路径（Agent 只能从生成工具结果获得路径；研学预设未开放 shell/文件工具）。若后续开放文件工具，建议增加 workspace 根目录白名单。
- 手册 PDF 的字体白屏问题属于 P0-2（另一路修复），本次登记不判断字体是否可用；P0-2 落地后，被拦下的 PDF 不会出现在结果里，Agent 会登记 DOCX。
