# P15F 前端交付报告 · 团队协作 v1

| 项 | 值 |
| --- | --- |
| 任务 | `task_5f68b9a9ddb8`（dispatch `ctx_b202637c0919`） |
| 分支 | `task/p15f-frontend` |
| Worktree | `/Users/wuliang/orca/workspaces/yanxue-workbench/p15-frontend-hp` |
| 基线 | `5761c1e`（harness-poc main） |
| 日期 | 2026-12-03 |
| 范围 | `plugins/study-material-design` 前端；未改 `study-mock/`，未改后端 |

---

## 1. 环境纠偏记录（如实说明）

任务最初分配的 worktree 是 `p15-frontend/`。实际检查发现它是**主体仓库**的副本，根目录没有 `plugins/study-material-design`，无法执行本任务。发现后我做了三件事：

1. 停止在 `p15-frontend/` 的任何改动，**没有在该目录提交**；
2. 按协调者的紧急纠偏，迁移到 harness-poc 的 worktree `p15-frontend-hp`（分支 `task/p15f-frontend`，基线 `5761c1e`）；
3. 在正确 worktree 中重新读取 `COLLAB-ENTERPRISE-REFS.md` §5.2 与后端已完工的 `P15-API-CONTRACT.md`，全部实现与验证均在此完成。

原 `p15-frontend/` 中没有任何已提交内容；迁移时只带走了新写的前端文件，未带入无关改动。

---

## 2. 交付范围

| # | 交付 | 状态 |
| --- | --- | --- |
| 1 | `apiClient` 接缝层（workspace / member / invite / share 全部调用集中一处，`USE_FIXTURE` 开关） | ✅ |
| 2 | 团队协作页（空间切换、成员、邀请、共享素材、团队模板诚实空态、成员管理） | ✅ |
| 3 | 素材中心集成（个人/团队徽标、共享到团队、取消共享、二次确认） | ✅ |
| 4 | 企业空间页（Phase 0 诚实预览 + 内测申请，本地生成不冒充提交） | ✅ |
| 5 | 六态 + 四角色视觉区分 + 交互态 + 响应式 | ✅ |
| 6 | typecheck / build / 24 张截图 / 15 项交互断言 | ✅ |
| 7 | 集成验收清单（见 §8） | ✅ |

新增页面已注册为独立页签：`study-team`（团队协作）、`study-org`（企业空间），不再落到 ComingSoon。

---

## 3. API 接缝层（核心设计）

文件：`src/client/collab/apiClient.ts`

### 3.1 唯一开关

```ts
const runtimeSwitch = (globalThis as { __STUDY_COLLAB_FIXTURE__?: boolean }).__STUDY_COLLAB_FIXTURE__
export const USE_FIXTURE: boolean = typeof runtimeSwitch === 'boolean' ? runtimeSwitch : true
```

- 开发期默认 `true`：返回按冻结契约构造的 fixture，页面顶部显示「演示数据」横幅；
- 集成时改常量，或在启动前设置 `window.__STUDY_COLLAB_FIXTURE__ = false`；
- **页面组件不直接 fetch，也不认识 `/api/workspaces`**，只调用 `collabApi.*`。切到真实模式不需要改任何页面代码。

### 3.2 端点映射

| 方法 | 真实请求 | 用途 |
| --- | --- | --- |
| `listWorkspaces` | `GET /api/workspaces` | 空间列表（个人空间排第一） |
| `getWorkspace` | `GET /api/workspaces/:id` | 单空间 |
| `createWorkspace` | `POST /api/workspaces` | 只能创建团队空间 |
| `listMembers` | `GET /api/workspaces/:id/members` | 成员 + 待接受邀请 |
| `inviteMember` | `POST /api/workspaces/:id/invites` | 手机号 + 角色，token 只返回一次 |
| `updateMemberRole` | `PATCH /api/workspaces/:id/members/:userId` | 改角色 |
| `removeMember` | `DELETE /api/workspaces/:id/members/:userId` | 移除/退出 |
| `listMyInvites` | `GET /api/workspaces/invites` | 被邀请人视角（已备，未做页面） |
| `acceptInvite` | `POST /api/workspaces/invites/:token/accept` | 接受邀请（已备，未做页面） |
| `listTeamAssets` | `GET /api/assets?workspaceId=` | 团队共享库 |
| `shareAsset` | `POST /api/assets/:id/share` | `workspaceId=null` 即取消共享 |

### 3.3 认证与错误

- 请求统一走宿主代理前缀 `/study`，自动加 `Authorization: Bearer <token>`；
- token 从 `localStorage['study.auth.token']` 读取，导出 `getAuthToken` / `setAuthToken` 供登录流程写入；
- 非 2xx 统一映射为 `CollabError(status, code, message)`；网络失败映射为 `CollabUnreachable`；
- 401 → 登录过期态；403 → 无权限态；404（非成员）按错误态展示，不泄露空间是否存在。

