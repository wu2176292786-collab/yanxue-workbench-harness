# 契约 3/3：用户实例 ↔ 研学后端

> 版本：v0.2（SPIKE 核对后，待评审）｜状态：待评审（TASK-0.2 评审方：Devin）｜日期：2026-12-03
> 契约所有者：TASK-0.2｜实现方：TASK-5.1（study-mock 租户隔离）、TASK-5.2（插件携带凭据）；消费方：M5、M6
> 依据：`DEPLOY-PLAN.md` §2.3/§5.2；`study-mock/server` 源码与 `API.md`；`plugins/study-material-design` 源码；TBD-6（继续用 mock 后端，已确认）；SPIKE-02/04 报告（核对结论：不影响本契约方案）
> 规范用语：**必须**（MUST）、**应当**（SHOULD）、**可以**（MAY）。
> 评审配套材料：[REVIEW-NOTES.md](REVIEW-NOTES.md)（给主控 Devin 的决策清单）。

---

## 1. 范围与信任边界

本契约规定：Spawner 如何为实例签发租户凭据，实例内研学插件如何携带它，研学后端如何校验并按租户隔离数据。

```
Spawner ──签发 JWT──▶ 实例环境变量 ──插件读取并附加──▶ study-backend ──校验并隔离──▶ 数据（PostgreSQL/JSONL + 文件）
```

| 角色 | 持有 | 不得持有 |
|---|---|---|
| Spawner | JWT 签名密钥（`TENANT_TOKEN_SECRET`）、用户↔租户映射 | 研学后端数据库凭据（不需要） |
| 实例/插件 | 本租户 JWT（`YX_TENANT_TOKEN`） | 签名密钥、其他租户 JWT |
| 研学后端 | 验签密钥、租户数据 | 用户密码、模型密钥 |

**核心原则**

1. 后端**只认** Spawner 签发的凭据，**不信任**容器自报的 `tenantId`、`userId`、请求头或 body 字段（`DEPLOY-PLAN.md` §2.3）。
2. 跨租户访问统一返回 **404**，不泄露资源是否存在（沿用现有 `project_not_found` / `template_not_found` / `asset_not_found` 语义）。
3. 凭据只放在 HTTP 头；**禁止**放 URL query（会进日志/Referer）。
4. 后端不得把凭据、手机号、身份证号写入日志。

> **〔SPIKE-02 回填〕两套认证不要混用。** SPIKE-02 验证的是 Harness 自身的 launch token + HMAC 签名 Cookie（浏览器 ↔ 实例），与本文的租户 JWT（实例 ↔ 研学后端）完全独立：
>
> - Harness token/Cookie 由 Spawner 持有，浏览器不接触（契约 1 §8）；
> - 租户 JWT 由实例内插件放入 `Authorization: Bearer`，只发给研学后端；
> - 不得把 Harness Cookie 当租户凭据，也不得把租户 JWT 交给 Harness 登录流程。
>
> SPIKE-04 只涉及模型网关，对本契约无影响。三份 spike/调研材料核对后，本契约的 JWT HS256 方案与 38 个端点清单均无需修改。

---

## 2. 凭据方案结论

### 2.1 结论：**JWT（JWS Compact，HS256）**

采用 **JWT + HMAC-SHA256（HS256）**，而不是自定义 HMAC 字符串。

### 2.2 理由

| 考量 | JWT（HS256） | 自定义 HMAC 字符串 |
|---|---|---|
| 密码学原语 | 仍是 HMAC-SHA256，无额外依赖 | 同样是 HMAC-SHA256 |
| 标准声明 | `iss`/`aud`/`sub`/`iat`/`nbf`/`exp`/`jti` 有标准语义，库直接校验 | 需要自己定义并实现时间/受众校验，易漏 |
| 解析安全性 | 成熟库处理 base64url、JSON、签名比较；可强制 `algorithms: ['HS256']` | 自写分隔符解析，易出现边界/注入问题 |
| 可测试性 | 可用标准工具生成/解码测试向量 | 需自建工具 |
| 互操作 | 未来其他服务（管理页、审计）可直接验证 | 私有格式，需共享实现 |
| 体积 | 略大（~200–400B） | 更小 |
| 密钥模型 | 对称密钥；后端可伪造任意租户 | 同样对称 |

