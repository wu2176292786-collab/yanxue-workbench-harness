# P15 团队协作 v1 · 后端 API 契约

> 面向并行前端 worker。所有示例来自 2026-12-03 本地 8896 实测（`AUTH_DEV_MODE=true`，`AUTH_REQUIRED=false`）。
> 后端实现：`study-mock/server/src/workspaces/`；迁移：`study-mock/server/migrations/010_workspaces.sql`。
> 设计依据：`docs/reports/COLLAB-ENTERPRISE-REFS.md` §5.2；未复制任何参考仓库代码。

## 0. 通用约定

- Base：`/api`（前端经 harness 代理走 `/study/api/...`）。
- 认证：`Authorization: Bearer <token>`。工作空间相关端点**即使 `AUTH_REQUIRED=false` 也要求登录**，未登录返回 `401 auth_required`。
- 匿名归属：每个浏览器可带 `x-anon-key: <8..128 字符>`；匿名创建的项目/素材/模板会记录该 key，登录时在 `POST /api/auth/login` body 里回传 `anonKey` 即被收进个人空间。
- 错误体统一：`{ "error": "<code>", "message": "<中文说明>" }`。
- 跨空间不泄露存在性：非成员访问空间、成员列表、空间素材、空间文件一律 **404**（不是 403）。成员但角色不足 → **403 `role_not_permitted`**。
- 角色与能力（服务端唯一事实源）：

| 角色 | 查看 | 新建/编辑项目、上传/共享素材 | 邀请/移除成员、改角色 | 改空间设置 | 删除空间 |
|---|---|---|---|---|---|
| owner | ✅ | ✅ | ✅ | ✅ | ✅ |
| admin | ✅ | ✅ | ✅ | ✅ | ❌ |
| editor | ✅ | ✅ | ❌ | ❌ | ❌ |
| viewer | ✅ | ❌ | ❌ | ❌ | ❌ |

- `workspaceId` 为 `null` 表示个人/历史数据（可见性沿用 `userId`）；`kind: "personal"` 的空间由服务端自动创建，不可邀请、不可删除；`origin=seed` 模板永远 `workspaceId: null`（官方公开）。

---

## 1. 登录与个人空间初始化

### `POST /api/auth/send-code`

请求：

```json
{ "phone": "13920000001" }
```

响应 `200`（`devMode` 时 `devCode` 仅用于本地联调；正式环境无此字段）：

```json
{
  "ok": true,
  "expiresInMinutes": 10,
  "devCode": "281367"
}
```

### `POST /api/auth/login`

请求（`anonKey` 可选；带上它才能把登录前的匿名数据认领进个人空间）：

```json
{
  "phone": "13920000001",
  "code": "281367",
  "name": "契约甲",
  "anonKey": "browser-4f6fba387b644cf7"
}
```

响应 `200`：

```json
{
  "token": "<64 位十六进制 Bearer token>",
  "user": {
    "id": "u_0cb9c620597240af",
    "phone": "13920000001",
    "name": "契约甲",
    "org": ""
  },
  "isNewUser": true,
  "personalWorkspace": {
    "id": "ws_4f6fba387b644cf7a3be",
    "created": true,
    "backfilled": { "projects": 0, "assets": 0, "templates": 0 },
    "adopted": { "projects": 0, "assets": 0, "templates": 0 }
  }
}
```

- `personalWorkspace` 仅在服务端配置了 workspace 存储时出现。
- `backfilled`：本次登录把该用户 `workspaceId=null` 的历史数据迁入个人空间的数量。
- `adopted`：本次登录按 `anonKey` 认领的匿名数据数量。

---

## 2. 工作空间

### `GET /api/workspaces`

我加入的空间（个人空间排最前，团队空间按更新时间倒序）。

响应 `200`：

```json
{
  "workspaces": [
    {
      "id": "ws_4f6fba387b644cf7a3be",
      "name": "契约甲的个人空间",
      "kind": "personal",
      "brandColor": null,
      "logoAssetId": null,
      "plan": "free",
      "role": "owner",
      "memberCount": 1,
      "invitedCount": 0,
      "assetCount": 0,
      "projectCount": 0,
      "templateCount": 0,
      "createdAt": 1796307577647,
      "updatedAt": 1796307577647,
      "permissions": {
        "canWrite": true,
        "canManageMembers": true,
        "canManageSettings": true,
        "canDeleteWorkspace": true
      }
    },
    {
      "id": "ws_063fa83349b5486ba1b5",
      "name": "契约演示团队",
      "kind": "team",
      "role": "editor",
      "memberCount": 2,
      "invitedCount": 1,
      "assetCount": 3,
      "projectCount": 2,
      "templateCount": 0,
      "brandColor": "#A8C5EE",
      "logoAssetId": null,
      "plan": "free",
      "createdAt": 1796307577650,
      "updatedAt": 1796307577650,
      "permissions": {
        "canWrite": true,
        "canManageMembers": false,
        "canManageSettings": false,
        "canDeleteWorkspace": false
      }
    }
  ]
}
```