### 3.4 为集成顺手补齐的宿主转发

`src/index.ts`：

- `PASSTHROUGH_PREFIX` 增加 `workspaces|auth`，否则 `/study/api/workspaces/*` 不会转发到 8896；
- 新增 `authHeaders(req)`，转发 `authorization` 与 `cookie`；普通 API 与文件代理都带上。

`src/study-api.ts`：`file()` 支持传入 headers。

> 这两处是宿主侧改动，集成 worker 应 review；若不采用，需要自行保证等价的代理与鉴权转发。

---

## 4. Fixture 数据与六态

文件：`src/client/collab/fixtures.ts`

- 三个空间：个人空间（owner）、`研学设计组`（owner，4 成员 / 1 待接受 / 3 共享素材）、`合作校研学中心`（editor，3 成员）；
- 四角色齐备：陈晓（owner/你）、林舟（admin）、苏禾（editor）、周远（viewer）；另一个空间里李校长（owner）、王老师（viewer）；
- fixture 内部**可变**：邀请、改角色、移除、建团队、共享/取消共享都会在当前会话真实生效，刷新回到初始数据；
- 缩略图用 data-URI SVG 生成，不依赖网络；
- 场景参数：`?collab=ready|empty|error|forbidden|expired|offline|stale`，仅 fixture 模式生效；
- `stale` / `offline` 第一次请求放行、之后失败，用于验证「保留上次数据 + 横幅」而不是闪回骨架；
- offline 每 5 秒自动重连（自递归计时器，恢复后停止）。

六态复用 `workspace/States.tsx`（`DataFailure` / `StaleBanner` / `EmptyState` / `ListSkeleton` / `Skeleton`），通过 `.cl-page` 重映射 `--ws-*` token，视觉与工作台一致。

| 状态 | 表现 |
| --- | --- |
| loading | 骨架屏（首屏）；详情切换时保留框架 + 列表骨架 |
| ready | 正常内容 |
| empty | 「还没有可用的空间」+ 创建团队空间 |
| error | 服务端错误 + 重试 |
| forbidden (403) | 「当前角色没有权限」+ 返回/重试 |
| expired (401) | 「登录已过期」+ 重新登录提示 |
| offline | 保留上次数据 + 断线横幅 + 自动重连 |
| stale | 保留上次数据 + 刷新失败横幅 + 手动重试 |

---

## 5. 页面与交互

### 5.1 团队协作页 `collab/TeamPage.tsx`

- 头部：空间名 + `Free 计划` + 个人/团队徽标；
- 空间切换 chips（含「新建团队」），每个 chip 显示你在此空间的角色；
- Hero：成员头像堆叠、成员数/待接受邀请数、四角色图例、素材/项目/模板统计、邀请按钮；
- 邀请按钮的禁用原因直接写在按钮旁（个人空间 / 角色不足），不是无声 disabled；
- Tab：共享素材（数量）、团队模板（`下一期上线` 诚实空态）；
- 成员列表：头像、姓名/手机号/加入日期、角色徽标；改角色与移除都走二次确认弹窗；
- 所有者不可变更；不能改自己；admin 不能管理 admin；无权限时只展示锁定文案；
- 待接受邀请列表显示手机号、角色、剩余天数；
- 个人空间：统计文案改为「素材」，隐藏共享库数量，展示「个人空间没有团队共享库」+ 创建团队空间；
- 页脚刷新。

### 5.2 素材中心 `pages/Assets.tsx`

- 卡片右上角 `个人` / `团队` 徽标；fixture 模式下团队徽标旁标「演示」；
- hover 出现共享按钮：未共享 → 「共享到团队」；已共享 → 「取消共享」；
- 共享弹窗：选择目标团队，文案明确「团队成员将能看到并使用此素材」，二次确认；
- 取消共享弹窗：说明「取消后团队成员将看不到此素材；素材会回到你的个人素材库。已在使用它的项目不受影响」；
- 无团队时共享按钮禁用并给出原因，弹窗内提供去「团队协作」的入口；
- 共享成功后本地立即更新徽标并刷新空间统计，失败 toast 展示服务端 message。

### 5.3 企业空间页 `collab/OrgPage.tsx`

- 明确标注「企业版功能预览」「内测中 · 未正式上线」，不伪装可用；
- 5 项能力：成员与角色、共享库（标注「团队版已具备」）、配额、品牌定制、审计（后三项「规划中」）；
- 能力矩阵表区分「团队版 / 企业版」；
- 内测申请弹窗：组织、联系人、手机号、规模、备注；
- 申请内容**只在本地生成**，可复制或走 `mailto:`（未填收件人，需产品确认邮箱）；弹窗内明确「内容尚未上传到服务器」，没有任何「提交成功」的假反馈。

