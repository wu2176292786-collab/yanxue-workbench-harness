# 团队协作 / 企业空间：GitHub 开源参考调研

> 日期：2026-12-02
> 对象：研学设计工作台（DeepSeek Harness 壳）——模板中心 / 素材中心 / 研学项目 / 手册生成 / AI 生图已上线，导航里的「团队协作」「企业空间」仍是占位
> 目标用户：研学机构、团建公司（小团队到企业）
> 调研方式：GitHub REST API 读仓库元数据、目录树与关键文件；本地 `.reference/canvix` 直读。**未 clone 任何仓库，未使用 git，未修改主体仓库。**
> 许可证判断均基于仓库根 `LICENSE` / GitHub `license` 字段（star 数为调研时快照，仅作热度参考）。

---

## 0. 一页结论

1. **不要从零发明权限模型。** 设计工具类最贴合的是 **Penpot**（Team → Project → File + 邀请 + 评论 + 分享链接，MPL-2.0 可借鉴代码）；内容/文档类可看 **Outline**（集合/文档两级 ACL、分享页品牌化，但 BSL 只能参考设计）。
2. **多人协作的最小增量可以照抄 Canvix 的形状**：服务端事件日志 + 全局 seq + SSE 下行 + POST 上行 + 在线状态；评论用「归一化坐标 + elementId + 线程 + resolved」。Canvix 是 MIT，且就在本地 `.reference/canvix`。
3. **共享素材库最直接的数据模型来自 Immich**：个人 library / 共享 album（成员角色 Viewer/Editor/Owner）/ partner 个人对个人共享 / 公开 shared link。它和我们「素材中心（个人）→ 团队素材库」几乎一一对应（AGPL，只参考设计）。
4. **企业空间的骨架优先看 Appwrite（BSD-3，可直接借鉴）**：Team + Membership（roles 字符串数组、status invited/active、userId/email/phone 三种邀请）+ Team Preferences（放品牌/设置）。角色分层可参考 Plane 的 `Admin 20 / Member 15 / Guest 5`。
5. **配额与计费的成熟实现看 Documenso**：`organisationMonthlyStat(period, counter)` + 阈值告警 + 超限 429；成员席位/订阅/额度在 Twenty 里更完整但复杂度高，放 v2。
6. **许可证红线**：AGPL（Documenso、Immich、Plane、Twenty、Focalboard 源码）与 BSL（Outline）、AFFiNE 后端 EE **只参考设计与 API 形状，不复制代码**；MIT/BSD/MPL 可在遵守各自条款的前提下借鉴实现。

---

## 1. 许可证速查

| 项目 | 许可证（证据） | 能否借鉴代码 | 说明 |
|---|---|---|---|
| Canvix（本地 `.reference/canvix`） | MIT | ✅ | 保留版权与许可声明 |
| Penpot | MPL-2.0 | ✅（文件级 copyleft） | 复用/修改的文件需继续 MPL 并公开该文件源码 |
| Appwrite | BSD-3-Clause | ✅ | 保留版权、许可文本与免责声明 |
| Wekan | MIT | ✅ | 同上 |
| Focalboard | 源码 AGPL-3.0；`server/model`、`plugin`、配置等为 Apache-2.0；编译版 MIT | ⚠️ 仅 Apache 目录可借鉴代码 | 其余按 AGPL 处理 |
| Documenso | AGPL-3.0 | ❌ 只参考设计 | 复制代码会触发整个衍生服务开源义务 |
| Immich | AGPL-3.0 | ❌ 只参考设计 | 同上 |
| Plane | AGPL-3.0 | ❌ 只参考设计 | 同上 |
| Twenty | AGPL-3.0 + 标注 `/* @license Enterprise */` 的商业文件 | ❌ 只参考设计 | 企业文件单独商业许可 |
| Outline | BSL 1.1 | ❌ 只参考设计 | 附加条款禁止用于竞争性 Document Service |
| AFFiNE | 根目录多数 MIT；`packages/backend`、`packages/common/native` 为 AFFiNE EE 许可 | ⚠️ 前端可，后端不可 | 后端源码仅可开发/测试，生产需订阅 |