**为什么不是非对称（RS256/EdDSA）**：Spawner 与研学后端同属项目方、同一信任域、同机部署；引入公私钥分发与轮换只会增加运维面。若未来研学后端交给第三方托管，再迁移到 EdDSA（`EdDSA` + `kid`），届时只需换验签实现，claims 不变。

**为什么不是纯 HMAC 字符串**：本部署的失败代价是「越权读其他研学的项目/素材」，属于高影响；JWT 的标准校验能显著降低自实现漏洞（尤其是 `exp`/`aud` 漏检、签名比较非恒定时间）。两者密码学强度相同，差异在工程正确性。

### 2.3 强制安全约束

1. 验签时**必须**固定 `algorithms: ['HS256']`，拒绝 `none`、`HS512`、`RS256` 等任何其他算法。
2. **必须**校验 `iss`、`aud`、`exp`、`nbf`；允许时钟偏移 ≤60s。
3. **必须**使用恒定时间比较（库默认）。
4. 密钥长度 ≥32 字节随机值；通过 Docker secret/环境变量注入，不入库、不入日志。
5. 支持密钥轮换：`TENANT_TOKEN_SECRET`（当前）+ `TENANT_TOKEN_SECRET_PREVIOUS`（上一把，可选），重叠期 ≥ 最长 TTL。
6. 不接受 URL query、Cookie、body 中的凭据；只接受 `Authorization` 头。
7. 一个请求出现多个 `Authorization` 头或非 `Bearer` 方案 → 401。

---

## 3. 凭据格式

### 3.1 携带方式

```http
Authorization: Bearer <jwt>
```

- 实例内插件对所有发往研学后端的请求附加该头。
- 请求体/查询参数中的 `tenantId`、`userId` 一律忽略（不参与鉴权）。
- 不接受 `?token=`；若出现，后端**应当**忽略并继续按头鉴权。

### 3.2 Claims

| Claim | 必填 | 值/示例 | 说明 |
|---|---|---|---|
| `iss` | 是 | `yanxue-spawner` | 固定签发者 |
| `aud` | 是 | `yanxue-study-backend` | 固定受众；不匹配即拒绝 |
| `sub` | 是 | `t_<16位十六进制>` | **tenantId**，数据隔离唯一依据 |
| `iat` | 是 | Unix 秒 | 签发时间 |
| `nbf` | 是 | Unix 秒 | 生效时间，通常等于 `iat` |
| `exp` | 是 | Unix 秒 | 过期时间；默认 `iat + 86400`（24h） |
| `jti` | 是 | `tk_<随机>` | 唯一 ID；用于审计与可选的吊销名单 |
| `inst` | 是 | `inst_7f3a…` | 绑定实例 ID；便于排障，不用于授权 |
| `scope` | 是 | `study:read study:write` | 权限范围；读接口需 `study:read`，写接口需 `study:write` |
| `ver` | 否 | `1` | claims 版本，便于未来演进 |

**Header**

```json
{ "alg": "HS256", "typ": "JWT", "kid": "2026-12-a" }
```

- `kid` 用于密钥轮换；后端按 `kid` 选择当前或上一把密钥。

### 3.3 生命周期

| 项目 | 约定 |
|---|---|
| 签发时机 | 实例创建/启动时；预热实例分配给租户后**必须重新签发** |
| TTL | 默认 24h，沿用 `YX_TENANT_TOKEN_TTL_SECONDS`，每份凭据均有独立的到期时间 |
| 刷新 | Spawner 每 30 秒检查，到期前 1 小时或半个 TTL（取较短者）续签。Spawner 重启后立即给已接管的实例续签 |
| 吊销 | 销毁实例时吊销虚拟密钥；JWT 依赖短 TTL 自然过期。若需立即吊销，可选 Redis `jti` 黑名单（M5 可选） |
| 时钟 | 以 Spawner 与后端时钟为准；允许 60s 偏移 |

仅向带 `yx.tenant-token-file=1` 标签、运行中的正式用户实例续签。续期和停启共用用户锁。核对活动账号、租户、实例 ID、当前容器 ID 及其标签后，Spawner 将新凭据通过标准输入送到容器内，由运行用户在 `/data/tenant/` 原子替换 `0400` 的 `token` 文件。网关虚拟密钥、页面连接和闲置时间保持不变。未绑定用户的预热池不签发租户凭据。

