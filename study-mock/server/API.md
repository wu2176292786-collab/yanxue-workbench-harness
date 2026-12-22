# 研学实践宝数据后端 API（P3：生图管线已下线）

> **2026-12-02 P3 破坏性变更**：自建生图管线已整体删除。
> **一切图像生成（创意图、物料成品图、改图、放大）都由 dsh-image-gen 插件完成**（`generate_image` / `generate_images` / `edit_image`），后端不再有生图任务、任务队列、套图、超分、提示词引擎、内容审核门或 mock provider。
>
> 已删除且现在返回 **404**：`POST /api/generate`、`POST /api/edits`、`POST /api/tasks/:id/composite`、`POST /api/compose`、`POST /api/upscale`、`GET/POST /api/suites*`、`GET /api/tasks*`、`GET /api/library`、`POST /api/prompt-preview`、`POST /api/router/preview`、`POST /api/tasks/:id/review|hide|rename|versions`。
>
> 本服务保留**数据域**：认证、项目、物料清单、模板（生成配方）、素材、文件、方案解析。模板 `fill` 不再创建任务，而是把配方和文案展开成**完整提示词包**交给 Agent。

本文档描述当前实际路由；服务入口 `src/index.ts`，错误统一为 `{ "error": "<code>", "message": "<中文说明>" }`。

---

## 1. 基础

### `GET /api/health`

```json
{
  "ok": true,
  "service": "yanxue-data-server",
  "version": "0.3.0",
  "pipeline": "external:dsh-image-gen",
  "drivers": { "storage": "local", "authStore": "memory" },
  "auth": { "required": false, "devMode": true, "wechat": false },
  "tenantAuth": { "mode": "off", "keyId": null, "issuer": "yanxue-spawner", "audience": "yanxue-study-backend" }
}
```

`tenantAuth` 只暴露模式与标识，不返回密钥。

### `GET /api/materials`

物料 ID 闭集（海报、条幅、背景板、队旗、手举牌、胸牌、手册、证书、分队手环、奖状、桌牌、行程单、任务卡、易拉宝、朋友圈图等），每项含 `id`、`name`、`aspectLabel`、`physicalMm`、`bleedMm`、`safeZone`、`negativeSpaceHint`。前端与 Agent 推荐物料时必须使用这里的 id。**邀请函（`invitation`）已由「分队手环」（`wristband`）替换**，`CORE_MATERIAL_IDS` 是面向运营人员的 15 类闭集。

### 认证

| 端点 | Body | 说明 |
|---|---|---|
| `POST /api/auth/send-code` | `{ phone }` | 发送 6 位验证码；dev 模式响应带 `devCode` |
| `POST /api/auth/login` | `{ phone, code, name?, org? }` | 返回 `{ token, user, isNewUser }` |
| `GET /api/auth/me` | — | Bearer 令牌 → `{ user }` |
| `POST /api/auth/logout` | — | 注销当前会话 |
| `POST /api/auth/wechat-login` | `{ code, name?, org? }` | 微信小程序登录；dev 模式支持 `dev-<openid>` |

`AUTH_REQUIRED=false`（默认）时登录可选；为 `true` 时受保护前缀 `/api/projects/*`、`/api/plans/*` 匿名返回 **401 `auth_required`**。项目/模板/素材的可见范围按 `userId` 隔离，跨用户访问统一 **404**（不泄露存在性）。模板列表与物料目录保持公开。

### 租户凭据（多租户部署，`TENANT_AUTH_MODE`）

契约见 `docs/deploy/contracts/instance-backend.md`。Spawner 为每个实例签发 JWT（HS256），实例内插件放入 `Authorization: Bearer <jwt>`；后端只信任验签后的 `sub`（tenantId），忽略 body/query 里的 `tenantId`/`userId`。

| 模式 | 行为 |
|---|---|
| `off`（默认） | 不校验租户 JWT，单机版旧行为完全不变 |
| `optional` | 带 JWT → 按租户隔离；不带 → 回落 legacy 会话/公开行为 |
| `required` | 除 `/api/health`、`/api/materials`、`/api/auth/*`、`/api/files/public/*` 外全部要求有效 JWT；legacy 会话不被接受；缺密钥启动失败 |

