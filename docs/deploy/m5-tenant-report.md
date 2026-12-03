# M5 第一波报告：TASK-5.1 租户隔离 + TASK-5.2 插件携带凭据

> 日期：2026-12-03｜分支：`task/m5-tenant`｜范围：`study-mock/server`、`plugins/study-material-design`
> 契约：`docs/deploy/contracts/instance-backend.md`（v0.2）、`DECISIONS-v0.2.md`
> 约束遵守：未改 `upstream/`；未触发付费生图；未接触 3180/8896 运行实例（测试与 E2E 均用随机端口 + 临时数据目录）。

## 1. 结论

| 项 | 状态 |
|---|---|
| TASK-5.1 后端租户隔离 | **完成**。38 个契约端点逐一核对，见 §3 覆盖清单；A 的凭据访问 B 的项目/模板/素材/文件全部 404；现有单测无回归（off 模式） |
| TASK-5.2 插件携带租户凭据 | **完成**。`YX_TENANT_TOKEN` / `YX_TENANT_TOKEN_FILE` → `StudyApi` 与 `/study` 代理统一附加 `Authorization: Bearer`；租户模式删除浏览器授权头 |
| 端到端回归 | **通过**：`node study-mock/scripts/m5-tenant-e2e.mjs` → `M5 E2E PASS`（mock 签发 → 插件携带 → 后端通过/拒绝双路径） |
| 单元测试 | `study-mock/server` **108 tests / 100 pass / 0 fail / 8 skipped**（skipped 为无 `YX_TEST_DATABASE_URL` 的 PostgreSQL 用例） |
| 类型 / 构建 | `server npx tsc --noEmit` 通过；插件 `tsc --noEmit` 与 `npm run build` 通过 |
| 单机版兼容 | 默认 `TENANT_AUTH_MODE=off`，8896 旧行为不变；插件无租户 env 时也保持 legacy 行为 |

## 2. 双模式与切换

后端新增 `TENANT_AUTH_MODE`：

| 模式 | 适用 | 行为 |
|---|---|---|
| `off`（默认） | 单机版（8896）/ 本地开发 / 现有测试 | **完全不校验租户 JWT**，`AUTH_REQUIRED` 语义原样保留 |
| `optional` | 灰度/兼容期 | 携带合法 JWT → 按租户隔离；未携带 → 回落 legacy 会话/公开行为；携带了坏 JWT → 401，**不静默回落** |
| `required` | 多租户部署 | 除 health/materials/auth/public files 外全部要求有效 JWT；legacy 会话不被接受；缺 `TENANT_TOKEN_SECRET`（或 <32 字符）**启动失败** |

校验规则（`src/tenant/auth.ts`）：固定 `alg=HS256`、`typ` 若存在必须为 JWT、拒绝多值/非 Bearer 授权头、恒定时间比较签名、校验 `iss`/`aud`/`nbf`/`exp`（默认 60s 偏移）、按 `kid` 轮换密钥、`scope` 按请求方法校验（GET/HEAD 需 `study:read`，写操作需 `study:write`）。未配置密钥但收到 JWT → 503 `tenant_auth_not_configured`。

插件侧（`plugins/study-material-design/src/tenant-headers.ts`）：

- `YX_TENANT_TOKEN`（Spawner 当前做法）或 `YX_TENANT_TOKEN_FILE`（0400 文件）；
- 两者都缺：单机版返回 null 保持旧行为；若存在 `YX_TENANT_ID` 或 `YX_TENANT_REQUIRED=true` 则**启动报错**（不打印凭据值）；
- 租户模式只发 `Authorization: Bearer <jwt>`，删除浏览器带来的 authorization，且不转发 legacy cookie（两套凭据不混用）。

## 3. 38 个 API 覆盖清单

「不适用」= 该端点按契约保持公开或不属于租户体系；其余均已接入。