入口将首签写入文件后，业务进程通过 `YX_TENANT_TOKEN_FILE` 在请求时读当前值。不要在启动时缓存请求头。续期写入失败保留原文件，下轮重试。若故障超过剩余有效期，后端继续拒绝过期请求，续期恢复后下次请求自动使用新凭据。旧镜像需先通过 Spawner 停启滚动升级。

---

## 4. 校验规则与错误

### 4.1 校验流程（必须按序）

1. 取 `Authorization`；缺失 → `401 tenant_auth_required`。
2. 方案必须是 `Bearer`，且只出现一次 → 否则 `401 tenant_credential_invalid`。
3. 结构必须是三段 base64url → 否则 `401 tenant_credential_invalid`。
4. Header `alg` 必须是 `HS256`，`typ` 若存在必须是 `JWT` → 否则 `401 tenant_credential_invalid`。
5. 按 `kid` 选密钥验签 → 失败 `401 tenant_credential_invalid`。
6. 校验 `iss`、`aud` → 失败 `401 tenant_credential_invalid`。
7. 校验 `nbf ≤ now+60s`、`exp > now-60s` → 失败 `401 tenant_credential_expired`（`nbf` 未到也用该码，消息说明「尚未生效」）。
8. 校验 `scope` 含所需权限 → 否则 `403 tenant_scope_forbidden`。
9. 提取 `tenantId = sub`；后续所有数据访问只用它。

### 4.2 错误码（新增）

| `error` | HTTP | 场景 | 前端/插件处理 |
|---|---|---|---|
| `tenant_auth_required` | 401 | 缺凭据 | 提示会话失效；上报 Spawner |
| `tenant_credential_invalid` | 401 | 结构/算法/签名/iss/aud 错 | 同上，不重试 |
| `tenant_credential_expired` | 401 | `exp` 过期或 `nbf` 未到 | 检查 Spawner 续期日志与宿主机时钟，旧镜像通过 Spawner 滚动更新 |
| `tenant_scope_forbidden` | 403 | 权限范围不足 | 不重试；记录 |
| `tenant_rate_limited` | 429 | 后端级每租户限流（可选） | 按 `Retry-After` 重试 |
| `tenant_auth_not_configured` | 503 | 服务端未配置 `TENANT_TOKEN_SECRET` 却要求租户鉴权 | 运维错误；不重试 |

错误体沿用现有形状，并**可以**增加 `request_id` 与 `details`：

```json
{
  "error": "tenant_credential_expired",
  "message": "租户凭据已过期，请重新进入工作台",
  "request_id": "req_01J…",
  "details": { "expired_at": "2026-12-04T09:00:00+08:00" }
}
```

> 现有路由错误统一为 `{ error, message }`（`study-mock/server/src/app.ts` 的 `setErrorHandler`）。新增字段必须保持向后兼容：旧客户端忽略即可。

---

## 5. 凭据携带：插件改造要求（TASK-5.2）

### 5.1 现状（已核对源码）

| 位置 | 现状 | 问题 |
|---|---|---|
| `plugins/study-material-design/src/study-api.ts` | `StudyApi.call()` 只设置 `content-type`，不设置 `authorization` | 后端开启租户鉴权后全部 401 |
| `plugins/study-material-design/src/index.ts` 的 `/study` 前缀代理 | 只转发 `content-type`、`accept`，**不转发 `authorization`** | 页面直接访问 `/study/api/*` 时无凭据 |
| `StudyApi.file()` | 只 `fetch(path)`，无头 | `/api/files/*` 无法按租户鉴权 |

### 5.2 改造要求

1. `StudyApiConfig` 增加 `tenantToken?: string`；`call()`、`file()` 在有 token 时加 `authorization: Bearer <token>`。
2. `/study` 前缀代理在转发时**必须**注入 `Authorization`，并且：
   - **删除**浏览器带来的 `authorization`（避免用户伪造/覆盖）；
   - **不得**把 token 写进日志或错误消息；
   - 对 `/study/files/**` 同样注入。