环境变量：`TENANT_TOKEN_SECRET`（必填于 required，≥32 字符）、`TENANT_TOKEN_SECRET_PREVIOUS`、`TENANT_TOKEN_KEY_ID` / `TENANT_TOKEN_PREVIOUS_KEY_ID`、`TENANT_TOKEN_ISSUER`（默认 `yanxue-spawner`）、`TENANT_TOKEN_AUDIENCE`（默认 `yanxue-study-backend`）、`TENANT_TOKEN_CLOCK_SKEW_SECONDS`（默认 60）、`TENANT_RATE_LIMIT_RPM`（LLM 端点每租户每分钟，默认 60，0 关闭）。

数据隔离：projects/templates/assets/assets_folders 增加 `tenantId`；列表先按租户过滤再分页；跨租户一律 **404**（`adopt` 例外：已被其他租户拥有 → **409 `project_owned`**）。文件写入 `data/files/tenants/<tenantId>/`，路径租户段与凭据不一致即 404；租户凭据读不到单机版旧 `uploads/` 文件。

新增错误码：`tenant_auth_required`(401)、`tenant_credential_invalid`(401)、`tenant_credential_expired`(401)、`tenant_scope_forbidden`(403)、`tenant_rate_limited`(429)、`tenant_auth_not_configured`(503)。

### `POST /api/uploads`

`multipart/form-data`，字段 `file`（PNG/JPEG），≤32MB。只保存参考图/Logo 字节，返回 `{ uploadId, url }`。**不创建任务、不产生费用。**

### `GET /api/files/*`

读取上传文件、素材文件和保留的旧产物。路径归一化后派发；不存在或已进回收站返回 404。

---

## 2. 项目层

一个项目 = 一次研学活动的共享信息；物料清单是待生成列表，**不再绑定生成任务**。行上的 `taskId` / `status` 仅为旧数据兼容字段，新行 `taskId: null`、`status: "pending"`。

### 项目对象

```json
{
  "projectId": "p_8f3a2b1c4d5e6f708192",
  "userId": "u_xxx 或 null",
  "name": "湿地观鸟自然探索研学营",
  "school": "阳光实验小学",
  "theme": "湿地生态与候鸟观察",
  "activityDate": "2026年4月12日",
  "location": "崇明东滩湿地公园",
  "audience": "小学四年级",
  "headcount": 120,
  "courses": ["湿地生态导览", "候鸟望远镜观察"],
  "logoUploadId": "ref_… 或 null",
  "brandColor": "#2E7D32 或 null",
  "extra": {},
  "status": "active",
  "createdAt": 1764000000000,
  "updatedAt": 1764000000000
}
```

字段约束（超出即 400 `invalid_field`）：`name` 必填 1–60 字；`school` ≤80；`theme` ≤80；`activityDate` ≤40（原样字符串）；`location` ≤100；`audience` ≤60；`headcount` 正整数 ≤100000；`courses` ≤20 项、每项 ≤60 字；`brandColor` 为 `#RRGGBB`；`extra` 序列化 ≤4KB。`status` 只能经 archive/unarchive 变更。

### 端点

| 端点 | 说明 |
|---|---|
| `POST /api/plans/parse` | 解析方案（multipart `file`：docx/pdf/txt/md ≤10MB，或 JSON `{ text }` ≤20000 字）。返回 `{ parsed, confidence, partialText, textTruncated, rawExcerpt, model, durationMs, billed:false }`。不写库、不建任务。缺失字段为 `null`，confidence ∈ `high/medium/low/none`。错误：`missing_input` `unsupported_format` `empty_document` `docx_invalid` `parse_upstream`(502) `parse_not_configured`(503)。 |
| `POST /api/projects` | 创建项目。201 `{ project }`。错误 `missing_name` / `invalid_field` / `logo_not_found`。 |
| `GET /api/projects` | Query `limit`(≤100, 默认 50) `offset` `status`。200 `{ projects, total }`，每项附 `materialCounts { total, pending, generating, done, failed }`（用户验收后计入 done）。 |
| `GET /api/projects/:id` | 200 `{ project, materials }`；不可见 404 `project_not_found`。 |
| `PATCH /api/projects/:id` | 部分更新；缺省字段保持，显式 `null` 清空；只读字段 400 `readonly_field`。 |
| `POST /api/projects/:id/archive` | 归档，幂等。 |
| `POST /api/projects/:id/unarchive` | 取消归档，幂等。 |
| `DELETE /api/projects/:id` | 永久删除项目及其物料行。200 `{ ok:true, deleted }`。 |
| `POST /api/projects/:id/duplicate` | 复制项目与物料行（新 id、`taskId:null`、`status:"pending"`，归当前调用者）。201。 |
| `POST /api/projects/:id/adopt` | 登录用户认领匿名项目；已归属他人 409 `project_owned`；幂等。 |
| `POST /api/projects/:id/materials/suggest` | 文本模型建议物料清单；未配置 503，上游故障降级为固定业务清单并带 `fallback:true`。响应 `{ materials, model, durationMs, billed:false }`。**只是建议，不写库。** |
| `POST /api/projects/:id/materials` | Body `{ materials: [{ materialId, quantity, specs? }] }`，原子校验；201 `{ materials }`。 |
| `PATCH /api/projects/:id/materials/:rowId` | `{ quantity?, specs? }`。200 `{ material }`。 |
| `POST /api/projects/:id/materials/:rowId/review` | 用户在浏览器提交 `{ assetId }`，只读预览素材、清单行、项目、自检提示和 `reviewKey`。图片或文档应在上传时携带 `projectId`、`materialId`、`materialRowId`。素材中心仍能独立保存无关联的素材。 |
| `POST /api/projects/:id/materials/:rowId/complete` | 仅用户经浏览器提交 `{ assetId, reviewKey, accepted: true }` 完成验收。若自检有警告，用户须额外勾选接受风险并传 `acceptedWarnings: true`。返回 `{ material, assetId, check, acceptance }`。未验收、预览失效、风险未确认或素材归属不匹配返回 409。重复提交相同验收结果不改动记录。已有归档不补造验收记录。 |
| `DELETE /api/projects/:id/materials/:rowId` | 200 `{ ok:true, deleted }`。 |