**执行规则（建议写进仓库 CONTRIBUTING/PR 模板）**
- 不整段复制参考仓库代码；只借鉴数据模型、API 形状、交互模式。
- 确需复用 MIT/BSD/MPL 代码时，在文件头保留来源 URL、许可证与版权行；MPL 文件保持 MPL。
- AGPL/BSL/EE 仓库只允许在调研文档中引用路径与字段名，不进入产品源码。
- 本文件本身就是「设计参考」，不含任何被参考仓库的代码。

---

## 2. 团队协作参考

### 2.1 Canvix（MIT）——设计工具的最小多人协作与评论

- 仓库：本地 `.reference/canvix`（在线同名项目，MIT）
- 关键路径：
  - `src/lib/collab/protocol.ts`：`CollabOp`（元素增删改、页面操作、重命名）、`OpEnvelope { eventId, hlc, op }`、`DesignEventRow { seq, ... }`、`PresenceRow`、`StreamFrame { events, presence, seq }`
  - `src/lib/collab/client.ts`、`hlc.ts`、`merge.ts`、`presence-diff.ts`、`offline-store.ts`、`identity.ts`
  - `src/app/api/collab/[designId]/events/route.ts`（POST 上行）
  - `src/app/api/collab/[designId]/stream/route.ts`（SSE 下行）
  - `src/app/api/collab/[designId]/presence/route.ts`（在线状态）
  - `src/app/api/designs/[id]/comments/route.ts`、`src/app/api/comments/[id]/route.ts`
  - `prisma/schema.prisma`：`Comment`（`designId/pageId/x/y/elementId/authorId/authorName/authorColor/parentId/resolved`）、`DesignEvent`、`UserTemplate`、`BrandKitRecord`
- 可借鉴：
  - **服务端权威事件日志**：Postgres 单调 `seq` + 客户端 `lastSeq` 断点续传，比纯 CRDT 更好排查、易做审计；离线再用 HLC 合并。
  - **评论锚点**：`x/y` 用页面归一化坐标（0..1），可选 `elementId` 跟随元素；`parentId` 线程、`resolved` 解决状态——正好对应「作品批注 / 审核意见」。
  - **身份分层**：`getIdentity()` 先给匿名访客稳定 id/昵称/颜色，后续账号可覆盖，不重写传输层。适合我们从「单用户本地」过渡到「登录后团队」。
  - **归属模式**：模板/素材/品牌包统一 `ownerId`（登录用户）+ `anonKey`（匿名浏览器），未来可平移到 `workspaceId`。
- 局限：没有组织/团队表，共享靠设计链接；不能直接当企业空间模型。

### 2.2 Penpot（MPL-2.0）——设计工具的团队/项目/权限/评论/分享

- 仓库：`penpot/penpot`，默认分支 `develop`，约 6.3 万 star
- 关键路径：
  - `backend/src/app/rpc/commands/teams.clj`
  - `backend/src/app/rpc/commands/teams_invitations.clj`
  - `backend/src/app/rpc/commands/comments.clj`
  - `backend/src/app/rpc/commands/files_share.clj`
  - `backend/src/app/rpc/commands/projects.clj`
  - `backend/src/app/migrations/sql/0067-add-team-invitation-table.sql`、`0063-add-share-link-table.sql`、`0033-mod-comment-thread-table.sql`、`0126-add-team-access-request-table.sql`
- 可借鉴：
  - **三级资源**：Team → Project → File；`team_profile_rel` 表达成员关系，权限谓词 `is-admin` / `is-editor`；组织所有者可越过团队权限（`get-read-permissions` 回退到 organization owner）。
  - **邀请与访问申请**分表：`team_invitation`（email、role、有效期）+ `team_access_request`，比「只发链接」更贴近机构客户。
  - **RPC 命令形状**：`get-teams`、`get-team`、`get-team-members`、`create-team-invitation` 等，团队对象返回时附带 `permissions { type: 'membership', is-admin, is-editor }`——前端按权限渲染按钮，后端复用同一判定。
  - **评论线程 + 分享链接**：评论按 thread 组织；分享链接独立表，可撤销/过期。