3. token 来源：环境变量 `YX_TENANT_TOKEN` 或文件 `YX_TENANT_TOKEN_FILE`；两者都缺 → 插件启动时明确报错（不打印值）。
4. 若后端返回 401/403，插件应把 `error` 原样映射到前端，不要重试或伪装成功。
5. 不允许把 token 传给生图或模型网关。

### 5.3 反向代理链路

```
浏览器 → Spawner → 实例 Harness → 插件 /study 代理 → study-backend
                                   ↘ 插件工具 StudyApi → study-backend
```

- 浏览器始终不直连后端，也不持有租户 JWT。
- Spawner 的实例 Cookie 与租户 JWT 是两套凭据，不得混用。

---

## 6. study-mock 现有 API 清单与租户化改造要求

> 源码：`study-mock/server/src/app.ts`、`templates/routes.ts`、`assets/routes.ts`；契约：`study-mock/server/API.md`。
> 现状鉴权：`AUTH_REQUIRED=true` 时仅 `/api/projects/*`、`/api/plans/*` 强制 Bearer 会话；模板/素材自行按 `userId` 隔离；其余公开。
>
> 本清单以 `app.ts` 注册的基础接口为准，保留原编号并追加公共能力表。`API.md` 还列出 `/api/generate`、`/api/edits`、`/api/compose`、`/api/upscale`、`/api/library`、`/api/tasks*`、`/api/suites*`、`/api/prompt-preview`、`/api/router/preview` 等路由，但当前 `app.ts` 未注册（生图由 `dsh-image-gen` 走网关，不经 study-mock），不在本契约范围；若 M5 重新挂载，必须同样加租户校验。

### 6.1 公共与健康

| # | 方法与路径 | 现状 | 租户化要求 | 跨租户结果 |
|---|---|---|---|---|
| 1 | `GET /api/health` | 公开 | 保持公开；增加 `tenantAuth: { mode, keyId }`（不泄露密钥） | — |
| 2 | `GET /api/materials` | 公开 | 保持公开（物料目录是全局闭集） | — |
| 2a | `GET /api/image-capabilities` | 公开 | 仅限全局静态模型与画幅信息，不得包含租户、凭据或项目数据 | — |

### 6.2 认证（Spawner 体系之外）

| # | 方法与路径 | 现状 | 租户化要求 | 跨租户结果 |
|---|---|---|---|---|
| 3 | `POST /api/auth/send-code` | 公开；短信验证码 | 部署模式下**不**由实例调用；保留给小程序/其他客户端。若保留，必须与租户体系隔离，不能签发租户 JWT | — |
| 4 | `POST /api/auth/login` | 返回 legacy Bearer 会话 | 同上；`TENANT_AUTH_MODE=required` 时，legacy 会话不得访问租户接口 | — |
| 5 | `GET /api/auth/me` | 需 legacy 会话 | 同上 | — |
| 6 | `POST /api/auth/logout` | 公开（幂等） | 同上 | — |
| 7 | `POST /api/auth/wechat-login` | 微信登录 | 同上；不与租户 JWT 混用 | — |

> **决策建议**：部署模式下这两个登录体系并存会带来混淆。M5 必须明确：实例只走租户 JWT；legacy 会话仅服务小程序的独立产品路径。两者不得互相升级。

### 6.3 上传与文件