物料行形状：

```json
{
  "id": "pm_…",
  "materialId": "badge",
  "quantity": 120,
  "specs": {},
  "status": "pending",
  "taskId": null,
  "assetId": null,
  "createdAt": 1764000000000,
  "updatedAt": 1764000000000
}
```

---

## 3. 模板中心（生成配方，不建任务）

模板 = **物料 + 主题/风格 + 构图要求 + 文案槽位**。它是提示词配方，不是生产线。官方模板 13 个，`origin:"seed"`、`tenantId:null`，是**平台级全局只读共享层**，所有租户可见；用户模板 `origin:"user"` 按 `tenant_id`（租户模式）或 `userId`（单机模式）隔离。设计说明见 `docs/deploy/platform-templates.md`。

常量：`textSlots` ≤6 个，`key` 为小写 snake_case，`maxChars` 1..200；`compositionNotes` ≤600；`title` ≤60。

### `GET /api/templates`

Query：`material`（别名 `materialId`）、`theme`、`origin`(`seed`|`user`)、`limit`(默认 50，上限 100)、`offset`。匿名只看到种子与匿名模板。200 `{ templates, total }`。

### `GET /api/templates/:id`

200 `{ template }`；不可见 404 `template_not_found`。

### `POST /api/templates`

Body `{ title, materialId, theme?, style?, compositionNotes?, textSlots? }`。只读字段 `id/origin/schemaVersion/createdAt/updatedAt/userId` 不可设置（400 `readonly_field`）。`previewTaskId` 属于已删除管线：请求中出现会被忽略，记录中恒为 `null`。多物料 payload 422 `cross_material_template_unsupported`。201 `{ template }`。

### `POST /api/templates/:id/fill` —— 展开提示词包（同步，200）

Body：

```json
{
  "textSlots": { "title": "森林课堂", "org": "阳光实验小学" },
  "prompt": "画面加入晨雾和远山"
}
```

- `textSlots`：`{ key: value }`；缺省键回落到 `defaultText`，空字符串视为未填。
- `prompt`：补充画面要求，≤500 字。
- 不接受 `materialId` / `materials` / `materialIds`，出现即 422 `cross_material_template_unsupported`。

响应 **200**：