- 许可：MPL-2.0，文件级 copyleft。可读可改，但复用文件需保留 MPL 并公开该文件修改。

### 2.3 Outline（BSL 1.1）——共享、ACL、分享页品牌化

- 仓库：`outline/outline`，`main`，约 4.1 万 star
- 关键路径：
  - `app/models/Team.ts`、`Membership.ts`、`Share.ts`、`Comment.ts`、`GroupMembership.ts`
  - `app/components/Sharing/Collection/AccessControlList.tsx`、`Document/SharePopover.tsx`
  - `app/components/Sharing/components/HeaderBranding.tsx`
  - `app/hooks/useShareBranding.ts`
  - `app/actions/definitions/teams.tsx`
- 可借鉴：
  - **两级 ACL**：Collection（集合）与 Document 各自挂 `Membership.permission`；`GroupMembership` 支持按组批量授权。
  - **Share 模型字段**：`published`、`includeChildDocuments`、`urlId`、`domain`（自定义域名）、过期时间——企业空间「对外分享页」可直接照这个字段集。
  - **分享页品牌化**：`useShareBranding` / `HeaderBranding` 把团队 logo、名称带进公开分享页；对应我们「企业空间品牌定制」的最小落点。
- 许可：BSL 1.1，附加条款限制「Document Service」用途；**只参考设计，不复制代码**。

### 2.4 Focalboard（源码 AGPL-3.0；`server/model` 等 Apache-2.0）——极简 Team + 权限服务抽象

- 仓库：`mattermost-community/focalboard`（原 `mattermost/focalboard` 已迁移），`main`，约 2.66 万 star
- 关键路径：
  - `server/model/team.go`、`permission.go`、`sharing.go`
  - `server/app/permissions.go`、`sharing.go`、`teams.go`
  - `server/services/permissions/permissions.go`、`localpermissions/`、`mmpermissions/`
  - `server/services/store/sqlstore/migrations/000006_sharing_table.up.sql`、`000008_teams.up.sql`、`000021_create_boards_members_history.up.sql`、`000022_create_default_board_role.up.sql`
- 可借鉴：
  - **Team 极简**：`id/title/signupToken/settings` 四个核心字段，适合小团队起步；`signupToken` 控制注册。
  - **权限服务抽象**：同一 `permissions` 接口有 `localpermissions` 与 `mmpermissions` 两套实现——对应我们未来「本地单机权限 / 企业 SSO 权限」双后端。
  - **成员历史表**与**默认角色**：board members history + default board role，便于审计与新建看板自动授权。
- 许可：源码 AGPL-3.0（`server/model`、`plugin`、配置为 Apache-2.0）；**只借鉴 Apache 目录代码，其余只参考设计**。

### 2.5 Wekan（MIT）——板级角色能力矩阵

- 仓库：`wekan/wekan`，`main`，约 2.1 万 star
- 关键路径：
  - `models/lib/boardPermission.js`
  - `models/lib/boardRoleCapabilities.js`
  - `models/lib/customBoardRoles.js`
  - `models/lib/boardInvites.js`
  - `models/invitationCodes.js`
  - `models/cardComments.js`、`imports/lib/commentThreading.js`
  - `client/components/lists/listPermissions.js`、`client/lib/customBoardRoles.js`
- 可借鉴：
  - **能力矩阵而非固定角色**：`boardRoleCapabilities.js` 是唯一一张「角色 → 能力」表（board-admin / normal / comment-only / read-only 等 9 种角色 + 对应 member flag），服务端、客户端、文档都读它，避免三处定义漂移——这正是我们 v2 自定义角色该有的做法。
  - **板可见性三档**：`boardPermission.js` 定义 `private / instance / public`：private 仅成员（含 org/team/domain 分享）、instance 仅本站登录用户、public 任何人；编辑始终需要成员身份。对应我们「个人 / 团队 / 公开分享」三档很合适。
  - **邀请码 / 邀请到板**：轻量邀请路径，适合机构内部转发。
  - **卡片评论线程**：评论/回复的存储与渲染很薄，适合快速抄交互。