| # | 方法与路径 | 现状 | 租户化要求 | 跨租户结果 |
|---|---|---|---|---|
| 8 | `POST /api/uploads` | 公开；写 `data/files/uploads/` | 必须要求租户 JWT；文件写入 `data/files/tenants/<tenantId>/uploads/`；返回带租户前缀的 URL | — |
| 9 | `GET /api/files/*` | 公开；路径归一化后读文件 | 租户前缀路径必须验 JWT 且 `tenantId` 与路径一致；公共种子资源走 `/api/files/public/*`；禁止 `..` | 404 |
| 10 | `POST /api/assets/upload` | 自行按 `ownerUserId` 隔离 | 写 `<tenantId>`；记录增加 `tenantId`；要求 JWT | — |
| 11 | `GET /api/assets` | 按 `ownerUserId` | 按 `tenantId` 过滤 | 只返回本租户 |
| 12 | `PATCH /api/assets/:id` | 按 owner | 校验 `tenantId` | 404 |
| 13 | `POST /api/assets/:id/trash` | 按 owner | 校验 `tenantId` | 404 |
| 14 | `POST /api/assets/:id/restore` | 按 owner | 校验 `tenantId` | 404 |
| 15 | `DELETE /api/assets/:id` | 按 owner | 校验 `tenantId`；仅回收站可删 | 404 |
| 16 | `POST /api/assets/folders` | 按 owner | 记录 `tenantId`；`parentId` 必须同租户 | 404 |
| 17 | `GET /api/assets/folders` | 按 owner | 按 `tenantId` 过滤 | 只返回本租户 |
| 18 | `PATCH /api/assets/folders/:id` | 按 owner；成环 409 | 校验 `tenantId`；父目录必须同租户 | 404 |
| 19 | `DELETE /api/assets/folders/:id` | 非空 409 | 校验 `tenantId` | 404 |

### 6.4 方案与项目

| # | 方法与路径 | 现状 | 租户化要求 | 跨租户结果 |
|---|---|---|---|---|
| 20 | `POST /api/plans/parse` | 需 legacy 会话（`AUTH_REQUIRED=true`） | 必须要求租户 JWT；每租户限流（解析会调 LLM，成本外溢）；不写库 | 401 |
| 21 | `POST /api/projects` | `userId` 取自会话 | `tenant_id` **只**取自 JWT `sub`；忽略 body 的 `userId`；写入 `tenant_id` | — |
| 22 | `GET /api/projects` | 按 `userId` 过滤 | 按 `tenant_id` 过滤 | 只返回本租户 |
| 23 | `GET /api/projects/:id` | 不可见 404 | 校验 `tenant_id` | 404 `project_not_found` |
| 24 | `PATCH /api/projects/:id` | 同上 | 校验 `tenant_id`；只读字段仍 400 | 404 |
| 25 | `POST /api/projects/:id/archive` | 同上 | 校验 `tenant_id`；幂等 | 404 |
| 26 | `POST /api/projects/:id/unarchive` | 同上 | 校验 `tenant_id`；幂等 | 404 |
| 27 | `DELETE /api/projects/:id` | 同上 | 校验 `tenant_id`；级联删除物料行 | 404 |
| 28 | `POST /api/projects/:id/duplicate` | 复制到当前用户 | 新项目 `tenant_id` = 当前租户；新 id | 404 |
| 29 | `POST /api/projects/:id/adopt` | 认领匿名项目 | 部署模式下：匿名/legacy 项目（`tenant_id IS NULL OR tenant_id = 'legacy'`）可被认领并写入当前 `tenant_id`；已被其他租户拥有 → 409 `project_owned` | 409 |
| 30 | `POST /api/projects/:id/materials/suggest` | 需 legacy 会话；调 LLM | 必须要求租户 JWT；每租户限流；不写库 | 404/401 |
| 31 | `POST /api/projects/:id/materials` | 校验物料行 | 校验 `tenant_id`；原子校验 | 404 |
| 32 | `PATCH /api/projects/:id/materials/:rowId` | 校验行归属项目 | 校验 `tenant_id` + 行归属 | 404 |
| 33 | `DELETE /api/projects/:id/materials/:rowId` | 同上 | 校验 `tenant_id` + 行归属 | 404 |

### 6.5 模板

| # | 方法与路径 | 现状 | 租户化要求 | 跨租户结果 |
|---|---|---|---|---|
| 34 | `GET /api/templates` | 种子公开；用户模板按 `userId` | 种子（`origin='seed'`）公开；用户模板按 `tenant_id` 过滤 | 只返回种子 + 本租户 |
| 35 | `GET /api/templates/:id` | 不可见 404 | 种子可读；用户模板校验 `tenant_id` | 404 `template_not_found` |
| 36 | `POST /api/templates` | 写入 `userId` | 写入 `tenant_id`；忽略 body 的 `userId` | — |
| 37 | `POST /api/templates/:id/fill` | 种子公开；用户模板按 `userId` | 种子可读；用户模板校验 `tenant_id`；仍不写库、不扣费 | 404 |
| 38 | `DELETE /api/templates/:id` | 种子 403；用户模板按 `userId` | 种子 403；用户模板校验 `tenant_id` | 404 |