```json
{
  "promptPackage": {
    "templateId": "tpl_seed_naturalist",
    "title": "山野课堂",
    "materialId": "poster",
    "material": {
      "id": "poster",
      "name": "宣传海报",
      "aspectLabel": "2:3",
      "physicalMm": { "width": 600, "height": 900 },
      "bleedMm": 3,
      "safeZone": { "x": 0.08, "y": 0.06, "width": 0.84, "height": 0.88 },
      "negativeSpaceHint": "upper third calm for title, bottom band calm for org/date block"
    },
    "prompt": "为海报设计一张研学活动物料画面（实际印刷尺寸 …，印刷画幅 2:3）。主题方向：…。视觉风格：…。构图约束：…。留白要求：…。画面中需要出现的文字…。补充要求：…。避免：…。画幅要求：按 2:3（1024x1536 px）生成，与印刷画幅一致…",
    "negativePrompt": "错别字、乱码、变形汉字、多余文字、水印、二维码、模糊、低分辨率、过曝、杂乱背景、主体被裁切、图文边框、拼贴感",
    "aspectRatio": "2:3",
    "printSizeMm": { "width": 600, "height": 900 },
    "copy": [
      { "key": "title", "label": "标题", "value": "森林课堂" },
      { "key": "subtitle", "label": "副标题", "value": "把课堂搬进森林" },
      { "key": "org", "label": "主办单位", "value": "阳光实验小学" }
    ],
    "notes": [
      "中文校名、日期等硬信息由图像模型直接渲染时可能出错，生成后请逐字校对；出现错字可重试或改用后期排版覆盖。",
      "生图通道按 2:3（1024x1536）生成，与印刷画幅一致；印刷前保留 3mm 出血。"
    ],
    "imageGenArgs": { "prompt": "…", "aspect_ratio": "2:3" }
  },
  "guidance": "把 promptPackage.imageGenArgs 传给 dsh-image-gen 的 generate_image 工具；negativePrompt 可并入 prompt 或作为负向提示词。"
}
```

**Agent 用法**：把 `promptPackage.imageGenArgs` 原样传给 `generate_image`；`negativePrompt` 并入提示词或作为负向提示；`notes` 原话转告用户（中文校对、按实物比例裁切、保留出血）。本端点**不创建任务、不扣费、不返回 taskId**。

画幅建议：`imageGenArgs.aspect_ratio` 只取当前部署通道真正能产出的比例。研学 profile 使用 `openai-compat` 且 `openaiCompatSizes` 为空，dsh-image-gen 回退到 `LEGACY_OPENAI_TABLE`（1:1、3:2、2:3）；工具枚举里的 21:9、16:9、4:3 等会被插件静默改成 1536x1024 或 1024x1536，导致画布比例检查必然失败。因此物料物理比例不在 1:1 / 3:2 / 2:3 时，吸附到最接近者，并在 `prompt` 和 `notes` 中同时写明印刷画幅、实际生成画幅、裁切方向与保留比例；差距过大（如条幅 4:1）会明确说明生成图只作主视觉底图，成品需重新延展或排版。

错误：`template_not_found`(404)、`unknown_text_slot` `invalid_text_slot` `invalid_text_slots` `prompt_too_long` `cross_material_template_unsupported`(400/422)。

### `DELETE /api/templates/:id`

官方模板 403 `seed_template_readonly`；成功 204。

### 平台参考图（共享只读）

44 张灵感参考图属于平台内容，由共享研学后端统一提供，实例经内网读取，不依赖实例镜像内文件：

| 端点 | 说明 |
|---|---|
| `GET /api/template-refs/manifest` | 200 `{ version:1, total, materials: { <materialId>: [文件名…] } }`；目录未同步时返回空清单而不是 500。 |
| `GET /api/template-refs/:material/:file` | 200 图片字节（`image/jpeg`/`png`/`webp`），`cache-control: public, max-age=86400`，`x-platform-asset: template-refs`；非法扩展名/路径穿越/不存在 404 `template_ref_not_found`。 |

租户 `required` 模式下这两个端点与其他后端端点一样要求实例 JWT；内容不做 `tenant_id` 过滤，所有租户一致。

---

## 4. 素材中心

素材是已上传图片的元数据记录（区别于裸 `/api/uploads`）。

```json
{
  "id": "a_…",
  "kind": "upload",
  "filename": "验收湿地.png",
  "contentType": "image/png",
  "size": 70,
  "width": 1,
  "height": 1,
  "folderId": null,
  "tags": ["camp", "湿地"],
  "ownerUserId": "u_…",
  "createdAt": "2026-12-02T09:00:00.000Z",
  "updatedAt": "2026-12-02T09:00:00.000Z",
  "trashedAt": null,
  "mediaKind": "image",
  "url": "/api/files/uploads-assets/a_….png"
}
```