- 许可：MIT，可直接借鉴代码（保留版权）。注意它是 Meteor 老栈，只借模型/交互，不借框架。

### 2.6 Documenso（AGPL-3.0）——组织/团队/审批流/配额

- 仓库：`documenso/documenso`，`main`，约 1.6 万 star
- 关键路径：
  - `packages/lib/server-only/organisation/create-organisation.ts`
  - `packages/lib/server-only/organisation/create-organisation-member-invites.ts`
  - `packages/lib/server-only/organisation/accept-organisation-invitation.ts`
  - `packages/lib/server-only/organisation/get-organisation-claims.ts`
  - `packages/lib/server-only/rate-limit/check-monthly-quota.ts`
  - `packages/prisma/schema.prisma`（Organisation / OrganisationMember / Team / TeamGroup 等）
  - `apps/remix/app/components/dialogs/team-member-create-dialog.tsx`、`organisation-member-invite-dialog.tsx`
- 可借鉴：
  - **Organisation → Team → Document** 三级；TeamGroup 作为角色/权限包；邀请—接受—成员变更都有完整服务函数。
  - **月度配额**：`organisationMonthlyStat` 按 `(organisationId, period)` upsert 计数（document/email/api），先触发阈值告警再判断超限；配额 `0` 表示硬阻断，`null` 表示不限但继续统计。**这是我们企业空间「用量配额」最可直接照搬的形状**。
  - **席位同步**：`sync-organisation-seats` / `alert-organisation-seat-drift` 处理订阅席位与成员数漂移。
- 许可：AGPL-3.0，**只参考设计与字段，不复制代码**。

### 2.7 Immich（AGPL-3.0）——共享素材库的三种粒度

- 仓库：`immich-app/immich`，`main`，约 12 万 star
- 关键路径：
  - `server/src/repositories/album-user.repository.ts`（`AlbumUserRole.Viewer / Editor / Owner`）
  - `server/src/repositories/album.repository.ts`
  - `server/src/repositories/partner.repository.ts`
  - `server/src/repositories/shared-link.repository.ts`
  - `server/src/repositories/library.repository.ts`
  - `server/src/controllers/{album,partner,shared-link,library}.controller.ts`
  - `server/src/schema/tables/album-user.table.ts` 等
- 可借鉴：
  - **三种共享粒度**：共享相册（成员 + Viewer/Editor/Owner 角色）、partner（个人对个人共享）、公开 shared link（可过期/可下载开关）。
  - **个人库 vs 共享集合**：`library` 是个人上传源，`album` 是共享集合；对应我们「素材中心的个人素材」与「团队素材库」。
  - **成员表主键**：`album_user(albumId, userId)` 复合键 + `role(editor/owner/viewer)`，简单可靠。
- 许可：AGPL-3.0，**只参考设计**。

### 2.8 Plane（AGPL-3.0）——工作空间成员与资源级权限

- 仓库：`makeplane/plane`，`preview`，约 6.4 万 star
- 关键路径：
  - `apps/api/plane/app/permissions/workspace.py`、`project.py`、`page.py`
  - `apps/api/plane/app/views/workspace/base.py`
  - `apps/api/plane/app/views/project/member.py`、`project/invite.py`
  - `apps/api/plane/api/serializers/workspace.py`、`member.py`、`invite.py`
- 可借鉴：
  - **角色数值分层**：`Admin = 20 / Member = 15 / Guest = 5`，权限类按资源（workspace/project/page）实现 `has_permission`。
  - **成员按 workspace 过滤**：`WorkspaceMember.objects.filter(member=user, workspace__slug=..., role=Admin, is_active=True)`——租户隔离 + 角色判断在同一查询里完成，简单直接。
  - **邀请/成员 API 形状**：serializer + view 分离，容易映射到我们的 REST。