### 6.6 汇总

- 受租户 JWT 保护的端点：除 `GET /api/health`、`GET /api/materials`、`GET /api/image-capabilities`、`GET /api/files/public/*`、认证端点外，**全部**。
- 跨租户一律 404（除 `adopt` 的 409）。
- 所有列表端点必须先按 `tenant_id` 过滤，再做分页/搜索；禁止先查全表再过滤。

---

## 7. 数据模型改造

### 7.1 迁移 `010_tenants.sql`（新增，forward-only）

```sql
-- 1) projects：新增 tenant_id，回填旧数据
ALTER TABLE projects ADD COLUMN IF NOT EXISTS tenant_id TEXT;
UPDATE projects SET tenant_id = COALESCE(user_id, 'legacy') WHERE tenant_id IS NULL;
CREATE INDEX IF NOT EXISTS idx_projects_tenant_created
  ON projects (tenant_id, created_at DESC);

-- 2) templates：种子 tenant_id 为 NULL（公开），用户模板归属租户
ALTER TABLE templates ADD COLUMN IF NOT EXISTS tenant_id TEXT;
UPDATE templates SET tenant_id = user_id WHERE origin = 'user' AND tenant_id IS NULL;
CREATE INDEX IF NOT EXISTS idx_templates_tenant
  ON templates (tenant_id) WHERE tenant_id IS NOT NULL;

-- 3) assets / asset_folders：记录是 JSONB，新增生成列
ALTER TABLE assets
  ADD COLUMN IF NOT EXISTS tenant_id TEXT
  GENERATED ALWAYS AS (record->>'tenantId') STORED;
-- 回填：把旧 ownerUserId 复制为 tenantId（更新 record 会重算生成列）
UPDATE assets
  SET record = record || jsonb_build_object('tenantId', record->>'ownerUserId')
  WHERE record->>'tenantId' IS NULL AND record->>'ownerUserId' IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_assets_tenant_created
  ON assets (tenant_id, (record->>'createdAt') DESC);

ALTER TABLE asset_folders
  ADD COLUMN IF NOT EXISTS tenant_id TEXT
  GENERATED ALWAYS AS (record->>'tenantId') STORED;
UPDATE asset_folders
  SET record = record || jsonb_build_object('tenantId', record->>'ownerUserId')
  WHERE record->>'tenantId' IS NULL AND record->>'ownerUserId' IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_asset_folders_tenant
  ON asset_folders (tenant_id);
```

> **注意**：`UPDATE` 会触发 PostgreSQL 重算 `STORED` 生成列；因此先加列、再回填 `record`，顺序不能反。回填后 `tenant_id` 才有值。

> `project_materials` 不单独加 `tenant_id`：通过 `project_id` 外键归属项目，查询必须先经项目校验（现有代码已是这个模式）。若未来需要独立查询，再加冗余列。

### 7.2 写入规则

| 表 | 写入 `tenant_id` 的来源 | 备注 |
|---|---|---|
| `projects` | JWT `sub` | body/query 的 `userId` 忽略 |
| `project_materials` | 继承项目 | 不直接写租户 |
| `templates`（user） | JWT `sub` | seed 保持 `NULL` |
| `assets` / `asset_folders` | JWT `sub`，写入 JSONB 的 `tenantId` | 生成列自动同步 |

### 7.3 兼容字段

- `projects.user_id`、`templates.user_id`、`assets.ownerUserId` 保留，用于：
  - 旧数据回溯；
  - 小程序 legacy 会话路径。
- **不再**作为租户隔离依据；新代码必须使用 `tenant_id`。
- 旧数据（`tenant_id = 'legacy'` 或 `NULL`）只能被 legacy 会话或 `adopt` 访问，租户 JWT 默认看不到。

### 7.4 JSONL 开发模式

`study-mock` 在无 `DATABASE_URL` 时使用 JSONL store（`src/index.ts`）。M5 必须让 JSONL store 同样支持 `tenantId`：