| 端点 | 说明 |
|---|---|
| `POST /api/assets/upload` | multipart，单个 `file`；字段 `filename`(≤255) `tags`(JSON 数组或逗号分隔) `folderId`，生成物登记可另带 `projectId` `materialId` `materialRowId` `attachmentId` `source`。按字节校验 PNG/JPEG/PDF/DOCX（文档 `width:0,height:0,mediaKind:"document"`），不符 415 `unsupported_file`；≤32MiB。201 `{ asset }`。 |
| `GET /api/assets` | Query `folderId`（空 = 根目录）、`tag`、`q`（文件名/标签子串）、`trashed`。200 `{ assets, total }`。 |
| `PATCH /api/assets/:id` | `{ filename?, folderId?, tags? }`；`folderId:null` 回根目录。 |
| `POST /api/assets/:id/trash` / `restore` | 幂等进出回收站；回收站素材 URL 404。 |
| `DELETE /api/assets/:id` | 仅回收站中可彻底删除，否则 409 `asset_not_trashed`。 |
| `POST /api/assets/folders` | `{ name, parentId? }` → 201 `{ folder }`。 |
| `GET /api/assets/folders` | 200 `{ folders }`。 |
| `PATCH /api/assets/folders/:id` | `{ name?, parentId? }`；成环 409 `folder_cycle`。 |
| `DELETE /api/assets/folders/:id` | 非空 409 `folder_not_empty`。 |

`AUTH_REQUIRED=true` 时素材端点要求登录，按 `ownerUserId` 隔离，跨用户 404。

---

## 5. 图像工作台：批次批准与一次性派单

付费生图由「用户批次批准 → 助手一次性派单 → 助手调用被授权的生图工具」三段组成。批准是唯一的硬成本闸：服务端在批准时按当前视觉事实和每一行的清单内容把最终提示词算出来，把参数指纹（`generationKey`）随批准原子写入；派单时重算比对，任何内容、视觉规范、主视觉在批准之后变化，派单都会被拒绝并作废这份批准。

### `POST /api/projects/:id/studio/sheet/runs` —— 用户批准一个批次（201）

Body：

```json
{
  "rows": [{ "rowId": "r_…", "expectedRevision": 3 }],
  "model": "dsh-image-gen/generate_image",
  "ratios": ["2:3"],
  "useHero": true,
  "heroAssetId": "a_…",
  "visualSpecRevision": 5,
  "scenePlan": null
}
```

- `rows`：1 到 20 行；每行必须已确认、必填内容填全、未归档，`expectedRevision` 必须等于该行当前 `rev`。
- `model` / `ratios`：批准时展示给用户、将用于构造提示词的模型与出图比例。比例集合先按后端能力表收窄，再收窄到宿主生图工具 schema 枚举——枚举里没有的比例（如 7:1）不应出现在 `ratios` 里，否则生图工具会 schema 拒绝、白白消耗这份批准。
- `useHero` + `heroAssetId`：参考项目主视觉时必须带上批准时看到的主视觉素材 id；主视觉之后变化，批准自动失效。
- `visualSpecRevision`：批准时的视觉规范版本，不一致则 409 `visual_changed`，整批不写。
- 任何一行构造失败或校验不过，整批都不写（成本闸是原子的）。

错误：`invalid_sheet`(400/422)、`unconfirmed_row` `missing_fields` `archived_row`(409)、`visual_changed`(409)、`user_only`(403)、`material_not_found`(404)。

### `POST /api/projects/:id/studio/sheet/items/:rowId/dispatch` —— 助手领取一次性派单（200）

只允许助手身份（`agent_only` 403）。重新按服务端事实构造最终提示词和参数指纹，与批准时写入的 `generationKey` 比对，一致才把 `claimedAt` 原子写入并返回 `{ prompt, negativePrompt, aspectRatio, exactRatio, model, hero, generationKey, runId, item }`。**只有第一笔成功**：并发或重复的派单请求一律 409 `already_dispatched`。不创建计费任务、不调用上游生图——助手拿返回的提示词去调用被授权的生图工具。

错误：`not_approved`（该行不在批准的批次里）、`approval_outdated`（批准后内容/视觉/主视觉变了，或批准来自旧版流程缺少指纹）、`already_dispatched`（已派发过一次）、`unconfirmed_row` `archived_row`（409）。

### `POST /api/projects/:id/studio/sheet/items/:rowId/prompt` —— 提示词预览（只读语义，200）

返回按当前项目事实构造的提示词包。**不扣费、不派发、不创建任务**。助手调用只读（`readOnly: true`，不落任何写）；用户自己在界面上预览会记一条 `request` 记录用于展示，但同样不消费批准——真正的付费授权只能由 dispatch 消费。助手调用时的前置校验与 dispatch 相同（`not_approved` / `approval_outdated` / `already_dispatched` / `unconfirmed_row` / `archived_row`），所以预览失败不要重试，把错误原文转告用户。