- 许可：AGPL-3.0，**只参考设计**。

---

## 3. 企业空间参考

### 3.1 Appwrite（BSD-3-Clause）——Team/Membership/Prefs 的干净 API 形状

- 仓库：`appwrite/appwrite`，`main`，约 5.9 万 star
- 关键路径：
  - `src/Appwrite/Platform/Modules/Teams/Http/Teams/{Create,Get,XList,Delete}.php`
  - `src/Appwrite/Platform/Modules/Teams/Http/Teams/Name/Update.php`
  - `src/Appwrite/Platform/Modules/Teams/Http/Memberships/{Create,Get,XList,Update,Delete}.php`
  - `src/Appwrite/Platform/Modules/Teams/Http/Memberships/Status/Update.php`
  - `src/Appwrite/Platform/Modules/Teams/Http/Preferences/{Get,Update}.php`
  - `docs/services/teams.md`
- 可借鉴：
  - **Membership 字段**：`teamId + userId/email/phone + roles: string[] + status(invited/active) + secret`；角色是任意字符串，不预设枚举，业务层解释。
  - **邀请三选一**：`userId` / `email` / `phone` 至少一个；`url` 仅允许白名单 host（防开放重定向）。我们已有手机号验证码，可直接复用 phone 邀请。
  - **Team Preferences**：独立的 JSON 偏好（`GET/PUT /teams/:id/prefs`），适合放团队品牌色、默认画幅、通知设置。
  - **REST 形状**：`POST /v1/teams/:teamId/memberships`、`GET /v1/teams/:teamId/memberships`、`PATCH .../status`，命名和分页可直接照搬。
- 注意：Appwrite 的 Team 隶属于 project（项目即租户），不是 org→workspace；我们要把根换成 `workspace`。
- 许可：BSD-3-Clause，可直接借鉴代码（保留版权）。

### 3.2 Twenty（AGPL-3.0 + Enterprise 文件）——workspace / RBAC / 计费额度

- 仓库：`twentyhq/twenty`，`main`，约 6.2 万 star
- 关键路径：
  - `packages/twenty-server/src/engine/core-modules/workspace/services/workspace.service.ts`
  - `packages/twenty-server/src/engine/core-modules/workspace/dtos/update-workspace-input.ts`
  - `packages/twenty-server/src/engine/metadata-modules/role/services/workspace-roles-permissions-cache.service.ts`
  - `packages/twenty-server/src/engine/permissions/workspace-member-individual-role/services/workspace-member-individual-role.service.ts`
  - `packages/twenty-server/src/engine/core-modules/billing/entities/billing-customer.entity.ts`、`billing-entitlement.entity.ts`、`billing-subscription.entity.ts`
- 可借鉴：
  - **Workspace 是租户根**：成员、角色、设置、计费都挂在 workspace 下。
  - **角色权限缓存**：`workspace-roles-permissions-cache` 把角色→权限映射缓存起来，避免每次请求查库；成员可有独立角色覆盖。
  - **计费/额度模型**：customer / entitlement / subscription / credit-grant，覆盖席位、功能开关、额度包——v2 要做企业版时的完整参考。
- 许可：AGPL-3.0，部分文件 `@license Enterprise`；**只参考设计，不复制代码**。

### 3.3 AFFiNE（后端 EE，前端 MIT）——权限动作字典 + Quota 服务

- 仓库：`toeverything/AFFiNE`，`canary`，约 8.2 万 star
- 关键路径：
  - `packages/backend/server/src/core/permission/types.ts`
  - `packages/backend/server/src/core/permission/permission-map.ts`
  - `packages/backend/server/src/core/permission/service.ts`
  - `packages/backend/server/src/core/workspaces/resolvers/member.ts`
  - `packages/backend/server/src/core/quota/service.ts`、`types.ts`