- 记录中增加 `tenantId` 字段；
- 列表过滤按 `tenantId`；
- 旧记录无 `tenantId` → 视为 `legacy`；
- 单元测试必须同时覆盖 PG 与 JSONL 两条路径（现有测试已按 store 抽象组织）。

---

## 8. 文件存储隔离

| 项目 | 现状 | 目标 |
|---|---|---|
| 上传目录 | `data/files/uploads/` | `data/files/tenants/<tenantId>/uploads/` |
| 素材文件 | 由 `assets` 记录 URL 指向 | URL 必须含租户前缀 |
| 种子/模板资源 | 公开 | `data/files/public/` 或现有种子路径，保持公开 |
| 读取 | `GET /api/files/*` 公开 | 租户前缀必须验 JWT + 路径 `tenantId` 与 claims 一致；公共前缀公开 |
| 旧文件 | 位于 `uploads/` | M5 可迁移到 `legacy/`；未迁移前仅 legacy 会话可读，租户 JWT 不可读 |
| COS 模式 | `storage/index.ts` 支持 COS | key 同样加租户前缀；签名 URL 绑定租户 |

**边界**

- 路径归一化后仍必须校验前缀（现有代码已用 `normalize` + `startsWith(FILES_DIR)`）。
- 禁止通过 `..`、编码绕过、符号链接跨租户读取。
- 删除租户时删除 `tenants/<tenantId>/` 整个前缀（TASK-3.6 联动）。

---

## 9. 鉴权模式与兼容

新增环境变量：

| 变量 | 默认 | 说明 |
|---|---|---|
| `TENANT_AUTH_MODE` | `off` | `off`（本地开发）/ `optional`（兼容期）/ `required`（部署） |
| `TENANT_TOKEN_SECRET` | 无 | HS256 密钥，≥32 字节；`required` 模式缺失 → 启动失败（fail fast） |
| `TENANT_TOKEN_SECRET_PREVIOUS` | 无 | 轮换期接受旧密钥 |
| `TENANT_TOKEN_ISSUER` | `yanxue-spawner` | |
| `TENANT_TOKEN_AUDIENCE` | `yanxue-study-backend` | |
| `TENANT_TOKEN_CLOCK_SKEW_SECONDS` | `60` | |
| `TENANT_RATE_LIMIT_RPM` | `60`（示例） | 后端级每租户限流，可选 |
| `PORT` | `8790`（代码默认） | **部署必须设为 `8896`**（`DEPLOY-PLAN.md` §2）；与契约 1 §6 的 `study-backend:8896` 一致 |
| `HOST` | `127.0.0.1`（代码默认） | **容器内部署必须设为 `0.0.0.0`**，否则实例容器无法访问；不得暴露到公网，只允许内网/实例网络 |

模式行为：

| 模式 | 行为 |
|---|---|
| `off` | 保持现有 `AUTH_REQUIRED` 语义；不校验 JWT；用于本地开发和现有单元测试 |
| `optional` | 有 JWT 则按租户隔离；无 JWT 回落到 legacy 会话/公开行为；用于灰度 |
| `required` | 所有受保护端点必须有有效 JWT；legacy Bearer 会话**不**接受；缺失密钥启动失败 |

> **测试兼容**：现有 `npm test` 不应因新增模式而失败。默认 `off`，CI 用 `required` 跑一组租户测试。

---

## 10. 边界情况

