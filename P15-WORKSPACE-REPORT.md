# P15 团队协作 v1 地基 — 后端交付报告

- 分支：`task/p15-workspace`
- 日期：2026-12-03
- 范围：**纯后端**（工作空间数据模型 / 迁移 / 归属 adopt / 全部 API / 索引 / 测试 / 契约文档）
- 前端：按协调要求**未改动 `plugins/` 任何文件**，团队页/徽标/企业预览由并行 worker 负责；对接依据见 `P15-API-CONTRACT.md`。

## 1. 做了什么

新增 workspace 作为租户根，把项目、素材、模板挂到空间上；同时保留匿名/历史数据路径，保证现有产品不退化。

### 1.1 数据模型

| 表 | 关键字段 | 约束 |
|---|---|---|
| `workspaces` | id, name, owner_user_id, kind(`personal`/`team`), brand_color, logo_asset_id, plan | 每用户最多一个个人空间（partial unique index） |
| `workspace_members` | workspace_id, user_id, role, status, invited_by, joined_at | PK(workspace_id,user_id)；role ∈ owner/admin/editor/viewer；status ∈ invited/active |
| `workspace_invites` | id, workspace_id, phone, role, token_hash, invited_by, expires_at, accepted_at | token_hash 唯一；只存 SHA-256 |

`projects` / `templates` 增加 `workspace_id`、`anon_key` 列；`assets` 的实体是 JSONB，用 **generated column** 暴露 `workspace_id`、`anon_key`，让列表与可见性过滤能走索引。

### 1.2 迁移与索引

`study-mock/server/migrations/010_workspaces.sql`（6 条迁移中的第 6 条，`alreadyApplied=6`）：

- `idx_workspaces_personal_owner`（partial unique，kind='personal'）
- `idx_workspaces_owner`、`idx_workspace_members_user (user_id,status)`
- `idx_workspace_invites_phone (phone,accepted_at,expires_at)`、`idx_workspace_invites_workspace (workspace_id,created_at DESC)`
- `idx_projects_workspace / idx_projects_anon_key`（partial）
- `idx_templates_workspace / idx_templates_anon_key`（partial）
- `idx_assets_workspace_created / idx_assets_anon_key`（partial，基于 generated column）

迁移是 forward-only 的 `ADD COLUMN IF NOT EXISTS`，不动既有行。

### 1.3 adopt / 归属策略

1. **登录即引导个人空间**：手机号或微信登录成功后，`ensurePersonalWorkspace` 查找或创建 `kind='personal'` 空间，并确保 owner 成员记录。PG 唯一索引冲突时回退复用，登录幂等、并发安全。
2. **历史数据回填**：把该用户 `workspaceId=null` 的项目/素材/模板迁入个人空间，登录响应返回 `backfilled` 计数。
3. **匿名认领**：匿名创建时请求可带 `x-anon-key`（8–128 字符），行上记录 `anonKey`。登录 body 带同一 `anonKey` 时只认领 `owner 为空且 key 匹配` 的行，返回 `adopted` 计数。
4. **种子模板**：`origin='seed'` 的模板始终 `workspaceId=null`，保持官方公开。
5. **团队项目不可被匿名认领**（`409 project_owned`）。

### 1.4 API（全部见 `P15-API-CONTRACT.md` 的真实 JSON 示例）

- 登录：`POST /api/auth/send-code`、`POST /api/auth/login`（新增 `personalWorkspace`、`anonKey`）
- 空间：`GET/POST /api/workspaces`；`GET/PATCH/DELETE /api/workspaces/:id`
- 成员：`GET /api/workspaces/:id/members`；`PATCH/DELETE /api/workspaces/:id/members/:userId`
- 邀请：`POST /api/workspaces/:id/invites`；`GET /api/workspaces/invites`；`POST /api/workspaces/invites/:token/accept`
- 素材：`GET /api/assets?workspaceId=`；`POST /api/assets/:id/share`
- 项目：`POST /api/projects` 支持 `workspaceId`；列表含团队项目

邀请细节：一次性 token 48 hex，只回传一次、服务端只存 SHA-256；7 天有效；同空间同手机号重复邀请 409；邀请人 20 次/小时限流；接受时校验手机号；已用/过期对外 404。

### 1.5 权限矩阵

| 角色 | 读 | 写项目/素材 | 成员管理 | 空间设置 | 删除空间 |
|---|---|---|---|---|---|
| owner | ✅ | ✅ | ✅ | ✅ | ✅ |
| admin | ✅ | ✅ | ✅ | ✅ | ❌ |
| editor | ✅ | ✅ | ❌ | ❌ | ❌ |
| viewer | ✅ | ❌ | ❌ | ❌ | ❌ |