- 可借鉴：
  - **动作字典而不是角色硬编码**：`Workspace.*`（Read/Preview/Sync/CreateDoc/Delete/TransferOwner/Organize.Read/Users.Read|Manage/Administrators.Manage/Properties.*/Settings.Read|Update/Blobs.Upload|Manage/Copilot/Payment.Manage）与 `Doc.*`（含 `Comments.Read|Create|Moderate`）。前后端共用一份 action 列表，按钮和服务端校验不会漂移。
  - **Quota 服务**：成员数、存储、功能用量统一服务，便于后期接套餐。
  - **成员 resolver**：workspace member 的增删改查与角色变更。
- 许可：`packages/backend` 与 `packages/common/native` 为 AFFiNE EE 许可（生产需订阅），其余 MIT。**后端只参考设计，不复制代码；前端模式可借鉴**。

---

## 4. 横向对比

| 项目 | 租户根 | 成员/角色 | 共享模型 | 评论/审批 | 配额 | 品牌定制 | 许可 |
|---|---|---|---|---|---|---|---|
| Canvix | 无（设计所有权） | 无 | 设计链接 | 锚点评论 + 线程 + resolved | 无 | 品牌包（本地） | MIT |
| Penpot | Team | team_profile_rel；admin/editor | 分享链接；访问申请 | 评论线程 | 订阅相关 | 团队资料 | MPL-2.0 |
| Outline | Team | Membership/Group | Collection/Document ACL + 分享链接 | 评论 + 提及 | 无（云版另说） | **分享页品牌** | BSL 1.1 |
| Focalboard | Team | board member；默认角色 | board 分享 | 卡片评论 | 无 | 无 | AGPL/Apache |
| Wekan | 无（board） | board roles + 自定义能力 | 邀请码/邀请到板 | 卡片评论线程 | 无 | 无 | MIT |
| Documenso | Organisation | OrganisationMember/Team/Group | 团队内文档 | **签署/审批流** | **月度计数 + 告警 + 429** | 邮件/文档品牌 | AGPL-3.0 |
| Immich | 无（用户） | album_user Viewer/Editor/Owner | **album / partner / shared link** | 无 | 存储配额（管理） | 无 | AGPL-3.0 |
| Plane | Workspace | WorkspaceMember；Admin/Member/Guest | 项目成员 | issue 评论 | 无 | 无 | AGPL-3.0 |
| Appwrite | Project（Team 属于 project） | Membership roles[]；invited/active | 团队 | 无 | 套餐/项目限额 | Team prefs | BSD-3 |
| Twenty | **Workspace** | WorkspaceMember + Role | 记录级权限 | 无 | **席位/额度/订阅** | workspace 设置 | AGPL/EE |
| AFFiNE | **Workspace** | WorkspaceRole + 动作字典 | Doc 共享/发布 | **Comments.Moderate** | Quota 服务 | workspace | EE（后端） |

**选型结论**
- 团队协作的「形」：Penpot（资源层级 + 邀请 + 评论）＋ Canvix（实时/评论实现）＋ Immich（素材共享）。
- 企业空间的「形」：Appwrite（成员 API）＋ Plane（角色查询）＋ Documenso（配额）；Twenty/AFFiNE 作为 v2 的完整 RBAC/计费参考。

---

## 5. 「研学工作台团队协作 v1」最小闭环建议

### 5.1 现状盘点（决定分期的事实）

- 数据后端（8896）已有：手机号验证码登录、30 天 Bearer 会话；`projects` / `templates` / `assets` 都有 `userId` 归属，跨用户读取统一 **404**；模板 `origin=seed` 对所有人公开；`AUTH_REQUIRED` 默认关闭，匿名时 `userId=null`。
- Harness 侧以单用户本地为主：插件工具直接调 `/study/*`，前端左栏是「个人工作台」。
- 「团队协作」「企业空间」目前只是 `ComingSoon` 占位（`plugins/study-material-design/src/client/index.tsx` 的 NAV 注册）。
- 结论：**不需要重写认证**。v1 只需要把「归属键」从 `userId` 扩展到 `workspaceId`，并加成员/角色两张表。

### 5.2 分期路线