1. 无 `Authorization` → `401 tenant_auth_required`。
2. `Bearer` 后为空、含空格、多个头 → `401 tenant_credential_invalid`。
3. JWT 不是三段 → `401 tenant_credential_invalid`。
4. `alg: none` / `RS256` / `HS512` → 拒绝；不得回退到不验签。
5. 签名错误 → 401；**不得**把解析出的 claims 当可信。
6. `exp` 过期 / `nbf` 未到（超出 60s）→ `401 tenant_credential_expired`。
7. `iss`/`aud` 不匹配 → `401 tenant_credential_invalid`。
8. `scope` 缺读/写 → `403 tenant_scope_forbidden`。
9. A 的 JWT 访问 B 的项目/模板/素材/文件夹 → **404**。
10. A 的 JWT 列表接口：只返回 A 的数据；分页 `total` 也只统计 A。
11. A 复制/认领项目：新记录 `tenant_id = A`；不得继承 B。
12. A 的 JWT 试图认领 B 的项目 → `409 project_owned`。
13. 种子模板：所有租户可读；不能删除（403 `seed_template_readonly`）。
14. 素材文件夹 `parentId` 指向 B 的目录 → 404；不得创建跨租户父子关系。
15. 文件 URL 猜中 B 的路径 → 404；不得仅凭文件名放行。
16. body 里伪造 `tenantId`/`userId` → 忽略；若与路由资源冲突 → 以 JWT 为准。
17. 旧数据 `tenant_id = 'legacy'` 或 `NULL`：租户 JWT 默认看不到；legacy 会话可看；`adopt` 可认领（见 §6.4 第 29 行）。
18. 租户被删除：JWT 自然过期；数据卷/文件由 Spawner 删除；后端可提供管理员删除端点（见 §11）。
19. 服务端未配置密钥但 `TENANT_AUTH_MODE=required` → 启动失败，不降级为公开。
20. 时钟漂移：后端与 Spawner 误差 >60s 会导致合法 token 被拒；部署时启用 NTP。

---

## 11. 后端新增/建议端点（M5 可选）

| 端点 | 鉴权 | 用途 | 备注 |
|---|---|---|---|
| `DELETE /api/tenants/:tenantId` | 管理员密钥（非租户 JWT） | 用户删除时清空该租户项目/模板/素材/文件 | TASK-3.6 联动；必须写审计日志 |
| `GET /api/tenants/:tenantId/usage` | 管理员密钥 | 数据量/文件数统计 | 可选 |
| `GET /api/health` 扩展 | 公开 | 返回 `tenantAuth.mode`、`keyId` | 不泄露密钥 |

> 管理员密钥只允许 Spawner 持有，不得进入实例；端点必须只监听内网。

---

## 12. 验收要点（TASK-5.1 / 5.2）

| 编号 | 场景 | 期望 |
|---|---|---|
| B-1 | 无凭据访问 `/api/projects` | `401 tenant_auth_required` |
| B-2 | 过期凭据 | `401 tenant_credential_expired` |
| B-3 | 错误签名/算法 | `401 tenant_credential_invalid` |
| B-4 | A 的凭据读取 B 的项目 | `404 project_not_found` |
| B-5 | A 的凭据列表 | 只含 A 的项目；`total` 正确 |
| B-6 | A 的凭据复制 B 的项目 | 404 |
| B-7 | A 的凭据读 B 的用户模板 | 404 |
| B-8 | 种子模板 | 任意租户可读 |
| B-9 | A 的凭据读 B 的素材文件 | 404 |
| B-10 | 插件转发 | `/study/api/*` 与 `/study/files/*` 均带 `Authorization` |
| B-11 | 现有单元测试 | 全绿（`TENANT_AUTH_MODE=off`） |
| B-12 | PostgreSQL 与 JSONL | 两种 store 行为一致 |
| B-13 | 日志 | 不含 JWT、手机号、身份证号 |

---

## 13. 待验证 / 待定

| 编号 | 事项 | 依赖 | 负责人 |
|---|---|---|---|
| TB-1 | 密钥分发方式（Docker secret vs 环境变量）与轮换流程 | TASK-5.1 / M7 | Codex |
| TB-2 | 已实现运行中续期，见 §3.3 | TASK-3.3 / M5 | Codex |
| TB-3 | 管理员删除端点是否本期实现 | TASK-3.6 | Codex |
| TB-4 | legacy 短信/微信登录在部署中是否保留 | TBD-5 / TBD-6 | 项目方 |
| TB-5 | JSONL 旧数据迁移策略 | TASK-5.1 | Codex |
| TB-6 | 后端级每租户限流是否必要（网关已限流） | M5 | Codex |

---

## 14. 变更记录

| 版本 | 日期 | 变更 |
|---|---|---|
| v0.1 | 2026-12-03 | 初稿：JWT HS256 结论、claims、校验、插件改造、API 清单、DDL、文件隔离、边界情况 |
| v0.2 | 2026-12-03 | **SPIKE-02/04 核对回填**：补充「Harness launch token/HMAC Cookie 与租户 JWT 相互独立、不得混用」的边界说明；方案与端点清单经核对无实质变更 |