| # | 端点 | 处理 | 跨租户 |
|---|---|---|---|
| 1 | `GET /api/health` | 公开；新增 `tenantAuth: { mode, keyId, issuer, audience }`（不含密钥） | — |
| 2 | `GET /api/materials` | 公开不变 | — |
| 3 | `POST /api/auth/send-code` | 不适用：保持公开，服务小程序/legacy 路径；不签发租户 JWT | — |
| 4 | `POST /api/auth/login` | 不适用：legacy 会话；required 模式下 legacy 会话不能访问租户接口 | — |
| 5 | `GET /api/auth/me` | 不适用：仅 legacy 会话 | — |
| 6 | `POST /api/auth/logout` | 不适用：公开幂等 | — |
| 7 | `POST /api/auth/wechat-login` | 不适用：微信登录独立产品路径 | — |
| 8 | `POST /api/uploads` | 需 JWT；写 `data/files/tenants/<tenantId>/uploads/`，返回带租户前缀 URL | — |
| 9 | `GET /api/files/*` | 租户前缀 `tenants/<id>/…` 必须凭据一致；`public/` 公开；租户凭据读不到旧 `uploads/`；禁止 `..` | 404 |
| 10 | `POST /api/assets/upload` | 需 JWT；记录写 `tenantId`；文件写 `tenants/<id>/assets/` | — |
| 11 | `GET /api/assets` | 先按 `tenantId` 过滤再分页/搜索 | 只返回本租户 |
| 12 | `PATCH /api/assets/:id` | 校验 `tenantId` | 404 |
| 13 | `POST /api/assets/:id/trash` | 校验 `tenantId` | 404 |
| 14 | `POST /api/assets/:id/restore` | 校验 `tenantId` | 404 |
| 15 | `DELETE /api/assets/:id` | 校验 `tenantId`；仍要求先入回收站 | 404 |
| 16 | `POST /api/assets/folders` | 记录 `tenantId`；`parentId` 必须同租户 | 404 |
| 17 | `GET /api/assets/folders` | 按 `tenantId` 过滤 | 只返回本租户 |
| 18 | `PATCH /api/assets/folders/:id` | 校验租户；父目录必须同租户；成环 409 | 404 |
| 19 | `DELETE /api/assets/folders/:id` | 校验租户；非空 409 | 404 |
| 20 | `POST /api/plans/parse` | required 模式要求 JWT；每租户限流（`TENANT_RATE_LIMIT_RPM`）；不写库 | 401 |
| 21 | `POST /api/projects` | `tenantId` **只**取自 JWT `sub`；忽略 body 的 `userId`/`workspaceId` | — |
| 22 | `GET /api/projects` | 先按 `tenantId` 过滤；分页 `total` 同步 | 只返回本租户 |
| 23 | `GET /api/projects/:id` | 校验租户 | 404 `project_not_found` |
| 24 | `PATCH /api/projects/:id` | 校验租户；只读字段仍 400 | 404 |
| 25 | `POST /api/projects/:id/archive` | 校验租户；幂等 | 404 |
| 26 | `POST /api/projects/:id/unarchive` | 校验租户；幂等 | 404 |
| 27 | `DELETE /api/projects/:id` | 校验租户；级联删除物料行 | 404 |
| 28 | `POST /api/projects/:id/duplicate` | 新项目 `tenantId` = 当前租户；新 id | 404 |
| 29 | `POST /api/projects/:id/adopt` | 租户可认领 `tenant_id IS NULL OR 'legacy'` 的项目；写当前租户；`userId` 允许为空 | 409 `project_owned` |
| 30 | `POST /api/projects/:id/materials/suggest` | required 模式要求 JWT；每租户限流；不写库 | 404/401 |
| 31 | `POST /api/projects/:id/materials` | 经 `loadProject` 校验租户；原子校验保留 | 404 |
| 32 | `PATCH /api/projects/:id/materials/:rowId` | 校验租户 + 行归属 | 404 |
| 33 | `DELETE /api/projects/:id/materials/:rowId` | 校验租户 + 行归属 | 404 |
| 34 | `GET /api/templates` | 种子公开；用户模板按 `tenantId` 过滤 | 只返回种子 + 本租户 |
| 35 | `GET /api/templates/:id` | 种子可读；用户模板校验租户 | 404 `template_not_found` |
| 36 | `POST /api/templates` | 写 `tenantId`；忽略 body 的 `userId` | — |
| 37 | `POST /api/templates/:id/fill` | 种子可读；用户模板校验租户；仍不写库不扣费 | 404 |
| 38 | `DELETE /api/templates/:id` | 种子 403；用户模板校验租户 | 404 |

### 清单之外的实际路由（同样处理）

| 端点 | 处理 |
|---|---|
| `GET /api/workspace/overview` | 增加 `tenantId` 过滤（否则聚合会跨租户） |
| `POST /api/assets/:id/share` | 团队空间属于 legacy 登录体系；租户实例无 legacy 用户 → 401（不伪造成功） |
| `/api/workspaces*`（团队协作） | required 模式先过租户 JWT，再由路由要求 legacy 会话 → 401。**已知缺口**：per-user 实例里团队空间不可用；是否在 M5 后续把 workspace 绑到 tenantId 待项目方决定 |
| 已退役的生图/任务路由 | 仍为 404，未重新挂载 |