`invitedCount` 是**待接受邀请数**，不是成员数。

### `POST /api/workspaces`

创建**团队**空间；创建者自动成为 owner。个人空间不能通过此接口创建。

请求：

```json
{ "name": "契约演示团队", "brandColor": "#A8C5EE" }
```

`brandColor` 可选，必须 `#RRGGBB`。`name` 1–40 字。

响应 `201`：

```json
{
  "workspace": {
    "id": "ws_063fa83349b5486ba1b5",
    "name": "契约演示团队",
    "kind": "team",
    "brandColor": null,
    "logoAssetId": null,
    "plan": "free",
    "role": "owner",
    "memberCount": 1,
    "invitedCount": 0,
    "assetCount": 0,
    "projectCount": 0,
    "templateCount": 0,
    "createdAt": 1796307577650,
    "updatedAt": 1796307577650,
    "permissions": {
      "canWrite": true,
      "canManageMembers": true,
      "canManageSettings": true,
      "canDeleteWorkspace": true
    }
  },
  "member": {
    "userId": "u_0cb9c620597240af",
    "name": "契约甲",
    "phone": "139****0001",
    "role": "owner",
    "status": "active",
    "joinedAt": 1796307577650,
    "isMe": true
  }
}
```

### `GET /api/workspaces/:id`

响应 `200`（非成员 `404 workspace_not_found`）：

```json
{
  "workspace": { "id": "ws_063fa83349b5486ba1b5", "name": "契约演示团队", "kind": "team", "role": "owner", "memberCount": 2, "invitedCount": 0, "assetCount": 0, "projectCount": 0, "templateCount": 0, "brandColor": null, "logoAssetId": null, "plan": "free", "createdAt": 1796307577650, "updatedAt": 1796307577650, "permissions": { "canWrite": true, "canManageMembers": true, "canManageSettings": true, "canDeleteWorkspace": true } },
  "member": { "userId": "u_0cb9c620597240af", "name": "契约甲", "phone": "139****0001", "role": "owner", "status": "active", "joinedAt": 1796307577650, "isMe": true }
}
```

### `PATCH /api/workspaces/:id`

需 `manageSettings`（owner/admin）。请求可含 `name` 和/或 `brandColor`：

```json
{ "name": "契约演示团队·改名" }
```

响应 `200`：

```json
{
  "workspace": {
    "id": "ws_063fa83349b5486ba1b5",
    "name": "契约演示团队·改名",
    "kind": "team",
    "brandColor": null,
    "logoAssetId": null,
    "plan": "free",
    "role": "owner",
    "memberCount": 2,
    "invitedCount": 0,
    "assetCount": 1,
    "projectCount": 0,
    "templateCount": 0,
    "createdAt": 1796307577650,
    "updatedAt": 1796307577663,
    "permissions": { "canWrite": true, "canManageMembers": true, "canManageSettings": true, "canDeleteWorkspace": true }
  }
}
```

### `DELETE /api/workspaces/:id`

仅 owner。个人空间 → `409 personal_workspace_protected`。

响应 `200`：

```json
{ "ok": true, "deleted": "ws_063fa83349b5486ba1b5" }
```

---

## 3. 成员

### `GET /api/workspaces/:id/members`

任意 active 成员可读。`pendingInvites` 以 `invites` 单独返回（手机号**不脱敏**，仅成员可见）。

响应 `200`：

```json
{
  "members": [
    {
      "userId": "u_0cb9c620597240af",
      "name": "契约甲",
      "phone": "139****0001",
      "role": "owner",
      "status": "active",
      "joinedAt": 1796307577650,
      "isMe": true
    },
    {
      "userId": "u_2de92f9d323c4a23",
      "name": "契约乙",
      "phone": "139****0002",
      "role": "editor",
      "status": "active",
      "joinedAt": 1796307577656,
      "isMe": false
    }
  ],
  "invites": [
    {
      "id": "wsi_7f1a0359fda640eab7",
      "phone": "13920000003",
      "role": "viewer",
      "invitedBy": "u_0cb9c620597240af",
      "expiresAt": 1796912377652,
      "createdAt": 1796307577652
    }
  ]
}
```

- 成员手机号统一脱敏为 `139****0001`；邀请记录保留完整手机号（管理员需要核对）。

### `POST /api/workspaces/:id/invites`

需 `manageMembers`。邀请对象必须是**团队空间**（个人空间 → `409 personal_workspace_not_shareable`）。