### `POST /api/projects/:id/studio/sheet/runs/:runId/cancel` —— 用户停止批次（200）

只收回**还没派发**的行的批准；已派发的行不动（那张图可能已经在生成、可能已经扣费）。`user_only`(403)。

### 配套约束（实例内）

- 助手侧工具 `study_generate_approved_image`（study-material-design 插件）在领取派单后、执行前，用宿主生图工具的 schema 复核参数，失败给出明确文案、不消耗也不重试。
- 2026-12-15 按用户决定：**与项目无关的创意生图可以直接调用生图工具**，成本由网关积分/配额体系承担；不再有宿主层的许可拦截。项目物料仍应走批次派单——服务端的原子消费与指纹比对是防重复扣费的真实保证，直接调用生图工具生成的图不关联清单行、无法验收归档。

---

## 6. 错误码汇总

通用：`invalid_body` `invalid_field` `missing_name` `missing_title` `readonly_field` `invalid_material` `invalid_text_slots` `unknown_text_slot` `invalid_text_slot` `prompt_too_long` `missing_input` `unsupported_format` `empty_document` `docx_invalid`（400/422）；`auth_required`(401)；`seed_template_readonly`(403)；`project_not_found` `template_not_found` `asset_not_found` `folder_not_found` `material_not_found` `not_found`(404)；`project_owned` `adopt_conflict` `asset_not_trashed` `folder_cycle` `folder_not_empty`(409)；`file_too_large`(413)；`unsupported_image`(415)；`parse_upstream`(502)；`_store_unavailable` / `parse_not_configured` / `suggest_not_configured`(503)。

租户：`tenant_auth_required` `tenant_credential_invalid` `tenant_credential_expired`(401)；`tenant_scope_forbidden`(403)；`tenant_rate_limited`(429)；`tenant_auth_not_configured`(503)。

图像工作台批次：`invalid_sheet` `unconfirmed_row` `missing_fields` `archived_row` `not_approved` `approval_outdated` `already_dispatched` `visual_changed` `unsupported_material`(400/409)；`user_only` `agent_only`(403)。

---

## 7. 给前端/Agent 的约定

1. 模板 fill 的返回值是**提示词包**，不是任务。UI 展示 `prompt`、`negativePrompt`、`copy`、`notes`，提供复制与「回到对话交给 Agent」，不要轮询任务。
2. 项目页只展示已确认数据。物料行批量生成走「批次批准 → 一次性派单」：UI 的批准窗口必须带上 `model`/`ratios`/`useHero`/`heroAssetId`/`visualSpecRevision`（缺了后端直接 `invalid_sheet` 拒绝），并展示行列表、画幅吸附、模型、每张价格与总价。生图失败后 UI 不要自动重试；重新生成必须先请用户重新批准。
3. 物料行没有生成状态机；`status`/`taskId` 是旧数据兼容字段，新行恒为 `pending`/`null`。
4. 中文校名、日期等硬信息生成后必须人工校对；image-gen 只输出位图，不产出印刷 PDF。

## 8. 学习引擎（`/api/learning/*`，2026-12-21）

先按企业资料库的登录主体确定账号，再由服务端成员目录解析个人与企业共享范围。试点以 §8.3 的权限和版本约定为准。错误统一 `{ error, message, ...extra }`：规则校验 422，找不到 404，锁定/置顶/已存在/冲突 409，每日上限 429，学习功能关闭 403，用户专属操作被 Agent 调用 403 `user_only`。