---

## 6. 设计规范

- 复用 liquid glass token（`--accent #A8C5EE`、`--accent-strong #8FB4E8`、玻璃卡片、`.mini-btn`、kit `Modal` / `toast`）；
- 四角色色彩：
  - 所有者 amber `#FBF1D8` / `#855712`
  - 管理员 violet `#F0ECFC` / `#5943A6`
  - 编辑者 green `#E6F6EF` / `#1A6B50`
  - 查看者 slate `#EEF2F7` / `#4F6078`
- 角色色同时用于头像、角色徽标、图例、空间 chip，不单靠文字区分；
- 所有按钮具备 hover / active / focus-visible / disabled / loading 态；危险操作用红色并二次确认；
- 响应式断点 1100 / 860 / 620，1920/1440/1024/860 宽度下均无横向溢出；
- 支持 `prefers-reduced-motion`。

CSS 经 `scripts/build-page-css.mjs` 生成，`collab.css` 已加入 FILES 列表，`page-css.ts` 已重新生成（7 个文件，180,463 字符）。

---

## 7. 验证记录

### 7.1 静态检查

```
cd plugins/study-material-design
npm run typecheck   # tsc --noEmit，无错误
npm run build       # lib/index.js 27.81 kB；lib/client.js 1.39 MB
```

无新增依赖。

### 7.2 截图（24 张，`docs/p15f-screenshots/`）

- 团队页：ready 1920×1080 / 1440×900 / 1024×768 / 860×900、个人空间、editor 空间权限收窄
- 弹窗：邀请、邀请成功（48 位 token）、改角色确认、移除确认、团队模板空态
- 六态：empty / error / forbidden / expired / stale / offline
- 企业页：1920×1080 / 1024×768、申请弹窗、申请结果
- 素材中心：徽标、共享弹窗、取消共享弹窗

全部截图均检查无横向溢出。截图由 `scripts/collab-preview/` 独立预览构建生成（mock 素材接口，不依赖后端）。

### 7.3 交互断言（Playwright，15/15 通过）

在 fixture 预览中实际点击验证：

1. 邀请返回 48 位 hex token，待接受列表出现新手机号，邀请计数 +1；
2. 改角色弹出二次确认，确认后徽标变为「查看者」；
3. 移除成员弹出二次确认，确认后行消失、成员数减 1；
4. 新建团队后自动切换到新空间，chip 出现；
5. 共享弹窗含「团队成员将能看到并使用此素材」，确认后徽标变「团队」；取消共享后回到「个人」；
6. 企业申请文本包含组织名与「尚未上传到服务器」，不出现「提交成功」。

---

## 8. 集成验收清单（集成 worker 的验收依据）

以下项目**必须在真实后端 + 真实登录 + 双账号下验证**，fixture 无法替代。

### 8.1 开关与代理

- [ ] 将 `USE_FIXTURE` 置为 `false`（或注入 `window.__STUDY_COLLAB_FIXTURE__ = false`）；确认「演示数据」横幅消失、网络面板出现 `/study/api/workspaces`。
- [ ] 确认宿主 `PASSTHROUGH_PREFIX` 已包含 `workspaces|auth`（本分支已改）。
- [ ] 确认代理转发 `authorization` 与 `cookie`（本分支已改）；无 token 时应得到 401 而不是 404/500。
- [ ] 登录流程写入 `localStorage['study.auth.token']`（或调用 `setAuthToken`）；本交付**不含登录 UI**。
- [ ] `<img>` 无法设置 Authorization：团队素材缩略图必须依赖 cookie 会话或带签名的 URL；确认文件代理路径下图片能加载，而不是 401 破图。

### 8.2 双账号与权限矩阵

账号 A（owner）与账号 B（普通成员/非成员）分别验证：

- [ ] 非成员访问 `GET /api/workspaces/:id` → 404 `workspace_not_found`，页面进入错误态，不泄露空间名。
- [ ] viewer 调邀请/改角色/移除 → 403 `role_not_permitted`；页面不展示这些操作，且直接调用也被拒。
- [ ] admin 不能管理 admin、不能移除 owner；owner 不能被改角色。
- [ ] 成员可自行退出；owner 不能退出（或按后端实际行为校正文案）。
- [ ] 个人空间不能邀请、不能作为共享目标（409 `personal_workspace_not_shareable`）。

### 8.3 邀请流

- [ ] 邀请返回 token 仅一次；UI 展示的 48 位 token 与响应一致；7 天过期时间正确。
- [ ] 重复手机号 → 409 `invite_exists`，toast 显示服务端文案。
- [ ] B 账号登录后接受邀请 → 成为成员；重复接受 → `alreadyMember=true` 不报错。
- [ ] 邀请接受页/落地页**本交付未做**，需要集成方补齐入口（apiClient 已提供 `listMyInvites` / `acceptInvite`）。