请求：

```json
{ "phone": "13920000002", "role": "editor" }
```

`role` ∈ `admin | editor | viewer`。**只有 owner 可以邀请 admin**；admin 邀请 admin → `403 role_not_permitted`。

响应 `201`（`token` 只在创建时返回一次，服务端只存 SHA-256）：

```json
{
  "invite": {
    "id": "wsi_7f1a0359fda640eab7",
    "workspaceId": "ws_063fa83349b5486ba1b5",
    "phone": "13920000002",
    "role": "editor",
    "expiresAt": 1796912377652
  },
  "token": "<48 位十六进制一次性邀请码>",
  "invitedBy": "u_0cb9c620597240af"
}
```

限制：同一空间同一手机号已有待接受邀请 → `409 invite_exists`；邀请人 1 小时内 ≥20 次 → `429 invite_rate_limited`；手机号格式错 → `400 invalid_phone`。邀请 7 天有效。

### `PATCH /api/workspaces/:id/members/:userId`

需 `manageMembers`。修改角色：

```json
{ "role": "viewer" }
```

`role` ∈ `admin | editor | viewer`。限制：不能改 owner（`409 cannot_change_owner`）、不能改自己（`409 cannot_change_own_role`）、admin 不能管理 admin（`403 role_not_permitted`）。

响应 `200`：

```json
{
  "member": {
    "userId": "u_2de92f9d323c4a23",
    "name": "契约乙",
    "phone": "139****0002",
    "role": "viewer",
    "status": "active",
    "joinedAt": 1796307577656,
    "isMe": false
  }
}
```

### `DELETE /api/workspaces/:id/members/:userId`

需 `manageMembers`（可以移除自己）；owner 不可移除（`409 cannot_remove_owner`）；admin 不能移除其他 admin（`403 role_not_permitted`）。

响应 `200`：

```json
{ "ok": true, "removed": "u_2de92f9d323c4a23" }
```

---

## 4. 我的邀请（被邀请人视角）

### `GET /api/workspaces/invites`

按当前登录手机号返回待接受邀请；账号无手机号 → `403 phone_required`。

响应 `200`：

```json
{
  "invites": [
    {
      "id": "wsi_7f1a0359fda640eab7",
      "workspaceId": "ws_063fa83349b5486ba1b5",
      "workspaceName": "契约演示团队",
      "role": "editor",
      "invitedBy": "u_0cb9c620597240af",
      "expiresAt": 1796912377652
    }
  ]
}
```

### `POST /api/workspaces/invites/:token/accept`

`:token` 可以是**一次性 token**（48 hex）或**邀请 id**（`wsi_...`，供登录后从待接受列表直接接受）。必须是被邀请手机号本人（否则 `403 invite_phone_mismatch`）；已使用/过期 → `404 invite_not_found`；重复接受（已是 active 成员）幂等返回 `alreadyMember: true`。

请求体：`{}`。

响应 `200`：

```json
{
  "workspace": {
    "id": "ws_063fa83349b5486ba1b5",
    "name": "契约演示团队",
    "kind": "team",
    "brandColor": null,
    "logoAssetId": null,
    "plan": "free",
    "role": "editor",
    "memberCount": 2,
    "invitedCount": 0,
    "assetCount": 0,
    "projectCount": 0,
    "templateCount": 0,
    "createdAt": 1796307577650,
    "updatedAt": 1796307577650,
    "permissions": {
      "canWrite": true,
      "canManageMembers": false,
      "canManageSettings": false,
      "canDeleteWorkspace": false
    }
  },
  "member": {
    "userId": "u_2de92f9d323c4a23",
    "name": "契约乙",
    "phone": "139****0002",
    "role": "editor",
    "status": "active",
    "joinedAt": 1796307577656,
    "isMe": true
  },
  "alreadyMember": false
}
```

---

## 5. 素材：团队库与共享

### `GET /api/assets?workspaceId=<id>`

行为：

- **不带 `workspaceId`**：返回「个人素材 + 我所在团队空间的共享素材」（个人 `workspaceId:null`，团队素材带 `workspaceId`）。
- **带 `workspaceId`**：只返回该空间的素材；该空间不属于我 → `404 workspace_not_found`。
- 匿名/未登录请求永远看不到团队素材（即使 `AUTH_REQUIRED=false`）。

响应 `200`：

```json
{
  "assets": [
    {
      "id": "a_a7b75099-56b2-422a-8edf-a4e3e2e8132b",
      "kind": "upload",
      "filename": "契约素材.png",
      "contentType": "image/png",
      "size": 68,
      "width": 1,
      "height": 1,
      "tags": [],
      "folderId": null,
      "ownerUserId": "u_0cb9c620597240af",
      "workspaceId": "ws_063fa83349b5486ba1b5",
      "anonKey": null,
      "createdAt": "2026-12-03T14:19:37.659Z",
      "updatedAt": "2026-12-03T14:19:37.660Z",
      "trashedAt": null,
      "url": "/api/files/uploads-assets/a_a7b75099-56b2-422a-8edf-a4e3e2e8132b.png"
    }
  ],
  "total": 1
}
```