#### Phase 0（0.5–1 天）：把占位变成诚实入口
- 「团队协作」页显示：当前为个人空间、成员只有自己、邀请按钮置灰并注明「内测」。
- 「企业空间」页改为「企业版功能预览」：列出成员/角色/共享库/配额，提供申请入口。
- 目的：不假装已有能力，同时把导航信息架构固定下来。

#### Phase 1（1–2 周）：团队协作 v1 最小闭环
**先做（按优先级）**
1. **共享素材库**（最高价值，改动最小）
2. **项目成员 / 空间成员**
3. **项目与作品的评论 / 审核（通过、退回）**
4. **团队模板库**（模板 `workspaceId`，官方模板仍公开）

**数据模型（沿用现有双驱动：JSONL / Postgres）**

```text
workspace
  workspace_id, name, owner_user_id, brand_color, logo_asset_id,
  plan('free'), created_at, updated_at

workspace_member
  workspace_id, user_id, role('owner'|'admin'|'editor'|'viewer'),
  status('invited'|'active'), invited_by, joined_at
  PK(workspace_id, user_id)

-- 归属扩展（均可空；null = 个人/历史数据）
project.workspace_id
asset.workspace_id
template.workspace_id        -- null 且 origin=seed = 官方模板

comment
  comment_id, workspace_id, target_type('project'|'asset'|'template'|'design'),
  target_id, anchor_json, author_user_id, body,
  parent_id, resolved, created_at, updated_at
```

- 迁移：首次登录自动创建个人 workspace，并把该用户现有 `projects/assets/templates` 回填 `workspace_id`；`origin=seed` 的模板保持 `workspace_id=null`。
- 兼容：老数据 `workspaceId=null` 仍按 `userId` 可见，避免一次性大迁移风险。

**角色与权限（v1 四角色足够）**

| 动作 | owner | admin | editor | viewer |
|---|---|---|---|---|
| 查看空间内容 | ✅ | ✅ | ✅ | ✅ |
| 评论 / 审核意见 | ✅ | ✅ | ✅ | ✅ |
| 新建/编辑项目、上传素材、生成 | ✅ | ✅ | ✅ | ❌ |
| 邀请/移除成员 | ✅ | ✅ | ❌ | ❌ |
| 修改品牌/空间设置 | ✅ | ✅ | ❌ | ❌ |
| 删除空间 / 转让所有权 | ✅ | ❌ | ❌ | ❌ |

服务端统一从资源反查 workspace，跨空间一律 404（沿用现有「不泄露存在性」策略）。

**API 形状（与现有 REST 风格一致）**

```text
GET    /api/workspaces                     # 我加入的空间
POST   /api/workspaces                     # 创建团队空间
GET    /api/workspaces/:id/members
POST   /api/workspaces/:id/invites         # { phone|email, role }
PATCH  /api/workspaces/:id/members/:userId # { role }
DELETE /api/workspaces/:id/members/:userId
GET    /api/assets?workspaceId=...         # 团队素材库
POST   /api/assets/:id/share               # { workspaceId }
GET    /api/projects/:id/comments
POST   /api/projects/:id/comments          # { body, anchor?, parentId? }
PATCH  /api/comments/:id                   # { resolved: true }
```

- 邀请复用现有手机号验证码：邀请记录 `status=invited` + 一次性 token，登录后接受；不引入邮件服务。
- 所有写操作返回 `{ workspace, member }` 或资源对象，便于前端乐观更新。

**交互（对应现有三栏外壳）**
- 左栏「团队协作」→ 空间首页：成员头像组 + 邀请、共享素材 / 团队模板两个 Tab。
- 素材卡片加「个人 / 团队」徽标与「共享到团队」动作（参考 Immich album 的加入语义）。
- 项目详情顶部加成员头像组；项目卡加「共享」开关。
- 右侧执行画布/成果展台加「审核」：通过 / 退回 + 评论，写 `comment` 与项目 `reviewStatus`（参考 Canvix `resolved` + Documenso 审批语义）。