## 4. 数据模型与迁移

- `projects` / `templates`：新增 `tenant_id` 列（`migrations/011_tenants.sql`，forward-only）。
- `assets` / `asset_folders`：JSONB 记录新增 `tenantId`，并加 STORED 生成列 + 索引。
- JSONL store 同样支持：旧记录无 `tenantId` → 视为 legacy，租户凭据不可见。
- 回填按契约 §7.1：`projects.tenant_id = COALESCE(user_id,'legacy')`；`templates` 用户行取 `user_id`；assets 取 `ownerUserId`。
- `user_id` / `ownerUserId` 保留仅作回溯与 legacy 路径，不再作为租户隔离依据。

> **注意**：本机没有测试数据库，PostgreSQL 路径的用例被跳过（8 个 skipped）。SQL 已按契约实现并通过编译，但**尚未在有库环境实测**；`011_tenants.sql` 的生成列回填顺序按契约「先加列、再更新 record」编写。建议 M6/CI 配 `YX_TEST_DATABASE_URL` 后补跑。

## 5. 验证记录

```bash
cd study-mock/server
npm test          # 108 tests, 100 pass, 0 fail, 8 skipped
npx tsc --noEmit  # 0

cd plugins/study-material-design
npx tsc --noEmit  # 0
npm run build     # 0

node study-mock/scripts/m5-tenant-e2e.mjs   # M5 E2E PASS
```

新增用例：

- `study-mock/server/test/tenant-auth.test.mjs`（required 模式，11 例）：缺凭据/过期/坏签名/alg none/HS512/iss/aud/scope/跨租户项目与模板与素材与文件/文件夹父子/认领/多 Authorization 头/legacy token 拒绝。
- `study-mock/server/test/tenant-optional.test.mjs`（optional 模式，3 例）：无凭据旧行为、带 JWT 隔离、坏 JWT 不回落。
- `study-mock/scripts/m5-tenant-e2e.mjs`：Spawner 同构 mock 签发 → `StudyApi` 携带 → 后端校验；覆盖通过（创建/读取/列表）与拒绝（跨租户 404、坏签名/过期/无凭据 401），并断言租户模式请求头覆盖浏览器授权且不转发 cookie。

## 6. 已知边界 / 待办

1. **JWT 24h TTL**：实例连续运行超过 24h 会 401；依赖 M3 每日重建或后续刷新端点（契约 §3.3 TB-2）。
2. **团队空间**：tenant 实例内不可用（见 §3 表外说明）；若产品需要，M5 后续需给 workspaces 增 `tenant_id` 并改造成员模型。
3. **旧文件迁移**：按契约租户读不到旧 `uploads/`；迁移脚本未做（TB-5）。
4. **每租户限流**为进程内内存实现，多副本部署时需上移网关（配置项已留）。
5. **PostgreSQL 路径未实测**（无测试库），见 §4 提示。
6. 插件 `cordis.patch.yml` 仍把 `studyApiBase` 写死 127.0.0.1:8896；部署 profile `study-lite` 已用 `YX_STUDY_API_BASE` 覆盖，本次未改 bundle 层默认值。

## 7. 变更文件

- 后端：`study-mock/server/src/tenant/auth.ts`（新）、`src/config.ts`、`src/app.ts`、`src/index.ts`（启动日志输出租户模式，不打印密钥）、`src/projects/{store,index}.ts`、`src/templates/{model,store,routes,seed}.ts`、`src/assets/{store,routes}.ts`、`src/workspace/overview.ts`、`migrations/011_tenants.sql`（新）
- 测试：`test/tenant-auth.test.mjs`（新）、`test/tenant-optional.test.mjs`（新）、`test/migrations.test.mjs`
- 插件：`src/study-api.ts`、`src/index.ts`、`src/tenant-headers.ts`（新）
- 部署镜像：`deploy/images/harness/entrypoint.mjs`——已存在的 `YX_TENANT_TOKEN` → 0400 文件写入前补 `mkdirSync(dirname, {recursive:true, mode:0o700})`，避免 `/data/tenant` 不存在时启动崩溃；不打印凭据值
- 脚本/文档：`study-mock/scripts/m5-tenant-e2e.mjs`（新）、`study-mock/server/API.md`、本报告