新增字段：`workspaceId: string|null`、`anonKey: string|null`（前端只读，用于徽标判断 `workspaceId !== null` 即「团队」）。

### `POST /api/assets/:id/share`

把单个素材共享到团队库；`workspaceId: null` 表示收回个人空间。

请求（共享）：

```json
{ "workspaceId": "ws_063fa83349b5486ba1b5" }
```

请求（收回个人）：

```json
{ "workspaceId": null }
```

权限：素材当前归属的 owner / 团队空间 editor+；目标空间必须是我可写的团队空间（viewer → `403 role_not_permitted`；个人空间 → `409 personal_workspace_not_shareable`；非成员 → `404 workspace_not_found`）。

响应 `200`：

```json
{
  "asset": {
    "id": "a_a7b75099-56b2-422a-8edf-a4e3e2e8132b",
    "kind": "upload",
    "filename": "契约素材.png",
    "contentType": "image/png",
    "size": 68,
    "width": 1,
    "height": 1,
    "tags": [],
    "folderId": null,
    "ownerUserId": "u_0cb9c620597240af",
    "workspaceId": "ws_063fa83349b5486ba1b5",
    "anonKey": null,
    "createdAt": "2026-12-03T14:19:37.659Z",
    "updatedAt": "2026-12-03T14:19:37.660Z",
    "trashedAt": null,
    "url": "/api/files/uploads-assets/a_a7b75099-56b2-422a-8edf-a4e3e2e8132b.png"
  },
  "sharedTo": { "id": "ws_063fa83349b5486ba1b5", "name": "契约演示团队" }
}
```

收回个人时 `sharedTo` 为 `null`。共享后 `folderId` 会被清空（文件夹是个人容器，不跟着进团队）。

### 素材文件读取 `GET /api/files/uploads-assets/:assetId.png`

- 团队素材只对空间成员可读；非成员 `404 asset_not_found`。
- **前端注意**：`<img>` 无法设置 Authorization。若前端经 harness 代理访问，代理需把登录凭证（`Authorization` 或同站 cookie `study_token`）转发给数据后端；否则团队素材图片会 404（API 列表仍正常）。

---

## 6. 项目归属扩展（前端可选用）

- `POST /api/projects` body 可加 `"workspaceId": "ws_..."`（我需在该空间有写权限；否则 `404 workspace_not_found` / `403 role_not_permitted`）。响应里的 project 新增 `workspaceId`、`anonKey`。
- `GET /api/projects` 现在返回「我的项目 + 我所在团队空间的项目」，每项带 `workspaceId`。
- 团队项目：viewer 读 200，写操作 403；非成员读/写均 404。
- `POST /api/projects/:id/adopt` 不能认领团队项目（`409 project_owned`）。

---

## 7. 错误码速查（本模块新增）

| HTTP | error | 触发 |
|---|---|---|
| 401 | `auth_required` | 未登录访问工作空间/共享 |
| 403 | `role_not_permitted` | 成员角色不足 |
| 403 | `invite_phone_mismatch` | 接受邀请的手机号与登录账号不一致 |
| 403 | `phone_required` | 账号无手机号，无法使用手机号邀请 |
| 404 | `workspace_not_found` | 空间不存在 / 非成员（不泄露存在性） |
| 404 | `invite_not_found` | 邀请码无效、已用或过期 |
| 404 | `member_not_found` | 目标成员不存在 |
| 409 | `personal_workspace_not_shareable` | 对个人空间发起邀请/共享 |
| 409 | `invite_exists` | 同一手机号已有待接受邀请 |
| 409 | `cannot_change_owner` / `cannot_change_own_role` / `cannot_remove_owner` | 成员管理保护 |
| 409 | `personal_workspace_protected` | 删除个人空间 |
| 409 | `project_owned` | 认领团队项目 |
| 429 | `invite_rate_limited` | 邀请人 1 小时内超过 20 次 |
| 503 | `workspace_store_unavailable` | 服务端未配置 workspace 存储 |

---

## 8. 状态码与幂等约定

- 创建成功 `201`：创建空间、创建邀请。
- 其余成功 `200`。
- 删除成功 `200 { ok: true }`。
- 重复接受邀请、重复归档等保持幂等；重复邀请同一手机号 → 409（不做静默复用）。
- 所有写操作返回完整对象（workspace/member/asset），便于前端乐观更新。