**v1 明确不做**
- 实时多人画布 / CRDT / SSE 在线协作（Canvix 事件日志可作为 v1.5 选项，但先不做）。
- 多级审批流、签署、对外公开分享页。
- 按量计费、SSO、审计导出。

#### Phase 2（3–6 周）：企业空间 v2
1. **多租户**：`workspace` 作为唯一租户根；所有业务表带 `workspace_id`；个人空间可升级/并入企业空间；预留 `organization_id` 以便「一个机构下多个团队」。
2. **成员与邀请**：邀请链接 + 手机号邀请 + 域名自动加入；管理员审批。
3. **RBAC 动作矩阵**：从四角色升级为「动作字典 + 角色模板」（借鉴 AFFiNE `Workspace.*`/`Doc.*` 与 Wekan 自定义能力），支持企业自定义角色。
4. **配额**：`workspace_usage(workspace_id, period, storage_bytes, ai_images, seats, ...)`；软限告警、硬限 429（Documenso 模式）；配额来源先手工配置，后接套餐。
5. **品牌定制**：workspace logo/主色注入应用外壳、模板 `fill` 提示词包、对外分享页（Outline `useShareBranding` 模式）。
6. **审计与治理**：成员变更/共享/删除留痕；空间导出与删除；后续再接 SSO/SCIM。

### 5.3 为什么这个顺序

- **共享素材库先做**：现有 `assets` 已有 `ownerUserId`，加 `workspaceId` 与一个共享动作即可产生团队价值，风险最低。
- **项目成员其次**：项目是研学工作的主对象；成员可见性直接决定「团队协作」是否成立。
- **评论/审核第三**：没有评论也能共享，但审核是机构客户的核心流程；实现成本低（一张表 + 抽屉）。
- **企业空间放 v2**：多租户、配额、品牌、SSO 都会改数据边界，过早做会把 v1 拖死；先把单空间团队跑通，再抽租户层。

---

## 6. 风险与注意事项

1. **许可证污染**：AGPL 仓库（Documenso/Immich/Plane/Twenty/Focalboard 源码）不要复制函数体、SQL、组件；只记录字段名和流程。若未来确实想复用，优先寻找 MIT/BSD 替代或独立实现。
2. **匿名数据归属**：现有匿名 `userId=null` 的项目/素材在引入 workspace 后要有明确归属策略（登录时 adopt，参考 Canvix `anonKey` + `adopt` 思路），否则团队空间会丢历史数据。
3. **跨空间泄露**：沿用「跨用户 404」策略扩展到 `workspaceId`；所有列表/详情/下载/评论都要带空间过滤，禁止只在前端隐藏。
4. **邀请滥用**：邀请接口限流；邀请 token 一次性、可过期；角色提升（viewer→admin）需 admin 以上。
5. **配额误伤**：配额统计先只记录不阻断（shadow mode），观察一个周期再开硬限；否则企业客户会在旺季被 429 打断。
6. **性能**：`workspace_member` 的 `(workspace_id, user_id)` 唯一索引、`comment(target_type,target_id,created_at)` 索引、`asset(workspace_id, created_at)` 索引要一开始就建。

---

## 7. 证据与查询记录

- 仓库元数据（star/默认分支/许可证）通过 `GET https://api.github.com/repos/{owner}/{repo}` 获取；目录路径通过 `GET /repos/{owner}/{repo}/git/trees/{branch}?recursive=1` 获取；许可证全文通过 `GET /repos/{owner}/{repo}/license`（raw）读取。
- 本地 Canvix 代码直接读取 `主体/.reference/canvix`（只读，未改动）。
- 关键参考文件已人工打开核对（非仅凭文件名）：Penpot `teams.clj`、Outline `Membership.ts`/`Share.ts`、Appwrite `Memberships/Create.php`、Documenso `check-monthly-quota.ts`、Immich `album-user.repository.ts`、Plane `permissions/workspace.py`、AFFiNE `permission/types.ts`、Focalboard `model/team.go`、Canvix `collab/protocol.ts` + `prisma/schema.prisma`。
- 本报告不包含任何参考仓库的代码片段；路径仅用于定位。