### 8.4 共享素材

- [ ] 共享后 `folderId` 被清空；素材出现在 `GET /api/assets?workspaceId=`。
- [ ] 取消共享后回到个人库，团队列表不再出现。
- [ ] 换团队共享时旧团队列表移除、新团队出现。
- [ ] 团队素材对成员可见、对非成员不可见；viewer 只读。
- [ ] 空间统计 `assetCount` 与共享库实际数量一致（fixture 是静态数字，真实模式应刷新）。

### 8.5 其他

- [ ] 工作空间列表个人空间排第一；页面默认落在第一个团队空间，没有团队时回落到个人空间。
- [ ] 配额上限（如后端有）触发时的错误文案与 UI 表现。
- [ ] 网络断开 → offline 横幅 + 保留数据；恢复后 5 秒内自动重连成功。
- [ ] 401 过期后重新登录，页面能恢复（当前需手动刷新或重试）。

---

## 9. 已知缺口与风险

1. **`USE_FIXTURE` 默认 `true`**：上线前必须显式关闭，否则用户看到的是演示数据。这是刻意设计（后端未就绪），但也是最容易被漏掉的一步。
2. **没有登录 UI**：token 来源依赖外壳；未登录时页面显示 401 过期态。
3. **邀请接受页未做**：只有 apiClient 方法，没有落地页/接受按钮。
4. **企业内测申请没有后端**：仅本地生成文本 + `mailto:`，收件人待产品确认；没有真正收集线索。
5. **无空间设置页**：不能改名、换 logo、改品牌色（创建时可设品牌色）；无邀请撤销接口，UI 已如实说明。
6. **无分页/搜索**：成员与共享素材按接口一次性返回，大空间需要后端分页后再补。
7. **fixture 的空间统计是静态数字**：真实模式下需以后端返回为准；共享/移除后的统计刷新依赖重新拉取。
8. **宿主代理改动**：`src/index.ts` 与 `src/study-api.ts` 属于插件宿主侧，集成 worker 需确认与后端约定一致。
9. **截图与交互验证均在 fixture 下完成**：真实鉴权、双账号、404/403 必须按 §8 重跑。

---

## 10. 文件清单

新增：

```
plugins/study-material-design/src/client/collab/
  apiClient.ts      # 接缝层 + USE_FIXTURE + 认证 + 错误映射
  types.ts          # 契约类型 + 角色元数据
  fixtures.ts       # 演示数据 + 可变状态 + 七种场景
  useCollab.ts      # 六态数据装配 + 自动重连
  ui.tsx            # 头像/角色徽标/空间徽标/演示横幅
  dialogs.tsx       # 邀请/改角色/移除/新建团队
  TeamPage.tsx      # 团队协作页
  OrgPage.tsx       # 企业空间预览页
plugins/study-material-design/src/client/pages/styles/collab.css
plugins/study-material-design/scripts/collab-preview/   # 独立截图预览
docs/p15f-screenshots/                                  # 24 张验收截图
```

修改：

```
src/client/index.tsx                 # 注册 study-team / study-org
src/client/pages/index.tsx           # AssetsPage 传入 select
src/client/pages/Assets.tsx          # 徽标 + 共享/取消共享
src/client/pages/api-assets.ts       # Asset 增加 workspaceId / anonKey
src/client/pages/api.ts              # fileUrl 放行 data:/blob:
src/client/workspace/States.tsx      # DataFailure 增加 subject
src/index.ts                         # 代理前缀 + 鉴权头转发
src/study-api.ts                     # file() 支持 headers
scripts/build-page-css.mjs           # 纳入 collab.css
src/client/page-css.ts               # 重新生成
```

未改动：`study-mock/`、后端、`harness-poc` 主 worktree。

---

## 11. 截图索引

| 文件 | 内容 |
| --- | --- |
| `team-ready-1920x1080.png` / `-1440x900` / `-1024x768` / `-860x900` | 团队页四档宽度 |
| `team-personal-space.png` | 个人空间 |
| `team-editor-workspace.png` | editor 角色权限收窄 |
| `team-invite-modal.png` / `team-invite-result.png` | 邀请与 48 位 token |
| `team-role-confirm.png` / `team-remove-confirm.png` | 二次确认 |
| `team-templates-empty.png` | 团队模板诚实空态 |
| `team-state-{empty,error,forbidden,expired,stale,offline}.png` | 六态 |
| `org-preview-1920x1080.png` / `-1024x768` | 企业页 |
| `org-apply-modal.png` / `org-apply-result.png` | 内测申请 |
| `assets-badges.png` / `assets-share-modal.png` / `assets-unshare-modal.png` | 素材中心集成 |