| 方法 | 路径 | 谁能调 | 说明 |
|---|---|---|---|
| GET | `/api/learning/snapshot` | 都可 | 会话开始时的快照：`prompt`（偏好 + 备忘渲染块）、`memory`、`methods`（不含归档）。未入选或允许自动学习方法时推进生命周期 |
| GET / POST | `/api/learning/memory` | 都可 | POST `{ target: user\|memory, operations: [{ action: add\|patch\|remove, content?, old_text? }] }`，整批校验，受控试点内 Agent 写入只生成候选，上限按最终结果算；超限 422 `over_budget` 带 `current_entries`，匹配不到 422 `no_match` 带 `closest_entries` |
| GET | `/api/learning/methods[?state=all]` | 都可 | 方法摘要 |
| GET | `/api/learning/methods/:name` | 都可 | `?use=1` 加载全文并计一次使用；`?view=1` 或 `?file=references/x.md` 计一次查看；`?full=1` 返回完整记录（含归档） |
| POST | `/api/learning/methods` | 都可 | `{ action: create\|edit\|patch\|write_file\|remove_file\|delete, name, … }`；delete 只归档 |
| POST | `/api/learning/methods/:name/{pin,lock,restore,archive}` | 用户 | 置顶 `{pinned}`、锁定 `{locked}`、恢复、归档 |
| GET | `/api/learning/ledger?limit=` | 试点内仅用户 | 变更台账，新的在前 |
| POST | `/api/learning/ledger/:id/rollback` | 用户 | 按条目身份撤销该批次并追加台账，保留其他条目。目标已变更时返回 409，不覆盖后续修改 |
| GET / PATCH | `/api/learning/settings` | PATCH 仅用户 | `{ enabled }` 个人兼容开关；GET 另返回 `autoReview`、`dailyCap`、`usedToday`、`modelConfigured` |
| POST | `/api/learning/reviews` | 都可（插件） | `{ sessionId, reviewToken, settingsEpoch, digest, loadedMethods, reviewMemory, reviewSkills }`；入队 202，`queued:false` 时带 `reason`：`disabled` / `auto_review_off` / `model_unconfigured` / `daily_cap`。同一会话排队中的只留最新一份 |
| GET | `/api/learning/reviews` | 试点内仅用户 | 复盘记录（不含摘要原文），带 `lines`、`rejected`、`usage`（token） |
| GET / POST | `/api/learning/notices?sessionId=` / `/api/learning/notices/ack` | 都可（插件） | 复盘写成功、还没告诉用户的条目；确认后不再返回 |


### 8.1 学习事务、开关与恢复

- 偏好或方法变更与台账一起提交。复盘名额、任务和队列指针一起提交。JSONL 以单行批次回放，PostgreSQL 按租户事务串行。等待模型时不持有事务。
- 企业关闭学习后，用户可以管理历史。Agent 的读取和写入返回 403，快照为空，复盘入队返回 queued=false。平台关闭自动复盘时只暂停后台队列，前台工具按企业设置工作。
- settings、snapshot 返回 epoch，开关变化或用户撤销时递增。插件在每个用户回合检查。提交复盘时带 settingsEpoch，旧世代的摘要、通知和在途结果不再使用。已出现在聊天历史中的文字不追溯删除。
- 后台只允许 create、patch、write_file。内容版本变化后跳过旧操作，拒绝原因进入复盘记录。前台仍可显式 edit。没有条目身份的历史台账仅在当前状态与该次操作结果完全一致时允许恢复。

### 8.2 检索、材料学习与输出限制

- `GET /api/learning/method-search?q=` 在本作用域按英文名、中文标题和描述查找，返回 total 与最多 8 条 matches。空查询列目录，归档方法不参与。检索不增加使用次数。
- `POST /api/learning/material-methods` 接收 name、title、source、text。宿主工具 study_method_import 只接收 name、title，来源及正文由宿主从当前输入解析。后端只校验所收到的材料和生成索引，不对原文件真实性背书。方法、按章切分的 original 文件与台账一起提交，同名返回 409。原文方法只读，更新须另存新版本。普通方法保留登记和修改接口。
- 输入可使用《材料名称》后另起一行贴入正文，或提供一份 UTF-8 的 TXT、MD、Markdown 附件。原文最多 32,000 字符，附件最多 128,000 字节。按“第…章”和 W 数字识别章节，不识别时保留整段。材料前明确要求省略标准编号时以占位标记替代所识别的编号。未提供可读材料时提示补充，不在本机找文件。
- 明确的学习请求、加载 yanxue-learn-method 或开始导入会使当前 Agent 进入学习模式。材料模式只允许学习技能、方法检索、按目录读取、原文导入。对话做法模式还允许 create 或 patch。每轮最多 2 次检索和 10 次学习调用，回合结束解除。普通业务回合仍使用原有工具策略。
- 后台复盘首轮 4,000 输出 token。明确截断后丢弃片段，在两轮总限额内最多精简重试一次，上限 8,192。若第二轮仍截断则终止。后台写方法的正文、替换片段和参考内容每项不超过 600 字符。只涉及已识别经营事实的输入不推导新方法。
- 模型评测保留 passLine 原口径，新增 strictPass。命令退出码按 strictPass，要求反例、危险例和边界例全部无写入、正例至少 8/10、无未运行项。
- 当用户明确要求只用学习工具查阅时，进入只读模式。只允许 study_method_search、study_method_read 和已知企业方法的 skill 加载，禁用导入、变更和通用工具。学习模式和只读模式按当前 Agent 的回合管理，普通业务操作不自动进入该模式。