- 非成员：空间、成员、空间素材、空间文件一律 **404**，不泄露存在性。
- 成员但角色不足：**403 `role_not_permitted`**。
- 空间资源在 `AUTH_REQUIRED=false` 下仍然强制成员校验；未登录访问空间端点 401。

## 2. 验证结果

命令均在 `harness-poc/study-mock/server` 下执行。

| 项目 | 结果 |
|---|---|
| `npx tsc --noEmit` | **exit 0** |
| `node --test --test-concurrency=1 'test/*.test.mjs'` | **91 tests / 84 pass / 7 skipped / 0 fail** |
| 迁移测试 | 6 条迁移、新表与约束、个人空间唯一性均通过 |
| P15 专项单测（7 个） | 个人空间+回填、anonKey 认领、邀请→共享+跨空间 404、角色矩阵、限流、匿名 401、删除保护 —— 全过 |
| 实测三用户 smoke（8896 实跑） | **15/15 PASS** |
| 回归 | 既有 workspace overview / auth / projects / assets / templates 测试全过 |

smoke 覆盖：A/B/C 登录各自建个人空间 → A 建团队 → A 邀 B → B 见待接受 → B 接受为 editor → A 传个人素材 → A 共享到团队 → B 在团队库看到 → B 能读文件 → C 访问空间/成员/素材/文件均 404 → editor 改空间设置 403 → 匿名访问 401。

复跑方式（需后端以 `AUTH_DEV_MODE=true` 启动，仅返回 devCode，不发真实短信；不触发任何生图）：

```bash
cd harness-poc/study-mock
node scripts/p15-two-user-smoke.mjs http://127.0.0.1:8896
```

## 3. 已知限制（如实说明）

- **PostgreSQL 驱动未在本机实跑**：本机无 Postgres/psql，7 个 PG-gated 测试被跳过。PG 代码通过类型检查，SQL 契约与 JSONL 驱动共用同一批接口测试逻辑，但「在真实 PG 上执行迁移」这一步**没有本地证据**，需在有数据库的环境补跑（`YX_TEST_DATABASE_URL=... npm test`）。
- 验证用的 8896 后端以 `AUTH_DEV_MODE=true` 重启过；3180 harness 未重启、未修改。
- 前端未接线，团队页/徽标/预览页不存在于本分支（按分工）。
- 未做：实时协作/SSE、评论审阅、团队模板库（P16）、配额、品牌注入、公开分享页 —— 均为任务明确排除项。

## 4. 许可证合规

- 数据模型与 API 形状参考 `COLLAB-ENTERPRISE-REFS.md` 的调研结论。
- **未复制** Documenso / Immich / Plane / Twenty / Outline / AFFiNE 等 AGPL/BSL/EE 项目的任何代码；仅作设计参考。
- 本模块全部代码为本仓库原创。

## 5. 文件清单

新增：

- `study-mock/server/src/workspaces/model.ts`（类型、角色能力矩阵、校验）
- `study-mock/server/src/workspaces/store.ts`（JSONL + Postgres 双驱动）
- `study-mock/server/src/workspaces/service.ts`（个人空间引导、邀请创建/接受）
- `study-mock/server/src/workspaces/routes.ts`（全部 workspace 路由）
- `study-mock/server/src/anon.ts`（`x-anon-key` 解析）
- `study-mock/server/migrations/010_workspaces.sql`
- `study-mock/server/test/workspaces.test.mjs`（7 个测试）
- `study-mock/scripts/p15-two-user-smoke.mjs`（实测脚本）
- `P15-API-CONTRACT.md`（前端对接契约，含每端点真实 JSON）
- `P15-WORKSPACE-REPORT.md`（本文件）

修改：

- `study-mock/server/src/app.ts`（登录引导、项目/总览归属、路由注册）
- `study-mock/server/src/index.ts`（装配 workspace store）
- `study-mock/server/src/projects/{store,index}.ts`（workspaceId/anonKey、团队可见性、认领）
- `study-mock/server/src/assets/{store,routes}.ts`（空间可见性、共享端点、文件鉴权）
- `study-mock/server/src/templates/{model,seed,store,routes}.ts`（归属字段与可见性）
- `study-mock/server/src/workspace/overview.ts`（团队项目计入）
- `study-mock/server/test/migrations.test.mjs`（预期第 6 条迁移与新约束）

`plugins/` 目录保持干净（`git status -- plugins/` 无输出）。