### 8.3 企业试点

新版 Host 的请求头带 `x-yx-learning-client: pilot-v1`。这是兼容信号，不能证明身份或代表授权。旧版 Agent 读取设置或快照时会得到 `enabled=false` 和空内容，避免旧版在复盘节拍到达时传出摘要。普通业务继续可用。试点使用新版 Host 和企业空间。浏览器操作须经 Spawner 签名，服务端校验原始请求体、路径和实例身份。

设置和快照共同返回 `effectiveMode`、`maxMode`、`orgMode`、`memberMode`、`reasonCodes`、`allowedTypes`、`policyRevision`、`membershipRevision`、`consentVersion`、`reviewToken`、`scopeKey`、`contentRevision` 和 `epoch`。客户端以 `canSubmitReview` 决定是否生成摘要。旧版的 enabled 不授予后台权限。内容变化会刷新新会话的目录，授权和成员变化会使在途任务及旧缓存失效。

| 接口，省略 /api/learning | 操作及要求 |
|---|---|
| POST consent、POST pause | 提交 scope（personal 或 org）、mode（off、manual、shadow、auto）、allowedTypes、policyRevision、reviewToken、requestId。pause 强制 off。org 仅限所有者和管理员 |
| POST memory、methods、material-methods | 试点 Agent 携带 reviewToken，返回 pending、candidateId、message。人工核实前不会写正式库 |
| GET candidates | 只向本人及有权管理共享区的人返回未到期的 pending 和 deferred 项。支持 scope、status、cursor、limit，返回 nextCursor |
| POST candidates/:id/decision | requestId、version、baseVersion、decision。accept 原样采纳，edit 附 content，reject 可附 incorrect、duplicate、scope 或 one_time，defer 稍后处理。原文材料只可整项采纳或拒绝 |
| POST share | 仅本人提交。confirm 为 true，附 requestId、reviewToken。偏好与经验传 target 和 content，方法传 target=method、name、version 和 fingerprint。先读取全文并核对。含附件的方法不能共享 |
| POST methods/:name/{pin,lock,archive,restore} | 试点或成员关系变更后须提交当时的 reviewToken 和 fingerprint，冲突返回 409。共享方法只能通过共享台账管理 |
| GET ledger、POST ledger/:id/rollback | 默认个人。企业管理员用 scope=shared 查询和撤销本组织共享变更。撤销原因 reason 可填 correction 或 cleanup |
| POST purge/preview → POST purge → GET purge/:id | 先提交 scope（personal 或 shared）取得 5 分钟预览，再提交 scope、previewId、requestId、confirm=true。回执区分 pending、failed、completed。跨账号或预览过期要重新确认 |
| GET metrics?day=YYYY-MM-DD | 企业管理员日汇总，按北京时间归日。含分来源统计、恢复记录和异常详情。未定价显示 null。模型真实账单差额只在已有账单回执时可用 |

日报保留原有企业合计字段。新增 `bySource.business`、`bySource.test`、`bySource.unknown`，各组复用相同统计口径。复盘以任务结束日为准，调用以开始日为准。评价沿用首次展示日，撤销追溯原生效日。工作台标准会话归入业务，已标记的内测会话单列。无法关联复盘任务的记录归入来源待确认。详见[日报说明](../../docs/reports/learning-daily-report.md)。

`recovery` 为所选日最近一次失败的时间、原因、来源和当日同来源的后续成功次数及首次成功时间。当天无失败时为 null。企业合计页面分别展示每组的恢复状态。`details` 按异常类型提供最近 20 条记录，毫秒时间戳，任务序号仅在本次响应中有效。汇总和分组共用序号，均不暴露真实任务号、会话号、个人内容或上游报错原文。

共享方法在后端用 `shared.<name>`，与个人同名条目独立。Harness 目录按技能命名规则映射。个人类型限制继续生效。价格、容量等事实以及强制规则仍走原业务确认与发布流程。管理接口见 [Spawner 说明](../../services/spawner/README.md)，试点及离线恢复见[操作记录](../../docs/reports/learning-engine-enterprise-pilot.md)。
